# Architecture

System reference for DGLS — routes, auth, the mutation API, the database schema, and deployment.
For domain vocabulary see [`glossary.md`](./glossary.md); for stat formulas see
[`calculations.md`](./calculations.md); for the demo pipeline see
[`demo-ingestion.md`](./demo-ingestion.md).

## Tech Stack

- **Frontend:** Next.js 16 (App Router, TypeScript, Tailwind CSS)
- **Backend/Database:** Supabase (PostgreSQL, REST API, DB views)
- **Auth:** NextAuth.js with Steam OpenID
- **Demo storage:** Cloudflare R2 (S3-compatible) for uploaded `.dem` files
- **Deployment:** Vercel (Next.js frontend + a Python function for the EHOG recompute) + Supabase cloud (DB)

## Routes (pages)

| Path | Page |
|---|---|
| `/` | Home — the league at a glance. Banners on top for what needs action (a season open for signup, and for a signed-in player their open survey and superlatives vote); then **Upcoming** (the week ahead as a strip, `UpcomingWeekStrip` — each day in the viewer's timezone with its scrim night's seats, green when full or dashed amber when its maybes could fill it, and a diamond per league game, today outlined; a league game takes precedence, so on its day the diamonds come first and the scrim night's seats are muted without the day's green or amber — then scheduled games and scrim nights that haven't ended, soonest first — a scrim night as its seats, `ScrimSeats.tsx`, tinted green when full or edged amber when its maybes could fill it, with the viewer's own signup or Join, linking to its night page; the heading links to the current week or gauntlet round, or to `/scrims` when no season is running) and **To Be Scheduled** (unplayed games still needing a time, linking to the season's Schedule tab); the active season's standings (the latest finished season's between seasons) with each player's Form; and a sidebar of **My Stats** (a signed-in player's EHOG, career W-L, KDA and ADR, Next Match, Best friend, Worst nightmare and Match history — a Login prompt when signed out), **Top duos** and **Hottest Rivalries**. The page refreshes itself (`RefreshAt`) when a listed scrim night ends and when the current week changes (`HomeGames.boundaries`, from `currentWeekBoundaries()`). See [`calculations.md`](./calculations.md#home-page) for the figures |
| `/seasons` | Season index — all seasons (regular + gauntlet) |
| `/seasons/[id]` | Season hub — leaderboard + weekly schedule (or gauntlet bracket). Top-level tabs Regular Season / Gauntlet, plus **Survey** and **Superlatives** tabs when this viewer has something to answer or see (see [Post-season survey and superlatives](#post-season-survey-and-superlatives)). A finished season also has a **Recap** tab (see [Season recap](#season-recap)). An id in `SEASON_ID_ALIASES` (`src/lib/season-id-aliases.ts`) redirects to the Gauntlet tab of the season it names. A played result in either phase refreshes the page (`RefreshOnServerState` with `onlyPlayed`), and the tabs' fetched standings and stats refetch on the new `getStatsVersion()`. While the season is `UPCOMING`, under its title, `SeasonSetupDetails` lists its start date, map pool and buy-in (each TBD until set) for every viewer; an admin gets an `AdminMenu` (⋯) beside them whose **Set / Edit start date…**, **Set / Edit map pool…** and **Edit buy-in…** (until the schedule is generated) each open that line's editor in its place. Below that, the roster (`SeasonRosterPanel`) and, for an admin, the schedule entry point (`SeasonScheduleEntryPoint`) |
| `/seasons/[id]/weeks/[weekId]` | Regular-season **week** page — match preview (every match in the week), a scorecard ranked Wins → RWR% → ADR with each player's season-standings movement across the week, a labelled chip strip across the season's weeks (shown only when there is more than one stage to jump between, as on the round and group pages) and, once the season's gauntlet has a bracket, a Gauntlet chip to its first round. `[id]` is the season; `weekId` is `weeks.id`. The week id is authoritative: a mismatched `[id]` redirects to the week's season, and the id of a gauntlet round's `weeks` row redirects to `/rounds/` |
| `/seasons/[id]/rounds/[round]` | Gauntlet **round** page — every group in the round (real or not yet scheduled) as a `GroupPanel`: scorecard + games (a collapsible title bar in the season schedule's week-row style for every group, whether the round has one or several), plus a labelled chip strip across the rounds and a Regular season chip back to the season. `round` is the round number within the gauntlet; a round has a page as soon as the bracket does, scheduled or not. `[id]` is the season hub; a gauntlet's own id redirects to it |
| `/seasons/[id]/groups/[podId]` | Gauntlet **group** (pod) page — one group's type (Elimination / Wildcard / Final), scorecard (seed, W-L, RWR%, ADR, who advances or the final place), its games or "not yet scheduled" lineup, a chip strip across the round's groups and a Regular season chip. `podId` is `gauntlet_pods.id`. The week, round and group pages refresh on any change to a match they cover (`RefreshOnServerState` on `matches`: the week's own, or every match of the gauntlet, since a result fills later rounds, plus the gauntlet's `gauntlet_pods` for a group scheduled into a round's new week) |
| `/matches/[id]` | Match detail — veto banner, scoreboards, score entry, demo upload. An unplayed match's page refreshes itself (`RefreshAt`) when its veto window opens (`vetoWindowOpensAt()`) and, while it shows pre-match scouting, when its week's window opens or closes (`weekWindowBoundaries()`), since the rating projections and win probability show only inside that window |
| `/players/[id]` | Player profile — career stats + per-season breakdown + match log. Shows a "Formerly …" line if the player has past names. The viewer can rename themself in place here (`PlayerNameEditor`) if it's their own profile. An admin also gets **Manage accounts** (`AdminAccountLinks`), a modal that links or unlinks the player's Discord and Steam accounts by id and copies their claim link |
| `/statistics` | Cross-season career leaderboard + gauntlet stats. Static (`revalidate = 60`). Loads in two tiers: the page awaits what the Leaderboard tab needs, and `getStatisticsDetail()` (`queries/statistics.ts`) — the Stats, Advanced Stats and H2H tabs' league-wide per-match rows — streams in behind the first paint, read by `CareerDetailTabs` through `use()` under a `Suspense` boundary |
| `/tools` | Tools index — a card per open tool, from `TOOLS` (`src/lib/tools.ts`). Tools are public sandbox pages with no sign-in and no side effects: each reads league data and computes in the browser. Linked from the side nav |
| `/tools/schedule-lab` | Schedule Lab — pick a roster (or load a regular season's participants) and fixed-length format settings, generate schedule previews in the browser, and compare their scorecards side by side; nothing is saved. See [Schedule Lab](#schedule-lab-fixed-length-season-formats) |
| `/tools/win-probability` | Win Probability — pick two players per side (Shirts / Skins, no player on both) and see each side's EHOG win probability and each player's current EHOG, plus all three 2v2 splits of the four players ranked most even first, with a hedging note when any of them is still provisional. Odds come from `predictWinProbability()` (`src/lib/ehog.ts`) in the browser (`WinProbabilityCalculator`, rules in `src/lib/win-probability.ts`) over `getWinProbabilityData()` (`queries/win-probability.ts`); nothing is saved. See [`ehog.md`](./ehog.md#win-probability-calculator) |
| `/tools/gauntlet-preview` | Gauntlet Preview — step a qualifier count (`GAUNTLET_MIN_QUALIFIERS`–`GAUNTLET_MAX_QUALIFIERS`) and see the bracket `buildGauntletBracket()` produces, drawn by `GauntletBracketDiagram`, with a per-seed summary (bye, plays in, won't qualify) from `projectGauntletSeeding()`. Optionally loads a regular season's current standings (`getGauntletPreviewData()`, canonical-sort order) through the universal `SeasonFilter`/`useSeasonFilter()` (URL-backed `season`; only regular seasons are offered, so the Regular/Gauntlet checkboxes are hidden and "All seasons" means numbered seeds) so seeds read "Seed 3 (PlayerName)"; loading one also sets the count to its player count (clamped) until the stepper changes it. Public and read-only: `buildGauntletPreview()` (`src/lib/gauntlet-preview.ts`) runs in the browser and nothing is saved |
| `/maps` | Map index — pick/ban/skip counts per map |
| `/maps/[slug]` | Map detail — match history + per-player stats on that map |
| `/scrims` | Scrim nights — a month calendar (`ScrimCalendar`, days in the viewer's timezone via `monthGrid()`, `src/lib/calendar-month.ts`) over every night that hasn't ended (`getUpcomingScrimNights()`, `src/lib/queries/scrims.ts`) and every past night (`getPastScrimNights()`). Each day with an upcoming night shows its four seats (`SCRIM_MATCH_SIZE`): a filled person per definite signup, a hollow one per maybe, open seats dotted and anyone past four as `+N`. The day turns green once all four are definite, and gets an amber dashed border when its maybes could fill it; a past night shows a played mark; picking a day lists that day's nights — an upcoming one as its `ScrimNightPanel` (start time — a link to the night's page — and countdown until it starts; who's signed up split into Definite and Maybe; buttons to sign up as either, switch, or drop out; a "Here" pill on whoever has checked in), a past one as a results link — and, for a day from today to `SCRIM_MAX_DAYS_AHEAD` out, **Start a night this day** (`StartScrimNightForm`: a time in `SCRIM_START_STEP_MINUTES` steps, joining as definite or maybe). The calendar opens on the soonest upcoming night's day, or today. Admins get an `AdminMenu` (⋯) on each attendance row — check in or out (while check-in is open), switch between definite and maybe, remove — which confirms first for the night's only player, since removing them deletes a night with no matches — and one on the Attendance header whose **Add player…** opens the player picker to sign anyone up as definite or maybe; a non-admin sees neither. Checking yourself in is the night page's status bar. Below it, **Past nights** (`ScrimPastNights`: nights that are over with a scored match, newest first). The page refreshes itself (`RefreshAt`) when any upcoming night's check-in opens, it starts or it ends (`scrimNightBoundaries()`). See Scrim nights under Database |
| `/scrims/[id]` | A scrim night's page (`scrimNightHref()`), from `getScrimNight()`. Its link preview (`generateMetadata()`) is titled "DGLS · Scrim night" and gives the start in the league timezone (`formatLeagueDateTime()`, e.g. `Thu, Nov 5, 8:00 PM ET`) on one line and what the page is for on the next; it carries no signup counts, since a shared link outlives them. Above the tabs, the same on every tab and for an upcoming, running or final night, the night's status bar (`ScrimNightStatusBar`): the night's state — Upcoming (with a countdown), Happening now or Final, from `hasScrimNightEnded()`, with **Reopen** on a Final night for an admin or anyone signed up while it is still reopenable (`canViewerReopenScrimNight()`, after a confirm; `POST /api/scrims/[id]/reopen`) — the checked-in count while check-in is open (from `SCRIM_CHECK_IN_LEAD_MS` before the start), while the night hasn't ended, each league match scheduled in its window (`leagueMatchesDuring()` over `scrimNightLeagueWindow()`: from `SCRIM_LEAGUE_CLEARANCE_MS` before the start to that long after the night's projected end, `scrimNightEnd()`; the list goes once the night is over) with its diamond and time, linking to the match, and for a signed-in viewer their own commitment until the night ends (`ScrimCommitmentButtons`: Definite / Maybe, and Drop out once signed up; when the last player drops out and the night is removed, it goes back to `/scrims`) and, while check-in is open, their own Check in / Check out (checking in signs them up). The **Lobby** (`ScrimLobbyPanel`), about the current match, while a match is waiting — even once the night is over, since a match already made can always be started and scored — or, while check-in is open, once anyone has checked in or the viewer may end the night: with no match waiting, **Next Match** and **Generate Rounds** side by side for a checked-in player or an admin (a viewer who can't make one sees that a checked-in player makes the next), and beside them, while the night is running, **End night** for an admin or anyone signed up (`canEndScrimNight()`, the rule `requireScrimNightEndAccess()` enforces: started, not over, no match waiting for the server), after a confirm, which closes check-in and the lobby and turns the page to results; otherwise the lobby match as the same `MatchCard` every match list uses (`LobbyMatchCard`: map and lineups, status Up next until the server starts, then Live), linking to the match page, then — for the match's players and admins (`canManageScrimMatch()`, `buildScrimNightPageModel()`'s `canManageLobby`) — the match's header with Discard (`LobbyMatchConfig`) and, only while the match is unstarted, a collapsible **Configure** panel under it (a `CollapsiblePanel`, collapsed by default) with map (`MapPicker`: any known workshop map, or any other Workshop item by link or id), starting side (Skins start T / Shirts start T / Knife round / Random — saved as `matches.scrim_side_choice` and turned into `skins_starting_side` only as the match starts, by `applyScrimSideChoice()` in the provision route, so a random side is flipped then and nobody sees it beforehand) and lineup pickers drawn from the checked-in pool; the header and its Discard stay, without the pickers, after the match has run unscored. Every Discard on the night page (`ScrimDiscardButton`) asks for a confirm first. Under the card, in a section of its own, `MatchServerPanel` lets an admin start the server and get the connect string, and once the server has started gives any signed-in player the Join button and connect string (a signed-out viewer gets "Sign in to join the server"). The starting side is never on it. A night's page refreshes itself when check-in opens, when the night starts and when it would go idle (`RefreshAt` at `scrimNightBoundaries()`), when anyone makes a match for the night (`RefreshOnServerState` on `matches` INSERT, until the night is over), when anyone discards a match (`matches` DELETE, unfiltered since a delete can't be, so a discard on any night refreshes the page; followed even once the night is over), when the night ends or is reopened (`scrim_nights` UPDATE, followed even once it is over, so a reopen reaches viewers of the Final page) and, until it is over, when anyone signs up, checks in or drops out (`scrim_signups`). The night's matches play in `match_number` order: the lobby holds the first that still needs the server (`scrimMatchNeedsServer()`: no score, and its game isn't over — once its server is `tearing_down` or `done`, the demo is parsing and the next match can be made; the lobby follows its server state and its own `matches` row live for every viewer via `RefreshOnServerState` (every lobby edit bumps `scrim_revision`, so other viewers see it at once): Realtime, with a `fallback` refresh on the server state when the tab becomes visible and every 30 seconds while it is), and any others wait behind it: the Lobby points to them under **Up next** (each by number and map, with Discard for its players or an admin, and a **Running order** link to the Matches tab); the provision route refuses (409) a scrim match while an earlier one on its night still needs the server (`scrimMatchPlaysAfter()`), but takes the server from that earlier match at once when its game is over and it is still in its `tearing_down` scoreboard period (its players aren't counted as outsiders), and while a league match is scheduled within `SCRIM_LEAGUE_CLEARANCE_MS` (30 minutes) either side of now (`leagueMatchBlockingScrim()`, over the same `scrimLeagueWindow()` as the status bar's list, `code: 'league_match_due'`) — a league match always gets the one shared server — or while anyone is on the server, a DGLS match or players outside one (`getServerOccupancy()`, the admin server console's gate, `code: 'server_occupied'`; players count only while the server is running, `playersOnServer()`, since DatHost keeps reporting `players_online` after a stop). With no match waiting, **Generate Rounds** (`ScrimRoundsGenerator`) opens the Schedule Lab over the checked-in players (see [Schedule Lab](#schedule-lab-fixed-length-season-formats)) and queues the preview's games; making one match at a time with Next Match is the default. The body is tabs (`ScrimNightTabs`, URL-backed `?tab=` through `useTabState()`; each tab's content is rendered by the server page): **Lobby** (while the lobby exists), **Roster** (once anyone has signed up — `ScrimNightRoster`: the night's attendance split into Definite and Maybe, with a "Here" pill on whoever has checked in; while the night is on, an admin gets the same `AdminMenu`s as on `/scrims`, on each row and the Attendance header's **Add player…**; once it's over the list is read-only; it follows the Lobby, or with no lobby comes last, after any results), **Matches** (once the night has a match; `ScrimNightMatchList`, read-only like a season's Schedule: the night's running order — the matches whose game is over, in play order, each played one with map, score and each player's K/D and ADR and one with no score yet as Pending, then the match on the server as Live, then, while check-in is open, those still to start as Up next, by lineup; under each Pending row an admin gets an `AdminMenu` (`ScrimPendingMatchActions`) with **Confirm result…**, which opens the match page and its demo review, and **Discard…**, opening its `ScrimDiscardButton` in the menu), **Leaderboard** (`ScrimNightLeaderboard`, `buildScrimNightLeaderboard()`: Wins → RWR% → ADR over the night's scored matches, a tab once there are standings, after Matches; once the night is over and it has standings, it is the first tab), **Stats** and **Advanced Stats** (the season hub's `BasicStatsView` and `SabremetricsLeaderboardView` over the night's scored matches — `ScrimNightStats`, which fetches `getScrimNightStatsView()` from `GET /api/scrims/[id]/stats` when either tab first opens — one fetch shared by both, kept across tab switches until the content version changes (`getStatsVersion()`, `data_version`); Stats once a match is scored, Advanced Stats once one has parsed sabremetrics, `hasScrimMatchSabremetrics()`; no Plus stats, which need a league baseline) and **H2H** (`ScrimNightH2H`: the shared `H2HSection` over `computeH2H()` fed by `scrimMatchesToH2HInput()` — shown once the night has a scored match). Every tab is gated on having something to show, so an upcoming night has only Roster, and a night with no signups and nothing played has no tab bar. The page opens on the first tab present — as does a `?tab=` naming a tab the night doesn't have (`resolveTab()`) — so an upcoming night opens on Roster, a night with a lobby on Lobby, and a night that is over, with standings, on Leaderboard. What the page shows for a viewer — the status bar, the lobby match and the queue behind it, the running order, who may make, discard, resolve, end or reopen, and the tab order — is `buildScrimNightPageModel()` / `scrimNightTabOrder()` (`src/lib/scrim-night-page.ts`) |
| `/scrims/matches/[id]` | A scrim match's page (`scrimMatchHref()`, from `getScrimMatchDetail()`): the same score header, server panel, demo review, round strip and stat tabs as a league match — both pages load them through `loadMatchPageFacts()` (`src/lib/match-page-data.ts`) — without what a season brings (pick/ban, EHOG, scouting). It plays to 13. Its players and admins (`canManageScrimMatch()`, the lobby's rule) get Start server, sending the match's `scrim_revision` (a match changed since reloads), and the demo review. Linked from the night page's lobby and match list; `/matches/[id]` redirects a scrim match here. Until it is scored, its result landing refreshes the page (`RefreshOnServerState` on its own `matches` row, `onlyPlayed`) |
| `/admin` | Unified admin console (linked from the Topbar when `session.user.isAdmin`) — a standalone Server panel (shared DatHost server status/controls, see [`hosting.md`](./hosting.md)), a Quick actions panel (shortcuts for global tools like bulk demo re-parse), an Activity feed (every `background_jobs` row across all four pipelines plus live `ops_errors`, one newest-first list tagged Errored / In Progress / Completed and narrowed by tag/type/range filter chips, plus a separate History view), and Manage (Match/Player/Season — reschedule/veto/feature-toggle, rename/admin/Steam-link/EHOG recompute, season creation + gauntlet build/seed/reset). The former separate admin pages (`jobs`, `matches`, `players`, `servers`, `ops-errors`, `seasons/new`, `seasons/gauntlet`) now redirect here via `?section=`/`&type=` |
| `/admin/seasons/gauntlet/manual/[id]` | Manual gauntlet pod editor — a full drag/pick/validate/save flow, kept as its own route rather than folded into the console |
| `/admin/seasons/roster/[id]` | Roster Editor — `SeasonRosterPanel` for a season that isn't over, reached from the season page's "Edit Roster" link once the schedule is confirmed or a game is played; until then the season page shows the panel itself |
| `/admin/seasons/schedule/[id]` | Regular-season Schedule Editor — hand-edit any match slot, then confirm. Generation itself happens on `/seasons/[id]` (`SeasonScheduleEntryPoint`, shown to admins until the schedule is confirmed): if no schedule draft exists yet, that's where the doubleheader-policy choice and "Generate Schedule" live, landing here immediately after; once one exists, that same spot is just an "Edit Schedule" link here |
| `/admin/seasons/survey/[id]` | Admin view of a regular season's post-season survey: custom-question builder (editable until the survey is opened), open/close, anonymised results, reset. Linked as "Survey" from each non-upcoming season row in Manage → Season |
| `/admin/seasons/superlatives/[id]` | Admin view of a regular season's superlatives vote: choose superlatives, open/close voting, tallies, reset the vote. Linked as "Superlatives" from the same Manage → Season row; independent of the survey page |
| `/auth/steam` | Steam auth landing — completes `signIn()` after the OpenID bounce |

`/career-stats` and `/players` redirect to `/statistics`, and `/scrim` to `/scrims` (`redirects()` in `next.config.ts`).

### Week, round and group pages

Weeks, rounds and groups are linkable stages under a season hub. A regular week is the group (its matches are independent 2v2s over the whole roster); a gauntlet round contains **groups**, which are pods. All URLs are built by the route helpers in `src/lib/crumbs.ts` (`weekHref()`, `roundHref()`, `groupHref()`, `gauntletHref()`) — readable path segments carrying real ids (a round, which has no row of its own, by its number) — and every page's breadcrumb trail comes from `buildCrumbs()` in the same file:

```
Regular:  DGLS › Seasons › Season 5 › Week 3 › Match 2
Gauntlet: DGLS › Seasons › Season 5 › Gauntlet › Round 2 › Group 1 › Game 2
```

Every level but the last links to its page; `TopbarShell` hides the middle levels below `sm`.

Data and shaping are split: `getWeekView()` / `getGauntletStageData()` (`src/lib/queries/groups.ts`) fetch (a week page reads full rosters only for the weeks up to its own, plus a light all-weeks listing for the chip strip; a week's Open Graph image reads only that week through `getWeekSummary()`), and the pure `deriveWeekView()` / `deriveWeekSummary()` / `deriveRoundView()` / `deriveGroupPageView()` (`src/lib/stage-views.ts`) build the scorecards, outcomes and navigation each page renders. The row shapes both layers share (`WeekWithMatches`, `GauntletRound`, `BracketPod`, …) live in `src/lib/stage-types.ts`, which `queries/` re-exports. Each page exports its own `generateMetadata()` (title plus a one-line matchups description from `describeMatchups()`, `src/lib/seo/stage-meta.ts`) and an `opengraph-image.tsx` rendered by `renderStageOg()` (`src/lib/seo/stage-og.tsx`); `getStagePagePaths()` feeds the sitemap. The season hub's week and round rows and each group on a round page are one component, `CollapsibleSection` (`src/components/CollapsibleSection.tsx`, over `StageBar`: a caret button that expands/collapses, and a title that links to the page; uncontrolled by default, or controlled with `open`/`onToggle` where the hub keeps the state in the URL), and lead to these pages (`hubSeasonId` on `SeasonTabView`, `ScheduleList`, `GauntletRoundsList`). Each page's heading (`StageHeader`) comes from `stageHeading()` in `src/lib/crumbs.ts`, built from the same labels as its breadcrumbs, and the nav strip's cross-link chip from `regularSeasonLink()` / `gauntletLink()` there, placed by the link's `direction` (back above the chips, forward below). The scorecard ranking rules are in [`calculations.md`](./calculations.md#group-scorecards).

### Schedule Lab (fixed-length season formats)

The round-robin generator (`buildSeasonSchedule()`, `season-schedule.ts`) makes every pair partner exactly once, so a season's length is set by its roster: N players need N−1 or N weeks. `buildFormatPlan()` (`src/lib/season-format.ts`) is the fixed-length alternative: the admin picks the length and the planner covers as much of the league as that length allows. It is pure — players with their EHOG state in (and optionally a `LedgerSeed`: a `sideBalance` its Shirts/Skins labels start from, and earlier `matches` it continues from), a plan and a scorecard out — and `/tools/schedule-lab` (`ScheduleLabView`) runs it in the browser on `getScheduleLabData()` (`queries/schedule-lab.ts`), so previews can be generated and compared freely without touching the database. The search runs in a Web Worker (`src/lib/season-format.worker.ts`, started by `ScheduleLabView`), so the page stays responsive while it runs and Cancel terminates the worker; the worker calls the same `buildFormatPlan()`, so a seed yields the same plan as a main-thread call. The Lab passes each player's career side balance (`getScheduleLabData()`'s `sideBalance`) so a plan stored with Use for season evens out the career total like a generated round robin does; a scrim night's rounds pass the night's earlier matches as the seed's `matches`, so a plan avoids their repeated teammate and opponent pairs, gives those who already played more fewer games and balances sides against them, as Next Match does. A plan can also continue a season under way, one stage at a time: `FormatBuildOptions.played` (`PlayedStages`) hands `buildFormatPlan()` the stages already played — their weeks and divisions — and each player's real record over them. The plan keeps those stages, counts their games into its pair history, and plans only the stages after them, drafting each from the real records so far (`'season-win-rate'`) rather than simulated ones; stepping a season stage by stage repeats the same call at every boundary. A game made before the plan counts for every player in it who is still in the plan, so a player who has left the roster doesn't drop it for the others; its games count into each player's prior game count, so a later stage gives those who played less more games. `planNextStage()` (`season-stage-engine.ts`) does that for a real season: `playedStagesFromSchedule()` (`season-stages.ts`) reads the season's weeks as the played stages (matches by `division`, pods as groups, byes in their player's division, records from the played matches' results), the plan drafts the next stage from those results with sides starting from each player's career side balance (which counts the season's played matches), and `stageDraftWeeks()` keeps just that stage's weeks (later stages are drafted when their turn comes). It refuses (as issues, a 400 from the route) a season whose weeks aren't numbered 1 to the played count, whose played stages hold an unscored match, or whose weeks can't be read as the stages (`PlayedStagesError`). `appendSeasonWeeks()` stores the weeks with the `append_season_weeks()` DB function — refused for a season with no weeks yet, or week numbers that don't continue straight on from its last (no gap, no repeat) — through `POST /api/seasons/[id]/schedule/append` (admin only, an ACTIVE regular season with stored `format_settings`): an empty body returns the planned weeks to review, and a body with `weeks` stores those reviewed weeks rather than planning again, refused with 409 when they aren't as many as `nextStageLength()` gives the next stage now (the settings or planned stages changed since the plan). The settings are the season's `format_settings` and the stages planned are its `format_stage_weeks`, so the request carries neither: the weeks the season has must be those stages' (a mismatch is refused), and the new stage takes its length from `stageLengths()`, which keeps the planned stages' weeks and splits the weeks the settings leave evenly over the stages after them. `append_season_weeks()` records the stage it adds in `format_stage_weeks` in the same transaction. The season page offers an admin **Plan next stage** (`PlanNextStage`), which shows the planned weeks before **Add to schedule** stores them, and a **Format settings** form (`SeasonFormatSettingsForm`, the Lab's `FormatSettingsFields` over the season's settings) that saves through `PATCH /api/seasons/[id]/format-settings` for an `UPCOMING` or `ACTIVE` season, which stores the settings with `set_season_format_settings()`: under the season's row lock (the one `append_season_weeks()` takes) it checks the planned stages are still the ones the settings were validated against, and a stage appended in between returns 409. A change to any setting applies to stages not yet planned: `formatEditIssues()` refuses settings that leave a later stage without a week, so raising the weeks from 8 to 9 after stage 1 of two makes stage 2 five weeks, and changing the stage count re-splits the weeks stage 1 leaves. `confirm_season_schedule_draft()` and `append_season_weeks()` insert weeks through one `insert_schedule_weeks()` helper. An optional `effort` (`FormatBuildOptions`) scales the annealing search length for tests that build many plans; a normal build leaves it at 1. `season-format.sweep.test.ts` runs `buildFormatPlan()` at a short effort over a grid of roster sizes, divisions, week counts, week shapes, stage counts and draft orders, asserting every setting `formatIssues()` accepts builds a plan (every week has games somewhere, and with one stage every player gets the same game count at full effort) and every refused one returns `{ ok: false }`; `npm test` runs a spread of the grid and `npm run test:format-sweep` runs all of it (players 4–24, divisions 1–3, weeks 1–16). A scrim night embeds the same `ScheduleLabView` to generate rounds (`ScrimRoundsGenerator`): a fixed roster of the checked-in players, its weeks named rounds (`period`), one preview at a time with its matchups first and its scorecard in a collapsed Details section (`comparePreviews` off), and a button on the preview (`planActions`) that queues the plan's games. On `/tools/schedule-lab` an admin also gets **Use for season** (`UsePlanForSeason`) on the shown preview: it stores the plan as an `UPCOMING` season's schedule draft by `POST /api/seasons/[id]/schedule` with `weeks` set to the plan's first stage, `stageDraftWeeks()` over `planToDraftWeeks()` (`src/lib/season-plan-draft.ts`) — a game becomes a match numbered in play order, a `'group'` week's two games share a `pod_number`, idle players become byes — and opens the draft editor; for a plan with several stages it stores only the first (later stages are planned from real results), sending the plan's `settings` with those weeks; `generate_season_schedule_draft()` stores them as the season's `format_settings`, and the first stage's week count as its `format_stage_weeks`, in the same transaction as the draft; the engine refuses weeks that aren't the first stage, and a request without settings, a regenerated round robin and `delete_season_schedule_draft()` all clear both. The Lab's **Load a season's settings…** puts a season's stored settings back in the form. `createSeasonScheduleDraftFromWeeks()` (`season-schedule-draft-engine.ts`) validates those weeks first (`validateDraftIntegrity()` against the season's roster, and every roster player plays), replaces the season's draft, and stores the strictest requirement the weeks meet (`strongestMetRequirement()`) unless the request names one. A plan with several divisions stores each match's `division` too.

Settings (`SeasonFormatSettings`):

- **Weeks** — season length.
- **Each week** — `match`: about one 2v2 a week; `group`: about one group a week, four players playing two games back to back with two different team splits (the gauntlet's pod). Every player gets the same number of matches or groups — the count nearest one a week that every division can split into whole units of four — so when a division doesn't divide by 4 the weeks differ: one fewer unit leaves the leftover players a bye, one more seats a few players in a second match or group (a doubleheader). A second unit never seats the same four players as a first one in the same week.
- **Divisions** — how many divisions the roster is drafted into, at least 4 players each; games stay inside a division.
- **Draft divisions by** — what players are valued by before the draft: EHOG, a win rate (a chosen regular season's `player_season_leaderboard` records, or every regular season's summed, passed in as `FormatPlayer.record`; a player with no record ranks at 50%, EHOG breaking ties), or random (seeded, so a preview is reproducible).
- **Draft order** — how players are dealt into divisions: **snake** (1-2-2-1, an even spread of skill), **straight** (1-2-1-2, division 1 always picks first), **tiered** (the top players together in division 1, and so on: skill divisions, each division's size set by `tierSizes`, at least 4 each and adding up to the roster), or **balanced** (`balanceDivisions()`: a swap search for the even-sized split whose divisions' average value — EHOG or win rate — is closest; random has no value to balance, so that pairing is refused).
- **Stages** — how many stages the weeks split into (1 drafts the divisions once; at most one per week, the longer stages first). Each stage after the first re-drafts the divisions, either by the season's **win rate so far** (EHOG breaking ties) in the same draft order — a tiered draft makes this promotion and relegation, and a plan, built before any game is played, simulates the weeks so far, each game's winner drawn from its predicted win probability with the plan's seed — or for the **most new pairings** (`mostNewPairings()`): a swap search, at the previous stage's division sizes, for the split that puts the most pairs who haven't met yet in the same division, the closest EHOG averages breaking ties.
- **Avoid lopsided teams (EHOG)** — penalizes team splits whose predicted win chance is outside 25–75% (`LOPSIDED_MARGIN`).

Every player plays the same number of games; `formatIssues()` refuses settings that can't keep that promise (a division under 4, a week that would put one player in 3 matches or groups, or a 4-player division in two groups in one week — four players have only three team splits, so that repeats a matchup) with a reason, instead of producing an uneven plan. The search is simulated annealing over which player fills each slot of a fixed week template and which of a game's three team splits is played, weighted in order: equal game counts, no exact rematch inside a group or a doubleheader, no repeat teammates, every pair meets, lopsided games, piled-up repeat opponents. Shirts/skins are labelled afterwards with `optimizeSideBalance()`, so side balance and the EHOG term never compete: flipping sides doesn't change a game's win probability. EHOG only shapes who plays whom and where a player is seeded; standings remain Wins → RWR% → ADR (`canonicalSort()`).

The scorecard (`scoreFormatPlan()`) counts pairs that can interact: two players are a reachable pair when they share a division in at least one stage (`reachablePairs()`), so "Different teammates … of N" is a player's most division-mates across the stages, and the pair totals are over reachable pairs only, so plans with different division counts are measured against what each can achieve. "Players who miss someone" is league-wide instead: a player counts if they never play with or against anyone in the league, including someone a division kept them apart from. It reports games per player, the most games one player plays in a week, how many weeks hold a doubleheader (someone in a second match, or a second group) and how many hold a bye, distinct teammates per player, pairs who partner, players who never meet someone (as teammates or opponents), repeat-teammate pairs, lopsided games, and the worst Shirts/Skins imbalance.

## Auth System

Players authenticate via **Steam OpenID**. The flow:

1. User clicks "Sign in with Steam" → `/api/auth/steam` redirects to Steam
2. Steam bounces back to `/api/auth/steam/callback`, which validates the response, mints a short-lived signed token, and redirects to `/auth/steam`
3. The `/auth/steam` page calls NextAuth's `signIn("steam-credentials", { token })` to establish a session
4. On first login a `RegisterModal` appears. If the URL carries an admin-issued claim link (`?claim=<token>`, minted via `GET /api/players/[id]/claim-link` and handed out of band, valid for 7 days — `CLAIM_TTL_MS` in `src/lib/playerClaim.ts`), the player confirms and links their Steam account to that specific, already-known player record; otherwise they create a new one. Self-service linking to an arbitrary existing record is not possible — the claim token is what proves the player was actually handed that record.

Once linked, `session.user.playerId` is set. Admin players (`players.is_admin = true`) get elevated permissions: editing submitted scores, clearing pick/ban steps, and setting season start dates. `is_admin` is carried on the session token as `session.user.isAdmin`, re-derived from the DB on every session read rather than cached for the JWT's lifetime — a demotion (or promotion) takes effect on that player's very next request. It gates the Topbar's admin-console link; `src/app/admin/layout.tsx` is the actual enforcement point for every route under `/admin/**`, so individual admin pages don't repeat the check.

**Development shortcut:** When `NODE_ENV=development`, two mock login providers (`dev-zach-mock` / `dev-dan-mock`) appear that skip Steam auth entirely and sign you in as a known player. No `STEAM_API_KEY` needed locally.

**Staying on next-auth v4.** Sessions run on `next-auth` v4, whose peer range covers Next 16, and the v5 line (Auth.js) is published only as a beta prerelease, so v4 stays until v5 ships stable or a Next major drops v4 support. Auth is deliberately thin — Steam OpenID lives in our own `/api/auth/steam*` routes and reaches NextAuth only as the signed-token `CredentialsProvider` in `src/lib/authOptions.ts` — so the migration surface is small and mechanical:

- `src/lib/authOptions.ts` → an `auth.ts` exporting `{ handlers, auth, signIn, signOut }` from `NextAuth(config)`; the `steam-credentials` and dev mock providers and the `jwt`/`session` callbacks port as-is.
- `src/app/api/auth/[...nextauth]/route.ts` → re-export `handlers.GET`/`handlers.POST`.
- `src/lib/session.ts` (`getSession()` / `requireSession()`) → wrap `auth()` instead of `getServerSession(authOptions)`; it is the one server-side seam, so its callers are unchanged. Its test-session override keeps working unchanged.
- `next-auth/react` (`SessionProvider`, `useSession`, `signIn`, `signOut`) keeps its API; client components change only if imports move.
- `src/types/next-auth.d.ts` module augmentation moves to the v5 `next-auth` / `next-auth/jwt` declarations, and `src/lib/test-support/mockNextAuth.ts` follows the new server entry point.
- Env: `NEXTAUTH_SECRET`/`NEXTAUTH_URL` become `AUTH_SECRET`/`AUTH_URL`.

**Discord account linking** is a separate, self-service flow from Steam sign-in — it links an already-authenticated player's Discord user id (`players.discord_id`) rather than establishing the session itself, and never touches the session or JWT. `GET /api/auth/discord/link` (session-gated) redirects to Discord's OAuth2 consent screen with a signed `state` param (`signDiscordLinkState()`/`verifyDiscordLinkState()`, `src/lib/discordLinkState.ts`, same HMAC-signed-token shape as `playerClaim.ts`) naming the calling player; `GET /api/auth/discord/callback` verifies it, exchanges the code, reads the Discord user id via `/users/@me`, and writes `discord_id` — refusing if that id is already linked to a different player. A genuine failure there (as opposed to the player simply declining consent) is recorded to `ops_errors` (`discord_link`) — see "Surfacing best-effort failures" below. `DELETE /api/players/me/discord` is the self-service unlink (mirrors `PATCH /api/players/me/name`'s auth pattern); `PATCH /api/players/[id]` also accepts `discord_id` as an admin override (`null` unlinks, a 17–20 digit snowflake links by hand), the same shape as its existing `steam_id` handling. `DiscordLinkButton.tsx`, shown only on a player's own profile, is the UI for both halves.

Linking also creates a cosmetic per-player Discord role named after the player's current DGLS name (`createNameRole()`, `src/lib/discord-roles.ts`) — mentionable by anyone, positioned directly below the bot's own top role so its color is visible, id stored in `players.discord_name_role_id`. It's kept in sync on rename (`renameNameRole()`, wired into both `PATCH /api/players/[id]` and `PATCH /api/players/me/name`) and deleted on unlink (`deleteNameRole()`, wired into both unlink paths, which read the stored id with `getStoredNameRoleId()` first and answer 500 without unlinking if that read fails) — a name role only makes sense while linked, unlike `@Participants` (below), which unlinking deliberately never touches. The player sets the role's color themselves via the `/name-color` slash command (`setDiscordRoleColor()`).

**Access-control gates:** session-scoped mutation routes (not `/admin/**` pages, which the layout above covers) delegate to one small dedicated gate file per access shape rather than reimplementing the check inline — `admin-access.ts` (admin-only), `match-access.ts` (admin-or-in-match), `season-roster-access.ts` and `scrim-signup-access.ts` (admin-or-self, both through `selfOrAdminTarget()` in `access-control.ts`), `feedback-access.ts` (`requireSeasonFeedbackAccess()` for a player who played the season; `requireSeasonFeedbackAdmin()` for an admin acting on a regular season). All of them return the shared `AccessResult<T>` discriminated union (`src/lib/access-control.ts`): `{ ok: true, ...T }` or `{ ok: false, status, error }`, so a caller's `if (!access.ok) return accessDenied(access)` (also in `access-control.ts`, which builds the JSON error response from the result's `status` and `error`) works identically regardless of which gate it called. A gate fails closed: when one of its own reads errors, it throws (or, as `requireSeasonRosterAccess()` does, returns `status: 500`), so the route answers 500 rather than a 401/403/404 that misreports a broken read as a denial — `isPlayerAdmin()` and `requireMatchAccess()`'s reads end in `.throwOnError()` for this. A new permission tier (e.g. a "season commissioner" role) should get its own gate file returning `AccessResult<...>` rather than a bespoke shape. `machine-auth.ts` (shared-secret routes called by the game server, not a browser session) is deliberately not part of this family — see its own docstring.

**Route error responses:** a route's catch block returns `internalError(err, fallback)` (`src/lib/route-errors.ts`): a 500 carrying the thrown error's message, or the route's own fallback text for a non-`Error` rejection. A match-day write (`src/lib/match-day.ts`: the veto, schedule, feature and recording writers) throws `MatchNotFoundError` for an id no match has, which a route's catch block answers with `matchWriteError(err, fallback)` (same file): a 404, otherwise `internalError()`. Scrim routes that can also hit a refused-write conflict use `scrimErrorResponse(err, fallback)` (`src/lib/scrim-route-errors.ts`), which answers the 409 first.

## API Routes (mutation endpoints)

Most mutation routes require a valid session (caller in the match or an admin). The DatHost/MatchZy
hosting + ingestion routes are their own subsystem — see [`hosting.md`](./hosting.md); the machine-auth
ones (`matchzy-config`, `ingest/matchzy-log`) are called by the game server, not a browser. A new
mutation route writes through a lib function that throws on failure — see
[`recipes.md`](./recipes.md)'s "Add a mutation route".

| Method | Path | Description |
|---|---|---|
| `PATCH` | `/api/matches/[id]/veto` | Submit a single pick/ban step (auto-provisions the server on completion). `setVetoFields()` writes a step only while its field still holds the value the request read (empty for a first fill), so a step another request filled or changed is a 409 (`VetoStepChangedError`), and returns the pick/ban fields as the write left them. The season format's auto-picked map (`vetoAutoPick()`) and the completion check that provisions the server read that returned row, so two teammates filling different ban slots at once still end with the map picked |
| `PATCH` | `/api/matches/[id]/score` | Submit final score + player stats (tears down the server; posts a `#announcements` Discord alert and closes the match's Discord thread, if any, the first time a match transitions into "played" — see [`hosting.md`](./hosting.md)) |
| `PATCH` | `/api/matches/[id]/schedule` | Set a match's scheduled time (the write is `setMatchScheduledAt()` in `src/lib/match-day.ts`, beside the veto, feature and recording writes) — a gauntlet pod's Game 1 and Game 2 are each set independently here (see [Gauntlet bracket scheduling](#gauntlet-bracket-scheduling) for when they're instead paired 30 minutes apart automatically) |
| `PATCH` | `/api/matches/[id]/feature` | Toggle a match's `is_feature_match` flag (admin only); 404 when no match has that id |
| `POST` | `/api/matches/[id]/demo/upload-url` | Mint one or more presigned Cloudflare R2 URLs to upload `.dem` file(s) — more than one for a match split across recordings by a server restart (see [`demo-ingestion.md`](./demo-ingestion.md#multi-segment-demos-a-match-split-by-a-server-restart)) |
| `POST` | `/api/matches/[id]/demo/segments/finalize` | Write the manifest naming a multi-segment upload's segment keys, once every one is confirmed present in R2 ([`demo-ingestion.md`](./demo-ingestion.md#multi-segment-demos-a-match-split-by-a-server-restart)) |
| `POST` | `/api/matches/[id]/demo/parse` | Parse the uploaded demo (single file, or every segment a manifest names) in-request, for editing an already-played match's stats from a fresh demo (see [`demo-ingestion.md`](./demo-ingestion.md)) |
| `GET/DELETE` | `/api/matches/[id]/demo/result` | Read / dispose the staged demo-ingest result ([`hosting.md`](./hosting.md)) |
| `POST` | `/api/matches/[id]/demo/dispatch` | Dispatch `demo-ingest.yml` for the demo already in R2 — first-time ingestion for a manual upload, or a re-parse of an already-scored match (manual counterpart to `ingest/matchzy-log`'s auto-dispatch) |
| `GET/POST` | `/api/matches/[id]/server/{status,provision,teardown}` | Per-match DatHost server lifecycle ([`hosting.md`](./hosting.md)) |
| `GET` | `/api/matches/[id]/matchzy-config` | Machine-auth MatchZy config (`matchzy_loadmatch_url` target) |
| `POST` | `/api/ingest/matchzy-log` | Machine-auth: MatchZy remote-log events — `map_result` records the job, dispatches parse, tears down the server; `going_live`/`round_end` feed the live score |
| `POST` | `/api/matches/[id]/replay/dispatch` | (Re)trigger the replay Action ([`replay.md`](./replay.md)) |
| `POST` | `/api/maps/[slug]/radar/dispatch` | (Re)trigger the radar-build Action for a map (admin only; [`replay.md`](./replay.md)) |
| `POST` | `/api/seasons` | Create the next regular season (`UPCOMING`, named after the highest existing season number + 1) with an optional `map_pool`/`new_maps` and an optional `buy_in_amount` — absent or `null` stores `null` (TBD); written by `createSeason()` (`src/lib/season-setup.ts`: new maps first, then the season row), a 500 if either write fails (admin only) |
| `PATCH` | `/api/seasons/[id]/map-pool` | Set or clear (empty `map_pool`) an unscheduled, unplayed regular season's map pool — empty or exactly 5 maps; new maps are upserted into `maps` (`setSeasonMapPool()`, `src/lib/season-setup.ts`, which leaves the pool unchanged if either write fails). A season without a pool can't confirm its schedule (admin only) |
| `PATCH` | `/api/seasons/[id]/buy-in` | Set an unplayed regular season's `buy_in_amount`: 0–999.99 with at most two decimals (`0` is a free season), or `null` for TBD (`parseBuyInInput()` in `season-buy-in.ts`); the key itself is required. Refused with 409 once a schedule draft or confirmed schedule exists. One `set_season_buy_in()` RPC call checks the season and its schedule and writes the amount under the season row's `for update` lock — the lock every schedule-draft function takes — so a concurrent schedule generation can't land between the check and the write (admin only) |
| `PATCH` | `/api/seasons/[id]/start-date` | Set season start date — a real `YYYY-MM-DD` date (`isDateOnly()`, `src/lib/util.ts`, also the gauntlet routes' check) or `null` for TBD; 400 for anything else, 404 for no such season (admin only) |
| `DELETE` | `/api/seasons/[id]` | Delete an unscheduled, unplayed regular season outright, through `deleteUpcomingSeason()` (`src/lib/season-setup.ts`) and the `delete_upcoming_season()` function: one transaction clears its schedule draft and `season_players` roster and deletes the season, and refuses (404 for no such season, 400 for a gauntlet or non-`UPCOMING` season or one with real `weeks`) under the season's row lock (admin only) |
| `DELETE` | `/api/ops-errors/[id]` | Dismiss an `ops_errors` row, any entity type (admin only) |
| `POST` | `/api/scrims/[id]/announce` | Post a scrim night's Discord message by hand — the announcement, or the night message once due — replacing any on record (admin only); the "Post announcement" menu item and the Retry on live `scrim_*` ops-errors rows |
| `POST` | `/api/matches/[id]/schedule/retry-reminder` | Retry a live `discord_schedule_reminder`/`discord_notify_reminder` ops-errors row for one match (admin only) — the "Retry" action `OpsErrorList`/`AdminActivityFeed` show on those rows |
| `POST` | `/api/seasons/[id]/gauntlet/preview` | The field size and the standard gauntlet's settings a build would start from, without writing anything (admin only) |
| `POST` | `/api/seasons/[id]/gauntlet` | Add an active season's playoffs phase and build its bracket *shape* from the body's `settings` (`PlayoffsSettings`) or the standard gauntlet — unseeded, nothing materialized (admin only) |
| `PUT` | `/api/seasons/[id]/gauntlet` | Replace an unseeded gauntlet's bracket and stored playoffs settings with ones planned from the body's `settings` for the current roster (`tryReplaceGauntletSettings()`), or with `keepShape: true` keep the bracket and store only the settings' pod pairing and pick/ban format (`tryReplacePairingAndVeto()`); 409 once the bracket is seeded (admin only) |
| `PATCH` | `/api/seasons/[id]/gauntlet` | Change a gauntlet's pick/ban format to the body's `veto`, seeded or not, clearing the pick/bans on its matches (`trySetGauntletVetoFormat()`); 404 with no gauntlet, 409 once a gauntlet game is played or while one of its match servers is up (admin only) |
| `POST` | `/api/seasons/[id]/gauntlet/seed` | Seed an existing shape from the season's current leaderboard order and materialize round 1 (admin only) |
| `DELETE` | `/api/seasons/[id]/gauntlet` | Reset a gauntlet — deletes it and everything materialized under it; refuses if any match has a score unless `{ force: true }` is passed (admin only) |
| `POST` | `/api/seasons/[id]/gauntlet/pods` | Lock the pod editor's whole draft in as the unseeded bracket (`lockInCustomBracket()`), adding the playoffs phase if needed; 409 once the bracket is seeded. With `repair: true`, reconcile the draft into a seeded bracket instead (`saveManualDraft()`) (admin only) |
| `POST/DELETE` | `/api/seasons/[id]/players` | Add/remove a player from a season's roster (`season_players`) — players add/remove only themselves, while the season is `UPCOMING`; admins manage any player until the season is over, sending `void_played: true` once a game is played. A change to the roster voids the season's schedule (`change_season_roster()`, [season-lifecycle.md](./season-lifecycle.md#roster-changes-void-the-schedule)). Best-effort grants/revokes the `@Participants` Discord role for that one player if they're linked |
| `PATCH` | `/api/seasons/[id]/roster-lock` | `{ locked }`: moves the regular phase between `UPCOMING` and `LOCKED` (`set_season_signups_lock()`); 409 once a game is played, or to reopen a confirmed schedule (admin only) |
| `POST/PUT/PATCH/DELETE` | `/api/seasons/[id]/survey` | Open a regular season's post-season survey (`{ questions }` — custom questions and `{ core: index }` references in display order, any core question left out following them; one per season, starts open unless `{ open: false }` saves it closed), replace its questions (`PUT { questions, open? }`, one `replace_survey_questions()` RPC call that saves only while the survey is closed with no response, else 409), close/reopen it (`{ open }`), or reset it (`DELETE` — one `reset_survey()` RPC call that closes the survey and deletes every response, keeping the questions) (admin only) |
| `PUT` | `/api/seasons/[id]/survey/response` | Save the caller's survey answers (`{ answers: { [questionId]: value } }`). Players who played the season only (`requireSeasonFeedbackAccess()`); one response per player, edited in place while the survey is open — answers left out are cleared; one `save_survey_response()` RPC call that stores only while the survey is open, else 409 |
| `POST/DELETE/PATCH` | `/api/seasons/[id]/superlatives` | Add a superlative (`{ title }`, creating the season's vote, closed, on the first), remove one (`{ superlative_id }`), `PUT` a new order (`{ order: [superlative_id, …] }`, one `reorder_superlatives()` RPC call), `PATCH` a rename (`{ superlative_id, title }`) or open/close voting (`{ open }`; needs at least one superlative) (admin only) |
| `PUT` | `/api/seasons/[id]/superlatives/votes` | Save the caller's ballot (`{ votes: [{ superlative_id, nominee_player_id }] }`). Players who played the season only; nominees are any player who played, the voter included; replaced in place while voting is open — superlatives left out are cleared — as one `replace_superlative_votes()` RPC call (all-or-nothing) that writes only while voting is open, else 409 |
| `DELETE` | `/api/seasons/[id]/superlatives/votes` | Reset the vote: close voting and delete every vote, keeping the superlatives, as one `reset_superlative_votes()` RPC call (all-or-nothing) (admin only) |
| `POST` | `/api/scrims` | Start a scrim night (`{ startsAt, commitment, player_id }`, `startsAt` an ISO instant that `parseNightStart()` accepts — on a `SCRIM_START_STEP_MINUTES` (15-minute) mark, not already over, at most `SCRIM_MAX_DAYS_AHEAD` days out) with that player as its first signup, via `start_scrim_night()`. Admin-or-self (`requireScrimSignupTarget()`, `src/lib/scrim-signup-access.ts`); 409 when its slot meets another night's (`start_scrim_night()`): one still running at `startsAt`, or starting within `SCRIM_NIGHT_IDLE_MS` (30 minutes) either side of it |
| `POST/DELETE` | `/api/scrims/[id]/signups` | Sign a player up for a night or change their commitment (`{ player_id, commitment: 'definite' \| 'maybe' }`), or drop them (`{ player_id }`, answering `{ nightRemoved }`: via `leave_scrim_night()`, the last player out of a night with no matches removes it). Admins manage any player, a player only themselves (`requireScrimSignupAccess()`, `src/lib/scrim-signup-access.ts`). Open until the night ends (409 after) |
| `GET` | `/api/scrims/[id]/stats` | A night's Stats/Advanced Stats tab data (`getScrimNightStatsView()`, `queries/scrimStats.ts`): its scored matches' sabremetrics, kills, weapon-class, economy and round outcomes (`getMatchRoundOutcomes()`), each from the per-match read its match page uses. Public; 404 for an id with no night |
| `POST` | `/api/scrims/[id]/end` | End a night now (`endScrimNight()` sets `scrim_nights.ended_at`). An admin or a player signed up for the night (`requireScrimNightEndAccess()`, `src/lib/scrim-match-access.ts`, refusing with `scrimNightEndRefusal()`'s status and message — the rule `canEndScrimNight()` in `src/lib/scrim-matches.ts` answers yes/no, which the night page offers End night on); 409 before the night starts, once it is over, or while one of its matches still needs the server (`scrimMatchNeedsServer()`) — finish or discard it first |
| `POST` | `/api/scrims/[id]/reopen` | Reopen a night that is over (`reopenScrimNight()`, via `reopen_scrim_night()`: clears `ended_at` and stamps `last_active_at`). An admin or a player signed up for the night (`requireScrimNightReopenAccess()`, `src/lib/scrim-match-access.ts`); 409 while the night is still on, once it is `SCRIM_NIGHT_SPAN_MS` (12 hours) past its start (`canReopenScrimNight()`), or while another night holds the shared server (`current-scrim-night`) or a concurrent reopen already got there (`scrim-night-not-over`) |
| `POST/DELETE` | `/api/scrims/[id]/check-in` | Check a player in to a night or out again (`{ player_id }`). Admin-or-self (`requireScrimSignupAccess()`), and only while `isScrimCheckInOpen()`. Checking in signs up a player who hadn't, as definite; checking out keeps the signup |
| `POST` | `/api/scrims/[id]/matches` | Make a scrim night's next match: `pickNextScrimMatch()` over the checked-in players' current EHOG against the night's earlier matches, on a random map from every map with a workshop id (stored with its id in `scrim_workshop_id`), via `queue_scrim_matches()` with one lineup. Any checked-in player or an admin, once check-in is open (`requireScrimNightMatchAccess()`, `src/lib/scrim-match-access.ts`); 409 with fewer than four checked in or while the night has a match without a score |
| `POST` | `/api/scrims/[id]/rounds` | Generate Rounds: queue `{ games: [{ shirts, skins }, …] }` — a previewed plan's games in play order, every player checked in — as the night's next matches, each on a random map, via `queueScrimMatches()` / `queue_scrim_matches()`. Same gate and 409s as `/api/scrims/[id]/matches` |
| `PATCH/DELETE` | `/api/scrims/matches/[id]` | Change a scrim match's map (`{ workshop }`, a Steam Workshop link or id: `resolveScrimMap()` names it from the `maps` row with that id, else Steam's item title, without adding it to `maps`; 400 for an id Steam doesn't know), starting side (`{ side }`, a `ScrimSideChoice`, stored as `scrim_side_choice`) and/or lineup (`{ lineup: { shirts, skins } }` — a player joining must be checked in; one already in it can stay), applied together in one transaction by `updateScrimMatch()` (`update_scrim_match()`), or discard it (`discardScrimMatch()`, `discard_scrim_match()`). The players in the match or an admin (`requireScrimMatchAccess()`, on `canManageScrimMatch()` — the same rule the night page's lobby and Up next and the scrim match page offer the controls on). Both send `{ revision }`, the match's `scrim_revision` as the client loaded it (400 without one): each takes the match's row lock and refuses (409, `code: 'match_changed'`, "This match was changed — reloaded") when someone else changed, started or discarded it since, and every change bumps it, so nobody overwrites or discards a version they never saw; the client reloads on that refusal (`useRefreshingAction()` refreshes after any refusal). Changes are refused (409) once it has a score or has claimed the server (`isScrimMatchEditable()`, `src/lib/scrim-matches.ts`), though a failed start unlocks it; and discarding once it has a score or holds the server right now (`isScrimMatchDiscardable()`), so a match whose server stopped without a score can still be cleared to make the next one — both checked again under the row lock. Starting it is `POST /api/matches/[id]/server/provision` with the same `{ revision }`: once its other checks pass, `claimScrimMatchStart()` (`claim_scrim_match_start()`) refuses a stale revision the same way and bumps it, so an edit or discard sent from before the start is refused |
| `POST/DELETE` | `/api/seasons/[id]/schedule` | Generate (fully regenerating) or clear a season's schedule draft from its current roster (admin only, `UPCOMING` or `LOCKED` only) |
| `PATCH` | `/api/seasons/[id]/schedule` | Save a hand-edit to an existing schedule draft — reassigns players within the generated week/match structure (admin only, `UPCOMING` or `LOCKED` only) |
| `POST` | `/api/seasons/[id]/schedule/confirm` | Materialize a validated schedule draft into real `weeks`/`matches`/`player_match_stats` (admin only, `UPCOMING` or `LOCKED` only) |
| `POST` | `/api/seasons/[id]/schedule/rollback` | Un-confirm a season's real schedule — deletes `weeks` (cascading `matches`/`player_match_stats`) restricted to weeks with no played match yet, leaving any week with a played match untouched (admin only, no season-status restriction) |
| `GET` | `/api/players/[id]/summary` | A player's career snapshot (`PlayerSummary`: EHOG, W-L, KDA, ADR, last five results) for the player hover card — public, unthrottled, and edge-cacheable (`public, s-maxage=60, stale-while-revalidate=300`: the response is the same for every viewer). Its career figures come from one `getMergedCareerLeaderboard()` read (regular + gauntlet merged), shared with the home My Stats panel |
| `PATCH` | `/api/players/[id]` | Edit a player — display name (`parsePlayerName()`, as below), `is_admin` (can't demote yourself), Steam link (unlink / set SteamID64), or Discord link (unlink / set snowflake id) (admin only). A linked account is unlinked before a different id is set (409 otherwise), and you can't unlink your own Steam account. The `players` writes behind this, the self-service rename and the Discord link / unlink are in `src/lib/player-identity.ts`; a name, Steam id or Discord id another player holds is a `PlayerIdentityTakenError`, answered 409 (the callback redirects "taken") |
| `PATCH` | `/api/players/me/name` | Self-service rename — the caller's own display name only, once every 7 days. Every name write (this, registration, the admin rename) goes through `parsePlayerName()` (`src/lib/util.ts`): normalized by `normalizePlayerName()`, then 2–32 letters with single spaces between words (`isValidPlayerName()`) |
| `GET` | `/api/auth/discord/link` | Start the self-service Discord account-linking OAuth2 flow for the signed-in player (session required) |
| `GET` | `/api/auth/discord/callback` | Complete the Discord linking flow — exchanges the code, writes `players.discord_id`, redirects back to the player's profile with a `?discord=` status (`already` when a different account is linked, which is unlinked first) |
| `DELETE` | `/api/players/me/discord` | Self-service Discord unlink — the caller's own `discord_id` only |
| `POST` | `/api/ehog/recompute/trigger` | Admin-gated "recompute EHOG ratings now" — fires the full rating walk in the background (admin only) |
| `POST` | `/api/players/register` | Link a Steam account to a player record via an admin-issued claim token, or create a new player record (name through `parsePlayerName()`) |
| `GET` | `/api/players/[id]/claim-link` | Mint a signed claim token for an unlinked player, to hand to them out of band (admin only) |
| `GET` | `/api/cron/refresh-steam` | Refresh Steam avatars/nicknames for all linked players (Vercel cron; see below) |
| `POST` | `/api/cron/match-reminder` | Posts the 1-hour-out Discord reminder for one match (`notifyMatchReminder()`, `discord-notify.ts`) — fired by Supabase `pg_net`, not a Vercel cron; see below |
| `POST` | `/api/cron/scrim-reminder` | Posts a scrim night's Discord night message an hour before its start (`notifyScrimNightReminder()`, `discord-scrim-notify.ts`), replacing its announcement — fired by Supabase `pg_net` like the match reminder; see below |
| `POST` | `/api/discord/interactions` | Discord Interactions endpoint — Ed25519-verified (`DISCORD_PUBLIC_KEY`), serves `/leaderboard`, `/scheduled`, `/player`, `/name-color` slash commands (`src/lib/discord-commands.ts`). Command *definitions* are separate, pushed by `scripts/register-discord-commands.ts` — this route only serves already-registered commands, it doesn't register them |
| `POST` | `/api/seasons/[id]/discord-threads` | Publish Discord threads to the season's `season-{N}` forum channel, tagging rostered players — one per match for a regular season's week, or one per pod for a gauntlet's round (`publishWeekThreads()`/`publishPodThreads()`, `src/lib/discord-threads.ts`). `{ week: number \| 'next' }` — an explicit number targets that week/round; for a gauntlet, `'next'` sweeps every round for every finalized pod with no thread yet (a bracket's parallel groups don't share one "next round"). Admin-triggered only (admin only) |

## Database

Supabase (`public` schema). RLS is **on** for every table. `anon` and `authenticated` hold no privileges, apart from `select` (with a `for select to anon using (true)` policy) on the tables the browser's Realtime `postgres_changes` subscriptions watch: `live_match_score` and `matches` table-wide, and only the columns their subscribers read on `match_server_state` (`match_id`, `server_state`) and `background_jobs` (`id`, `job_type`, `match_id`, `status`), and only the primary key and filter column on `scrim_signups` (`id`, `night_id`), `scrim_nights` (`id`) and `gauntlet_pods` (`id`, `season_id`), whose subscribers (`RefreshOnServerState` on the scrim night page and the gauntlet round and group pages) read nothing from the event — those seven are also the tables in the `supabase_realtime` publication. Realtime sends a subscriber only the columns its role may select, and needs the primary key and every filter column among them, so a column-level grant is enough to keep a subscription working. Every server-side read and write uses the service-role key, which bypasses RLS: every one goes through `getAdminClient()` (`src/lib/supabase-admin.ts`), and only `src/lib/supabase-browser.ts` holds the anon key. Its `getBrowserClient()` returns `null` when either public var is unset; every Realtime component subscribes through `useRealtimeChanges()` (`src/components/useRealtimeChanges.ts`), which skips subscribing on `null` rather than throwing. The admin dashboard re-fetches on a timer (`JobsLiveRefresh`) and `ServerConsolePanel` polls its status endpoint, rather than subscribing, so admin views don't depend on that anon read access. A new table is created with `alter table ... enable row level security` (default privileges already withhold client roles, but Postgres does not enable RLS on its own) and needs no policy; a new Realtime subscription needs the table added to the publication plus a grant and policy like the seven above, granting only the columns the subscriber reads (plus the primary key and filter columns) when the table holds anything not meant for the public. `src/lib/database.types.ts` is generated directly from the live schema (via the Supabase MCP `generate_typescript_types` tool, or `npx supabase gen types typescript`) and is what the server client (`src/lib/supabase-admin.ts`) type-checks every query against — regenerate it after any migration changes a table shape. The generator types every function argument as non-null, so `set_season_buy_in`'s `p_amount` is edited to `number | null` by hand (`null` is a TBD buy-in), as are `update_scrim_match`'s `p_map`, `p_workshop_id`, `p_side_choice`, `p_shirts` and `p_skins` (`null` leaves that part unchanged); re-apply those edits after regenerating. `src/lib/types.ts` is a separate, hand-written layer of domain types (`LeaderboardRow`, `PlayerMatchStat`, …) shaping query *output*, not to be confused with the generated file. `supabase/migrations/` tracks a local-runnable copy of this schema (`supabase start`) — see [`e2e.md`](./e2e.md) for what it's for and how to keep it from drifting.

**Any Supabase MCP tool that mutates state** — `apply_migration`, a non-`SELECT` `execute_sql`, or any project/branch-management tool (`create_project`, `create_branch`, `delete_branch`, `merge_branch`, `rebase_branch`, `reset_branch`, `restore_project`, `pause_project`, `deploy_edge_function`, `confirm_cost`) — **requires the user's explicit approval of that exact command, given at the time it's about to run.** See [`../AGENTS.md`](../AGENTS.md)'s "Supabase changes require live, per-operation approval." Read-only tools (`list_tables`, `get_logs`, `get_advisors`, `search_docs`, `list_migrations`, `list_branches`, `list_extensions`, `list_projects`, `get_project`, `get_organization`, `list_organizations`, `get_cost`, `get_project_url`, `get_publishable_keys`, `list_edge_functions`, `get_edge_function`, `generate_typescript_types`, and a plain-`SELECT` `execute_sql`) don't need it.

### Read cache

Shared, user-independent reads are cached across requests by `persistentQuery()` (`src/lib/queries/_persistentCache.ts`), which wraps Next's `unstable_cache` and adds the key that keeps it fresh: `data_version.version`. A trigger on every content table (`bump_data_version()`, `supabase/migrations/20261021120000_add_data_version.sql`, deferred to commit and run once per transaction by `20261021130000_defer_data_version_bump.sql`) increments that one-row counter inside the writer's own transaction, so a write from any source — a route, the demo-ingest Action, an ingestion script, hand-run SQL — makes every cached read recompute on its next request, and a reader that sees version N sees every write up to N. The bump runs at commit, after the writer's other locks, so the one `data_version` row can't take part in a deadlock between concurrent writers. A render reads the version once, however many cached reads it makes; a route handler has no render scope, so each of its reads fetches the version itself and sees the writes the handler already made. A warm `GET /api/players/[id]/summary` makes three such single-row version reads. When the version can't be read, reads go straight to the database and the failure is logged. The no-config fixture client (`isDevFallbackClient()`, `src/lib/dev-fallback-supabase.ts`) is never cached either, so a build or dev server on fixture data never stores or reuses persistent entries. A data cache that hands back no entry for a key is treated the same way: that read goes straight to the database and is logged. Old entries are never referenced again and expire after a day. A read whose stored JSON exceeds the data cache's 2 MB item limit is not stored (Next logs a warning) and recomputes on every call; a persistent read made inside another one's computation runs uncached, so only the outermost is stored. Reads of the operational tables (`live_match_score`, `match_server_state`, `background_jobs`, `ops_errors`, …) and anything derived from the clock (`findCurrentWeek()`, `getUpcomingGames()`) are never wrapped, since no `data_version` bump would retire them.

- **What is cached:** the leaderboard, season, schedule, gauntlet, player, match, map, H2H and fact-table reads the pages are built from. **What is not:** anything that depends on the viewer (a player's own survey answers and votes, anything keyed by the session); the shared survey and poll reads are cached and anything read from an operational table whose writes don't bump the version (`live_match_score`, `match_server_state`, `match_discord_state`, `background_jobs`, `ops_errors`, `config_sets`/`config_set_files`).
- **The code's shape is part of the key:** the data cache outlives deployments, so a change to what a cached read returns (a field, or how a figure is computed) raises `CACHE_FORMAT` in `_persistentCache.ts`.
- **Arguments are the key:** they must be plain data (primitives, arrays and plain objects of them). A call that passes anything else — a Supabase `client`, a `Map`, a `Promise` — reads straight from the database, as does any call outside Next (scripts, the GitHub Actions, tests).
- **Results round-trip:** `Map`s, `Set`s, `undefined`, `NaN` and `±Infinity` come back as they went in; class instances and `Date`s do not. `src/lib/queries-persistent-cache.test.ts` runs the key reads cached and uncached and compares them.
- **Entry size:** the data cache stores an entry up to 2 MB, measured as Next stores it: the encoded result escaped twice (`cacheItemSize()`), so an entry counts for well more than its raw JSON. A read whose result outgrows that is recomputed on every request, so a league-wide fact-table read (`getAllMatchKills()` is the largest) is the first to watch as demos accumulate. `persistentQuery()` logs a read whose entry reaches 75% of the limit, with its name and size (`cacheItemSizeWarning()`).
- **A new table bumps the version too:** its migration attaches the trigger, or lists the table as operational in `src/lib/migrations-data-version.test.ts` (CI fails otherwise). Code deployed before the migration runs uncached and logs the missing table.
- **Page caching is separate:** `/statistics` and `/maps` are static (`revalidate = 60`); a revalidation costs one version read plus the render. Pages that read the session render per request.

### Tables

How the core league tables relate, by foreign key. There is no team table: a team is the two
`player_match_stats` rows of one match that share a `faction`. A season runs in up to two phases, the
regular season and the playoffs (its gauntlet), each a `season_phases` row. A
match belongs to a week (a league match) or a scrim night (a scrim match), never both. The
demo-derived fact tables (`match_kills`, `match_rounds`, `match_damage_events`, …) and the per-match
operational tables (`match_server_state`, `match_discord_state`, `live_match_score`) hang off `matches`
and `player_match_stats`; see the table list below.

```mermaid
erDiagram
    seasons ||--o{ season_players : "roster"
    players ||--o{ season_players : "signs up"
    seasons ||--|{ season_phases : "regular, playoffs"
    season_phases ||--o{ weeks : "has"
    players |o--o{ weeks : "bye player"
    weeks |o--o{ matches : "league match"
    scrim_nights |o--o{ matches : "scrim match"
    matches ||--o{ player_match_stats : "four participants"
    players ||--o{ player_match_stats : "plays as"
    player_match_stats ||--o| player_match_sabremetrics : "demo stats"
    seasons ||--o{ gauntlet_pods : "bracket"
    weeks |o--o{ gauntlet_pods : "round"
    gauntlet_pods ||--|{ gauntlet_pod_slots : "four slots"
    gauntlet_pods |o--o{ gauntlet_pod_slots : "feeds (source_pod_id)"
    players |o--o{ gauntlet_pod_slots : "fills"
    gauntlet_pods |o--o| matches : "game 1 and game 2"
    seasons ||--o{ season_schedule_draft_weeks : "schedule draft"
    season_schedule_draft_weeks ||--o{ season_schedule_draft_matches : "holds"
    players ||--o{ player_rating_history : "EHOG history"
```

| Table | Purpose |
|---|---|
| `data_version` | Singleton (`id` pinned to `1`): `version`, bumped by `bump_data_version()` on every content write. The freshness key of the read cache above. Not in the Realtime publication |
| `seasons` | One row per season, holding what both phases share: `name`, `map_pool` (text[], `null` until decided — empty is valid while the season is `UPCOMING`, exactly 5 maps otherwise), `buy_in_amount`, `schedule_requirement` (`round-robin` by default, `every-pair-meets` or `none`: the pair coverage `validateDraftCompleteness()` requires before the schedule draft can be confirmed; written with the draft by `generate_season_schedule_draft()`/`save_season_schedule_draft()` and chosen in `SeasonScheduleDraftEditor`). The `seasons_add_regular_phase` trigger adds the regular phase with the season |
| `season_phases` | One row per season and phase, keyed `(season_id, phase)` with `phase` `regular` or `playoffs`: `status` (`UPCOMING`/`LOCKED`/`ACTIVE`/`ARCHIVED`), `start_date`, `target_win_rounds` (13 by default), `veto_format` (the phase's pick/ban format, a key of `VETO_FORMATS` in `src/lib/veto.ts`: `regular` or `gauntlet`; see the glossary's Veto entry), `format_settings` (nullable `jsonb`: on the regular phase, the `SeasonFormatSettings` a Schedule Lab plan was stored with by Use for season, which later stages are planned from; on the playoffs phase, a `PlayoffsPhase` (`storedPlayoffsPhase()`), written with the bracket by `replace_gauntlet_shape()`, which also sets `veto_format` to the settings' `veto`; null for a phase planned any other way, and generating the round robin or deleting the draft clears the regular phase's; its shape is checked on read, and one that doesn't match reads as no settings), `format_stage_weeks` (`integer[]`, regular phase only, null with no settings: the week count of each stage planned so far, in order, written with the settings and extended by `append_season_weeks()`) |
| `weeks` | Linked to one phase of a season (`season_id`, `phase`); a playoffs week is a bracket round. Has `week_number`, unique per season and phase; the players who sit out a week are rows in `week_byes` (`week_id`, `player_id`; a week has zero or more) |
| `season_players` | Explicit roster for a season: `season_id`, `player_id`, unique per `(season_id, player_id)`. Once a season has been played, `player_match_stats` is the source of who actually participated. Read alone via `getSeasonRoster()` (roster editor, schedule generation — both want the raw pre-schedule signup list specifically); `getSeasonParticipants()` unions it with the match-derived membership for callers that need "who's part of the season right now" regardless of stage (the `@Participants` Discord role sync). Mutated through `POST`/`DELETE /api/seasons/[id]/players` (admins manage any player; a player can only add/remove themselves via `requireSeasonRosterAccess()`, `src/lib/season-roster-access.ts`), editable by a player while the season is `UPCOMING`, and by an admin until the season is over. Every change goes through `change_season_roster()`, which row-locks the season, checks both windows and voids the schedule in the same transaction. The `season_players_upcoming_only` trigger refuses any other write once a game is played |
| `season_schedule_draft_weeks` / `season_schedule_draft_matches` / `season_schedule_draft_byes` | A regular season's editable schedule draft, generated from `season_players` by `buildRosterSchedule()` (`season-schedule-engine.ts`) and persisted by `generateSeasonScheduleDraft()` (`season-schedule-draft-engine.ts`) via `POST /api/seasons/[id]/schedule`. Mirrors `weeks`/`week_byes`/`matches` in shape — a week's byes are rows in `season_schedule_draft_byes`, so a week can sit out any number of players — but stays in its own tables until confirmed, so generating or hand-editing it never touches real `weeks`/`matches` rows. `matches` and `season_schedule_draft_matches` carry a nullable `pod_number`: matches of one week sharing a number form a pod (two matches, as in a gauntlet pod), and null means a stand-alone match; both tables also carry a nullable `division` (matches of one week sharing a number are played inside the same division, null means the season has none). `season_schedule_draft_matches` uses flat `shirts_player1_id`/`shirts_player2_id`/`skins_player1_id`/`skins_player2_id` columns rather than a normalized slot table, since (unlike a gauntlet pod slot) a draft match slot is always just a player_id, never a placeholder sourced from another match's winner. Read via `getSeasonScheduleDraft()` (existence-only checks use the cheaper `hasSeasonScheduleDraft()`). A generated draft gives every player a match count within one of everyone else's (`buildSeasonSchedule()`, see [`calculations.md`](./calculations.md#canonical-regular-season-ranking)); generation passes `getLedgerSeed()` (`queries/leaderboard.ts`) — a `LedgerSeed` (`matchup-ledger.ts`) of career side balance, which the round robin's Shirts/Skins labels start from, and past short-count seasons, so the short count rotates across seasons. `validateDraftIntegrity()`/`validateDraftCompleteness()` (`season-schedule-validation.ts`) are the two-tier check hand-edits and confirmation both go through — integrity is hard (structural soundness: no self-paired match, at most 2 appearances/week, no bye player also plays or is listed twice, every referenced player is on the season's current roster), completeness is soft everywhere except confirmation, which requires both. Completeness is judged against the season's `schedule_requirement`: `round-robin` needs every roster pair to partner and to oppose, `every-pair-meets` needs every pair to partner or oppose (what a fixed-length schedule can promise when the roster is too large to partner everyone), and `none` needs no pair coverage. Once matches carry a division, only the pairs that share a division in some week are checked (`promisedPairs()`), since players in different divisions never meet. Completeness also reports a `gameCountWarning` when roster match counts are more than `MAX_GAME_COUNT_SPREAD` apart (a hand-edit can leave one player ahead); the editor shows it, and it never blocks confirming. Every appearance count — generator, format scorecard, these validators and scrim matchmaking — goes through `countAppearances()` (`matchup-ledger.ts`, which holds the engines' shared match primitives: `MatchPlan`, `pairKey()`, `zeroCounts()`, `tallySides()`, `sidedWinProb()`). The history of matches already made — appearances, recency, teammate and opponent pairs, repeat teammates, side balance — is one `buildLedger()` (`matchup-ledger.ts`), which the scrim picker (`pickNextScrimMatch()`) and the format scorecard (`scoreFormatPlan()`) both read. `pairCoverage()` (same file) is the one rule for which pairs a set of matches has not covered — never teamed, never opposed, never met — that `validateDraftCompleteness()` applies to the roster's pairs (`allPairs()`) and `scoreFormatPlan()` to the pairs a plan can reach. Hand-editing happens in `SeasonScheduleDraftEditor` (`/admin/seasons/schedule/[id]`) via `PATCH /api/seasons/[id]/schedule` (`saveSeasonScheduleDraft()`). A week's byes are removable chips plus an add control, and a pod's matches are grouped under a "Pod N" label: `updateMatchSlot()` (`season-schedule-edit.ts`) swaps the old and new player in every match of the pod, so the pod keeps its four players and each match its own split. The editor shows `completenessSummary()`'s lines for the season's requirement, and a note that generating always builds the full round robin, so the requirement is checked against hand edits. A request's `requirement` of `null` or absent leaves the stored one unchanged. `confirmSeasonScheduleDraft()` materializes a validated draft into real `weeks`/`matches` plus zero-stat placeholder `player_match_stats` rows (same pattern as `materializePod()`) via `POST /api/seasons/[id]/schedule/confirm` — refuses if the season already has real weeks, and leaves the draft rows untouched either way. The validated draft snapshot itself (not a fresh read of the draft tables) is what the `confirm_season_schedule_draft()` DB function materializes, passed as its `p_weeks` argument — otherwise a concurrent hand-edit landing between validation and the DB call could change what's persisted without changing what was actually validated. `rollbackSeasonScheduleDraft()` (`POST /api/seasons/[id]/schedule/rollback`) is confirm's inverse: deletes real `weeks` (cascading `matches`/`player_match_stats` — both `on delete cascade`) restricted to weeks with no played match yet, so a played match is never silently deleted; a week with even one is left untouched and reported in the response's `protectedWeekNumbers`. For a staged season the same transaction trims the planned stages (`format_stage_weeks`) to those whose weeks all survive, counting from week 1 with no gap — or to the first stage alone, which the untouched draft still holds, when none survives whole — so the next stage can be planned again from what remains. Never touches the draft rows a confirm materialized from, so once every remaining real week is either rolled back or played, the draft is editable again through the normal generate/save/delete/confirm flow — for a season still `UPCOMING`, since those routes refuse any other status and rollback doesn't change it.<br><br>`generateSeasonScheduleDraft()`/`saveSeasonScheduleDraft()`/`deleteSeasonScheduleDraft()`/`confirmSeasonScheduleDraft()`/`rollbackSeasonScheduleDraft()` each call a single Postgres function (`generate_season_schedule_draft()`/`save_season_schedule_draft()`/`delete_season_schedule_draft()`/`confirm_season_schedule_draft()`/`rollback_season_schedule_draft()`, `supabase/migrations/`) that does the operation's whole delete/insert-or-update sequence in one DB transaction — mirroring the `reconcile_gauntlet_draft()` pattern — so a mid-operation failure rolls back cleanly with no partial state and no compensating cleanup code. Every one of these functions opens by calling the shared `lock_and_check_season_materialized()` helper, which takes `select ... from seasons where id = p_season_id for update` as its first statement — a real Postgres row lock that serializes concurrent generate/save/delete/confirm/rollback calls for the same season at the database level — and returns whether the season already has real `weeks`, so the lock-then-check idiom and the definition of "materialized" live in one place rather than being repeated in each caller (`clear_season_schedule_draft()` similarly factors out the delete-matches-then-weeks sequence shared by generate and delete). A caller blocks until the other transaction commits rather than getting an immediate "locked" error, which is fine since every one of these operations is fast. Each function's own "is this season already materialized?" check runs after acquiring that lock, inside the same transaction as the write it guards, so two concurrent calls (e.g. a generate and a confirm) can't interleave — whichever acquires the lock first fully commits, including its own check, before the other's lock wait releases. The first three map an `already-materialized` result back to `ScheduleAlreadyMaterializedError` in `season-schedule-draft-engine.ts` — `season.status === 'UPCOMING'` alone doesn't rule this out, since confirming deliberately leaves status untouched (activation is a separate action), so without this check an admin could keep editing a draft that's already been superseded by a real schedule. If a call to one of these functions errors, `recordOpsError()` (entity type `season`, operation `schedule_generate`/`schedule_confirm`) surfaces that for manual follow-up. |
| `matches` | Linked to `weeks` (a league match) or to `scrim_nights` via `scrim_night_id` (a scrim match) — exactly one, enforced by the `matches_week_or_scrim_night` check, and a scrim match is never `is_playoff_game` (`matches_scrim_not_playoff`). A league match's `is_playoff_game` equals whether its week's phase is `playoffs` (`enforce_match_playoff_flag()` on `matches`, `enforce_week_phase_matches()` on `weeks`). `scrim_side_choice` (`skins_t`/`shirts_t`/`knife`/`random`) is a scrim match's lobby starting-side choice — set on every scrim match and no league match (`matches_scrim_side_choice`) — which `applyScrimSideChoice()` resolves into `skins_starting_side` as the match starts (a knife round leaves it to the scored demo). `scrim_revision` counts a scrim match's lobby changes and starts; each change, discard and start sends the revision its client saw and is refused when it moved on (`updateScrimMatch()`, `discardScrimMatch()`, `claimScrimMatchStart()`, all locking the row through `lock_scrim_match_at_revision()`). League reads scope through `weeks` (`getWeekLookup()`, `resolveAllMatches()`, the `player_season_leaderboard` view, EHOG's `engine.py`), so a scrim match never reaches season, career, map, H2H or rating figures; a league read of `matches` that doesn't go through a week uses `onlyLeagueMatches()` (`queries/_shared.ts`). `queries-scrim-isolation.test.ts` adds a full scrim copy of a fixture match and asserts every league-facing read is unchanged. A scrim match has no pick/ban — its map is set in the lobby: the name in `shirts_pick` and the Workshop item in `scrim_workshop_id` (scrim matches only, `matches_scrim_workshop_id`), which `resolveMapWorkshopId()` loads on the server ahead of any `maps` lookup, so a scrim can play a map that isn't in the pool — so `isReadyToPlay()` (`veto.ts`) stands in for `isVetoComplete()` wherever either kind of match is checked; it plays a knife round when its lobby chose one (`getReplayInputs()`'s `knifeRound`), and `writeMatchScore()` scores it with no league hooks (no EHOG recompute, season/gauntlet completion or Discord posts). Veto fields: `shirts_ban`, `shirts_ban2`, `skins_ban1`, `skins_ban2`, `shirts_pick`, `skins_pick` (written only when skins picked — resolve the played map with `effectivePickedMap()`; see the Veto entry in [`glossary.md`](./glossary.md)), `skins_starting_side` (the side SKINS actually started on for every kind of match, `null` only while it isn't known: set by the veto, by the scrim lobby as the match starts, or — for a knife round — from the scored `round_history` by `writeMatchScore()`; how the sides were decided comes from `sideSelection()`, `src/lib/side-selection.ts` — see the Starting side entry in [`glossary.md`](./glossary.md)). Also: `final_score`, `is_playoff_game`, `scheduled_at`, `ot_rounds_per_half` (nullable; the overtime half size inferred from the demo, see [`demo-ingestion.md`](./demo-ingestion.md#overtime-half-size)). `pre_match_win_prob` (nullable) — frozen SHIRTS-win probability from the EHOG recompute, paired with `pre_match_win_prob_formula_version`; see [`ehog.md`](./ehog.md) |
| `players` | Global player registry. `name` is unique case-insensitively (`players_name_lower_unique` on `lower(name)`), so "Bob" and "bob" can't coexist. Steam fields: `steam_id` (`players_steam_id_key`, a plain `UNIQUE` constraint — Postgres treats every `NULL` as distinct, so any number of unlinked players can share `NULL` while no two linked ones can share an id), `steam_nickname`, `steam_avatar_url`, `steam_refreshed_at`. `discord_id` (nullable, `players_discord_id_key`, same plain-`UNIQUE`-over-nullable shape) — linked via the self-service OAuth2 flow or an admin override, see "Discord account linking" above; no nickname/avatar cache alongside it. `discord_name_role_id` (nullable) — the id of that player's cosmetic name-color Discord role; see "Discord account linking" above. Both constraints are the backstop for their route-level pre-checks (`isDiscordIdTaken()`, the inline `steam_id` clash check) racing a concurrent write for the same id — every write path maps the resulting `23505` to the same "already taken" response the pre-check itself would give, not a generic error. Admin flag: `is_admin`. `seed_ehog` (nullable) — admin-configured starting EHOG rating for a known new player; see [`ehog.md`](./ehog.md). `name_changed_at` (nullable) — when `name` last changed, by either rename route; the self-service cooldown's atomic-update gate (below), not just an audit field |
| `player_name_history` | One row per rename: `player_id`, `old_name`, `new_name`, `changed_at`. Written by both `PATCH /api/players/[id]` (admin) and `PATCH /api/players/me/name` (self-service) via `recordNameChange()`; purely an audit trail — read via `getPlayerNameHistory()` for the "Formerly …" line on a player's public profile. The once-a-week self-service cooldown is enforced separately, off `players.name_changed_at` |
| `player_match_stats` | Per-player per-match basics: `faction` (`SHIRTS`/`SKINS`), K/A/D, `damage`, `adr`, `rounds_played`, `rounds_won`, `is_win` |
| `player_match_sabremetrics` | Demo-derived advanced stats, one row per `player_match_stats` row (FK `player_match_stats_id`): `damage_ct`/`damage_t`, KAST, utility, objectives. Written only when a demo is parsed. `headshot_kills`/`teamkills`/`opening_kills`/`opening_deaths`/`two_k_rounds` aren't stored here — all duplicate `match_kills` data, so they're derived at query time (`deriveHeadshotAndTeamkillCounts()`/`deriveOpeningDuelCounts()`/`deriveTwoKRoundCounts()` in `queries/kills.ts`). `shots_fired`/`shots_hit`/`headshot_hits` also aren't stored here — they duplicate `player_match_weapon_stats`, so they're summed at query time (`deriveAccuracyTotals()` in `queries/weaponStats.ts`). `kills_ct`/`_t`, `deaths_ct`/`_t`, `assists_ct`/`_t`, and `headshot_kills_ct`/`_t` likewise aren't stored — they combine `match_kills` with each round's `match_rounds.shirts_side` and the player's `player_match_stats.faction`, resolved via `resolvePlayerSide()` and summed via `deriveSideSplitCounts()` (`queries/kills.ts`). `clutch_1v1`/`1v2`/`2v1_attempts`/`wins` aren't stored either — `deriveClutchCounts()` (`queries/kills.ts`) replays each round's `match_kills` in tick order against both sides' starting alive sets, crediting a clutch when a side drops to a lone survivor and a 2v1 advantage when a side keeps 2 alive against a lone enemy. `flash_assists`/`teamflash_duration`/`enemies_flashed`/`flashes_leading_to_kill`/`effective_flashes`/`blind_duration_dealt`/`blind_duration_max_sum` aren't stored either — they duplicate `match_utility_throws`, so `deriveUtilityCounts()` (`queries/utility.ts`) resolves each throw's flasher/blinded faction and applies the half-blind (1.1s) threshold and kill/assist tick windows at query time; `flashes_thrown` stays stored, since no fact table carries the `weapon_fire` events it needs. `damage_ct`/`damage_t` stay stored too, summed from the parse's `match_damage_events` rows (enemy hits only, by the attacker's side; `collectDamageBySide()`) at parse time rather than derived at query time. See [`demo-ingestion.md`](./demo-ingestion.md). |
| `player_match_weapon_stats` | Demo-derived shot/accuracy/damage/rounds breakdown, several rows per `player_match_stats` row (FK `player_match_stats_id`, unique with `weapon`) — one per exact weapon fired (e.g. `ak47`), gated to guns only. The weapon-class rollup (`pistol`/`smg`/`rifle`/`sniper`/`shotgun`) is derived from `weapon` at query time rather than stored as its own column. Written only when a demo is parsed. See [`demo-ingestion.md`](./demo-ingestion.md). |
| `player_match_economy_stats` | Demo-derived shot/accuracy/damage/rounds breakdown, several rows per `player_match_stats` row (FK `player_match_stats_id`, unique with `economy_type`) — one per round-economy tier (`save`/`eco`/`force`/`full_buy`). Written only when a demo is parsed. See [`demo-ingestion.md`](./demo-ingestion.md). |
| `match_kills` | Demo-derived kill fact table, one row per kill (FK `match_id`; `attacker_player_match_stats_id`/`victim_player_match_stats_id`/`assister_player_match_stats_id` FK `player_match_stats`, attacker/assister nullable for a non-roster kill): `round_number`, `weapon` (individual weapon, not a category), `headshot`, `noscope`, `wallbang`, `blind_kill`, `midair`, `is_teamkill`, `tick`. Unique on `(match_id, round_number, victim_player_match_stats_id)`. Kills-by-weapon, killed-by-weapon, category rollups, and favorite weapon are all computed at query time from these rows rather than pre-aggregated. Written only when a demo is parsed. See [`demo-ingestion.md`](./demo-ingestion.md). |
| `match_rounds` | Demo-derived round-outcome fact table, one row per round (FK `match_id`): `round_number`, `winner_side`/`shirts_side` (`CT`/`T`), `win_reason` (nullable). Unique on `(match_id, round_number)`. Round-win-%-by-side is computed at query time from these rows. Written only when a demo is parsed. See [`demo-ingestion.md`](./demo-ingestion.md). |
| `match_utility_throws` | Demo-derived flash fact table, one row per `player_blind` event (FK `match_id`; `flasher_player_match_stats_id`/`blinded_player_match_stats_id` FK `player_match_stats`, both `not null`): `round_number`, `blind_duration`, `tick`. A self-flash (flasher and blinded the same player) is kept, not filtered, since which flashes "count" is a query-time judgment (`deriveUtilityCounts()`, `queries/utility.ts`), not a collection-time one. Written only when a demo is parsed. See [`demo-ingestion.md`](./demo-ingestion.md). |
| `match_damage_events` | Demo-derived damage fact table, one row per `player_hurt` event (FK `match_id`; `victim_player_match_stats_id` FK `player_match_stats`, not null; `attacker_player_match_stats_id` FK `player_match_stats`, nullable for a non-roster attacker such as world/fall damage): `round_number`, `weapon`, `damage`, `hitgroup`, `tick`. `damage` is health actually lost — the drop in the victim's health from one hit to the next within a round, which is how the engine credits damage, since a `player_hurt` event's raw `dmg_health` is truncated per hit and isn't capped at the victim's remaining health. Self-damage and teamdamage are kept, not filtered — same query-time-judgment convention as `match_utility_throws`. `weapon` includes grenade/utility damage (`hegrenade`, `molotov`/`inferno`) alongside guns, so this table needs no separate reconciliation against `match_utility_throws` to cover utility damage. Written only when a demo is parsed; read via `getMatchDamageEvents()` (`queries/damage.ts`) for the match H2H tab's per-pair damage bar (`computeMatchDuels()`, `queries/duels.ts`). See [`demo-ingestion.md`](./demo-ingestion.md). |
| `player_rating_history` / `player_current_ratings` | EHOG skill-rating storage (μ/σ history + current standings). Written by the EHOG recompute. See [`ehog.md`](./ehog.md). |
| `background_jobs` | Background-job state machine, one row per (`job_type`, `match_id`/`map_id`). `job_type` is `replay_extract`/`radar_build` ([`replay.md`](./replay.md)), `demo_ingest` ([`hosting.md`](./hosting.md)), or `ehog_recompute` ([`ehog.md`](./ehog.md)); tracks `status`/`stage`/`error_message` + GitHub Action run refs. |
| `gauntlet_pods` | One row per pod in a gauntlet bracket: `season_id`, `round_number` (== `weeks.week_number`), `pod_index`, `advance_rule` (`single`/`wildcard`), `is_final`, `week_id`, `match1_id`/`match2_id` (set once materialized). Frozen at bracket creation — nothing re-derives it. |
| `gauntlet_pod_slots` | The 4 slots (`slot_index` 0-3) feeding each pod: `source_kind` (`seed`/`pod`), `source_seed` (for seed slots) or `source_pod_id` (the advancement edge, for pod slots), and the resolved `player_id`. |
| `surveys` / `survey_responses` | A regular season's post-season survey. `surveys` is one row per season: `questions` (jsonb) is a snapshot taken when the survey is opened — an array of `{ id, kind, prompt, is_core }`, the admin's custom questions then the core ones (`CORE_SURVEY_QUESTIONS`, `src/lib/survey.ts`), `id` being the 1-based position and `kind` `rating` (1–5), `yes_no`, or `text` — so a survey's results stay readable whatever the core list later becomes. Editing an unlocked survey loads it back into the builder through `questionsToDrafts()`, which matches each stored core question to the current list by prompt and kind and leaves out one that matches nothing, so a re-save carries the current core list with no duplicate; `closed_at` is null while open. `survey_responses` is one row per `(survey, player)` whose `answers` (jsonb) maps question id → value (number / boolean / string; unanswered questions have no key), so saving a response is a single upsert (inside `save_survey_response()`). The row's `player_id` exists only to enforce one-per-player and prefill that player's own editor (`getPlayerSurveyAnswers()`); `getSurveyResults()` (`queries/feedback.ts`) selects the `answers` column alone |
| `superlative_polls` / `superlatives` / `superlative_votes` | A regular season's player-voted superlatives. `superlative_polls` is one row per season with `is_open` (the admin builds the list while closed). `superlatives` are the admin-chosen titles ("Best Teammate", …); every player who played the season is a valid nominee for every one. `superlative_votes` is one row per `(superlative, voter)` naming `nominee_player_id` — a self-vote is allowed. Tallies (`getSuperlativeResults()`) are per-nominee counts only, never voters |
| `scrim_nights` / `scrim_signups` | Scrim nights, at whatever start a player picks. A `scrim_nights` row is a night's `starts_at`; it has no fixed length, and runs (signups and check-in open) until `ended_at` — set when a player or admin presses End night (`endScrimNight()`) — or until no match has started or been scored for `SCRIM_NIGHT_IDLE_MS` (an hour) since its latest activity, its start or `last_active_at` if later (`scrimNightEnd()`, `hasScrimNightEnded()`, `src/lib/scrim-schedule.ts`; `scrim_night_end()` is the same rule in SQL). Activity is a match starting (its `match_server_state.server_state` going `provisioning` or `live`) and a match being scored (a live round score in `live_match_score`, or its final score); making a match and checking in or out are not activity. Triggers stamp `last_active_at` on each (`touch_scrim_night()`, `supabase/migrations/20261110120000_scrim_night_idle_end.sql`), whatever writes it, and only while the night hasn't ended, so a late score doesn't revive a finished night. Upcoming vs. past (`getUpcomingScrimNights()` / `getPastScrimNights()`), the lobby, signups and check-in all read that one state. A night that is over can be reopened within `SCRIM_NIGHT_SPAN_MS` (12 hours) of its start (`canReopenScrimNight()`) by an admin or anyone signed up (`requireScrimNightReopenAccess()`, `src/lib/scrim-match-access.ts`): `reopen_scrim_night()` clears `ended_at` and stamps `last_active_at`, and refuses (`current-scrim-night`) while another night holds the server from now until the reopened one would go idle, or (`scrim-night-not-over`) when the night is already open or gone. `start_scrim_night()` creates a night together with its first signup, locking the table so no two nights' slots overlap — a slot runs from `starts_at` to the night's end, measured as above, so an ended night frees its slot at once, and a new night's slot is the idle time from its start — the nights share one server. A match already made can always be started and scored, whether or not its night has ended: the provision route doesn't read the night's end. `leave_scrim_night()` drops a signup and removes the night once nobody is signed up and it has no matches, row-locking the night so a concurrent signup either keeps it or fails against the removed row. `scrim_signups` holds one row per `(night_id, player_id)` with `commitment` `definite` or `maybe`; signing up again changes the commitment and keeps `signed_up_at`. `checked_in_at` is set when the player checks in on the night (`setScrimCheckIn()`), which also makes the signup `definite`, creating one for a walk-up; check-in is open from `SCRIM_CHECK_IN_LEAD_MS` before the start until the night ends (`isScrimCheckInOpen()`), and matchmaking (`pickNextScrimMatch()`, `src/lib/scrim-matchmaking.ts`) draws only from checked-in players. Writes are in `src/lib/scrim-nights.ts`. A night's matches are scrim matches (see `matches`): made by `queue_scrim_matches()` — one for an ad-hoc match, several for pre-matched rounds — which row-locks the night and refuses while it has a match without a score, since the night plays its matches in order on the one shared server — with lineups replaced by `set_scrim_match_lineup()`, all Postgres functions so the match and its four `player_match_stats` rows change together. Read through `getScrimNightMatches()` (`queries/scrims.ts`). |
| `scrim_night_discord_state` | One row per night (`night_id` PK, `ON DELETE CASCADE`), the scrim counterpart of `match_discord_state`. `announcement_message_id` is the message `notifyScrimNightScheduled()` posts when the night is scheduled (the same embed as the night message — the start, the roster with its counts, the title linking to the night — edited in place as the roster changes); `reminder_message_id` is the night message `notifyScrimNightReminder()` posts an hour before the start, which deletes the announcement first, then posts, and is edited in place from then on by `syncScrimNightMessage()` (`discord-scrim-notify.ts`): the roster (✅ checked in, ✔️ Definite, ❔ Maybe, under a heading of its definite, maybe and checked-in counts, any of them left out at zero), the night's state as the message text above the embed (a countdown from the hour mark, then underway, then over), the latest started match's running or final score with a link to it until the next match's server starts, and, once the night has ended, the final standings in place of that score. `reminder_sent_at` is claimed atomically (`UPDATE ... WHERE reminder_sent_at IS NULL`) before the night message posts, so it never posts twice, and is released if the delete or the post fails so the next sync tries again. A night removed with its last player has its messages deleted (`deleteScrimNightMessages()`, ids read before the removal), and a message that was still posting when the night went is deleted as soon as its id can't be stored. `finalized_at` is set once the message shows the ended night's standings (End night), so a later sync leaves it alone, and cleared if the night is reopened. `end_sync_at` is when the night's queued end-of-night sync fires (`scheduleScrimNightEndSync()`): a sync leaves a job that is still pending and due no later than the night's end alone, and queues the next once it has fired, so a live night does not replace the job on every round. A live night's sync reads its matches without their stat lines (only the final standings use them), and takes the running score from the `live_match_score` row the ingest route just wrote (`putLiveScoreEvent()`, which also reads the match's `scrim_night_id` back, so a league match costs no lookup). Written only by those functions, through the service-role client |
| `ops_errors` | Generic best-effort-operation-failure surface: `entity_type` (`season`/`match`/`player`/`scrim_night`/`system`), `entity_id` (`0` for the `system` singleton), `operation`, `message`, `occurred_at`, `dismissed_at` (`null` while live). Unique on `(entity_type, entity_id, operation)`. See "Surfacing best-effort failures". |
| `live_match_score` | One row per in-progress match (`match_id` PK): `shirts_score`, `skins_score`, `round` (nullable). Written by `going_live`/`round_end`/`map_result` events, read live via Supabase Realtime by `MatchScoreHero`/`LiveMatchTicker`. Deleted by `pullDemoAndClearLiveScore()` (`liveScore.ts`), which both `demo-ingest.ts` and `replay-extract.ts` call instead of `ensureDemoInR2()` directly so the demo pull always clears the row — a demo existing is proof the match is over regardless of whether its score has been derived/confirmed yet; `writeMatchScore()` also clears it as a fallback for a score confirmed with no demo ever pulled — see [`hosting.md`](./hosting.md). |
| `match_server_state` | One row per match (`match_id` PK), created on first provision — no row means `idle`. Transient DatHost server-lifecycle state (`server_state`, `dathost_server_id`, `connect_string`, `server_started_at`, `teardown_at`), kept off the core `matches` row since it's orchestration state, not match data. See [`hosting.md`](./hosting.md)'s Server-state machine section. |
| `match_discord_state` | One row per match (`match_id` PK, `ON DELETE CASCADE`). `thread_id` is the match's Discord forum-thread id, written by `publishWeekThreads()` (`src/lib/discord-threads.ts`) once its thread is created or adopted — a read cache for `closeMatchThread()` to find the right thread once the match is played, not the source of truth for create idempotency, which `listChannelThreads()` checks against Discord itself. `notification_message_id` is the #announcements webhook message id `notifyMatchServerLive()` posts (`discord-notify.ts`) — the source of truth `notifyMatchLiveScore()` and `notifyMatchScoreReported()` edit in place rather than posting a new message per match update. `reminder_sent_at` gates `notifyMatchReminder()` (`discord-notify.ts`) against posting twice — `schedule_match_reminder()` (Postgres function) resets it to `null` on every (re)schedule, and `notifyMatchReminder()` claims it atomically (`UPDATE ... WHERE reminder_sent_at IS NULL`) immediately before posting. `event_id`/`message_checkpoint` are `syncSeasonScheduledEvents()`'s (`discord-event-sync.ts`) scan cache: `event_id` is the Discord scheduled-event id found in the match's thread, cached once found so no further message fetches are needed for that match unless the cached event later goes stale (canceled/deleted), which clears both columns to force one more full rescan; `message_checkpoint` is the newest thread-message id observed by the last scan, letting a match still waiting on an event resume from `after=<checkpoint>` instead of re-walking the thread's full history on every poll. |

### View: `player_season_leaderboard`

Pre-aggregated per (player, season) — use this for leaderboard rendering, never compute it client-side. Filters out `is_playoff_game = true` rows. Does **not** expose `total_assists` or `total_rounds_won` — those are augmented in `getSeasonBaseData()` by reading `player_match_stats` directly.

### Gauntlet (playoffs phase)

A season's playoffs phase uses a different format from its regular season:
- Weeks map to **rounds** in a single-elimination bracket
- Each player submits their own ban simultaneously (no turn order); 4 total bans (2 per team) → remaining map is auto-picked
- All gauntlet matches have `is_playoff_game = true`, so they're excluded from the regular leaderboard view
- Stats are computed directly from `player_match_stats` in `getGauntletStats()` / `getGauntletSeasonLeaderboard()`

See [`glossary.md`](./glossary.md) for the full gauntlet semantics and [`calculations.md`](./calculations.md#canonical-gauntlet-ranking) for the canonical ranking.

### Gauntlet bracket scheduling

The gauntlet is the playoffs phase of a season, planned from **playoffs settings**
(`PlayoffsSettings`, `src/lib/playoffs-format.ts`) the way the regular phase is planned from
`SeasonFormatSettings`. `buildPlayoffsBracket(fieldSize, settings)` is pure and deterministic:

- **Qualifiers** — how many of the regular season's top seeds play; the seeds below are the plan's
  `drops`.
- **Rounds** — the rounds before the final. Each round seats every survivor of the round before it,
  plus the lowest-ranked seeds still resting, until its pods are full, so the top seeds rest. The
  seated players (resting seeds best first, then survivors in pod order) are dealt into pods of four
  by the round's seating — `tiered`, `snake` or `straight`, the `draftDivisions()` orders
  (`src/lib/draft-order.ts`) the regular phase drafts divisions by — and each pod has its own advance
  rule.
- **Final** — the four players left after the last round.
- **Pick/ban** (`veto`) — the `VETO_FORMATS` name (`src/lib/veto.ts`) every match in the phase plays
  (`gauntlet` in the standard gauntlet). Storing the settings (`replace_gauntlet_shape()`) also sets the
  playoffs phase's `veto_format` to it, the column every match reader and `sideSelection()` use.
  `set_gauntlet_veto_format()` changes both on a seeded, unplayed gauntlet
  (see [`glossary.md`](./glossary.md)'s Veto entry).

`playoffsIssues()` refuses settings that can't make such a bracket (a round seating more players than
are still in, or fewer than the survivors it must seat; a final without exactly four), with a reason.
`defaultPlayoffsSettings(N)` is the standard gauntlet for every field size `N` from 4 to 20, and
`buildGauntletBracket(N)` (`src/lib/gauntlet-bracket.ts`) builds it, throwing outside that range
rather than guessing (unit-tested against the full reference table in `gauntlet-bracket.test.ts`).
A plan is a set of **pods** — 4 players playing 2
games with two distinct partner pairings, guaranteeing exactly one 2-0 and one 0-2 result — each
tagged `single` (only the 2-0 survives) or `wildcard` (only the 0-2 is eliminated). Any two
different splits of the four keep that guarantee, so the settings' **pod pairing** (`podPairing`)
chooses them when `materializePod()` (`gauntlet-engine.ts`) creates the pod's games
(`src/lib/pod-games.ts`):

- **Seed advantage** (`seed-advantage`, the standard gauntlet) — `seedAdvantageGames()`: with the
  occupants ranked by seed, game 1 is {1+2 vs 3+4} and game 2 is {1+3 vs 2+4}. Each game in turn
  takes whichever SHIRTS/SKINS orientation `chooseSides()` (`season-schedule.ts`) finds cheaper.
- **Balanced** (`balanced`) — `balancedGames()`: the schedule engine plans the pod as one `'group'`
  week of its four players (`buildFormatPlan()` with `ehogBalance`), so the two splits are the ones
  whose games are closest to even by the occupants' EHOG ratings (`getPlayerRatings()`), and the
  engine labels them.

Either way the SHIRTS/SKINS labels start from the occupants' real running balance
(`getSideBalance()`), unified across regular season and gauntlet play, including this same
gauntlet's own already-decided-but-unplayed pods.

The shape for each qualifier count (seed 1 = the regular season's canonical-sort leader). Seeds past
the field are in the plan's `drops` and don't qualify. The Gauntlet Preview tool
(`/tools/gauntlet-preview`) draws any of these:

| Qualifiers (N) | Shape | Rounds | Games | Seeds that don't qualify |
|---|---|---|---|---|
| 4 | The final pod only | 1 | 2 | — |
| 5–7 | Rest ladder (`buildLadder()`): every round is one wildcard pod of the 4 lowest-seeded live players while the top seeds rest; seed 1 rests until the final | N − 3 | 2 × (N − 3) | — |
| 8 | A wildcard pod (seeds 1–4) and a single pod (5–8) feed the final | 2 | 6 | — |
| 9–11 | R1: seed 1 rests, wildcard {2–5}, single {6–9}; R2: seed 1 rests again, wildcard over the 4 R1 survivors; final = seed 1 + 3 R2 survivors | 3 | 8 | 10+ |
| 12 | R1: seeds 1–3 rest, two single pods snake-seeded over {4–11}; R2: seed 1 rests, wildcard over {2, 3} + the 2 R1 survivors; final = seed 1 + 3 R2 survivors | 3 | 8 | 12 |
| 13–19 | Plateau (`buildPlateau()`): seed 1 byes to the final; seeds 2–13 snake-seed into 3 single pods | 2 | 8 | 14+ |
| 20 | Four single pods snake-seeded over seeds 1–16 feed the final | 2 | 10 | 17–20 |

Building and seeding a bracket are two separate steps, because the shape only depends on the
qualifier *count*, not on who qualified:

1. **`POST /api/seasons/[id]/gauntlet/preview`** takes a regular season's id and returns the field
   size (the current roster) and the standard gauntlet's settings for it (`defaultPlayoffsSettings()`),
   without writing anything. `CreateGauntletForm` calls this first and opens the settings editor
   (`PlayoffsSettingsEditor`) on those settings: every change redraws the bracket in the browser —
   `buildPlayoffsBracket()` is pure, and `planToPreviewPods()` (`src/lib/gauntlet-bracket.ts`)
   renders its plan into the same shape `getGauntletBracketShape()` reads back from the database
   (synthesizing sequential pod ids, since none exist yet) so `GauntletBracketDiagram` draws it
   identically — or lists `playoffsIssues()`' reasons, and nothing is persisted until the admin
   confirms, which sends the settings to step 2.
2. **`POST /api/seasons/[id]/gauntlet`** adds the season's playoffs phase and persists the bracket *shape* — every `gauntlet_pods` /
   `gauntlet_pod_slots` row, but every slot's `player_id` left null (`replaceGauntletShape()` in
   `src/lib/gauntlet-engine.ts`, over the `replace_gauntlet_shape()` DB function, which writes the
   phase, pods and slots in one transaction). `N` comes from the roster (`getSeasonLeaderboard()`'s row count,
   which includes zero-stat unplayed players), not from standings — so this can run as soon as the
   season's full match schedule exists, well before the regular season is complete. The bracket is
   planned from the standard gauntlet for `N` (`defaultPlayoffsSettings()`), or from settings
   `tryBuildGauntletShape()` is given, and the settings are stored on the playoffs phase's
   `format_settings` (`PlayoffsPhase`: `kind: 'playoffs'`, the `fieldSize` `N`
   and the `settings`; read with `storedPlayoffsPhase()`). Nothing is
   materialized; nothing is playable yet. Runs automatically when a season's schedule is confirmed (see below);
   this route is the manual/admin equivalent — and what `CreateGauntletForm` calls once the admin
   confirms the preview. Until the bracket is seeded, the admin console's gauntlet list
   (`GauntletLifecycleList`) offers **Settings** on the gauntlet's row: the same editor, starting
   from the stored settings (or the standard ones for the current roster when it has changed size),
   saved through **`PUT /api/seasons/[id]/gauntlet`**, which replaces
   it with one planned from new settings for the current roster (`tryReplaceGauntletSettings()`):
   `replace_gauntlet_shape()` takes the season's row lock, refuses a bracket with any seated
   player or materialized pod, and otherwise swaps the phase and the whole shape together. The pod
   editor can also lock in a hand-built bracket in its place (see "Manual bracket construction"
   below); its row's Settings then keeps that bracket and changes only the pod pairing and pick/ban
   format (`keepShape: true`, `tryReplacePairingAndVeto()`, the same function with `null` pods),
   unless the admin confirms replacing it from the settings. Once seeded, the shape changes only
   through the pod editor's confirmed repair. The pick/ban format alone stays changeable until a
   gauntlet game is played: a seeded gauntlet's row offers **Pick/Ban**, saved through
   **`PATCH /api/seasons/[id]/gauntlet`** (`trySetGauntletVetoFormat()`, over the
   `set_gauntlet_veto_format()` DB function). A change of format clears the pick/bans already entered
   on the gauntlet's matches, and is refused while one of their match servers is up.
3. **`POST /api/seasons/[id]/gauntlet/seed`** takes the same season's id, reads its
   *current* `getSeasonLeaderboard()` order (seed 1 = leader), fills in every seed-sourced slot's
   `player_id`, and materializes every pod that becomes fully filled as a result — round 1, plus any
   all-bye pod (`seedBracket()`). Refuses if the bracket is already seeded (re-seeding would desync
   `gauntlet_pod_slots` from matches already materialized under the prior seeding), or if the roster
   has drifted since the shape was built (the season's current player count isn't the stored phase's
   `fieldSize`; a bracket with no stored phase was built as the standard gauntlet, so it drifts when
   its seed-slot count isn't the standard's qualifier count for the current roster; a bracket locked
   in from the pod editor drifts only once the roster holds fewer players than the seeds it places)
   — replace the bracket with settings for the current roster (`PUT`), lock in a new one in the pod
   editor, or reset and rebuild, instead. Runs automatically once the regular season is fully
   played (see below); this route is the manual/admin equivalent, for seeding on demand.

Each step is also exposed as a reusable function — `tryBuildGauntletShape()`,
`tryReplaceGauntletSettings()` (and `tryReplacePairingAndVeto()`), `lockInCustomBracket()` and
`trySeedGauntlet()` — returning a discriminated result (`built`/`already-exists`/`not-eligible`,
`replaced`/`no-gauntlet`/`seeded`/`not-eligible`, `locked`/`invalid`/`seeded`/`not-eligible`,
`seeded`/`no-shape`/`already-seeded`/`drift`) rather than throwing or coding an HTTP response, so
both the admin routes and the automatic triggers below share one implementation.

Later rounds materialize automatically as their pod resolves, via a non-fatal hook
(`resolveAndPropagate()`) appended to `PATCH /api/matches/[id]/score` after the score commit; both it
and the seeding step share a `materializeIfReady()` helper that only materializes a pod once all four
of its slots are filled and it hasn't already been. A pod's `advance_rule` and `is_final` also drive
the "pod stakes" label shown on the round list, grouped by pod (`GAUNTLET_POD_STAKES_LABEL` in
`src/lib/util.ts`) — hoisted to the round header instead of repeated per pod when every pod in the
round shares one rule. A round is the bracket's final round when `gauntlet_pods.is_final` says so
(`GauntletRound.is_final_round`, `getGauntletRounds()`), not when it merely happens to be the
highest round_number with matches scheduled so far — the two diverge whenever the true final round
hasn't materialized yet while an earlier round has already been fully scheduled, and conflating them
would both suppress that earlier round's stakes label (final rounds carry none) and let
`canonicalGauntletRankMap()` crown a premature champion off it. `finalRoundOf()` (`src/lib/util.ts`)
is the one shared pick-the-final-round function `canonicalGauntletRankMap()` relies on (picking one
round out of the full list; `GauntletRoundCard` instead reads `round.is_final_round` directly, since
`getGauntletRounds()` already resolved it per round). Its caller can pass the bracket's authoritative
final round number (`finalRoundNumberOf(getGauntletBracketShape(...))`) as a second argument, trusted
over anything in the round list itself — this is how `canonicalGauntletRankMap()` correctly reads a
gauntlet as incomplete when the true final round hasn't materialized as a scheduled week yet, without
needing a placeholder round standing in for it. Without that argument (or with no known final pod), it
falls back to a round flagged `is_final_round`, or the highest `round_number` for a caller that never
set the flag (e.g. a hand-built round list in a test). The score route runs
`checkGauntletCompletion()` (below) only after
`resolveAndPropagate()` settles, in the same hook — running them as unordered independent hooks would
let completion see an incomplete round as "everything played" and archive before the final round
materializes.

**Bracket diagram.** `getGauntletBracketShape()` in `src/lib/queries/gauntlet.ts` reads `gauntlet_pods`/
`gauntlet_pod_slots` directly rather than matches, so — unlike `getGauntletRounds()`, which returns
nothing until a pod's matches materialize — it also covers the persisted-but-unseeded shape.
`GauntletBracketDiagram` (`src/components/GauntletBracketDiagram.tsx`) renders it: one box per pod,
columns by round, with a connector line from a pod to every downstream pod a survivor's
`source_pod_id` traces back to it — solid once resolved, dashed while still pending. It appears
everywhere a bracket shape exists to look at: inline in `PlayoffsSettingsEditor` (the build form
and an unseeded gauntlet's settings) for an unsaved plan (rendered from `planToPreviewPods()`'s
output, structurally the same shape as a persisted one), again once
`POST /api/seasons/[id]/gauntlet` actually commits it (that route's response includes the
freshly-built `pods`), and in a season's "Gauntlet" tab (`SeasonTabView`) once the season's gauntlet has
one — the tab itself is hidden (`src/app/seasons/[id]/page.tsx`) until `gauntletBracketShape` or
`gauntletRounds` has something in it, so a bare playoffs phase with neither shows no tab at
all rather than an empty one. An unresolved slot never reads a bare "TBD" — a seed-sourced slot names
the seed ("Seed 3"), and a pod-sourced slot names the source pod and, for a pod that sends more than
one survivor onward, which of them ("Round 1 Group 1 Winner", "2nd-best seed of Round 1 Group 2"; the
survivors are ranked by original tournament seed and `resolveAndPropagate()` hands them out through
`assignSurvivorsToSlots()` in the order `computeAdvanceOrdinals()` labels the slots). Both
that labeling logic (`pendingSlotLabel()`) and the ordinal it needs (`computeAdvanceOrdinals()`) live
in `src/lib/gauntlet-draft.ts`, shared with the round-by-round `GauntletRoundsList` below the diagram:
that view still gets its per-game detail (scores, maps, stats) from `getGauntletRounds()`,
which returns nothing for a pod until its matches materialize, but now also takes `bracketShape` as a
prop and renders a "Not yet scheduled" placeholder for every pod in a round that bracketShape knows
about but hasn't materialized yet — the pod's four slots split into a 2-vs-2 matchup layout (by
`slot_index` order; which pair actually ends up on which side of the real games isn't decided until
`materializePod()` runs, so this split is a display grouping, not a pairing prediction), named the
same way the diagram names them. Every pod in a round gets an explicit "Group N" (or "Final" in the
round with the bracket's one final pod) header regardless of whether its stakes label is hoisted to
the round header, so consecutive pods read as distinct groups rather than one undifferentiated list
of games — and each pod numbers its own games "Game 1"/"Game 2" rather than continuing a count across
the whole round. `SeasonTabView` unions `rounds` (real, materialized rounds) with an empty-shell round
per `bracketShape` round_number that has no week yet — e.g. an unscheduled final — into
`scheduleRounds`, the set the Schedule tab (and `GauntletRoundsList`'s own internal ranking, via
`finalRoundOf()`) actually renders from, so a round can show up purely from its bracket shape before
any of its pods exist as real matches. `getGauntletBracketShape()` returns `[]` for a manual gauntlet
(no `gauntlet_pods` rows), so neither the diagram nor any of this renders there — the page falls back
to the plain round list.

**Pod scheduling.** A pod's two games share the same 4 players reshuffled across factions, so they can
never be played simultaneously — the shared DatHost server ([`hosting.md`](./hosting.md)'s reuse
model) has no capacity for that anyway, and there's no plan to add a second server. Each game's
`matches.scheduled_at` is independently editable through `PATCH /api/matches/[id]/schedule` — a
player or admin can set either game's time by hand, on its own, without touching the other. Automatic
pairing (Game 2's time as Game 1's plus a fixed 30-minute gap, `POD_GAME_GAP_MS`/
`podGame2ScheduledAt()`) happens only when a game's time is sourced from a linked Discord Scheduled
Event: `discord-event-sync.ts` tracks just Game 1's shared thread and derives Game 2's
`scheduled_at` from whatever it resolves for Game 1, since Game 2's own thread state is never tracked
separately. `getOtherScheduledMatches()` itself stays gauntlet-agnostic (one query, no `gauntlet_pods`
lookup); its callers, which already know a match's pod sibling from resolving it for other reasons,
filter that sibling out of the shared-server collision warning's (`findScheduleCollision()`) candidate
pool themselves, since the pod's two games are meant to be scheduled close together for one session —
a synced Discord Scheduled Event always puts them exactly `POD_GAME_GAP_MS` apart, well inside the
1-hour collision window, and a manual edit keeping them close is the same intended shape, not a
double-booking the way two unrelated matches contending for the server would be. The match page and
admin console both surface a link to the pod's other game (`getGauntletPodSibling()`) alongside that
game's own schedule editor.
`match_server_state` needs nothing extra — with play strictly sequential, a pod's two games just
provision/play/teardown one after the other on the one server, same as any other two matches.

Discord follows the same pod-not-match grain: `publishPodThreads()` (`discord-threads.ts`) posts one
thread per pod ("GAUNTLET: Round N Group M") in the same `season-{N}` forum channel `publishWeekThreads()` uses,
mentioning all 4 players and both games' lineups, and points both games' `match_discord_state` rows at
it. Because a bracket's parallel groups within one round can finalize at different times, its `'next'`
resolution sweeps every round for every fully-materialized pod without a thread yet rather than
targeting a single "next round" the way `publishWeekThreads()` targets a single next week; an explicit
round number still targets just that round. `closeGauntletPodThreadIfDone()` archives/locks it only once *both* games are played, not after
the first (`writeMatchScore()`'s hook branches on the match's `is_playoff_game` to call this instead of the regular
`closeMatchThread()`). Only Game 1 is a Discord Scheduled Event sync target — one thread and one
event per pod. `syncMatchScheduledEvent()`'s `podPartnerId` parameter copies a synced time onto
Game 2 without scheduling a reminder for it, so an event-synced pod gets one reminder. A time set by
hand through `PATCH /api/matches/[id]/schedule` schedules a reminder for whichever game it sets, so a
pod scheduled by hand gets one per game.

`DELETE /api/seasons/[id]/gauntlet` reverses either step — it refuses once any of the gauntlet's
matches has a played score, otherwise deletes the playoffs phase and everything materialized under
it (`deleteGauntlet()` in `gauntlet-engine.ts`, also reused to clean up a failed build),
freeing the season to have its bracket rebuilt from scratch. It deletes `gauntlet_pod_slots`
before `gauntlet_pods` — `gauntlet_pod_slots` has two FKs into `gauntlet_pods` (`pod_id` and
`source_pod_id`, neither `ON DELETE CASCADE`), so deleting pods first trips the `source_pod_id` FK on
any slot still pointing at one as its advancement source. Pass `{ force: true }` to
delete anyway even if matches have been played — there is no undo, so the admin UI (below) requires
typing the gauntlet's name to confirm. If the gauntlet's completion had archived the regular
phase (see "Season status lifecycle"), deleting it reverts that phase to `ACTIVE` — an
archived season with no gauntlet behind it is a dead end. The admin console's Manage → Season view
(`SeasonManager.tsx`) surfaces build, seed, and reset together, one row per season, based on where it
is in that lifecycle.

#### Manual bracket construction

The pod editor (`/admin/seasons/gauntlet/manual/[id]`, `GauntletPodEditor.tsx`) shares the exact same
`gauntlet_pods`/`gauntlet_pod_slots` model the planner produces — a hand-built pod and a planned one
are indistinguishable to `seedBracket()`, `resolveAndPropagate()`, `materializeIfReady()`,
`getGauntletRounds()`, or `canonicalGauntletRankMap()`. The admin designs **every round at once** and
locks the whole bracket in; it has two modes, chosen by whether the persisted bracket is seeded
(`isBracketSeeded()`: a slot holds a player or a pod has matches):

- **Lock in** (unseeded, or no gauntlet yet). `POST /api/seasons/[id]/gauntlet/pods` →
  `lockInCustomBracket()` writes the whole draft through the same `replace_gauntlet_shape()` write a
  planned bracket uses, adding the playoffs phase when there is none. The draft must pass
  `lockInIssues()` (`gauntlet-draft.ts`) for the current roster: `validateIntegrity()` and
  `validateComplete()` (every slot filled, every advancement routed, the Final alone in the last
  round), rounds numbered 1, 2, 3… with every advancement from an earlier round (a seed itself can
  enter in any round, straight into the Final included), and **the top Q seeds
  qualify** — the seeds it places are exactly 1–Q, Q no more than the roster; everyone below sits out.
  Seed slots are written as seed numbers only (`player_id` null), and the phase is stored as a custom
  shape (`customPlayoffsPhase()`: `shape: 'custom'`, `qualifiers` Q, no `rounds`, and the gauntlet's
  pod pairing and pick/ban format kept). The bracket is then seeded from the final standings exactly
  like a planned one — by `trySeedGauntlet()` when the regular season completes, or at once when it
  already has. That immediate seeding is best-effort: if it fails, the lock-in still stands, the
  response carries a `warnings` message, and the failure is recorded as a `gauntlet_seed` ops error
  so the admin can seed from the gauntlet list. A pod that sends more than one survivor onward hands
  them out best seed first, in slot order (by round, then group), so the draft's routing must follow
  that order — `draftIssues()` refuses a draft that sends a pod's 2nd-best survivor to an earlier slot
  than its best.
- **Repair** (seeded). The editor shows a warning, and the save sits behind an armed confirmation
  (`ArmedConfirmButton`); only then does it send `repair: true`, which reconciles the draft
  (`saveManualDraft()`). A lock-in of a seeded bracket is a 409. A repair also takes only a complete
  bracket. It diffs the submitted draft against what's persisted: new pods are inserted,
  changed-but-not-yet-materialized pods are updated, and not-yet-materialized pods missing from the
  submission are deleted — a pod with real matches is always left alone and can't be edited or
  deleted, and every seed slot's `player_id` is resolved against the current standings at save,
  whatever the submitted draft carried. The whole diff is applied atomically via the
  `reconcile_gauntlet_draft()` DB function (one Postgres transaction), which re-checks
  materialization for the pods it's about to touch and skips any that a live match resolved into
  concurrently, with a warning surfaced back to the editor. Afterwards it materializes any pod that
  became fully filled — never while the regular phase still has matches unplayed
  (`isSeasonFullyPlayed()`, keyed on match completion rather than the phase's `status`, since a
  reset-and-rebuilt gauntlet reverts the regular phase to `ACTIVE` via `deleteGauntlet()`
  without its match history changing); it warns instead.

Slot conventions, the same in both modes:

- A **seed-driven slot** is `source_kind: 'seed'` with its seed number in `source_seed`. The admin
  picks a *seed number*, not a player — the same numeric-seed indirection the planner uses — so a
  pod's occupants pair through `materializePod()` identically whichever way they arrived. An
  **advancement-sourced slot** is `source_kind: 'pod'` with `source_pod_id` set, filled in by
  `resolveAndPropagate()` once that source pod's two games finish.
- Once a pod **materializes** (its real matches exist), its occupants are frozen. The editor captures
  them at load time into each `DraftPod`'s `materializedOccupants` (`gauntlet-draft.ts`), read from
  the persisted `BracketSlot.player_name` rather than derived live, and locks the pod from editing.
- `getSeedBands()` (used by `trySeedGauntlet()`) filters its `source_kind: 'seed'` query to
  `source_seed IS NOT NULL AND player_id IS NULL` — a repaired seed slot carries both, so the
  `player_id IS NULL` half isolates the slots still awaiting `seedBracket()`.

The editor is a **batch draft** with an edit/preview split: the "editing" stage is plain tables — the
current standings (seed numbers, with the seeds below the ones placed shown as sitting out) and one
card per pod with its elimination-scale toggle, Final checkbox, and 4 slot pickers. Every slot picker
offers seed numbers ("Seed 3 — PlayerName"), labeled against the season's current canonical-sort
standings (a player's seed is their 1-based position in that order). "Review Bracket" switches to a
"preview" stage — the same `GauntletBracketDiagram` the season page uses, plus the lock-in issues
banner — behind Lock In (or the repair confirmation) and Back; nothing is written before that.
`pruneInvalidReferences()` runs after every local edit or deletion, so a submitted draft is already
internally self-consistent; the server only re-validates it.

Loading the editor's initial draft: an already-persisted shape always wins (`fromPersistedShape()`,
which keeps an unseeded seed slot's seed number); otherwise the standard gauntlet for the roster
(`fromGeneratedPlan(buildPlayoffsBracket(N, defaultPlayoffsSettings(N)))`), or, for a roster outside
its range, a single empty round with one empty pod.

### Season recap

`?view=recap` on the season hub: champion, season facts and standings, a timeline of the season and its gauntlet, generated
storyline slides, stat leaders and the season's call-outs (the slides and the call-outs each gathered into a stack,
`SlideStack`), the superlatives results, and
a sign-up link to the next `UPCOMING` season when there is one. The tab exists for every viewer once every phase
the season has is `ARCHIVED` (`isSeasonOver()`). The superlatives section shows only once that vote's
results are public, and a season without match times shows no dates. `getSeasonRecap()` (`queries/recap.ts`) reads the data, `buildSeasonRecap()`
(`src/lib/season-recap.ts`) derives it ([`calculations.md`](./calculations.md#season-recap)) and
`SeasonRecapPanel`
(`src/components/recap/`) renders it. It stores nothing of its own.

### Post-season survey and superlatives

Both are per season and share one
eligibility rule: a player may respond if they appear on a played match (`isPlayedScore()`) in
either phase of the season — `getSeasonPlayedPlayers()` (`queries/seasons.ts`). A rostered player
whose only matches are unplayed placeholders is not eligible, and being an admin neither grants nor
removes eligibility. The route gate (`requireSeasonFeedbackAccess()`, `feedback-access.ts`) and the
season page's tabs (`getSeasonSurveyView()` / `getSeasonSuperlativesView()`) both read it from `getSeasonPlayedPlayers()`, which
shares one cached lookup per request.

The two are independent flows that follow one shared model. An admin sets each up and opens/closes
it on its own page (`/admin/seasons/survey/[id]`, `/admin/seasons/superlatives/[id]`), either can exist
without the other, and a player answers each on its own tab. What differs is only the content: a
survey's typed questions are replaced as a whole (`PUT`) and answered in one jsonb row per player,
while superlatives are added, removed, renamed, and reordered one at a time and voted on as one row
per `(superlative, voter)`. Everything around the content is written once:

- **Lock rule** — `isFeedbackLocked()` (`src/lib/feedback-rules.ts`): the list is locked while the form is
  open and stays locked once any answer exists, so no answer lands on a list the player didn't see.
  Editing mutations return 409 when locked. `getSurveyResults()` and `getSuperlativeResults()` report
  it as `isLocked` to their admin panels, `isSuperlativePollLocked()` gates each superlatives edit, and
  the `replace_survey_questions()` RPC applies the same rule in one statement for the survey.
- **Open state** — stored per form: `surveys.closed_at` (null while open) and
  `superlative_polls.is_open`. The difference is confined to `isSurveyOpen()`, the two lifecycle
  adapters below, `getOpenFeedbackSeasonIds()`, and the player-side save RPCs; everything else reads an
  `isOpen` boolean.
- **Edit writes** — the admin's content edits go through write modules that throw on failure:
  `src/lib/survey-writes.ts` (`createSurvey()` throws `SurveyExistsError` for a raced insert,
  `replaceSurveyQuestions()` throws `SurveyLockedError` when its RPC refuses) and
  `src/lib/superlative-writes.ts` (`addSuperlative()`, which also creates the vote on the first one
  and throws `SuperlativeRacedError` for a raced position, plus `removeSuperlative()`,
  `renameSuperlative()` and `reorderSuperlatives()`). The routes map each typed error to a 409 and
  any other failure to a 500 carrying its message.
- **Route handlers** — `setFeedbackOpen()`, `resetFeedback()` and `saveFeedbackAnswers()`
  (`src/lib/feedback-lifecycle.ts`) run the lookup (404 if the season has none), the write, and the
  error mapping for both forms; `SURVEY_LIFECYCLE` and `SUPERLATIVES_LIFECYCLE` adapt each form's
  storage (`surveys.closed_at`, `superlative_polls.is_open`), answer validation, and RPCs to them.
  A reset (`DELETE .../survey`, `DELETE .../superlatives/votes`) closes the form and deletes every
  answer in one RPC call (`reset_survey()`, `reset_superlative_votes()`), keeping the questions or
  superlatives, which unlocks them for editing again. A new lifecycle step is a new function there
  plus one method per adapter.
- **Admin controls** — `FeedbackAdminControls` renders the status line, the open/close button
  (opening is the primary button, closing the small bordered one) and, once locked, the reset;
  both panels use it.
- **Player forms** — `FeedbackEditor` owns the read-only → Edit → Save/Cancel flow, the "Saved"
  confirmation, the error line, and the `PUT` + `router.refresh()` save. `SurveyForm` and
  `SuperlativesBallot` supply only their inputs, their read-only view, and the request body.

Neither form can be answered unless open, and answers are editable until closed: the player-side
saves (`save_survey_response()`, `replace_superlative_votes()`) take a share lock on the form's row
and write only while it is open, so a save racing an admin close or reset is ordered with it — it
either lands before the reset wipes it or is refused with a 409.

**Season-page tabs.** `getSeasonSurveyView()` and `getSeasonSuperlativesView()` each resolve, per
viewer, whether their own tab exists, and `buildSurveyTab()` / `buildSuperlativesTab()`
(`src/components/feedbackTabs.tsx`) render the bodies server-side. A tab is shown only when this
viewer has something to do or see (the "gate a tab on data" rule in [`patterns.md`](./patterns.md)):

- **Survey** — while the survey is open and the viewer played the season: the form (`SurveyForm`).
  Survey results are admin-only. Admins also get a "Manage →" button on each tab to its admin page.
- **Superlatives** — while voting is open and the viewer played the season: the ballot
  (`SuperlativesBallot`); once voting has closed with at least one vote cast: the public tallies
  (`SuperlativeResultsPanel`), visible to everyone including signed-out viewers. A vote that was set
  up but never opened, or closed with no votes, has no tab.

Each tab's body is laid out by `FeedbackFormFrame`: a top row holding the admin's Manage button and,
once the viewer has submitted, their Edit button, then the explanatory note across the full tab
width, then the body: the form (`SurveyForm`, `SuperlativesBallot`), capped to a readable 720px, or the
results, which pass `wide` to use the full width.

The tabs sit in the same top-level row as Regular Season / Gauntlet (`TopTabBar`), driven by the
`view` URL param: `CombinedSeasonTabView` owns the row when the season has a gauntlet tab, and
`SeasonFeedbackTabs` wraps the plain season view otherwise. `FeedbackBanner` links an eligible viewer
with something unanswered straight to the tab (`?view=survey` / `?view=superlatives`).

**Anonymity.** Results queries aggregate by question or superlative and never return the
responder/voter id (the vote tally reads the voter id only to count distinct voters), and `summarizeSurvey()` (`src/lib/survey.ts`) and `tallyVotes()` (`src/lib/superlatives.ts`) take only answer
values — so no results view can show who answered what. Those id columns sit in ordinary tables, so
`anon` has no privileges on them, so the browser's API key cannot read them directly.
Any new read path for results must keep returning aggregates only.

### Season status lifecycle

Both phases move through the same states in `season_phases.status`:

| State | Regular phase | Playoffs phase |
|---|---|---|
| `UPCOMING` | Signups open | Bracket shape only |
| `LOCKED` | Signups closed, no game played; the schedule may or may not be confirmed | Seeded, no game played |
| `ACTIVE` | A game has been played | A game has been played |
| `ARCHIVED` | Every match played | Final pod and every match played |

`seasonStage()` (`src/lib/util.ts`) derives where the season is as a whole from the two statuses,
including `awaiting-seeding` (regular phase `ARCHIVED`, gauntlet `UPCOMING`). `getSeasons()` also reads
`Season.schedule_confirmed`, which tells a `LOCKED` season with a schedule from one whose signups are
only closed; `isRegularUnderway()` (confirmed and unfinished) is what "the current season" means to
the home page's games, the Discord commands, role sync and event sync.

Matches move a phase forward through the `matches_advance_phase` trigger, which holds for every write
path: a phase holding a match is at least `LOCKED`, and one holding a played match is `ACTIVE`. It
never moves a phase backwards or touches an `ARCHIVED` one: a roster change to a live season puts the regular
phase back to `LOCKED` and deletes the playoffs phase (`change_season_roster()`). An admin can also close and reopen signups
by hand (`set_season_signups_lock()`), and reopening is refused once the schedule is confirmed.

Confirming a schedule (`POST /api/seasons/[id]/schedule/confirm`) is followed, past the response, by
`prepareConfirmedSeason()` (`src/lib/season-lifecycle.ts`), which best-effort builds the gauntlet
bracket shape (`tryBuildGauntletShape()`) and grants `@Participants`. The transitions to `ARCHIVED`
are in the same module:

- **`ACTIVE` → `ARCHIVED`** (the regular phase) is fully automatic — `checkSeasonCompletion()` runs
  from a non-fatal hook on `PATCH /api/matches/[id]/score` for every non-playoff match. If the
  score just committed means every match in the phase now has a played
  score, the phase flips to `ARCHIVED` and `trySeedGauntlet()` runs best-effort against final
  standings. A phase with no matches yet, or with any match still unplayed, is never "fully
  played" — nothing fires until the literal last match is scored.
- **`→ ARCHIVED`** (the playoffs phase, cascading to the regular phase) is also fully
  automatic — `checkGauntletCompletion()` runs from a non-fatal hook on every gauntlet match score,
  sharing the same `isSeasonFullyPlayed()` check `checkSeasonCompletion()` uses (every match of the
  phase, not just the highest `round_number`'s), plus `isGauntletBracketDecided()` (its Final
  pod specifically must exist and be played). Once both are true, it archives the playoffs phase
  and the regular phase too if that hasn't already happened.
  The regular phase is normally archived well before this, by its own match completion above, since
  `isSeasonFullyPlayed()` blocks any gauntlet pod from materializing until then. This cascade only
  does real work for a gauntlet rebuilt after `deleteGauntlet()` reverted the regular
  phase to `ACTIVE` — re-archiving it once the rebuilt bracket finishes. Checking every match
  rather than only the final round matters for manually-built gauntlets (see below) — an automated
  bracket's final round can't materialize until every earlier pod has resolved, so the two checks
  coincide there, but nothing enforces that ordering for a hand-built one.

```mermaid
stateDiagram-v2
    state "Regular phase" as regular {
        [*] --> UPCOMING : POST /api/seasons
        UPCOMING --> LOCKED : signups locked, or schedule confirmed
        LOCKED --> UPCOMING : signups reopened (unscheduled only)
        LOCKED --> ACTIVE : first match played
        ACTIVE --> ARCHIVED : every match played (checkSeasonCompletion)
        ARCHIVED --> ACTIVE : gauntlet reset (deleteGauntlet)
        ACTIVE --> LOCKED : roster change (change_season_roster)
        ARCHIVED --> LOCKED : roster change, gauntlet unfinished
        ACTIVE --> ARCHIVED : rebuilt gauntlet finishes (checkGauntletCompletion)
        UPCOMING --> [*] : DELETE /api/seasons/[id]
        LOCKED --> [*] : DELETE /api/seasons/[id] (unscheduled only)
    }
    state "Playoffs phase" as gauntlet {
        state "UPCOMING" as G_UPCOMING
        state "LOCKED" as G_LOCKED
        state "ACTIVE" as G_ACTIVE
        state "ARCHIVED" as G_ARCHIVED
        [*] --> G_UPCOMING : bracket shape built (tryBuildGauntletShape)
        G_UPCOMING --> G_LOCKED : bracket seeded
        G_LOCKED --> G_ACTIVE : first match played
        G_ACTIVE --> G_ARCHIVED : final pod and every match played (checkGauntletCompletion)
        G_UPCOMING --> [*] : reset (deleteGauntlet)
        G_ARCHIVED --> [*] : reset with force (deleteGauntlet)
        G_UPCOMING --> [*] : roster change (change_season_roster)
        G_LOCKED --> [*] : roster change
        G_ACTIVE --> [*] : roster change
    }
```

**`@Participants` Discord role sync.** `prepareConfirmedSeason()` best-effort grants the role to
every linked (`discord_id` set) player on the roster — a catch-up pass covering anyone who linked
Discord after already being added, since `POST /api/seasons/[id]/players`'s own per-player grant
(see below) would have been a no-op at that time. The role tracks whether a player is currently
part of an *in-progress* season, regular or gauntlet — not a career badge — so it stays granted for
the whole regular-season-then-gauntlet lifecycle rather than dropping the moment the regular phase
itself archives. A gauntlet always outlives its regular phase's own archival, so
`checkSeasonCompletion()` only best-effort revokes the role immediately when there's no gauntlet to
wait for (none was ever built, or it's somehow already `ARCHIVED`); otherwise the revoke is left for
`checkGauntletCompletion()`, which best-effort revokes it from the season's roster
once both phases are actually `ARCHIVED`. `syncParticipantRoleForPlayer()` covers the other
trigger — a player linking Discord after already being rostered — by granting the role right away if
they're on the active roster; it's called from the OAuth callback and the admin override's link
path. The role is always driven by roster membership: unlinking Discord never revokes it, since a
player can be rostered and participating without ever linking their account. Everything here goes
through `src/lib/discord-roles.ts`, which no-ops unconditionally (no error, no throw) when
`DISCORD_BOT_TOKEN`/`DISCORD_GUILD_ID`/`DISCORD_PARTICIPANTS_ROLE_ID` aren't all set, or when a given
player has no linked `discord_id`. A roster-wide grant/revoke pass runs one Discord call at a time
(not concurrently) and each call retries its own 429s (honoring `Retry-After`, up to 2 retries capped
at 5s each) before giving up — a real Discord API failure past that is recorded to `ops_errors`
(`discord_role_sync`), see below.

#### Surfacing best-effort failures (`ops_errors`)

Any best-effort operation that fails (or produces an outcome needing admin attention, like a roster
drift) records it in the generic `ops_errors` table via `recordOpsError()` / `clearOpsError()`
(`src/lib/ops-errors.ts`), rather than only `console.error`-ing — application logs aren't visible to
an admin deciding what to do next. Rows are keyed by `(entity_type, entity_id, operation)`, not just
`entity_id`, since more than one operation can attach to the same entity (a match's steam-id
learning and its server teardown, for instance) — without `operation` in the key, one operation's
success would clear an unrelated operation's still-live failure. `entity_id` is `0` for the one
operation with no single entity (the site-wide EHOG recompute), using `entity_type = 'system'`.

Rows are never hard-deleted. `dismissed_at` marks a row no-longer-live — set when an admin dismisses
it (`DELETE /api/ops-errors/[id]`) or when a later attempt at the same `(entity_type, entity_id,
operation)` succeeds (`clearOpsError()`) — and is cleared automatically the next time that key fails
again. `getOpsErrors()` (the live Activity-feed/`OpsErrorList` view) filters to `dismissed_at IS
NULL`; `getOpsErrorHistory()` reads every row from the last 8 weeks regardless of `dismissed_at`,
grouped into a flat `(operation, week)` failure count, for the admin console's Activity → History
tab.

Wired into these operations:

| Operation | Entity | Recorded from |
|---|---|---|
| `gauntlet_build` | `season` | `prepareConfirmedSeason()` |
| `season_complete` | `season` | `checkSeasonCompletion()`, if the `ARCHIVED` status update itself fails |
| `gauntlet_seed` | `season` | `lockInCustomBracket()`'s seeding of an already-complete season, and `checkSeasonCompletion()` (including a `trySeedGauntlet()` roster-`drift` result, which needs the same admin attention as a thrown error even though it isn't one) |
| `gauntlet_archive` | `season` | `checkGauntletCompletion()` |
| `gauntlet_delete` | `season` | `deleteGauntlet()`'s mid-sequence failure — safe to retry since every delete step is a no-op against an already-empty target |
| `gauntlet_manual_save` | `season` | `saveManualDraft()` (`gauntlet-engine.ts`)'s materialize-step failure, and `POST /api/seasons/[id]/gauntlet/pods`'s own catch for any earlier failure in the same call |
| `steam_id_learn` | `match` | `applyEliminationSteamIds()`'s hook in the score route |
| `server_provision` | `match` | `provisionErrorHandler()` (`dathost-lifecycle.ts`)'s hook for a deferred `provisionMatchServer()` call, bound in `POST /api/matches/[id]/server/provision` and the veto route's auto-provision |
| `server_teardown` | `match` | `teardownMatchServer()`'s hooks in the score route, `/api/ingest/matchzy-log`, and `POST /api/matches/[id]/server/teardown` |
| `sabremetrics_persist` | `match` | `persistSabremetrics()`/`clearSabremetrics()`'s hook in the score route |
| `weapon_stats_persist` | `match` | `persistWeaponStats()`/`clearWeaponStats()`'s hook in the score route |
| `live_score_clear` | `match` | `clearLiveScoreBestEffort()` (`liveScore.ts`), called by `pullDemoAndClearLiveScore()`, by `scripts/demo-ingest.ts`'s own manifest-segment fetch, by `POST /api/matches/[id]/demo/parse` as soon as it confirms the demo is present in R2 (whether or not it goes on to parse cleanly), and by `writeMatchScore()`'s fallback |
| `name_history_log` | `player` | `recordNameChange()` (`src/lib/player-name-history.ts`), from both `PATCH /api/players/[id]` and `PATCH /api/players/me/name` — also recorded directly if the admin route can't even read the player's prior name to log a "from" |
| `ehog_recompute` | `system` (id `0`) | `triggerRatingRecompute()` |
| `schedule_generate` | `season` | `generateSeasonScheduleDraft()`'s (`season-schedule-draft-engine.ts`) `generate_season_schedule_draft()` RPC call erroring |
| `schedule_confirm` | `season` | `confirmSeasonScheduleDraft()`'s (`season-schedule-draft-engine.ts`) `confirm_season_schedule_draft()` RPC call erroring |
| `discord_notify_server_live` | `match` | `notifyMatchServerLive()` (`discord-notify.ts`) — a real webhook failure, not just the channel being unconfigured |
| `discord_notify_live_score` | `match` | `notifyMatchLiveScore()` (`discord-notify.ts`) — a real webhook failure editing the notification message with the running score (plus a live per-player box score, once a `round_end` event reports one — resolved to the roster by `steam_id`, falling back to MatchZy's own in-game name for one that doesn't match), on a `going_live`/`round_end` MatchZy event. Never falls back to posting a new message, so a live match with a stuck error here just retries on the next round |
| `discord_notify_score` | `match` | `notifyMatchScoreReported()` (`discord-notify.ts`) — a real webhook failure, not just the channel being unconfigured. A distinct operation from `discord_notify_server_live`/`discord_notify_live_score` (not a shared `discord_notify`) so a failure from one notification can't be silently cleared by an unrelated success of another for the same match. Fired by `writeMatchScore()` (`matchScore.ts`) itself on every score write — including an admin's later correction, so the message stays in sync — the same call regardless of whether it was reached via `PATCH /api/matches/[id]/score` (human confirm) or `scripts/demo-ingest.ts`'s trusted auto-commit |
| `discord_schedule_reminder` | `match` | A failure to *schedule* the 1-hour-out reminder, recorded by the shared `scheduleMatchReminder()` helper (`discord-notify.ts`) that `PATCH /api/matches/[id]/schedule`, `discord-event-sync.ts`'s `syncMatchScheduledEvent()`, and the admin "Retry" action (`POST /api/matches/[id]/schedule/retry-reminder`) all call — the `schedule_match_reminder` RPC call itself errored or threw, or `schedule_match_reminder()` (Postgres function) recorded that the `cron_secret` Vault secret is missing. Cleared when a later reschedule (or retry) for the same match succeeds; the row itself carries a "Retry" button (`retryEndpointFor()`, `OpsErrorList.tsx`) that re-runs `scheduleMatchReminder()` against the match's current `scheduled_at` |
| `discord_notify_reminder` | `match` | A failure to *deliver* the already-scheduled 1-hour-out reminder — `notifyMatchReminder()` (`discord-notify.ts`) recording a real webhook failure. Kept distinct from `discord_schedule_reminder` (a config/scheduling problem, fixed differently than a delivery problem) so one's success can't silently clear the other's still-live error for the same match. Also carries a "Retry" button pointed at the same `retry-reminder` route — since `schedule_match_reminder()` always resets `match_discord_state.reminder_sent_at` before anything else, retrying re-fires delivery immediately when the reminder window has already passed |
| `discord_role_sync` | `player`, or `season`  for a roster-fetch failure | `discord-roles.ts`'s `setGuildMemberRole()` for the per-player case — a real Discord API failure, not just the role sync being unconfigured or the player having no `discord_id`; `season-lifecycle.ts`'s `syncParticipantRoleForRoster()` for the season-level case, when fetching the roster itself fails ahead of the (never-throwing) per-player grant/revoke pass |
| `steam_profile_refresh` | `player` | The `jwt` callback (`authOptions.ts`) failing to write a player's `steam_nickname`/`steam_avatar_url` at sign-in. Sign-in still succeeds, and the player's next one writes again |
| `discord_link` | `player`, or `system` (id `0`) for a config failure | `GET /api/auth/discord/callback` — a genuine failure (bad response from Discord, an unhandled exception, missing `DISCORD_CLIENT_ID`/`SECRET`), not the expected "denied"/"taken" outcomes, which redirect the one affected player but aren't logged |
| `discord_thread_publish` | `season` | `publishWeekThreads()` (`discord-threads.ts`) — the season-level forum channel couldn't be resolved (missing/misnamed/wrong-type `season-{N}` channel, or the guild-channels listing call itself failed), before any per-match thread is attempted |
| `discord_thread_create` | `match` | `publishWeekThreads()` (`discord-threads.ts`) — either a real Discord API failure creating that match's thread, or an idempotency skip (a thread for this match already exists — found by a previously-recorded `match_discord_state.thread_id` if still live, else by exact title match against `listChannelThreads()`'s read of the channel's actual threads, so a thread an admin created by hand is adopted instead of duplicated), recorded the same "needs admin eyes" way as the gauntlet roster-drift case |
| `discord_thread_member_add` | `match` | `addThreadMembers()` (`discord-threads.ts`) — a real Discord API failure explicitly adding one of a newly created thread's rostered, Discord-linked participants as a thread member (mentioning them in the thread's own starter message pings but doesn't reliably add them). Best-effort per participant: one failure doesn't stop the rest, and none of them fail the thread creation itself |
| `discord_thread_close` | `match` | `closeMatchThread()` (`discord-threads.ts`) — a real Discord API failure archiving/locking a match's thread. Fired by `writeMatchScore()` (`matchScore.ts`) itself on every score write (archiving/locking an already-archived thread is a harmless no-op on Discord's side, so there's no need to gate this on a first-time score) — the same call regardless of whether it was reached via `PATCH /api/matches/[id]/score` (human confirm) or `scripts/demo-ingest.ts`'s trusted auto-commit |
| `scrim_announce` | `scrim_night` | `postAnnouncement()` (`discord-scrim-notify.ts`) failing to post a night's announcement — from `notifyScrimNightScheduled()` or the admin's manual post (`POST /api/scrims/[id]/announce`). Carries a "Retry" button pointed at that route |
| `scrim_announcement_edit` | `scrim_night` | `syncScrimNightMessage()` failing to edit the announcement's roster in place. No Retry: the next roster change edits it again (clearing the row), and Dismiss clears it meanwhile |
| `scrim_night_message` | `scrim_night` | The night message failing to post (`notifyScrimNightReminder()`, `notifyScrimNightScheduled()` for a night under an hour out, `syncScrimNightMessage()` for a due night with none, or the manual post) or to edit — including one deleted from the channel by hand. Cleared by the next post or edit; Retry re-posts it through `POST /api/scrims/[id]/announce` |
| `scrim_schedule_reminder` | `scrim_night` | `scheduleScrimNightReminder()` — the `schedule_one_shot_post` RPC errored, or the `cron_secret` Vault secret is missing. Retry posts the night's message by hand, which re-queues the reminder job |
| `scrim_schedule_end_sync` | `scrim_night` | `scheduleScrimNightEndSync()` — the `schedule_one_shot_post` RPC errored, or the `cron_secret` Vault secret is missing. Cleared by the next sync of the night; Retry posts the night's message by hand, which re-queues the job |
| `discord_event_sync` | `season` for a channel/thread/events-listing failure, `match` for a thread's message-history or `scheduled_at` write failure | `syncSeasonScheduledEvents()` (`discord-event-sync.ts`) — a real Discord API failure resolving the forum channel, listing its threads, listing the guild's scheduled events, or reading one match's thread message history; or a Supabase write failure updating a matched match's `scheduled_at`. A match with no thread yet, or a thread with nothing shared in it yet, is not an error |

Each is cleared automatically the next time that same (entity, operation) succeeds —
`tryBuildGauntletShape()` and `trySeedGauntlet()` clear their own on success, `checkGauntletCompletion()`
clears `gauntlet_archive` once both phases are archived — `deleteGauntlet()`
clears `gauntlet_build`/`gauntlet_seed`/`gauntlet_archive` and its own `gauntlet_delete` on a successful reset, a roster change that voids a schedule clears those first three, and the remaining hooks
clear theirs inline once their surrounding
try block completes without error — including `generateSeasonScheduleDraft()`/`confirmSeasonScheduleDraft()`,
which clear `schedule_generate`/`schedule_confirm` on a later successful RPC call.

`getOpsErrors()` in `src/lib/queries/ops.ts` reads every live row, resolving `entity_id` to a display name
(season/match name, or "EHOG Recompute" for `system`). The admin console's Activity feed
(`AdminActivityFeed.tsx`), filtered to the Errored tag, lists all of them, merged with failed background
jobs; Manage → Season
(`SeasonManager.tsx`) shows the same rows filtered to `entity_type = 'season'` in an "Attention Needed"
section above the rest of the view (`OpsErrorList.tsx`, shared by both). Either surface's Dismiss
button clears a row via `DELETE /api/ops-errors/[id]` without waiting for the underlying operation to
succeed on its own.

## Data Ingestion

Match stats come from CS2 demo files, uploaded per match through the site and parsed server-side into basic stats (`player_match_stats`) and advanced sabremetrics (`player_match_sabremetrics`). See [`demo-ingestion.md`](./demo-ingestion.md).

## Maps

League plays on CS2 Wingman community **workshop** maps (not the official active-duty pool). Each map is a row in the `maps` table, and its `image_url` is either a Workshop preview or a file under `public/maps/`. See [`recipes.md`](./recipes.md#recipe-add-a-new-map) to add one.

Map names in the DB are user-typed strings — always compare case-insensitively (`.toLowerCase()`) and use `mapSlug()` from `src/lib/maps.ts` for URL segments.

## Deployment

Vercel auto-detects the Next.js project from the repo root. Set all env vars in Vercel project settings (Production + Preview + Development). See the env var table in the root [`README.md`](../README.md).

`vercel.json` carries three non-default pieces of config:

- **Ignored Build Step** — `ignoreCommand` runs `scripts/vercel-ignore-build.mts`, so a preview builds only for a branch with an open pull request; production always builds. Previews are also built on PR open and deleted on PR close by `.github/workflows/vercel-previews.yml`. Why, and the Function Storage budget this protects: [`vercel.md`](./vercel.md).

- **Cron** — `GET /api/cron/refresh-steam` runs daily at `0 4 * * *` (04:00 UTC) to refresh Steam avatars/nicknames. The route is `CRON_SECRET`-bearer-gated and batches players through the Steam `GetPlayerSummaries` API 100 at a time.
- **Python function** — `api/ehog/recompute.py` is deployed on the `@vercel/python` runtime with `ehog/**` bundled via `includeFiles` and the rest of the repo dropped via `excludeFiles`. It runs the EHOG full recompute after a score is submitted. See [`ehog.md`](./ehog.md).

The 1-hour-out match reminder is scheduled a different way, deliberately not through `vercel.json` —
both writers of `matches.scheduled_at` (`PATCH /api/matches/[id]/schedule` for a human editing it by
hand, and `discord-event-sync.ts`'s `syncMatchScheduledEvent()` for a time sourced from a linked
Discord Scheduled Event), plus the admin "Retry" action on a live `discord_schedule_reminder`/
`discord_notify_reminder` ops-errors row (`POST /api/matches/[id]/schedule/retry-reminder`), call the
shared `scheduleMatchReminder()` helper (`discord-notify.ts`), which calls the
`schedule_match_reminder()` Postgres function (via `pg_cron`/`pg_net`, enabled on the Supabase
project) and records/clears the `discord_schedule_reminder` ops-errors row around it. That function
schedules (or cancels/reschedules) a one-shot `pg_cron` job for the exact minute `scheduled_at - 1h`
falls on, which `pg_net.http_post`s `POST /api/cron/match-reminder` and then unschedules itself —
precise per-match timing instead of a polling window, and no Vercel cron involved (Vercel Cron only
issues `GET`; this is `POST`, invoked ad hoc). The endpoint is `CRON_SECRET`-bearer-gated the same
way `refresh-steam` is, but since a Postgres function can't read Vercel's env vars, the same secret is
also stored in Supabase Vault under the name `cron_secret` — kept in sync with the Vercel
`CRON_SECRET` value by hand; see the README's env var table.

The scrim cron jobs are queued by one generic Postgres function, `schedule_one_shot_post(job_name, path,
body, fire_at)`: it replaces any job of that name, queues a one-shot `pg_cron` job for the exact minute that
`POST`s the route with the `cron_secret` bearer and unschedules itself, and queues nothing for a null or
already-due time (a null cancels the job). `schedule_match_reminder()` is built on it — it adds what is specific
to a match: resetting `match_discord_state.reminder_sent_at`, recording `discord_schedule_reminder` when the Vault
secret is missing, and `POST`ing straight away when the reminder time is already due. The cron routes share
`handleCronPost()` (`src/lib/cron-route.ts`: bearer check, id parse, always 200),
and both Discord notifiers claim `reminder_sent_at` through `claimReminderSent()` (`discord-claim.ts`).

A scrim night's message works the same way: `POST /api/scrims` calls `scheduleScrimNightReminder()`
(`discord-scrim-notify.ts`), which calls `schedule_one_shot_post()` (Postgres) to queue a one-shot `pg_cron` job (`scrim_reminder_<id>`)
that `POST`s `/api/cron/scrim-reminder` at `starts_at - 1h`. A night's start never changes, so
it is scheduled once, and a start already within the hour schedules nothing: the night message is posted
straight away instead of an announcement. After that the message is edited by `syncScrimNightMessage()`
from the scrim routes (signup, check-in, drop-out, end, reopen, discard) and from the score hooks
(`matchzy-log` for a live score, `writeMatchScore()` for the final one). A night that goes idle ends on
the clock with no write to react to, a sync of a night that hasn't ended keeps a one-shot
`schedule_one_shot_post()` job (`scrim_end_<id>`, `scheduleScrimNightEndSync()`) queued for the instant it would end
(`scrimNightEnd()`), recording its fire time in `scrim_night_discord_state.end_sync_at`. A job still pending that fires
no later than the end is left alone, since activity only pushes the end back; the job `POST`s
`/api/cron/scrim-night-sync`, which runs `syncScrimNightMessage()` to turn the message to the final standings
(a plain edit that queues the next job if the night is still on). Pressing End night does the same at once. A failure to schedule, post or edit is logged to the function log
and recorded to `ops_errors` (entity `scrim_night`, one operation per kind: `scrim_announce`,
`scrim_announcement_edit`, `scrim_night_message`, `scrim_schedule_reminder`, `scrim_schedule_end_sync`), each cleared by the next
success of its own kind. An admin can post a night's message by hand — **Post announcement** in the
Attendance admin menu, and the Retry on those rows — through `POST /api/scrims/[id]/announce`
(`postScrimNightMessage()`): it deletes any message on record, posts the announcement (or the night message
once the night is due one), stores the new id, gives back a stuck `reminder_sent_at` claim and re-queues
the reminder and end-sync jobs. That covers a post that failed, a message deleted from the channel, and a duplicate.

### CI

`.github/workflows/ci.yml` gates PRs and pushes to `main`: a `frontend` job (`npm run typecheck && npm run lint && npm test && npm run build`), an `e2e` job (Playwright against a local Supabase stack — see [`e2e.md`](./e2e.md)), and an `ehog` job (the Python↔TS parity test — see [`ehog.md`](./ehog.md)'s "Running" section), each skipped unless its area's paths changed (the `changes` job's path filters in `ci.yml`; `e2e` shares the `frontend` job's). The frontend job needs `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (and `NEXT_PUBLIC_SUPABASE_ANON_KEY`, which the browser bundle reads) as repo secrets — `next build` prerenders static pages that read from Supabase; `e2e` needs no secrets, since it never touches that project. This is separate from `demo-ingest.yml`/`radar-build.yml`, which are `workflow_dispatch`/`repository_dispatch`-triggered ingestion jobs, not PR gates.
