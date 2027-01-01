import type { CompletenessRequirement } from './season-schedule-validation';

export type SeasonStatus = 'UPCOMING' | 'ACTIVE' | 'ARCHIVED';
export type Faction = 'SHIRTS' | 'SKINS';

/** A match's 2D-replay job status — gates the Recap tab's 2D Replay/Heatmap/Pathing UI. */
export type ReplayStatus = 'none' | 'queued' | 'running' | 'ready' | 'failed';

/** A season's two phases: `regular` (round-robin weeks) and `playoffs` (the gauntlet). */
export type PhaseName = 'regular' | 'playoffs';

/** One phase of a season (a `season_phases` row): what the regular season and the playoffs each set. */
export interface SeasonPhase {
  status: SeasonStatus;
  start_date: string | null;
  target_win_rounds: number;
  /** The pick/ban format its matches use: a `VETO_FORMATS` name (`vetoFormat()`, `src/lib/veto.ts`). */
  veto_format: string;
  /** The stored settings the phase was planned with, as JSON (null when planned another way): a
   * `SeasonFormatSettings` for the regular phase (check it with `isFormatSettings()`), a
   * `PlayoffsPhase` for the playoffs (`storedPlayoffsPhase()`). */
  format_settings: unknown;
  /** The week count of each regular-season stage planned so far; null when there are no stored settings. */
  format_stage_weeks: number[] | null;
}

export interface Season {
  id: number;
  name: string;
  buy_in_amount: number | null;
  /** Closed to player signups; admins still edit the roster. */
  roster_locked: boolean;
  /** The pool both phases pick and ban from. */
  map_pool: string[] | null;
  /** What the season's schedule draft must cover before it can be confirmed. */
  schedule_requirement: CompletenessRequirement;
  regular: SeasonPhase;
  /** Null until the season's gauntlet is built. */
  playoffs: SeasonPhase | null;
}

export interface Week {
  id: number;
  season_id: number;
  week_number: number;
  /** Which phase the week belongs to; a playoffs week is a bracket round. */
  phase: PhaseName;
}

/** How a single round was won. Drives the round-history strip icon. */
export type RoundCondition = 'elim' | 'bomb' | 'defuse' | 'time';

/** One round's outcome, for the CS2-scoreboard-style round-history strip. */
export interface RoundHistoryEntry {
  /** The raw, unrenumbered engine round identity (`total_rounds_played` at that round's
   *  `round_end`) — NOT guaranteed to start at 1; a stray knife round before the live match shifts
   *  every real round's `n` up by however many preceded it (see `buildRoundSides()` in
   *  `src/lib/parsers/roundSides.ts`). `RoundHistoryStrip.tsx` renumbers this for display
   *  (`realRound()`). This is the same numbering `match_rounds`/`match_kills`/
   *  `match_round_economy`/`match_damage_events`'s own `round_number` uses, so any of those join
   *  directly against this field with no offset math (e.g. `RoundEconomyChart`'s win/loss bands). */
  n: number;
  winner: 'SHIRTS' | 'SKINS'; // winning team (drives vertical track)
  side: 'CT' | 'T';           // winning side (drives tile color)
  condition: RoundCondition;  // how the round was won (drives icon)
}

/** A league match. A scrim match (`matches.scrim_night_id` set, no week) never comes through the league
 *  reads that return this type — see `onlyLeagueMatches()` (`queries/_shared.ts`). */
export interface Match {
  id: number;
  week_id: number;
  match_number: number;
  final_score: string | null;
  skins_pick: string | null;
  shirts_ban: string | null;
  shirts_ban2: string | null;
  skins_ban1: string | null;
  skins_ban2: string | null;
  shirts_pick: string | null;
  skins_starting_side: 'CT' | 'T' | null;
  is_playoff_game: boolean;
  is_feature_match: boolean;
  pre_match_win_prob: number | null;
  pre_match_win_prob_formula_version: string | null;
  scheduled_at: string | null;
  round_history: RoundHistoryEntry[] | null;
  /** Rounds per overtime half (`mp_overtime_maxrounds / 2`), inferred from the match's demo; `null`
   *  until a demo with overtime has been parsed (read as `DEFAULT_OT_ROUNDS_PER_HALF`). */
  ot_rounds_per_half?: number | null;
  recording_url: string | null;
  /** Optional because older environments may predate the column (see `docs/replay.md`). */
  replay_status?: ReplayStatus | null;
  /** Set when the match is one of a pod's two games: both share the pod's number within the week. */
  pod_number?: number | null;
  /** The division the match is played in; null for a season without divisions. */
  division?: number | null;
}

