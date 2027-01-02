# Season Lifecycle

How a DGLS season runs from creation to archive: the stages in order, who acts at each one, what
gates it, and which code runs it. This is the process view. The detail lives in the owning docs:
[`architecture.md`](./architecture.md) (routes, their preconditions, schema, season status, the
gauntlet bracket), [`hosting.md`](./hosting.md) (the game server and the result pipeline) and
[`calculations.md`](./calculations.md) (rankings); domain terms are in [`glossary.md`](./glossary.md).

## At a glance

```mermaid
flowchart TD
    create["Create season<br/>UPCOMING"] --> configure["Configure<br/>map pool, buy-in, start date"]
    configure --> signup["Roster signup"]
    signup --> draft["Schedule draft<br/>generate, hand-edit"]
    draft --> confirm{"Confirm<br/>schedule?"}
    confirm -- "a gate fails" --> draft
    confirm -- "season LOCKED" --> schedule["Schedule a match"]
    schedule --> veto["Veto"]
    veto --> play["Server up, match played"]
    play --> review["Result review"]
    review --> commit["Score committed"]
    commit --> last{"Last match<br/>of the phase?"}
    last -- "no" --> schedule
    last -- "regular season done" --> seed["Archive regular season,<br/>seed the gauntlet"]
    seed --> schedule
    last -- "final pod played" --> archive["Archive the gauntlet,<br/>final placements"]
    archive --> feedback["Survey and superlatives<br/>(optional)"]
```

