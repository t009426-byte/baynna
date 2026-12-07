-- ═══════════════════════════════════════════════════════════════
--  بينّا | Baynna — authoritative game logic (server side)
--  • every timestamp comes from the DB clock (clock_timestamp())
--  • the room row is locked (FOR UPDATE) by every mutation → no races
--  • the round state machine is "lazy": clients call tick() at the
--    deadlines they see, the server re-checks the clock and decides.
-- ═══════════════════════════════════════════════════════════════

-- ─────────────── helpers ───────────────
create or replace function public.server_now()
returns timestamptz language sql volatile as $$ select clock_timestamp() $$;

create or replace function public._uid()
returns uuid language plpgsql stable as $$
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  return auth.uid();
end $$;

create or replace function public._bump(p_room uuid)
returns void language sql as $$
  update public.rooms set version = version + 1, updated_at = now() where id = p_room;
$$;

create or replace function public._gen_code()
returns text language plpgsql set search_path = public, extensions as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  c text; b bytea; i int;
begin
  loop
    b := extensions.gen_random_bytes(6);
    c := '';
    for i in 0..5 loop
      c := c || substr(alphabet, 1 + (get_byte(b, i) % length(alphabet)), 1);
    end loop;
    exit when not exists (select 1 from public.rooms where code = c);
  end loop;
  return c;
end $$;

create or replace function public._clean_categories(p text[])
returns text[] language plpgsql immutable as $$
declare v text[];
begin
  select array_agg(distinct c order by c) into v
  from unnest(coalesce(p, '{}')) c
  where c in ('truth','dare','meet','fun','mind','confess');
  if v is null or array_length(v, 1) = 0 then raise exception 'invalid_settings'; end if;
  return v;
end $$;

-- ─────────────── answer validation ───────────────
-- normalise Arabic/English text for comparison
create or replace function public.normalize_answer(t text)
returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(
             translate(lower(coalesce(t, '')),
                       'أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩',
                       'اااايهوي0123456789'),
             '[ً-ْٰـ]', '', 'g'),
           '[^[:alnum:][:space:]]', '', 'g');
$$;

-- comparison key: drop articles (ال / the / a / an) and all spaces
create or replace function public._answer_key(t text)
returns text language sql immutable as $$
  select regexp_replace(
           regexp_replace(
             regexp_replace(' ' || public.normalize_answer(t) || ' ', '\s(the|a|an)\s', ' ', 'g'),
             '\s(و?)ال(\S\S)', ' \1\2', 'g'),
           '\s+', '', 'g');
$$;

create or replace function public._quiz_correct(p_answer text, p_accepted text[])
returns boolean language plpgsql immutable as $$
declare a text; k text; ans text := public._answer_key(p_answer);
begin
  if ans = '' or p_accepted is null then return false; end if;
  foreach a in array p_accepted loop
    k := public._answer_key(a);
    if k = '' then continue; end if;
    if ans = k then return true; end if;
    -- "it's a piano" / "البيانو طبعاً" — contained, but no shotgun lists of guesses
    if char_length(k) >= 3 and position(k in ans) > 0 and char_length(ans) <= char_length(k) + 10 then
      return true;
    end if;
  end loop;
  return false;
end $$;

-- returns NULL when the answer looks like a real attempt, otherwise a reason code
create or replace function public._answer_problem(p text)
returns text language plpgsql immutable as $$
declare
  t text := btrim(coalesce(p, ''));
  ns text;
  letters text;
begin
  if t = '' then return 'empty'; end if;
  ns := regexp_replace(t, '\s', '', 'g');
  -- emoji-only answers are fine ("send an emoji that…")
  if ns ~ '^[\U0001F000-\U0001FAFF←-⇿⌀-⏿☀-➿⬀-⯿️‍❤©®]+$' then
    return null;
  end if;
  letters := regexp_replace(t, '[^[:alpha:]]', '', 'g');
  if letters = '' and t !~ '[0-9٠-٩]' then return 'no_letters'; end if;
  if char_length(ns) < 2 then return 'too_short'; end if;
  if char_length(ns) >= 3 and ns ~ '^(.)\1+$' then return 'gibberish'; end if;
  if lower(ns) ~ '(asdf|sdfg|dfgh|fghj|ghjk|hjkl|qwer|wert|erty|rtyu|tyui|yuio|uiop|zxcv|xcvb|cvbn|vbnm|شسيب|سيبل|يبلا|بلات|ضصثق|صثقف|ثقفغ|قفغع|ئءؤر|ءؤرلا)' then
    return 'gibberish';
  end if;
  if exists (select 1 from regexp_split_to_table(lower(t), '[^a-z]+') w
             where char_length(w) >= 6 and w !~ '[aeiouy]') then
    return 'gibberish';
  end if;
  return null;
