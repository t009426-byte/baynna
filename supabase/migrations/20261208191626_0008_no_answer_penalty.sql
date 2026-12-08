-- 0008: no answer = −1.
-- When a round is scored, every player who sent nothing (time ran out) or pressed
-- skip loses one point. Scores may go below zero. The fastest accepted answer
-- still wins +1 as before.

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

  -- no answer (time-out) or skip → −1
  insert into score_events (room_id, round_id, user_id, category, points, response_ms)
  select g.game_id, g.id, rp.user_id, g.category, -1, null
    from room_players rp
   where rp.room_id = g.game_id
     and not exists (select 1 from answers a
                      where a.round_id = g.id and a.user_id = rp.user_id and not a.skipped);
  update room_players rp set score = rp.score - 1
   where rp.room_id = g.game_id
     and exists (select 1 from score_events se
                  where se.round_id = g.id and se.user_id = rp.user_id and se.points < 0);
end $$;

-- badges count won rounds only (penalty rows have points = −1)
do $$
declare def text; n int;
  old_t constant text := 'from score_events where room_id = p_room and user_id =';
  new_t constant text := 'from score_events where points > 0 and room_id = p_room and user_id =';
begin
  def := pg_get_functiondef('public._badges(uuid, uuid, uuid)'::regprocedure);
  n := (length(def) - length(replace(def, old_t, ''))) / length(old_t);
  if n <> 4 then raise exception '_badges: expected 4 score_events counts, found %', n; end if;
  execute replace(def, old_t, new_t);
end $$;

-- round history tells the clients who lost a point in each round
do $$
declare def text;
  old_t constant text := $q$'is_tiebreaker', x.is_tiebreaker)$q$;
  new_t constant text := $q$'is_tiebreaker', x.is_tiebreaker,
        'penalized', (select coalesce(jsonb_agg(se.user_id), '[]'::jsonb)
                        from score_events se where se.round_id = x.id and se.points < 0))$q$;
begin
  def := pg_get_functiondef('public.get_room_state(uuid)'::regprocedure);
  if (length(def) - length(replace(def, old_t, ''))) / length(old_t) <> 1 then
    raise exception 'get_room_state: history object not found exactly once';
  end if;
  execute replace(def, old_t, new_t);
end $$;
