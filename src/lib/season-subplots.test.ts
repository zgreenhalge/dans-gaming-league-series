/**
 * The season recap's subplots (`findSubplots()`), over small hand-built seasons.
 *
 * Run:  npx vitest run src/lib/season-subplots.test.ts
 */

import assert from 'node:assert/strict';
import { test, report } from './test-support/miniTest';
import { findSubplots, type RecapSubplot } from './season-subplots';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';

const NAMES = ['', 'Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Fi', 'Gus', 'Hal'];

/** A match `winners` took 13-5. */
function match(id: number, winners: number[], losers: number[]) {
  const stats = (ids: number[], won: boolean) => ids.map((p) => ({
    player_id: p, player_name: NAMES[p], faction: won ? 'SHIRTS' : 'SKINS', is_win: won, adr: 80,
    kills: 10, deaths: 10, damage: 1440, rounds_won: won ? 13 : 5, rounds_played: 18,
  }));
  return {
    id, match_number: id, final_score: '13-5', shirts_pick: 'memento', skins_pick: null,
    shirts_stats: stats(winners, true), skins_stats: stats(losers, false),
  };
}

const week = (n: number, ...matches: ReturnType<typeof match>[]) => ({ week_number: n, matches }) as unknown as WeekWithMatches;
const final = (...matches: ReturnType<typeof match>[]) =>
  [{ round_number: 1, is_final_round: true, matches }] as unknown as GauntletRound[];

const standing = (p: number, won: number, lost: number, adr: number) => ({
  player_id: p, player_name: NAMES[p], matches_played: won + lost, matches_won: won, matches_lost: lost, overall_adr: adr,
}) as LeaderboardRowWithId;

const text = (s: RecapSubplot) =>
  s.text.map((p) => (typeof p === 'string' ? p : 'player' in p ? p.player.player_name : 'label' in p ? p.label : p.strong)).join('');

const titled = (subplots: RecapSubplot[], title: string) => subplots.filter((s) => s.title === title).map(text);

const none = { standings: [], weeks: [], rounds: [], featured: [] };

async function main() {
  await test('a losing run that ends in a gauntlet win is a redemption', () => {
    const weeks = [1, 2, 3, 4].map((n) => week(n, match(n, [3, 4], [1, n % 2 ? 2 : 5])));
    const found = findSubplots({ ...none, weeks, rounds: final(match(9, [1, 3], [4, 5])) });
    assert.deepEqual(titled(found, 'Redemption'), ['Ana lost 4 straight (Wk 1–4), then won in the gauntlet, 13-5 on Memento.']);
  });

  await test('a shorter losing run is not', () => {
    const weeks = [1, 2, 3].map((n) => week(n, match(n, [3, 4], [1, 2])));
    assert.deepEqual(titled(findSubplots({ ...none, weeks, rounds: final(match(9, [1, 3], [2, 4])) }), 'Redemption'), []);
  });

  await test('an only loss names the game it came in', () => {
    const weeks = [week(3, match(1, [3, 4], [1, 2]))];
    const found = findSubplots({ ...none, weeks, standings: [standing(1, 5, 1, 80)] });
    assert.deepEqual(titled(found, 'The one that got away'), [
      "Ana's only loss in 6 games came in Week 3, alongside Bo to Cy and Di, 13-5 on Memento.",
    ]);
  });

  await test('a finish far from the ADR rank is called out, both ways', () => {
    const standings = [standing(1, 6, 0, 50), standing(2, 5, 1, 90), standing(3, 4, 2, 80), standing(4, 3, 3, 70), standing(5, 2, 4, 95)];
    assert.deepEqual(titled(findSubplots({ ...none, standings }), 'Winning anyway'), [
      'Ana finished 1st, at 6-0, with only the 5th-best ADR (50.00).',
    ]);
    const found = findSubplots({ ...none, standings: standings.slice(1) });
    assert.deepEqual(titled(found, 'Better than the record'), ['Ed had the best ADR (95.00) and still finished 4th, at 2-4.']);
  });

  await test('pairs need three games before an unbroken record counts', () => {
    const weeks = [1, 2].map((n) => week(n, match(n, [1, 2], [3, 4])));
    assert.deepEqual(findSubplots({ ...none, weeks }), []);
    const found = findSubplots({ ...none, weeks: [...weeks, week(3, match(3, [1, 2], [3, 4]))] });
    assert.deepEqual(titled(found, 'Unbeaten together'), ['Ana and Bo played 3 games as a pair and won all of them.']);
    // Ana and Bo are taken, so the nemesis line has to be about two other players, and there is none.
    assert.deepEqual(titled(found, 'Nemesis'), []);
  });

  await test('a finalist from outside the top places made a deep run', () => {
    const standings = [1, 2, 3, 4, 5].map((p) => standing(p, 6 - p, p, 80));
    const found = findSubplots({ ...none, standings, rounds: final(match(1, [5, 1], [2, 3])) });
    assert.deepEqual(titled(found, 'Deep run'), [
      'Ed finished 5th in the regular season, at 1-5, and still reached the final, going 1-0 there.',
    ]);
  });

  await test('players the recap already features come second', () => {
    const standings = [standing(1, 5, 1, 80), standing(2, 1, 5, 80)];
    const weeks = [week(1, match(1, [2, 3], [1, 4]))];
    const found = findSubplots({ ...none, standings, weeks, featured: [1] });
    assert.deepEqual(found.map((s) => s.players[0].player_name), ['Bo']);
  });

  report();
}

main();
