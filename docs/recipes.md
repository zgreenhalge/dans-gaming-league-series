# Development Recipes

Step-by-step patterns for the changes made most often in this codebase. Each recipe links to a real
example already in the repo — read that example before writing new code in the same shape. See also
[`glossary.md`](./glossary.md) (domain vocabulary + file map),
[`visual-conventions.md`](./visual-conventions.md) (shared CSS utilities), and
[`calculations.md`](./calculations.md) (stat formulas and ranking rules).

## Recipe: Add a new aggregated stat / metric

The hardest part is deciding **where the number gets computed** — get this wrong and you'll end up
with logic duplicated across components. Decision order:

1. **Is it already in `player_season_leaderboard`?** If yes, just read it — see
   `getSeasonLeaderboard()` / `getCareerLeaderboard()` in `src/lib/queries/leaderboard.ts`. Never
   recompute something the view already provides.
2. **Is it derivable from fields the view *does* expose** (e.g. a percentage/ratio of two existing
   columns)? Compute it once in the query layer and attach it to the row type — see
   `rwr_percentage` on `LeaderboardRow` (`src/lib/types.ts`), derived via `deriveRwr()` in
   `getSeasonLeaderboard()`/`getAllLeaderboards()`.
3. **Is it missing from the view entirely** (like `total_assists`/`total_rounds_won`)? Augment it by
   reading `player_match_stats` directly and merging — the canonical pattern is
   `getSeasonBaseData()` in `src/lib/queries/leaderboard.ts`, called from every leaderboard-shaped
   query (`getSeasonLeaderboard`, `getCareerLeaderboard`, `getAllLeaderboards`) via `Promise.all`.
4. **Is it gauntlet-specific?** Gauntlet matches are excluded from the view entirely
   (`is_playoff_game = true`), so gauntlet stats are *always* computed directly from
   `player_match_stats` — see `getGauntletStats()` in `src/lib/queries/gauntlet.ts`.
5. **Is it map-specific** (pick/ban/win counts per map)? Follow the accumulator-map pattern in
   `getMapIndex()` in `src/lib/queries/maps.ts` — iterate played matches once, build
   `Map<mapKey, Map<seasonId, count>>` accumulators, then shape into `MapSeasonStat[]`
   (`src/lib/types.ts`). Always gate on `isPlayedScore()` and `.toLowerCase()` map names.

In all cases: **the helper lives in `src/lib/queries/`, returns a fully-shaped value, and components
just render it.** If you find yourself writing a join/reduce inside a `.tsx` file, that's the signal
to move it — see the "Always prefer extracting/abstracting shared logic" rule in `CLAUDE.md`.

When you aggregate per-match stats into a leaderboard row, sum the totals however the input shape
requires but derive the four rate/ratio fields (`win_rate_percentage`, `kd_ratio`, `rwr_percentage`,
`overall_adr` — `rwr_percentage` and `overall_adr` are two of the three `canonicalSort()` keys,
alongside `matches_won` from the raw totals) through `deriveRates()` in `src/lib/util.ts` — it's the
single source for those divisions so the rankings can't drift between the player, career, and map
views. A caller that only has round/damage totals in scope (not the full set `deriveRates()` needs)
should use its narrower siblings `deriveRwr()`/`deriveAdr()` instead of fabricating unused fields to
satisfy `deriveRates()`'s signature.

If the new stat should appear on **career views**, it must respect `useSeasonFilter()` the same way
`getCareerLeaderboard()` and `CareerStatsView.tsx` do — don't build a parallel filter.

## Recipe: Add a new page / route

Follow the shape of an existing dynamic route, e.g. `src/app/players/[id]/page.tsx`:

1. **Server Component by default.** Fetch everything in `Promise.all` at the top of the async page
   function — see `getPlayer` + `getCareerLeaderboard` + `getH2HData` fetched together in
   `players/[id]/page.tsx`.
2. **Validate route params and `notFound()` early** — `parseRouteId(id)` (`src/lib/util.ts`) →
   `notFound()` on `null` before the data fetch, then `if (!detail) notFound()` after.
3. **Set `export const revalidate = N`** (ISR) only on a page that reads no session, cookies or
   `searchParams` — `/statistics` and `/maps` are cached for `N` seconds that way. A page that calls
   `getServerSession()` (the detail pages that highlight the signed-in player) renders on every
   request and ignores `revalidate`, so leave it off.
