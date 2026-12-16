/**
 * Golden masters for the three matchmaking engines — the exact round robin
 * (`buildRosterSchedule()`), the fixed-length annealer (`buildFormatPlan()`) and the greedy scrim
 * picker (`pickNextScrimMatch()`) — so a change to the code they share (the history ledger, the
 * scorecard, the cost terms) shows up as a diff in what they produce instead of passing silently.
 * Matches are written as compact strings (`1,2|3,4`: shirts | skins) to keep the files readable.
 *
 * Run:  npx vitest run src/lib/matchmaking-characterization.test.ts
 * Regenerate (only for a reviewed, intended change): UPDATE_SNAPSHOTS=1 npx vitest run <this file>
 */

import { fromEhog, SIGMA_DEFAULT, type PlayerRating } from './ehog';
import { buildFormatPlan, type SeasonFormatSettings } from './season-format';
import { mulberry32 } from './season-schedule';
import { buildRosterSchedule } from './season-schedule-engine';
import { pickNextScrimMatch, type ScrimTeams } from './scrim-matchmaking';
import { BASE_FORMAT_SETTINGS, ratedPlayers } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';
import { matchesSnapshot } from './test-support/snapshot';

const line = (m: { shirts: number[]; skins: number[] }) => `${m.shirts.join(',')}|${m.skins.join(',')}`;

async function main() {
  await test('buildRosterSchedule: round robin output for 7-19 players', async () => {
    const out: Record<string, { week: number; byes: number[]; matches: string[] }[]> = {};
    for (let n = 7; n <= 19; n++) {
      const ids = Array.from({ length: n }, (_, i) => i + 1);
      out[`players-${n}`] = buildRosterSchedule(ids).map((w) => ({ week: w.week, byes: w.byePlayerIds, matches: w.matches.map(line) }));
    }
    matchesSnapshot('matchmaking-round-robin', out);
  });

  await test('buildRosterSchedule: side history and short-count history steer the output', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    const initialBalance = new Map(ids.map((id) => [id, id % 3 === 0 ? 4 : id % 3 === 1 ? -3 : 0]));
    const shortCountHistory = new Map(ids.map((id) => [id, id % 2]));
    const plan = buildRosterSchedule(ids, { initialBalance, shortCountHistory });
    matchesSnapshot('matchmaking-round-robin-history', plan.map((w) => ({ week: w.week, byes: w.byePlayerIds, matches: w.matches.map(line) })));
  });

  await test('buildFormatPlan: plans across shapes, divisions and seeds', async () => {
    const cases: { name: string; n: number; settings: Partial<SeasonFormatSettings> }[] = [
      { name: 'match-8x4-seed1', n: 8, settings: { weeks: 4 } },
      { name: 'match-8x4-seed2', n: 8, settings: { weeks: 4, seed: 2 } },
      { name: 'group-8x4', n: 8, settings: { weeks: 4, weekShape: 'group' } },
      { name: 'match-7x5', n: 7, settings: { weeks: 5 } },
      { name: 'group-12x6', n: 12, settings: { weeks: 6, weekShape: 'group' } },
      { name: 'divisions-12x6', n: 12, settings: { weeks: 6, divisions: 2, halfwayShuffle: true } },
    ];
    const out: Record<string, unknown> = {};
    for (const c of cases) {
      const result = buildFormatPlan(ratedPlayers(c.n), { ...BASE_FORMAT_SETTINGS, ...c.settings }, { effort: 0.2 });
      if (!result.ok) {
        out[c.name] = { refused: result.issues };
        continue;
      }
      out[c.name] = {
        weeks: result.plan.weeks.map((w) => ({
          week: w.week,
          divisions: w.divisions.map((d) => ({ division: d.division, idle: d.idlePlayerIds, games: d.games.map((g) => `${g.group ?? '-'}:${line(g)}`) })),
        })),
        scorecard: result.plan.scorecard,
      };
    }
    matchesSnapshot('matchmaking-format-plans', out);
  });

  await test('pickNextScrimMatch: a seeded night of rounds', async () => {
    const players: PlayerRating[] = Array.from({ length: 6 }, (_, i) => ({
      playerId: i + 1,
      mu: fromEhog(85 - i * 12, SIGMA_DEFAULT),
      sigma: SIGMA_DEFAULT,
      ehogRating: 85 - i * 12,
    }));
    const out: Record<string, string[]> = {};
    for (const seed of [1, 2, 3]) {
      const rand = mulberry32(seed);
      const history: ScrimTeams[] = [];
      for (let round = 0; round < 8; round++) {
        const next = pickNextScrimMatch(players, history, rand);
        if (!next) break;
        history.push({ shirts: next.shirts, skins: next.skins });
      }
      out[`seed-${seed}`] = history.map(line);
    }
    matchesSnapshot('matchmaking-scrim-picks', out);
  });

  report();
}

await main();