Three things move a season forward without anyone pressing a button: confirming the schedule makes
it `LOCKED` and the first played match `ACTIVE`, every committed score recomputes standings and ratings, and the last score of each phase
starts the next. The status transitions themselves are drawn in
[`architecture.md`](./architecture.md#season-status-lifecycle).

## Setup (`UPCOMING`, `LOCKED`)

| Stage | Who | Gate | Code |
|---|---|---|---|
| Create season | Admin | — | `POST /api/seasons` names it with `nextRegularSeasonName()` |
| Configure | Admin | Schedule not confirmed, for map pool and buy-in | `PATCH /api/seasons/[id]/map-pool`, `/buy-in`, `/start-date`, from the season page's setup admin menu (`SeasonSetupDetails`) |
| Roster signup | A player for themself | Season `UPCOMING` | `POST`/`DELETE /api/seasons/[id]/players`, from `SeasonRosterPanel`'s Join / Leave Season button |
| Lock signups (optional) | Admin | Schedule not confirmed; moves the season between `UPCOMING` and `LOCKED` | `PATCH /api/seasons/[id]/roster-lock`, from the roster header's `AdminMenu`: Lock signups / Reopen signups. |
| Roster edits | Admin | Until the season is over | The same players route, from `SeasonRosterPanel`'s `AdminMenu`s: Remove on each other player's row, Add player… on the roster header. The panel is on the season page until the schedule is confirmed, then on `/admin/seasons/roster/[id]`, linked from the season page. Any roster change [voids the schedule](#roster-changes-void-the-schedule) |
| Schedule draft | Admin | No confirmed schedule; roster of `MIN_SEED_COUNT`–`MAX_SEED_COUNT` | `generateSeasonScheduleDraft()` → `buildRosterSchedule()`, or a Schedule Lab plan through `createSeasonScheduleDraftFromWeeks()` (`stageDraftWeeks()`, with its settings stored as the regular phase's `format_settings`; a staged plan stores its first stage); hand-edits through `saveSeasonScheduleDraft()` |
| Confirm | Admin | Map pool set; `validateDraftIntegrity()` and `validateDraftCompleteness()` (against the season's `schedule_requirement`) pass | `confirmSeasonScheduleDraft()`, then `prepareConfirmedSeason()` → `tryBuildGauntletShape()` |

A new player first registers through Steam sign-in (`POST /api/players/register`), creating a record
or claiming an existing one with an admin-issued link
([`architecture.md`](./architecture.md#auth-system)).

### Roster changes void the schedule

A player added to a season has no matches in its schedule, and a removed player can't play any game
of it, so every roster change goes through `change_season_roster()`, which in one transaction
changes the roster and deletes the draft, the weeks and matches, and the gauntlet. The admin then
generates and confirms a schedule again, which also rebuilds the gauntlet's shape. Once there is a
schedule, the roster panel asks an admin to confirm each change.

In a live season only an admin changes the roster, and the request carries `void_played: true`. The
change deletes played matches too, with their stats, and recomputes ratings without them; the season
returns to `LOCKED`.

The schedule draft stays in its own tables until it is confirmed
([`architecture.md`](./architecture.md#tables), `season_schedule_draft_weeks`):

```mermaid
stateDiagram-v2
    state "No draft" as none
    state "Draft" as draft
    state "Real weeks and matches" as real
    [*] --> none
    none --> draft : generate (generateSeasonScheduleDraft)
    draft --> draft : hand-edit (saveSeasonScheduleDraft) or regenerate
    draft --> none : delete (deleteSeasonScheduleDraft)
    draft --> real : confirm (confirmSeasonScheduleDraft), season is LOCKED
    real --> real : rollback deletes unplayed weeks (rollbackSeasonScheduleDraft)
    draft --> none : roster change (change_season_roster)
    real --> none : roster change
```

The draft routes accept an `UPCOMING` or `LOCKED` season, so a schedule rolled back before any match
is played can be regenerated and confirmed again.

## Regular season (`LOCKED` until the first match, then `ACTIVE`)

| Stage | Who | Gate | Code |
|---|---|---|---|
| Plan the next stage | Admin | Season planned from a staged Lab plan (`format_settings`); the planned stages (`format_stage_weeks`) are the season's weeks, fully scored | `PlanNextStage` → `POST /api/seasons/[id]/schedule/append` → `planNextStage()`, `appendSeasonWeeks()`; settings for the stages not yet planned are edited by `SeasonFormatSettingsForm` → `PATCH /api/seasons/[id]/format-settings` |
| Publish match threads | Admin | Discord configured | `publishWeekThreads()` |
| Schedule a match | Any of the match's 4 players, or an admin | — (`findScheduleCollision()` warns about a clash) | `PATCH /api/matches/[id]/schedule` → `scheduleMatchReminder()`; Discord events sync in through `syncSeasonScheduledEvents()` |
| Veto | A player on the step's faction, or an admin | Match unplayed; players only once it's scheduled and inside the veto window ([`glossary.md`](./glossary.md), Veto) | `PATCH /api/matches/[id]/veto`; `isVetoComplete()` |
| Server up, match played | System; a match player or admin can retry | The shared server is free (`findServerOccupant()`) | `provisionMatchServer()`; MatchZy events feed `live_match_score` ([`hosting.md`](./hosting.md)) |
| Result review | System; a match player or admin confirms or dismisses a staged result | `quarantineDemo()`, then `evaluateAutoCommit()` | `scripts/demo-ingest.ts`; `MatchDemoReviewBlock`; manual upload or entry in `DemoUploadModal` |
| Score committed | System | Veto complete; a played match only by an admin | `writeMatchScore()`, the one write path, which fires every post-score hook ([`hosting.md`](./hosting.md#trusted-auto-commit-138)) |

One match, end to end:

```mermaid
sequenceDiagram
    actor P as Match players
    participant App as DGLS app and database
    participant D as Discord
    participant S as DatHost server (MatchZy)
    participant GH as demo-ingest Action
    P->>App: set a time (PATCH /api/matches/[id]/schedule)
    App-->>D: match reminder
    P->>App: veto steps (PATCH /api/matches/[id]/veto)
    App->>S: provisionMatchServer(): config, map, loadMatch
    App-->>D: server-live post
    P->>S: connect and play
    S->>App: going_live and round_end events (live score)
    S->>App: map_result (POST /api/ingest/matchzy-log)
    App->>GH: dispatch demo-ingest.yml
    App->>S: teardown after a grace period
    GH->>S: pull the demo once GOTV has flushed
    GH->>GH: parse, quarantineDemo(), evaluateAutoCommit()
    alt trusted result
        GH->>App: writeMatchScore()
    else needs review
        GH->>App: stage the result
        P->>App: Confirm (PATCH /api/matches/[id]/score)
    end
    App-->>D: result post, match thread closed
```

## Playoffs (gauntlet)

| Stage | Who | Gate | Code |
|---|---|---|---|
| Change the playoffs settings | Admin | The bracket is not yet seeded | Settings in the admin gauntlet list (`PlayoffsSettingsEditor`); `PUT /api/seasons/[id]/gauntlet` → `tryReplaceGauntletSettings()` |
| Lock in a hand-built bracket | Admin | The bracket is not yet seeded; the draft is complete and places the top seeds (`lockInIssues()`) | The pod editor (`GauntletPodEditor`); `POST /api/seasons/[id]/gauntlet/pods` → `lockInCustomBracket()` |
| Close the regular season | System | Every match in the season played (`isSeasonFullyPlayed()`) | `checkSeasonCompletion()` |
| Seed the gauntlet | System; admin as fallback | An unseeded bracket shape that matches the roster | `trySeedGauntlet()`; the admin fallback is `POST /api/seasons/[id]/gauntlet/seed` |
| Change the gauntlet's pick/ban format | Admin | No gauntlet game played and no gauntlet match server up | **Pick/Ban** on a seeded gauntlet's row in the admin gauntlet list; `PATCH /api/seasons/[id]/gauntlet` → `trySetGauntletVetoFormat()` |
| Repair a seeded bracket | Admin | A confirmed repair; the draft is complete | The pod editor in repair mode; `POST /api/seasons/[id]/gauntlet/pods` with `repair: true` → `saveManualDraft()` |
| Play pods | Players, as regular matches; an admin publishes pod threads | All 4 of a pod's slots filled | `resolveAndPropagate()`, `materializeIfReady()` → `materializePod()` (teams by the settings' pod pairing, `pod-games.ts`); `publishPodThreads()` (one thread per pod) |
| Final placements | System | The final pod and every gauntlet match played | `checkGauntletCompletion()`; `canonicalGauntletRankMap()` orders the podium |

Bracket shapes are in [`architecture.md`](./architecture.md#gauntlet-bracket-scheduling); placement
rules are in [`calculations.md`](./calculations.md#canonical-gauntlet-ranking).

## Wrap-up

The post-season survey and superlatives vote are optional, opened and closed by an admin. Only
players with a played match in either phase of the season can respond
([`architecture.md`](./architecture.md#post-season-survey-and-superlatives)).

## Who can act

Each mutation route checks one access gate ([`architecture.md`](./architecture.md#auth-system)):
`requireAdminAccess()`; `requireMatchAccess()` (an admin or one of the match's 4 players);
`requireSeasonRosterAccess()` (an admin, or a player for themself); `requireSeasonFeedbackAccess()`
and `requireSeasonFeedbackAdmin()`; a bare session for registration and self-service changes; and
`machine-auth.ts` for the game server's calls. Finer rules live inside the routes: the veto route
checks the step's faction, and only an admin can clear a veto step, veto outside the window, or
change a played score.

## Timers

The season has no deadlines or forfeits. These are the timers along the way; the symbol is the
source of truth, and the owning doc has the detail.

| Timer | Value | Defined by | Effect |
|---|---|---|---|
| Veto window | Opens 10 min before `scheduled_at` | `VETO_WINDOW_LEAD_MS` / `isVetoWindowOpen()` (`src/lib/veto.ts`) | Players can't veto earlier; the match page refreshes itself when it opens |
| Scrim night announcement and night message | When the night is scheduled, and 1 hour before its start | `notifyScrimNightScheduled()`, `scheduleScrimNightReminder()` → `schedule_one_shot_post()` (Postgres) | An announcement with the start and the roster (✅ checked in / ✔️ Definite / ❔ Maybe, with counts that are left out at zero), kept up to date, replaced an hour out (the announcement is deleted first) by a message with the same layout whose text above the embed carries the countdown (then underway, then over), then the latest match's live then final score (replaced when the next match's server starts), and the final standings once the night is ended with End night |
| Match reminder | 1 hour before `scheduled_at` | `schedule_match_reminder()` (Postgres) | One Discord reminder per match whose time is set; a time synced from a Discord event reminds only a pod's Game 1 |
| Server clash warning | Under 1 hour apart | `SCHEDULE_COLLISION_WINDOW_MS` | Warning only |
| Pod Game 2 time | Game 1 + 30 min | `POD_GAME_GAP_MS` | Only for a time synced from a Discord event |
| Discord event sync | Every 15 min | `discord-event-sync.yml` | Copies a shared event's time onto the match |
| Teardown grace | 2.5 min | `AUTO_TEARDOWN_DELAY_MS` | Players see the final scoreboard first |
| Demo pull | Waits until 120 s after `map_result`, gives up after 8 min | `FLUSH_FLOOR_MS`, `FETCH_TIMEOUT_MS` | Never parses a half-written demo |
| Stale job | 45 min in flight | `STALE_IN_FLIGHT_MS` | Flagged stale, can be retried |
| Week window | 7 days per week from `start_date` | `weekWindow()` | Decides the current week; not a deadline |
