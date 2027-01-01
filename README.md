# Dan's Gaming League Series

A stat tracker for DGLS — a **CS2 Wingman league** played in the Individual Rotating Mixer format. Because teammates rotate randomly every week, standard win/loss records are misleading. This platform surfaces individual skill through rate-based metrics, primarily **ADR (Average Damage per Round)**.

## Documentation

Full reference docs live in [`docs/`](./docs/). Start with [`docs/README.md`](./docs/README.md) for the index. Highlights:

- [`docs/glossary.md`](./docs/glossary.md) — DGLS domain terms + a map of where each concept lives in the code (read this first)
- [`docs/season-lifecycle.md`](./docs/season-lifecycle.md) — how a season runs end to end
- [`docs/patterns.md`](./docs/patterns.md) — cross-cutting conventions every change should follow
- [`docs/recipes.md`](./docs/recipes.md) — step-by-step patterns for common changes
- [`docs/architecture.md`](./docs/architecture.md) — routes, auth, mutation API, database schema, deployment
- [`docs/calculations.md`](./docs/calculations.md) — the formulas behind every stat and ranking
- [`docs/visual-conventions.md`](./docs/visual-conventions.md) — the shared hover/glow/accent CSS system
- [`docs/ehog.md`](./docs/ehog.md) — the EHOG player skill rating engine
- [`docs/demo-ingestion.md`](./docs/demo-ingestion.md) — the CS2 demo upload → parse → stats pipeline

## Tech Stack

- **Frontend:** Next.js 16 (App Router, TypeScript, Tailwind CSS)
- **Backend/Database:** Supabase (PostgreSQL, REST API, DB views)
- **Auth:** NextAuth.js with Steam OpenID
- **Deployment:** Vercel (frontend + a Python function for the EHOG recompute) + Supabase cloud (DB)

## Getting Started

```bash
npm install
npm run dev   # http://localhost:3000
```

Other useful commands:

```bash
npm run build   # production build (also type-checks)
npm run lint    # ESLint
```

**Development shortcut:** When `NODE_ENV=development`, two mock login buttons appear (`Dev: Zach` / `Dev: Dan`) that skip Steam auth entirely and sign you in as a known player. You do not need `STEAM_API_KEY` or `NEXTAUTH_URL` for local dev if you use these.

## Environment Variables