4. **Add `generateMetadata()`** for the page `<title>`.
5. **Wrap content in `<TopbarShell>`** (a page under a season builds its `crumbs` with `buildCrumbs()`, `src/lib/crumbs.ts`, rather than a literal array — see [`architecture.md`](./architecture.md#week-round-and-group-pages)) and delegate the actual rendering to a `components/*View.tsx`
   client/server component — keep the page itself thin (param handling + data fetching only).
   **A standalone page under `/admin/*` breadcrumbs back through the console:** crumbs read
   `DGLS › Admin (→ /admin) › <this page>`, so `Admin` is always a link back to the unified console —
   see `/admin/seasons/gauntlet/manual/[id]`, the one admin flow still large enough to be its own route
   rather than a Manage tab. `/admin` itself ends the trail with a plain `Admin` crumb (no `href`).
6. **Add the route to the table in [`architecture.md`](./architecture.md)** once it's live.

## Recipe: Add a new query helper to `src/lib/queries/`

All Supabase data-fetching lives under `src/lib/queries/`, split by domain (`seasons.ts`,
`schedule.ts`, `match.ts`, `admin.ts`, `player.ts`, `leaderboard.ts`, `gauntlet.ts`, `trophies.ts`,
`maps.ts`, `h2h.ts`, `ehog.ts`, `sabremetrics.ts`, `replay.ts`, `ops.ts`), plus `_shared.ts` for
private cross-cutting plumbing (`batchedIn()`, `getWeekLookup()` and similar), `_paging.ts` for
`fetchAllPages()`/`asPage()` (re-exported from `_shared.ts`; it has no imports, so a route handler or
script outside `queries/` can page a read without pulling in `_shared.ts`), and a barrel `index.ts` that
re-exports every domain file's values *and* types — this is why every existing call site can still
`import { getSeasonLeaderboard } from '@/lib/queries'` without knowing which file it actually lives
in.

1. **Pick the domain file by what the helper is about, not by what tables it touches.** A gauntlet
   function that happens to read `matches` still belongs in `gauntlet.ts`, not `match.ts`. If it
   genuinely doesn't fit an existing domain, add a new file and export it from `index.ts` — don't
   force it into an unrelated one just to avoid a new file.
2. Name it `get<Noun>()` / `get<Noun>Data()` and have it return a fully-joined, fully-shaped object
   — never a raw Supabase row that the component has to massage further.
3. Define its return shape as an `interface` near the top of the same file (or in `types.ts` if it
   mirrors a DB table) — see `H2HData`/`H2HStats`/`DuoStats` in `h2h.ts` for an example of a
   multi-shape result type. If it needs to be usable from outside `src/lib/queries/`, make sure
   `index.ts`'s `export * from './<file>'` picks it up (it does automatically) and that the type is
   actually exported, not just declared.
4. Batch independent Supabase reads with `Promise.all` and check `error` once, immediately —
   match the destructuring style in `getSeasonBaseData()` (`leaderboard.ts`). Read through
   `getAdminClient()` (`src/lib/supabase-admin.ts`). When callers that already hold a client need
   the helper — engine code handed a `supabaseAdmin` param, or a GitHub Actions script — take it as a
   trailing optional `client?: SupabaseClient` param and resolve it at the query with
   `const db = client ?? getAdminClient()`, as `getSeasons()` (`seasons.ts`) and
   `getSeasonSchedule()` (`schedule.ts`) do. Forward `client` as-is (possibly `undefined`) to other
   helpers rather than defaulting it early, so a nested call shares the bare call's `cache()` entry.
   **Page any read that isn't bounded to a small set** (an `eq` on an id or a parent — one match,
   one season, one player): wrap it in `fetchAllPages()` (`_paging.ts`, re-exported from
   `_shared.ts`) with an `.order()` on a unique key (`id`, or a column list ending in one) before its
   `.range(from, to)`, as `getScrimNightRows()` (`scrims.ts`) does. PostgREST silently truncates a
   response at 1,000 rows, and without a unique order Postgres can repeat or skip a row between
   pages. An `.in()` over a long or growing id list (every match of a map, every gauntlet's
   matches) goes through `batchedIn()`, which pages each id chunk. See
   [`patterns.md`](./patterns.md)'s "Adopt a cheap safeguard before the failure it prevents shows up".
5. **If the read is of shared, user-independent data and doesn't depend on its arguments — zero-arg,
   or keyed only by a primitive the caller already has (a `matchId`, a `seasonId`) — wrap it in
   `persistentQuery('name', fn)` (`_persistentCache.ts`) rather than adding a manual
   `xyz?: T | Promise<T>` override parameter for sibling callers to thread down.** It is React's
   `cache()` (identical calls dedupe within one render pass) plus a cross-request cache that every
   content write retires — see [`architecture.md`](./architecture.md#read-cache) for what that
   requires of a read: plain-value arguments, a JSON-safe result, and no viewer-specific data and
   no operational table (`live_match_score`, `background_jobs`, …), whose writes don't bump the
   version. A read that must stay uncached uses React's `cache()` alone
   (`import { cache } from 'react'`). See `getWeekLookup()`/`resolveMatchSeasons()`/`fetchPmsLookup()`/
   `getRoundSides()` (`_shared.ts`), `getPlayersById()` (`player.ts`), `getSeasonBaseData()`
   (`leaderboard.ts`), `fetchAllMatchRoundRows()` (`rounds.ts`), and `getMapDetail()` (`maps.ts`)
   for the pattern. Reach for the older `xyz?: T | Promise<T>` param only when two callers need to
   share a fetch whose *shape* genuinely differs from what the plain helper reads (e.g.
   `getAllSabremetrics()`'s own `player_match_stats` read pulls extra columns `fetchAllPmsRows()`
   doesn't) — `cache()`'s argument-keying can't recognize those as the same query. Never hand-build
   a `const xPromise = someQuery(); …` local variable and pass it into two sibling calls just to
   skip a second identical fetch — that's exactly what `cache()` replaces.
   A helper that also takes the optional `client?` param is still wrapped in `persistentQuery()`:
   it ignores trailing `undefined` arguments so `getSeasons(client)` with no client and a bare
   `getSeasons()` share one entry, and a call that does pass a `client` skips the persistent cache
   (`getSeasons()`, `getSeason()`, `getPlayersById()`, `getMapLookup()`). A cache key is an array
   argument's identity, not its contents, so `getWeekLookup()` caches one read of every week and
   filters it for a `seasonIds` scope instead of caching per array.
6. A helper scoped to a season takes the phase too where the two differ: scope `weeks` reads with
   `.eq('phase', …)`, and read phase settings off `season.regular` / `season.playoffs`
   (`seasonPhase()`, `src/lib/util.ts`; see [`glossary.md`](./glossary.md)).
7. Gate "did this match actually happen" on `isPlayedScore(m.final_score)` — the one played-match
   predicate, so every read agrees on it.
8. **If a helper needs something from another domain file** (e.g. `trophies.ts` calling
   `getSeasons()` from `seasons.ts`), import it directly (`import { getSeasons } from './seasons'`)
   — don't duplicate the query. Check the existing cross-file imports in the target file first;
   most domains already import `getPlayersById()` from `player.ts` this way.
9. **Add a regression test.** `src/lib/queries-<domain>.test.ts` (one file per domain, mirroring
   the split) exercises every exported function against a shared in-memory fixture
   (`src/lib/test-support/fixtures.ts`) via a fake Supabase client
   (`src/lib/test-support/fakeSupabase.ts`), asserting on a golden-master snapshot
   (`src/lib/test-support/snapshot.ts`). For a new function: add a `test(...)` block calling it
   against the existing fixture and `matchesSnapshot('<name>', result)` — run with
   `UPDATE_SNAPSHOTS=1 npx vitest run src/lib/queries-<domain>.test.ts` once to generate the
   snapshot, then commit it. If the fixture doesn't cover a case the new function needs (a new edge case,
   not just a new function over existing data), extend `fixtures.ts` rather than building a
   one-off fixture in the test file — it's a single shared, internally-consistent "league" other
   tests also depend on. Every test runs with `fetchAllPages()` paging in two-row windows and the
   fake client cutting any read with no `.eq()`/`.in()` filter, `.limit()` or `.single()` off at
   two rows (`src/lib/test-support/setupPaging.ts`), so an unpaged unfiltered read changes the
   snapshot and fails (a read filtered only on a column most rows share isn't capped, so check
   those by eye). The fake also rejects a `.range()` with no `.order()`.

## Recipe: Add a mutation route

A new `src/app/api/**/route.ts` that changes data doesn't write inline: it calls a named write
function that throws on failure, so a failed write can't pass for one that landed (AGENTS.md's
"Never swallow a write's outcome"). The scrim routes are the model — `src/app/api/scrims/route.ts`
and `src/app/api/scrims/matches/[id]/route.ts`, writing through `src/lib/scrim-nights.ts` and
`src/lib/scrim-matches.ts`.

1. **Put each write in a lib write module** — `src/lib/<domain>.ts`, beside the domain's pure rules,
   one exported function per write, taking the client first (`db: SupabaseClient`). Page and view
   reads stay in `src/lib/queries/`; a read the write itself depends on sits beside it
   (`applyScrimSideChoice()`).
   - A table write ends its chain with `.throwOnError()` (`setScrimSignup()`, `applyScrimSideChoice()`).
   - An RPC call with no refusal to map ends in `.throwOnError()` (`leaveScrimNight()`). One that
     maps a refusal to a typed error checks its `{ error }` and throws the typed error, or
     `new Error(error.message)` for anything else (`updateScrimMatch()`). Supabase returns that
     `error` as a plain object, not an `Error`, so rethrowing it as-is loses its message at the
     route's catch.
   - Rows that must change together are one Postgres function called through `.rpc()`
     (`start_scrim_night()` behind `startScrimNight()`, `queue_scrim_matches()` behind
     `queueScrimMatches()`), not a sequence of writes from the route.
   - `.throwOnError()` doesn't flag an update or delete that matched no row. When matching nothing
     means the write didn't happen, make the write say so: chain `.select()` and treat no row as a
     refusal, or have the RPC return whether it wrote, as `replace_survey_questions()` does.
2. **Turn an expected conflict into a typed error.** When the write is refused for a reason the
   user can act on, the function throws a named `Error` subclass whose message is the user-facing
   one, and throws anything else as a plain `Error`. `startScrimNight()` throws
   `OverlappingScrimNightError` when its RPC raises `overlapping-scrim-night`; `queueScrimMatches()`
   throws `ScrimMatchConflictError` for a night that still has an unplayed match or no map to start
   one on. A refusal decided by state another request can change is checked inside the write (the
   RPC, or a filter on the write such as `endScrimNight()`'s `.is('ended_at', null)`), not only
   from what the route read beforehand.
3. **Keep the route thin:** gate, parse, call the write. The gate is an access helper answered with
   `accessDenied()` (`requireScrimSignupTarget()`, `requireScrimMatchAccess()`); a bad body is a 400;
   a refusal the route can already see from what the gate read is a 409 before any write
   (`isScrimMatchEditable()`). The write runs inside one `try/catch` that maps each typed error to a
   409 and anything else to a 500 carrying the error's message — see `POST` in
   `src/app/api/scrims/route.ts`. Writes that each stand on their own can run in sequence inside
   that one `try/catch`; parts of one edit that must land together are one RPC, as the scrim match
   `PATCH` sets the map, side and lineup through `updateScrimMatch()`.
   - When two people can edit the same row, the client sends the version it saw and the RPC refuses
     a stale one under the row lock: the scrim match routes send `scrim_revision` and answer a moved
     one with 409 `code: 'match_changed'` (`ScrimMatchChangedError`), which the client meets with a
     reload.
4. **Test it.** The route gets a colocated `route.test.ts` (next recipe). To reach an error raised
   inside an RPC, the test's fake RPC handler throws `FakeRpcError`
   (`src/lib/test-support/fakeSupabase.ts`; `.rpc(...).throwOnError()` and a table write's
   `.throwOnError()` reject with an `Error` carrying the message and `code`, like supabase-js, so a
   route's 500 can be asserted on its message): `src/app/api/scrims/route.test.ts` covers both the
   overlapping-night 409 (through `scrimNightRpcs`, `src/lib/test-support/scrimNightRpcs.ts`) and
   the 500 for any other failure. A write function that branches on what it reads gets its own test
   in `src/lib/<domain>.test.ts`, as `applyScrimSideChoice()` does in `src/lib/scrim-matches.test.ts`.

## Recipe: Test a route handler

`route.ts` handlers can be called directly in a test — no running server needed — using the same
`test()`/`report()` shape (`test-support/miniTest.ts`, a thin wrapper over Vitest's `test()`) as
everywhere else. `src/app/api/seasons/[id]/players/route.test.ts`
is the reference example, covering `requireSeasonRosterAccess()`'s admin-vs-self permission branches
and its `UPCOMING`-only status gate.

1. **Build the request** with `jsonRequest(url, method, body)` (`src/lib/test-support/nextRequest.ts`)
   — it constructs a real `NextRequest` with a JSON body, exactly what the handler's `req.json()`
   expects. Call the exported `POST`/`DELETE`/etc. directly, passing `{ params: Promise.resolve({ id: '...' }) }`
   for a dynamic route segment. Every `[id]` API route parses that segment with `parseRouteId()`
   (`src/lib/util.ts`) and answers 400 when it returns `null`; loop over `MALFORMED_ROUTE_IDS`
   (`src/lib/test-support/nextRequest.ts`) to cover that branch.
2. **Fake the session** with `__setTestSession(session | null)` (`src/lib/session.ts`) instead of a
   real `getServerSession()` call — set it to `null` for the unauthenticated case, or
   `{ user: { playerId }, expires: '<iso date>' }` for a signed-in one, via the shared
   `sessionFor(playerId)` builder (`src/lib/test-support/nextRequest.ts`). This only intercepts
   session reads that go through `requireSession()` (route handlers) or `getSession()` (Server
   Components) — the three session-based access gates (`season-roster-access.ts`,
   `match-access.ts`, `admin-access.ts`) all do.
3. **Fake the Supabase client** with `__setTestAdminClient()` (`src/lib/supabase-admin.ts`), pointed
   at a `createFakeSupabaseClient(db)` instance. Every server-side read and write — query helpers,
   access gates, route handlers — resolves through `getAdminClient()`, so this one hook fakes them
   all. Build a small local `FakeDb`
   fixture scoped to the route under test rather than reaching for the big shared
   `test-support/fixtures.ts` "league" (that fixture is tuned for the `queries/*.ts` regression
   suite's read-only cross-function graph, not a single route's mutation scenarios).
4. **Mutations are supported** — `fakeSupabase.ts`'s `.insert()`/`.delete()` push/remove rows in the
   `FakeDb` object directly, so assert on the outcome either from the handler's `NextResponse` (status
   code, JSON body) or by re-reading the same `FakeDb` object the test built. It doesn't emulate
   unique/FK constraints or fail a write on its own. To reach a route's error path, throw
   `FakeRpcError` from a fake RPC handler, or wrap the client in `clientFailingOn()` (one table's
   write resolves `{ error }`) or `clientThrowingOn()` (touching a table throws), all in
   `fakeSupabase.ts`.
5. **Reset shared state between tests.** The `__setTest*` functions install process-global overrides,
   so build a fresh `FakeDb`/fake client per `test()` block (a small `installFixture()` helper that
   both installs it and returns the `db` for later assertions, called at the top of each test, works
   well) rather than sharing one across cases — otherwise a mutation in one test leaks into the next.
   Call every `__setTest*` function with `undefined` at the end of the file to restore real behavior
   for any test file that happens to run in the same process afterward.

## Recipe: Add a new table

Every `public` table has row level security on, so a new table is created closed.

1. **Write the migration** under `supabase/migrations/` (apply it to the live project per
   [`AGENTS.md`](../AGENTS.md)'s live-approval rule; the live project records its own version, so the name identifies the migration there, see [`e2e.md`](./e2e.md#database-isolation-a-local-supabase-stack-never-production)). The same file that runs `create table` must
   run `alter table public.<table> enable row level security;`. A table created without it is
   readable and writable by anyone holding the public anon key, and `src/lib/migrations-rls.test.ts`
   (part of `npm test`, so CI) fails on any migration that creates a `public` table without it.
2. **Add no policy and no grant for `anon`/`authenticated`.** Server code reaches the table through
   the service-role client (`getAdminClient()`), which bypasses RLS.
3. **Only a browser Realtime subscription changes that.** Add the table to the `supabase_realtime`
   publication and give it a `grant select ... to anon` plus a `for select to anon using (true)`
   policy, as the existing Realtime tables have (see
   `supabase/migrations/20261008150000_enable_rls_revoke_anon.sql`). When the table holds anything
   not meant for the public, grant only the columns the subscriber reads plus the primary key and
   any filter column (`grant select (id, status) on ...`), as
   `supabase/migrations/20261009150000_narrow_realtime_anon_columns.sql` does — Realtime delivers just
   the columns the role may select. The subscribing component calls `useRealtimeChanges()`
   (`src/components/useRealtimeChanges.ts`), which owns the channel's setup and cleanup and skips
   subscribing when `getBrowserClient()` returns `null` (public env unset).
4. **Attach the version trigger in the same migration**
   (`create trigger bump_data_version after insert or update or delete or truncate on public.<table>
   for each statement execute function public.bump_data_version();`), so a write to the table
   retires the read cache ([`architecture.md`](./architecture.md#read-cache)). A table no cached
   read depends on — operational state, like `background_jobs` — is added to `OPERATIONAL_TABLES` in
   `src/lib/migrations-data-version.test.ts` instead; that test fails CI for a table that does neither.
5. Regenerate `src/lib/database.types.ts` and document the table in
   [`architecture.md`](./architecture.md)'s Database section.

A migration that adds a function or trigger also adds a pgTAP test for it under
`supabase/tests/database/` ([`e2e.md`](./e2e.md#database-tests-pgtap)).

## Recipe: Add a new map

No code change. A map is a row in the `maps` table.

1. In a season's map pool editor, add the map by name and Steam Workshop link, and save it as one
   of the pool's five maps. `upsertNewMaps()` (`src/lib/season-map-pool.ts`) stores the row with the
   Workshop preview as its `image_url`.
2. For a hand-picked image instead, add `public/maps/<slug>.jpg` and set the row's `image_url` to
   `/maps/<slug>.jpg` (a live write, so it needs approval per [`AGENTS.md`](../AGENTS.md)).

Use `mapSlug()` for URL segments. Map names are user-typed strings, so compare them
case-insensitively.

## Recipe: Add a new season-scoped view (career-style filtering)

If the view aggregates across seasons (like `CareerStatsView`, `H2HMatrix`):

1. Use `useSeasonFilter()` / `<SeasonFilter>` from `src/components/SeasonFilter.tsx` — don't build a
   one-off season selector
2. Respect the same `includeRegular` / `includeGauntlet` / `selectedSeason` / career semantics that
   `getCareerLeaderboard()` uses. To scope per-row data, filter with the hook's `inSelection`
   (`seasonSelectionPredicate()`, `src/lib/util.ts`, for code outside a component): a selected
   season covers the other half of its regular+gauntlet pair too, and the include flags apply
   inside it
3. If the view needs a tab UI (regular/gauntlet/career toggle), use `tabCls(active)` from
   `src/lib/util.ts` for the standard bordered-underline style — don't hand-roll tab classes

## Recipe: Style a new hoverable surface

Before writing new hover/transition CSS, check [`visual-conventions.md`](./visual-conventions.md):
pick `.lift-card` (standalone panels), `.lift-row` (flush table/list rows), or the `.map-card-bg`
accent ring (image-backed cards) based on the element's *shape*, and override `--lift-accent` only
if the element carries a semantic color (win/loss) that should survive hover.

## General checklist before opening a PR

- `npm run build` (type-checks + lints via the build)
- `npm run lint`
- `npm test` — runs every `src/**/*.test.ts` file under Vitest (`vitest.config.mts`). Three kinds:
  unit tests for pure invariants in `util.ts` (canonical sort, played-match
  check, score parsing, season naming, `deriveRates`) — add a case in `src/lib/util.test.ts` if you
  touched any of those; the `src/lib/queries-*.test.ts` regression harness for
  `src/lib/queries/*.ts`, which snapshots every exported function's output against a shared fixture
  (see the query-helper recipe above) — if you touched a `queries/*.ts` function's behavior, run its
  domain test file with `UPDATE_SNAPSHOTS=1` and review the snapshot diff before committing, since a
  diff you didn't expect is a bug, not something to blindly regenerate away; and route-handler tests
  colocated with the `route.ts` they cover (e.g. `src/app/api/seasons/[id]/players/route.test.ts`),
  see the route-handler recipe above — not every route has one yet, so this is opt-in per route
  rather than a required gate.
- If you touched `src/lib/queries/`, double check you didn't duplicate a join/derivation that
  already exists — grep for the field name first
- If you added a domain concept (new season format, new stat, new filter), add it to
  [`glossary.md`](./glossary.md)
- Cite code by **symbol name** (`getGauntletStats()` in `src/lib/queries/gauntlet.ts`), never by line number —
  line numbers rot the moment the file changes. See [`patterns.md`](./patterns.md).
