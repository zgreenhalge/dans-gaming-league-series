import type { FormatPlan } from './season-format';
import type { DraftScheduleWeek } from './season-schedule-validation';

/** A `buildFormatPlan()` plan as draft weeks (the shape `season_schedule_draft_*` stores and the
 * editor edits): a week's games become matches numbered in play order, a `'group'` week's two games
 * become a pod (`pod_number`, numbered across the week), a plan with several divisions numbers each
 * match's `division`, and the players with no game become byes.
 * Pure — the caller decides where the weeks go. */
export function planToDraftWeeks(plan: FormatPlan): DraftScheduleWeek[] {
  return plan.weeks.map((week) => {
    const podByGroup = new Map<string, number>();
    const matches: DraftScheduleWeek['matches'] = [];
    for (const division of week.divisions) {
      for (const game of division.games) {
        let pod: number | null = null;
        if (game.group !== null) {
          const key = `${division.division}:${game.group}`;
          if (!podByGroup.has(key)) podByGroup.set(key, podByGroup.size + 1);
          pod = podByGroup.get(key)!;
        }
        matches.push({
          match_number: matches.length + 1,
          pod_number: pod,
          division: plan.settings.divisions > 1 ? division.division : null,
          shirts: game.shirts,
          skins: game.skins,
        });
      }
    }
    return {
      week_number: week.week,
      bye_player_ids: week.divisions.flatMap((d) => d.idlePlayerIds),
      matches,
    };
  });
}

/** The draft weeks of one stage of `plan` (`stageIndex` 0 = the first): what a season stores at a
 * time, since each later stage is planned from the real results of the one before it. */
export function stageDraftWeeks(plan: FormatPlan, stageIndex: number): DraftScheduleWeek[] {
  const { firstWeek, lastWeek } = plan.stages[stageIndex];
  return planToDraftWeeks(plan).filter((w) => w.week_number >= firstWeek && w.week_number <= lastWeek);
}
