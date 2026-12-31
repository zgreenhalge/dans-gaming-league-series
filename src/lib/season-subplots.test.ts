/**
 * The season recap's subplots (`findSubplots()`), over small hand-built seasons.
 *
 * Run:  npx vitest run src/lib/season-subplots.test.ts
 */

import assert from 'node:assert/strict';
import { test, report } from './test-support/miniTest';
import { findSubplots } from './season-subplots';
import type { RecapStory, RecapText } from './season-recap';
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

const standing = (p: number, won: number, lost: number, adr: number, kd = 1) => ({
  player_id: p, player_name: NAMES[p], matches_played: won + lost, matches_won: won, matches_lost: lost, overall_adr: adr, kd_ratio: kd, total_kills: kd * 100, total_deaths: 100, rwr_percentage: 50,
}) as LeaderboardRowWithId;

const words = (parts: RecapText | RecapText[] | undefined) =>
  [parts ?? []].flat().map((p) => (typeof p === 'string' ? p : 'player' in p ? p.player.player_name : 'label' in p ? p.label : p.strong)).join('');

/** A card's headline (or its top pair) and "Also notable" rows, each as "label | detail | cells". */
const rows = (story: RecapStory) => {
  const list = story.tables!.find((t) => t.caption === 'Also notable');
  const compare = story.tables![0];
  const top = story.player
    ? [story.player.player_name, words(story.detail), story.figures!.map((f) => f.value).join(' ')]
    : [compare.columns.map((c) => c.label).join(' and '), '', compare.caption!.replace(' together', '')];
  return [top, ...(list?.rows ?? []).map((r) => [words(r.label), words(r.detail), r.cells.join(' ')])].map((parts) => parts.filter(Boolean).join(' | '));
};

/** The headline's comparison table, as "stat left right" lines. */
const compared = (subplots: RecapStory[], title: string) =>
  subplots.find((s) => s.title === title)!.tables![0].rows.map((r) => `${words(r.label)} ${r.cells.join(' ')}`);

const titled = (subplots: RecapStory[], title: string) => subplots.filter((s) => s.title === title).flatMap(rows);

const none = { standings: [], weeks: [], rounds: [] };

