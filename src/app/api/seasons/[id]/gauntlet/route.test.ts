/**
 * Route-handler harness for PUT /api/seasons/[id]/gauntlet — replacing an unseeded gauntlet's
 * bracket from playoffs settings (`tryReplaceGauntletSettings()`), and POST's optional settings.
 *
 * Run:  npx vitest run "src/app/api/seasons/[id]/gauntlet/route.test.ts"
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { makeReplaceGauntletShapeRpc } from '@/lib/test-support/replaceGauntletShapeRpc';
import { jsonRequest, sessionFor } from '@/lib/test-support/nextRequest';
import { test, report } from '@/lib/test-support/miniTest';
import type { PlayoffsSettings } from '@/lib/playoffs-format';
import { POST, PUT } from './route';

const ADMIN_ID = 1;
const PLAYER_ID = 2;
const SEASON_ID = 10;

function makeDb(): FakeDb {
  return {
    players: [{ id: ADMIN_ID, is_admin: true }, ...[2, 3, 4, 5, 6, 7, 8, 9].map((id) => ({ id, is_admin: false }))],
    seasons: [
      { id: SEASON_ID, name: 'Season 9', status: 'ACTIVE', is_gauntlet: false, map_pool: ['a', 'b', 'c', 'd', 'e'], target_win_rounds: 13 },
    ],
    player_season_leaderboard: [2, 3, 4, 5, 6, 7, 8, 9].map((id, i) => ({
      season_id: SEASON_ID, player_id: id, player_name: `Player ${id}`, win_rate_percentage: 100 - i * 10,
    })),
    weeks: [],
    matches: [],
    gauntlet_pods: [],
    gauntlet_pod_slots: [],
    ops_errors: [],
  };
}

function installFixture(): FakeDb {
  const db = makeDb();
  __setTestAdminClient(createFakeSupabaseClient(db, { replace_gauntlet_shape: makeReplaceGauntletShapeRpc() }));
  return db;
}

const url = `http://localhost/api/seasons/${SEASON_ID}/gauntlet`;
const params = { params: Promise.resolve({ id: String(SEASON_ID) }) };

function put(sessionPlayerId: number, body: unknown) {
  __setTestSession(sessionFor(sessionPlayerId));
  return PUT(jsonRequest(url, 'PUT', body), params);
}

function post(body: unknown) {
  __setTestSession(sessionFor(ADMIN_ID));
  return POST(jsonRequest(url, 'POST', body), params);
}

/** The standard 8-player gauntlet with round 1's pods swapped, snake-seated, balanced pairing and pick-ban. */
const CUSTOM: PlayoffsSettings = {
  qualifiers: 8,
  podPairing: 'balanced',
  veto: 'pick-ban',
  rounds: [{ pods: ['single', 'wildcard'], seating: 'snake' }],
};

const gauntletOf = (db: FakeDb) => db.seasons.find((s) => s.is_gauntlet);
const podCount = (db: FakeDb) => db.gauntlet_pods.filter((p) => p.season_id === gauntletOf(db)?.id).length;

async function main() {
  await test('PUT — non-admin is rejected (403)', async () => {
    installFixture();
    assert.equal((await put(PLAYER_ID, { settings: CUSTOM })).status, 403);
  });

  await test('PUT — malformed settings are rejected (400)', async () => {
    installFixture();
    for (const body of [{}, { settings: { ...CUSTOM, podPairing: 'coin-flip' } }, { settings: { ...CUSTOM, veto: undefined } }]) {
      assert.equal((await put(ADMIN_ID, body)).status, 400, JSON.stringify(body));
    }
  });

  await test('PUT — a season with no gauntlet yet is 404', async () => {
    installFixture();
    assert.equal((await put(ADMIN_ID, { settings: CUSTOM })).status, 404);
  });

  await test('PUT — replaces the unseeded bracket and stores the settings (200)', async () => {
    const db = installFixture();
    assert.equal((await post({})).status, 201);
    assert.equal(podCount(db), 3, 'the standard 8-player gauntlet: two round-1 pods and the final');

    const res = await put(ADMIN_ID, { settings: CUSTOM });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).shape, { qualifiers: 8, games: 6, rounds: 2 });
    const round1 = db.gauntlet_pods.filter((p) => p.season_id === gauntletOf(db)!.id && p.round_number === 1);
    assert.deepEqual(round1.sort((a, b) => (a.pod_index as number) - (b.pod_index as number)).map((p) => p.advance_rule), ['single', 'wildcard']);
    assert.deepEqual(gauntletOf(db)!.format_settings, { kind: 'playoffs', fieldSize: 8, settings: CUSTOM });
  });

  await test('PUT — keepShape keeps the bracket and stores only the pairing and pick/ban (200)', async () => {
    const db = installFixture();
    await post({});
    const podIds = db.gauntlet_pods.map((p) => p.id);
    const before = gauntletOf(db)!.format_settings as { settings: PlayoffsSettings };

    const res = await put(ADMIN_ID, { settings: CUSTOM, keepShape: true });
    assert.equal(res.status, 200);
    assert.deepEqual(db.gauntlet_pods.map((p) => p.id), podIds);
    assert.deepEqual(gauntletOf(db)!.format_settings, {
      kind: 'playoffs',
      fieldSize: 8,
      settings: { ...before.settings, podPairing: CUSTOM.podPairing, veto: CUSTOM.veto },
    });
  });

  await test('PUT — settings the field can\'t play are rejected (400)', async () => {
    const db = installFixture();
    await post({});
    const res = await put(ADMIN_ID, { settings: { ...CUSTOM, qualifiers: 9 } });
    assert.equal(res.status, 400);
    assert.equal(podCount(db), 3, 'the bracket is unchanged');
  });

  await test('PUT — a seeded bracket is refused (409)', async () => {
    const db = installFixture();
    await post({});
    db.gauntlet_pod_slots[0].player_id = 2;
    assert.equal((await put(ADMIN_ID, { settings: CUSTOM })).status, 409);
  });

  await test('POST — builds from the given settings, and rejects malformed ones (400)', async () => {
    const db = installFixture();
    assert.equal((await post({ settings: { qualifiers: 8 } })).status, 400);
    assert.equal(gauntletOf(db), undefined);
    assert.equal((await post({ settings: CUSTOM })).status, 201);
    assert.deepEqual(gauntletOf(db)!.format_settings, { kind: 'playoffs', fieldSize: 8, settings: CUSTOM });
  });

  report();
}

await main();
