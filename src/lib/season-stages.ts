import type { FormatGame, FormatRecord, FormatWeek, PlayedStages } from './season-format';
import type { WeekWithMatches } from './stage-types';
import { isPlayedScore } from './util';

/** The season's real weeks can't be read as the stages the settings describe (a stage with fewer
 * weeks than it needs, or a player whose division can't be told). The message is for an admin. */
export class PlayedStagesError extends Error {}

/** The weeks of `schedule` (a season's real weeks, `getSeasonSchedule()`) as the stages already
 * played, which `buildFormatPlan()` continues from. `stageWeekCounts` is how many weeks each played
 * stage holds, in order, and must cover the first weeks of `schedule`. A match's `division` places it
 * (null is division 1), a pod's two matches are one group, and a bye goes to the division its player
 * plays in. Records count every played match's win or loss per player. */
export function playedStagesFromSchedule(schedule: WeekWithMatches[], stageWeekCounts: number[]): PlayedStages {
  const weeks = [...schedule].sort((a, b) => a.week_number - b.week_number);
  const records = new Map<number, FormatRecord>();
  for (const match of weeks.flatMap((w) => w.matches).filter((m) => isPlayedScore(m.final_score))) {
    for (const stat of [...match.shirts_stats, ...match.skins_stats]) {
      const record = records.get(stat.player_id) ?? { wins: 0, losses: 0 };
      if (stat.is_win) record.wins++;
      else record.losses++;
      records.set(stat.player_id, record);
    }
  }

  let next = 0;
  let previousDivisionOf = new Map<number, number>();
  const stages = stageWeekCounts.map((count, s) => {
    const stageWeeks = weeks.slice(next, next + count);
    next += count;
    if (stageWeeks.length !== count) throw new PlayedStagesError(`Stage ${s + 1} needs ${count} weeks, the season has ${stageWeeks.length} left.`);

    const members = new Map<number, Set<number>>();
    for (const match of stageWeeks.flatMap((w) => w.matches)) {
      const d = match.division ?? 1;
      const division = members.get(d) ?? new Set<number>();
      for (const player of [...match.shirts, ...match.skins]) division.add(player.player_id);
      members.set(d, division);
    }
    // A player who only sat out this stage stays in the division they were in before it (a single
    // division holds everyone).
    const divisionOf = new Map(previousDivisionOf);
    for (const [d, ids] of members) for (const id of ids) divisionOf.set(id, d);
    for (const bye of stageWeeks.flatMap((w) => w.byes)) {
      if (divisionOf.has(bye.player_id)) {
        const d = divisionOf.get(bye.player_id)!;
        members.set(d, (members.get(d) ?? new Set<number>()).add(bye.player_id));
      } else if (members.size === 1) {
        const [only] = members.keys();
        divisionOf.set(bye.player_id, only);
        members.get(only)!.add(bye.player_id);
      } else {
        throw new PlayedStagesError(`Player ${bye.player_id} only sat out stage ${s + 1}, so their division is unknown.`);
      }
    }
    previousDivisionOf = divisionOf;
    const divisionNumbers = [...members.keys()].sort((a, b) => a - b);

    const formatWeeks: FormatWeek[] = stageWeeks.map((week) => ({
      week: week.week_number,
      stage: s + 1,
      divisions: divisionNumbers.map((division) => {
        const matches = week.matches.filter((m) => (m.division ?? 1) === division);
        const groupOfPod = new Map<number, number>();
        const games: FormatGame[] = matches.map((m) => {
          let group: number | null = null;
          if (m.pod_number != null) {
            if (!groupOfPod.has(m.pod_number)) groupOfPod.set(m.pod_number, groupOfPod.size + 1);
            group = groupOfPod.get(m.pod_number)!;
          }
          return {
            group,
            shirts: [m.shirts[0].player_id, m.shirts[1].player_id],
            skins: [m.skins[0].player_id, m.skins[1].player_id],
            shirtsWinProb: m.pre_match_win_prob ?? 0.5,
          };
        });
        return { division, games, idlePlayerIds: week.byes.map((b) => b.player_id).filter((id) => divisionOf.get(id) === division) };
      }),
    }));
    return { weeks: formatWeeks, divisions: divisionNumbers.map((d) => [...members.get(d)!]) };
  });

  return { stages, records };
}