function main() {
  test('the win that breaks a losing run is the redemption, in either phase', () => {
    const weeks = [1, 2, 3, 4].map((n) => week(n, match(n, [3, 4], [1, n % 2 ? 2 : 5])));
    const inWeek = findSubplots({ ...none, weeks: [...weeks, week(5, match(5, [1, 3], [4, 5]))] });
    assert.deepEqual(titled(inWeek, 'Redemption'), [
      'Ana | 13-5 on Memento | 4 Wk 5',
    ]);
    const inGauntlet = findSubplots({ ...none, weeks, rounds: final(match(9, [1, 3], [4, 5])) });
    assert.deepEqual(titled(inGauntlet, 'Redemption'), [
      'Ana | 13-5 on Memento | 4 Final',
    ]);
    const early = [{ round_number: 1, is_final_round: false, matches: [match(9, [1, 3], [4, 5])] }] as unknown as GauntletRound[];
    assert.deepEqual(titled(findSubplots({ ...none, weeks, rounds: early }), 'Redemption'), [
      'Ana | 13-5 on Memento | 4 Round 1',
    ]);
  });

  test('a headline is set beside the figures that explain it', () => {
    // Ana loses four 5-13 games, then wins one 13-5.
    const weeks = [...[1, 2, 3, 4].map((n) => week(n, match(n, [3, 4], [1, 2]))), week(5, match(5, [1, 3], [2, 4]))];
    assert.deepEqual(compared(findSubplots({ ...none, weeks }), 'Redemption'), [
      'Round win % 27.8 72.2',
      'K/D 1.00 1.00',
      'ADR 80.00 80.00',
    ]);
  });

  test('a column about a player links to them', () => {
    const weeks = [week(1, match(1, [1, 2], [3, 4])), week(2, match(2, [1, 2], [3, 4])), week(3, match(3, [1, 2], [3, 4]))];
    const [card] = findSubplots({ ...none, weeks }).filter((s) => s.title === 'Unbeaten together');
    assert.deepEqual(card.tables![0].columns.map((c) => c.player?.player_id), [1, 2]);
  });

  test('a shorter or unbroken losing run is not', () => {
    const lost = (n: number) => week(n, match(n, [3, 4], [1, 2]));
    const short = findSubplots({ ...none, weeks: [...[1, 2, 3].map(lost), week(4, match(4, [1, 2], [3, 4]))] });
    assert.deepEqual(titled(short, 'Redemption'), []);
    assert.deepEqual(titled(findSubplots({ ...none, weeks: [1, 2, 3, 4].map(lost) }), 'Redemption'), []);
  });

  test('an only loss names the game it came in', () => {
    const weeks = [week(3, match(1, [3, 4], [1, 2]))];
    const found = findSubplots({ ...none, weeks, standings: [standing(1, 5, 1, 80)] });
    assert.deepEqual(titled(found, 'The one that got away'), [
      'Ana | 13-5 on Memento | 5-1 Wk 3',
    ]);
  });

  test('a finish far from the ADR rank is called out, both ways', () => {
    const standings = [standing(1, 6, 0, 50), standing(2, 5, 1, 90), standing(3, 4, 2, 80), standing(4, 3, 3, 70), standing(5, 2, 4, 95)];
    assert.deepEqual(titled(findSubplots({ ...none, standings }), 'Winning anyway'), [
      'Ana | 1st 50.00 5th',
    ]);
    const found = findSubplots({ ...none, standings: standings.slice(1) });
    assert.deepEqual(titled(found, 'Better than the record'), ['Ed | 4th 95.00 1st']);
  });

  test('the finish and ADR rank printed count everyone in the standings, substitutes too', () => {
    // Hal's one match keeps them out of the ADR comparison, not out of the places.
    const standings = [standing(8, 1, 0, 99), standing(1, 6, 0, 50), standing(2, 5, 1, 90), standing(3, 4, 2, 80), standing(4, 3, 3, 70), standing(5, 2, 4, 95)];
    assert.deepEqual(titled(findSubplots({ ...none, standings }), 'Better than the record'), [
      'Ed | 6th 95.00 2nd',
    ]);
  });

  test('only wins list the longest record first', () => {
    const standings = [standing(1, 1, 5, 80), standing(2, 1, 9, 80)];
    const weeks = [week(1, match(1, [1, 2], [3, 4]))];
    const found = findSubplots({ ...none, standings, weeks });
    assert.deepEqual(titled(found, 'One to remember').map((row) => row.split(' |')[0]), ['Bo', 'Ana']);
  });

  test('the bar for a pair follows how often the season lets one meet', () => {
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

  test('teammate records are left out when no pair teamed up more than twice', () => {
    const weeks = [1, 2].map((n) => week(n, match(n, [1, 2], [3, 4])));
    const found = findSubplots({ ...none, weeks });
    assert.deepEqual(found.map((s) => s.title), ['Nemesis']);
  });

  test('a deep run is two advancements, and a seeding into a late round earns none', () => {
    const round = (n: number, m: ReturnType<typeof match>) => ({ round_number: n, is_final_round: n === 3, matches: [m] });
    // Ana plays all three rounds. Cy is seeded into the second and Bo into the third.
    const rounds = [
      round(1, match(1, [1, 5], [6, 7])),
      round(2, match(2, [1, 3], [5, 8])),
      round(3, match(3, [1, 2], [3, 4])),
    ] as unknown as GauntletRound[];
    assert.deepEqual(titled(findSubplots({ ...none, rounds }), 'Deep run'), ['Ana | 2 39 72.2']);
  });

  test('a gauntlet hero raised both ADR and K/D over two or more games', () => {
    // Every gauntlet line here is an ADR of 80 and a K/D of 1.
    const standings = [standing(1, 3, 3, 70, 0.8), standing(2, 3, 3, 75, 0.9), standing(3, 3, 3, 70, 1.2), standing(4, 3, 3, 60, 0.5)];
    const rounds = final(match(1, [1, 2], [3, 5]), match(2, [1, 2], [3, 5]), match(3, [4, 5], [6, 7]));
    assert.deepEqual(titled(findSubplots({ ...none, standings, rounds }), 'Gauntlet hero'), [
      'Ana | 80.00 +10.00 +0.20',
      'Bo | 80.00 +5.00 +0.10',
    ]);
  });

  test('a K/D that only rounds lower in the standings is no gain', () => {
    // 5 kills to 6 deaths, stored as 0.83, against 10 to 12 in the gauntlet.
    const standings = [{ ...standing(1, 3, 3, 70, 0.83), total_kills: 5, total_deaths: 6 }];
    const games = [match(1, [1, 2], [3, 4]), match(2, [1, 2], [3, 4])];
    for (const m of games) Object.assign(m.shirts_stats[0], { kills: 5, deaths: 6 });
    assert.equal(findSubplots({ ...none, standings, rounds: final(...games) }).some((s) => s.title === 'Gauntlet hero'), false);
  });

  test('a category lists five at most', () => {
    const ids = [1, 2, 3, 4, 5, 6];
    const standings = ids.map((p) => standing(p, 5, 1, 80));
    const weeks = [week(1, ...ids.map((p) => match(p, [7, 8], [p])))];
    assert.equal(titled(findSubplots({ ...none, standings, weeks }), 'The one that got away').length, 5);
  });

  report();
}

main();