end $$;

-- ─────────────── profile ───────────────
create or replace function public.save_profile(p_name text, p_avatar text, p_color text, p_lang text default 'ar')
returns public.profiles language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := _uid();
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_row profiles;
begin
  if char_length(v_name) < 1 or char_length(v_name) > 20 then raise exception 'invalid_name'; end if;
  insert into profiles (id, display_name, avatar, color, lang)
  values (v_uid, v_name, coalesce(nullif(left(p_avatar, 8), ''), '😎'), coalesce(p_color, 'violet'), coalesce(p_lang, 'ar'))
  on conflict (id) do update
    set display_name = excluded.display_name, avatar = excluded.avatar,
        color = excluded.color, lang = excluded.lang, updated_at = now()
  returning * into v_row;
  return v_row;
end $$;

-- ─────────────── rooms ───────────────
create or replace function public.create_room(p_categories text[], p_rounds int, p_level int)
returns text language plpgsql security definer set search_path = public as $$
declare v_uid uuid := _uid(); v_code text; v_room uuid; v_cats text[];
begin
  if not exists (select 1 from profiles where id = v_uid) then raise exception 'profile_required'; end if;
  if (select count(*) from rooms where host_id = v_uid and created_at > now() - interval '10 minutes') >= 12 then
    raise exception 'rate_limited';
  end if;
  v_cats := _clean_categories(p_categories);
  if p_rounds not in (5, 10, 15) or p_level not between 1 and 3 then raise exception 'invalid_settings'; end if;

  -- close my other empty lobbies
  update rooms r set status = 'abandoned', version = version + 1, updated_at = now()
   where r.host_id = v_uid and r.status = 'lobby'
     and (select count(*) from room_players p where p.room_id = r.id) < 2;

  v_code := _gen_code();
  insert into rooms (code, host_id, categories, rounds_total, level)
  values (v_code, v_uid, v_cats, p_rounds, p_level) returning id into v_room;
  insert into room_players (room_id, user_id, seat) values (v_room, v_uid, 1);
  return v_code;
end $$;

-- join by code (or re-enter a room you are already in). Never raises for
-- user errors so that failed attempts are logged (brute-force protection).
create or replace function public.join_room(p_code text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := _uid();
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  r rooms;
  v_count int;
begin
  if not exists (select 1 from profiles where id = v_uid) then
    return jsonb_build_object('ok', false, 'error', 'profile_required');
  end if;
  if (select count(*) from join_attempts where user_id = v_uid and not ok
       and created_at > now() - interval '10 minutes') >= 15 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  select * into r from rooms where code = v_code for update;
  if not found then
    insert into join_attempts (user_id, ok) values (v_uid, false);
    return jsonb_build_object('ok', false, 'error', 'room_not_found');
  end if;

  if exists (select 1 from room_players where room_id = r.id and user_id = v_uid) then
    return jsonb_build_object('ok', true, 'room_id', r.id, 'code', r.code);
  end if;

  if r.status = 'playing' then return jsonb_build_object('ok', false, 'error', 'room_full'); end if;
  if r.status <> 'lobby' or r.created_at < now() - interval '12 hours' then
    return jsonb_build_object('ok', false, 'error', 'room_closed');
  end if;

  select count(*) into v_count from room_players where room_id = r.id;
  if v_count >= 2 then return jsonb_build_object('ok', false, 'error', 'room_full'); end if;

  if exists (select 1 from blocks b join room_players p on p.room_id = r.id
             where (b.blocker_id = p.user_id and b.blocked_id = v_uid)
                or (b.blocker_id = v_uid and b.blocked_id = p.user_id)) then
    return jsonb_build_object('ok', false, 'error', 'blocked');
  end if;

  insert into room_players (room_id, user_id, seat)
  values (r.id, v_uid, case when exists (select 1 from room_players where room_id = r.id and seat = 1) then 2 else 1 end);
  update room_players set ready = false where room_id = r.id;
  insert into join_attempts (user_id, ok) values (v_uid, true);
  perform _bump(r.id);
  return jsonb_build_object('ok', true, 'room_id', r.id, 'code', r.code);
end $$;

create or replace function public._lock_member_room(p_room uuid)
returns public.rooms language plpgsql security definer set search_path = public as $$
declare r rooms;
begin
  select * into r from rooms where id = p_room for update;
  if not found or not exists (select 1 from room_players where room_id = p_room and user_id = auth.uid()) then
    raise exception 'not_member';
  end if;
  return r;
end $$;

create or replace function public.update_settings(p_room uuid, p_categories text[], p_rounds int, p_level int)
returns void language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room); v_cats text[] := _clean_categories(p_categories);
begin
  if r.status <> 'lobby' then raise exception 'room_closed'; end if;
  if p_rounds not in (5, 10, 15) or p_level not between 1 and 3 then raise exception 'invalid_settings'; end if;
  if r.categories = v_cats and r.rounds_total = p_rounds and r.level = p_level then return; end if;
  update rooms set categories = v_cats, rounds_total = p_rounds, level = p_level where id = p_room;
  -- any change must be approved again by BOTH players
  update room_players set ready = false where room_id = p_room;
  perform _bump(p_room);
