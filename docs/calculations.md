# Calculation Definitions

The formulas behind every stat and ranking shown on the site — raw scoreboard stats, side splits,
sabremetrics, the canonical regular-season and gauntlet rankings, and narrative (pairing) metrics.
See [`glossary.md`](./glossary.md) for the domain vocabulary and [`ehog.md`](./ehog.md) for the
separate match-outcome skill rating.

## Statistics

Raw numbers, direct from the game scoreboard

### Basic Stats

- K = Kills
- A = Assists
- D = Deaths
- Dmg = Damage — health enemies lost to the player. For demo-parsed matches it is `damage_ct + damage_t`
  (below), so damage to breakable props, which the engine's own `m_iDamage` counter includes, isn't
  counted.
- Kill Difference = Kills - Deaths

### Kill Stats

- K/D = Kills / Deaths
- KDA = (Kills + Assists) / Deaths — informational: shown beside K/D on the home page's My Stats and
  averaged per duo on H2H's Best Friends rows (see Narrative Metrics)
- Dmg/Kill = Damage / Kills
- HS% = Headshot Kills / Kills — kill-only headshot rate, from the in-game scoreboard; distinct
  from the hit-based `Head Accuracy` sabremetric below (which counts every headshot *hit*, not
  just kills, and excludes the AWP)
- K/R = Kills / Rounds played
- A/R = Assists / Rounds played
- D/R = Deaths / Rounds played
- K/W = Kills in wins only / Wins (average kills per game when winning)
- D/W = Deaths in wins only / Wins (average deaths per game when winning)
- K/L = Kills in losses only / Losses (average kills per game when losing)
- D/L = Deaths in losses only / Losses (average deaths per game when losing)

### Game Stats

- Games = Games played
- W-L = Wins "-" Losses
- WR% = Wins / Games played (`deriveWinRate()`, `src/lib/util.ts`)
- Rounds = Rounds played
- RW-L = Round wins - Round losses
- Round difference = Rounds won - Rounds lost
- RWR% = Round wins / Rounds played (`deriveRwr()`, `src/lib/util.ts`)

WR% and RWR% over several matches divide the summed totals; per-match percentages are never
averaged. Both show one decimal place in tables, stat figures and link previews, and whole numbers
in the H2H duo list rows (`DuoRow`, `src/components/H2HRows.tsx`) and recap chips.

### Average Game Stats

- R/G = Rounds played / Games played
- RD/G = Round difference / Games played
- RW/G = Rounds won / Games played
- RL/G = Rounds lost / Games played
- KD/G = Kill Difference / Games played
- Dmg/Game = Damage / Games played
- K/G = Kills / Games played
- A/G = Assists / Games played
- D/G = Deaths / Games played

## Side Splits

