/**
 * The season recap's derivations (`buildSeasonRecap()`), over a small hand-built season.
 *
 * Run:  npx vitest run src/lib/season-recap.test.ts
 */

import assert from 'node:assert/strict';
import { test, report } from './test-support/miniTest';
import { buildSeasonRecap } from './season-recap';
import { findNextSeason, isSeasonOver } from './queries/recap';
import type { GauntletRound, RosterStat, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId, Season } from './types';

const NAMES = ['', 'Ana', 'Bo', 'Cy', 'Di'];

function stat(matchId: number, playerId: number, won: boolean, kills: number, rounds: number): RosterStat {
  return {
    match_id: matchId, player_id: playerId, player_name: NAMES[playerId], faction: playerId < 3 ? 'SHIRTS' : 'SKINS',
    kills, assists: 0, deaths: 10, adr: 0, damage: kills * 100, is_win: won, rounds_won: won ? 13 : rounds - 13,
    rounds_played: rounds,
  };
}

/** Week `n`'s one match: players 1 and 2 (SHIRTS) against 3 and 4, on `map`. */
function week(n: number, score: string, map: string, kills: [number, number, number, number]): WeekWithMatches {
  const [shirts, skins] = score.split('-').map(Number);
  const shirtsStats = [1, 2].map((p) => stat(n, p, shirts > skins, kills[p - 1], shirts + skins));
  const skinsStats = [3, 4].map((p) => stat(n, p, skins > shirts, kills[p - 1], shirts + skins));
  return {
    id: n, season_id: 1, week_number: n, phase: 'regular', byes: [],
    matches: [{
      id: n, match_number: 1, final_score: score, shirts_pick: map, skins_pick: null, scheduled_at: null,
      shirts_stats: shirtsStats, skins_stats: skinsStats,
    } as unknown as WeekWithMatches['matches'][number]],
  };
}

function standing(playerId: number, over: Partial<LeaderboardRowWithId>): LeaderboardRowWithId {
  return {
    season_id: 1, player_id: playerId, player_name: NAMES[playerId], matches_played: 4, matches_won: 0, matches_lost: 0,
    win_rate_percentage: 0, total_kills: 0, total_assists: 0, total_deaths: 0, kd_ratio: 0, total_damage: 0,
    total_rounds_played: 0, total_rounds_won: 0, rwr_percentage: 0, overall_adr: 0, kills_in_wins: 0,
    deaths_in_wins: 0, kills_in_losses: 0, deaths_in_losses: 0, ...over,
  };
}

const weeks = [
  week(1, '13-5', 'memento', [10, 8, 6, 4]),
  week(2, '13-0', 'Memento', [12, 8, 6, 4]),
  week(3, '16-13', 'rooftop', [20, 8, 6, 4]),
  week(4, '5-13', 'rooftop', [10, 8, 30, 4]),
];

const standings = [
  standing(1, { total_kills: 52, total_assists: 9 }),
  standing(2, { total_kills: 32, total_assists: 7 }),
  standing(3, { total_kills: 48, total_assists: 5 }),
  // A substitute with one game: in the counting categories, not the rate ones.
  standing(4, { matches_played: 1, total_kills: 16, total_assists: 5, kd_ratio: 9 }),
];

const rounds: GauntletRound[] = [];