export interface Player {
  id: number;
  name: string;
  discord_id: string | null;
  /** The player's cosmetic name-color Discord role — `null` if unlinked or not yet created. */
  discord_name_role_id: string | null;
  steam_id: string | null;
  steam_nickname: string | null;
  steam_avatar_url: string | null;
  steam_refreshed_at: string | null;
  is_admin: boolean;
  seed_ehog: number | null;
  /** When `name` last changed (either route) — the atomic-conditional-update gate for the
   * self-service rename cooldown; `null` for a player who's never been renamed. */
  name_changed_at: string | null;
}

/** One row per player on a season's roster — explicit since a season with no matches yet has no
 * roster derivable from `player_match_stats`. Unique per `(season_id, player_id)`. */
export interface SeasonPlayer {
  id: number;
  season_id: number;
  player_id: number;
}

/** A regular season's editable matchup draft — mirrors `Week`/`Match` in shape (its byes live in
 * `season_schedule_draft_byes`, as a real week's do in `week_byes`) but lives in its own tables
 * until confirmed, so generating or hand-editing it never touches real `weeks`/`matches` rows. See
 * `season-schedule.ts` / `season-schedule-engine.ts` for generation and
 * `season-schedule-draft-engine.ts` for persistence. */
export interface SeasonScheduleDraftWeek {
  id: number;
  season_id: number;
  week_number: number;
}

export interface SeasonScheduleDraftMatch {
  id: number;
  draft_week_id: number;
  match_number: number;
  shirts_player1_id: number;
  shirts_player2_id: number;
  skins_player1_id: number;
  skins_player2_id: number;
  pod_number: number | null;
  division: number | null;
}

export interface PlayerMatchStat {
  id: number;
  match_id: number;
  player_id: number;
  faction: Faction;
  kills: number;
  assists: number;
  deaths: number;
  adr: number;
  damage: number;
  rounds_played: number;
  rounds_won: number;
  is_win: boolean;
}

export interface LeaderboardRow {
  season_id: number;
  player_id: number;
  player_name: string;
  matches_played: number;
  matches_won: number;
  matches_lost: number;
  win_rate_percentage: number;
  total_kills: number;
  total_assists: number;    // not in DB view — augmented from player_match_stats
  total_deaths: number;
  kd_ratio: number;
  total_damage: number;
  total_rounds_played: number;
  total_rounds_won: number; // not in DB view — augmented from player_match_stats
  rwr_percentage: number;   // derived: total_rounds_won / total_rounds_played * 100
  overall_adr: number;
}

export interface LeaderboardRowWithId extends LeaderboardRow {
  steam_avatar_url?: string | null;
  kills_in_wins: number;
  deaths_in_wins: number;
  kills_in_losses: number;
  deaths_in_losses: number;
}

/** A player's totals over some span of matches, without the season they belong to — what the Stats
 *  tables read, and so what a scrim night (which has no season) can supply. */
export type LeaderboardStatLine = Omit<LeaderboardRowWithId, 'season_id'>;

export interface MapSeasonStat {
  seasonId: number;
  isGauntlet: boolean;
  pickCount: number;
  banCount: number;
  noPickCount: number;
  totalKills: number;
  totalAssists: number;
  totalRounds: number;
  pickAndWon: number;
}

export interface MapIndexEntry {
  name: string;
  slug: string;
  pickCount: number;
  banCount: number;
  noPickCount: number;
  seasons: { id: number; name: string; is_gauntlet: boolean }[];
  statsBySeason: MapSeasonStat[];
}

