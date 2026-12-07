-- ═══════════════════════════════════════════════════════════════
--  بينّا — Question bank v2
--  • questions: UUID ids, text levels (light/medium/bold), answer_type,
--    per-question time_limit, normalised duplicate key, usage counters
--  • game_rounds: one row per round; UNIQUE(game_id, question_id) and
--    UNIQUE(game_id, round_number) make repeats / double rounds impossible
--  • get_next_question(): picks + records the next round in ONE locked
--    transaction and broadcasts it to both players over Realtime
--  • admin RPCs: CRUD, search, bulk import, duplicate detection, stats
-- ═══════════════════════════════════════════════════════════════

create extension if not exists pg_trgm with schema extensions;

-- ─────────────── tear down v1 ───────────────
drop function if exists public._new_round(uuid, boolean);
drop function if exists public._pick_question(uuid, boolean);
truncate public.answers, public.score_events;         -- rows of v1 rounds (none in production yet)
drop table if exists public.rounds cascade;            -- also drops the FKs from answers / score_events
drop table if exists public.questions cascade;

-- normalised comparison key: same text modulo hamza/taa marbuta/tashkeel/punctuation/spaces
create or replace function public._content_key(t text)
returns text language sql immutable set search_path = public as $$
  select regexp_replace(public.normalize_answer(t), '\s+', '', 'g');
$$;
create or replace function public._content_norm(t text)
returns text language sql immutable set search_path = public as $$
  select btrim(regexp_replace(public.normalize_answer(t), '\s+', ' ', 'g'));
$$;

-- ─────────────── questions ───────────────
create table public.questions (
  id               uuid primary key default gen_random_uuid(),
  content          text not null check (char_length(btrim(content)) between 3 and 300),
  category         text not null check (category in ('truth','dare','meet','fun','mind','confess')),
  level            text not null check (level in ('light','medium','bold')),
  answer_type      text not null default 'text' check (answer_type in ('text','action','quiz')),
  time_limit       integer not null default 20 check (time_limit between 5 and 120),
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  -- extensions
  accepted_answers text[],                                        -- quiz only
  times_used       integer not null default 0,
  times_skipped    integer not null default 0,
  updated_at       timestamptz not null default now(),
  content_norm     text generated always as (public._content_norm(content)) stored,
  content_key      text generated always as (public._content_key(content)) stored,
  constraint questions_quiz_needs_answers
    check (answer_type <> 'quiz' or coalesce(array_length(accepted_answers, 1), 0) > 0)
);
create unique index questions_content_key_uq on public.questions (content_key);
create index questions_pick_idx   on public.questions (category, level) where is_active;
create index questions_norm_trgm  on public.questions using gin (content_norm extensions.gin_trgm_ops);
create index questions_created_idx on public.questions (created_at desc);

alter table public.questions enable row level security;
revoke all on public.questions from anon, authenticated;        -- RPC only (answers to quizzes live here)

-- ─────────────── game_rounds ───────────────
create table public.game_rounds (
  id              uuid primary key default gen_random_uuid(),
  game_id         uuid not null references public.rooms(id) on delete cascade,
  question_id     uuid not null references public.questions(id) on delete restrict,
  round_number    smallint not null check (round_number > 0),
  started_at      timestamptz not null,           -- server time the question appears for BOTH players
  ended_at        timestamptz not null,           -- answering deadline (set to the real end on early reveal)
  winner_id       uuid references public.profiles(id) on delete set null,
  -- engine state
  category        text not null,
  is_tiebreaker   boolean not null default false,
  status          text not null default 'answering' check (status in ('answering','reveal','scored')),
  reveal_ends_at  timestamptz,
  created_at      timestamptz not null default clock_timestamp(),
  constraint game_rounds_no_repeat unique (game_id, question_id),
  constraint game_rounds_one_per_number unique (game_id, round_number)
);
create index game_rounds_question_idx on public.game_rounds (question_id);

alter table public.game_rounds enable row level security;
create policy game_rounds_select on public.game_rounds for select to authenticated using (public.is_room_member(game_id));
revoke insert, update, delete on public.game_rounds from anon, authenticated;

-- ─────────────── pair memory: no repeats between the same two players, across ALL their matches ───────────────
create table public.pair_questions (
  pair_lo     uuid not null references public.profiles(id) on delete cascade,   -- the smaller user id
  pair_hi     uuid not null references public.profiles(id) on delete cascade,   -- the larger user id
  question_id uuid not null references public.questions(id) on delete cascade,
  game_id     uuid references public.rooms(id) on delete set null,
  seen_at     timestamptz not null default now(),
  primary key (pair_lo, pair_hi, question_id),
  check (pair_lo < pair_hi)
);
alter table public.pair_questions enable row level security;
revoke all on public.pair_questions from anon, authenticated;

alter table public.answers      add constraint answers_round_fk      foreign key (round_id) references public.game_rounds(id) on delete cascade;
alter table public.score_events add constraint score_events_round_fk foreign key (round_id) references public.game_rounds(id) on delete cascade;

-- ─────────────── rooms: scheduling state ───────────────
alter table public.rooms
  add column if not exists next_round_at      timestamptz,
  add column if not exists next_is_tiebreaker boolean not null default false,
  add column if not exists out_of_questions   boolean not null default false;

-- ─────────────── admins ───────────────
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where user_id = auth.uid());
$$;
create or replace function public._require_admin()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
end $$;

-- room level N (1..3) → the first N levels
create or replace function public._room_levels(p_level int)
returns text[] language sql immutable set search_path = public as $$
  select (array['light','medium','bold'])[1:greatest(1, least(3, p_level))];
$$;

-- ═══════════════ engine ═══════════════

