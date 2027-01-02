# Patterns & Conventions

Cross-cutting guidelines that apply broadly across the codebase, independent of any one feature.
These are the habits that keep the project simple and keep this documentation from drifting. For
concrete step-by-step changes see [`recipes.md`](./recipes.md).

## Read the doc that owns the area before you change it

These docs exist so you don't have to reverse-engineer intent from the code. Before editing in an
unfamiliar area, read the doc that owns it. **[`README.md`](./README.md)'s index table is the
authoritative, up-to-date map of every doc to its area** — the quick-reference list below covers the
most common cases but isn't exhaustive by design, so when in doubt check the index rather than
assuming this list is complete:

- Changing a stat or ranking formula → [`calculations.md`](./calculations.md) **first** (the math is
  load-bearing and easy to get subtly wrong).
- A data-fetching/query helper → [`recipes.md`](./recipes.md) + [`glossary.md`](./glossary.md).
- A route, the mutation API, the schema, or deployment → [`architecture.md`](./architecture.md).
- CSS, hover/lift, layout, or a shared UI primitive → [`visual-conventions.md`](./visual-conventions.md).
- The EHOG rating engine → [`ehog.md`](./ehog.md) (and mirror any math change Python ↔ TS).
- The demo upload/parse pipeline → [`demo-ingestion.md`](./demo-ingestion.md); the demo-format/parser
  library itself (not DGLS's use of it) → [`demo-parsing-reference.md`](./demo-parsing-reference.md).
- DatHost/MatchZy server hosting + auto-ingestion → [`hosting.md`](./hosting.md); general
  DatHost/MatchZy/CounterStrikeSharp knowledge (not DGLS's use of it) →
  [`cs2-stack-reference.md`](./cs2-stack-reference.md).
- The 2D replay / core-events / heatmap pipeline → [`replay.md`](./replay.md).
- A new background-job GitHub Action → [`github-actions.md`](./github-actions.md).

Reading the right doc first is faster than guessing, and it stops you re-deriving something a helper
already does. The flip side is below in **Document what *is***: when your change alters behavior a
doc describes, update that doc in the **same** change.

## Design heuristics (the corny acronyms — and what they actually mean here)

Shorthand for the judgment calls this codebase makes constantly. They pull in slightly different
directions on purpose; the skill is knowing which one applies.

- **KISS — Keep It Simple.** The guiding philosophy (see [`../CLAUDE.md`](../CLAUDE.md)). Between two
  working solutions, ship the one a newcomer could follow. Clever is a cost you pay at every later read.
- **YAGNI — You Aren't Gonna Need It.** Don't add a config flag, generic parameter, abstraction
  layer, or DB column for a use case that doesn't exist yet. Build for the second *real* caller, not
  the imagined one — a speculative abstraction is harder to delete than a missing one is to add.
- **DRY — Don't Repeat Yourself**, with its counterweight. Two copies of a *derivation* must never
  drift — that's why `deriveRates()` and the `queries/` helpers exist. But don't DRY two things that
  merely *look* alike: `deriveRates()` is shared while each caller keeps its own summation, because
  the input shapes are genuinely different. Rule of three — extract on the third real repetition, not
  the first coincidence.
- **Say it once.** A view or message shows each fact in one place: no date in both the title and the
  body, no link repeating the title's link, no label restating what the heading above it says.
  Repeated content is noise to read past and one more copy to keep in step. A summary of a list (a
  count, a group label) is not a repeat, but one with nothing under it is noise: leave it out rather
  than show "0 checked in". The scrim night Discord message (`buildNightMessage()`) follows
  this; the rest of the UI should as it is touched.
- **WYSIWYG — What You See Is What You Get.** A component renders what it's handed; it doesn't
  secretly recompute, refetch, or reorder. Reading a component's JSX should tell you what's on screen
  — derivations live in the data/util layer (see **Centralize derivations** below). Same spirit in
  docs: describe what *is*.
- **SOLID**, translated to this functional/module codebase — we favor **composition over
  inheritance** and there are almost no classes, so read these as module/component discipline:
  - **S**ingle responsibility — a `queries/*.ts` helper fetches + shapes; a component renders; an
    `api/` route validates + writes, the write itself a named lib function that throws on failure
    ([`recipes.md`](./recipes.md)'s "Add a mutation route"). Don't blur the three.
  - **O**pen/closed — extend a shared primitive by passing a new *parameter* (color, count, variant),
    not by forking it into a near-duplicate. Ask "new *shape* or new *parameter*?" — usually the latter.
  - **L/I/D** — depend on the shared helper and the domain types (`LeaderboardRow`, …), not on raw
    Supabase row internals; keep prop and return interfaces minimal and fully-shaped so call sites
    render rather than reach through them.
- **POLA — Principle of Least Astonishment.** Match the shape of the nearest existing example (every
  recipe links one). A reviewer should predict your code's behavior from its neighbors. Boring-but-
  obvious beats surprising-but-clever here, every time.

## A caught failure must always surface

A `catch` block that neither throws, nor logs, nor records anything is invisible — the operation
looks stuck or successful instead of failed, and nobody investigates until a player notices missing
data. Every catch site picks one of:

- **Throw** — abort so the caller's own handling takes over. The default for a background-job
  script's own state-machine writes: `jobStatusWriter` (`src/lib/background-jobs.ts`) throws on a
  failed write, aborting the run via the script's top-level `main().catch(fail)` rather than leaving
  the row stuck at its last-written stage looking like a hang. All three job scripts
  (`demo-ingest.ts`, `replay-extract.ts`, `radar-build.ts`) build their `setJob` from this factory; a
  script's own `fail()` is the one exception, writing directly via `recordJobStatus` since it must not
  throw while already unwinding.
- **Record to the DB** — for a best-effort operation riding along with a primary action that must not
  roll back on this failure (a gauntlet auto-seed, an EHOG recompute), use `recordOpsError()`
  (`src/lib/ops-errors.ts`); read back via `getOpsErrors()` on the admin ops-errors surface. Both this
  and the `background_jobs` failure state read through an admin dashboard rather than only
  `console.error`, since app logs aren't visible to an admin deciding what to do next.
- **Log** — the last resort, for a failure that's genuinely inconsequential (already covered by a
  retry elsewhere, or redundant with a warning surfaced some other way).

Pick one policy per call site and apply it for the same reason across every script/route that shares
the shape — don't let equivalent call sites disagree on whether a write failure aborts, gets recorded,
or vanishes.

## Read a failed route response through `routeError()`

A client component that calls an API route reads the failure message with `routeError(res, fallback)`
(`src/lib/util.ts`) — never a hand-rolled `(await res.json()).error ?? '…'`. `routeError()` tolerates
a non-JSON body and returns the fallback, so every surface words the same failure the same way.
`sendJsonRequest()` (`src/components/sendJsonRequest.ts`) already uses it; hand it to
`useAsyncAction().run()` when the request is the standard JSON mutation. A call site that needs more
than the message from the error body (a `code`, `forceable`, `nextEligibleAt`) parses the body itself.
Whichever path a call site takes, it still shows the error to the user.

## A failed read throws; only a panel boundary may catch it

Server reads (`fetchAllPages()`, `isPlayerAdmin()`, `getBackgroundJobs()`, and the rest of
`src/lib/queries/`) throw when they fail instead of returning empty data, so an unreadable table never
looks like "no rows". Where that error goes is decided by the page, by one rule:

- **A page of independent panels isolates each panel** — the admin console (`/admin`). Wrap each
  panel's read in `loadPanel()` (`src/lib/panel-load.ts`) and render it through `PanelGate`
  (`src/components/PanelGate.tsx`): a failed read becomes an inline "Couldn't load …" box in that panel
  while the rest of the console stays usable, and is logged (Next.js redirect/notFound errors pass
  through untouched). The label passed to `loadPanel()` ("the server status") rides in the failure
  value, so the log line and the on-screen error name the failure alike and the render site passes none.
  A part of a panel that rests on its own read (the Season tab's ops errors) is its own `PanelData`
  inside the panel's data — `mapPanel()` derives it from a shared read — and renders as an inline error
  beside the rest of the panel, never as an empty list.
  The console is where ops failures get investigated, so it must not go down with one broken read.
- **Everything else lets the throw reach the error boundary** — including an admin check on a shared
  page. `/seasons` awaits `isPlayerAdmin()` without a catch: a page that silently dropped its admin
  controls would hide the failure from the one person who could act on it.
- **A query helper never returns `[]`/`null` to mean "the read failed"** — `getBackgroundJobs()` throws
  like the others, and the jobs panel shows its own error.

## Test external IO by extracting the logic around it, not by mocking the call

When a module wraps an external HTTP call (DatHost, GitHub Actions dispatch, R2, Steam), the call
itself stays untested in place — don't build fetch-mocking infrastructure for it. Instead, extract
the pure decision logic around the call (retry/timeout predicates, payload shaping, error
classification) into its own function and test that directly with `test-support/miniTest.ts`, the
same as any other pure helper.

`fetchFromDathost.test.ts` is the existing example: it never mocks `fetch`, but it does test
`isPollTimeout()` (distinguishing a `pollUntil` deadline from a real R2 read failure) and
`remainingFlushFloorMs()` (the flush-floor wait math) — both sit beside the DatHost call they inform,
not inside it. Apply the same split to `dathost.ts`, `gh-dispatch.ts`, `r2.ts`, and `steam.ts`: keep
the client thin and untested, and pull anything with real branching out to where it can be tested
without a network boundary.

## Logic that runs outside `npm test` still gets a test that runs inside it

Anything whose only production home is a GitHub Action (`scripts/*.ts`, see
[`github-actions.md`](./github-actions.md)) or another workflow outside the `npm test` / `npm run build`
loop has no natural moment where a failure is seen before it reaches real data. Give it one:

- **Keep the script a thin shell.** Decisions, derivations, and parsing live in `src/lib/**` functions
  that take plain inputs (a buffer, a roster, rows) and return plain outputs, so the script is only
  fetch → call → persist. `parseDemoFile()` / `parseDemoSabremetrics()` are the model: `demo-ingest.ts`
  and a vitest file call the same functions.
- **Test with realistic input, not only hand-built input.** A hand-built fixture encodes the author's
  assumptions, so it cannot surface a shape nobody modeled. Where the input is a real artifact (a demo),
  keep a small corpus of real ones and assert match-level invariants over them — see
  [`demo-ingestion.md`](./demo-ingestion.md)'s "Real-demo corpus".
- **Assert facts about the whole result, not one algorithm.** Cross-cutting invariants (every row maps
  to a live round, no entity dies twice in a round, the derived score equals the confirmed score) catch
  a bug in any one collector even when that collector's own unit tests pass.
- **A missing external fixture skips; it never fails.** A corpus that needs credentials or a large
  download is opt-in locally, so a plain checkout's `npm test` stays green and offline.

## Don't caption a page instead of designing it

A page never gets a subheading whose only job is to narrate what the UI below it already shows
("Pick a map and start the shared server — no roster, no stats, first come first served."). If a
page's purpose or controls aren't legible from their own layout, labels, and affordances, that's a
design gap — fix the design, don't paper over it with explanatory prose. A heading names the page; it
doesn't summarize the page.

## Cite code by symbol, not by line number

Reference code by the **name** of the thing — `getGauntletStats()` in `src/lib/queries/gauntlet.ts`, the
`LeaderboardRow` type in `src/lib/types.ts` — never by line number (`gauntlet.ts:824`). Line numbers
rot the instant anything above them changes, and a wrong line number is worse than none: it sends a
reader to unrelated code. Symbol names survive refactors and stay greppable. This applies to docs,
comments, commit messages, and PR descriptions alike.

## Reference issues in a PR body with a closing keyword — only when the PR fully resolves them

Use a GitHub closing keyword — `Closes #123`, `Fixes #123`, or `Resolves #123` — only when the PR
fully satisfies that issue, with nothing left to follow up on. Merging then auto-closes it, which is
the correct outcome: shipped work should show as closed, not left open with no signal it landed.

If a PR only partially addresses an issue, or the issue describes a follow-up that's explicitly
out of scope, reference it with a bare `#123` instead and leave the issue open — a closing keyword
there would auto-close it on merge while real work still remains. Use one line per issue if a PR
touches several, mixing closing and bare references as appropriate to each.

## Centralize derivations; components only render

Any join, aggregation, or derivation belongs in the data/util layer (`src/lib/queries/`,
`src/lib/util.ts`), behind a helper that returns a **fully-shaped** value. Components should render
what they're handed, not re-derive it. If you catch yourself writing a `.reduce()`/join inside a
`.tsx` file, that's the signal to move it into a shared helper and have every call site use it — two
copies of the same logic will drift apart. This is the single most important structural rule in the
codebase.

## Derive from canonical sources, not ad-hoc recomputation

When a source of truth already exists, read it — don't recompute. Aggregates come from
`player_season_leaderboard`, not client-side math. Ordering comes from the documented canonical sorts
(`canonicalSort()`, `canonicalSortValues()`, `canonicalGauntletRankMap()`), not a one-off
`.sort()`. "Did this match happen?" comes from `isPlayedScore()`, not `final_score != null`. Reusing
the canonical source keeps every view consistent and means a fix lands in one place.

## Prefer shared primitives over re-rolling

Before hand-rolling layout, interaction, or styling, check whether a shared primitive already exists
and compose it instead. The codebase deliberately factors these out — stat-tile grids, tab bars,
season filters, the hover/lift classes, the responsive-table treatment — precisely so they stay a
*system* rather than drifting into per-component one-offs. See [`visual-conventions.md`](./visual-conventions.md)
for the visual primitives. When you genuinely need something new, ask whether it's a new *shape* or
just a new *parameter* (color, count) of an existing primitive — usually it's the latter.

## A small performance gain is not, by itself, a reason to drop it

"The gain is marginal" can't be the sole reason to skip or discard a performance change, such as
running two independent awaits together or dropping a round trip. A small saving still lands on
every page that reaches it, and chains of helpers calling helpers compound it. The change still
has to earn its place on every other count: it has to be as clear, simple and correct as the code
it replaces (see the design heuristics above). A gain that needs obtuse code, a clever abstraction
or a speculative read is declined for that reason, not for its size.

- **Independent reads go in one `Promise.all`,** with `error` checked once, immediately after (see
  [`recipes.md`](./recipes.md)'s query-helper recipe). `batchedIn()`'s chunks already run this way.
- **Start a read before awaiting something it doesn't need.** When one step must wait on an earlier
  result (a player's season ids before their matches), whatever doesn't need that result can start
  alongside it. `matchIdsForSeasons()` (`queries/_shared.ts`) accepts its season ids as a promise
  for this, so a caller still working out which seasons it wants doesn't hold up the match read.
- **Truly dependent steps stay sequential.** Don't fire reads whose results may be thrown away just
  to look parallel.

## Adopt a cheap safeguard before the failure it prevents shows up

When a best practice costs no more than the code it replaces and its only payoff is future-proofing,
adopt it now. Don't wait for the failure it prevents to show up and justify it. These failures are
usually silent, so by the time one is noticed it has already produced wrong data, far from its cause.

This can look like it contradicts YAGNI, but the two cover different things. YAGNI rejects
speculative *features and abstractions*: a flag, a parameter or a layer built for a caller that
doesn't exist. This principle covers *known failure modes of the tools we already use*: PostgREST's
row cap, timezone drift between server and browser, an unchecked write. Each one is certain to bite
as the data and the audience grow; only the date is unknown. As with the performance rule above, the
safeguard still has to be as clear and simple as the code it replaces. One that needs obtuse code or
a clever abstraction is declined for that reason.

- **Page every unbounded read.** PostgREST returns at most 1,000 rows per request and drops the rest
  without an error. A read with nothing bounding it to a small set (no `eq` on an id or a parent)
  goes through `fetchAllPages()` (`queries/_paging.ts`), ordered by a unique key, even while the
  table holds a dozen rows; a long id list goes through `batchedIn()` (`queries/_shared.ts`). Paging
  a small table costs the same one request as not paging it. `getScrimNightRows()`
  (`queries/scrims.ts`) is the shape to copy. An `eq` on a column most rows share (a
  `formula_version`, a status) doesn't bound a read either. Every test runs with the fake client
  capping reads that have no `.eq()`/`.in()` filter at two rows (`test-support/setupPaging.ts`), so
  an unfiltered read that skips `fetchAllPages()` fails its test; a read filtered that loosely is
  caught only in review.
- **Check every write's outcome** (AGENTS.md's "Never swallow a write's outcome"), not just the ones
  that have failed before. A new mutation route gets the error check by construction: its writes go
  through lib functions that throw ([`recipes.md`](./recipes.md)'s "Add a mutation route").
- **Format a time of day on the client** (**Client-only values** below), whatever timezone today's
  players are in.

## Gate a tab on data, not "always render it"

A tab or sub-tab (`TabBar`/`tabCls` navigation) shouldn't render for a viewer who can only ever see
it empty. Before adding a tab, ask: does the underlying data exist yet, and if not, can *this viewer,
on this page* do something to produce it? Show the tab when either is true; hide it otherwise.

- **Data exists** — gate on the same signal the tab's content depends on, computed unscoped by
  whatever transient filter (season, side, …) the page also applies, so the tab doesn't flicker in
  and out as the user toggles that filter. `PlayerView`'s Trophy Case tab (`trophies.length > 0`) and
  Pathing tab (has a match with `replay_status === 'ready'`, from the full career `history`, not
  the season-filtered `filtered` — a played match alone isn't enough, since a replay may not exist for
  it yet) both follow this.
- **The viewer can produce the data here** — if the tab itself carries a generate/upload/dispatch
  action (an admin or in-match player can trigger it from that exact tab), show it regardless of
  current data so that action is reachable. `MatchRecapTab`'s 2D Replay sub-tab is always shown
  because its own empty state is a "Generate replay" button; its Heatmap and Pathing sub-tabs
  have no such action of their own (they only ever consume a replay generated from the 2D Replay
  tab), so they stay gated on the replay actually existing (`events`) instead.

Don't invent a third "show it anyway, it'll say 'no data'" tab — that's the case this rule exists to
prevent: a normal viewer gets a dead-looking tab with nothing to do about it.

## Document what *is*, not how it changed

**This applies to every committed artifact — docs, code comments, README / `note` / config fields,
`.cfg` files, tracked JSON — not just files under `docs/`.** Each describes how the system works
*now*, never how it got there. AGENTS.md's "Artifacts describe the present, not the past" is the
hard-rule statement; this is the working detail.

Cut on sight: dates, changelog prose, and the tells `previously / used to / earlier / re-enabled /
now / we discovered / confirmed live / disproved`, plus any past incident or prior version cited *as
explanation*. Rationale for a **current** choice stays (`X is set because Y`); narration of the
**change** goes (`X was Z, flipped to Y after W broke`).

**Litmus test:** if a sentence only makes sense to someone who saw the previous version, delete it.
The "why it changed" belongs in the commit message, PR, or conversation — never in the tree.

**One exception:** a deliberately maintained decision log kept to prevent regressing to a known-bad
configuration (e.g. the "Issues we've hit and how they were resolved" table in
[`cs2-stack-reference.md`](./cs2-stack-reference.md)) — in its one designated place, framed as forward
guidance, not scattered elsewhere.

When a change alters behavior, update the relevant doc in the **same** change, and when you add a
domain concept add it to [`glossary.md`](./glossary.md). A stale doc is worse than no doc.

## Diagrams are Mermaid, next to the prose they explain

When a flow, a state machine or a set of relationships is easier to see than to read, draw it as a
` ```mermaid ` code block in the doc that owns the area, never as an image file: GitHub renders it, a
diff shows exactly what changed, and an agent reads it as text. Label nodes and edges with the same
symbol names the prose cites (`prepareConfirmedSeason()`, `server_state`), so a grep for the symbol finds the
diagram too.

## Client-only values: dates, times, and hydration safety

Server-rendered HTML must match the client's first render pass. Anything that depends on the user's
timezone, locale, or the current clock produces different values on the Vercel server (UTC) and the
user's browser — React will either warn or silently show the wrong value until hydration corrects it.

**Rules:**

1. **Locale-sensitive date/time formatting** (`toLocaleString`, `toLocaleDateString`, weekday names,
   12h vs 24h) must be **deferred to the client**. Use the `<LocalTime>` component for inline
   formatted timestamps, or `useSyncExternalStore` (see `useHasMounted()` in `src/components/useHasMounted.ts`) to
   gate formatting behind a client-only check that returns `null` during SSR.
2. **Calendar-only dates** (no time-of-day component — e.g. season start dates, week windows) can
   render on the server if you pin both the `Date` constructor and the formatter to UTC:
   `new Date(str + 'T00:00:00Z').toLocaleDateString('en-US', { ..., timeZone: 'UTC' })`.
3. **`Date.now()` / `new Date()`** in render-time code (including `useState` initializers) will
   differ between server and client. Move these into `useEffect` so the value is only computed on
   the client.
4. **Never use `suppressHydrationWarning` to paper over a timezone mismatch.** It silences the React
   warning but the user still sees incorrect content flash on first load. Fix the root cause instead.

**Correct patterns already in the codebase:**

- `<LocalTime>` — uses `useSyncExternalStore` to return `null` on the server and format on the
  client only.
- A breadcrumb that names a date — `Crumb.localDate` (`src/lib/crumbs.ts`), rendered by
  `TopbarShell` through `<LocalTime>`.
- `<LocalDateInTitle>` — the page title is server metadata, so it can't wait for the client: it
  carries the date in a fixed zone, and this component swaps in the viewer's date after hydration.
- `<CountdownTimer>` — initializes state to `null` and computes in `useEffect`.
- `useCountdown()` in `MatchHeaderSection` — initializes to `''`, populates via `useEffect`.
- Server components (e.g. `page.tsx`) using `toLocaleDateString` with `timeZone: 'UTC'` — safe
  because server components never hydrate.

## Server pages that change on the clock refresh themselves at the boundary

A server-rendered check against the current time (check-in is open, the veto window has opened, this
is the current week) is decided once, when the page renders. Nothing re-renders it when the instant
passes, so a viewer with the page open sees the old answer until they reload. A page with such a
check renders `<RefreshAt iso={…} serverNow={…} />` (`src/components/RefreshAt.tsx`), which calls
`router.refresh()` once that instant arrives.

- **Compute the instant from the helpers the check uses.** Each check has a helper that returns where
  it flips — `scrimNightBoundaries()` for `isScrimCheckInOpen()` / `hasScrimNightStarted()` /
  `hasScrimNightEnded()`, `vetoWindowOpensAt()` for `isVetoWindowOpen()`, `weekWindowBoundaries()` /
  `currentWeekBoundaries()` for a `weekWindowMs()` / `findCurrentWeek()` check — and a test pins the
  check to flip exactly there. A refresh computed some other way can land on the wrong side of it.
- **One `RefreshAt` per page, at the next boundary.** Pass every instant the page's checks compare
  against to `nextRefreshInstant()` (`src/lib/util.ts`): it returns the earliest one still ahead, or
  `null` when there is none, and the page renders `RefreshAt` only when it isn't `null`. After the
  refresh the page renders the following boundary. Past instants are dropped, so it never fires
  straight away.
- **Pass the same `now` the checks used as `serverNow`.** `RefreshAt` waits `iso − serverNow`, never
  reading the viewer's clock, so a device clock that runs fast can't refresh before the server is past
  the boundary. Read the clock once per render and hand that one `now` to the checks, to the query
  helpers that take it (`getScrimNight()`, `getHomeGames()`) and to `RefreshAt`, so they can't
  disagree about which side of a boundary the page is on.
- **A boundary more than about 24.8 days out never fires** (`setTimeout`'s limit). Nobody keeps a tab
  open that long, and the page renders a nearer one when it next loads.
- **It is hydration-safe.** The instant and `serverNow` are computed on the server and passed as
  props, and the timer starts in an effect.

`RefreshAt` is for the clock only. A page that changes when the database does (a match is scored, a
server starts) needs Realtime or its own polling instead: a client component such as
`MatchServerPanel` that follows its own row, or `<RefreshOnServerState table={…} filter={…} />`
(`src/components/RefreshOnServerState.tsx`), which calls `router.refresh()` on a Realtime change to
the rows the page depends on.

- **Filter to exactly the rows the page shows.** `filter` is a PostgREST-style row filter —
  `week_id=eq.42` on the week page, `week_id=in.(…)` (`getSeasonMatchesRealtimeFilter()`) on the
  round, group and season hub pages, `id=eq.7` on the scrim match page. A delete can't be filtered, so
  a page that must hear one renders a second `event="DELETE"` subscription with no `filter`, as the
  scrim night page does for drop-outs and discarded matches.
- **One refresh per burst.** It refreshes 3 seconds after the last event, so a result (the score,
  then its players' stats) lands as one refresh with all of it.
- **`onlyPlayed`** narrows the refresh to a row whose `final_score` is played — the season hub follows
  results only.
- **`fallback`** adds a refresh when the tab becomes visible and every 30 seconds while it is, for a
  missed event. Only the scrim night's lobby uses it: each `router.refresh()` re-runs the whole server
  page, so a heavy page (the season hub, statistics) takes a narrow filter and no fallback, and gets
  the owner's approval before it follows the database at all.
- **Lazily fetched tab data refetches on a new version.** `router.refresh()` updates server props but
  keeps client state, so a client cache of fetched data (the season hub's tabs, `ScrimNightStats`)
  is keyed by `getStatsVersion()`, which the refreshed page passes down.
- **The table needs Realtime access.** It has to be in the `supabase_realtime` publication, with `anon`
  able to select its primary key and every filter column ([`recipes.md`](./recipes.md), "Add a new
  table").

## Name things for what they do

Functions, types, constants and files are named for their job, not for where the code comes from: an
algorithm, a library, a person or the task that prompted it. `seededRandom()` says what a caller gets;
the algorithm behind it (mulberry32) goes in its doc comment, where a reader maintaining it looks.

Two kinds of proper noun *are* the job, and stay in the name:

- **What a module integrates with** — a DatHost, Discord, MatchZy or R2 client is named for the
  service or format it talks to.
- **Domain vocabulary** — the league's own terms ([`glossary.md`](./glossary.md)) and standard terms
  a reader already knows, such as a snake draft, `lerp`, gzip or a stat like KAST.

## Identifiers vs. display names

Use `id` for routing, queries, and props; treat `name` as display-only. Don't key logic off a
display string — names can collide, change, or be user-typed (map names especially are free-form and
must be compared case-insensitively).
