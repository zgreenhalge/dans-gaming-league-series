# Demo Ingestion

How an uploaded CS2 `.dem` file becomes match and sabremetric stats. The formulas the parser feeds
are defined in [`calculations.md`](./calculations.md); the storage/route surface is summarized
in [`architecture.md`](./architecture.md). For external/community knowledge about the underlying
parsing library and the CS2 demo format itself, see
[`demo-parsing-reference.md`](./demo-parsing-reference.md).

## Pipeline

1. **Upload URL** — `POST /api/matches/[id]/demo/upload-url` mints a presigned **Cloudflare R2**
   PUT URL (via `getSignedUrl` over the S3-compatible client in `src/lib/r2.ts`). The object key is
   deterministic per match: `demoKey(matchId)` → `<matchId>/game.dem`. The caller must be in the
   match or an admin.
2. **Client upload** — the browser (`DemoUploadModal.tsx`, opened from `MatchTabView.tsx`) PUTs the
   `.dem` straight to R2 with the presigned URL. The file never passes through the Next.js server.
3. **Parse** — which route runs the two parsers (`parseDemoFile()`/`parseDemoSabremetrics()`, or
   their segment-combining counterparts for a multi-segment upload — see "Multi-segment demos" below)
   depends on whether the match already has a confirmed score:
   - **No score yet** — the modal calls `POST /api/matches/[id]/demo/dispatch` to re-dispatch
     `demo-ingest.yml`, the same Action an automated DatHost pull uses (see "Ingesting via the
     demo-ingest Action" below). No size ceiling; a clean, corroborated parse auto-commits with no
     review step, and anything else stages a result on the match page's in-match review block
     (`MatchDemoReviewBlock.tsx`) instead.
   - **Already played** — the modal instead calls `POST /api/matches/[id]/demo/parse`, which fetches
     the object back from R2, decompresses if needed, runs both parsers synchronously, and returns
     the merged result for an **editable preview** — a hand correction to one player's stats matters
     more here than the Action's lack of a size ceiling. The route does **not** write to the DB; the
     reviewed stats are persisted through the score-submission endpoint (`PATCH /api/matches/[id]/score`),
     which writes basics to `player_match_stats` and upserts the sabremetric rows into
     `player_match_sabremetrics` (keyed by `player_match_stats_id`).

   Either path clears `live_match_score` for the match (`clearLiveScoreBestEffort()`,
   `src/lib/demo/liveScore.ts`) as soon as the demo is confirmed present in R2 — before either parser
   runs. A demo present in R2 is proof the match is over even if it's a partial/corrupt recording
   salvaged after a server issue and fails to parse, so the site-wide "Live" ticker stops showing the
   match regardless of whether parsing (or scoring) ever succeeds.

Both parsers take the same inputs: the demo buffer, the resolved **roster**, `skins_starting_side`,
and the season's `target_win_rounds`. The roster (which Steam player maps to which DGLS player and
faction) is resolved server-side before parsing — see `parsers/rosterResolver.ts` (exact steam-id →
name → elimination fallback).

**Reading the demo's own players.** `readDemoPlayers()` (`rosterResolver.ts`) always
cross-references demoparser2's `parsePlayerInfo()` against a direct per-tick `name`/`steamid` read
across every `round_end` tick, not just when `parsePlayerInfo()` comes back totally empty —
`parsePlayerInfo()` reads a player-info string table that can end up empty, or short by one or more
players, on a short demo segment (e.g. one resumed mid-match after a server restart), even though
the same steamid/name is readily available on every player entity at any tick, the same per-tick
read every other collector in this codebase already relies on. `parsePlayerInfo()`'s name wins when
both sources agree on a steamid; the per-tick read only fills in steamids it alone found.

**Spectators aren't players.** The same per-tick read samples `team_num` (2 = T, 3 = CT, 1 =
spectator, 0 = unassigned). A steamid sampled at least once but never on T or CT is dropped
(`excludeNonPlayers()`), so a spectator in the recording is never a roster candidate: it can't make
`resolveRoster()` throw "Could not match … demo player(s)", and it can't be matched to a missing
rostered player by elimination. A steamid with no usable `team_num` sample is kept, since nothing
says it wasn't playing. Spectators therefore don't appear in `resolvedPlayerIds`, stats, or any
fact table.

**Learning steam ids on confirm.** When a demo player is matched by the elimination fallback,
`rosterResolver.ts` emits a warning (`eliminationWarning()`) carrying the demo steam id + the roster
player it was matched to. The confirm forwards parser `warnings` to `PATCH /score`, which — **for an
admin confirm only**, and **only when exactly one** player was inferred — parses that warning and
writes the steam id/nickname onto the player (`applyEliminationSteamIds`), so future parses resolve
them by exact id. Guards: admin-gated (the warnings are client-supplied), single-elimination only,
and it skips if that steam id already belongs to another player. Best-effort — never blocks the score.

