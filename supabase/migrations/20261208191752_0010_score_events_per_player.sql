-- 0010: a round can now produce more than one score event (winner +1 and/or −1
-- penalties), so the ledger is unique per player per round instead of per round.
alter table public.score_events drop constraint score_events_round_id_key;
alter table public.score_events add constraint score_events_round_user_key unique (round_id, user_id);