-- the full round as both players receive it (question included)
create or replace function public._round_payload(p_round uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', g.id, 'number', g.round_number, 'is_tiebreaker', g.is_tiebreaker, 'status', g.status,
    'category', g.category, 'starts_at', g.started_at, 'ends_at', g.ended_at,
    'reveal_ends_at', g.reveal_ends_at, 'winner_id', g.winner_id,
    'question', jsonb_build_object(
      'id', q.id, 'category', q.category, 'level', q.level, 'kind', q.answer_type,
      'content', q.content, 'time_limit', q.time_limit))
  from game_rounds g join questions q on q.id = g.question_id
  where g.id = p_round;
$$;

-- the two players of a room as an ordered pair (lo < hi); lo = hi while only one player is seated
create or replace function public._pair(p_room uuid, out lo uuid, out hi uuid)
language sql stable set search_path = public as $$
  select min(user_id::text)::uuid, max(user_id::text)::uuid from room_players where room_id = p_room;
$$;

-- active questions this room may still use: never in this game, never seen by these two players before
create or replace function public._fresh_questions(p_room uuid)
returns setof public.questions language sql stable set search_path = public as $$
  select x.* from questions x, _pair(p_room) pr
   where x.is_active
     and not exists (select 1 from game_rounds u where u.game_id = p_room and u.question_id = x.id)
     and not exists (select 1 from pair_questions s
                      where s.pair_lo = pr.lo and s.pair_hi = pr.hi and s.question_id = x.id);
$$;

-- fresh questions left for this pair, per category (at the room's agreed levels and at any level)
create or replace function public._remaining(p_room uuid)
returns jsonb language sql stable set search_path = public as $$
  with lv as (select _room_levels(level) l from rooms where id = p_room),
       f as (select category, level from _fresh_questions(p_room))
  select coalesce(jsonb_agg(jsonb_build_object(
           'category', c,
           'remaining', (select count(*) from f, lv where f.category = c and f.level = any(lv.l)),
           'remaining_any_level', (select count(*) from f where f.category = c)) order by c), '[]'::jsonb)
  from unnest(array['truth','dare','meet','confess','fun','mind']) c;
$$;

-- Core: pick + record the next round. Caller must hold the room lock.
--  status: started | active (round already running → same round returned) | waiting | exhausted | finished | <room status>
create or replace function public._next_round(p_room uuid, p_categories text[], p_levels text[])
returns jsonb language plpgsql set search_path = public as $$
declare
  r rooms; cur game_rounds; g game_rounds; q questions;
  v_now timestamptz := clock_timestamp();
  v_cats text[]; v_levels text[]; v_top text; v_cat text;
  v_num smallint; v_start timestamptz; v_payload jsonb; v_lo uuid; v_hi uuid;
begin
  select * into r from rooms where id = p_room for update;           -- re-entrant inside the caller's lock
  if r.status <> 'playing' then return jsonb_build_object('status', r.status); end if;

  -- 1) idempotent: a round that is not finished yet is THE round, for everyone
  if r.current_round > 0 then
    select * into cur from game_rounds where game_id = p_room and round_number = r.current_round;
    if cur.id is not null and cur.status <> 'scored' then
      return jsonb_build_object('status', 'active', 'round', _round_payload(cur.id), 'server_now', v_now);
    end if;
  end if;
  if r.out_of_questions then
    return jsonb_build_object('status', 'exhausted', 'remaining', _remaining(p_room));
  end if;
  if r.next_round_at is null or v_now < r.next_round_at - interval '300 milliseconds' then
    return jsonb_build_object('status', 'waiting', 'next_round_at', r.next_round_at, 'server_now', v_now);
  end if;

  -- 2) filters: requested ∩ what BOTH players agreed on in the lobby
  v_cats := case when p_categories is null then r.categories
                 else array(select unnest(r.categories) intersect select unnest(p_categories)) end;
  v_levels := case when p_levels is null then _room_levels(r.level)
                   else array(select unnest(_room_levels(r.level)) intersect select unnest(p_levels)) end;
  if coalesce(array_length(v_cats, 1), 0) = 0 or coalesce(array_length(v_levels, 1), 0) = 0 then
    raise exception 'invalid_settings';
  end if;
  select l into v_top from unnest(v_levels) l order by array_position(array['light','medium','bold'], l) desc limit 1;

  -- the same two friends could have two rooms open: serialise per PAIR too
  select lo, hi into v_lo, v_hi from _pair(p_room);
  perform pg_advisory_xact_lock(hashtextextended(v_lo::text || ':' || v_hi::text, 42));

  -- 3) pick: tie-breaker prefers a quiz (one right answer); otherwise a uniform category
  --    among those that still have unused questions, then a random unused question
  if r.next_is_tiebreaker then
    select * into q from _fresh_questions(p_room) x
     where x.answer_type = 'quiz' and x.level = any(_room_levels(greatest(r.level, 2)))
     order by random() limit 1;
  end if;
  if q.id is null then
    select c into v_cat from unnest(v_cats) c
     where exists (select 1 from _fresh_questions(p_room) x where x.category = c and x.level = any(v_levels))
     order by random() limit 1;
    if v_cat is not null then
      select * into q from _fresh_questions(p_room) x
       where x.category = v_cat and x.level = any(v_levels)
       order by (case when x.level = v_top then random() * 0.55 else random() end)
       limit 1;
    end if;
  end if;

  -- 4) nothing left → never repeat: let the players change category or end
  if q.id is null then
    if r.next_is_tiebreaker then
      perform _finish(p_room, null);
      perform _bump(p_room);
      return jsonb_build_object('status', 'finished');
    end if;
    update rooms set out_of_questions = true, next_round_at = null where id = p_room;
    perform _bump(p_room);
    return jsonb_build_object('status', 'exhausted', 'remaining', _remaining(p_room));
  end if;

  -- 5) record the round (unique constraints are the last line of defence)
  v_num := r.current_round + 1;
  v_start := clock_timestamp() + interval '600 milliseconds';     -- delivery buffer: shown at the same instant on both screens
  begin
    insert into game_rounds (game_id, question_id, round_number, category, is_tiebreaker, started_at, ended_at)
    values (p_room, q.id, v_num, q.category, r.next_is_tiebreaker, v_start, v_start + make_interval(secs => q.time_limit))
    returning * into g;
  exception when unique_violation then
    select * into g from game_rounds where game_id = p_room and round_number = v_num;
    if g.id is null then raise exception 'conflict'; end if;
    return jsonb_build_object('status', 'active', 'round', _round_payload(g.id), 'server_now', clock_timestamp());
  end;

  update rooms set current_round = v_num, next_round_at = null, next_is_tiebreaker = false where id = p_room;
  update questions set times_used = times_used + 1 where id = q.id;
  if v_lo < v_hi then
    insert into pair_questions (pair_lo, pair_hi, question_id, game_id)
    values (v_lo, v_hi, q.id, p_room);                 -- PK(pair, question): a repeat would fail loudly
  end if;
  perform _bump(p_room);

  -- 6) same question, same timestamps → both players (delivered on commit)
  v_payload := _round_payload(g.id);
  begin
    perform realtime.send(jsonb_build_object('round', v_payload, 'server_now', clock_timestamp()),
                          'round_started', 'room:' || p_room::text, false);
  exception when others then null;       -- postgres_changes on rooms is the fallback path
  end;
  return jsonb_build_object('status', 'started', 'round', v_payload, 'server_now', clock_timestamp());