`skins_starting_side` is **optional**. A match whose sides a knife round decides
(`playsKnifeRound()` in `src/lib/side-selection.ts`) is parsed with none — `getReplayInputs()` passes
`null` for it even once a side is stored — so the parser infers it from the demo every time (see
"Starting-side inference" below), and those matches self-derive a score and stats with no manual
entry. `writeMatchScore()` stores the side the scored `round_history` shows
(`skinsSideFromRoundHistory()`) with the score, so a scored match's side is read from the column like
any other, and a corrected score corrects it.

## Ingesting via the demo-ingest Action

`scripts/demo-ingest.ts`, run by `.github/workflows/demo-ingest.yml`, is the one parse path for a
match with no confirmed score yet, dispatched via `POST /api/matches/[id]/demo/dispatch` whether the
demo arrived through an automated DatHost pull (`POST /api/ingest/matchzy-log`'s `map_result` handler)
or a manual browser upload (`DemoUploadModal`'s first-time upload, once the file is in R2). No size
ceiling — heavy parsing runs in the Action, not a Vercel function (see
[`github-actions.md`](./github-actions.md)). It reads the demo from R2 if it's already there (a
manual upload, or a manifest for a multi-segment one — see "Multi-segment demos" below) and otherwise
pulls it from DatHost, then quarantines and evaluates the auto-commit predicate
(`evaluateAutoCommit()`, `src/lib/demo/autoCommit.ts`): a clean parse that's quarantine-clean, warning-
free, side-trusted, and corroborated by MatchZy's own `map_result` writes the score
(`writeMatchScore()`) with no human step at all. Anything else — quarantined, an unresolved starting
side, a mismatch against `map_result` — stages the parsed result at `demoResultKey(matchId)` (R2,
gzipped JSON) for the in-match review block (`MatchDemoReviewBlock.tsx`) to confirm or dismiss.
Confirming writes the same `PATCH /api/matches/[id]/score` a hand-entered score does. The block
reads the staged result through `GET /api/matches/[id]/demo/result`, which answers 500 when its job
status, match or R2 read fails, so a broken read never passes for "nothing staged". The block then
shows that error with a retry in place of hiding.

Demos are kept in R2 indefinitely (`demoKey(matchId)` is never deleted), so an already-scored match
can be reparsed at any time — most commonly to backfill fields from a sabremetric collector added
after the match was first confirmed. The admin console's Manage → Match view offers a per-match
**reparse demo** button and a bulk **reparse all matches with demos** action; both re-dispatch
`demo-ingest.yml` the same way first-time ingestion does.

The Action treats a reparse of an already-scored match specially: if the
freshly derived score matches the match's existing `final_score`, it upserts the refreshed
sabremetrics directly (via `persistSabremetrics()`, shared with `PATCH /score`) and marks the job
`confirmed` — no staged review. If the derived score differs from the stored one, it falls through to
the normal staged-result flow so a human reviews and confirms it, the same as first-time ingestion.
This means a reparse can change sabremetric fields silently but can never silently change a match's
recorded score.

## Sabremetric collectors

`demoSabremetrics.ts` composes one collector per metric family, each in `src/lib/parsers/`:

| Module | Produces |
|---|---|
| `rosterResolver.ts` | Steam-id → DGLS player + faction resolution |
| `matchContext.ts` | Per-round/per-death context shared by the collectors |
| `roundSides.ts` | Which side (CT/T) each faction is on each round — see "Side splits" below |
| `accumulators.ts` | Engine accumulators read straight off the demo (`utility_damage`) — K/A/D/headshot splits aren't collected here; they're derived at query time from `match_kills` (`deriveSideSplitCounts()` in `queries/kills.ts`). `damage_ct`/`damage_t` come from `collectDamageBySide()` in `weaponStats.ts` instead — see [`calculations.md`](./calculations.md) |
| `kast.ts` | KAST rounds + trade tracking (`KAST+`) |
| `utility.ts` | Flashes thrown — the one utility stat still collected here, since it needs `weapon_fire` events no fact table carries. Every other flash stat (flash assists, enemies flashed, teamflash, etc., feeding `Utility+`) is derived at query time from `match_utility_throws` — see "Kill, round, and utility fact tables" below |
| `objectives.ts` | Bomb plants/defuses (`Objective+`) |
| `trades.ts` | Trade-kill/traded-death opportunity/attempt/success counts, sharing `kast.ts`'s trade window (`Trade+`) |
| `heGrenade.ts` | HE grenades thrown and enemy damage dealt (HE Damage/Throw) |
| `accuracy.ts` | AWP-excluded accuracy / head accuracy (`shots_hit_no_awp`/`headshot_hits_no_awp`) from `player_hurt` — raw (AWP-included) `shots_fired`/`shots_hit`/`headshot_hits` aren't collected here; they're derived at query time from `player_match_weapon_stats` (`deriveAccuracyTotals()` in `queries/weaponStats.ts`) |
| `counterStrafe.ts` | Counter-strafe % from per-tick duck-state/position reads at rifle `weapon_fire` ticks |
| `sprayAccuracy.ts` | Spray accuracy within sequences of 3+ consecutive rifle shots |
| `smokes.ts` | CT-side smokes interfering with pushes, from `smokegrenade_detonate`/`_expired` + sampled enemy positions |
| `unusedUtility.ts` | Buy-menu value of grenades held at death (`Unused Util/Death`) |
| `reload.ts` | Rounds dropped on reload, read from the discrete `weapon_reload` event (`Rounds Dropped/Reload`) |
| `weaponClasses.ts` | CS2 weapon → category (pistol/smg/rifle/sniper/shotgun) allowlist; also the gun/non-gun source of truth for `accuracy.ts`, shared with `weaponStats.ts`. `killWeaponCategory()` is the separate, wider mapping used for kills — it covers every kill weapon (melee/utility/other, not just guns) and must not be used for the accuracy allowlist |
| `economy.ts` | Per-round save/eco/force/full-buy classification from `CCSPlayerPawn.m_unFreezetimeEndEquipmentValue` and `CCSPlayerController.CCSPlayerController_InGameMoneyServices.m_iAccount` at each round's freeze-time-end (see `classifyEconomy()` and [`calculations.md`](./calculations.md)) |
| `weaponStats.ts` | Per-weapon-category and per-round-economy shot/accuracy/damage/rounds breakdowns, plus `collectMatchKills()` — flat per-kill fact rows for `match_kills` (see "Kill and round fact tables" below) |

## Weapon-class and round-economy breakdowns

Unlike every other collector above, `weaponStats.ts`'s two collectors — `collectWeaponClassStats()`
and `collectEconomyStats()` — don't feed a single per-player row in `SabFields`. Each produces
several bucketed rows per player (one per weapon, or one per economy tier), persisted into their own
tables — `player_match_weapon_stats` and `player_match_economy_stats` — rather than
`player_match_sabremetrics`. `demoSabremetrics.ts` returns them as `ParsedDemoSabremetricsResult`'s
`weaponStats` field, alongside (not merged into) `sabremetrics`; `src/lib/demo/weaponStats.ts`
persists them via `replaceMatchRows()` (`factTables.ts`), the same match-scoped delete-then-insert
every other fact table uses, keyed off `player_match_stats_id` plus the bucket column (`weapon`/
`economy_type`).

`rounds_played` means something different for the two breakdowns. For weapon class, it's the count
of distinct live rounds in which the player fired that weapon at least once — shot-triggered, same
as `shots_fired`/`shots_hit`. For economy, it's seeded directly from the round's own tier
classification, independent of whether the player fired a shot that round — an eco round the player
never fired in still counts as an eco round played.

## Kill, round, utility, and damage fact tables

`match_kills`, `match_rounds`, `match_utility_throws`, and `match_damage_events` (see
[`architecture.md`](./architecture.md)) are granular per-event fact tables, not per-player
pre-aggregates — one row per kill, one row per round, one row per flash, and one row per damage
instance, with aggregation (kills-by-weapon, killed-by-weapon, category rollups, favorite weapon,
round-win-%-by-side, flash-effectiveness stats) done at query time rather than baked into the
persisted shape. This is a deliberate departure from the `player_match_weapon_stats`-style pattern
above: a new derived stat is a query change, not a new table.

- `collectMatchKills()` (`weaponStats.ts`) reads `player_death` events (parsed with a `weapon` field,
  unlike every other consumer of that event) and emits one `KillFactRow` per kill: round, attacker/
  victim/assister steamid, weapon, headshot/noscope/wallbang/blind-kill/midair modifier flags, and
  whether it was a teamkill. `wallbang` is derived from the event's `penetrated` surface count
  (`penetrated > 0`); `headshot`/`noscope`/`blind_kill` (from `attackerblind`) are read straight off
  the event, same as `weapon`. `midair` is the one modifier that isn't a `player_death` field at
  all — it's the attacker's own `is_airborne` tick state at the kill's exact tick, looked up from a
  `midairByTickSteam: Map<string, boolean>` the caller builds once via `collectMidairAttackers()`
  (`matchContext.ts`) and passes in, rather than computing it per-collector. It's simpler than the
  bucketed collectors above — a `player_death` row already carries both attacker and victim, so
  there's no fire/hurt reconciliation. Self-kills and teamkills are kept (not filtered out) so the
  table stays a genuine fact table; consuming queries decide whether to exclude them.
- `match_rounds` needs no new collector at all — `buildRoundSides()` (`roundSides.ts`) already computes
  `{ roundNumber, winnerSide, shirtsSide, winReason }` per live round for the CT/T sabremetric splits;
  `demoSabremetrics.ts` just maps `context.rounds` straight into `DemoMatchRound[]`. `winReason` comes
  from `round_end`'s `reason` field via `reasonToCondition()` (`roundSides.ts`), shared with the replay
  pipeline (`replay/extract.ts`) rather than each defining its own copy.
- `src/lib/demo/matchKills.ts` / `matchRounds.ts` persist via `replaceMatchRows()`
  (`src/lib/demo/factTables.ts`) — one generic delete-then-insert helper for every table keyed by a
  `match_id` column, shared with `weaponStats.ts`'s bucketed tables rather than each reimplementing
  the same delete/insert pair.
- Wired into the same two call sites as every other demo-derived stat: `matchScore.ts`'s
  `Promise.all` (score confirm) and `scripts/demo-ingest.ts`'s reparse fast path.
- `headshot_kills`/`teamkills`/`opening_kills`/`opening_deaths`/`two_k_rounds` are derived entirely
  from `match_kills` at query time (`deriveHeadshotAndTeamkillCounts()`/`deriveOpeningDuelCounts()`/
  `deriveTwoKRoundCounts()` in `queries/kills.ts`) rather than collected during parsing — DGLS's
  fixed 2v2 Wingman roster means the opening kill of a round is just its minimum-`tick` row, and a
  2-kill round for one attacker is unambiguously a double-kill, with no roster/faction lookup needed.
- `kills_ct`/`_t`, `deaths_ct`/`_t`, `assists_ct`/`_t`, and `headshot_kills_ct`/`_t` are likewise
  derived at query time (`deriveSideSplitCounts()` in `queries/kills.ts`), but do need a side lookup —
  `resolvePlayerSide()` combines `match_rounds.shirts_side` for that round with the player's fixed
  match `faction` from `player_match_stats`.
- `clutch_1v1`/`1v2`/`2v1_attempts`/`wins` are derived at query time too (`deriveClutchCounts()` in
  `queries/kills.ts`) by replaying each round's `match_kills` in tick order against both sides'
  starting alive sets: both sets start from every roster player's resolved side that round
  (`resolvePlayerSide()`), then each kill in the round updates the alive sets, crediting a clutch
  when a side drops to a lone survivor and a 2v1 advantage when a side keeps 2 alive against
  a lone enemy.
- `collectMatchUtilityThrows()` (`utility.ts`) reads `player_blind` events and emits one
  `UtilityThrowFactRow` per event: round, flasher/blinded steamid, blind duration, tick. Self-flashes
  (flasher and blinded the same player) and sub-threshold/teammate flashes are all kept — same
  "downstream queries decide" convention `collectMatchKills()` follows for teamkills.
  `src/lib/demo/matchUtilityThrows.ts` persists it via `replaceMatchRows()`, resolving both
  flasher/blinded to `player_match_stats_id`; a throw whose flasher or blinded player has no
  resolvable row is dropped entirely (unlike `match_kills`, where only the victim is required).
- `flash_assists`/`teamflash_duration`/`enemies_flashed`/`flashes_leading_to_kill`/
  `effective_flashes`/`blind_duration_dealt`/`blind_duration_max_sum` are derived at query time from
  `match_utility_throws` (`deriveUtilityCounts()` in `queries/utility.ts`) — same half-blind (1.1s)
  threshold, flash-assist window, and flashes-leading-to-kill window as every other derived stat here
  (see [`calculations.md`](./calculations.md)), resolved from the persisted fact table rather than the
  demo's raw event stream. Whether a flash hit a teammate or an enemy comes from each player's fixed
  match `faction` — no side/round lookup needed, since "same team" is a faction question, not a side
  question the way CT/T-split kill credit is. `flashes_thrown` stays live-collected in `utility.ts`,
  since it needs `weapon_fire` events no fact table carries.
- `collectMatchDamageEvents()` (`weaponStats.ts`) reads `player_hurt` events and emits one
  `DamageEventFactRow` per hit: round, attacker/victim steamid, weapon, damage, hitgroup, tick. Same
  "downstream queries decide" convention `collectMatchKills()` follows for teamkills — self-damage and
  teamdamage are kept, not filtered — and every `weapon` value is kept regardless of category, so
  grenade/utility damage (`hegrenade`, `molotov`/`inferno`) lands in the same table as gunfire with no
  separate reconciliation against `match_utility_throws` needed. `attacker_steamid` is nulled out when
  it's not a known roster player (world/fall damage), matching `collectMatchKills()`'s handling of
  unresolvable attackers. `damage` is health actually lost, not the event's raw `dmg_health` —
  `applyHealthLost()` walks each round's hits per victim in tick order and takes the drop in that
  victim's `health` (the event's post-hit health field) from one hit to the next, starting at 100
  (shared across every attacker who hits them that round, including self-damage and teamdamage),
  which is exactly how the engine credits damage. A running sum of `dmg_health` overcounts: a kill's
  finishing hit(s) routinely report more nominal damage than the victim had left (most visibly on
  shotguns), and per-hit truncation drifts the total a few points high over a round.
  `src/lib/demo/matchDamageEvents.ts` persists it via `replaceMatchRows()`, resolving both
  attacker/victim to `player_match_stats_id`; a hit whose victim has no resolvable row is dropped,
  matching `match_kills`' victim-required handling. `damage_ct`/`damage_t` are summed from these rows
  (enemy hits only, by the attacker's side) by `collectDamageBySide()` — see
  [`calculations.md`](./calculations.md). `parseDemoBuffers()` (`demo/parseDemo.ts`) then sets each
  player's `player_match_stats.damage` and ADR to that same total (`withEnemyDamage()`), replacing the
  engine's `m_iDamage`, which also counts damage to breakable props. The engine value stays only when
  sabremetrics resolved no rounds (starting side unknown), since no event-derived total exists then.

## Match start (skipping warmup and stray knife rounds)

Both parsers derive rounds only from the live match. The live match begins at the last
`begin_new_match` tick (`findMatchStartTick()` in `parsers/matchContext.ts`); any `round_end` before
it is warmup or a knife round and is dropped by tick. This matters when a knife round is
**erroneously recorded as a live round** — the engine counts it as `total_rounds_played = 1` and
never resets its counter, so the real rounds carry numbers 2..N.

Every other per-tick event (`player_death`, `player_hurt`, `weapon_fire`, ...) resolves its round the
same tick-gated way, not just `round_end`: `roundOf()`/`groupByRound()` (`parsers/_shared.ts`) reject
an event whose tick is before `matchStartTick`, in addition to checking its `total_rounds_played`
offset against the live rounds. The tick check matters on its own — MatchZy's round counter isn't
guaranteed to reset at `begin_new_match`, so a warmup-period event's offset can coincidentally match a
live round number and, without the tick check, get counted as that round's data by every collector
that reads it (`MatchContext` carries `matchStartTick` alongside `liveRounds` for exactly this).

`roundOf()` also corrects for trailing action: `total_rounds_played` increments the instant
`round_end` fires, but a planted bomb detonating on its own fuse timer, lingering grenade/molotov
damage, or a gunfight blow landing a few ticks late can still produce an event afterward and before
the round actually resets (#518). Such an event's `total_rounds_played` already reports the *next*
round, so `roundOf()` reattributes it back to the round it actually happened in whenever its tick
falls strictly after that round's own `round_end` and at or before its settle tick
(`computeSettleTicks()`, `parsers/matchContext.ts`) — a real next-round event can never land that
early, since nothing about the next round starts until after it. The replay pipeline
(`src/lib/replay/extract.ts`) applies the same tick-over-counter principle through its own
`roundForTick()`, gated on each round's (much wider) playback window instead of the settle tick — see
[`replay.md`](./replay.md)'s "Round numbering gotcha" for why the two windows are sized differently
and kept as separate functions.

A player can die at most once in a live round — `match_kills` enforces `unique (round, victim)` — so
`dedupeDeathEvents()` (`parsers/matchContext.ts`) drops any second `player_death` landing on the same
(round, victim) before any event-based collector sees the stream (`demoSabremetrics.ts` calls it once,
right after `buildMatchContext()`). A genuine duplicate there (as opposed to warmup noise or trailing
action, both already resolved to their correct round by `roundOf()` above) is a real anomaly — e.g. a
duplicated event from the parser itself — so it's recorded to `context.warnings`, which gates
auto-commit (`evaluateAutoCommit()`), routing the match to manual review instead of confirming with
silently-dropped or double-counted events.

Survivors keep their engine `total_rounds_played` as their round identity — they are **not**
renumbered to 1..N — since round-death/hurt events and accumulator ticks are keyed by that same
number. The half-swap boundary, however, is computed relative to the *first surviving round*
(`buildRoundSides()` in `parsers/roundSides.ts`), not the raw engine number: the actual in-game
halftime swap lands after `regRoundsPerHalf` *real* rounds regardless of a stray knife round earlier
in the engine's counter, so comparing the raw engine number directly against the half-length would
move the boundary earlier by the knife round's shift and mislabel the round straddling it. The score,
per-player rounds, and the accumulator-based side splits (which diff cumulative counters that reset
at `begin_new_match`) all read from the post-start rounds, so a stray knife round no longer inflates
the score or corrupts the splits.

## Side splits (deterministic from the round-1 anchor)

CT/T splits are derived **deterministically** from faction (SHIRTS/SKINS), the starting side, and the
round number — the regulation half-swap and overtime (`otRoundsPerHalf`-round halves) logic in `parsers/roundSides.ts` walks the
sides from that single round-1 anchor, with no per-round `team_num` reads. Per-round deltas come from
the engine's `ActionTrackingServices` accumulators in `parsers/accumulators.ts`. See
[`calculations.md`](./calculations.md#side-splits) for the exact rules.

### Overtime half size

`sideForRealRound()` takes the OT half size (`mp_overtime_maxrounds / 2`) as an argument; it varies per
match. The MatchZy remote-log events the app ingests (`going_live`/`round_end`/`map_result`) carry
scores, round numbers and player stats but no overtime cvars, so the value comes from the demo:
`resolveStartingSide()` (`parsers/sideInference.ts`) reads one rostered player's `team_num` at the
end tick of each overtime round and `inferOtRoundsPerHalf()` finds the first mid-period swap (the
first OT round whose side differs from round `2 * (target_win_rounds - 1) + 1` is round
`2 * (target_win_rounds - 1) + otRoundsPerHalf + 1`). That value drives round attribution for the same
parse and is returned as `ParsedDemoResult.ot_rounds_per_half`, carried on the confirm payload
(`DemoConfirmPayload`) into `writeMatchScore()`, which stores it as `matches.ot_rounds_per_half`. A
demo with no overtime shows no swap, so the value is `null` and never affects a round's side; callers
without a demo (the match scoreboard's `roundsPlayedBySide()`, `RoundHistoryStrip`) read the stored
column, falling back to `DEFAULT_OT_ROUNDS_PER_HALF` (3, the server's `mp_overtime_maxrounds 6`). A later segment of a restart-interrupted
match that begins after the first OT round can't observe the swap and falls back to the default; the
merged result keeps whichever segment inferred it.

### Starting-side inference

The anchor is `skins_starting_side` when stored. When it's absent (an unscored knife-round match), `parsers/
sideInference.ts` reads `team_num` **once**, at the first live round's tick, and maps each resolved
player's side to their faction to decide which side SKINS started on (majority vote; falls back to the
inverse of SHIRTS if no SKINS player resolved). This is a single anchor read — not the fragile
per-round lookup the split logic deliberately avoids.

Precedence: **a stored side always wins** (it was entered deliberately); the demo only fills a missing
value. When a stored side and the demo disagree, the parser keeps the stored side and emits a warning,
which surfaces on the admin console's Activity feed as a data-quality flag.

## Multi-segment demos (a match split by a server restart)

A DatHost server restart mid-match (recovered via MatchZy's round-backup restore) leaves the
match's demo as two or more separate GOTV recordings — each with its own independent tick space
starting near 0, but a continuous `total_rounds_played` counter across the restart (the round
backup preserves round history even though it resets per-player engine accumulators, which is why
K/D/A/damage from each segment's accumulators must be *summed*, not treated as a full-match
snapshot from whichever segment is parsed).

`parseDemoFileSegments()`/`parseDemoSabremetricsSegments()` (`demoParser.ts`/`demoSabremetrics.ts`)
take an array of demo buffers instead of one and combine them into a single result, via
`orchestrateSegments()` (`parsers/segmentOrchestrator.ts`):

1. Each buffer's live-round range is probed cheaply (`getLiveRoundEndEvents()`,
   `parsers/matchContext.ts`) to sort segments by their own first live round and derive each one's
   match-wide starting round (`computeSegmentOffsets()`, `parsers/segmentMerge.ts`) — independent of
   upload/argument order.
2. Each segment is parsed with the single-buffer `parseDemoFile()`/`parseDemoSabremetrics()`, now
   anchoring its half/OT-swap boundary on that match-wide starting round (`startingRealRound`, see
   `buildRoundSides()` in `parsers/roundSides.ts`) instead of assuming it's the match's true first
   segment.
3. `checkSegmentAgreement()` flags a bad pairing before the merge is trusted: a gap or overlap in
   round coverage, a segment contributing zero live rounds, or segments resolving different
   rosters. A segment resolving *zero* players is flagged distinctly and less alarmingly than a
   genuine roster mismatch, since its round outcomes still count toward the merged score whenever
   the match's starting side is stored (shared across every segment regardless of that segment's own
   roster resolution); only when the side is *also* unknown does a zero-player segment leave the
   merged score unresolved, same as any other segment whose side can't be determined — and even
   then, every player's merged `rounds_played`/damage/ADR is short by that segment's own rounds,
   with no way to recover which player they belonged to.
4. `mergeSegmentResults()` re-verifies two things itself rather than trusting the caller already
   ran (and heeded) `checkSegmentAgreement()`: the merged `round_history` is contiguous with no
   gap or regression, and every segment's *effective* side (the one actually used for round
   attribution — stored wins over a segment's own inference, so a stored side makes every segment
   use the identical value) agrees. Either failure nulls the merged score rather than returning a
   number built from an inconsistency, so a bad pairing can't silently produce a plausible-looking
   wrong result even if the upstream check was skipped. A segment's raw *inferred* side (its own,
   possibly noisy, demo-based read) disagreeing with another segment's is only ever diagnostic —
   surfaced as a warning, but doesn't null a score that a stored side already made correct.
5. `mergeSegmentResults()`/`mergeSabremetricResults()` (`parsers/segmentMerge.ts`) combine the
   per-segment results generically at the field level — summing every numeric stat/sabremetric field
   sharing a player-id key, rather than by a hardcoded field list, and concatenating fact-row arrays
   sorted back into round order (independent of segment/argument order) — so a new field on an
   existing per-player record needs no merge-code change. A wholly new fact-row array or top-level
   result field is a different case and does need one matching line added to the merge function, the
   same way it needs one in the result type it's added to.

The single-buffer `parseDemoFile()`/`parseDemoSabremetrics()` are unchanged for the normal one-demo
case; the multi-segment functions are additive, used only when a match actually needs stitching.

**Admin upload path.** `DemoUploadModal.tsx`'s file input accepts more than one file — selecting 2+
uploads each to its own R2 key (`demoSegmentKey(matchId, i)`) instead of the canonical `demoKey()`,
then writes a manifest (`demo/segments/finalize`, `src/lib/demo/segmentManifest.ts`) naming all of
them once every upload has actually succeeded (server-verified, not just client-assumed). Both
downstream parse paths check for a manifest first and, if present, read every listed segment and call
the multi-segment functions instead of the single-buffer ones: `scripts/demo-ingest.ts` for a
first-time upload (dispatched the same way as any other match with no score yet — see "Ingesting via
the demo-ingest Action" above), and `POST /api/matches/[id]/demo/parse` for editing an already-played
match from a fresh multi-segment demo. A single-file upload is entirely unchanged and never touches a
manifest. Uploading a single file for a match that previously had a multi-segment manifest deletes the
stale manifest, so a corrected full re-upload always wins over old segments rather than either parse
path silently continuing to combine them.

Editing an already-played match with a multi-segment demo re-parses it through the same manifest
check (`MatchTabView.tsx` passes `isMultiSegmentDemo` into `DemoUploadModal`'s `hasDemoUploaded`
alongside the canonical-key presence check, since a multi-segment match's demo never lives at the
canonical key those presence checks were originally written against) — without it, the edit flow
would fall back to editing from the match's stale, already-recorded stats instead of re-parsing the
real demo. There's currently no "download demo" link for a multi-segment match, unlike the
single-file case (no single object to point a download at).

A demo segment left over from an aborted or retried multi-file upload (a PUT failed partway
through, or a later attempt uses a different file count) has no manifest referencing it and is
never cleaned up automatically — a storage cost, not a correctness risk, since nothing ever reads
an unreferenced segment key.

**CLI recovery path.** `scripts/inspect-demo.ts` accepts the same multi-demo input for manual,
read-only inspection before an upload — either a repeated `--demo` flag or comma-separated within
one (`--demo a.dem,b.dem` and `--demo a.dem --demo b.dem` both work) — and dispatches to the
multi-segment functions the same way. `--match <id>` can be given alongside local `--demo` files
purely to source the roster/side/target defaults from the DB instead of a hand-written `--roster`
file — the demo bytes still come from the local files, never R2, whenever `--demo` is present. The
tool prints the same derived score/stats/warnings report the admin UI would show, for confirming
what an upload will produce before actually doing it.

**Retention.** `scripts/dathost-cleanup.ts`'s `demoIsSafeInR2()` (the gate on deleting DatHost-side
residue) recognizes a multi-segment match's demo as safe once every segment its manifest names is
confirmed present, the same all-or-nothing guarantee `demo/segments/finalize` already enforces when
writing the manifest — not just the canonical single-file `demoKey()`.

**2D replay** combines a multi-segment match's recordings the same way score/sabremetrics do —
`buildReplaySegments()` (`src/lib/replay/extract.ts`) is a thin wrapper over the same
`orchestrateSegments()` every other multi-segment function delegates to. Replay data looks harder to
stitch than score/sabremetrics at first glance (a continuous, tick-based timeline vs. discrete,
round-scoped facts), but a `ReplayRound` is already fully self-contained — its own `startTick`/
`endTick`/`frames`/`events`, with nothing anywhere in the payload comparing ticks *across* rounds,
even within a single demo (`ReplayPlayer.tsx` resets all tick state on every round change). Since a
demo restart only ever falls at a round boundary (MatchZy's round-backup restore restarts the
interrupted round from scratch, matching the round-number-granularity assumption
`checkSegmentAgreement()` already makes for score/sabremetrics), a `ReplayRound` is always fully
contained in one segment — `mergeReplayResults()`'s merge is exactly "concatenate `rounds` across
segments, sort back into round-number order," the same pattern `mergeSegmentResults()`/
`mergeSabremetricResults()` already use for their own fact-row arrays. `scripts/replay-extract.ts`
reads a match's demo manifest the same way `scripts/demo-ingest.ts` and the parse route do (§ above)
and calls `buildReplaySegments()` instead of `buildReplay()` when it names more than one segment; manually
uploaded segments work the same as DatHost-auto-pulled ones once they're in R2 under a manifest, with
no distinction at this layer.

`parseDemoSabremetrics()` returns empty sabremetric/fact-row arrays whenever a segment's side can't
be resolved or it has no live rounds at all — nothing round-scoped is computable in either case, so
this is never a no-op-safety concern for callers that persist `sabremetrics` (`persistSabremetrics()`
treats an empty array as a safe no-op). The warning names which of the two applies. A segment's
resolved roster is reported separately via `resolvedPlayerIds`, populated even when `sabremetrics` is
empty, so a multi-segment merge's agreement check (`checkSegmentAgreement()`) reads a segment whose
roster resolved fine but whose side didn't as having resolved its real roster — not as "resolved zero
players" — even on the same admin review where the score side shows the full roster.

## Real-demo corpus

The per-collector unit tests (`src/lib/parsers/*.test.ts`) run on hand-built event rows
(`matchContextFixture.ts`), which only cover shapes their author modeled. The real-demo corpus runs
the production parsers on actual demos, through the same entry points `scripts/demo-ingest.ts` calls
(`parseDemoFile` + `parseDemoSabremetrics`, and their `*Segments` variants for a restart-split match),
and asserts `checkDemoParseInvariants()` (`parsers/demoInvariants.ts`) for each:

- zero parser warnings
- the derived score equals the match's confirmed `final_score`
- `round_history` has the confirmed live round count and is contiguous
- `matchRounds` covers exactly the rounds in `round_history`
- every `matchKills` row sits in a live round, and no player dies twice in one round

### The invariants in plain language

An invariant is a fact true of any correct parse of a match, whichever demo it is. Each check in
`checkDemoParseInvariants()` is about the *match* (its rounds, score, kills), not one collector's
algorithm, so a round-attribution bug in any collector trips it even when that collector's unit tests
pass. The checks fall into two groups by what they need as input:

**Outcome checks** compare the parse to a known-good result passed in as `ExpectedOutcome` (the
confirmed `final_score` and live round count):

| Rule | What a violation means |
|---|---|
| Derived score equals the expected score | the parser mis-counted rounds won or assigned them to the wrong team |
| `round_history` length equals the expected round count | rounds were dropped (a missed `round_end`) or invented (warmup/knife/replayed rounds kept) |

**Structural checks** need nothing but the parse itself:

| Rule | What a violation means |
|---|---|
| No parser warnings (`parsed.warnings`, `sab.warnings`) | a parser already flagged its own result as suspect (side disagreement, inferred roster player, duplicate event) |
| `round_history` is contiguous (`n`, `n+1`, `n+2`, …) | a round is missing from the middle of the match, or the numbering restarted |
| `matchRounds` covers exactly the rounds in `round_history` | the per-round fact table and the score-side round list disagree about which rounds were played |
| Every `matchKills` row sits in a live round | a kill was attributed to a warmup, knife, or otherwise non-counted round — the signature of a round-numbering collision |
| No player dies twice in one round | two events were attributed to the same round that cannot both belong there (a double-counted death, or kills from two different rounds sharing one number) |

`scripts/demo-ingest.ts` does not run these checks. Its production equivalents are `quarantineDemo()`
(round-number regression/duplicates, round count vs. score, nobody reaching `target_win_rounds`),
`evaluateAutoCommit()`'s zero-warning rule, and the comparison of the derived score against MatchZy's
`map_result`. The kill-placement, double-death, and `matchRounds`-coverage rules have no production
counterpart.

**What's committed and what isn't.** Demos run tens to hundreds of MB, so `parsers/realDemos/corpus.json`
lists each one by R2 key with its confirmed score and round count, and nothing else. The demo files
and each match's roster/side/target (`inputs.json`, read from the DB so no Steam IDs are committed) live in a
gitignored directory (`./.demo-fixtures`, or `DEMO_FIXTURE_DIR`). `npm run demo-fixtures:fetch`
(`scripts/fetch-demo-fixtures.ts`, needs the R2 and Supabase env) fills it; `realDemoCorpus.test.ts`
skips any entry whose files are absent, so `npm test` passes without them.

**What the corpus covers.** Each entry is chosen for a distinct demo shape, recorded in its `shape`
field:

| Shape | Distinguishing facts |
|---|---|
| No warmup, no restart | one `begin_new_match` at tick 1; `total_rounds_played` starts at 0 |
| Warmup then restart | two `begin_new_match`; a warmup `round_end` at `total_rounds_played` 0; warmup deaths whose round number collides with live round 1 |
| Knife round | three `begin_new_match`; a knife `round_end` before the live start |
| Knife round, no stored side | as above, with the starting side inferred from the demo |
| No `begin_new_match` event | `matchStartTick` falls back to 0; `total_rounds_played` starts at 1 |
| Multi-segment | a server restart splits the recording; each segment has its own tick space |
| Overtime | rounds past `2 * (target_win_rounds - 1)`; OT halves of `otRoundsPerHalf` rounds swap sides mid-period and not between periods |

**Adding a demo.** When a real match exposes a parser bug, add that match to `corpus.json` (its `shape`
says what it exercises), run `npm run demo-fixtures:fetch`, and confirm the new entry fails before the
fix and passes after.

## Environment

The demo path needs Cloudflare R2 credentials (in addition to the standard env vars in the root
[`README.md`](../README.md)):

| Variable | Purpose |
|---|---|
| `CLOUDFLARE_R2_ACCOUNT_ID` | R2 account — used to build the S3 endpoint |
| `CLOUDFLARE_R2_ACCESS_KEY_ID` | R2 access key |
| `CLOUDFLARE_R2_SECRET_ACCESS_KEY` | R2 secret key |
| `CLOUDFLARE_R2_BUCKET_NAME` | Bucket that holds uploaded `.dem` files |