function main() {
  const recap = buildSeasonRecap({ standings, weeks, rounds, champion: null, targetWinRounds: 13, gauntletTargetWinRounds: 13 });

  test('season facts: games and map lengths compared case-insensitively', () => {
    assert.equal(recap.regularGames, 4);
    assert.equal(recap.shirtsWins, 3);
    assert.deepEqual(recap.longestMap, { map: 'rooftop', avgRounds: 23.5 });
    assert.deepEqual(recap.shortestMap, { map: 'memento', avgRounds: 15.5 });
  });

  test('quick hits list tied players together and keep one-game players off rate stats', () => {
    const assists = recap.quickHits.find((h) => h.title === 'Assists')!;
    assert.deepEqual(assists.entries.map((e) => [e.players.map((p) => p.player_name), e.value]), [
      [['Ana'], '9'], [['Bo'], '7'], [['Cy', 'Di'], '5'],
    ]);
    const kd = recap.quickHits.find((h) => h.title === 'Fewest Deaths')!;
    assert.ok(kd.entries.every((e) => e.players.every((p) => p.player_name !== 'Di')));
  });

  test("the longest winning streak is tabled on the streak slide and names everyone who holds it", () => {
    const streaks = recap.stories.find((s) => s.title === 'Streaks')!;
    const [wins] = streaks.tables!;
    assert.deepEqual(
      wins.rows.map((r) => [typeof r.label === 'object' && 'player' in r.label && r.label.player.player_name, ...r.cells]),
      [['Ana', '3', 'Wk 1–3'], ['Bo', '3', 'Wk 1–3']],
    );
  });

  test('the podium falls back to the regular season', () => {
    assert.deepEqual(recap.podium.map((p) => p.player_name), ['Ana', 'Bo', 'Cy']);
  });

  test('single-game highs rank player lines and link a value set in one game', () => {
    const kills = recap.quickHits.find((h) => h.title === 'Kills in a Game')!;
    assert.deepEqual(kills.entries[0], { players: [{ player_id: 3, player_name: 'Cy' }], value: '30', matchId: 4 });
    assert.deepEqual(kills.entries[1].value, '20');
  });

  test('the timeline marks lead changes and notable games by week', () => {
    assert.deepEqual(recap.timeline.map((e) => [e.when, e.lines.length]), [['Week 1', 1], ['Week 2', 1], ['Week 3', 1]]);
  });

  test('a game the lead change names gets no second line', () => {
    // Week 2's shutout is also the game that hands Cy first place.
    const flip = buildSeasonRecap({
      standings, weeks: [week(1, '13-5', 'memento', [1, 1, 1, 1]), week(2, '0-13', 'rooftop', [1, 1, 1, 1])],
      rounds: [], champion: null, targetWinRounds: 13, gauntletTargetWinRounds: 13,
    }).timeline[1];
    assert.equal(flip.lines.length, 1);
    const text = flip.lines[0].map((p) => (typeof p === 'string' ? p : 'strong' in p ? p.strong : 'player' in p ? p.player.player_name : p.label)).join('');
    assert.equal(text, 'Cy takes first place with a win alongside Di over Ana and Bo, (🧹 Shutout) 13-0 on Rooftop.');
  });

  test('the gauntlet is one timeline stop, with the champion first in the final', () => {
    const final = {
      round_number: 1,
      is_final_round: true,
      matches: [{ id: 9, match_number: 1, final_score: '13-7', scheduled_at: null, pod_index: 0,
        shirts_stats: [stat(9, 1, false, 5, 20), stat(9, 2, false, 5, 20)],
        skins_stats: [stat(9, 3, true, 9, 20), stat(9, 4, true, 9, 20)] }],
    } as unknown as GauntletRound;
    const gauntlet = buildSeasonRecap({
      standings, weeks: [], rounds: [final], champion: { player_id: 4, player_name: 'Di' }, targetWinRounds: 13, gauntletTargetWinRounds: 13,
    }).timeline;
    assert.deepEqual(gauntlet.map((e) => e.when), ['Gauntlet']);
    const [group] = gauntlet[0].groups!;
    assert.equal(group.label, 'Final');
    assert.deepEqual([group.tiles[0].player_name, group.tiles[0].record, group.tiles[0].champion], ['Di', '1-0', true]);
  });

  test('overtime is marked on gauntlet games, and not doubled on the marathon', () => {
    const marks = recap.timeline.flatMap((e) => e.lines).flatMap((l) => l.flatMap((p) => (typeof p === 'object' && 'strong' in p ? [p.strong] : [])));
    assert.ok(marks.includes('🏃 Marathon') && !marks.some((m) => m.includes('Overtime')));
    const match = { id: 9, match_number: 1, final_score: '15-13', scheduled_at: null, pod_index: 0,
      shirts_stats: [stat(9, 1, true, 5, 28)], skins_stats: [stat(9, 3, false, 5, 28)] };
    const rounds = [{ round_number: 1, is_final_round: true, matches: [match] }] as unknown as GauntletRound[];
    const [gauntlet] = buildSeasonRecap({
      standings, weeks: [], rounds, champion: null, targetWinRounds: 13, gauntletTargetWinRounds: 13,
    }).timeline;
    assert.equal(gauntlet.groups![0].lines.length, 1);
  });

  test('a single-game high shared within one game still links to it', () => {
    const tied = buildSeasonRecap({
      standings, weeks: [week(1, '13-5', 'memento', [9, 9, 1, 1])], rounds: [], champion: null, targetWinRounds: 13, gauntletTargetWinRounds: 13,
    });
    const top = tied.quickHits.find((h) => h.title === 'Kills in a Game')!.entries[0];
    assert.deepEqual([top.players.length, top.matchId], [2, 1]);
  });

  test('a season with no played games has no facts or storylines', () => {
    const empty = buildSeasonRecap({ standings: [], weeks: [], rounds: [], champion: null, targetWinRounds: 13, gauntletTargetWinRounds: 13 });
    assert.deepEqual(empty.quickHits, []);
    assert.deepEqual(empty.stories, []);
  });

  const season = (id: number, status: string, playoffs: string | null) => ({
    id, name: `Season ${id}`, regular: { status }, playoffs: playoffs ? { status: playoffs } : null,
  }) as Season;

  test('isSeasonOver() waits for every phase the season has', () => {
    assert.equal(isSeasonOver(season(1, 'ARCHIVED', 'ARCHIVED')), true);
    assert.equal(isSeasonOver(season(1, 'ARCHIVED', null)), true);
    assert.equal(isSeasonOver(season(1, 'ARCHIVED', 'ACTIVE')), false);
    assert.equal(isSeasonOver(season(1, 'ACTIVE', null)), false);
  });

  test('findNextSeason() picks the nearest later season open for signup', () => {
    const all = [season(1, 'UPCOMING', null), season(2, 'ARCHIVED', null), season(4, 'UPCOMING', null), season(3, 'UPCOMING', null)];
    assert.equal(findNextSeason(all[1], all)?.id, 3);
    assert.equal(findNextSeason(all[2], all), null);
    // A locked season takes no signups, so the next open one is offered.
    assert.equal(findNextSeason(all[1], [all[1], { ...season(3, 'UPCOMING', null), roster_locked: true }, all[2]])?.id, 4);
    // Signups close when a season leaves UPCOMING.
    assert.equal(findNextSeason(all[1], [all[1], season(3, 'ACTIVE', null)]), null);
  });

  report();
}

main();
