# بينّا | Baynna

لعبة اجتماعية أونلاين 1 ضد 1: تدعو صديقك برابط أو كود، تظهر نفس الأسئلة للطرفين في نفس اللحظة، وأسرع إجابة مقبولة تكسب النقطة.
A real-time 1v1 social game: invite a friend by link/code, both see the same question at the same moment, fastest accepted answer scores.

**Stack:** React 19 + TypeScript · Tailwind CSS v4 · Framer Motion · Supabase (Postgres, Auth, Realtime) · PWA (vite-plugin-pwa)

## Run

```bash
npm install
cp .env.example .env.local   # already filled for project "challenge-me"
npm run dev                  # http://localhost:5173
```

**Required once:** Supabase Dashboard → Authentication → Sign In / Providers → **Allow anonymous sign-ins** → Save.
(Players join with just a name + avatar — no email, no password, no download.)

Production builds (Vercel) read the public Supabase URL + publishable key from the committed `.env.production`; anything set in Vercel → Environment Variables overrides it.

Build / deploy as a static site: `npm run build` → `dist/` (Vercel `vercel.json` and Netlify `_redirects` included for SPA routes like `/r/ABC123`).

## Database (`supabase/`)

Migration files use the same versions as the project's migration history, so the GitHub integration only ever applies *new* files.

| file | content |
|---|---|
| `20261207180526_0001_schema.sql` | tables: profiles, rooms, room_players, answers, score_events, match_results, blocks, reports, join_attempts · RLS |
| `20261207180656_0002_game_logic.sql` | all game rules as SECURITY DEFINER RPCs |
| `20261207181312_0003a_…` / `…181336_0003b_…` | quiz-answer fix (+ a temporary seeding helper, dropped right away) |
| `20261207182606_0004_pin_search_path.sql` | security-advisor fix |
| `20261207184756_0005a_…` → `…184935_0005c_…` | question bank: `questions`, `game_rounds`, `pair_questions`, `admins`, `get_next_question`, `resolve_exhausted`, admin RPCs |
| `20261207192854_0006_auto_enable_rls.sql` | event trigger `ensure_rls`: every new table in `public` gets Row Level Security turned on automatically |
| `20261208191328_0007_text_questions_30s.sql` | written-answer questions get 30 s (dares 30 s, quick-wit 15 s) |
| `20261208191626_0008_…` → `…191752_0010_…` | no answer or skip = −1 point (scores may go negative); badges count won rounds only; score ledger unique per player per round |
| `20261208191925_0011_quiz_questions_20s.sql` | quick-wit (quiz) questions get 20 s |
| `seed.sql` | **300 Gulf-Arabic questions** — re-runnable (`on conflict (content_key) do nothing`) |
| `config.toml` | CLI / GitHub-integration config (anonymous sign-ins on, seed enabled) |

### Deploying database changes from GitHub

The repo is linked to the Supabase project through the GitHub integration (Project Settings → Integrations → GitHub, working directory `.`, production branch `main`, **Deploy to production** on). To change the database:

1. Add a new file `supabase/migrations/<YYYYMMDDHHMMSS>_<name>.sql` with a timestamp later than the last one (never edit an applied file).
2. Push / merge to `main` → Supabase applies it to the project.

Only migrations are deployed to production; Auth settings and `seed.sql` are not (load the seed once with the SQL editor or `psql "$DB_URL" -f supabase/seed.sql`).

## Question bank

| category | total | light | medium | bold |
|---|---|---|---|---|
| truth · صراحة | 75 | 28 | 27 | 20 |
| dare · تحدي | 75 | 28 | 27 | 20 |
| meet · تعارف | 60 | 25 | 22 | 13 |
| confess · اعترافات | 45 | 15 | 15 | 15 |
| fun · ضحك | 30 | 12 | 10 | 8 |
| mind · سرعة بديهة | 15 | 5 | 6 | 4 |