end $$;

create or replace function public.set_ready(p_room uuid, p_ready boolean)
returns void language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room);
begin
  if r.status <> 'lobby' then raise exception 'room_closed'; end if;
  update room_players set ready = p_ready where room_id = p_room and user_id = auth.uid();
  if (select count(*) from room_players where room_id = p_room and ready) = 2 then
    perform _start_match(p_room);
  end if;
  perform _bump(p_room);
end $$;

-- ─────────────── match engine ───────────────
create or replace function public._pick_question(p_room uuid, p_tie boolean)
returns public.questions language plpgsql set search_path = public as $$
declare r rooms; v_cat text; q questions;
begin
  select * into r from rooms where id = p_room;

  if p_tie then  -- decisive round: prefer a quiz with a single correct answer
    select * into q from questions x
     where x.active and x.kind = 'quiz' and x.level <= greatest(r.level, 2)
       and not exists (select 1 from rounds u where u.room_id = p_room and u.question_id = x.id)
     order by random() limit 1;
    if q.id is not null then return q; end if;
  end if;

  -- pick a category uniformly among the chosen ones that still have unused questions
  select c into v_cat from unnest(r.categories) c
   where exists (select 1 from questions x
                  where x.active and x.category = c and x.level <= r.level
                    and not exists (select 1 from rounds u where u.room_id = p_room and u.question_id = x.id))
   order by random() limit 1;

  if v_cat is not null then
    select * into q from questions x
     where x.active and x.category = v_cat and x.level <= r.level
       and not exists (select 1 from rounds u where u.room_id = p_room and u.question_id = x.id)
     order by (case when x.level = r.level then random() * 0.55 else random() end) limit 1;
  else
    select * into q from questions x
     where x.active and x.level <= r.level
       and not exists (select 1 from rounds u where u.room_id = p_room and u.question_id = x.id)
     order by random() limit 1;
  end if;
  if q.id is null then raise exception 'no_questions'; end if;
  return q;
end $$;