end $$;

-- public API (spec name). Any member may call it, any number of times, concurrently.
create or replace function public.get_next_question(p_game_id uuid, p_categories text[] default null, p_levels text[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _lock_member_room(p_game_id);   -- FOR UPDATE: concurrent callers queue here
  return _next_round(p_game_id, p_categories, p_levels);
end $$;

-- out of questions: change category (same agreed level) or end the match
create or replace function public.resolve_exhausted(p_room uuid, p_action text, p_categories text[] default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room); v_cats text[];
begin
  if r.status <> 'playing' or not r.out_of_questions then
    return jsonb_build_object('ok', true, 'status', r.status);        -- the other player already decided
  end if;
  if p_action = 'end' then
    perform _finish(p_room, null);
  elsif p_action = 'change' then
    v_cats := _clean_categories(p_categories);
    if not exists (select 1 from _fresh_questions(p_room) x
                    where x.category = any(v_cats) and x.level = any(_room_levels(r.level))) then
      raise exception 'no_questions';
    end if;
    update rooms set categories = v_cats, out_of_questions = false,
                     next_round_at = clock_timestamp() + interval '3.6 seconds'
     where id = p_room;
  else
    raise exception 'invalid_settings';
  end if;
  perform _bump(p_room);
  return jsonb_build_object('ok', true);
end $$;

-- lobby helper: active questions per category & level
create or replace function public.question_counts()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(category, lv), '{}'::jsonb) from (
    select category, jsonb_object_agg(level, n) lv
      from (select category, level, count(*) n from questions where is_active group by 1, 2) a
     group by category) b;
$$;

-- ─────────────── match engine (rewritten for game_rounds) ───────────────
create or replace function public._start_match(p_room uuid)
returns void language plpgsql set search_path = public as $$
begin
  update rooms set status = 'playing', started_at = now(), current_round = 0,
                   winner_id = null, is_draw = false, forfeit_by = null,
                   out_of_questions = false, next_is_tiebreaker = false,
                   next_round_at = clock_timestamp() + interval '3.6 seconds'   -- 3-2-1 countdown
   where id = p_room;
  update room_players set score = 0, disputes_left = 3, next_round_ack = 0, wants_rematch = false
   where room_id = p_room;
end $$;

create or replace function public._reveal(p_round uuid)
returns void language plpgsql set search_path = public as $$
declare v_kind text; v_now timestamptz := clock_timestamp();
begin
  select q.answer_type into v_kind from game_rounds g join questions q on q.id = g.question_id where g.id = p_round;
  update game_rounds set status = 'reveal',
         ended_at = least(ended_at, v_now),
         reveal_ends_at = v_now + case when v_kind = 'action' then interval '20 seconds' else interval '12 seconds' end
   where id = p_round and status = 'answering';
end $$;

create or replace function public._score_round(p_round uuid)
returns void language plpgsql set search_path = public as $$
declare g game_rounds; v_kind text; v_winner uuid; v_ms int;
begin
  select * into g from game_rounds where id = p_round for update;
  if g.status = 'scored' then return; end if;
  select answer_type into v_kind from questions where id = g.question_id;

  -- fastest ACCEPTED answer wins (server-stamped submitted_at)
  select a.user_id, a.response_ms into v_winner, v_ms
    from answers a
   where a.round_id = g.id and not a.skipped
     and case when v_kind = 'action' then coalesce(a.confirmed, false)
              else a.auto_valid and not a.disputed end
   order by a.submitted_at asc
   limit 1;

  update game_rounds set status = 'scored', winner_id = v_winner where id = g.id;
  if v_winner is not null then
    update room_players set score = score + 1 where room_id = g.game_id and user_id = v_winner;
    insert into score_events (room_id, round_id, user_id, category, points, response_ms)
    values (g.game_id, g.id, v_winner, g.category, 1, v_ms);
  end if;
end $$;

create or replace function public._badges(p_room uuid, p_me uuid, p_opp uuid)
returns text[] language plpgsql set search_path = public as $$
declare
  res text[] := '{}';
  cat record;
  m int; o int;
  my_avg numeric; opp_avg numeric; my_n int; opp_n int;
  v_rounds int; v_skips int; v_answers int;
begin
  for cat in select * from (values
      (array['truth','confess'], 'truth_king'),
      (array['dare'],            'dare_king'),
      (array['mind'],            'mind_king'),
      (array['fun'],             'fun_king'),
      (array['meet'],            'social_star')) as t(cats, badge)
  loop
    select count(*) into m from score_events where room_id = p_room and user_id = p_me  and category = any(cat.cats);
    select count(*) into o from score_events where room_id = p_room and user_id = p_opp and category = any(cat.cats);
    if m >= 1 and m > o then res := res || cat.badge::text; end if;
  end loop;

  select avg(response_ms), count(*) into my_avg, my_n
    from answers where room_id = p_room and user_id = p_me and not skipped and (auto_valid or confirmed);
  select avg(response_ms), count(*) into opp_avg, opp_n
    from answers where room_id = p_room and user_id = p_opp and not skipped and (auto_valid or confirmed);
  if my_n >= 2 and (opp_n < 2 or my_avg < opp_avg) then res := res || 'speedster'::text; end if;

  select count(*) into v_rounds from game_rounds where game_id = p_room;
  select count(*) filter (where skipped), count(*) into v_skips, v_answers from answers where room_id = p_room and user_id = p_me;
  if v_rounds >= 5 and v_skips = 0 and v_answers = v_rounds then res := res || 'brave'::text; end if;

  select count(*) into m from score_events where room_id = p_room and user_id = p_me;
  select count(*) into o from score_events where room_id = p_room and user_id = p_opp;
  if m >= 3 and o = 0 then res := res || 'flawless'::text; end if;
  return res;
end $$;

create or replace function public._finish(p_room uuid, p_forfeit_by uuid)
returns void language plpgsql set search_path = public as $$
declare
  r rooms; p1 room_players; p2 room_players; pr1 profiles; pr2 profiles;
  v_winner uuid; v_draw boolean := false; v_rounds int; b1 text[]; b2 text[];
begin
  select * into r from rooms where id = p_room;
  if r.status in ('finished', 'abandoned') then return; end if;
  select * into p1 from room_players where room_id = p_room order by seat asc  limit 1;
  select * into p2 from room_players where room_id = p_room order by seat desc limit 1;
  if p1.user_id is null or p1.user_id = p2.user_id then
    update rooms set status = 'abandoned', finished_at = now(), next_round_at = null where id = p_room;
    return;
  end if;

  if p_forfeit_by is not null then
    v_winner := case when p_forfeit_by = p1.user_id then p2.user_id else p1.user_id end;
  elsif p1.score > p2.score then v_winner := p1.user_id;
  elsif p2.score > p1.score then v_winner := p2.user_id;
  else v_draw := true;
  end if;

  update rooms set status = 'finished', finished_at = now(), winner_id = v_winner,
                   is_draw = v_draw, forfeit_by = p_forfeit_by, next_round_at = null, out_of_questions = false
   where id = p_room;

  select * into pr1 from profiles where id = p1.user_id;
  select * into pr2 from profiles where id = p2.user_id;
  select count(*) into v_rounds from game_rounds where game_id = p_room and status = 'scored';
  b1 := _badges(p_room, p1.user_id, p2.user_id);
  b2 := _badges(p_room, p2.user_id, p1.user_id);

  insert into match_results (room_id, user_id, opponent_id, opponent_name, opponent_avatar, my_score, opp_score, outcome, forfeit, badges, rounds_played)
  values
   (p_room, p1.user_id, p2.user_id, pr2.display_name, pr2.avatar, p1.score, p2.score,
    case when v_draw then 'draw' when v_winner = p1.user_id then 'win' else 'loss' end, p_forfeit_by is not null, b1, v_rounds),
   (p_room, p2.user_id, p1.user_id, pr1.display_name, pr1.avatar, p2.score, p1.score,
    case when v_draw then 'draw' when v_winner = p2.user_id then 'win' else 'loss' end, p_forfeit_by is not null, b2, v_rounds)
  on conflict (room_id, user_id) do nothing;

  update profiles pf set
    matches_played = matches_played + 1,
    wins   = wins   + case when not v_draw and pf.id = v_winner then 1 else 0 end,
    losses = losses + case when not v_draw and pf.id <> v_winner then 1 else 0 end,
    draws  = draws  + case when v_draw then 1 else 0 end,
    total_points = total_points + case when pf.id = p1.user_id then p1.score else p2.score end,
    updated_at = now()
  where pf.id in (p1.user_id, p2.user_id);
end $$;

-- after a reveal: score, then schedule the next round (or tie-breaker, or finish)
create or replace function public._advance(p_room uuid, p_round uuid)
returns void language plpgsql set search_path = public as $$
declare r rooms; v_regular int; v_ties int; v_distinct int;
begin
  perform _score_round(p_round);
  select * into r from rooms where id = p_room;
  select count(*) filter (where not is_tiebreaker), count(*) filter (where is_tiebreaker)
    into v_regular, v_ties from game_rounds where game_id = p_room;
  if v_regular < r.rounds_total then
    update rooms set next_round_at = clock_timestamp() + interval '6 seconds', next_is_tiebreaker = false where id = p_room;
  else
    select count(distinct score) into v_distinct from room_players where room_id = p_room;
    if v_distinct = 1 and v_ties < 3 then
      update rooms set next_round_at = clock_timestamp() + interval '6 seconds', next_is_tiebreaker = true where id = p_room;
    else
      perform _finish(p_room, null);
    end if;
  end if;
end $$;

-- ─────────────── player actions ───────────────
create or replace function public.submit_answer(p_round uuid, p_content text, p_skip boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := _uid();
  v_now timestamptz;
  v_room uuid;
  g game_rounds; q questions;
  v_content text := btrim(coalesce(p_content, ''));
  v_problem text; v_valid boolean := false; v_count int;
begin
  select game_id into v_room from game_rounds where id = p_round;
  if v_room is null then raise exception 'round_not_found'; end if;
  perform _lock_member_room(v_room);
  v_now := clock_timestamp();                       -- stamped AFTER acquiring the lock
  select * into g from game_rounds where id = p_round;

  if g.status <> 'answering' then raise exception 'round_closed'; end if;
  if v_now < g.started_at - interval '200 milliseconds' then raise exception 'too_early'; end if;
  if v_now > g.ended_at + interval '1 second' then raise exception 'time_up'; end if;
  if exists (select 1 from answers where round_id = g.id and user_id = v_uid) then raise exception 'already_answered'; end if;
  if char_length(v_content) > 280 then raise exception 'too_long'; end if;

  select * into q from questions where id = g.question_id;
  if p_skip then
    v_content := ''; v_problem := 'skipped';
  elsif q.answer_type = 'action' then
    v_valid := true;                                -- needs the opponent's confirmation at reveal
  elsif q.answer_type = 'quiz' then
    if v_content = '' then
      return jsonb_build_object('ok', false, 'error', 'invalid_answer', 'reason', 'empty');
    end if;
    v_valid := _quiz_correct(v_content, q.accepted_answers);
    if not v_valid then v_problem := 'wrong'; end if;
  else
    v_problem := _answer_problem(v_content);
    if v_problem is not null then
      return jsonb_build_object('ok', false, 'error', 'invalid_answer', 'reason', v_problem);
    end if;
    v_valid := true;
  end if;

  insert into answers (round_id, room_id, user_id, content, skipped, submitted_at, response_ms, auto_valid, invalid_reason)
  values (g.id, g.game_id, v_uid, v_content, p_skip, v_now,
          greatest(0, (extract(epoch from (v_now - g.started_at)) * 1000)::int), v_valid, v_problem);
  if p_skip then update questions set times_skipped = times_skipped + 1 where id = q.id; end if;

  select count(*) into v_count from answers where round_id = g.id;
  if v_count >= 2 then perform _reveal(g.id); end if;
  perform _bump(g.game_id);
  return jsonb_build_object('ok', true);
end $$;

-- idempotent clock check: reveal / score / schedule / start the next round / finish
create or replace function public.tick(p_room uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room); g game_rounds; v_now timestamptz := clock_timestamp(); v_n int; v_changed boolean := false;
begin
  if r.status <> 'playing' then return; end if;
  if r.current_round > 0 then
    select * into g from game_rounds where game_id = p_room and round_number = r.current_round;
  end if;
  if g.status = 'answering' then
    select count(*) into v_n from answers where round_id = g.id;
    if v_now > g.ended_at + interval '1 second' or v_n >= 2 then
      perform _reveal(g.id); v_changed := true;
    end if;
  elsif g.status = 'reveal' then
    select count(*) into v_n from room_players where room_id = p_room and next_round_ack >= g.round_number;
    if v_now >= g.reveal_ends_at or v_n >= 2 then
      perform _advance(p_room, g.id); v_changed := true;
    end if;
  elsif not r.out_of_questions and r.next_round_at is not null and v_now >= r.next_round_at then
    perform _next_round(p_room, null, null);        -- bumps & broadcasts itself
  end if;
  if v_changed then perform _bump(p_room); end if;
end $$;

create or replace function public.press_next(p_round uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_room uuid; g game_rounds; v_kind text;
begin
  select game_id into v_room from game_rounds where id = p_round;
  perform _lock_member_room(v_room);
  select * into g from game_rounds where id = p_round;
  if g.status <> 'reveal' then return; end if;
  select answer_type into v_kind from questions where id = g.question_id;
  if v_kind = 'action' and exists (
      select 1 from answers a where a.round_id = g.id and a.user_id <> auth.uid()
        and not a.skipped and a.confirmed is null) then
    raise exception 'confirm_first';
  end if;
  update room_players set next_round_ack = g.round_number where room_id = g.game_id and user_id = auth.uid();
  perform _bump(g.game_id);
  perform tick(g.game_id);
end $$;

create or replace function public.dispute_answer(p_round uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_room uuid; g game_rounds; v_kind text; a answers;
begin
  select game_id into v_room from game_rounds where id = p_round;
  perform _lock_member_room(v_room);
  select * into g from game_rounds where id = p_round;
  if g.status <> 'reveal' then raise exception 'round_closed'; end if;
  select answer_type into v_kind from questions where id = g.question_id;
  if v_kind <> 'text' then raise exception 'not_disputable'; end if;
  select * into a from answers where round_id = g.id and user_id <> auth.uid();
  if a.id is null or a.skipped then raise exception 'nothing_to_dispute'; end if;
  if a.disputed then return; end if;
  if (select disputes_left from room_players where room_id = g.game_id and user_id = auth.uid()) <= 0 then
    raise exception 'no_disputes_left';
  end if;
  update answers set disputed = true where id = a.id;
  update room_players set disputes_left = disputes_left - 1 where room_id = g.game_id and user_id = auth.uid();
  perform _bump(g.game_id);
end $$;

create or replace function public.confirm_dare(p_round uuid, p_ok boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_room uuid; g game_rounds; v_kind text; a answers;
begin
  select game_id into v_room from game_rounds where id = p_round;
  perform _lock_member_room(v_room);
  select * into g from game_rounds where id = p_round;
  if g.status <> 'reveal' then raise exception 'round_closed'; end if;
  select answer_type into v_kind from questions where id = g.question_id;
  if v_kind <> 'action' then raise exception 'not_a_dare'; end if;
  select * into a from answers where round_id = g.id and user_id <> auth.uid();
  if a.id is null or a.skipped then raise exception 'nothing_to_confirm'; end if;
  if a.confirmed is not null then raise exception 'already_decided'; end if;
  update answers set confirmed = p_ok where id = a.id;
  perform _bump(g.game_id);
end $$;

-- ─────────────── read model ───────────────
create or replace function public.get_room_state(p_room uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := _uid();
  v_now timestamptz := clock_timestamp();
  r rooms; g game_rounds; q questions;
  v_round jsonb; v_show_q boolean; v_revealed boolean;
begin
  select * into r from rooms where id = p_room;
  if not found or not exists (select 1 from room_players where room_id = p_room and user_id = v_uid) then
    raise exception 'not_member';
  end if;

  if r.current_round > 0 then
    select * into g from game_rounds where game_id = p_room and round_number = r.current_round;
    select * into q from questions where id = g.question_id;
    -- released at the same instant as the Realtime broadcast (≤600 ms before it is shown)
    v_show_q := v_now >= g.started_at - interval '700 milliseconds';
    v_revealed := g.status <> 'answering';
    v_round := _round_payload(g.id);
    if not v_show_q then v_round := jsonb_set(v_round, '{question}', 'null'::jsonb); end if;
    if v_revealed and q.answer_type = 'quiz' then
      v_round := jsonb_set(v_round, '{question,accepted}', to_jsonb(q.accepted_answers[1:2]));
    end if;
    v_round := v_round || jsonb_build_object('answers', (select coalesce(jsonb_agg(jsonb_build_object(
          'user_id', a.user_id,
          'skipped', a.skipped,
          'content', case when a.user_id = v_uid or v_revealed then a.content end,
          'response_ms', case when a.user_id = v_uid or v_revealed then a.response_ms end,
          'auto_valid', case when v_revealed then a.auto_valid end,
          'invalid_reason', case when v_revealed then a.invalid_reason end,
          'disputed', a.disputed,
          'confirmed', a.confirmed)), '[]'::jsonb)
        from answers a where a.round_id = g.id));
  end if;

  return jsonb_build_object(
    'server_now', v_now,
    'me', v_uid,
    'room', jsonb_build_object(
      'id', r.id, 'code', r.code, 'status', r.status, 'host_id', r.host_id,
      'categories', r.categories, 'rounds_total', r.rounds_total, 'level', r.level,
      'current_round', r.current_round, 'winner_id', r.winner_id, 'is_draw', r.is_draw,
      'forfeit_by', r.forfeit_by, 'rematch_code', r.rematch_code, 'version', r.version,
      'next_round_at', r.next_round_at, 'next_is_tiebreaker', r.next_is_tiebreaker,
      'out_of_questions', r.out_of_questions,
      'remaining', case when r.out_of_questions or r.status = 'lobby' then _remaining(p_room) end),
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', p.user_id, 'seat', p.seat, 'name', pr.display_name, 'avatar', pr.avatar,
        'color', pr.color, 'ready', p.ready, 'score', p.score, 'disputes_left', p.disputes_left,
        'next_round_ack', p.next_round_ack, 'wants_rematch', p.wants_rematch,
        'left', p.left_at is not null, 'wins', pr.wins) order by p.seat), '[]'::jsonb)
      from room_players p join profiles pr on pr.id = p.user_id where p.room_id = p_room),
    'round', v_round,
    'history', (select coalesce(jsonb_agg(jsonb_build_object(
        'number', x.round_number, 'winner_id', x.winner_id, 'category', x.category, 'is_tiebreaker', x.is_tiebreaker)
        order by x.round_number), '[]'::jsonb)
      from game_rounds x where x.game_id = p_room and x.status = 'scored'),
    'results', case when r.status = 'finished' then
      (select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'badges', m.badges, 'outcome', m.outcome,
                                           'my_score', m.my_score, 'opp_score', m.opp_score))
         from match_results m where m.room_id = p_room) end
  );
