-- 0003a: quiz answers are checked against accepted answers before the free-text filter.
-- (The applied version also created a temporary one-shot seeding helper,
--  tmp_seed_questions, that 0003b dropped right away. It is omitted here; the
--  old question set it loaded was replaced by the 0005 question bank + seed.sql.)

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
  v_now := clock_timestamp();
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
    v_valid := true;
  elsif q.kind = 'quiz' then
    if v_content = '' then
      return jsonb_build_object('ok', false, 'error', 'invalid_answer', 'reason', 'empty');
    end if;
    v_valid := _quiz_correct(v_content, q.accepted);
    if not v_valid then v_problem := 'wrong'; end if;
  else
    v_problem := _answer_problem(v_content);
    if v_problem is not null then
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
