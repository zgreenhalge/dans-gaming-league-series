/**
 * The two-tier check every draft schedule change goes through, mirroring gauntlet's editor
 * (`saveManualDraft()` in `gauntlet-engine.ts`): `validateDraftIntegrity()` is hard and blocks
 * saving a draft — structural soundness a draft must never violate, whether generated or
 * hand-edited, including every referenced player still being on the season's current roster.
 * `validateDraftCompleteness()` is soft and status-only — it never blocks a save
 * (building a season's matchups out is expected to pass through incomplete states), but it's the
 * gate `confirm` (materializing a draft into real `weeks`/`matches`) requires *in addition to*
 * integrity. Both are pure — they operate on plain player_ids, not the DB or the
 * player-object-joined shape `getSeasonScheduleDraft()` returns, so a caller holding either shape
 * just needs to map players down to their `id`s first.
 */

import { allPairs, buildLedger, countAppearances, pairCoverage, pairsWithin, zeroCounts, type Pair } from './matchup-ledger';

export interface DraftScheduleMatch {
  match_number: number;
  /** Matches of one week with the same number form a pod; absent or null for a plain match. */
  pod_number?: number | null;
  /** The division the match is played in; absent or null for a season without divisions. */
  division?: number | null;
  shirts: [number, number];
  skins: [number, number];
}

export interface DraftScheduleWeek {
  week_number: number;
  /** Players sitting out the week. */
  bye_player_ids: number[];
  matches: DraftScheduleMatch[];
}

export interface ValidationIssue {
  /** The week the issue belongs to; absent for an issue about the whole draft. */
  week_number?: number;
  /** Set only for issues that belong to one specific match (self-paired match, duplicate
   * match_number) — lets a UI place the issue inline next to that match rather than only in a
   * week- or draft-level list. Absent for issues that span a whole week (duplicate week_number, a
   * player over-appearing, a bye conflict) since those don't belong to any one match. */
  match_number?: number;
  message: string;
}

/** Whether `value` has the shape of draft weeks — for weeks that arrive as JSON. It checks shape only;
 * `validateDraftIntegrity()` judges whether they make a sound schedule. */
export function isDraftScheduleWeeks(value: unknown): value is DraftScheduleWeek[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (w) =>
      typeof w === 'object' &&
      w !== null &&
      typeof (w as DraftScheduleWeek).week_number === 'number' &&
      Array.isArray((w as DraftScheduleWeek).bye_player_ids) &&
      (w as DraftScheduleWeek).bye_player_ids.every((id) => typeof id === 'number') &&
      Array.isArray((w as DraftScheduleWeek).matches) &&
      (w as DraftScheduleWeek).matches.every(
        (m) =>
          typeof m === 'object' &&
          m !== null &&
          typeof m.match_number === 'number' &&
          (m.pod_number == null || typeof m.pod_number === 'number') &&
          (m.division == null || typeof m.division === 'number') &&
          Array.isArray(m.shirts) &&
          m.shirts.length === 2 &&
          m.shirts.every((id) => typeof id === 'number') &&
          Array.isArray(m.skins) &&
          m.skins.length === 2 &&
          m.skins.every((id) => typeof id === 'number'),
      ),
  );
}

/** Matches of one week grouped by `pod_number` (stand-alone matches, whose number is null, are left out). */
function groupByPod(matches: DraftScheduleMatch[]): Map<number, DraftScheduleMatch[]> {
  const pods = new Map<number, DraftScheduleMatch[]>();
  for (const m of matches) {
    if (m.pod_number == null) continue;
    pods.set(m.pod_number, [...(pods.get(m.pod_number) ?? []), m]);
  }
  return pods;
}

/** A week's scheduling units: each stand-alone match, and each pod (its matches collapsed to one,
 * since the same four players play every game of a pod). A player's weekly load is the number of
 * units they are in. */
