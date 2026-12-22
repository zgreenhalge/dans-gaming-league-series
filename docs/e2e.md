# End-to-end tests (Playwright)

`e2e/` holds Playwright coverage for DGLS's highest-risk multi-stage flows — sequences that span
more than one request/response and can't be locked down by a `queries-*.test.ts`-style unit test
alone (`season-schedule.spec.ts`), and the home page composed end to end — signed out, signed in,
and between seasons (`home.spec.ts`), the week, round and group pages against a seeded gauntlet —
the walk between them, collapsible group sections, canonical-URL redirects, 404s, Open Graph
metadata and images, and the phone-width layout (`gauntlet-stages.spec.ts`), and scrim nights from the calendar
through the lobby (`scrims.spec.ts`) — plus one deliberately shallow smoke spec
(`page-smoke.spec.ts`) that visits every top-level page type, clicks through each page's tabs, and
asserts the app never falls back to the route error boundary. The smoke spec exists for a
different failure mode than the flow specs: a page that forgot to wrap a client component in a
context provider it needs (e.g. `UrlStateProvider`) only breaks on that exact page, and a unit
test that renders the component in isolation with the provider already supplied can't see the gap
between "the component works, given a provider" and "the page actually wires one in." This is a
small, deliberately separate suite from the Vitest unit/component tests in `src/**/*.test.ts` — see
`docs/patterns.md` for when a change belongs in one vs. the other.

## Database isolation: a local Supabase stack, never production

`supabase/` is this repo's first tracked local-dev Supabase setup — `config.toml` plus
`migrations/20260101000000_init_schema.sql` (the full production schema, reconstructed via
`pg_catalog` introspection since no migration files existed before this) and `seed.sql` (baseline
`players`/`maps` rows). Running `supabase start` (Docker required) brings up a throwaway
Postgres + PostgREST + Realtime stack — no GoTrue/Storage, since this app's own auth is `next-auth`
and it doesn't use Supabase Storage — with that schema and seed data applied automatically.

E2E specs point at **this local stack**, never at the real DGLS Supabase project. There's only one
Supabase project for this app, and it's production — the same one `frontend`'s CI job points
`next build` at for prerendering. Running disposable-season inserts/deletes against it, even
carefully scoped ones, would still be live writes against real league data. A local stack instead
gives every run a byte-identical, fully isolated schema that's wiped and rebuilt from scratch each
time.

The migration was verified against production before being trusted: applying it to a fresh local
Postgres reproduces the exact same table/column/constraint/index counts as the live project
(25 tables, 252 columns, 91 constraints, 53 indexes), and the `enforce_season_players_upcoming()`
trigger was exercised directly (blocks a roster edit on a non-`UPCOMING` season, allows one on an
`UPCOMING` season) to confirm behavior, not just structure, matches.

**Player ids 1 and 7 in `seed.sql` are load-bearing** — `authOptions.js`'s dev-mode mock providers
(`dev-zach-mock`/`dev-dan-mock`) hardcode `devPlayerId: 1`/`7`, so the topbar's dev-login dropdown
only resolves to a real player when those exact ids exist. Don't reorder or renumber the seeded
players without updating that hardcoding too.