export interface PlayerMatchSabremetrics {
  player_match_stats_id: number;
  damage_ct: number;
  damage_t: number;
  // headshot_kills/teamkills/opening_kills/opening_deaths/two_k_rounds/shots_fired/shots_hit/
  // headshot_hits/kills_ct/_t/deaths_ct/_t/assists_ct/_t/headshot_kills_ct/_t/clutch_1v1/1v2/2v1_
  // attempts/wins/flash_assists/teamflash_duration/enemies_flashed/flashes_leading_to_kill/
  // effective_flashes/blind_duration_dealt/blind_duration_max_sum are all derived at query time,
  // not stored — see queries/kills.ts's deriveHeadshotAndTeamkillCounts()/
  // deriveOpeningDuelCounts()/deriveTwoKRoundCounts()/deriveSideSplitCounts()/deriveClutchCounts(),
  // queries/weaponStats.ts's deriveAccuracyTotals(), and queries/utility.ts's
  // deriveUtilityCounts(). flashes_thrown stays stored — it needs `weapon_fire` events, which no
  // fact table carries. damage_ct/_t is stored — summed from `match_damage_events` rows at parse time
  // (collectDamageBySide() in parsers/weaponStats.ts).
  kast_rounds: number;
  utility_damage: number;
  flashes_thrown: number;
  plants: number;
  defuses: number;
  trade_kill_opportunities: number;
  trade_kill_attempts: number;
  trade_kill_successes: number;
  traded_death_opportunities: number;
  traded_death_attempts: number;
  traded_death_successes: number;
  he_thrown: number;
  he_damage: number;
  shots_hit_no_awp: number;
  headshot_hits_no_awp: number;
  counter_strafe_shots: number;
  counter_strafe_good_shots: number;
  spray_shots_fired: number;
  spray_shots_hit: number;
  smokes_blocking_push: number;
  ct_smokes_thrown: number;
  unused_util_value_on_death_total: number;
  rounds_dropped_on_reload_total: number;
  reloads_total: number;
}

export type SabFields = Omit<PlayerMatchSabremetrics, 'player_match_stats_id'>;

/** `SabFields` plus the fields no longer stored on `player_match_sabremetrics` — derived at query
 *  time instead (`queries/kills.ts`'s `deriveHeadshotAndTeamkillCounts()`/
 *  `deriveOpeningDuelCounts()`/`deriveTwoKRoundCounts()`/`deriveSideSplitCounts()`/
 *  `deriveRoundsBySide()`, `queries/weaponStats.ts`'s `deriveAccuracyTotals()`,
 *  `queries/utility.ts`'s `deriveUtilityCounts()`), but still carried alongside every other
 *  sabremetric so aggregation/display code doesn't need a special case for them. */
export type SabFieldsWithDerived = SabFields & {
  headshot_kills: number;
  teamkills: number;
  opening_kills: number;
  opening_deaths: number;
  two_k_rounds: number;
  shots_fired: number;
  shots_hit: number;
  headshot_hits: number;
  kills_ct: number;
  kills_t: number;
  deaths_ct: number;
  deaths_t: number;
  assists_ct: number;
  assists_t: number;
  headshot_kills_ct: number;
  headshot_kills_t: number;
  clutch_1v1_attempts: number;
  clutch_1v1_wins: number;
  clutch_1v2_attempts: number;
  clutch_1v2_wins: number;
  clutch_2v1_attempts: number;
  clutch_2v1_wins: number;
  flash_assists: number;
  teamflash_duration: number;
  enemies_flashed: number;
  flashes_leading_to_kill: number;
  effective_flashes: number;
  blind_duration_dealt: number;
  blind_duration_max_sum: number;
  rounds_played_ct: number;
  rounds_played_t: number;
  rounds_won_ct: number;
  rounds_won_t: number;
};

export interface DemoSabremetricStat {
  player_id: number;
  sabremetrics: SabFields;
}

// Per-player shot/accuracy/damage/rounds breakdown, bucketed either by weapon class
// (pistol/smg/rifle/sniper/shotgun) or by round-economy tier (save/eco/force/full_buy) — same
// metric shape, two different tables (`player_match_weapon_stats`/`player_match_economy_stats`)
// since a round's economy classification is independent of which weapon fired.
export interface WeaponStatFields {
  shots_fired: number;
  shots_hit: number;
  headshot_hits: number;
  damage_dealt: number;
  rounds_played: number;
}

