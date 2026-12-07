-- ═══════════════════════════════════════════════════════════════
--  بينّا | Baynna — schema
--  All writes go through SECURITY DEFINER RPCs (0002_game_logic.sql).
--  Clients may only SELECT what RLS allows; answers & questions are
--  never directly readable (prevents peeking / cheating).
-- ═══════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ─── Users (profiles linked to Supabase Auth; anonymous users allowed) ───
create table public.profiles (
  id             uuid primary key references auth.users(id) on delete cascade,
  display_name   text not null check (char_length(display_name) between 1 and 20),
  avatar         text not null default '😎' check (char_length(avatar) <= 8),
  color          text not null default 'violet' check (color in ('violet','pink','cyan','amber','lime','rose')),
  lang           text not null default 'ar' check (lang in ('ar','en')),
  matches_played int  not null default 0,
  wins           int  not null default 0,
  losses         int  not null default 0,
  draws          int  not null default 0,
  total_points   int  not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- ─── Question bank ───
create table public.questions (
  id        serial primary key,
  category  text not null check (category in ('truth','dare','meet','fun','mind','confess')),
  level     smallint not null check (level between 1 and 3),       -- 1 light · 2 medium · 3 bold
  kind      text not null default 'answer' check (kind in ('answer','action','quiz')),
  text_ar   text not null,
  text_en   text not null,
  accepted  text[],                                                -- quiz: accepted answers (normalized on compare)
  active    boolean not null default true,
  unique (text_ar)
);
create index questions_pick_idx on public.questions (category, level) where active;

-- ─── Rooms ───
create table public.rooms (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique,
  host_id        uuid not null references public.profiles(id) on delete cascade,
  status         text not null default 'lobby' check (status in ('lobby','playing','finished','abandoned')),
  categories     text[] not null default array['truth','meet','fun','mind'],
  rounds_total   smallint not null default 10 check (rounds_total in (5,10,15)),
  level          smallint not null default 1 check (level between 1 and 3),
  current_round  smallint not null default 0,
  winner_id      uuid references public.profiles(id) on delete set null,
  is_draw        boolean not null default false,
  forfeit_by     uuid references public.profiles(id) on delete set null,
  rematch_code   text,
  version        bigint not null default 0,          -- bumped on every change → realtime ping
  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  finished_at    timestamptz,
  updated_at     timestamptz not null default now()
);

-- ─── Players in a room (max 2) ───
create table public.room_players (
  room_id        uuid not null references public.rooms(id) on delete cascade,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  seat           smallint not null check (seat in (1,2)),
  ready          boolean not null default false,
  score          int not null default 0,
  disputes_left  smallint not null default 3,
  next_round_ack smallint not null default 0,         -- pressed "next" for this round number
  wants_rematch  boolean not null default false,
  left_at        timestamptz,
  joined_at      timestamptz not null default now(),
  primary key (room_id, user_id),
  unique (room_id, seat)
);
create index room_players_user_idx on public.room_players (user_id);

-- ─── Rounds ───
create table public.rounds (
  id              uuid primary key default gen_random_uuid(),
  room_id         uuid not null references public.rooms(id) on delete cascade,
  number          smallint not null,
  question_id     int not null references public.questions(id),
  category        text not null,
  is_tiebreaker   boolean not null default false,
  status          text not null default 'answering' check (status in ('answering','reveal','scored')),
  starts_at       timestamptz not null,               -- server time; after the 3-2-1 countdown
  ends_at         timestamptz not null,               -- starts_at + 20s
  reveal_ends_at  timestamptz,
  winner_id       uuid references public.profiles(id) on delete set null,
  unique (room_id, number),
  unique (room_id, question_id)                        -- no repeated question inside a match
);

-- ─── Answers (secret until reveal; server-stamped time) ───
create table public.answers (
  id            uuid primary key default gen_random_uuid(),
  round_id      uuid not null references public.rounds(id) on delete cascade,
  room_id       uuid not null references public.rooms(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  content       text not null default '' check (char_length(content) <= 280),
  skipped       boolean not null default false,
  submitted_at  timestamptz not null default clock_timestamp(),
  response_ms   int not null,
  auto_valid    boolean not null default false,        -- server validation result
  invalid_reason text,
  disputed      boolean not null default false,        -- opponent objected (non-serious answer)
  confirmed     boolean,                               -- dares: opponent confirms completion
  unique (round_id, user_id)
);

-- ─── Points ledger ───
create table public.score_events (
  id          bigserial primary key,
  room_id     uuid not null references public.rooms(id) on delete cascade,
  round_id    uuid not null references public.rounds(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  category    text not null,
  points      int not null default 1,
  response_ms int not null,
  created_at  timestamptz not null default now(),
  unique (round_id)
);

-- ─── Match results (one row per player — powers history & stats) ───
create table public.match_results (
  id               uuid primary key default gen_random_uuid(),
  room_id          uuid not null references public.rooms(id) on delete cascade,
  user_id          uuid not null references public.profiles(id) on delete cascade,
  opponent_id      uuid references public.profiles(id) on delete set null,
  opponent_name    text not null,
  opponent_avatar  text not null,
  my_score         int not null,
  opp_score        int not null,
  outcome          text not null check (outcome in ('win','loss','draw')),
  forfeit          boolean not null default false,
  badges           text[] not null default '{}',
  rounds_played    int not null default 0,
  created_at       timestamptz not null default now(),
  unique (room_id, user_id)
);
create index match_results_user_idx on public.match_results (user_id, created_at desc);

-- ─── Safety: blocks & reports ───
create table public.blocks (
  blocker_id  uuid not null references public.profiles(id) on delete cascade,
  blocked_id  uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

create table public.reports (
  id           bigserial primary key,
  reporter_id  uuid not null references public.profiles(id) on delete cascade,
  reported_id  uuid not null references public.profiles(id) on delete cascade,
  room_id      uuid references public.rooms(id) on delete set null,
  reason       text not null check (reason in ('abuse','inappropriate','spam','cheating','other')),
  details      text check (char_length(details) <= 500),
  created_at   timestamptz not null default now()
);

-- ─── Brute-force protection for room codes ───
create table public.join_attempts (
  id         bigserial primary key,
  user_id    uuid not null,
  ok         boolean not null,
  created_at timestamptz not null default now()
);
create index join_attempts_user_idx on public.join_attempts (user_id, created_at desc);

-- ═══ Row Level Security ═══
alter table public.profiles      enable row level security;
alter table public.questions     enable row level security;
alter table public.rooms         enable row level security;
alter table public.room_players  enable row level security;
alter table public.rounds        enable row level security;
alter table public.answers       enable row level security;
alter table public.score_events  enable row level security;
alter table public.match_results enable row level security;
alter table public.blocks        enable row level security;
alter table public.reports       enable row level security;
alter table public.join_attempts enable row level security;

create or replace function public.is_room_member(p_room uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from room_players where room_id = p_room and user_id = auth.uid());
$$;

-- profiles: own row, plus anyone who shares a room with you (name/avatar only matter)
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or exists (
    select 1 from room_players a join room_players b on a.room_id = b.room_id
    where a.user_id = auth.uid() and b.user_id = profiles.id));

-- rooms / players / rounds: members only (needed for Realtime postgres_changes)
create policy rooms_select   on public.rooms        for select to authenticated using (public.is_room_member(id));
create policy players_select on public.room_players for select to authenticated using (public.is_room_member(room_id));
create policy rounds_select  on public.rounds       for select to authenticated using (public.is_room_member(room_id));

-- results / blocks: own rows only
create policy results_select on public.match_results for select to authenticated using (user_id = auth.uid());
create policy blocks_select  on public.blocks        for select to authenticated using (blocker_id = auth.uid());

-- questions, answers, score_events, reports, join_attempts: NO direct access (RPC only)
revoke all on public.questions, public.answers, public.reports, public.join_attempts from anon, authenticated;
revoke insert, update, delete on all tables in schema public from anon, authenticated;

-- Realtime: clients listen to their room row; every RPC bumps rooms.version
alter publication supabase_realtime add table public.rooms;
