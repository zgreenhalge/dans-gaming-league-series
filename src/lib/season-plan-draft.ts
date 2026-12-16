import type { FormatPlan } from './season-format';
import type { DraftScheduleWeek } from './season-schedule-validation';

/** Why a plan can't become a season's schedule draft, or null when it can. A draft has no divisions
 * yet, so a plan that splits the roster into more than one cannot be stored faithfully. */
export function planDraftIssue(plan: FormatPlan): string | null {
  return plan.settings.divisions > 1 ? 'A season draft has no divisions yet — plan with 1 division to use it for a season' : null;
}

/** A `buildFormatPlan()` plan as draft weeks (the shape `season_schedule_draft_*` stores and the
 * editor edits): a week's games become matches numbered in play order, a `'group'` week's two games
 * become a pod (`pod_number`, numbered across the week) and the players with no game become byes.
 * Pure — the caller decides where the weeks go. */
export function planToDraftWeeks(plan: FormatPlan): DraftScheduleWeek[] {
  return plan.weeks.map((week) => {
    let podCount = 0;
    const podByGroup = new Map<string, number>();
    const matches: DraftScheduleWeek['matches'] = [];
    for (const division of week.divisions) {
      for (const game of division.games) {
        let pod: number | null = null;
        if (game.group !== null) {
          const key = `${division.division}:${game.group}`;
          if (!podByGroup.has(key)) podByGroup.set(key, ++podCount);
          pod = podByGroup.get(key)!;
        }
        matches.push({ match_number: matches.length + 1, pod_number: pod, shirts: game.shirts, skins: game.skins });
      }
    }
    return {
      week_number: week.week,
      bye_player_ids: week.divisions.flatMap((d) => d.idlePlayerIds),
      matches,
    };
  });
}