**Keeping the migration current**: this repo still applies day-to-day schema changes straight to the
live project (`apply_migration`, per `AGENTS.md`'s live-approval rule) rather than through local
migration files. When a change lands that way, port it into a new file under `supabase/migrations/`
(or regenerate the baseline) so this local schema doesn't drift from production — a stale local
schema would make E2E runs silently stop testing what the app actually does.

**A migration's name is its identifier, not its version.** The live project records its own version for
a migration (the timestamp `apply_migration` ran it), not the filename's `<version>_` prefix, so the two
differ and the live order can differ from the filename order. Nothing compares them: no CI step, script,
or test reads the live history, and `src/lib/migrations-data-version.test.ts` matches by filename. Cite
and match a migration by its name; to confirm one is applied live, look for that name in the Supabase MCP
`list_migrations` output (read-only). Don't rename a file to the live version.

## Running locally

```
supabase start                        # once per session — brings up the local stack, applies migrations + seed.sql
set -a; source supabase/local.env; set +a
npm run test:e2e
```

`playwright.config.ts`'s `webServer` starts `next dev` itself (port `3100` by default, override with
`PLAYWRIGHT_PORT`) and waits for it to come up — no separate `npm run dev` needed. It inherits
`NEXT_PUBLIC_SUPABASE_URL`/`NEXT_PUBLIC_SUPABASE_ANON_KEY`/`SUPABASE_SERVICE_ROLE_KEY` from the shell
environment. `supabase/local.env` is the single source of truth for those three values — the URL is
`config.toml`'s pinned `api.port`, and the anon/service_role values are **fixed, local-dev-only demo
JWTs** derived from `config.toml`'s pinned `auth.jwt_secret` (role `anon`/`service_role`,
`iss: supabase-demo`) — not real secrets, and not something you look up from `supabase status`:
recent Supabase CLI releases stopped reliably printing them from `status`/`start` output (a known
upstream regression, [supabase/cli#4211](https://github.com/supabase/cli/issues/4211)), and since
they're fully determined by the pinned secret there's nothing to look up anyway — they'll be
identical every time you `supabase start` this repo. Run `supabase stop` when done.

The dev server also gets `NEXTAUTH_SECRET` and `NEXTAUTH_URL` from `webServer.env`, locally and in
CI's `e2e` job alike. NextAuth reads its signing secret from `NEXTAUTH_SECRET`; unset, it uses a
random per-instantiation secret, and `next dev` re-instantiates the auth route on a recompile, so a
session cookie made before one fails to decrypt after (`JWEDecryptionFailed`), breaking any test that
signs in with a dev-mock provider and then navigates. `NEXTAUTH_URL` is the test origin (`baseURL`).
A non-empty value in the shell overrides either. On a machine with a pre-installed Chromium that doesn't match the pinned
`@playwright/test` (so `npx playwright install` isn't an option), set `PLAYWRIGHT_CHROMIUM_PATH` to that
binary and the config launches it instead.

`webServer.env` also sets `DGLS_E2E`, which makes `next.config.ts` turn off Turbopack's dev disk cache
(`experimental.turbopackFileSystemCacheForDev`). A `next dev` that restores that cache can start in a
state where a route that exists answers 404 for the life of the process, reproducible with a bare
`next dev` and a `curl` of `/admin/seasons/schedule/1` on about one start in eight; with the cache off,
or `.next/` deleted before each start, it didn't occur in 40 starts. An e2e run against such a server
fails its first admin-page navigation with "Page not found" and never reaches the page. A
`reuseExistingServer` run attaches to a server you started yourself, which has the cache on: if
the schedule specs fail with a 404 on `/admin/seasons/schedule/[id]`, restart that server.

`teardownSeason()` and `teardownMatch()` (`e2e/support/db.ts`) throw when a cleanup write fails, so a
test that leaves rows behind fails loudly rather than leaving a season that changes what the next run
sees (the home page's standings pick the latest `ACTIVE` season). A confirmed schedule makes its season
`ACTIVE`, and the roster can only change while a season is `UPCOMING`, so `teardownSeason()` moves the
season back to `UPCOMING` before removing its roster.

After a fresh `supabase start`, delete `.next/` before running the suite again. The persistent read
cache (`persistentQuery()`) keys its entries on `data_version`, which a new local database starts
from the beginning again, so entries left in `.next/` from an earlier database can match the new
version numbers and serve its rows — a night the test just seeded then reads as missing.

In a Claude Code web session, `.claude/hooks/session-start.sh` does the `supabase start` +
`source supabase/local.env` sequence above automatically whenever no real `.env.local` is present —
see "Claude Code sessions" below.

## Auth: dev-mode mock providers, not real Steam OAuth

`e2e/support/auth.ts`'s `loginAs()` drives the topbar's "dev" dropdown (`TopbarShell.tsx`'s
`DevToggle`, which calls `next-auth`'s `signIn('dev-zach-mock' | 'dev-dan-mock')`) rather than a real
Steam OpenID round-trip — there's no way to script Steam's login page, and there shouldn't need to
be. Those providers only register when `NODE_ENV === "development"` (`authOptions.js`), which is
**why the config runs `next dev`, not `next build && next start`** — the mock providers don't exist
in a production build.

## Fixture data: self-seeding and self-cleaning, on top of the local baseline

Beyond `seed.sql`'s baseline players/maps, each spec seeds exactly what it needs
(`e2e/support/db.ts`, using the service-role key — the same access `getAdminClient()` has, just
invoked from test code instead of the app) in a `test.beforeEach`, and tears it down in a
`test.afterEach` regardless of pass/fail. A schedule-flow test creates one disposable
`E2E <timestamp> Regular Season` plus a 7-row `season_players` roster, and deletes every row it
touched (`matches`/`weeks` if the test got as far as confirming, the draft tables if it didn't, then
the roster and the season row) when it's done — belt-and-suspenders on top of the fact that the whole
database itself is disposable.

`scrims.spec.ts` starts every test from no scrim nights (`teardownScrims()` deletes them all; their
signups and matches cascade) and seeds its own with `seedScrimNight()` — a start in milliseconds from
now or an ISO instant, written straight to the table so a test can place a night ten minutes out
with check-in open, which the app's quarter-hour rule wouldn't let the UI create.
`seedScoredScrimMatch()` gives a night results, and `seedUnscoredScrimMatch()` an unscored match with a
chosen server state (a Pending or Up next row). The lobby tests give the seeded maps Workshop links
(`setMapWorkshopUrls()`, undone by `clearMapWorkshopUrls()`), since a scrim match only starts on a
map the server can load. Days on the calendar are the browser's, so the spec reads them in the page
(`browserDay()`) rather than in Node.

`home.spec.ts` seeds `seedPlayedMatchWithSabremetrics()` (`status: 'ACTIVE'` for a running season,
`'ARCHIVED'` for the between-seasons state, where the home page shows the latest finished season's
standings and no Upcoming panel). The home page reads the whole league and is server-rendered, so the
signed-in test logs in on another page and then loads `/` fresh: the dev login only updates the
client session. Its Top duos data comes from `getCareerH2HDataCached()`, a
60-second `unstable_cache`, so a home visit made before any match exists can hide that panel for
up to a minute; the signed-in test reloads until it appears. The seeded match gives every pair a
single meeting, which rates 0, so Hottest Rivalries is asserted absent.

`gauntlet-stages.spec.ts` seeds `seedGauntletWithPods()`: a regular season (one played week) paired by
season number with a gauntlet whose round 1 has two played groups — an elimination pod and a wildcard
pod, two games each — and whose round 2 is an unscheduled final fed by both groups. The bracket needs
eight players, one more than `seed.sql` provides, so the fixture adds one `E2E ` player and
`teardownGauntlet()` removes it. The spec's browser tests run at desktop width except the phone-width
block (375px), which checks the page never scrolls horizontally and that the breadcrumb drops its
middle levels below `sm`.

## Locators: assert on what the page shows

Every locator but `getByRole` — `getByText`, `getByLabel`, a CSS `locator()` — matches hidden
nodes too. Just after a load, React can hold a second, hidden copy of a streamed page section in
`<div hidden id="S:…">`: its reveal script (`$RC`) queues the swap for up to 300 ms, or until 2.3 s
after navigation when it lands just before then. An update that reaches the section in that window
(a prop or context change above it) makes React client-render the section in place, and the hidden
copy sits beside it until the queued reveal removes it. A locator meant to match one element then
matches two, and the action or assertion fails strict mode at once. Scope such locators and
count assertions to the visible page with `main(page)` (`e2e/support/page.ts`, a `getByRole('main')`
locator, and `getByRole` skips hidden elements) — or use a role locator outright. Don't hide a real
duplicate with `.first()` / `nth()`: where a test depends on one row or match, assert the count.

## Database tests (pgTAP)

`supabase/tests/database/*.test.sql` are pgTAP files that exercise migration SQL (functions, triggers,
grants) directly in Postgres, which the route tests' `fakeSupabase` mirrors can't see. `supabase test
db` runs them against the running local stack (`npm run db:start` first; the first run pulls the
`pg_prove` image):

```
npx supabase db reset      # after pulling or adding migrations, so the stack has the current schema
npm run db:test
```

One file per area:

| File | Covers |
|---|---|
| `delete_upcoming_season.test.sql` | `delete_upcoming_season()` refusals and success |
| `reopen_scrim_night.test.sql` | `reopen_scrim_night()` refusals, success and the idle case |
| `scrim_night_activity.test.sql` | which writes stamp `scrim_nights.last_active_at` and which don't, the 5-minute throttle, ended and idle nights staying over |
| `scrim_match_revisions.test.sql` | `update_scrim_match()` / `discard_scrim_match()` / `claim_scrim_match_start()`: stale revisions, claims, matches on the server, the failed-start retry |
| `anon_grants.test.sql` | RLS on every table, the columns `anon` may select, no `anon` writes, no `anon`-executable function |

Each file is one transaction that ends in `rollback`, so the stack's data is left as it was, and builds
its own fixtures with explicit high ids (`9001`, ...) on top of `seed.sql`'s players. It declares its
`plan()` count, and `delete_upcoming_season.test.sql` is the pattern to copy: each refusal raises its
code and changes nothing, and success removes only the target's rows.

## CI placement

`e2e` is a job in `.github/workflows/ci.yml`, gated on the same `changes.outputs.frontend` path
filter as the `frontend` job — it runs on every PR that touches the app (skipped for
docs-only changes), same as any other check, no manual trigger or label needed. A fully
local Docker-based stack made this cheap enough to run on every push: no Supabase branch to
provision per run, no state-pollution risk against a shared project, and the whole job (image pulls,
`supabase start`, Playwright browsers, the suite itself) runs in a couple of minutes. It installs the
Supabase CLI (`supabase/setup-cli`, pinned in `ci.yml`), runs `supabase start`, runs the pgTAP tests (`npm run db:test`), pulls
`NEXT_PUBLIC_SUPABASE_URL` from `supabase status -o env`'s `API_URL` (the one value that CLI output has reliably carried), sets the
anon/service_role keys by sourcing `supabase/local.env` into `$GITHUB_ENV` (not parsed from CLI
output — see the "Running locally" section for why), verifies none of the three ended up empty
before running anything, runs the suite, then `supabase stop` (skipped when the CLI never installed, so a
setup failure is one error).

The CLI is pinned to an exact `version`, since `latest` is looked up through GitHub's releases API, which
rate limits, and a failed lookup fails the job before any test runs. To bump it, set the "Setup Supabase
CLI" step's `version` to the new release; the images `supabase start` pulls follow the CLI version, so the
e2e job is the check.

The job's first step adds `54320-54329` to `net.ipv4.ip_local_reserved_ports`. The stack's host ports sit
inside Linux's ephemeral range (32768-60999), so without the reservation an outgoing connection, such as
an image pull, can hold one when Docker binds it, and `supabase start` fails with `address already in use`.
A port added to `supabase/config.toml` outside that block belongs in the reservation too.

## Claude Code sessions

In a session whose stack is not up, `npm run db:start` brings it up (a cold start takes a few minutes), then
`npm run db:test` runs the pgTAP suite. The verification rule is in `AGENTS.md`.

`npm test` (Vitest) never depends on any of this — every query test runs against the
`fakeSupabase`/`src/lib/test-support/` harness, not a live database, so it (along with `npm run
lint`/`npm run typecheck`) works in any agent session with no setup at all.

`npm run build`/`npm run dev` fetch from Supabase during prerendering too (`maps/page.tsx`,
`statistics/page.tsx`, and others using `export const revalidate = 60`, plus a few
API routes touched by `next build`'s page-data collection) — but `getAdminClient()`
(`src/lib/supabase-admin.ts`) falls back to `src/lib/dev-fallback-supabase.ts` whenever
`NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are *both* unset
(`hasNoSupabaseConfig()`), which is exactly the state a Claude Code web session starts in with no
`.env.local` and no real Supabase project credentials ever placed in the sandbox. That fallback serves the same
in-memory fixture league the `src/lib/queries-*.test.ts` regression harness runs against
(`src/lib/test-support/fixtures.ts`) — a real, internally consistent site, just not real match data
— so `build`/`dev` succeed with no setup at all, the same as `test`/`lint`/`typecheck`. A partial
server env (one of the two set) still hits the "Missing Supabase env vars" throw, since that's a
real misconfiguration rather than an unconfigured sandbox. The browser's Realtime client is separate:
`getBrowserClient()` (`src/lib/supabase-browser.ts`) returns `null` whenever
`NEXT_PUBLIC_SUPABASE_URL` or `NEXT_PUBLIC_SUPABASE_ANON_KEY` is unset, and the live components skip
subscribing, so pages render their server-fetched data without live updates.

`.claude/hooks/session-start.sh` (registered as a `SessionStart` hook in `.claude/settings.json`)
tries to upgrade that fixture-backed fallback to the real local stack this doc already describes: it
runs `npm install`, then — unless a real `.env.local` is already present — starts the Docker daemon
itself if it isn't already running (no init system brings it up automatically in a sandbox
container), brings up the local Supabase stack (`npm run db:start`), and exports
`supabase/local.env`'s three fixed values into the session's environment. This still depends on
outbound network access to pull the Postgres/PostgREST/Realtime images. A failed start is stopped and
retried, up to 3 attempts (`DB_START_ATTEMPTS`) within 300s (`DB_START_TIMEOUT_SECONDS`). When the stack
isn't confirmed up, the hook also appends an `unset` of the three connection variables to `$CLAUDE_ENV_FILE`, so values exported by an earlier session on the
same checkout can't point `build`/`dev` at a port nothing listens on. Every step is independent and best-effort: a Docker daemon that won't
start, a sandbox whose network policy blocks the image pulls, or an already-configured `.env.local`
are all handled by skipping the remaining steps (with a bounded timeout on the image-pull attempt)
rather than hanging or failing the session start — worst case, `build`/`dev` still work against
fixture data. `.claude/session-start.log` records exactly which step ran, skipped, or failed, so a
session missing its local stack is diagnosable without re-running anything by hand — grep that file
first.

Where Docker and network access are both available, this gives the agent a real, schema-accurate (if
data-empty beyond `seed.sql`'s baseline players/maps) Supabase connection — useful for exercising
real query/RPC behavior, never for testing real match content, which still requires the real
project. `npm run test:e2e` always needs this real stack (or a real `.env.local`): `e2e/support/db.ts`
opens its own HTTP connection to `NEXT_PUBLIC_SUPABASE_URL` to seed/tear down fixtures, bypassing the
app's in-process client entirely, so the in-memory fallback — which only lives inside the `next dev`
process, with no HTTP surface — can't stand in for it.

## Adding a new flow

1. Add fixture helpers to `e2e/support/db.ts` (seed + teardown) if the flow needs data beyond what
   `seed.sql` or an existing spec's fixtures already create.
2. Write the spec in `e2e/`, driving everything through the real UI (`page.getByRole(...)`, not
   direct API calls) — the whole point is exercising the same click path a real admin/player takes.
3. Log in via `loginAs()` from `e2e/support/auth.ts` rather than re-deriving the dev-dropdown click
   sequence in every spec.
