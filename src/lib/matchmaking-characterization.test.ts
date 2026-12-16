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

import assert from 'node:assert/strict';
import { fromEhog, SIGMA_DEFAULT, type PlayerRating } from './ehog';
import { buildGauntletBracket, GAUNTLET_MIN_QUALIFIERS, GAUNTLET_MAX_QUALIFIERS } from './gauntlet-bracket';
import { buildFormatPlan, type SeasonFormatSettings } from './season-format';
import { mulberry32 } from './season-schedule';
import { buildRosterSchedule } from './season-schedule-engine';
import { pickNextScrimMatch, type ScrimTeams } from './scrim-matchmaking';
import { BASE_FORMAT_SETTINGS, ratedPlayers } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';
import { matchesSnapshot } from './test-support/snapshot';

/** The legacy seasons as played: roster size → weeks, matches and weeks with a bye. A season's roster
 * fixes its round-robin shape, and `buildRosterSchedule()` makes the same shape for each. */
const LEGACY_REGULAR_SEASONS = [
  { season: 1, players: 7, weeks: 7, matches: 14, byeWeeks: 0 },
  { season: 2, players: 9, weeks: 9, matches: 18, byeWeeks: 9 },
  { season: 3, players: 13, weeks: 13, matches: 39, byeWeeks: 13 },
];

/** The legacy gauntlets as played: qualifiers and matches (seasons 1 and 2 have no pods; season 3 has four). */
const LEGACY_GAUNTLETS = [
  { season: 1, qualifiers: 7, matches: 8 },
  { season: 2, qualifiers: 9, matches: 8 },
  { season: 3, qualifiers: 13, matches: 8 },
];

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

  await test('buildRosterSchedule: makes the shape seasons 1-3 were played in', async () => {
    for (const legacy of LEGACY_REGULAR_SEASONS) {
      const plan = buildRosterSchedule(Array.from({ length: legacy.players }, (_, i) => i + 1));
      assert.equal(plan.length, legacy.weeks, `season ${legacy.season} weeks`);
      assert.equal(plan.reduce((n, w) => n + w.matches.length, 0), legacy.matches, `season ${legacy.season} matches`);
      assert.equal(plan.filter((w) => w.byePlayerIds.length > 0).length, legacy.byeWeeks, `season ${legacy.season} bye weeks`);
    }
  });

  await test('buildGauntletBracket: bracket plans for 4-20 qualifiers', async () => {
    const source = (s: { source_kind: string; source_seed?: number; source_round?: number; source_pod_index?: number }) =>
      s.source_kind === 'seed' ? `seed${s.source_seed}` : `pod${s.source_round}.${s.source_pod_index}`;
    const out: Record<string, unknown> = {};
    for (let n = GAUNTLET_MIN_QUALIFIERS; n <= GAUNTLET_MAX_QUALIFIERS; n++) {
      const plan = buildGauntletBracket(n);
      out[`qualifiers-${n}`] = {
        games: plan.games,
        drops: plan.drops,
        pods: plan.pods.map((pod) => `r${pod.round_number}.${pod.pod_index}${pod.is_final ? ' final' : ''} ${pod.advance_rule}: ${pod.slots.map(source).join(',')}`),
      };
    }
    matchesSnapshot('matchmaking-gauntlet-brackets', out);
  });

  await test('buildGauntletBracket: plays as many games as the season 1-3 gauntlets did', async () => {
    // Seasons 1 and 2 are pod-less imports and season 3's stored pods are a four-pod layout the
    // current 13-qualifier plan does not use, so only the game count and pod count carry over.
    for (const legacy of LEGACY_GAUNTLETS) {
      const plan = buildGauntletBracket(legacy.qualifiers);
      assert.equal(plan.games, legacy.matches, `season ${legacy.season} gauntlet games`);
    }
    assert.equal(buildGauntletBracket(13).pods.length, 4, 'season 3 gauntlet pods');
  });

  await test('buildRosterSchedule: side history and short-count history steer the output', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => i + 1);
    const initialBalance = new Map(ids.map((id) => [id, id % 3 === 0 ? 4 : id % 3 === 1 ? -3 : 0]));
    const shortCountHistory = new Map(ids.map((id) => [id, id % 2]));
    const plan = buildRosterSchedule(ids, { seed: { sideBalance: initialBalance, shortCounts: shortCountHistory } });
    matchesSnapshot('matchmaking-round-robin-history', plan.map((w) => ({ week: w.week, byes: w.byePlayerIds, matches: w.matches.map(line) })));
  });

  await test('buildFormatPlan: plans across shapes, divisions and seeds', async () => {
    const cases: { name: string; n: number; settings: Partial<SeasonFormatSettings> }[] = [
      { name: 'match-8x4-seed1', n: 8, settings: { weeks: 4 } },
      { name: 'match-8x4-seed2', n: 8, settings: { weeks: 4, seed: 2 } },
      { name: 'group-8x4', n: 8, settings: { weeks: 4, weekShape: 'group' } },
      { name: 'match-7x5', n: 7, settings: { weeks: 5 } },
      { name: 'group-12x6', n: 12, settings: { weeks: 6, weekShape: 'group' } },
      { name: 'season1-roster-7x7', n: 7, settings: { weeks: 7 } },
      { name: 'season2-roster-9x9', n: 9, settings: { weeks: 9 } },
      { name: 'season3-roster-13x13', n: 13, settings: { weeks: 13 } },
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