create or replace function public._new_round(p_room uuid, p_tie boolean)
returns void language plpgsql set search_path = public as $$
declare
  q questions := _pick_question(p_room, p_tie);
  v_num smallint;
  -- lead time: 3-2-1 countdown (+ room for the previous round's result banner)
  v_start timestamptz := clock_timestamp() + case when (select current_round from rooms where id = p_room) = 0
                                                  then interval '3.6 seconds' else interval '6 seconds' end;
begin
  update rooms set current_round = current_round + 1 where id = p_room returning current_round into v_num;
  insert into rounds (room_id, number, question_id, category, is_tiebreaker, starts_at, ends_at)
  values (p_room, v_num, q.id, q.category, p_tie, v_start, v_start + interval '20 seconds');
end $$;

create or replace function public._start_match(p_room uuid)
returns void language plpgsql set search_path = public as $$
begin
  update rooms set status = 'playing', started_at = now(), current_round = 0,
                   winner_id = null, is_draw = false, forfeit_by = null
   where id = p_room;
  update room_players set score = 0, disputes_left = 3, next_round_ack = 0, wants_rematch = false
   where room_id = p_room;
  perform _new_round(p_room, false);
end $$;

create or replace function public._reveal(p_round uuid)
returns void language plpgsql set search_path = public as $$
declare v_kind text;
begin
  select q.kind into v_kind from rounds rd join questions q on q.id = rd.question_id where rd.id = p_round;
  update rounds set status = 'reveal',
         reveal_ends_at = clock_timestamp() + case when v_kind = 'action' then interval '20 seconds' else interval '12 seconds' end
   where id = p_round and status = 'answering';
end $$;

create or replace function public._score_round(p_round uuid)
returns void language plpgsql set search_path = public as $$
declare rd rounds; v_kind text; v_winner uuid; v_ms int;
begin
  select * into rd from rounds where id = p_round for update;
  if rd.status = 'scored' then return; end if;
  select kind into v_kind from questions where id = rd.question_id;

  -- fastest ACCEPTED answer wins (server-stamped submitted_at)
  select a.user_id, a.response_ms into v_winner, v_ms
    from answers a
   where a.round_id = rd.id and not a.skipped
     and case when v_kind = 'action' then coalesce(a.confirmed, false)
              else a.auto_valid and not a.disputed end
   order by a.submitted_at asc
   limit 1;

  update rounds set status = 'scored', winner_id = v_winner where id = rd.id;
  if v_winner is not null then
    update room_players set score = score + 1 where room_id = rd.room_id and user_id = v_winner;
    insert into score_events (room_id, round_id, user_id, category, points, response_ms)
    values (rd.room_id, rd.id, v_winner, rd.category, 1, v_ms);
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

  select count(*) into v_rounds from rounds where room_id = p_room;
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
    update rooms set status = 'abandoned', finished_at = now() where id = p_room;
    return;
  end if;

  if p_forfeit_by is not null then
    v_winner := case when p_forfeit_by = p1.user_id then p2.user_id else p1.user_id end;
  elsif p1.score > p2.score then v_winner := p1.user_id;
  elsif p2.score > p1.score then v_winner := p2.user_id;
  else v_draw := true;
  end if;

  update rooms set status = 'finished', finished_at = now(), winner_id = v_winner,
                   is_draw = v_draw, forfeit_by = p_forfeit_by
   where id = p_room;

  select * into pr1 from profiles where id = p1.user_id;
  select * into pr2 from profiles where id = p2.user_id;
  select count(*) into v_rounds from rounds where room_id = p_room and status = 'scored';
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

create or replace function public._advance(p_room uuid, p_round uuid)
returns void language plpgsql set search_path = public as $$
declare r rooms; v_regular int; v_ties int; v_distinct int;
begin
  perform _score_round(p_round);
  select * into r from rooms where id = p_room;
  select count(*) filter (where not is_tiebreaker), count(*) filter (where is_tiebreaker)
    into v_regular, v_ties from rounds where room_id = p_room;
  if v_regular < r.rounds_total then
    perform _new_round(p_room, false);
  else
    select count(distinct score) into v_distinct from room_players where room_id = p_room;
    if v_distinct = 1 and v_ties < 3 then
      perform _new_round(p_room, true);      -- sudden-death decider
    else
      perform _finish(p_room, null);
    end if;
  end if;
end $$;

-- ─────────────── player actions during a match ───────────────
create or replace function public.submit_answer(p_round uuid, p_content text, p_skip boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := _uid();
  v_now timestamptz;
  v_room uuid;
  rd rounds; q questions;
  v_content text := btrim(coalesce(p_content, ''));
  v_problem text; v_valid boolean := false; v_count int;
begin
  select room_id into v_room from rounds where id = p_round;
  if v_room is null then raise exception 'round_not_found'; end if;
  perform _lock_member_room(v_room);
  v_now := clock_timestamp();                       -- stamped AFTER acquiring the lock
  select * into rd from rounds where id = p_round;

  if rd.status <> 'answering' then raise exception 'round_closed'; end if;
  if v_now < rd.starts_at - interval '200 milliseconds' then raise exception 'too_early'; end if;
  if v_now > rd.ends_at + interval '1 second' then raise exception 'time_up'; end if;
  if exists (select 1 from answers where round_id = rd.id and user_id = v_uid) then raise exception 'already_answered'; end if;
  if char_length(v_content) > 280 then raise exception 'too_long'; end if;

  select * into q from questions where id = rd.question_id;
  if p_skip then
    v_content := ''; v_problem := 'skipped';
  elsif q.kind = 'action' then
    v_valid := true;                                -- needs the opponent's confirmation at reveal
  elsif q.kind = 'quiz' then
    -- quiz: any non-empty attempt is final and auto-checked (single letters/digits allowed)
    if v_content = '' then
      return jsonb_build_object('ok', false, 'error', 'invalid_answer', 'reason', 'empty');
    end if;
    v_valid := _quiz_correct(v_content, q.accepted);
    if not v_valid then v_problem := 'wrong'; end if;
  else
    v_problem := _answer_problem(v_content);
    if v_problem is not null then
      -- empty / random → not recorded, player may try again
      return jsonb_build_object('ok', false, 'error', 'invalid_answer', 'reason', v_problem);
    end if;
    v_valid := true;
  end if;

  insert into answers (round_id, room_id, user_id, content, skipped, submitted_at, response_ms, auto_valid, invalid_reason)
  values (rd.id, rd.room_id, v_uid, v_content, p_skip, v_now,
          greatest(0, (extract(epoch from (v_now - rd.starts_at)) * 1000)::int), v_valid, v_problem);

  select count(*) into v_count from answers where round_id = rd.id;
  if v_count >= 2 then perform _reveal(rd.id); end if;
  perform _bump(rd.room_id);
  return jsonb_build_object('ok', true);
end $$;

-- idempotent clock check: reveal / score / next round / finish
create or replace function public.tick(p_room uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room); rd rounds; v_now timestamptz := clock_timestamp(); v_n int; v_changed boolean := false;
begin
  if r.status <> 'playing' then return; end if;
  select * into rd from rounds where room_id = p_room and number = r.current_round;
  if rd.status = 'answering' then
    select count(*) into v_n from answers where round_id = rd.id;
    if v_now > rd.ends_at + interval '1 second' or v_n >= 2 then
      perform _reveal(rd.id); v_changed := true;
    end if;
  elsif rd.status = 'reveal' then
    select count(*) into v_n from room_players where room_id = p_room and next_round_ack >= rd.number;
    if v_now >= rd.reveal_ends_at or v_n >= 2 then
      perform _advance(p_room, rd.id); v_changed := true;
    end if;
  end if;
  if v_changed then perform _bump(p_room); end if;
end $$;

-- "next" button during reveal (both pressed → advance immediately)
create or replace function public.press_next(p_round uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_room uuid; rd rounds; v_kind text;
begin
  select room_id into v_room from rounds where id = p_round;
  perform _lock_member_room(v_room);
  select * into rd from rounds where id = p_round;
  if rd.status <> 'reveal' then return; end if;
  select kind into v_kind from questions where id = rd.question_id;
  if v_kind = 'action' and exists (
      select 1 from answers a where a.round_id = rd.id and a.user_id <> auth.uid()
        and not a.skipped and a.confirmed is null) then
    raise exception 'confirm_first';
  end if;
  update room_players set next_round_ack = rd.number where room_id = rd.room_id and user_id = auth.uid();
  perform _bump(rd.room_id);
  perform tick(rd.room_id);
end $$;

-- object to a non-serious answer of the opponent (max 3 per match)
create or replace function public.dispute_answer(p_round uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_room uuid; rd rounds; v_kind text; a answers;
begin
  select room_id into v_room from rounds where id = p_round;
  perform _lock_member_room(v_room);
  select * into rd from rounds where id = p_round;
  if rd.status <> 'reveal' then raise exception 'round_closed'; end if;
  select kind into v_kind from questions where id = rd.question_id;
  if v_kind <> 'answer' then raise exception 'not_disputable'; end if;
  select * into a from answers where round_id = rd.id and user_id <> auth.uid();
  if a.id is null or a.skipped then raise exception 'nothing_to_dispute'; end if;
  if a.disputed then return; end if;
  if (select disputes_left from room_players where room_id = rd.room_id and user_id = auth.uid()) <= 0 then
    raise exception 'no_disputes_left';
  end if;
  update answers set disputed = true where id = a.id;
  update room_players set disputes_left = disputes_left - 1 where room_id = rd.room_id and user_id = auth.uid();
  perform _bump(rd.room_id);
end $$;

-- confirm (or reject) that the opponent really completed the dare
create or replace function public.confirm_dare(p_round uuid, p_ok boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_room uuid; rd rounds; v_kind text; a answers;
begin
  select room_id into v_room from rounds where id = p_round;
  perform _lock_member_room(v_room);
  select * into rd from rounds where id = p_round;
  if rd.status <> 'reveal' then raise exception 'round_closed'; end if;
  select kind into v_kind from questions where id = rd.question_id;
  if v_kind <> 'action' then raise exception 'not_a_dare'; end if;
  select * into a from answers where round_id = rd.id and user_id <> auth.uid();
  if a.id is null or a.skipped then raise exception 'nothing_to_confirm'; end if;
  if a.confirmed is not null then raise exception 'already_decided'; end if;
  update answers set confirmed = p_ok where id = a.id;
  perform _bump(rd.room_id);
end $$;

-- leave at any time (lobby: free the seat · match: forfeit)
create or replace function public.leave_room(p_room uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room); v_uid uuid := auth.uid();
begin
  if r.status = 'lobby' then
    delete from room_players where room_id = p_room and user_id = v_uid;
    if not exists (select 1 from room_players where room_id = p_room) then
      update rooms set status = 'abandoned' where id = p_room;
    elsif r.host_id = v_uid then
      update rooms set host_id = (select user_id from room_players where room_id = p_room limit 1) where id = p_room;
    end if;
    update room_players set ready = false where room_id = p_room;
  elsif r.status = 'playing' then
    update room_players set left_at = now() where room_id = p_room and user_id = v_uid;
    perform _finish(p_room, v_uid);
  else
    update room_players set left_at = now() where room_id = p_room and user_id = v_uid;
  end if;
  perform _bump(p_room);
end $$;

create or replace function public.request_rematch(p_room uuid)
returns text language plpgsql security definer set search_path = public as $$
declare r rooms := _lock_member_room(p_room); v_code text; v_new uuid;
begin
  if r.status <> 'finished' then raise exception 'room_closed'; end if;
  if r.rematch_code is not null then return r.rematch_code; end if;
  if exists (select 1 from room_players where room_id = p_room and left_at is not null) then
    raise exception 'opponent_left';
  end if;
  update room_players set wants_rematch = true where room_id = p_room and user_id = auth.uid();
  if (select count(*) from room_players where room_id = p_room and wants_rematch) = 2 then
    v_code := _gen_code();
    insert into rooms (code, host_id, categories, rounds_total, level)
    values (v_code, r.host_id, r.categories, r.rounds_total, r.level) returning id into v_new;
    insert into room_players (room_id, user_id, seat)
      select v_new, user_id, seat from room_players where room_id = p_room;
    update rooms set rematch_code = v_code where id = p_room;
  end if;
  perform _bump(p_room);
  return v_code;
end $$;

-- ─────────────── safety ───────────────
create or replace function public.block_user(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_user = _uid() then return; end if;
  insert into blocks (blocker_id, blocked_id) values (auth.uid(), p_user) on conflict do nothing;
end $$;

create or replace function public.unblock_user(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from blocks where blocker_id = _uid() and blocked_id = p_user;
end $$;

create or replace function public.report_user(p_user uuid, p_room uuid, p_reason text, p_details text)
returns void language plpgsql security definer set search_path = public as $$
declare v_uid uuid := _uid();
begin
  -- you can only report someone you actually played with
  if not exists (select 1 from room_players a join room_players b on a.room_id = b.room_id
                  where a.user_id = v_uid and b.user_id = p_user and a.room_id = p_room) then
    raise exception 'not_member';
  end if;
  if (select count(*) from reports where reporter_id = v_uid and created_at > now() - interval '1 day') >= 20 then
    raise exception 'rate_limited';
  end if;
  insert into reports (reporter_id, reported_id, room_id, reason, details)
  values (v_uid, p_user, p_room, p_reason, left(p_details, 500));
end $$;

-- ─────────────── the single read model the client renders ───────────────
create or replace function public.get_room_state(p_room uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := _uid();
  v_now timestamptz := clock_timestamp();
  r rooms; rd rounds; q questions;
  v_round jsonb; v_show_q boolean; v_revealed boolean;
begin
  select * into r from rooms where id = p_room;
  if not found or not exists (select 1 from room_players where room_id = p_room and user_id = v_uid) then
    raise exception 'not_member';
  end if;

  if r.current_round > 0 then
    select * into rd from rounds where room_id = p_room and number = r.current_round;
    select * into q from questions where id = rd.question_id;
    -- the question is only released when the round starts (same moment for both)
    v_show_q := v_now >= rd.starts_at - interval '250 milliseconds';
    v_revealed := rd.status <> 'answering';
    v_round := jsonb_build_object(
      'id', rd.id, 'number', rd.number, 'is_tiebreaker', rd.is_tiebreaker, 'status', rd.status,
      'category', rd.category, 'starts_at', rd.starts_at, 'ends_at', rd.ends_at,
      'reveal_ends_at', rd.reveal_ends_at, 'winner_id', rd.winner_id,
      'question', case when v_show_q then jsonb_build_object(
          'id', q.id, 'category', q.category, 'level', q.level, 'kind', q.kind,
          'text_ar', q.text_ar, 'text_en', q.text_en,
          'accepted', case when v_revealed and q.kind = 'quiz' then to_jsonb(q.accepted[1:2]) end) end,
      'answers', (select coalesce(jsonb_agg(jsonb_build_object(
          'user_id', a.user_id,
          'skipped', a.skipped,
          'content', case when a.user_id = v_uid or v_revealed then a.content end,
          'response_ms', case when a.user_id = v_uid or v_revealed then a.response_ms end,
          'auto_valid', case when v_revealed then a.auto_valid end,
          'invalid_reason', case when v_revealed then a.invalid_reason end,
          'disputed', a.disputed,
          'confirmed', a.confirmed)), '[]'::jsonb)
        from answers a where a.round_id = rd.id));
  end if;

  return jsonb_build_object(
    'server_now', v_now,
    'me', v_uid,
    'room', jsonb_build_object(
      'id', r.id, 'code', r.code, 'status', r.status, 'host_id', r.host_id,
      'categories', r.categories, 'rounds_total', r.rounds_total, 'level', r.level,
      'current_round', r.current_round, 'winner_id', r.winner_id, 'is_draw', r.is_draw,
      'forfeit_by', r.forfeit_by, 'rematch_code', r.rematch_code, 'version', r.version),
    'players', (select coalesce(jsonb_agg(jsonb_build_object(
        'user_id', p.user_id, 'seat', p.seat, 'name', pr.display_name, 'avatar', pr.avatar,
        'color', pr.color, 'ready', p.ready, 'score', p.score, 'disputes_left', p.disputes_left,
        'next_round_ack', p.next_round_ack, 'wants_rematch', p.wants_rematch,
        'left', p.left_at is not null, 'wins', pr.wins) order by p.seat), '[]'::jsonb)
      from room_players p join profiles pr on pr.id = p.user_id where p.room_id = p_room),
    'round', v_round,
    'history', (select coalesce(jsonb_agg(jsonb_build_object(
        'number', x.number, 'winner_id', x.winner_id, 'category', x.category, 'is_tiebreaker', x.is_tiebreaker)
        order by x.number), '[]'::jsonb)
      from rounds x where x.room_id = p_room and x.status = 'scored'),
    'results', case when r.status = 'finished' then
      (select jsonb_agg(jsonb_build_object('user_id', m.user_id, 'badges', m.badges, 'outcome', m.outcome,
                                           'my_score', m.my_score, 'opp_score', m.opp_score))
         from match_results m where m.room_id = p_room) end
  );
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
  public.get_room_state(uuid)
to authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