function scheduleUnits(matches: DraftScheduleMatch[]): DraftScheduleMatch[] {
  const podFirst = [...groupByPod(matches).values()].map((podMatches) => podMatches[0]);
  return [...matches.filter((m) => m.pod_number == null), ...podFirst];
}

export interface IntegrityResult {
  ok: boolean;
  issues: ValidationIssue[];
}

/** Structural soundness only — not "does this look like a good schedule" (that's
 * `validateDraftCompleteness()`'s job). Checks, per week: every match's 4 players are distinct, a
 * pod is exactly 2 matches between the same 4 players, no player is in more than 2 units — a match,
 * or a whole pod (2 = a legitimate doubleheader, 3+ isn't), no bye player also appears in a match
 * or is listed twice, `match_number`s are unique, `week_number`s are unique across the whole draft,
 * and every referenced player (in a match slot or as a bye) is on
 * `rosterPlayerIds` — a season's roster can change after a draft is generated or hand-edited (a
 * player removed from `season_players`), and a draft still referencing someone no longer on the
 * roster can't be played as scheduled, so it's treated as a structural violation rather than left
 * for the UI to render as a blank/default player select. */
export function validateDraftIntegrity(weeks: DraftScheduleWeek[], rosterPlayerIds: number[]): IntegrityResult {
  const issues: ValidationIssue[] = [];
  const seenWeekNumbers = new Set<number>();
  const rosterSet = new Set(rosterPlayerIds);

  for (const week of weeks) {
    if (seenWeekNumbers.has(week.week_number)) {
      issues.push({ week_number: week.week_number, message: `Week ${week.week_number} appears more than once` });
    }
    seenWeekNumbers.add(week.week_number);

    const seenMatchNumbers = new Set<number>();
    const appearances = countAppearances(week.matches);
    const units = scheduleUnits(week.matches);
    const unitAppearances = countAppearances(units);

    for (const m of week.matches) {
      if (seenMatchNumbers.has(m.match_number)) {
        issues.push({
          week_number: week.week_number,
          match_number: m.match_number,
          message: `Match ${m.match_number} appears more than once in week ${week.week_number}`,
        });
      }
      seenMatchNumbers.add(m.match_number);

      const slots = [...m.shirts, ...m.skins];
      if (new Set(slots).size !== 4) {
        issues.push({
          week_number: week.week_number,
          match_number: m.match_number,
          message: `Week ${week.week_number} match ${m.match_number}: all 4 players must be distinct`,
        });
      }
      for (const id of new Set(slots)) {
        if (!rosterSet.has(id)) {
          issues.push({
            week_number: week.week_number,
            match_number: m.match_number,
            message: `Week ${week.week_number} match ${m.match_number}: player ${id} is not on the current roster`,
          });
        }
      }
    }

    for (const [podNumber, podMatches] of groupByPod(week.matches)) {
      const players = podMatches.map((m) => [...m.shirts, ...m.skins].sort((a, b) => a - b).join(','));
      if (podMatches.length !== 2 || players[0] !== players[1]) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: pod ${podNumber} must be exactly 2 matches between the same 4 players`,
        });
      }
    }

    for (const [playerId, count] of unitAppearances) {
      if (count > 2) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: player ${playerId} appears in ${count} matches or pods (2 max, for a doubleheader)`,
        });
      }
    }

    for (const byeId of new Set(week.bye_player_ids)) {
      if (appearances.has(byeId)) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: player ${byeId} is marked as a bye but also appears in a match`,
        });
      }
      if (!rosterSet.has(byeId)) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: bye player ${byeId} is not on the current roster`,
        });
      }
    }
    if (new Set(week.bye_player_ids).size !== week.bye_player_ids.length) {
      issues.push({ week_number: week.week_number, message: `Week ${week.week_number}: a bye player is listed more than once` });
    }
  }

  return { ok: issues.length === 0, issues };
}

