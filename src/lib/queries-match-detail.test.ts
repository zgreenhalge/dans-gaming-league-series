/**
 * Regression harness for queries.ts's match-detail functions — getMatch,
 * getMatchSabremetrics, getMatchScoutingData, getMatchServerState.
 *
 * Run:  npx vitest run src/lib/queries-match-detail.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient } from './test-support/fakeSupabase';
import { buildFakeDb } from './test-support/fixtures';
import { matchesSnapshot } from './test-support/snapshot';

__setTestAdminClient(
  createFakeSupabaseClient({
    ...buildFakeDb(),
    match_server_state: [{ match_id: 100, server_state: 'live', connect_string: '1.2.3.4:27015' }],
  }),
);

import { getMatch, getMatchSabremetrics, getMatchScoutingData, getMatchServerState, getPlayer, isPlayedHistoryRow } from './queries';
import { test, report } from './test-support/miniTest';

async function main() {
  await test('getMatch(100) — played match with full roster, snapshot', async () => {
    matchesSnapshot('getMatch-100', await getMatch(100));
  });

  await test('getMatch(101) — unplayed pre-veto match, snapshot', async () => {
    matchesSnapshot('getMatch-101', await getMatch(101));
  });

  await test('getMatch(9999) — nonexistent id returns null', async () => {
    assert.equal(await getMatch(9999), null);
  });

  await test('getMatch(200) — a gauntlet match carries its season and the playoffs settings', async () => {
    const detail = await getMatch(200);
    assert.equal(detail?.season.name, 'Season 5');
    assert.deepEqual(detail?.season.map_pool, ['Foroglio', 'Cobblestone', 'Vertigo']);
    assert.equal(detail?.phase.veto_format, 'gauntlet');
  });

  await test('getMatch(300) — a season with no map pool reads as null', async () => {
    assert.equal((await getMatch(300))?.season.map_pool, null);
  });

  await test('getMatchSabremetrics(100) — played match, snapshot', async () => {
    const rows = await getMatchSabremetrics(100);
    assert.equal(rows.length, 4);
    matchesSnapshot('getMatchSabremetrics-100', rows);
  });

  await test('getMatchSabremetrics(101) — unplayed match has no sabremetrics rows', async () => {
    assert.deepEqual(await getMatchSabremetrics(101), []);
  });

  await test('getMatchScoutingData(100) — full scouting report, snapshot', async () => {
    const data = await getMatchScoutingData(100);
    assert.notEqual(data, null);
    matchesSnapshot('getMatchScoutingData-100', data);
  });

  await test('getMatchScoutingData() — a player\'s ADR is their damage over their rounds', async () => {
    const data = (await getMatchScoutingData(100))!;
    for (const player of [...data.shirts, ...data.skins]) {
      const played = (await getPlayer(player.id))!.history.filter(isPlayedHistoryRow);
      const rounds = played.reduce((n, r) => n + r.rounds_played, 0);
      assert.equal(player.adr, rounds > 0 ? played.reduce((n, r) => n + r.damage, 0) / rounds : 0);
    }
  });

  await test('getMatchScoutingData() — a player\'s RWR% is their rounds won over their rounds', async () => {
    const data = (await getMatchScoutingData(100))!;
    for (const player of [...data.shirts, ...data.skins]) {
      const played = (await getPlayer(player.id))!.history.filter(isPlayedHistoryRow);
      const rounds = played.reduce((n, r) => n + r.rounds_played, 0);
      assert.equal(player.rwr, rounds > 0 ? (played.reduce((n, r) => n + r.rounds_won, 0) / rounds) * 100 : 0);
    }
  });

  await test('getMatchScoutingData(101) — pre-staged roster (zero stats), snapshot', async () => {
    matchesSnapshot('getMatchScoutingData-101', await getMatchScoutingData(101));
  });

  await test('getMatchScoutingData(9999) — no roster returns null', async () => {
    assert.equal(await getMatchScoutingData(9999), null);
  });

  await test('getMatchServerState — the row\'s state, or idle for a match never provisioned', async () => {
    assert.equal(await getMatchServerState(100), 'live');
    assert.equal(await getMatchServerState(101), 'idle');
  });

  report();
}

await main();
