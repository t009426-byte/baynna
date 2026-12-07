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