/** What a draft must cover before it can be confirmed. Stored per season
 * (`seasons.schedule_requirement`) so the editor, the confirm route and a generated plan all apply
 * the same rule. Ordered strictest first: `strongestMetRequirement()` returns the first one a draft
 * meets, and the editor's select lists them in this order. */
export const COMPLETENESS_REQUIREMENTS = ['round-robin', 'every-pair-meets', 'none'] as const;
export type CompletenessRequirement = (typeof COMPLETENESS_REQUIREMENTS)[number];

export const DEFAULT_COMPLETENESS_REQUIREMENT: CompletenessRequirement = 'round-robin';

export function isCompletenessRequirement(value: unknown): value is CompletenessRequirement {
  return typeof value === 'string' && (COMPLETENESS_REQUIREMENTS as readonly string[]).includes(value);
}

/** The editor's wording for each requirement. */
export const COMPLETENESS_REQUIREMENT_INFO: Record<CompletenessRequirement, { label: string; description: string }> = {
  'round-robin': {
    label: 'Round robin',
    description: 'Every pair plays together and against each other at least once.',
  },
  'every-pair-meets': {
    label: 'Every pair meets',
    description: 'Every pair plays together or against each other at least once.',
  },
  none: {
    label: 'No coverage required',
    description: 'No pair coverage is required to confirm.',
  },
};

const SUMMARY_PAIRS_SHOWN = 5;

/** The lines the editor shows for a completeness check: the requirement's description with a ✓ when
 * it is met, else one line per kind of missing pair (first few named, then "…"). */
export function completenessSummary(result: CompletenessResult, nameOf: (playerId: number) => string): string[] {
  if (result.complete) return [`✓ ${COMPLETENESS_REQUIREMENT_INFO[result.requirement].description}`];
  const groups: [Pair[], string][] = [
    [result.missingTeammatePairs, 'never teamed'],
    [result.neverMetPairs, 'never met'],
    [result.missingOpponentPairs, 'never opposed'],
  ];
  return groups
    .filter(([pairs]) => pairs.length > 0)
    .map(([pairs, what]) => {
      const named = pairs.slice(0, SUMMARY_PAIRS_SHOWN).map(([a, b]) => `${nameOf(a)} & ${nameOf(b)}`).join(', ');
      return `${pairs.length} pair${pairs.length === 1 ? '' : 's'} ${what}: ${named}${pairs.length > SUMMARY_PAIRS_SHOWN ? ', …' : ''}`;
    });
}

/** The most matches one roster player may be ahead of another before the draft is flagged: the
 * evenest a generated schedule can keep counts (`buildSeasonSchedule()` holds them within one). */
export const MAX_GAME_COUNT_SPREAD = 1;

/** Roster players at the highest and lowest match counts of a draft whose counts are further apart
 * than `MAX_GAME_COUNT_SPREAD`. */
export interface GameCountWarning {
  min: number;
  max: number;
  /** Roster players at `max`. */
  ahead: number[];
  /** Roster players at `min`. */
  behind: number[];
}

export interface CompletenessResult {
  requirement: CompletenessRequirement;
  /** The draft meets `requirement`; match counts don't affect it. */
  complete: boolean;
  /** Roster pairs never teammates; filled for `'round-robin'` only. */
  missingTeammatePairs: Pair[];
  /** Roster pairs never opponents; filled for `'round-robin'` only. */
  missingOpponentPairs: Pair[];
  /** Roster pairs neither teammates nor opponents; filled for `'every-pair-meets'` only. */
  neverMetPairs: Pair[];
  /** Set when roster match counts are more than `MAX_GAME_COUNT_SPREAD` apart; advisory, never blocks confirming. */
  gameCountWarning: GameCountWarning | null;
}

/** The roster pairs a draft promises to cover: every pair, or — once matches carry a division — the
 * pairs that share a division in some week, since players in different divisions never meet. */
