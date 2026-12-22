# Glossary & Codebase Map

A vocabulary and orientation reference for DGLS — for new contributors and AI agents alike.
The README documents *what* the system does; this doc explains the *terms* and *where things live*
so you don't have to reverse-engineer them from scratch each time. For how a season runs end to end,
see [`season-lifecycle.md`](./season-lifecycle.md).

## League format & domain terms

- **Individual Rotating Mixer** — the league format. Teammates change every week (the round-robin
  schedule pairs every two players as teammates exactly once — `buildSeasonSchedule()`,
  `src/lib/season-schedule.ts`), so match outcomes are partly a function of your draw, not just your
  skill. RWR% and ADR are
  rate-normalized stats that help correct for that when breaking ties in the canonical leaderboard
  sort.
- **ADR (Average Damage per Round)** — the platform's primary individual skill metric; the
  *tertiary* tiebreaker in the canonical leaderboard sort (Wins → RWR% → ADR). Never sort by ADR
  alone — always apply `canonicalSort()` from `src/lib/util.ts`.
- **Wins (match wins)** — `matches_won`; the *primary* sort key in the canonical leaderboard sort —
  a raw win count, not rate-normalized.
- **WR% (Win Rate)** — `wins / games_played`; displayed alongside the win/loss record but not
  itself a key in the canonical leaderboard sort. Stored as `total_wins / total_games` on
  `player_season_leaderboard`.
- **RWR% (Round Win Rate)** — `total_rounds_won / total_rounds_played`; the *secondary* sort key in
  the canonical leaderboard sort. Derived, not stored; see `LeaderboardRow.rwr_percentage` in
  `src/lib/types.ts`.