- Source of truth: `scripts/bank_gulf.mjs` → `npm run gen:questions` validates counts / placeholders / exact + near duplicates and rewrites `supabase/seed.sql` and `supabase/seed/questions.json`. Load with `psql "$DB_URL" -f supabase/seed.sql` (or paste into the SQL editor).
- `content_key` (normalised text: hamza, ة/ه, ى/ي, tashkeel, punctuation) is **unique**, so the same question can never be stored twice; `content_norm` has a trigram index for search + similarity.
- **No repeats.** `get_next_question(game, categories, levels)` locks the room, then the player pair, picks a random active question that was neither used in this game (`UNIQUE(game_id, question_id)`) **nor ever played by these two friends in any previous match** (`pair_questions`), and inserts the round (`UNIQUE(game_id, round_number)`) in the same transaction. A second caller gets the already-created round back.
- **Same question, same moment.** The new round is broadcast on `room:<id>` (`round_started`) with a server `starts_at` ≈600 ms ahead; `get_room_state` releases the text only from that moment. Check it: `npm run test:realtime -- <room-id>`.
- **Out of questions** → the room shows "change category" (with fresh counts per category) or "end match"; nothing is repeated.

### Admin dashboard (`/admin`)

Open `/admin` once to see your user id, then make yourself an admin in the SQL editor:

```sql
insert into public.admins (user_id) values ('<your-user-id>');
```

Search (Arabic-normalised), filter by category / level / type / active, sort, bulk activate/deactivate, add & edit with duplicate/similarity warning, CSV/JSON import (`content,category,level,answer_type,time_limit,accepted_answers,is_active`, Arabic headers accepted, answers separated by `|`), CSV export, duplicate scan, usage & most-skipped stats. Paging is server-side, so it stays fast with thousands of questions.

## How fairness & security work

- **Server is the referee.** Clients never write tables; every action is an RPC that locks the room row (`FOR UPDATE`), checks membership and validates.
- **Server clock only.** Round `starts_at/ends_at` and each answer's `submitted_at` come from `clock_timestamp()`. Clients sync their offset (`server_now()`, lowest-RTT sample) just to *display* timers.
- **No peeking.** The question text is released by `get_room_state` only at `starts_at` (and broadcast just before it); the opponent's answer is hidden until reveal; `questions`/`answers` tables are not readable directly (quiz answers can't be scraped).
- **Lazy state machine.** At each deadline the clients call `tick()`; the server checks its own clock and reveals / scores / starts the next round / finishes. Idempotent and race-free.
- **Accepted answers.** Empty / keyboard-mash / repeated-char answers are rejected (both client & server); quiz answers are auto-checked with Arabic normalisation (أ/إ/آ, ة/ه, ى/ي, tashkeel, «ال», Arabic digits); free answers can be **objected** to (3 per match) and dares need the **opponent's confirmation**.
- **No answer = −1.** If time runs out with nothing sent, or a player presses skip, they lose a point (scores can go below zero).
- **Ties** → up to 3 sudden-death quiz rounds, then a draw.
- **Private rooms:** 6-char codes from a 31-symbol alphabet, max 2 players, room locks once the match starts, brute-force limit (15 failed codes / 10 min), blocked users can't join each other.
- **Reconnect:** Realtime re-subscribe + `online`/`visibilitychange` + 2 s heartbeat re-read state; the match keeps running on the server clock while a player is offline.
- **Privacy:** skip any question, leave any time (counts as forfeit), report/block from the ⋯ menu, the shared result card contains scores & badges only — never answers.

## Structure

```
src/
  lib/       supabase client, api (RPC wrappers), clock (server sync), fx (sound+haptics), validate, share (invite + result card)
  i18n/      Arabic (RTL) + English dictionaries
  hooks/     session (anonymous auth + profile), useRoom (realtime sync, deadlines, presence, typing, reactions)
  pages/     Home · Room → Lobby / Game / Results
  components/ glass UI kit, circular timer, profile & safety sheets, toasts
```