export interface PlayerMatchWeaponStat extends WeaponStatFields {
  player_match_stats_id: number;
  /** The exact weapon classname a bucket is for (e.g. `ak47`). The weapon-class rollup
   *  (`pistol`/`smg`/`rifle`/`sniper`/`shotgun`) is derived from this at query time
   *  (`WEAPON_CATEGORY[weapon]`, `resolveWeaponAndCategory()` in `queries/weaponStats.ts`) rather
   *  than stored as its own column. */
  weapon: string;
}

export interface PlayerMatchEconomyStat extends WeaponStatFields {
  player_match_stats_id: number;
  economy_type: string;
}

export interface DemoWeaponStat {
  player_id: number;
  weaponStats: (WeaponStatFields & { weapon: string })[];
  economyStats: (WeaponStatFields & { economy_type: string })[];
}

// `match_kills`/`match_rounds`: one row per kill/round event (not a per-player aggregate like
// the stat shapes above) — see docs/architecture.md. Identity is `player_id`, resolved to
// `player_match_stats_id` at persistence time via `resolvePlayerMatchStatsIds()`, matching
// `DemoWeaponStat`'s convention.
export interface DemoMatchKill {
  round_number: number;
  attacker_player_id: number | null;
  victim_player_id: number;
  assister_player_id: number | null;
  weapon: string;
  headshot: boolean;
  noscope: boolean;
  wallbang: boolean;
  blind_kill: boolean;
  midair: boolean;
  is_teamkill: boolean;
  tick: number;
}

export interface DemoMatchRound {
  round_number: number;
  winner_side: 'CT' | 'T';
  shirts_side: 'CT' | 'T';
  win_reason: RoundCondition;
}

// `match_utility_throws`: one row per `player_blind` event — the primitive that makes "which flash
// led to this kill/assist" queryable, not because any single flash is browsable on its own. Self-
// flashes (flasher === blinded) are kept, not filtered — same "downstream queries decide" convention
// `DemoMatchKill` follows for teamkills.
export interface DemoMatchUtilityThrow {
  round_number: number;
  flasher_player_id: number;
  blinded_player_id: number;
  blind_duration: number;
  tick: number;
}

// `match_round_economy`: one row per (round, player) — round-grain, not shot-grain, since
// `economy_type` is seeded from the round's own eco/force/full classification independent of
// whether the player fired a shot that round (see docs/demo-ingestion.md).
export interface DemoMatchRoundEconomy {
  round_number: number;
  player_id: number;
  economy_type: string;
  equipment_value: number;
}

// `match_damage_events`: one row per `player_hurt` event — the same "downstream queries decide"
// convention `DemoMatchKill` follows for teamkills applies here too: self-damage and teamdamage are
// kept, not filtered, and `attacker_player_id` is null for hits with no resolvable attacker
// (world/fall damage).
export interface DemoMatchDamageEvent {
  round_number: number;
  attacker_player_id: number | null;
  victim_player_id: number;
  weapon: string;
  damage: number;
  hitgroup: string;
  tick: number;
}

export interface ParsedDemoSabremetricsResult {
  sabremetrics: DemoSabremetricStat[];
  weaponStats: DemoWeaponStat[];
  matchKills: DemoMatchKill[];
  matchRounds: DemoMatchRound[];
  matchUtilityThrows: DemoMatchUtilityThrow[];
  matchRoundEconomy: DemoMatchRoundEconomy[];
  matchDamageEvents: DemoMatchDamageEvent[];
  warnings: string[];
  /** Every player_id the roster resolved for this demo/segment, independent of whether any
   *  round-scoped sabremetric could be computed (`sabremetrics` stays `[]` whenever the starting
   *  side is unresolvable or the segment has no live rounds — see `parseDemoSabremetrics()`'s early
   *  return, `demoSabremetrics.ts`). Diagnostic only: `parseDemoSabremetricsSegments()` uses this,
   *  not `sabremetrics`, for `checkSegmentAgreement()`'s per-segment roster comparison, so a segment
   *  whose roster resolved fine but whose side didn't isn't misreported as "resolved zero players" —
   *  without ever making `sabremetrics` itself non-empty on a segment with nothing real to persist
   *  (every caller of `persistSabremetrics()` relies on an empty array being a safe no-op). */
  resolvedPlayerIds: number[];
}
