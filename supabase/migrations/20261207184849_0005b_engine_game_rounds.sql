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
