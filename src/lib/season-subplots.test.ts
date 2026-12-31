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

type Row = RecapSubplot['table']['rows'][number];

/** A row as "label | detail | cells". */
const text = (row: Row) => {
  const words = (parts: Row['detail']) =>
    [parts ?? []].flat().map((p) => (typeof p === 'string' ? p : 'player' in p ? p.player.player_name : 'label' in p ? p.label : p.strong)).join('');
  return [words(row.label), words(row.detail), row.cells.join(' ')].filter(Boolean).join(' | ');
};

const titled = (subplots: RecapSubplot[], title: string) => subplots.filter((s) => s.title === title).flatMap((s) => s.table.rows.map(text));

const none = { standings: [], weeks: [], rounds: [] };

async function main() {
  await test('the win that breaks a losing run is the redemption, in either phase', () => {
    const weeks = [1, 2, 3, 4].map((n) => week(n, match(n, [3, 4], [1, n % 2 ? 2 : 5])));
    const inWeek = findSubplots({ ...none, weeks: [...weeks, week(5, match(5, [1, 3], [4, 5]))] });
    assert.deepEqual(titled(inWeek, 'Redemption'), [
      'Ana | 13-5 on Memento · Wk 5 | 4',
    ]);
    const inGauntlet = findSubplots({ ...none, weeks, rounds: final(match(9, [1, 3], [4, 5])) });
    assert.deepEqual(titled(inGauntlet, 'Redemption'), [
      'Ana | 13-5 on Memento · Gauntlet | 4',
    ]);
  });

  await test('a shorter or unbroken losing run is not', () => {
    const lost = (n: number) => week(n, match(n, [3, 4], [1, 2]));
    const short = findSubplots({ ...none, weeks: [...[1, 2, 3].map(lost), week(4, match(4, [1, 2], [3, 4]))] });
    assert.deepEqual(titled(short, 'Redemption'), []);
    assert.deepEqual(titled(findSubplots({ ...none, weeks: [1, 2, 3, 4].map(lost) }), 'Redemption'), []);
  });

  await test('an only loss names the game it came in', () => {
    const weeks = [week(3, match(1, [3, 4], [1, 2]))];
    const found = findSubplots({ ...none, weeks, standings: [standing(1, 5, 1, 80)] });
    assert.deepEqual(titled(found, 'The one that got away'), [
      'Ana | 13-5 on Memento · Wk 3 | 5-1',
    ]);
  });

  await test('a finish far from the ADR rank is called out, both ways', () => {
    const standings = [standing(1, 6, 0, 50), standing(2, 5, 1, 90), standing(3, 4, 2, 80), standing(4, 3, 3, 70), standing(5, 2, 4, 95)];
    assert.deepEqual(titled(findSubplots({ ...none, standings }), 'Winning anyway'), [
      'Ana | 1st 6-0 50.00 5th',
    ]);
    const found = findSubplots({ ...none, standings: standings.slice(1) });
    assert.deepEqual(titled(found, 'Better than the record'), ['Ed | 4th 2-4 95.00 1st']);
  });

  await test('the finish printed counts everyone in the standings, substitutes too', () => {
    // Hal's one match keeps them out of the ADR comparison, not out of the places.
    const standings = [standing(8, 1, 0, 99), standing(1, 6, 0, 50), standing(2, 5, 1, 90), standing(3, 4, 2, 80), standing(4, 3, 3, 70), standing(5, 2, 4, 95)];
    assert.deepEqual(titled(findSubplots({ ...none, standings }), 'Better than the record'), [
      'Ed | 6th 2-4 95.00 1st',
    ]);
  });

  await test('only wins list the longest record first', () => {
    const standings = [standing(1, 1, 5, 80), standing(2, 1, 9, 80)];
    const weeks = [week(1, match(1, [1, 2], [3, 4]))];
    const found = findSubplots({ ...none, standings, weeks });
    assert.deepEqual(found.find((s) => s.title === 'One to remember')!.table.rows.map((row) => text(row).split(' |')[0]), ['Bo', 'Ana']);
  });

  await test('the bar for a pair follows how often the season lets one meet', () => {
    const together = (ids: number[]) => ids.map((n) => week(n, match(n, [1, 2], [3, 4])));
    assert.deepEqual(findSubplots({ ...none, weeks: together([1]) }), []);
    assert.deepEqual(titled(findSubplots({ ...none, weeks: together([1, 2, 3]) }), 'Unbeaten together'), [
      'Ana and Bo | 3-0',
    ]);
    // With another pair meeting six times, three games no longer clear the bar.
    const weeks = [...together([1, 2, 3]), ...[4, 5, 6, 7, 8, 9].map((n) => week(n, match(n, [5, 6], [7, 8])))];
    assert.deepEqual(titled(findSubplots({ ...none, weeks }), 'Unbeaten together'), [
      'Ed and Fi | 6-0',
    ]);
  });

  await test('teammate records are left out when no pair teamed up more than twice', () => {
    const weeks = [1, 2].map((n) => week(n, match(n, [1, 2], [3, 4])));
    const found = findSubplots({ ...none, weeks });
    assert.deepEqual(found.map((s) => s.title), ['Nemesis']);
  });

  await test('a deep run is gauntlet wins from further down, not a place in the final', () => {
    const standings = [1, 2, 3, 4, 5, 6].map((p) => standing(p, 7 - p, p, 80));
    const rounds = [
      { round_number: 1, is_final_round: false, matches: [match(1, [5, 1], [2, 3]), match(2, [5, 2], [6, 4])] },
      // Fi is in the final without a win, and Ed wins once more there.
      { round_number: 2, is_final_round: true, matches: [match(3, [5, 1], [6, 2])] },
    ] as unknown as GauntletRound[];
    assert.deepEqual(titled(findSubplots({ ...none, standings, rounds }), 'Deep run'), ['Ed | 5th 2-5 3-0']);
  });

  await test('a category lists five at most', () => {
    const ids = [1, 2, 3, 4, 5, 6];
    const standings = ids.map((p) => standing(p, 5, 1, 80));
    const weeks = [week(1, ...ids.map((p) => match(p, [7, 8], [p])))];
    assert.equal(titled(findSubplots({ ...none, standings, weeks }), 'The one that got away').length, 5);
  });

  report();
}

main();