function promisedPairs(weeks: DraftScheduleWeek[], rosterPlayerIds: number[]): Pair[] {
  if (!weeks.some((w) => w.matches.some((m) => m.division != null))) return allPairs(rosterPlayerIds);
  const roster = new Set(rosterPlayerIds);
  const groups: number[][] = [];
  for (const week of weeks) {
    const byDivision = new Map<number | null, Set<number>>();
    for (const m of week.matches) {
      const players = byDivision.get(m.division ?? null) ?? new Set<number>();
      for (const id of [...m.shirts, ...m.skins]) if (roster.has(id)) players.add(id);
      byDivision.set(m.division ?? null, players);
    }
    groups.push(...[...byDivision.values()].map((players) => [...players]));
  }
  return pairsWithin(groups);
}

/** Checks a draft against the season's coverage `requirement` (default `'round-robin'`):
 * - `'round-robin'`: every roster pair partners at least once and opposes at least once, the two
 *   coverage guarantees `buildSeasonSchedule()` makes for a fresh draft, re-checked because a
 *   hand-edit can break either one.
 * - `'every-pair-meets'`: every roster pair is teammates or opponents at least once, what a
 *   fixed-length schedule can promise when the roster is too large for everyone to partner.
 * - `'none'`: always complete.
 * With divisions, the pairs checked are those sharing a division (`promisedPairs()`).
 * Reports every pair still missing (not just a yes/no), so the editor can show what's left.
 *
 * Match counts more than `MAX_GAME_COUNT_SPREAD` apart are reported as `gameCountWarning`: a
 * hand-edit can leave one player ahead of another, but such a draft is still `complete`. */
export function validateDraftCompleteness(
  weeks: DraftScheduleWeek[],
  rosterPlayerIds: number[],
  requirement: CompletenessRequirement = DEFAULT_COMPLETENESS_REQUIREMENT,
): CompletenessResult {
  const coverage = pairCoverage(buildLedger(weeks.flatMap((w) => w.matches)), promisedPairs(weeks, rosterPlayerIds));

  const roundRobin = requirement === 'round-robin';
  const missingTeammatePairs = roundRobin ? coverage.unpartnered : [];
  const missingOpponentPairs = roundRobin ? coverage.unopposed : [];
  const neverMetPairs = requirement === 'every-pair-meets' ? coverage.neverMet : [];

  return {
    requirement,
    complete: missingTeammatePairs.length === 0 && missingOpponentPairs.length === 0 && neverMetPairs.length === 0,
    missingTeammatePairs,
    missingOpponentPairs,
    neverMetPairs,
    gameCountWarning: gameCountWarningFor(weeks, rosterPlayerIds),
  };
}

/** The strictest requirement the weeks meet, so a schedule that happens to cover everyone is stored
 * with the requirement it earns rather than a looser one. */
export function strongestMetRequirement(weeks: DraftScheduleWeek[], rosterPlayerIds: number[]): CompletenessRequirement {
  return COMPLETENESS_REQUIREMENTS.find((r) => validateDraftCompleteness(weeks, rosterPlayerIds, r).complete) ?? 'none';
}

function gameCountWarningFor(weeks: DraftScheduleWeek[], rosterPlayerIds: number[]): GameCountWarning | null {
  if (rosterPlayerIds.length === 0) return null;
  const counts = countAppearances(weeks.flatMap((w) => w.matches), zeroCounts(rosterPlayerIds));
  const rosterCounts = rosterPlayerIds.map((id) => ({ id, count: counts.get(id)! }));
  const min = Math.min(...rosterCounts.map((c) => c.count));
  const max = Math.max(...rosterCounts.map((c) => c.count));
  if (max - min <= MAX_GAME_COUNT_SPREAD) return null;
  return {
    min,
    max,
    ahead: rosterCounts.filter((c) => c.count === max).map((c) => c.id),
    behind: rosterCounts.filter((c) => c.count === min).map((c) => c.id),
  };
}