Create `.env.local` at the repo root. (In a Claude Code web session, skip this — a `SessionStart`
hook auto-provisions a local Supabase stack instead when `.env.local` is absent; see
[`docs/e2e.md`](./docs/e2e.md)'s "Claude Code sessions" section.)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key — used only by the browser's Realtime subscriptions (`src/lib/supabase-browser.ts`); it can read just the tables those subscriptions watch. Unset, pages render without live updates |
| `SUPABASE_SERVICE_ROLE_KEY` | Service role key — every server-side read and write (`getAdminClient()`), never sent to the client |
| `NEXTAUTH_URL` | Full base URL, e.g. `http://localhost:3000` |
| `NEXTAUTH_SECRET` | Secret for signing session tokens (any random string locally) |
| `STEAM_API_KEY` | Steam Web API key — fetches player avatars/nicknames |
| `DISCORD_CLIENT_ID` | Discord application client id — self-service Discord account linking (`/api/auth/discord/link`) |
| `DISCORD_CLIENT_SECRET` | Discord application client secret — token exchange in `/api/auth/discord/callback`, server-side only |
| `DISCORD_MATCH_NOTIFICATIONS_WEBHOOK_URL` | Discord incoming webhook URL for the `#announcements` channel — server-live and final-score alerts (`src/lib/discord-notify.ts`) and scrim night announcements (`src/lib/discord-scrim-notify.ts`). Omit to disable; every call site no-ops without it |
| `DISCORD_PUBLIC_KEY` | Discord application public key — verifies incoming slash-command requests to `/api/discord/interactions` (`src/lib/discordInteractions.ts`) |
| `DISCORD_APPLICATION_ID` | Discord application id — used only by `scripts/register-discord-commands.ts` to register/update the slash command definitions |
| `DISCORD_BOT_TOKEN` | Discord bot token — grants/revokes `@Participants` and manages per-player name-color roles (`src/lib/discord-roles.ts`, #397), publishes weekly match threads and closes them once played (`src/lib/discord-threads.ts`, #398), scans each match thread's message history for a shared scheduled event and syncs its start time into `scheduled_at` (`src/lib/discord-event-sync.ts`, #398), and registers slash commands (`scripts/register-discord-commands.ts`); the interactions endpoint itself is verified by `DISCORD_PUBLIC_KEY`, not this token. Needs `Manage Roles`, `Create Public Threads`, `Send Messages in Threads`, `Manage Threads` (to archive/lock a played match's thread), and `Read Message History` (to scan a thread for a shared event), plus a channel-level permission overwrite on each season's `season-{N}` forum channel if it restricts access — with the bot's own role positioned at the top of the server's role hierarchy, above `@Participants` and above where name-color roles get created. Reading guild scheduled events needs no extra permission beyond guild membership |
| `DISCORD_GUILD_ID` | The DGLS Discord server's id — scopes the `@Participants`/name-color role, match-thread, and scheduled-event API calls to the right guild |
| `DISCORD_PARTICIPANTS_ROLE_ID` | The `@Participants` role's id — what `src/lib/discord-roles.ts` grants/revokes |
| `CRON_SECRET` | Bearer token checked by `GET /api/cron/refresh-steam` (Vercel cron) and `POST /api/cron/match-reminder` (Supabase pg_net-triggered). The same value must also be stored in Supabase Vault as the `cron_secret` secret — `schedule_match_reminder()` reads it from there to call the latter endpoint, since a Postgres function has no access to Vercel's env vars. Rotate in both places together; there's no automated sync between them |
| `DATHOST_EMAIL`, `DATHOST_PASSWORD` | DatHost API login for the match server (`src/lib/dathost.ts`) — see [`docs/hosting.md`](./docs/hosting.md) |
| `DATHOST_SERVER_ID` | The shared match server's id. Unset, the hosting auto-triggers are off and matches are run by hand |
| `MATCHZY_CONFIG_SECRET` | Secret guarding the per-match MatchZy config the server fetches (`/api/matches/[id]/matchzy-config`) |
| `INGEST_REMOTE_LOG_SECRET` | Secret MatchZy's remote log presents to `/api/ingest/matchzy-log`. Unset, the server sends no events, so demos aren't pulled automatically |
| `APP_BASE_URL` | Origin the DatHost server and GitHub Actions jobs call the app on |
| `RECOMPUTE_SECRET` | Secret guarding the EHOG recompute endpoint (`api/ehog/recompute.py`) |
| `NEXT_PUBLIC_SITE_URL` | Optional public origin used in page metadata (`src/lib/seo/site.ts`) |
| `CLOUDFLARE_R2_ACCOUNT_ID` | Cloudflare R2 account ID (demo uploads) |
| `CLOUDFLARE_R2_ACCESS_KEY_ID` | Cloudflare R2 access key (demo uploads) |
| `CLOUDFLARE_R2_SECRET_ACCESS_KEY` | Cloudflare R2 secret key (demo uploads) |
| `CLOUDFLARE_R2_BUCKET_NAME` | Cloudflare R2 bucket for uploaded `.dem` files |
| `GITHUB_DISPATCH_TOKEN` | Fine-grained PAT (Actions: write) to dispatch the replay GitHub Actions jobs — see [`docs/replay.md`](./docs/replay.md) |
| `GITHUB_REPO` | `owner/name` of the repo whose Actions to dispatch (e.g. `zgreenhalge/dans-gaming-league-series`) |
| `GITHUB_DISPATCH_REF` | Optional git ref the dispatched Actions run on (default `main`) |
| `REPLAY_AUTO_DISPATCH` | `replay-extract` is auto-dispatched alongside `demo_ingest` on match end (`/api/ingest/matchzy-log`'s `map_result` handler) by default; set to `false` for the manual override (Recap tab / admin dispatch button only) — see [`docs/replay.md`](./docs/replay.md) |

For the route table, schema, API endpoints, and deployment details, see [`docs/architecture.md`](./docs/architecture.md).