end $$;

-- ═══════════════ admin ═══════════════
create or replace function public._norm_category(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when k in ('truth', 'صراحه', 'الصراحه') then 'truth'
    when k in ('dare', 'جراه', 'الجراه', 'تحدي') then 'dare'
    when k in ('meet', 'تعارف', 'التعارف') then 'meet'
    when k in ('confess', 'اعترافات', 'اعتراف', 'الاعترافات') then 'confess'
    when k in ('fun', 'ضحك', 'الضحك') then 'fun'
    when k in ('mind', 'سرعه بديهه', 'بديهه', 'سرعه البديهه', 'ذكاء', 'الغاز') then 'mind'
  end
  from (select public._content_norm(p) k) t;
$$;
create or replace function public._norm_level(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when k in ('light', '1', 'خفيف') then 'light'
    when k in ('medium', '2', 'متوسط') then 'medium'
    when k in ('bold', '3', 'جريء', 'جري', 'جرئ') then 'bold'
  end
  from (select public._content_norm(p) k) t;
$$;
create or replace function public._norm_type(p text)
returns text language sql immutable set search_path = public as $$
  select case
    when k in ('', 'text', 'answer', 'نص', 'اجابه', 'كتابه') then 'text'
    when k in ('action', 'تحدي', 'فعل', 'تنفيذ') then 'action'
    when k in ('quiz', 'لغز', 'اختبار', 'سؤال') then 'quiz'
  end
  from (select public._content_norm(coalesce(p, '')) k) t;
$$;

create or replace function public.admin_whoami()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('user_id', auth.uid(), 'is_admin', public.is_admin());
$$;

create or replace function public.admin_stats()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform _require_admin();
  return jsonb_build_object(
    'total',    (select count(*) from questions),
    'active',   (select count(*) from questions where is_active),
    'rounds',   (select count(*) from game_rounds),
    'games',    (select count(distinct game_id) from game_rounds),
    'by_category', (select coalesce(jsonb_agg(jsonb_build_object('category', category, 'level', level,
                       'total', n, 'active', a) order by category, array_position(array['light','medium','bold'], level)), '[]')
                      from (select category, level, count(*) n, count(*) filter (where is_active) a
                              from questions group by 1, 2) t),
    'most_used', (select coalesce(jsonb_agg(row_to_json(t) order by t.times_used desc), '[]') from (
                    select id, content, category, level, times_used, times_skipped from questions
                     where times_used > 0 order by times_used desc, created_at limit 10) t),
    'most_skipped', (select coalesce(jsonb_agg(row_to_json(t) order by t.times_skipped desc, t.skip_rate desc), '[]') from (
                    select id, content, category, level, times_used, times_skipped, is_active,
                           round(times_skipped::numeric / greatest(times_used * 2, 1), 2) as skip_rate
                      from questions where times_skipped > 0
                     order by times_skipped desc, times_used asc limit 20) t)
  );
end $$;

create or replace function public.admin_list_questions(
  p_search text default null, p_category text default null, p_level text default null,
  p_active boolean default null, p_type text default null,
  p_sort text default 'newest', p_page int default 1, p_page_size int default 50)
returns jsonb language plpgsql stable security definer set search_path = public, extensions as $$
declare
  v_q text := nullif(_content_norm(p_search), '');
  v_size int := least(greatest(coalesce(p_page_size, 50), 1), 200);
  v_page int := greatest(coalesce(p_page, 1), 1);
  v_total int; v_rows jsonb;
begin
  perform _require_admin();
  if v_q is not null then v_q := '%' || replace(replace(v_q, '%', ''), '_', '') || '%'; end if;

  select count(*) into v_total from questions x
   where (p_category is null or x.category = p_category)
     and (p_level is null or x.level = p_level)
     and (p_active is null or x.is_active = p_active)
     and (p_type is null or x.answer_type = p_type)
     and (v_q is null or x.content_norm like v_q);

  select coalesce(jsonb_agg(row_to_json(t)), '[]') into v_rows from (
    select x.id, x.content, x.category, x.level, x.answer_type, x.time_limit, x.is_active,
           x.accepted_answers, x.created_at, x.updated_at, x.times_used, x.times_skipped
      from questions x
     where (p_category is null or x.category = p_category)
       and (p_level is null or x.level = p_level)
       and (p_active is null or x.is_active = p_active)
       and (p_type is null or x.answer_type = p_type)
       and (v_q is null or x.content_norm like v_q)
     order by
       case when p_sort = 'most_used'    then x.times_used end desc nulls last,
       case when p_sort = 'most_skipped' then x.times_skipped end desc nulls last,
       case when p_sort = 'oldest'       then x.created_at end asc,
       case when p_sort = 'content'      then x.content_norm end asc,
       x.created_at desc, x.id
     limit v_size offset (v_page - 1) * v_size) t;

  return jsonb_build_object('total', v_total, 'page', v_page, 'page_size', v_size, 'rows', v_rows);
end $$;

-- similar existing questions (trigram similarity on the normalised text)
create or replace function public._similar_questions(p_content text, p_exclude uuid, p_threshold real default 0.6)
returns jsonb language sql stable set search_path = public, extensions as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'content', content, 'category', category,
                                               'similarity', round(sim::numeric, 2)) order by sim desc), '[]')
  from (select x.id, x.content, x.category, similarity(x.content_norm, _content_norm(p_content)) sim
          from questions x
         where x.content_norm % _content_norm(p_content)
           and (p_exclude is null or x.id <> p_exclude)
         order by sim desc limit 5) t
  where sim >= p_threshold;