A player's side (CT/T) each round is derived deterministically from the roster's faction
(SHIRTS/SKINS), the starting side, and the round number. The per-round side logic never does
per-tick `team_num` lookups. The starting-side **anchor** is `skins_starting_side` when stored, and
is otherwise inferred from a **single** round-1 `team_num` read when it isn't set (an unscored knife-round match) —
stored always wins; see [`demo-ingestion.md`](./demo-ingestion.md#starting-side-inference).

- **Regulation:** Rounds 1–`regRoundsPerHalf` (= `target_win_rounds - 1`) use starting sides;
  rounds `regRoundsPerHalf + 1`–`regRoundsPerHalf * 2` use swapped sides.
- **Overtime:** each OT period is two halves of `otRoundsPerHalf` rounds (`mp_overtime_maxrounds / 2`;
  first to win more than `otRoundsPerHalf` of the period). The half size is per match — 2 for
  `mp_overtime_maxrounds 4`, 3 for `6` — and comes from the match's demo, stored as
  `matches.ot_rounds_per_half` (see [`demo-ingestion.md`](./demo-ingestion.md#overtime-half-size));
  a match with none recorded reads as `DEFAULT_OT_ROUNDS_PER_HALF` (3). Sides swap between a period's halves and **not** between periods
  (nor between regulation and OT), so a period begins on the side the previous one ended on: OT period 1 =
  reg H2 sides then reg H1 sides, period 2 = reg H1 sides then reg H2 sides, and so on.
- A player's side each round is `sideForFaction(roundSideInfo, faction)`.

Implemented in `src/lib/parsers/roundSides.ts`, and persisted per round as `match_rounds.shirts_side`
(`winner_side`/`shirts_side` on that table, see [`architecture.md`](./architecture.md)).

**CT/T splits for kills, deaths, assists, and headshot kills** are derived at query time from
`match_kills`, resolving each kill's attacker/victim/assister side via `resolvePlayerSide()`
(`match_rounds.shirts_side` for that round + the player's fixed match `faction`) and summing with
`deriveSideSplitCounts()` (both `src/lib/queries/kills.ts`) — not collected during parsing.

**CT/T splits for damage** (`damage_ct`/`damage_t`) sum `match_damage_events` `damage` (see
[`architecture.md`](./architecture.md)) by the attacker's side that round — `collectDamageBySide()`
in `src/lib/parsers/weaponStats.ts`, using the same per-round `playerSides` the other collectors
read. Only enemy damage counts: self-damage, teamdamage, and world/fall damage (a null attacker) are
skipped, matching the engine's own damage counters. The engine's per-round
`ActionTrackingServices.m_flTotalRoundDamageDealt` isn't read, because it also counts damage to
breakable props, which produce no `player_hurt` event and expose no per-hit amount to subtract back
out; the fact rows only ever hold player hits.

`match_damage_events.damage` is the health the victim actually lost on that hit: their health before
it (the previous hit's `health` for the same round and victim, or 100 for the first) minus their
health after it (`applyHealthLost()` in `src/lib/parsers/weaponStats.ts`). That is how the engine
credits damage. `player_hurt`'s raw `dmg_health` differs two ways: it isn't capped at what the victim
had left (a kill's finishing hit(s) report more than the remaining health), and it is truncated per
hit while health drops by the rounded amount. Health is shared across every attacker who hits a
victim that round, including self-damage and teamdamage.

`utility_damage` is the engine's match-cumulative `ActionTrackingServices.m_iUtilityDamage`, read
once at the last round's settle tick (`computeSettleTicks()` in `src/lib/parsers/matchContext.ts`,
also the window `roundOf()` uses to attribute trailing action — see
[`demo-ingestion.md`](./demo-ingestion.md)). It counts enemy grenade/fire health loss only, so
props don't contaminate it.

**ADR by side** divides the side-filtered damage (`damage_ct`/`damage_t`) by the rounds *played on
that side*, not the player's total rounds played. Two different denominators feed this, depending on
scope:

- The match scoreboard (`MatchTabView.tsx`'s `Scoreboard`) uses `roundsPlayedBySide()`
  (`roundSides.ts`) — an approximation derived from that one match's starting-side/half/OT schedule,
  given only a rounds-played total and `target_win_rounds`, with no per-round breakdown.
- The season/career Advanced Stats leaderboard's Sides sub-tab (`SabremetricsLeaderboardView.tsx`)
  uses `rounds_played_ct`/`_t` (`deriveRoundsBySide()`, `src/lib/queries/kills.ts`) — a real
  per-round-per-side tally, the same primitive `deriveSideSplitCounts()` uses for `kills_ct`/`_t`
  and friends. No approximation is needed here: every row behind `player_match_sabremetrics` comes
  from a demo-parsed match, the same pipeline that populates `match_rounds`, so real round-level
  side data is always available in this scope — unlike `aggregatePlayerSideStats()` below (whose
  scope spans a player's whole match history, demo-parsed or not).

Every other ADR/damage-per-round figure on the site (season/career/gauntlet aggregates, sabremetrics
`ADR+`, per-match rows) always divides total damage by total rounds, with no side filter to narrow
the denominator.

**Round win % by side** — like the Sides sub-tab's ADR-by-side above (and unlike the match
scoreboard's approximation), this is backed by a real per-round breakdown: `match_rounds` stores
`winner_side`/`shirts_side` per round for every demo-parsed match (see
[`architecture.md`](./architecture.md)). `aggregatePerSideStats()`/`aggregatePlayerSideStats()`
(`src/lib/mapSideStats.ts`) tally round wins/losses for CT and T directly from these rows — a round
counts for whichever side actually played it, correctly splitting across the halftime side swap,
rather than crediting a whole match to the side a team started on. `aggregatePlayerSideStats()` still
falls back to the coarser whole-match `rounds_won`/`rounds_played`-on-starting-side approximation for
a match with no parsed demo (no `match_rounds` rows). Surfaced as "Round Win%"/"RWR%" on the player
page's own Side stats table (`aggregatePlayerSideStats()`), and — via the shared `PerSideStatsTable`
component (`aggregatePerSideStats()`) — on Basic Stats' season/career Maps & Sides tab and the map page's Sides tab and
Advanced Stats' Sides sub-tab.

`SideSplitTable` (the Sides sub-tab's own per-player table, as opposed to the team-level
`PerSideStatsTable` next to it) surfaces the same idea as "RW–RL"/"RWR%", but from
`deriveRoundsBySide()`'s `rounds_won_ct`/`_t` rather than `mapSideStats.ts`'s aggregators — it's a
different primitive because it operates on `AggregatedSab` (already scoped to demo-parsed matches),
not `PlayerMatchInput`/`MatchPickBanInput`. Deliberately round-level, not match-level: a match win
or loss can't cleanly attribute to one side once the halftime swap has both teams play both sides,
so a per-player match-outcome-by-side stat (the site's usual "W-L"/"WR%", see Game Stats above)
wouldn't mean much here.

Basic Stats' own K/D/A/ADR columns are never side-filtered — they're the site's one always-accurate
all-time total regardless of a match's demo-parse status, and a CT/T filter would silently narrow a
subset of players' rows to demo-parsed-only data without saying so. The Sides sub-tab lives on
Advanced Stats instead, where "demo-backed" is already the tab's whole premise, so no such coverage
caveat is needed.

**Round win condition** — `match_rounds.win_reason` (elimination/bomb detonation/defuse/time
expired, see `RoundCondition`) is tallied by `aggregateWinConditions()`
(`src/lib/mapSideStats.ts`) into a count and share per condition across every round in scope. A
round with no recorded condition (a `match_rounds` row predating this column, or a parser miss) is
excluded rather than guessed into a bucket. Surfaced as "Round win condition" on the season/career/
map page's Sides tab, next to Score Distribution. This is a separate figure from the per-round icon
on the match page's round-history strip (`RoundHistoryEntry.condition`, driven by the denormalized
`matches.round_history` column populated at demo-parse time): both ultimately classify the same CS2
`round_end` reason, but `RoundHistoryStrip` shows one match's rounds individually while this
breakdown aggregates across every round in the current scope.

**Ninja** — a defuse win (`win_reason = 'defuse'`) with at least one T-side player still alive when
the round ended, from `deriveNinjaDefuseRounds()` (`src/lib/queries/kills.ts`): the bomb was
defused without ever being contested. Resolved by comparing each round's T-side roster (from
`player_match_stats.faction` + that round's `shirts_side`) against who actually died that round
(`match_kills`), and attached as `MatchRoundRow.ninja` by `getAllMatchRounds()` so `RoundOutcome`
consumers don't need their own kills/roster join. Surfaced as an extra row in the Round win
condition breakdown — a count of the `defuse` subset, not an additional slice of `total` (a defuse
round is already counted once via `defuse`; `ninja` isn't summed a second time).

## Sabremetrics

Baseball style metrics with deeper insights, in the vein of WAR, OPS, etc.

**The `+` scale.** Every `+` stat reads "1.00 = league average, higher is better":
- A higher-is-better stat is `player / league average` (`plusStat()`), uncapped, so a real outlier
  stays visible in a small league.
- A lower-is-better stat that stands on its own (`DPR+`, `Choke+`) is inverted to `league average /
  player` (`invertedPlusStat()`) and capped at 2.00 (twice the league average). The cap exists only
  because that ratio is unbounded as the player's rate goes to zero; a player rate of zero scores the
  cap, or 1.00 when the league average is zero too.
- A lower-is-better term inside a weighted composite (`Teamflash+` in `Utility+`) is inverted
  linearly as `2 - x`, so a step above average costs the composite exactly what the same step in a
  higher-is-better term gains.

- `KPR+` = `Player K/R` / `League Avg K/R`
- `APR+` = `Player A/R` / `League Avg A/R`
- `DPR+` = `League Avg D/R` / `Player D/R` — inverted (league average over player, not the usual
  player-over-average), so like every other `+` stat, higher is better: fewer deaths score higher.
  Capped at 2.00 (a player with zero deaths scores the cap, not infinity).
- `KDR+` = `Player K/D` / `League Avg K/D`
- `ADR+` = `Player ADR` / `League Avg ADR`
- `Entry+` = `Player Opening Success Rate` / `League Avg Opening Success Rate`
  - `Opening Success Rate` = `Opening Kills` / (`Opening Kills` + `Opening Deaths`)
- `KAST+` = `Player KAST` / `League Avg KAST`
  - `KAST` = `Rounds with Kill, Assist, Survived, or Traded` / `Rounds played`
- `Trade+` = `Player Trade Kill %` / `League Avg Trade Kill %`
  - **Trade Kills** — from the perspective of the player who could avenge a teammate:
    - `Trade Kill Opportunities` = times a teammate died while this player was still alive,
      within 360 game units of the death, and within 540 game units of the killer (the chance to
      both reach the fight and realistically engage the killer existed — two separate legs, since
      being near the body alone doesn't mean there was a shot at whoever's still standing; looser
      than `Smokes Blocking Push`'s `SMOKE_BLOCK_RADIUS`, which approximates a smoke cloud's much
      smaller physical size, not a gunfight distance)
    - `Trade Kill Attempts` = opportunities where this player damaged the killer within the
      trade window
    - `Trade Kill Successes` = opportunities where this player killed the killer within the
      trade window — the same condition that qualifies a round as "Traded" for KAST
    - `Trade Kill %` = `Trade Kill Successes` / `Trade Kill Attempts`
  - **Traded Deaths** — the mirror, from the perspective of the player who died (feeds
    `Traded+`, below):
    - `Traded Death Opportunities` = times this player died while at least one teammate was
      still alive, within 360 game units of the death, and within 540 game units of the killer
      (someone had a realistic chance to reach and engage the killer)
    - `Traded Death Attempts` = opportunities where a teammate damaged the killer within the
      trade window
    - `Traded Death Successes` = opportunities where a teammate killed the killer within the
      trade window
    - `Traded Death %` = `Traded Death Successes` / `Traded Death Attempts`
- `Traded+` = `Player Traded Death %` / `League Avg Traded Death %` — how often a teammate
  avenged this player's own death, the mirror of `Trade+` from the victim's side.
  - In wingman there's exactly one teammate, so `Opportunities` degenerates to a single
    yes/no check per death rather than a count across a full side.
  - The trade window (currently 5s, `TRADE_WINDOW_SECONDS` in `src/lib/parsers/constants.ts`) and
    the distance gate above (`computeTradeOpportunities()` in `src/lib/parsers/trades.ts`) are both shared
    between KAST's `Traded` qualifier and the trade-kill/traded-death collector, so a round can
    never count as `Traded` for KAST without also being a real `Trade Kill`/`Traded Death` success.
- `Objective+` = `Player Objective Score` / `League Avg Objective Score`
  - `Objective Score` = (2 * `Plants`) + (3 * `Defuses`)
- `Utility+` = `0.30 * Flash Assists+` + `0.30 * Utility Damage+` + `0.20 * Blocking Smokes+` +
  `0.20 * (2 - Teamflash+)` — a weighted average of four already-normalized `+` ratios (each vs.
  its own league-average rate per round, or per CT smoke thrown for `Blocking Smokes+`), the same
  way `Accuracy+` averages raw `Accuracy`/`Head Accuracy`/`Counter-Strafe %`, rather than a raw point score
  whose league average could land near zero and blow up the ratio. `Teamflash+` is "lower is
  better," so it's folded in inverted (`2 - Teamflash+`) to land on the same "1.00 = average" scale
  as the other three before weighting.
  - `Utility Damage` is CS2's own `m_iUtilityDamage` engine accumulator (`accumulators.ts`) — not
    a DGLS-computed sum — and has always combined HE grenade damage and Molotov/Incendiary damage
    to enemies (teamdamage/self-damage excluded natively). `HE Damage` (below) is a separate,
    HE-only event-based collector used for `HE Damage/Throw`, not a component `Utility Damage` is
    missing.
  - `Flash Assists` and `Enemies Flashed` only count blinds of **1.1s or longer** ("half-blind"
    exposure is excluded), matching Leetify's flash-effectiveness definition. `Blind Duration
    Dealt` is a raw, ungated exposure total with no half-blind gate and no role in `Utility Score`.
    `Teamflash Duration` is likewise a raw, ungated exposure total, but feeds `Utility+` as an
    inverted ratio, per above.
  - `Flash Assists` credits a **teammate's** kill on the blinded enemy within a fixed window
    after the blind expires (own kills excluded) — this is the scoreboard-style definition and
    keeps its name/meaning for continuity.
  - `Flashes Leading to Kill` follows Leetify's own wording ("if the flashed player then gets
    killed by you or a teammate"), which names no exact cutoff. This counts a death from the
    blind's start through **half the flash's own duration past its expiry** — not just the
    active-blind window — since a kill immediately after an enemy's vision clears is still
    meaningfully attributable to the flash. Counts a kill by anyone, including the flasher's own.
    `Utility+` keeps using `Flash Assists`, not `Flashes Leading to Kill`, unless the league
    decides otherwise.
  - `HE Damage/Throw` = `HE Damage` / `HE Thrown` — damage dealt to enemies by HE grenades
    (teamdamage and self-damage excluded), divided by HE grenades thrown.
  - `Unused Util/Death` = `Unused Util Value on Death` / `Deaths` — Leetify's "Unused Utility on
    Death": the buy-menu value (Valve's stable HE/Flash/Smoke/Molotov/Incendiary/Decoy prices) of
    grenades still held at the moment of death, summed across a player's deaths and averaged per
    death. Lower is better (utility bought and not used before dying). Read from demoparser2's
    "inventory" tick field one tick before death (the engine strips weapon services on the death
    tick itself), confirmed against a real DGLS demo; see `src/lib/parsers/unusedUtility.ts`.
    Tracked as its own raw stat, not folded into `Utility+`.
  - `Enemies Flashed/Flash` = `Enemies Flashed` / `Flashes Thrown`
  - `Avg Blind/Flash` = `Blind Duration Max Sum` / `Effective Flashes` — for each flash that
    blinded at least one enemy for 1.1s+, take the *longest* blind duration it caused (not the
    sum across every enemy hit); average that across all such flashes. A flash that only
    half-blinds (or misses) every enemy doesn't count as an effective flash. All enemies blinded
    by the same detonation are identified by sharing an (attacker, tick) pair, since there's no
    explicit flash-entity id on the underlying event.
- `Clutch+` = `Player Clutch Score` / `League Avg Clutch Score`
  - `Clutch Score` = `1v1 wins` + 3 * `1v2 wins`
  - A player is credited a `1v1`/`1v2` attempt the moment they become the sole survivor on their
    side, bucketed by how many enemies are alive at that instant. Once an enemy count of 2 drops
    to 1 (an enemy dies) before the round ends, the round has also narrowed to a genuine 1-on-1
    duel — the player picks up a separate `1v1` attempt for that later phase on top of the `1v2`
    attempt already recorded. This is the norm, not an edge case: any 1v2 resolved by killing the
    two enemies at different moments (rather than both dying simultaneously to one grenade) feeds
    both buckets. Both attempts resolve win/loss off the same final round outcome, so a
    sequentially-won 1v2 contributes `3 + 1 = 4` to `Clutch Score`, not just `3`.
- `Choke+` = `League Avg Choke Score` / `Player Choke Score` — inverted (league average over
  player), so higher is better: fewer/smaller blown advantages score higher. Capped at 2.00 like
  `DPR+`.
  - `Choke Score` = `1v1 losses` + 2 * `1v2 losses` + 5 * `2v1 losses`
  - `1v1/1v2 losses` = the mirror of `Clutch Score`'s wins: `Clutch Attempts - Clutch Wins` for
    each bucket.
  - `2v1 Attempts`/`2v1 Wins` — a `2v1 Attempt` is a numbers advantage: this player's side has
    **both** teammates alive against a single remaining enemy, and the round is decided from
    there. `2v1 losses` = `2v1 Attempts - 2v1 Wins`. Unlike a 1v1/1v2 clutch, a 2v1 advantage
    isn't attributable to a single "clutcher" — **both** players on the advantaged side are
    credited the attempt (and the win, if the round is won), since blowing a full-team numbers
    advantage is a shared failure, not one player's alone.
- `Teamkills` — a raw counter, not folded into any `+` formula: deaths where the attacker and
  victim share a side that round, credited to the attacker. Uses the same side check that
  excludes a teamkill from `Entry+`'s opening kills and `KAST+`'s kill qualifier, just counted here
  instead of discarded.
- `Rounds Dropped on Reload` — a raw counter, not folded into any `+` formula: bullets still in the
  magazine — and therefore wasted — when a player reloads before it's empty, summed across every
  `weapon_reload` event in a match (an empty-mag reload contributes 0). `Rounds Dropped/Reload` =
  `Rounds Dropped on Reload` / `Reloads` averages that wastefulness per reload, with the
  denominator counting every reload including clean ones. `weapon_reload` is a discrete game event
  (confirmed against a real DGLS demo, unlike most CS2 actions this codebase tracks), so the
  collector reads `Weapon.m_iClip1`/`Weapon.m_bInReload` at each event's own tick rather than
  periodic sampling — the pre-reload clip count is frozen for the whole reload window (can't fire
  mid-reload), so the event tick itself always lands inside it. See `src/lib/parsers/reload.ts`.
- `Accuracy+` = `0.35 * Accuracy ratio` + `0.40 * Head Accuracy ratio` + `0.25 * Counter-Strafe
  ratio` (each itself `Player X` / `League Avg X`, computed on `Accuracy`/`Head Accuracy`/
  `Counter-Strafe %` from the Mechanics section below). A weighted blend rather than a sum on a
  shared point-scale like `Utility Score` — these three are fairly orthogonal skills on different
  denominators, so there's no principled single scale to weight them on directly. Once each is its
  own `1.00 = league average` ratio, blending them is apples-to-apples; the weights reflect that
  landing headshots matters most, followed by raw accuracy, with counter-strafing weighted lowest.
- `Spray+` = `Player Spray Accuracy` / `League Avg Spray Accuracy` — also its own standalone ratio
  (spraying and single-tapping are different enough mechanical skills to track independently), and
  one of `Aim+`'s two inputs.
- `Aim+` = `0.65 * Accuracy+` + `0.35 * Spray+` — the overall mechanical-skill composite, weighted
  toward `Accuracy+` since it's the broader signal (itself a three-way blend) with `Spray+` as a
  secondary contributor.

### Mechanics (raw, ungated)

Raw accuracy stats derived straight from `weapon_fire`/`player_hurt` events. "Raw" because they
aren't gated on whether the enemy was actually spotted/visible (Leetify's "Accuracy (Enemy
Spotted)"); CS2's spotted mask (`m_bSpotted`) is known-flaky, so these ship ungated first per
`docs/demo-parsing-reference.md`'s guidance on that tradeoff. `Accuracy`, `Head Accuracy`, and
`Counter-Strafe %` feed `Accuracy+`; `Spray Accuracy` feeds `Spray+`; `Accuracy+` and `Spray+`
both feed `Aim+` — see above.

- `Shots Fired` = count of gun shots fired (guns only; grenade throws, knife, and C4 don't count).
- `Accuracy` = `Shots Hit` / `Shots Fired` — guns only; grenade throws, knife, and C4 don't count
  as "shots". Hits from grenades (HE, molotov/incendiary) are excluded from `Shots Hit` the same
  way.
- `Head Accuracy` = `Headshot Hits (excl. AWP)` / `Shots Hit (excl. AWP)` — hits landing on the
  head hitgroup, independent of whether the hit was a kill (distinct from the kill-only `HS%`
  above). AWP shots are excluded from both the numerator and denominator, matching Leetify's
  Headshot Accuracy definition exactly ("Excludes shots with AWP"); general `Accuracy` still
  includes the AWP, since Leetify only carves it out of this one stat.
- Shotguns firing multiple pellets per `weapon_fire` (and wallbang penetration hitting more than
  one player) mean `Shots Fired` and `Shots Hit` aren't a strict 1:1 shot-to-hit correspondence —
  an accepted imprecision of "raw" accuracy, not a bug.
- `Counter-Strafe %` = `Counter-Strafe Good Shots` / `Counter-Strafe Shots` — rifles only
  (`RIFLE_WEAPONS` in `src/lib/parsers/counterStrafe.ts`). A shot is eligible (`Counter-Strafe
  Shots`) if the shooter wasn't crouched (`m_bDucked`) at the moment of firing; it's "good" if
  their speed at that instant was under 34% of the weapon's current max speed
  (`m_flMaxspeed`, which already factors in the held weapon's speed penalty — no separate
  per-weapon speed table needed). This parser exposes no direct velocity read, so speed is
  derived from the position delta between the fire tick and one tick earlier.
- `Spray Accuracy` = `Spray Shots Hit` / `Spray Shots Fired` — rifles only, within sequences of
  3+ consecutive shots from the same weapon (a gap of 0.25s+ between shots starts a new
  sequence; taps and short bursts under 3 shots don't count at all). Reports the league's overall
  total, not a per-rifle breakdown — a per-rifle version would need per-weapon columns or a
  child table, deferred until that's actually wanted.
- `CT Smokes Blocking %` = `Smokes Blocking Push` / `CT Smokes Thrown` — CT-side only, matching
  the CT-only scope and percentage shape of Leetify's `[CT] Smokes That Stopped a Push` (a T-side
  smoke serves a different tactical purpose — covering a plant/retake, not stopping a push — and
  isn't counted). A CT smoke counts as "blocking" if an enemy came within `SMOKE_BLOCK_RADIUS`
  (180 game units, `src/lib/parsers/smokes.ts`) of the detonation position at some sampled point
  during the smoke's life — this approximates CS2's volumetric, irregularly-shaped smoke cloud
  with a circle at roughly its actual radius, rather than Leetify's much larger 800-unit proximity
  check. Paired from the
  `smokegrenade_detonate`/`smokegrenade_expired` events via a shared `entityid` (confirmed
  against a real DGLS demo); a smoke whose round ends before it expires falls back to the
  round's end tick. This is position-based, not a true visibility/render check — see
  `docs/demo-parsing-reference.md` for why that's out of scope. The raw `Smokes Blocking Push`
  count (not the `%`) also feeds `Utility+` — see above.

### Weapon-Class and Round-Economy Breakdowns

Per-player shot/accuracy/damage/rounds breakdowns bucketed along two independent dimensions,
neither folded into any `+` formula — raw splits of the same underlying counts as the Mechanics
section, sliced a different way. Stored in their own tables (`player_match_weapon_stats`,
`player_match_economy_stats`), not `player_match_sabremetrics`, since each player has several rows
(one per bucket) rather than one. See `src/lib/parsers/weaponStats.ts`.

- **Weapon** — `player_match_weapon_stats` stores one row per (player, match, exact weapon
  classname, e.g. `ak47`), gated by `WEAPON_CATEGORY` (`src/lib/parsers/weaponClasses.ts`, the full
  CS2 gun roster) the same way `accuracy.ts`'s shots-fired/hit gating is — a grenade, knife, or C4
  event is never bucketed at all. `Shots Fired`/`Shots Hit`/`Headshot Hits`/`Damage Dealt` are the
  same guns-only counts as the Mechanics section, split by which exact weapon fired or landed the
  shot. `Rounds Played` for a weapon is the count of distinct live rounds the player fired it in at
  least once — shot-triggered, like the other counts. The weapon-class rollup
  (`pistol`/`smg`/`rifle`/`sniper`/`shotgun`) shown in the Weapons sub-tab is *derived* from `weapon`
  at query time (`WEAPON_CATEGORY[weapon]`, `getAllWeaponClassStats()`/`getMatchWeaponClassStats()`
  in `src/lib/queries/weaponStats.ts`) rather than stored as its own column, the same
  store-the-fact/derive-the-category relationship `killWeaponCategory()` already has to
  `match_kills.weapon`.
- **Round economy** — one of four tiers (`classifyEconomy()`, `src/lib/parsers/economy.ts`),
  classified per player per round, an individual read rather than a team average (Wingman's
  2-player sides make the two nearly equivalent anyway). Decided in order:
  1. `full_buy` — equipment value at or above the side's own floor: $3,800 for T, $4,400 for CT.
     Always full buy regardless of cash left over. The floor is side-specific because a CT's
     complete kit costs more than a T's (Kevlar+Helmet $1,000 vs Kevlar $650, plus a CT-only $400
     defuse kit).
  2. Short of a full buy, the round is split first by cash *remaining* after buying
     (`CCSPlayerController.CCSPlayerController_InGameMoneyServices.m_iAccount`), not equipment
     value: under $2,000 left over is `force` —
     the bank got spent down without ever completing a kit, no matter how much or little was
     actually bought.
  3. $2,000+ left over (the bank stayed healthy) splits again by equipment value: under $1,000 is
     `save` (bought next to nothing), $1,000+ is `eco` (a real partial buy, still banking money).
     Two players can land on an identical mid-tier equipment value for opposite reasons (one spent
     the bank down, one didn't) — step 2 is the distinction equipment value alone can't make.
  Equipment value comes from `CCSPlayerPawn.m_unFreezetimeEndEquipmentValue` at that round's
  freeze-time-end; remaining cash from
  `CCSPlayerController.CCSPlayerController_InGameMoneyServices.m_iAccount` at the same tick. `Rounds
  Played` for a tier is seeded directly from this classification, independent of whether the player
  fired a shot that round, unlike the weapon breakdown above — a save round with zero shots fired
  still counts as a save round played.

### Kills by Weapon

Unlike the breakdowns above, kills-by-weapon is bucketed by *individual weapon* (`ak47`, `awp`,
`knife`, …), not category, and isn't pre-aggregated at all — `match_kills` (see
[`architecture.md`](./architecture.md)) stores one row per kill, and
`Kills`/`Headshot Kills`/`No-scope Kills`/`Wallbang Kills`/`Blind Kills`/`Midair Kills`/`Deaths` per
weapon are grouped from those rows at query time (`aggregateWeaponKillStats()`,
`src/lib/queries/kills.ts`). A kill only counts toward `Kills` and its modifier counts when the
attacker is a known roster player, the attacker isn't the victim, and it isn't a teamkill
(`is_teamkill = false`); `Deaths` counts every recorded death to that weapon regardless, including
self-kills and teamkills, so the victim side of the breakdown always reflects what actually killed
the player.

Grouping is by `weaponGroupKey()` (`src/lib/parsers/weaponClasses.ts`), not the raw
`match_kills.weapon` string directly — every knife/bayonet skin CS2 reports (`bayonet`,
`knife_karambit`, `knife_m9_bayonet`, …) collapses to one `knife` bucket, so a player's knife kills
show as a single combined row instead of splitting across cosmetic skin names. Every other weapon
keeps its own key. Display text throughout the Weapons sub-tab (`weaponDisplayName()`) maps that key
to the CS2 buy-menu name players expect (`AK-47`, `USP-S`, `Desert Eagle`, …) rather than the raw
backend classname; an unrecognized key falls back to a title-cased version of itself.

`No-scope Kills` is a sniper-rifle kill fired without the scope up (`noscope`); `Wallbang Kills` is a
kill whose bullet penetrated a surface — wall, door, etc. — before landing (`wallbang`, derived from
the demo's `penetrated` surface count); `Blind Kills` is a kill where the attacker was flashed at the
moment of the kill (`blind_kill`). All three are booleans read straight off the CS2 `player_death`
event, same as `headshot`.

`Midair Kills` (`midair`) is a kill where the attacker was airborne — jumping, not touching a
surface — at the moment of the kill. Unlike the other modifiers, this isn't a `player_death` field:
`collectMidairAttackers()` (`src/lib/parsers/matchContext.ts`) reads the attacker's own
`is_airborne` tick state at the kill's exact tick via one `parseTicks()` call, since a kill's tick
isn't guaranteed to land on any other already-sampled tick set. Shared by the stats path
(`collectMatchKills()`) and the replay path (`extract.ts`'s `collectEvents()`) so it's computed
identically in both.

**Category rollup** (`aggregateKillCategoryStats()`) sums individual-weapon rows up by the same
category `killWeaponCategory()` (`src/lib/parsers/weaponClasses.ts`) resolves each weapon to — reusing
the weapon-class breakdown's category set for guns (`pistol`/`smg`/`rifle`/`sniper`/`shotgun`) plus
`melee` (knife), `utility` (grenades, molotov/incendiary, taser), and `other` for anything else
(bomb/world). This is a distinct, wider mapping from `WEAPON_CATEGORY` (guns-only, used by
`accuracy.ts`'s shots-fired/hit gating) — `killWeaponCategory()` must never be used for that gate,
since every kill weapon needs a bucket but only guns count toward accuracy.

**Favorite weapon** (`favoriteWeapon()`) is simply the weapon with the most credited kills in scope.

The Weapons sub-tab shows one filter selection's row per player at a time, picked by
`resolveWeaponFilterStat()` against a `WeaponFilter` — a real 3-way union (`kills.ts`), not an
encoded string: each player's own favorite (`{kind: 'favorite'}`), one specific weapon (`{kind:
'weapon', weapon}`, chosen from `allWeaponsWithKills()` — every weapon with at least one credited
kill in the current scope, sorted by total kills descending, already grouped so knives appear
once), or a whole category (`{kind: 'category', category}`, one of `KILL_WEAPON_CATEGORIES`,
rolled up through `aggregateKillCategoryStats()`). Only the filter `<select>` itself
(`WeaponFilterSelect`, `SabremetricsLeaderboardView.tsx`) ever encodes a `WeaponFilter` to a string,
to satisfy the HTML control's own string-valued API — every other consumer works with the union
directly. A specific-weapon or category selection with no kills/deaths in scope still renders a
zeroed row rather than being hidden, so the filter always shows every player.

Every resolved row also carries that same selection's `player_match_weapon_stats` accuracy —
`WeaponFilterStat.accuracy` (`kills.ts`), resolved by the same `resolveWeaponFilterStat()` call from
a `PlayerWeaponAccuracy` (`groupWeaponAccuracyByPlayer()`, `src/lib/queries/weaponStats.ts` — one
grouping pass over `weaponClassStats` per render, keyed by both weapon and category, so a
multi-player table looks each row up in O(1) rather than rescanning per player). `accuracy` is
`null` only when the *selection itself* has no such concept at all — a melee/utility/other weapon
or category, since CS2 tracks no shots-fired for a knife swing or grenade throw — never merely
because the count happens to be zero (a gun a player didn't fire in scope still resolves a real
zeroed `WeaponClassAggregateStat`). The two cases render differently: the Weapons sub-tab's table
shows `—` in the accuracy columns for `null`; its single-player tile view omits the five accuracy
tiles entirely rather than showing them zeroed. A `favorite` selection is the one case where
`accuracy` isn't uniform across rows in the same table — each player's own favorite weapon differs,
so one player's row might show real accuracy while another's (favorite is a knife) shows `—`.

### Flair

The Flair sub-tab surfaces the off-meta kill counts on their own, totaled across every weapon rather
than broken out per-weapon like the Weapons sub-tab (`aggregateFlairKillStats()`,
`src/lib/queries/kills.ts`): `No-scope`, `Wallbang`, `Blind`, and `Midair` sum the same-named
counters from `aggregateWeaponKillStats()` across all of a player's weapons; `Knife` is
`aggregateKillCategoryStats()`'s `melee` category total (knives/bayonets), not a separate collector.

It's also the home for the `other` category's two uncredited-death counts, `Fall Deaths` and
`C4 Deaths` — a `world` (fall damage/environmental) or `planted_c4` (bomb detonation) death never
has a real player attacker (`killWeaponCategory()`), so it's structurally a Deaths-only stat with no
Kills to show; the Weapons sub-tab's category filter hides `other` for exactly that reason
(`HIDDEN_CATEGORY_FILTERS`, `SabremetricsLeaderboardView.tsx`) rather than rendering an always-zero
Kills row. `aggregateFlairKillStats()` reads each cause's `deaths` straight off its own
`weaponGroupKey()` bucket (`world`, `planted_c4`) instead of through `aggregateKillCategoryStats()`'s
merged `other` total, so the two causes stay distinguishable in the UI.

### Economy

The Economy sub-tab shows one round-buy tier's row per player at a time
(`aggregateEconomyStats()`/`resolveEconomyStat()`, `src/lib/queries/weaponStats.ts`), over the four
fixed tiers (`save`/`eco`/`force`/`full_buy`, see [`demo-ingestion.md`](./demo-ingestion.md))
plus `ALL_ECONOMY_TIERS` (every tier summed), always picked explicitly by the tier dropdown — unlike
the Weapons sub-tab's favorite-or-specific picker, there's no "most played" default among the four
real tiers, since full-buy rounds dominate most matches and a "most played" default would just
resolve to full-buy for nearly every player anyway (the picker's actual default is the combined
`ALL_ECONOMY_TIERS` view instead). Since the tier set is fixed and game-defined rather than derived
from what a player happened to use, a tier with no rounds played still renders a zeroed row rather
than being hidden or omitted from the picker. The selected
tier is named once by the dropdown, not repeated as its own column — every other column's tooltip
names it instead (e.g. "Rounds played at Full Buy"). `Damage/Round` =
`damage_dealt / rounds_played` for the resolved tier — `rounds_played` is seeded from the round's
own economy classification, not shot-triggered, so it includes rounds the player never fired a shot
in. `W-L` = `rounds_won` – (`rounds_played` - `rounds_won`) — `rounds_won` comes from
`getEconomyRoundWins()` (`src/lib/queries/weaponStats.ts`), which joins `match_round_economy`'s
per-round tier to that round's own winner (`match_rounds`) via the player's side that round
(`faction` + `shirts_side`); `player_match_economy_stats` itself only sums `rounds_played`, not how
many of those were won, so this is a separate round-level join rather than a stored column. Surfaced
on the player/statistics/season pages (season-scoped `getAllEconomyStats()`) and the match page
(`getMatchEconomyStats()`), the same season/match split `getAllWeaponClassStats()`/
`getMatchWeaponClassStats()` use for the Weapons sub-tab.

On the match page only, the Economy sub-tab also shows `RoundEconomyChart` — one line per player
plotting equipment value (`match_round_economy.equipment_value`) across every live round, plus a
solid team-total line per team summing its two players — colored and grouped by each player's
match-long display side rather than SHIRTS/SKINS identity (same convention as
`Scoreboard`/`TeamHeader`). Solid marks the team total apart from the individual lines it's a sum
of; the two teammates are further told apart from each other by pattern — one dashed, one dotted —
on top of genuinely distinct hues matching CS2's own selectable player colors (blue/green on CT,
orange/yellow on T) rather than a tint of one base color. The first teammate on a side shares its
team-total line's own color, telling the two apart by stroke style rather than color alone. Kills
that round are marked directly on the line (a
filled dot sized to the kill count); money is read from a tooltip rather than a second plotted
axis, keeping the chart to one visual channel (money) per player — hovering/clicking a round
number along the bottom axis shows every line's value for that round, while hovering one
player/team marker directly shows just that line's own value. Each round's
background is tinted by the *team* that won it (`matches.round_history`), mapped through that
team's own fixed display color rather than the round's actual (half-swapping) side, so a band's
color always agrees with the line color of the team it credits. `round_history[].n` and
`match_round_economy.round_number` are the same unrenumbered engine round identity
(`total_rounds_played`, see `buildRoundSides()` in `src/lib/parsers/roundSides.ts`), so the two join
directly with no offset math despite `RoundHistoryStrip`'s own display renumbering elsewhere. Fed by
`getMatchRoundEconomy()` (`src/lib/queries/roundEconomy.ts`), the round-grain counterpart of
`getMatchEconomyStats()`'s tier-bucketed aggregate above — a season/career caller never wires this,
since there's no single round sequence to plot across multiple matches.

`AggregatedSab` (`aggregateRows()`, `src/lib/queries/sabremetrics.ts`) carries `kills`/`deaths`/
`assists`/`damage`/`headshot_kills` as merged totals *and* their raw `_ct`/`_t` halves side by side
— the merged fields are simply the two halves summed, not a separately-tracked value. There is no
sabremetrics sub-tab showing the `_ct`/`_t` halves at season/career grain; the same underlying split
is only surfaced per-match, via the box score's CT/T checkboxes (`MatchTabView.tsx`'s `Scoreboard`),
which toggle which side's numbers replace the merged column for that one match.

### Player Rating

A weighted sabremetric composite for individual performance, on the same 1.00-centered scale as
every `+` stat it is built from (1.00 = league average). Independent from the
[EHOG skill rating](ehog.md), which is match-outcome-based (OpenSkill). Implemented by
`computePlayerRating()` in `src/lib/queries/sabremetrics.ts`, alongside `computePlusStats()`.

Shown as the sortable `Rating` column (the default sort) of the Stats Plus table and as the first
tile of the single-player Stats Plus grid in `SabremetricsLeaderboardView`, at two decimals on the
1.00-centered scale (no 0-100 rescale). It is not on the player hover card, which has no cheap
league-wide baseline.

```
Player Rating = 1.00
  + 0.30(KAST+ - 1)
  + 0.20(ADR+ - 1)
  + 0.10(KPR+ - 1)
  + 0.10(K/D+ - 1)
  + 0.10(Trade+ - 1)
  + 0.10(Clutch+ - 1)
  + 0.10(Choke+ - 1)
  + 0.10(Objective+ - 1)
  + 0.10(Utility+ - 1)
  + 0.10(Aim+ - 1)
```

`Aim+` already blends in `Spray+`, so there is no separate `Spray+` term (it would double-count).

#### Role ratings (not yet implemented)

Entry, Anchor and Setup ratings are specified below but not computed anywhere yet; their weights
are not final.

```
Entry Rating = 1.00
  + 0.35(Entry+ - 1)
  + 0.20(KPR+ - 1)
  + 0.20(ADR+ - 1)
  + 0.15(KAST+ - 1)
  + 0.10(K/D+ - 1)
```

```
Anchor Rating = 1.00
  + 0.50(KPR+ - 1)
  + 0.40(Clutch+ - 1)
  + 0.15(ADR+ - 1)
  + 0.15(KAST+ - 1)
  + 0.10(Objective+ - 1)
  + 0.50(DPR+ - 1)
  + 0.20(Choke+ - 1)
```

```
Setup Rating = 1.00
  + 0.50(APR+ - 1)
  + 0.40(Utility+ - 1)
  + 0.10(Objective+ - 1)
  - 10 * Teamflash seconds
```

## Canonical Regular Season Ranking

The default sort order for every regular-season and career leaderboard: **Wins → RWR% → ADR**,
all descending. Applying all three keys in sequence avoids overweighting any single metric and
produces a stable, consistent ordering across views.

Implemented by `canonicalSort(rows)` in `src/lib/util.ts`; rows that carry the three values as
`wins` / `rwr` / `adr` (per-map aggregates) use `canonicalSortValues()`, the same ordering.
Use it everywhere regular-season or
career player rows are ranked — never sort by ADR alone.

Wins are raw counts, not a rate, so the ranking is fair only when everyone plays about the same
number of matches. The regular-season generator (`buildSeasonSchedule()`,
`src/lib/season-schedule.ts`) keeps every player's match count within one of everyone else's:
exactly equal when the season's total appearances divide by the roster size, and one apart
otherwise (roster size mod 4 = 2, where each week's doubleheader adds two extra appearances). That
one-match spread is accepted rather than ranking by win rate. Hand-edits in the Schedule Editor can
still change the counts.

Which players take the short count rotates across seasons. The short seeds are fixed per roster
size, so `buildRosterSchedule()` (`src/lib/season-schedule-engine.ts`) orders the roster before
mapping seeds to players: those with the most past short seasons take the full-count seeds, and ties
keep roster order. `getShortCountHistory()` (`src/lib/queries/leaderboard.ts`) supplies the counts (the `shortCounts` of `getLedgerSeed()`'s `LedgerSeed`) —
archived regular seasons where match counts were uneven and the player sat on the minimum; gauntlet
and in-progress seasons don't count.

### Gauntlet history in schedule generation

A player's gauntlet play carries into regular-season schedule generation through **side balance
only**. `getSideBalance()` (`src/lib/queries/leaderboard.ts`) sums Shirts minus Skins over every
played match, regular season and gauntlet alike, and both engines label sides against it: the round
robin through `getLedgerSeed()`'s `sideBalance`, the format planner through `LedgerSeed.sideBalance`
(`getScheduleLabData()`, `planNextStage()`). A side is a side wherever it was played, and labelling
never changes who plays whom, so the carry costs nothing else.

Nothing else reads the gauntlet:

| Input | Reads the gauntlet? | Why |
|---|---|---|
| Side balance (`getSideBalance()`) | Yes | Every match a player has played counts toward how far they lean to one side. |
| Short-count rotation (`getShortCountHistory()`) | No | Gauntlet appearances depend on how far a player advances, not on the schedule, so they say nothing about who the generator shorted. |
| Doubleheader donors (`pickDonorTeam()` / `pickDonorPlayer()`, `gamesPerSeed()`) | No | They balance match counts inside the season being built and read no history at all. |
| The format planner's game counts and pair history (`LedgerSeed.matches`, played stages) | No | They come from the season's own played stages, or a scrim night's earlier matches; `getLedgerSeed()` passes no earlier matches. |
| Teammate/opponent variety, byes, seed order | No | A gauntlet's pods are fixed by seeding and results, not chosen for variety, and they reach only the players who advance; steering the next season's pairings from them would favor or penalize players for their playoff run. |

`queries-ledger-seed.test.ts` pins this: a balance skewed only by gauntlet play moves each engine's
Shirts/Skins labels and leaves its matchups and the short-count rotation unchanged.

## Canonical Gauntlet Ranking

The official finish order for a completed gauntlet. Used by the leaderboard table on
the season page's Gauntlet view and matches the podium displayed by `GauntletStandings`.

| Place | Condition |
|-------|-----------|
| 1st   | 2-0 record in the final round |
| 2nd   | 1-1 in the final round, higher RWR% (then ADR) across all final-round matches |
| 3rd   | 1-1 in the final round, lower RWR% (then ADR) across all final-round matches |
| 4th   | 0-2 in the final round |
| 5th+  | Eliminated before the final round; sorted by latest round reached (higher = better rank), tiebreak by win rate in that round, then RWR%, then ADR in that round (all descending) |

Round reached is the primary axis: a player who advanced further always outranks one eliminated
earlier. The stat tiebreaks (RWR% then ADR) only order players *within* the same round, and are
always computed from the specific round in which the placement is decided, not from overall gauntlet
stats. ADR is round-weighted so it aggregates correctly across a round's matches.

`canonicalGauntletRankMap()` is computed once per season page (`SeasonTabView`) and passed down as a
prop to `GauntletStandings` (its podium), `LeaderboardTable` (`canonicalRanking`), and
`GauntletRoundsList` (its final round's champion styling) — none of the three recomputes it from its
own copy of the rounds, so they can't drift apart or disagree about whether the gauntlet is even
complete yet.

`canonicalGauntletRankMap()` takes the bracket's real final round number as an explicit second
argument (`finalRoundNumberOf(bracketShape)`, from `getGauntletBracketShape()`) rather than inferring
it from the `rounds` list itself — that number is trusted over anything in `rounds`, so it correctly
returns no ranking when the bracket's true final round hasn't materialized as a scheduled week yet,
even though `rounds` (real, scheduled rounds only) has nothing flagged final in that case. `rounds`
itself is passed raw and unpadded for ranking; no placeholder round is needed for this.

Returns no ranking while the gauntlet is incomplete (final round not fully played, or not yet
scheduled).

Implemented by `canonicalGauntletRankMap(rounds, finalRoundNumber)` in `src/lib/gauntlet-ranking.ts`.
Pass the result as the `canonicalRanking` prop to `LeaderboardTable` and the `rankMap` prop to
`GauntletStandings` and `GauntletRoundsList` anywhere gauntlet leaderboards are ranked.

## Group Scorecards

The week, round and group pages each show a **scorecard**: one row per player who played, with the exact values the ranking uses. Every scorecard — and `canonicalGauntletRankMap()` — rolls matches up through one function, `aggregatePlayerRecords()` (`src/lib/group-scorecard.ts`): wins/losses, win rate, kills/assists/deaths, rounds won/played, RWR% (`deriveRwr()`), and ADR (`deriveAdr()`). Each stat contributes its own raw `damage`, `rounds_won` and `rounds_played` from `player_match_stats`, so ADR is `Σ damage / Σ rounds_played` exactly as the season leaderboard computes it, and a player who joined a demo late is weighted by the rounds they were in. A stat without parsed rounds (`rounds_played` of 0) falls back to the rounds the final score implies and the rounded per-match `adr` times those rounds. Unplayed matches are skipped. `deriveGroupScorecard(matches, rule)` then orders the rows by one of two rules:

| Rule | Order | Used by |
|---|---|---|
| `wins` | Wins → RWR% → ADR, via `canonicalSort()` itself | A regular-season week |
| `win_rate` | Win rate → RWR% → ADR (win rate, not raw wins, so players who played a different number of games compare fairly) | A gauntlet group; the canonical gauntlet ranking's final round and per-round tiebreaks |

Exact ties keep first-appearance order; a gauntlet group's display then falls back to seed, and lists occupants in seed order, unranked, until a game is played.

- **Week scorecard** — also shows each player's season-standings rank after the week and how it moved from the week before (`rankMovementForWeek()`, `src/lib/season-standings.ts`); week 1 has nothing to move from, so it shows no movement column. The week's bye player is listed too, last, as 0-0 with dashes for the stats; their season rank still shows, since it can move on others' results. That rank is the `wins` rule (`compareRecords('wins')`, i.e. `canonicalSort()`) over the same `aggregatePlayerRecords()` rollup of every match through the week — the same totals the season leaderboard aggregates — over players with at least one played match by then. Standings are cumulative, so the page reads the weeks up to and including this one, never later ones.
- **Group scorecard** — shows the seed (the player's original `source_seed`) and a Result: once every game in a non-final pod is played, `podAdvances()` marks who advances (`single`: won every game; `wildcard`: won at least one — the rule `resolveAndPropagate()` applies) and who is eliminated. In the final pod the rows show places 1st–4th and a Champion badge instead.

## Gauntlet Seeding Projection

The gold-bye/red-drop row tint on a regular season's own leaderboard — never shown on a gauntlet
season's own leaderboard, which gets a podium once complete instead (`GauntletStandings`) and has
nothing worth tinting rows for before then. Sourced one of two ways, in preference order, both
feeding the same `gauntletSeeding` prop on `LeaderboardTable`:

- **Real bracket, if the season has one.** Once the season's gauntlet has a real,
  materialized bracket (`getGauntletBracketShape()`), the tint is read straight off it, regardless of
  either season's status — a player whose only seed-sourced pod slot lands in the final pod itself
  has a real bye (gold). A seed-sourced slot in an intermediate round (later than round 1 but not the
  final) still plays that round, so it isn't a bye. This reflects reality even if the bracket was
  hand-edited away from the shape `buildGauntletBracket()` would have produced (see the Gauntlet
  Bracket Generation section below for what "hand-edited" can mean here) — a real bracket is never
  wrong to prefer over a guess. There's no "won't qualify" case in this source, since a gauntlet's own
  bracket only ever contains players who already qualified into it. `SeasonTabView.tsx` reads this
  directly off `gauntletBracketShape`.

- **Live projection, otherwise.** While the regular season is still *ACTIVE* and the bracket isn't
  seeded yet, a live preview of where each player would land if it were seeded from the current
  standings today. When the gauntlet already has its unseeded bracket shape (built at go-live, or
  locked in by hand in the pod editor), the projection reads that shape through
  `seedPlacementsBySeed(pods, N)`: a seed with a seed slot in the final pod is a bye, a seed with no
  seed slot won't qualify, and everyone else plays the round its slot is in. Without a stored shape it
  falls back to the standard bracket for the current standings, below. Seed 1 is the canonical-sort leader, seed N the canonical-sort last place, same
  convention `buildGauntletBracket(N)` itself uses. For a qualifier count `N` = the current
  leaderboard's length (matching exactly what `tryBuildGauntletShape()` uses when it later builds the
  real bracket):

  | Outcome | Condition |
  |---------|-----------|
  | Bye (gold) | The seed's bracket-entry slot is the final pod itself |
  | Won't qualify (red) | The seed is in `buildGauntletBracket(N)`'s `drops` — too many qualifiers for this bracket size, so the bottom seeds don't fit |
  | Playing round 1 (or an intermediate round) | Everyone else — placed straight into a round-1 pod, or (in the N≤7 rest ladder / N=12 shapes) into an intermediate round it still has to play |

  Every seed's projected round and pod are fully determined by `N` alone (no player-vs-player
  uncertainty). Returns no projection for a qualifier count `buildGauntletBracket` doesn't support
  (outside 4-20). Implemented by `projectGauntletSeeding(qualifierCount)` in
  `src/lib/gauntlet-bracket.ts`, which runs `seedPlacementsBySeed()` over the planned pods; `SeasonTabView.tsx` zips that
  against the current standings (already in canonical-sort order) to key it by `player_id`.
  The Gauntlet Preview tool (`/tools/gauntlet-preview`) shows the same projection for any qualifier
  count, one row per seed: bye, plays in (with the round and group it enters), or won't qualify
  (`buildGauntletPreview()`, `src/lib/gauntlet-preview.ts`).

Once the regular season itself is archived, medal tinting (`showMedals`) still only takes over when
neither source above has data — matching the general LeaderboardTable rule that seed tinting always
wins over medal tinting when both are available.

## Narrative Metrics

Metrics derived from pairing-specific data

Both ratings are a weighted sum of terms, in points out of 100, divided by the best pair's sum in
the league, so the best pair reads 100 (`duoBlendedScorer()` / `rivalBlendedScorer()`,
`src/lib/h2h-ratings.ts`). The breakdown tooltips (`duoBreakdownScorer()` /
`rivalBreakdownScorer()`) print each term's points against its weight and the pair's total against
the best pair's, from the same term functions the ratings use.

Two ideas run through both:

- **Volume counts.** Games together (or meetings) is a term in its own right, so a pair that has
  played many games ranks above one that has played once or twice.
- **Thin samples are shrunk.** Confidence in a pair is `g / (g + K)` with `K = 16`. The win-rate,
  round-win-rate and closeness terms are scaled by that confidence relative to the most-played
  pair's, and the odds, lift and upset terms use `g + K` as their divisor, so one lucky game cannot
  outrank a long history.

**Friends Rating** = 25 games + 15 win rate + 15 round win rate + 30 odds + 15 lift, over the best duo's

- `games` = 25 * games / maxGames
- `winRate` = 15 * settled * (winRate / maxWinRate), where `winRate` = games won / games played
- `rwr` = 15 * settled * (rwr / maxRwr), where `rwr` = rounds won / rounds played, unrounded
- `settled` = confidence(games) / confidence(maxGames)
- `odds` = 30 * min(1, max(0, winsAboveExpected / (games + K)) / 0.15)
- `lift` = 15 * min(1, max(0, adrLift * confidence(games)) / 0.10)
- every `max…` is the highest value of any duo in the league

`winsAboveExpected` is the duo's wins minus the wins their pre-match odds predicted: the sum over
their games of (1 if they won, else 0) minus their team's pre-match win probability, the frozen
`matches.pre_match_win_prob` ([`ehog.md`](./ehog.md)). A game with no stored prediction adds 0.
`adrLift` is the mean of the two players' ADR in the games they played together over their own ADR
in every other game under the page's season selection, minus 1 (a player with no other games counts
0). A negative `odds` or `lift` earns 0 rather than subtracting.

Every ADR `computeH2H()` returns is summed damage over summed rounds played; a duo's combined ADR is
the two players' ADRs added together.

The "other games" are each player's baseline, their damage and rounds played (`computeH2H()`'s
optional `adrBaseline`). A page that holds the whole league's matches (Statistics, a map page,
`getH2HData()`) omits it and the baseline is summed from those matches. The player page holds only
the viewed player's matches, where every game of a partner is a game with the viewed player, so it
passes the league-wide baseline instead: `getPlayerSeasonDamageTotals()` (`src/lib/queries/player.ts`)
returns every player's damage and rounds played per season, and `adrBaselineFor()`
(`src/lib/h2h.ts`) sums the rows the page's season filter includes. A partner's lift there is their
ADR with the viewed player over their ADR in all their other games. Ratings on the player page are
still normalised against that player's own duos (the best of them reads 100).

`H2HSection`'s Best Friends rows show a **KDA** column for context (`duoAvgKda()`,
`src/lib/h2h.ts`): the mean of the two players' own KDA, (kills + assists) / deaths via
`deriveKda()` (just kills + assists when a player has no deaths), over the games they played
together. It is not the pair's pooled kills + assists over pooled deaths, and it is not part of the
rating, whose performance term uses ADR. The compact home Top duos rows omit it.

**Rival Rating** = (30 meetings + 20 win closeness + 20 round closeness + 30 upsets) * evenness², over the best rivalry's

- `meetings` = 30 * meetings / maxMeetings
- `winCloseness` = 20 * settled * (1 - winDiff / maxWinDiff), where `winDiff` = |aWins - bWins|
- `roundCloseness` = 20 * settled * (1 - roundDiffPerGame / maxRoundDiff), where `roundDiffPerGame`
  = |aRoundsWon - bRoundsWon| / meetings
- `settled` = confidence(meetings) / confidence(maxMeetings)
- `upsets` = 30 * min(1, (2 * min(aUpsetScore, bUpsetScore) / (meetings + K)) / 0.05)
- `evenness` = 1 - winDiff / meetings
- every `max…` is the highest value of any rivalry in the league (`maxWinDiff` and `maxRoundDiff`
  are at least 1)

A win as the pre-match underdog adds `1 - 2p` to its side's upset score, where `p` is that team's
pre-match win probability (a favourite's win, a loss, or a game with no stored prediction adds 0).
Only the weaker side's score counts, so a rivalry earns upset points when both players land upsets
on each other. Squaring the evenness means a rivalry only rates highly when the record is close: a
lopsided one is scaled down hard whatever its volume, and a single meeting (never even) rates 0
(`rivalEvenness()`, `src/lib/h2h.ts`). `aUpsetWins` / `bUpsetWins` count the meetings each side won
as the underdog, the figure the matchup view shows beside the score-weighted upsets term.

### Pairing rankings and personal matchups

The home page's **Top duos** and **Hottest Rivalries** list the three highest-rated pairs, and
`H2HSection`'s "Best Friends" / "Closest Rivals" cards the top five: both rank through `rankDuos()` /
`rankRivals()` (`src/lib/h2h-ratings.ts`) on the Friends Rating and Rival Rating above, each shown
as the 0–100 rating rounded down (`ratingPoints()`), so only the best pair reads 100 and two close
pairs never share a number by rounding up. Only pairs that have played together (duos) are ranked;
rivals are ranked only when their rating is above 0, so a pair with one meeting or a sweep never
appears and a league where every pair is in that state ranks no rivals (the lists show an empty
state). Equal ratings keep input order.

A player's own two matchups on the home page's **My Stats** are computed from the same data:

- **Best friend** (`bestFriendOf()`) — the partner with the highest Friends Rating among the duos
  the player is in, shown with their record together. Ties go to more games together, then the
  lower player id.
- **Worst nightmare** (`worstNightmareOf()`) — the opponent the player has lost to most, by margin:
  losses minus wins against that opponent. Only an opponent with a positive margin (they have beaten
  the player more often than the player has beaten them) qualifies, so a player with no losing
  matchup has none. Ties go to more meetings, then the lower player id.

## Home Page

Figures that appear only on the home page.

**Form** (the standings column) — a player's most recent results in the standings' season, newest
first, up to five (`FORM_LENGTH`), as `W` / `L`. Only the season's played matches count (the
`isPlayedScore()` gate); "newest" is by week then match number, the order the
player page's "Last 5" uses. `buildSeasonForm()` / `getSeasonForm()` in
`src/lib/queries/leaderboard.ts`.

**Position change** (beside the rank, on a live season's standings here and on the season hub) —
places moved since the end of the previous week: `▲n` in green, `▼n` in red, nothing for no move.
"This week" is the latest week with a played match; the standings through it and through the week
before are both ranked by `rankPlayersThroughWeek()` (`src/lib/season-standings.ts`), the ranking
the week pages' movement column uses. A player with no match before this week has no earlier rank
and shows nothing. Nothing shows until a second week has a played match.
`rankChangesSinceLastWeek()` computes it from the season schedule; `RankChange` renders it.

**My Stats** — career figures for the signed-in player. **EHOG** is the current rating
(`getCurrentEhogRating()`, [`ehog.md`](./ehog.md)), colored by its tier like the leaderboard's EHOG
column. **W-L**, **KDA** and **ADR** come from the player's row of the combined regular and gauntlet
career leaderboard (`getMergedCareerLeaderboard()`: `mergeLeaderboardRows()` of
`getCareerLeaderboard()` and `getGauntletStats().career`, the Statistics page's default view). **KDA** is (kills + assists) per
death, or kills + assists when there are no deaths (`deriveKda()` in `src/lib/util.ts`); the KDA
tile also shows the kills-only [K/D](#kill-stats) beneath it, the figure the stat tables use.
**Match history** lists the last five played matches (`lastPlayed()`,
`src/lib/queries/player.ts`) with the stored `final_score`, shirts first, as every match card shows
it. The matches come from `getPlayerRecent()`, which places each of the player's matches by its
score, week and season alone, then reads the full stat rows, match rows and rosters for just those five
and the next upcoming match rather than the player's whole history. `buildMyStats()` in
`src/lib/queries/myStats.ts`.

**Standings season** — the first active regular season; with none active, the latest finished one
(highest season number). `resolveHomeSeasons()` in `src/lib/queries/seasons.ts`, which also picks the Upcoming panel's season.

**Upcoming / To Be Scheduled** — see `getHomeGames()` in `src/lib/queries/home.ts` (given the `resolveHomeSeasons()` result). A regular
season shows every scheduled unplayed match plus the unscheduled ones in its current week
(`getUpcomingGames()`); a gauntlet has no weeks, so every unscheduled bracket match counts. The
Upcoming heading links to the current week's page (`findCurrentWeek()`) or, for a gauntlet,
the first round with an unplayed match (`findCurrentGauntletRound()`).

## Season Recap

The Recap tab's figures (`buildSeasonRecap()`, `src/lib/season-recap.ts`). They cover the regular
season's played matches unless they are the gauntlet's.

**Masthead** — the dates are the earliest and latest `scheduled_at` among played games of either phase.
The champion is `getAllGauntletSummaries()`'s.

**Podium** — the champion, then the next two by [canonical order](#canonical-regular-season-ranking) over
the gauntlet final's games; with no gauntlet, the regular season's top three.

**Season facts** — *Shirts won* counts games where SHIRTS scored more. *Longest / shortest map* are by average rounds per game, over maps played at least
twice, names compared case-insensitively.

**Quick Hits** — each category says whether its values are totals, averages or single-game figures, and
shows its leader and the next two values; players whose values display
alike are tied. Totals and [rates](#basic-stats) come from the standings rows. *Most Dmg/Game* is damage
per match played and *Longest* and *Shortest Avg Game* rank rounds played per match
played, from the top and the bottom. Rate categories and the
"least" categories take only players with at least half as many matches as the busiest player
(rounded up).

**Single-game highs** — *Kills*, *Damage* and *Deaths in a Win* rank single player lines: the top value and
the next two. A value set in exactly one game links to it.

**EHOG** — each player's rating after their last rated match of the season, either phase.

**Superlatives** — the public vote tallies. Three or more nominees sharing the lowest count, below the
leader, show as one "N others" bar.

**Timeline** — a week appears when the standings' leader changes (canonical order over the games so
far) or it holds a notable game. Notable games are marked: ⏱️ overtime (more rounds than regulation
allows), 🏃 marathon (the first game with the most rounds) and 🧹 shutout (the losers won no rounds). The marathon isn't also marked overtime. A
change of leader names the new leader's win that week and the outgoing leader's loss; when the outgoing
leader didn't lose, it gives the first canonical key the two differ on (wins, RWR%, ADR) with both
values. A match the timeline mentions is linked and written as score and map. A week names each notable
game once: when the change of leader mentions it, that sentence carries the callout and names both sides,
and the game gets no line of its own. The gauntlet follows the
weeks as one stop: each round's groups with every player's W-L, those who played in a later round or won
the title first and highlighted, with 🏆 on the champion and an ⏱️ line under a group for each of its overtime games.

**Storylines** — generated slides, in the order Streaks, Fast Start, Second-Half Surge, Leveled Up, Lights
Out, each with its figures in a table, and a separate winning-margin section:

| Card | Rule |
|---|---|
| The Games | Average winning margin, games won by 9 or more, games within 3, and overtime games (more rounds than regulation allows at the season's `target_win_rounds`), shown as figure tiles |
| Streaks | The longest winning and losing runs over a player's own games (byes don't break one), 3 games or more, with everyone who holds each and any other run of 5 or more |
| Second-Half Surge | Biggest gain from the first half to the second in win rate plus RWR% (percentage points), among players who rose in both; ADR gain separates ties |
| Leveled Up | Biggest ADR gain among players whose K/D also rose, other than the surge card's |
| Fast Start | Highest first-half K/D, unless that player has the surge or Leveled Up slide |
| Lights Out | The five highest single-game ADRs as stored on the match (damage per round orders equal ones), each with K-D, that game's RWR% and its match; the first is the headline, the rest are listed under "Also notable" |

The season's halves split at half the last played week, rounded down. The half cards compare each half's
W-L, win rate, RWR%, K/D and ADR, and take players with at least two matches in each half.

## Season Subplots

`findSubplots()` (`src/lib/season-subplots.ts`) derives a season's subplots, the recap's Call Outs cards, from its standings, its
schedule and its gauntlet rounds.

| Subplot | Rule |
|---|---|
| Redemption | The win that ended a run of 4 or more straight losses over a player's own games, regular season then gauntlet; longest run first, each player once. A run that is never broken is left out |
| Deep run | A player who advanced 2 or more gauntlet rounds (played a round, then a later one); most advancements first, then most gauntlet rounds won |
| Gauntlet hero | A player with at least half as many matches as the busiest, whose ADR and K/D over 2 or more gauntlet games are both above their regular-season figures; biggest ADR gain first |
| Better than the record / Winning anyway | Among players with at least half as many matches as the busiest: place and ADR rank at least a third of them apart (and at least 3 places), with the place in the bottom half for the first and the top half for the second; widest gap first. Equal ADRs share a rank. The finish and ADR rank shown count everyone in the standings |
| The one that got away / One to remember | Exactly one loss, or one win, in 6 or more matches; most matches first |
| Unbeaten together / Bad chemistry | A pair who won, or lost, every game as teammates, gauntlet included |
| Nemesis | A player who lost every game against one opponent, gauntlet included |

Teammate records count only in a season where some pair teamed up more than twice. A pair needs more than half the most games any pair had that way (as teammates, or as opponents) in the
season, and at least 2. Each category is a card of up to five entries, strongest first: a player category headlines its first
and tables the rest, and a pair category is a table alone. A category
with none is left out.

Each card sets its headline beside the figures that explain it: Redemption, the losing run against the
game that ended it; Deep run and Gauntlet hero, the regular season against the gauntlet; the only-win
and only-loss cards, that game against the rest of the season; the ADR cards, the player against the
regulars' average, teammates' ADR included; the pair cards, the two players over the games the record
covers.
