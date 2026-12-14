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

import { pairKey, collectCoveragePairs, countAppearances } from './season-schedule';

export interface DraftScheduleMatch {
  match_number: number;
  shirts: [number, number];
  skins: [number, number];
}

export interface DraftScheduleWeek {
  week_number: number;
  bye_player_id: number | null;
  matches: DraftScheduleMatch[];
}

export interface ValidationIssue {
  week_number: number;
  /** Set only for issues that belong to one specific match (self-paired match, duplicate
   * match_number) — lets a UI place the issue inline next to that match rather than only in a
   * week- or draft-level list. Absent for issues that span a whole week (duplicate week_number, a
   * player over-appearing, a bye conflict) since those don't belong to any one match. */
  match_number?: number;
  message: string;
}

export interface IntegrityResult {
  ok: boolean;
  issues: ValidationIssue[];
}

/** Structural soundness only — not "does this look like a good schedule" (that's
 * `validateDraftCompleteness()`'s job). Checks, per week: every match's 4 players are distinct, no
 * player appears in more than 2 matches (2 = a legitimate doubleheader, 3+ isn't), the bye player
 * (if any) doesn't also appear in a match, `match_number`s are unique, `week_number`s are unique
 * across the whole draft, and every referenced player (in a match slot or as the bye) is on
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

    for (const [playerId, count] of appearances) {
      if (count > 2) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: player ${playerId} appears in ${count} matches (2 max, for a doubleheader)`,
        });
      }
    }

    if (week.bye_player_id != null) {
      if (appearances.has(week.bye_player_id)) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: player ${week.bye_player_id} is marked as the bye but also appears in a match`,
        });
      }
      if (!rosterSet.has(week.bye_player_id)) {
        issues.push({
          week_number: week.week_number,
          message: `Week ${week.week_number}: bye player ${week.bye_player_id} is not on the current roster`,
        });
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

/** What a draft must cover before it can be confirmed. Stored per season
 * (`seasons.schedule_requirement`) so the editor, the confirm route and a generated plan all
 * apply the same rule. */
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

/** The most matches any roster player may be ahead of another before the draft is flagged — the
 * evenest a generated schedule can keep counts (`buildSeasonSchedule()` holds them within one). */
export const MAX_GAME_COUNT_SPREAD = 1;

/** Roster players at the highest and lowest match counts of a draft whose counts are further apart
 * than allowed. */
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
  /** The draft meets `requirement`. Match counts don't affect it. */
  complete: boolean;
  /** Roster pairs never teammates; filled for `'round-robin'` only. */
  missingTeammatePairs: [number, number][];
  /** Roster pairs never opponents; filled for `'round-robin'` only. */
  missingOpponentPairs: [number, number][];
  /** Roster pairs neither teammates nor opponents; filled for `'every-pair-meets'` only. */
  neverMetPairs: [number, number][];
  /** Set when roster match counts are more than `maxSpread` apart; advisory, never blocks confirming. */
  gameCountWarning: GameCountWarning | null;
}

/** Checks a draft against the season's coverage `requirement` (default `'round-robin'`):
 * - `'round-robin'`: every roster pair partners at least once and opposes at least once, the two
 *   coverage guarantees `buildSeasonSchedule()` makes for a fresh draft, re-checked because a
 *   hand-edit can break either one.
 * - `'every-pair-meets'`: every roster pair is teammates or opponents at least once — what a
 *   fixed-length schedule can promise when the roster is too large for everyone to partner.
 * - `'none'`: always complete.
 * Reports every pair still missing (not just a yes/no), so the editor can show what's left.
 *
 * Its third guarantee, match counts at most `options.maxSpread` apart (default
 * `MAX_GAME_COUNT_SPREAD`), is reported separately as `gameCountWarning`: a hand-edit can leave one
 * player ahead of another, but a draft with uneven counts is still `complete` and can be confirmed. */
export function validateDraftCompleteness(
  weeks: DraftScheduleWeek[],
  rosterPlayerIds: number[],
  options?: { requirement?: CompletenessRequirement; maxSpread?: number },
): CompletenessResult {
  const requirement = options?.requirement ?? DEFAULT_COMPLETENESS_REQUIREMENT;
  const { teammatePairs, opponentPairs } = collectCoveragePairs(weeks.flatMap((w) => w.matches));

  const missingTeammatePairs: [number, number][] = [];
  const missingOpponentPairs: [number, number][] = [];
  const neverMetPairs: [number, number][] = [];
  if (requirement !== 'none') {
    for (let i = 0; i < rosterPlayerIds.length; i++) {
      for (let j = i + 1; j < rosterPlayerIds.length; j++) {
        const a = rosterPlayerIds[i];
        const b = rosterPlayerIds[j];
        const partnered = teammatePairs.has(pairKey(a, b));
        const opposed = opponentPairs.has(pairKey(a, b));
        if (requirement === 'round-robin') {
          if (!partnered) missingTeammatePairs.push([a, b]);
          if (!opposed) missingOpponentPairs.push([a, b]);
        } else if (!partnered && !opposed) {
          neverMetPairs.push([a, b]);
        }
      }
    }
  }

  return {
    requirement,
    complete: missingTeammatePairs.length === 0 && missingOpponentPairs.length === 0 && neverMetPairs.length === 0,
    missingTeammatePairs,
    missingOpponentPairs,
    neverMetPairs,
    gameCountWarning: gameCountWarningFor(weeks, rosterPlayerIds, options?.maxSpread ?? MAX_GAME_COUNT_SPREAD),
  };
}

function gameCountWarningFor(weeks: DraftScheduleWeek[], rosterPlayerIds: number[], maxSpread: number): GameCountWarning | null {
  if (rosterPlayerIds.length === 0) return null;
  const counts = countAppearances(
    weeks.flatMap((w) => w.matches),
    new Map(rosterPlayerIds.map((id) => [id, 0])),
  );
  const rosterCounts = rosterPlayerIds.map((id) => ({ id, count: counts.get(id)! }));
  const min = Math.min(...rosterCounts.map((c) => c.count));
  const max = Math.max(...rosterCounts.map((c) => c.count));
  if (max - min <= maxSpread) return null;
  return {
    min,
    max,
    ahead: rosterCounts.filter((c) => c.count === max).map((c) => c.id),
    behind: rosterCounts.filter((c) => c.count === min).map((c) => c.id),
  };
}