$$;

create or replace function public.admin_upsert_question(
  p_id uuid, p_content text, p_category text, p_level text, p_answer_type text default 'text',
  p_time_limit int default null, p_accepted text[] default null, p_is_active boolean default true,
  p_force boolean default false)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  v_content text := btrim(regexp_replace(coalesce(p_content, ''), '\s+', ' ', 'g'));
  v_cat text := _norm_category(p_category);
  v_lvl text := _norm_level(p_level);
  v_type text := _norm_type(p_answer_type);
  v_acc text[] := array(select btrim(a) from unnest(coalesce(p_accepted, '{}')) a where btrim(a) <> '');
  v_time int; v_dup questions; v_sim jsonb; v_id uuid;
begin
  perform _require_admin();
  if char_length(v_content) < 3 or char_length(v_content) > 300 then
    return jsonb_build_object('ok', false, 'error', 'invalid_content');
  end if;
  if v_cat is null then return jsonb_build_object('ok', false, 'error', 'invalid_category'); end if;
  if v_lvl is null then return jsonb_build_object('ok', false, 'error', 'invalid_level'); end if;
  if v_type is null then return jsonb_build_object('ok', false, 'error', 'invalid_type'); end if;
  if v_type = 'quiz' and coalesce(array_length(v_acc, 1), 0) = 0 then
    return jsonb_build_object('ok', false, 'error', 'quiz_needs_answers');
  end if;
  v_time := coalesce(p_time_limit, case v_type when 'action' then 30 when 'quiz' then 15 else 20 end);
  if v_time not between 5 and 120 then return jsonb_build_object('ok', false, 'error', 'invalid_time'); end if;

  select * into v_dup from questions where content_key = _content_key(v_content) and (p_id is null or id <> p_id);
  if v_dup.id is not null then
    return jsonb_build_object('ok', false, 'error', 'duplicate',
                              'matches', jsonb_build_array(jsonb_build_object('id', v_dup.id, 'content', v_dup.content, 'similarity', 1)));
  end if;
  if not p_force then
    v_sim := _similar_questions(v_content, p_id, 0.6);
    if jsonb_array_length(v_sim) > 0 then
      return jsonb_build_object('ok', false, 'error', 'similar', 'matches', v_sim);
    end if;
  end if;

  if p_id is null then
    insert into questions (content, category, level, answer_type, time_limit, accepted_answers, is_active)
    values (v_content, v_cat, v_lvl, v_type, v_time, case when v_type = 'quiz' then v_acc end, coalesce(p_is_active, true))
    returning id into v_id;
  else
    update questions set content = v_content, category = v_cat, level = v_lvl, answer_type = v_type,
                         time_limit = v_time, accepted_answers = case when v_type = 'quiz' then v_acc end,
                         is_active = coalesce(p_is_active, is_active), updated_at = now()
     where id = p_id returning id into v_id;
    if v_id is null then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.admin_set_active(p_ids uuid[], p_active boolean)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _require_admin();
  update questions set is_active = p_active, updated_at = now() where id = any(p_ids) and is_active <> p_active;
  get diagnostics n = row_count;
  return n;