- **Canonical sort (regular season)** — the standard leaderboard sort order for regular-season and
  career views: **Wins → RWR% → ADR**, all descending. Implemented by `canonicalSort()` in
  `src/lib/util.ts`; see
  [`calculations.md`](./calculations.md#canonical-regular-season-ranking)
  for the full rationale. Not to be confused with the canonical *gauntlet* ranking below.
- **EHOG (rating)** — the DGLS player skill rating, an [OpenSkill](https://github.com/philihp/openskill.js)
  PlackettLuce model mapped onto a 10–100 display scale via a logistic transform. Match-outcome-based
  (win/loss + margin of victory), not individual-stat-based. Updated via full chronological recompute
  after every score submission. See [`ehog.md`](./ehog.md) for the full engine docs.
  Not to be confused with the aspirational *Player Rating* sabremetric composite in
  [`calculations.md`](./calculations.md#player-rating).
- **Seed EHOG** — an admin-configured starting EHOG rating (`players.seed_ehog`) for a known new
  player, used in place of the global new-player default until their first rated match. Set from the
  admin console's Manage → Player view; see [`ehog.md`](./ehog.md#seeding-a-known-players-starting-rating).
- **EHOG win probability** — the pre-match probability one team beats another, derived purely from
  the teams' current OpenSkill state via the library's own `predict_win`/`predictWin` — no trained
  model, outcome-only like the rest of EHOG. See [`ehog.md`](./ehog.md#pre-match-win-probability). The **Win Probability** tool
  (`/tools/win-probability`) shows it for any four players and each 2v2 split.
- **Faction: SHIRTS / SKINS** — the two ad-hoc teams for a given match (CS2 Wingman is 2v2).
  Rosters are reshuffled weekly, hence "rotating mixer."
- **Veto** — the map pick/ban sequence before a match (`shirts_ban`, `shirts_ban2`, `skins_ban1`,
  `skins_ban2`, `shirts_pick`, `skins_pick`, `skins_starting_side` on `Match`). Rendered by
  `VetoSequence.tsx`.
  - **Veto format** — each season names its veto in `seasons.veto_format`, a key of `VETO_FORMATS`
    (`src/lib/veto.ts`). A format lists its steps (the match field, the faction that fills it, and
    whether it is a `ban`, `pick` or `side` — a side step is always SKINS filling `skins_starting_side`), whether the steps go in order (`sequential`) or in any
    order (`open`), and whether the map left over is auto-picked. The veto route, `VetoSequence`,
    `isVetoComplete()`, `isReadyToPlay()` and `sideSelection()` all read the season's format, so a
    change to how matches pick and ban is a new format set on new seasons (plus its name in the
    `seasons_veto_format_check` constraint); seasons already played keep the format they used.
  - **`regular` format** — SHIRTS bans one map (`shirts_ban`), SKINS bans two (`skins_ban1`,
    `skins_ban2`), SHIRTS picks one of the two maps left (`shirts_pick`), and SKINS chooses its
    starting side (`skins_starting_side`, `CT` or `T`). It has no SKINS pick step and doesn't use
    `shirts_ban2`. A new entry must fill the next empty step; either player on that step's faction
    fills it, and may later overwrite their faction's filled step. A map must be in the season's
    `map_pool` and not already used in this veto.
  - **`gauntlet` format** — every gauntlet season's format; see Gauntlet below.
  - **Veto window** — a player can veto only once the match has a `scheduled_at`, and only from 10
    minutes before it (`VETO_WINDOW_LEAD_MS`, `isVetoWindowOpen()` in `src/lib/veto.ts`); an admin can act at any time and is the only one who can clear a step. No
    step changes once the match has a played score. Completing the veto provisions the match server
    ([`hosting.md`](./hosting.md)).
  - **Effective played map** is `shirts_pick ?? skins_pick`, not `skins_pick` alone. When shirts
    made the pick, `shirts_pick` is set and `skins_pick` is `null`; when skins made the pick,
    `shirts_pick` is `null` and `skins_pick` is set. Always resolve with `effectivePickedMap()`
    (`src/lib/veto.ts`) rather than an inline `shirts_pick ?? skins_pick`. `skins_pick` is
    written only when skins picked: it is never written under an auto-pick format such as `gauntlet`
    (the auto-pick always lands in `shirts_pick`), so `skins_pick IS NULL` is neither a format nor a
    "pick/bans incomplete" signal — use the season's `veto_format` and `isVetoComplete()`.
  - **Who picked** is determined by `shirts_pick != null` (shirts picked) vs `shirts_pick == null`
    (skins picked). Do **not** compare `shirts_pick === skins_pick` — they are never equal because
    only one is populated per match.
  - **`GauntletMatch`** (`src/lib/stage-types.ts`, the bracket-display read shape) surfaces only
    `skins_pick`/`shirts_pick`/`skins_starting_side` — never the four ban fields. It is not the same
    struct as the underlying `matches` row, which stores the full gauntlet ban history like any other
    match (see below). Veto aggregations over ban data must be guarded by the match's
    season's `veto_format` or operate on structures that carry all veto fields (`Match`, `MatchWithRoster`, `MapMatchRow`).
- **Gauntlet** — a season format (`is_gauntlet = true`) that runs as a single-elimination bracket
  instead of round-robin weeks. **Gauntlet = playoffs**: there is no separate non-gauntlet "playoff"
  format anywhere in the app. `is_gauntlet` (season) picks the bracket and ranking rule, and a
  gauntlet season is created with `veto_format = 'gauntlet'`, which its playoffs settings' `veto`
  (`PlayoffsSettings`, `src/lib/playoffs-format.ts`) can change while its bracket is unseeded. Every
  match in a gauntlet season is written with `is_playoff_game = true` and a regular season holds
  none, so either flag scopes a read to the playoffs; `materializePod()` (`src/lib/gauntlet-engine.ts`)
  keeps that pairing, not a DB constraint. Code holding a match reads the match's `is_playoff_game`;
  `is_gauntlet` is for code that holds only a season.
  - `weeks` rows represent **bracket rounds**, not calendar weeks
  - **`gauntlet` format** (the default for a gauntlet season) — the 4 rostered players ban 4 maps total from the paired regular season's 5-map
    `map_pool`, into two slots per faction (`shirts_ban`/`shirts_ban2` for SHIRTS,
    `skins_ban1`/`skins_ban2` for SKINS). Either player on a faction may fill or correct either of
    that faction's two slots — there's no turn order or per-player slot assignment, within or between
    factions. `createGauntletSeasonRow()` (`src/lib/gauntlet-engine.ts`) copies the regular season's
    `map_pool` onto the gauntlet season row at creation, but a gauntlet season predating that copy can
    still have its own `map_pool` sitting `null` — so any code needing the pool for a gauntlet match
    resolves it via `getSeasonMapPool()` (`src/lib/queries/seasons.ts`) rather than trusting the
    gauntlet row's own column, as `getMatch()` (`src/lib/queries/match.ts`), the veto route, and
    `getAdminMatches()` do. Once
    all 4 slots are filled, the one map neither side banned is auto-picked into `shirts_pick`
    (`vetoAutoPick()`, written by `setAutoPick()` in `src/lib/match-day.ts`).
  - **No side pick** — the `gauntlet` format has no side step, so the veto route rejects
    `skins_starting_side` as an invalid field for the match. Instead the server plays a knife round
    (`matchzy_knife_enabled_default true` in the golden config) and its winner picks their starting
    side: `mapSides()` (`src/lib/matchzy.ts`) sends `["knife"]` for a match that `playsKnifeRound()`.
    Demo ingestion infers which side was actually played from the first live round — see
    [`demo-ingestion.md`](./demo-ingestion.md#starting-side-inference) — and scoring the match stores
    it in `skins_starting_side`.
  - **All gauntlet matches are stored with `is_playoff_game = true`**, so the regular
    `player_season_leaderboard` view excludes them entirely — gauntlet stats must be computed
    directly from `player_match_stats` (`getGauntletStats`, `getGauntletSeasonLeaderboard`,
    `getGauntletRounds`)
  - **Pod scheduling** — a pod's two games share the same 4 players, so they're always played
    sequentially, never concurrently. Each game's `scheduled_at` is independently editable via
    `PATCH /api/matches/[id]/schedule`; a synced Discord Scheduled Event drives Game 1's thread and
    derives Game 2's time 30 minutes later automatically, but a human edit never pairs the two. See
    [`architecture.md`](./architecture.md#gauntlet-bracket-scheduling)'s "Pod scheduling" for the full
    mechanics.
  - **Canonical gauntlet ranking** — the official finish order for a completed gauntlet; see
    [`calculations.md`](./calculations.md#canonical-gauntlet-ranking) for the
    full placement rules. Implemented by `canonicalGauntletRankMap()` in `src/lib/gauntlet-ranking.ts`
    — pass the result as `canonicalRanking` to `LeaderboardTable`. Returns an empty map while the
    gauntlet is in progress.
- **Starting side** — `matches.skins_starting_side` (`CT`/`T`) is the side SKINS actually started on,
  for every kind of match; `null` only means it isn't known yet. How the sides were decided isn't
  stored: `sideSelection()` (`src/lib/side-selection.ts`) works it out from the season's veto format
  or the scrim lobby's choice — `pick` (the format has a `side` step, and that step's faction picks
  the side in the veto: SKINS in the `regular` format), `knife` (a format with no side step, such as
  `gauntlet`, or a scrim whose lobby chose a knife round) or `preset` (a scrim lobby's set or random
  side). A picked side is stored by the veto route and a preset one by
  `applyScrimSideChoice()` as the match starts; `writeMatchScore()` stores the side the scored
  `round_history` shows (`skinsSideFromRoundHistory()`) with every score, which is how a knife round's
  side is known (a demo parse anchors on a picked or preset side, so that side is unchanged). Anything that depends on how the sides
  were decided — the server's `map_sides`, whether a replay includes the knife round, demo
  auto-commit's `sideTrusted`, and the "side chosen" stats (`chosenSide()`, which counts only a
  `pick`) — goes through `sideSelection()`, so changing how a kind of match picks its sides is a
  change there alone. Anything that only needs the side played reads the column.
- **Regular ↔ gauntlet pairing** — each regular season has a companion gauntlet season (playoffs),
  matched **by name, not ID** (e.g. "Season 5" ↔ "Season 5 Gauntlet"). Always go through
  `findPairedSeason()` / `buildRegularToGauntletMap()` in `src/lib/util.ts` (on a duplicate season
  number the lowest id wins), or the
  `getLinkedGauntlet()` / `getLinkedRegularSeason()` query helpers — never assume adjacent IDs.
- **Post-season survey / superlatives** — two per-regular-season feedback forms an admin opens after
  a season. The survey is custom questions followed by core ones (length of games/season/playoffs,
  buy-in, map pool size/quality, league overall, interest in returning, comments); superlatives are
  admin-chosen awards ("Best Teammate") each voted on by the players, with any player who played the
  season nominable. Only players who played (a played match in the season or its paired gauntlet)
  may respond, once each, editable while open; results are anonymous. They appear as Survey and
  Superlatives tabs on the season page (superlative results are public once voting closes). See
  [`architecture.md`](./architecture.md#post-season-survey-and-superlatives).
- **Pod** — the atomic unit of a gauntlet bracket: 4 players, 2 games, two distinct partner
  pairings (guaranteeing exactly one 2-0 and one 0-2 regardless of results). A pod's
  `advance_rule` is `single` (only the 2-0 survives) or `wildcard` (only the 0-2 is eliminated).
  The playoffs settings' pod pairing (`seed-advantage` or `balanced`, `src/lib/pod-games.ts`)
  decides which two splits it plays.
  Planned from the playoffs settings (`buildPlayoffsBracket()`, `src/lib/playoffs-format.ts`; the
  standard gauntlet is `buildGauntletBracket(N)` in `src/lib/gauntlet-bracket.ts`), or hand-built
  in the pod editor and locked in whole (`lockInCustomBracket()`, `src/lib/gauntlet-draft.ts`'s
  `lockInIssues()`: the top Q seeds qualify), and stored as a real FK graph in `gauntlet_pods`/`gauntlet_pod_slots`; materialized into playable
  `matches` rows by `src/lib/gauntlet-engine.ts` as the bracket progresses. See
  [`architecture.md`](./architecture.md#gauntlet-bracket-scheduling).
- **Week / Round / Group** — the linkable stages under a season. A regular-season **week** (`weeks` row) holds independent 2v2 matches and *is* the group; a gauntlet **round** (stored as a `weeks` row on the gauntlet season, but identified by its round number) holds **groups**, which are pods. Each has its own page (`/seasons/[id]/weeks/[weekId]`, `/rounds/[round]`, `/groups/[podId]`) with a scorecard and prev/next navigation; see [`architecture.md`](./architecture.md#week-round-and-group-pages) and [`calculations.md`](./calculations.md#group-scorecards).
- **Gauntlet seeding projection** — the gold-bye/red-drop row tint on a regular season's own
  `LeaderboardTable`, never shown on a gauntlet season's own leaderboard (which gets a podium once
  complete instead — `GauntletStandings`). Computed by `SeasonTabView.tsx` and passed as the
  `gauntletSeeding` prop to `LeaderboardTable`; see
  [`calculations.md`](./calculations.md#gauntlet-seeding-projection) for the two sources it prefers
  between (a real materialized bracket vs. a live "if the season ended today" preview) and why.
  Distinct from the canonical gauntlet ranking below, which only ever describes a *completed*
  gauntlet.
- **H2H (Head-to-Head)** — cross-player comparison, aggregated by `computeH2H()` (`src/lib/h2h.ts`,
  the shared aggregation core) from a set of played matches. Two distinct shapes live inside its
  `H2HData` result:
  - **Duos** (`DuoStats`) — performance when two players are *teammates* (same faction)
  - **Rivals** (`H2HStats`) — performance when two players are *opponents* (different factions)
  Rendered by `H2HMatrix.tsx` (overview grid) and `MatchupDetail.tsx` (drill-down for a pair —
  `DuoDetail`/`RivalDetail`, shared by the Statistics H2H tab, a player's Matchups tab, and a
  match's pre-match Scouting Report). Each non-`minimal` drill-down includes **Map Intel**: a
  per-pair, per-map record (`DuoStats.mapBreakdown` / `H2HStats.mapBreakdown`) aggregated directly
  from that pair's own match history — not from either player's individual career map stats. A
  played match's own H2H tab (below) is a different, single-match concept and doesn't use any of
  this machinery.
- **Match H2H tab / duel** — a played match's own 4 shirts-vs-skins duels, rendered by
  `MatchH2H.tsx` and computed by `computeMatchDuels()` (`src/lib/queries/duels.ts`) straight from
  that match's parsed killfeed and damage log (`match_kills` → `getMatchKills()`, `kills.ts`;
  `match_damage_events` → `getMatchDamageEvents()`, `damage.ts`) — literally how many times each
  pair killed each other, with how much damage and which weapon categories, in this one match, not
  a `computeH2H()`-style career rivalry score. Replaces the Scouting Report tab once the match is
  played, and only once a demo's been parsed into kills (`matchKills.length > 0` — see
  `MatchTabView.tsx`); a played match with no parsed demo shows neither tab.
- **Blended score** (H2H rankings) — how the "Best Friends"/"Closest Rivals" cards
  (`H2HSection.tsx`) and the home page's Top duos / Hottest Rivalries rank pairs (both through
  `rankDuos()`/`rankRivals()`), and how the `H2HMatrix` colors its cells. Shared via
  `duoBlendedScorer`/`rivalBlendedScorer` in `src/lib/h2h-ratings.ts`.
  Each term lives on its own scale — raw counts can run into the dozens, rates top out at 100,
  differences shrink toward 0 as a rivalry gets closer, and performance terms can be negative. To
  combine them into one weighted sum, each term is turned into a 0–1 fraction (of the best value
  any eligible pair posted, or of a fixed full-marks value for the odds, lift and upset terms)
  before its weight is applied, and the sum is divided by the best pair's so the top pair reads
  100. Games together and meetings are terms in their own right; thin samples are shrunk toward
  zero. Formulas and weights: "Narrative Metrics" in [`calculations.md`](./calculations.md).
- **My Stats** — the home page's panel for the signed-in player: EHOG, career W-L, KDA (kills +
  assists per death, unlike the stat tables' K/D) and ADR, Next Match, **Best friend** (their
  highest-rated partner), **Worst nightmare** (the opponent they've lost to most) and Match history. Career-scoped, not season-scoped. Definitions in
  [`calculations.md`](./calculations.md#home-page). Signed out, the panel is a blurred placeholder
  with a Login prompt.
- **Top duos / Hottest Rivalries** — the home page's top-three career pairs by Blended score (rating, W-L
  and wins above the odds for a duo; matches won and upset wins on each side for a rivalry), the title linking to the Statistics
  H2H tab and each row to that pair's H2H matchup (`/statistics?tab=h2h&a=…&b=…`, `&type=opponent` for a
  rivalry — the `a`/`b`/`type` params `useH2HPairUrlState()` reads; `h2hPairHref()` and the hook
  share their names and default in `src/lib/h2hPairParams.ts`).
- **Form** — a player's last five results in the standings' season, newest first, as `W`/`L` (the
  home standings column). Not the same as the player page's **Last 5**, which spans every season.
- **Scouting report** — pre-match prep view (`getMatchScoutingData()` → `ScoutingReport.tsx`)
  showing each upcoming player's recent form/history before a match is played. Only shown for an
  unplayed match — see **Match H2H tab** above for what a match's own tab shows once it's played.
- **Fixed-length format** — the alternative to the round-robin schedule: the season length is chosen,
  and `buildFormatPlan()` (`src/lib/season-format.ts`) covers as much of the league as it allows,
  with every player getting the same number of games. Tried out in the **Schedule Lab**
  (`/tools/schedule-lab`), which generates and compares plans without saving anything. See
  [`architecture.md`](./architecture.md#schedule-lab-fixed-length-season-formats).
  - **Division** — a drafted slice of the roster, at least 4 players, whose games stay inside it.
    The draft values players (EHOG, a season's or career win rate, or random) and deals them as a
    snake, straight, in tiers (skill divisions, sizes configurable), or balanced (closest division
    averages). A season can run in **stages**: a run of weeks with one division assignment, where each
    stage after the first re-drafts either by the season's win rate so far in the same order — with
    tiers, that is promotion and relegation — or picks the split with the most new pairings.
  - **Group week** — instead of about one match a week, each player is in about one group: four
    players playing two games back to back with two different team splits.
    When a division doesn't divide by 4, some weeks give the leftover players a bye and others
    seat a few players in a second group, so everyone's total stays equal. A gauntlet pod's shape,
    with no advancement attached.
- **Tools** — the `/tools` section: open sandbox pages anyone can use, with no sign-in and no side
  effects (each only reads league data and computes in the browser), listed in `TOOLS`
  (`src/lib/tools.ts`). Operational pages that act on real systems stay outside it.
- **Gauntlet Preview** — the `/tools/gauntlet-preview` tool: pick a qualifier count (optionally a
  regular season's standings for named seeds) and see the bracket and per-seed outcome (bye, plays in,
  won't qualify) before any season gets there. A thin layer over `buildGauntletBracket()` and
  `projectGauntletSeeding()` — see [`architecture.md`](./architecture.md#gauntlet-bracket-scheduling).
- **Scrim night** — a practice night outside league competition, at whatever date and time a player
  picks. A night exists once someone signs up for it — the first signup starts it — and is removed
  when everyone drops out before it has any matches. Players sign up as **definite** or **maybe**, so
  everyone can judge attendance ahead of time, and can switch or drop out right up until it ends. A
  night has no fixed length: it ends when a player or admin presses **End night**, or once it has
  been **idle** for an hour — no match started or scored. A
  night that is over can be **reopened** within 12 hours of its start, while no other night holds
  the server. A match already made can always be started and scored.
  See `/scrims` and [`architecture.md`](./architecture.md) (Database, `scrim_nights`). A **scrim
  match** is a `matches` row tied to a scrim night instead of a week; its stats never count toward
  league figures (see `matches` in architecture.md). Each night has its own page (`/scrims/[id]`)
  with its signups, the lobby, the night's matches and its leaderboard.
- **Bye** — a player who sits out a given week (`week_byes`); odd-numbered rosters mean
  someone rotates out each week.
- **Played match** — a match with a `final_score`. Unplayed matches are stored with a `null` score
  (schedules and gauntlet pods create them unscored), and `writeMatchScore()` refuses a 0-0 result.
  Gate on `isPlayedScore()` from `src/lib/util.ts`, which the `player_season_leaderboard` view and
  `rollback_season_schedule_draft()` mirror.
- **Career stats** — aggregated across seasons, always subject to the same `useSeasonFilter()`
  rules (`includeRegular` / `includeGauntlet` / `selectedSeason` / career) as every other view.
  A selected season covers the other half of its regular+gauntlet pair as well; per-row filters use
  `useSeasonFilter()`'s `inSelection` (`seasonSelectionPredicate()` in `src/lib/util.ts`). See `getCareerLeaderboard()` and
  `CareerStatsView.tsx` — don't build a one-off filter.
- **Trusted auto-commit predicate** — `evaluateAutoCommit()` (`src/lib/demo/autoCommit.ts`)
  decides whether a parsed demo's score writes to the match automatically, skipping the human
  Confirm step. On by default; `AUTO_COMMIT_ENABLED=false` is the manual override. See
  [`hosting.md`](./hosting.md#trusted-auto-commit-138).
- **`map_result`** — MatchZy's own end-of-map webhook event, POSTed to `matchzy_remote_log_url` and
  captured at `mapResultKey`; the independent cross-check the auto-commit predicate corroborates the
  demo-derived score against.

## Where things live (file map)

| Concern | File(s) |
|---|---|
| All Supabase data-fetching | `src/lib/queries/` — split by domain behind a barrel `index.ts` (grep for `export async function get…`); see `docs/recipes.md`'s query-helper recipe |
| Shared types matching DB shape | `src/lib/types.ts` |
| Cross-cutting helpers (score parsing, season pairing, tab styles, formatting) | `src/lib/util.ts` |
| H2H (duo/rival) aggregation core | `src/lib/h2h.ts` |
| Player per-match stat aggregation (career/season/per-map) | `src/lib/player-stats.ts` |
| Canonical gauntlet finish-order ranking | `src/lib/gauntlet-ranking.ts` |
| Per-group scorecard rollup + ranking rules (shared by the gauntlet rank map and the week/round/group pages) | `src/lib/group-scorecard.ts` |
| Week / round / group page data shaping, season-standings movement | `src/lib/stage-views.ts`, `src/lib/season-standings.ts`, `src/lib/queries/groups.ts`; their shared row shapes (`WeekWithMatches`, `GauntletRound`, `BracketPod`, …) in `src/lib/stage-types.ts` |
| Breadcrumb trails and week/round/group URLs | `src/lib/crumbs.ts` |
| Map name → image/slug lookups | `src/lib/maps.ts` |
| Season filter state (career/season/regular/gauntlet) | `src/components/SeasonFilter.tsx` |
| Home page data (Upcoming Games / To Be Scheduled, standings season, My Stats) | `src/lib/queries/home.ts` — `getHomeGames()` (over `getUpcomingGames()` in `queries/schedule.ts` for a regular season, anchored on `findCurrentWeek()`; `getUpcomingGauntletGames()` in `queries/gauntlet.ts` for a gauntlet, which has no weekly structure so every unscheduled bracket match qualifies), `resolveHomeSeasons()` (`queries/seasons.ts`, the one rule for the current season), `getMyStats()` (`queries/myStats.ts`); Form from `getSeasonForm()` (`queries/leaderboard.ts`) and position change from `rankChangesSinceLastWeek()` (`season-standings.ts`, over `getSeasonSchedule()`); pair rankings from `rankDuos()`/`rankRivals()`/`bestFriendOf()`/`worstNightmareOf()` (`queries/h2h.ts`) |
| Home page panels | `src/app/page.tsx` composing `src/components/UpcomingGamesPanel.tsx`, `HomeStandingsPanel.tsx`, `MyStatsPanel.tsx` (+ `MyStatsLockedPanel`), `TopPairsPanels.tsx` (rows from `H2HRows.tsx`, shared with `H2HSection`) and `NextMatchLink.tsx` (shared with the player page) |
| Veto sequence rendering | `src/components/VetoSequence.tsx` |
| How starting sides are decided; the side SKINS started on | `src/lib/side-selection.ts` |
| H2H overview grid / drill-down | `src/components/H2HMatrix.tsx`, `src/components/MatchupDetail.tsx` |
| Pre-match prep view | `src/components/ScoutingReport.tsx` |
| Played match's own H2H tab | `src/components/MatchH2H.tsx` |
| Gauntlet bracket rendering | `src/components/GauntletRoundsList.tsx`, `src/components/GauntletStandings.tsx` |
| Fixed-length season planner + Schedule Lab | `src/lib/season-format.ts`, `src/lib/queries/schedule-lab.ts`, `src/components/ScheduleLabView.tsx`, `src/app/tools/schedule-lab/` |
| Win Probability tool (any-four-players 2v2 odds, best split) | `src/lib/win-probability.ts`, `src/lib/queries/win-probability.ts`, `src/components/WinProbabilityCalculator.tsx`, `src/app/tools/win-probability/` |
| Gauntlet Preview tool | `src/lib/gauntlet-preview.ts`, `src/lib/queries/gauntlet-preview.ts`, `src/components/GauntletPreviewView.tsx`, `src/app/tools/gauntlet-preview/` |
| Tools section (open sandbox pages) | `src/lib/tools.ts` (`TOOLS` registry, links, breadcrumbs), `src/app/tools/` |
| Gauntlet bracket generation + advancement engine | `src/lib/playoffs-format.ts`, `src/components/PlayoffsSettingsEditor.tsx`, `src/lib/gauntlet-bracket.ts`, `src/lib/gauntlet-engine.ts`, `src/lib/pod-games.ts`, `src/lib/gauntlet-draft.ts` + `src/components/GauntletPodEditor.tsx` (the pod editor) |
| Post-season survey + superlatives vote (core questions, validation, tallying; reads; access gate; player pages; admin page) | `src/lib/survey.ts` (survey questions, validation, summary), `src/lib/superlatives.ts` (superlatives validation, tally), `src/lib/survey-writes.ts` / `src/lib/superlative-writes.ts` (the admin edit writes: `createSurvey()`, `replaceSurveyQuestions()`, `addSuperlative()`, `removeSuperlative()`, `renameSuperlative()`, `reorderSuperlatives()`), `src/lib/feedback-rules.ts` (`isFeedbackLocked()`, `Validated`), `src/lib/queries/feedback.ts` (+ `getSeasonPlayedPlayers()` in `queries/seasons.ts`), `src/lib/feedback-access.ts`, `src/lib/feedback-lifecycle.ts` (shared open/close, reset and answer-save handlers; the lock rule is `isFeedbackLocked()` in `feedback-rules.ts`), `src/app/api/seasons/[id]/survey/`, `src/app/api/seasons/[id]/superlatives/`, `src/app/admin/seasons/survey/[id]/`, `src/app/admin/seasons/superlatives/[id]/` (via `resolveFeedbackAdminSeason()`, `src/lib/feedback-page.ts`), `src/components/feedbackTabs.tsx` (season-page tab bodies), `src/components/Survey*.tsx` / `Superlative*.tsx` / `SeasonFeedbackTabs.tsx` / `Feedback*.tsx` (banner, player editor, admin controls, form frame, reset control) / `RemoveXButton.tsx` |
| Scrim nights (timing, reads, writes, access gate, page) | `src/lib/scrim-schedule.ts` (pure: start, idle end, reopen and check-in timing, input parsing), `src/lib/queries/scrims.ts` (`getUpcomingScrimNights()`, `getScrimNight()`), `src/lib/scrim-nights.ts` (writes), `src/lib/scrim-signup-access.ts`, `src/app/api/scrims/`, `src/lib/scrim-matchmaking.ts` (`pickNextScrimMatch()`), `src/lib/scrim-matches.ts` (lobby rules + match writes), `src/lib/scrim-match-access.ts`, `src/app/scrims/page.tsx`, `src/app/scrims/[id]/page.tsx` (a night: what it shows for a viewer and its tab order from `src/lib/scrim-night-page.ts`, with `src/components/ScrimRoundsGenerator.tsx` reusing `ScheduleLabView` to generate rounds), `src/app/scrims/matches/[id]/page.tsx` (a scrim match, with `src/lib/match-page-data.ts` and `src/components/MatchBackdrop.tsx` shared with the league match page), `src/components/ScrimNightPanel.tsx` / `ScrimNightStatusBar.tsx` / `ScrimNightRoster.tsx` / `ScrimCommitmentButtons.tsx` / `ScrimLobbyPanel.tsx` / `ScrimNightResults.tsx` (with `ScrimPendingMatchActions.tsx`) / `ScrimNightTabs.tsx` / `ScrimNightH2H.tsx` / `ScrimNightStats.tsx` (data: `src/lib/queries/scrimStats.ts`) / `ScrimPastNights.tsx` / `ScrimCalendar.tsx` (with `src/lib/calendar-month.ts`) / `ScrimSeats.tsx` (seats shared with the home page's Upcoming panel and its `UpcomingWeekStrip.tsx`; counts and fill from `src/lib/scrim-seats.ts`) / `StartScrimNightForm.tsx` |
| Scrim night Discord announcements (announcement, then one night message edited in place: roster, latest match score, final standings) | `src/lib/discord-scrim-notify.ts`, `src/lib/discord-webhook.ts` (webhook primitives shared with `discord-notify.ts`), `src/app/api/cron/scrim-reminder/route.ts`, `scrim_night_discord_state` |
| Career vs per-season stat views | `src/components/CareerStatsView.tsx`, `src/components/SeasonTabView.tsx`, `src/components/CombinedSeasonTabView.tsx` |
| Pages (routes) | `src/app/**` — see the route table in [`architecture.md`](./architecture.md) |
| Discord account linking (OAuth2 → `players.discord_id`) | `src/lib/discordLinkState.ts`, `src/lib/discord-link.ts`, `src/lib/player-identity.ts` (`linkDiscordId()`/`unlinkDiscordId()`), `src/app/api/auth/discord/`, `src/components/DiscordLinkButton.tsx` |
| Discord `#announcements` webhook alerts (matches and scrim nights) | `src/lib/discord-notify.ts` |
| Discord `@Participants` role sync | `src/lib/discord-roles.ts`, hooked from `src/app/api/seasons/[id]/players/route.ts` (POST/DELETE) and `src/lib/season-lifecycle.ts` (`activateSeason()`/`checkSeasonCompletion()`/`checkGauntletCompletion()`) |
| Discord name-color roles (per-player cosmetic role, `players.discord_name_role_id`) | `src/lib/discord-roles.ts` (`createNameRole()`/`renameNameRole()`/`deleteNameRole()`/`setDiscordRoleColor()`/`backfillNameRoles()`), hooked from the link/unlink/rename routes (`src/app/api/auth/discord/callback/`, `src/app/api/players/[id]/`, `src/app/api/players/me/discord/`, `src/app/api/players/me/name/`), `scripts/backfill-discord-name-roles.ts` / `POST /api/admin/discord/backfill-name-roles` |
| Discord slash commands (`/leaderboard`, `/scheduled`, `/player`, `/name-color`) | `src/lib/discordInteractions.ts` (Ed25519 verification, response shapes), `src/lib/discord-commands.ts` (handlers), `src/app/api/discord/interactions/route.ts`, `scripts/register-discord-commands.ts` (registers the command *definitions*, separate from serving them) |
| Discord weekly match-thread publish (`season-{N}` forum channel, `match_discord_state.thread_id`) | `src/lib/discord-threads.ts` (`publishWeekThreads()`), `src/app/api/seasons/[id]/discord-threads/route.ts`, `src/components/DiscordThreadPublisher.tsx` (admin console → Manage → Season) |
| Discord match-thread close on score report | `src/lib/discord-threads.ts` (`closeMatchThread()`), hooked alongside `notifyMatchScoreReported()` from inside `writeMatchScore()` (`src/lib/matchScore.ts`) itself, so both the interactive `PATCH /api/matches/[id]/score` route (human confirm) and `scripts/demo-ingest.ts`'s trusted auto-commit get them for free |
| Discord scheduled-event time sync-back (earliest *live* event-share link found in a match's own thread, checkpointed via `match_discord_state.event_id`/`message_checkpoint` so a thread is fully re-read only the first time, or again if its cached event later goes stale) | `src/lib/discord-event-sync.ts` (`syncSeasonScheduledEvents()`, `scanThreadHistory()`, `scanThreadSince()`), `scripts/discord-event-sync.ts`, `.github/workflows/discord-event-sync.yml` (cron) |

## Conventions to know before reading the query layer

- **`player_season_leaderboard` is the source of truth for aggregates** — `total_assists` and
  `total_rounds_won` are the two fields *missing* from it; `getSeasonBaseData()`
  (`src/lib/queries/leaderboard.ts`) patches those in from `player_match_stats`.
- **Map names are user-typed strings** — always `.toLowerCase()` before comparing; use
  `mapSlug()` from `src/lib/maps.ts` for URL segments.
- **`id` for routing/queries/props, `name` for display only** — don't key off display names.
- Most `get*` functions in `src/lib/queries/` return fully-shaped view-model objects (joins already
  done) — components should not need to re-derive joins that already exist there. If you find
  yourself writing one, it probably belongs in `src/lib/queries/` or `util.ts` instead (see
  `CLAUDE.md`).

---
*Keep this in sync as the schema/components evolve — a stale glossary is worse than none. If you
add a new domain concept (new season format, new stat type, new cross-cutting filter), add it here.*
