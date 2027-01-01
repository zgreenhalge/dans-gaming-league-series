/**
 * Regression harness for queries.ts's player-core functions — getPlayer, getPlayersById.
 * (fetchAllPages()'s real >1000-row pagination boundary is exercised in queries-maps.test.ts via
 * getAllPlayedMatchIds()/getMatchIdsForMap(), which share the same helper — the fixture's
 * pagination filler lives on the `matches` table, not `player_match_stats`.)
 *
 * Run:  npx vitest run src/lib/queries-player.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient } from './test-support/fakeSupabase';
import { buildFakeDb } from './test-support/fixtures';
import { matchesSnapshot } from './test-support/snapshot';

__setTestAdminClient(createFakeSupabaseClient(buildFakeDb()));

import { getPlayer, getPlayerRecent, getPlayerSeasonDamageTotals, getPlayersById, getPlayerNameHistory, pickRecent, isPlayedHistoryRow } from './queries';
import { test, report } from './test-support/miniTest';

async function main() {
  await test('getPlayersById() — returns a Map keyed by id, one row per fixture player', async () => {
    const players = await getPlayersById();
    assert.equal(players.size, 8);
    assert.equal(players.get(1)?.name, 'Alice');
    matchesSnapshot('getPlayersById', players);
  });

  await test('getPlayer(1) — full history across 4 matches, real rounds/unplayed exclusion, snapshot', async () => {
    const detail = await getPlayer(1);
    assert.notEqual(detail, null);
    // Alice appears in matches 100, 102 (zero-stat), 200, 400 (zero-stat) = 4 stat rows total,
    // all of which resolve since they all have a matching `matches` fixture row.
    assert.equal(detail!.history.length, 4);
    matchesSnapshot('getPlayer-1', detail);
  });

  await test('getPlayer(7) — Grace, played only one match, snapshot', async () => {
    matchesSnapshot('getPlayer-7', await getPlayer(7));
  });

  await test('getPlayer(9999) — nonexistent player returns null', async () => {
    assert.equal(await getPlayer(9999), null);
  });

  await test('getPlayerRecent() — the pickRecent() rows of the full history, rosters included', async () => {
    for (const [id, limit] of [[1, 1], [1, 5], [7, 5]] as const) {
      const full = (await getPlayer(id))!.history;
      const recent = (await getPlayerRecent(id, limit))!;
      assert.deepEqual(recent.history, pickRecent(full, limit));
    }
    assert.equal(await getPlayerRecent(9999, 5), null);
  });

  await test('getPlayerRecent() — matches pickRecent() on a long history with upcoming matches', async () => {
    const db = buildFakeDb();
    const played = db.matches.find((m) => m.final_score)!;
    const stats = db.player_match_stats.filter((st) => st.match_id === played.id);
    let statId = 900_000;
    for (let i = 0; i < 40; i++) {
      // Every fourth clone is unplayed; ids run against match_number so the order is not by id.
      const clone = { ...played, id: 900_000 - i, match_number: 100 + i, final_score: i % 4 === 0 ? null : played.final_score };
      db.matches.push(clone);
      for (const st of stats) db.player_match_stats.push({ ...st, id: statId++, match_id: clone.id });
    }
    __setTestAdminClient(createFakeSupabaseClient(db));
    try {
      for (const limit of [1, 5, 12]) {
        const full = (await getPlayer(1))!.history;
        assert.ok(full.length > 40);
        assert.deepEqual((await getPlayerRecent(1, limit))!.history, pickRecent(full, limit));
      }
    } finally {
      __setTestAdminClient(createFakeSupabaseClient(buildFakeDb()));
    }
  });

  await test('getPlayerNameHistory(2) — Bob has one prior rename', async () => {
    const history = await getPlayerNameHistory(2);
    assert.equal(history.length, 1);
    assert.equal(history[0].old_name, 'Robert');
    assert.equal(history[0].new_name, 'Bob');
    matchesSnapshot('getPlayerNameHistory-2', history);
  });

  await test('getPlayerNameHistory(1) — Alice has never renamed', async () => {
    assert.deepEqual(await getPlayerNameHistory(1), []);
  });

  await test('getPlayerSeasonDamageTotals() — one row per player per season over played matches with rounds, summing the history rows\' damage', async () => {
    const totals = await getPlayerSeasonDamageTotals();
    for (const id of [1, 2, 7]) {
      const played = (await getPlayer(id))!.history.filter(isPlayedHistoryRow);
      for (const t of totals.filter((t) => t.player_id === id)) {
        const inSeason = played.filter((r) => r.season_id === t.season_id && r.is_gauntlet === t.is_gauntlet);
        assert.equal(t.damage, inSeason.reduce((n, r) => n + r.damage, 0));
        assert.equal(t.rounds_played, inSeason.reduce((n, r) => n + r.rounds_played, 0));
      }
      assert.equal(totals.filter((t) => t.player_id === id).reduce((n, t) => n + t.rounds_played, 0), played.reduce((n, r) => n + r.rounds_played, 0));
    }
    matchesSnapshot('getPlayerSeasonDamageTotals', totals);
  });

  report();
}

await main();