end $$;

-- hard delete only for never-played questions (history keeps its foreign keys); otherwise deactivate
create or replace function public.admin_delete_question(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _require_admin();
  if exists (select 1 from game_rounds where question_id = p_id) then
    return jsonb_build_object('ok', false, 'error', 'question_in_use');
  end if;
  delete from questions where id = p_id;
  return jsonb_build_object('ok', found);
end $$;

-- bulk import: [{content, category, level, answer_type?, time_limit?, accepted_answers?, is_active?}, …]
-- category/level/type accept English keys or Arabic names. Returns per-row outcome.
create or replace function public.admin_import_questions(p_rows jsonb, p_skip_similar boolean default true)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare
  e jsonb; i int := 0;
  v_content text; v_cat text; v_lvl text; v_type text; v_time int; v_acc text[]; v_active boolean;
  v_inserted int := 0; v_dupes jsonb := '[]'; v_similar jsonb := '[]'; v_invalid jsonb := '[]';
  v_existing questions; v_sim jsonb; v_raw_acc jsonb;
begin
  perform _require_admin();
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid_import'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'too_many_rows'; end if;

  for e in select * from jsonb_array_elements(p_rows) loop
    i := i + 1;
    v_content := btrim(regexp_replace(coalesce(e->>'content', ''), '\s+', ' ', 'g'));
    v_cat  := _norm_category(e->>'category');
    v_lvl  := _norm_level(e->>'level');
    v_type := _norm_type(e->>'answer_type');
    v_raw_acc := e->'accepted_answers';
    v_acc := case
      when jsonb_typeof(v_raw_acc) = 'array' then array(select btrim(x) from jsonb_array_elements_text(v_raw_acc) x where btrim(x) <> '')
      when jsonb_typeof(v_raw_acc) = 'string' then array(select btrim(x) from regexp_split_to_table(v_raw_acc #>> '{}', '\s*[|،,]\s*') x where btrim(x) <> '')
      else '{}' end;
    begin
      v_active := coalesce((e->>'is_active')::boolean, true);
    exception when others then v_active := true;
    end;
    begin
      v_time := coalesce(nullif(e->>'time_limit', '')::int, case v_type when 'action' then 30 when 'quiz' then 15 else 20 end);
    exception when others then v_time := -1;
    end;

    if char_length(v_content) < 3 or char_length(v_content) > 300 then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_content', 'content', left(v_content, 80)); continue;
    elsif v_cat is null then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_category', 'content', left(v_content, 80)); continue;
    elsif v_lvl is null then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_level', 'content', left(v_content, 80)); continue;
    elsif v_type is null then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_type', 'content', left(v_content, 80)); continue;
    elsif v_type = 'quiz' and coalesce(array_length(v_acc, 1), 0) = 0 then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'quiz_needs_answers', 'content', left(v_content, 80)); continue;
    elsif v_time not between 5 and 120 then
      v_invalid := v_invalid || jsonb_build_object('row', i, 'reason', 'invalid_time', 'content', left(v_content, 80)); continue;
    end if;

    select * into v_existing from questions where content_key = _content_key(v_content);
    if v_existing.id is not null then
      v_dupes := v_dupes || jsonb_build_object('row', i, 'content', left(v_content, 80), 'existing', v_existing.content);
      continue;
    end if;
    if p_skip_similar then
      v_sim := _similar_questions(v_content, null, 0.75);
      if jsonb_array_length(v_sim) > 0 then
        v_similar := v_similar || jsonb_build_object('row', i, 'content', left(v_content, 80), 'existing', v_sim->0->>'content',
                                                     'similarity', v_sim->0->'similarity');
        continue;
      end if;
    end if;

    insert into questions (content, category, level, answer_type, time_limit, accepted_answers, is_active)
    values (v_content, v_cat, v_lvl, v_type, v_time, case when v_type = 'quiz' then v_acc end, v_active);
    v_inserted := v_inserted + 1;
  end loop;

  return jsonb_build_object('received', i, 'inserted', v_inserted,
                            'duplicates', v_dupes, 'similar', v_similar, 'invalid', v_invalid);
end $$;

-- near-duplicate pairs across the whole bank (GIN trigram index → fine for thousands of rows)
create or replace function public.admin_find_duplicates(p_threshold real default 0.5, p_limit int default 200)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _require_admin();
  perform set_config('pg_trgm.similarity_threshold', greatest(least(coalesce(p_threshold, 0.5), 1), 0.2)::text, true);
  return (select coalesce(jsonb_agg(row_to_json(t) order by t.similarity desc), '[]') from (
    select a.id as a_id, a.content as a_content, a.category as a_category, a.is_active as a_active, a.times_used as a_used,
           b.id as b_id, b.content as b_content, b.category as b_category, b.is_active as b_active, b.times_used as b_used,
           round(similarity(a.content_norm, b.content_norm)::numeric, 2) as similarity
      from questions a
      join questions b on a.content_norm % b.content_norm and a.id < b.id
     order by similarity(a.content_norm, b.content_norm) desc
     limit least(greatest(coalesce(p_limit, 200), 1), 1000)) t);
end $$;

-- ─────────────── permissions ───────────────
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.server_now() to anon, authenticated;
grant execute on function
  public.is_room_member(uuid),
  public.save_profile(text, text, text, text),
  public.create_room(text[], int, int),
  public.join_room(text),
  public.update_settings(uuid, text[], int, int),
  public.set_ready(uuid, boolean),
  public.submit_answer(uuid, text, boolean),
  public.tick(uuid),
  public.press_next(uuid),
  public.dispute_answer(uuid),
  public.confirm_dare(uuid, boolean),
  public.leave_room(uuid),
  public.request_rematch(uuid),
  public.block_user(uuid),
  public.unblock_user(uuid),
  public.report_user(uuid, uuid, text, text),
  public.get_room_state(uuid),
  public.get_next_question(uuid, text[], text[]),
  public.resolve_exhausted(uuid, text, text[]),
  public.question_counts(),
  public.admin_whoami(),
  public.admin_stats(),
  public.admin_list_questions(text, text, text, boolean, text, text, int, int),
  public.admin_upsert_question(uuid, text, text, text, text, int, text[], boolean, boolean),
  public.admin_set_active(uuid[], boolean),
  public.admin_delete_question(uuid),
  public.admin_import_questions(jsonb, boolean),
  public.admin_find_duplicates(real, int)
to authenticated;
