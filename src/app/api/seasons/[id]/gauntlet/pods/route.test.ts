/**
 * Route-handler harness for POST /api/seasons/[id]/gauntlet/pods (#379) — exercises
 * requireAdminAccess()'s 401/403 branches, the route's own pod/slot body validation, the default
 * lock-in (`lockInCustomBracket()`: locked, invalid, and 409 for a seeded bracket) and the confirmed
 * repair (`saveManualDraft()` with `repair: true`), through the exported handler directly.
 *
 * Both write through RPCs with no generic fake implementation (see fakeSupabase.ts's header
 * comment) — this reuses the shared fakes gauntlet-engine.test.ts uses
 * (test-support/reconcileGauntletDraftRpc.ts, test-support/replaceGauntletShapeRpc.ts), registered
 * via createFakeSupabaseClient()'s rpcHandlers argument.
 *
 * Run:  npx vitest run "src/app/api/seasons/[id]/gauntlet/pods/route.test.ts"
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { makeReconcileGauntletDraftRpc } from '@/lib/test-support/reconcileGauntletDraftRpc';
import { makeReplaceGauntletShapeRpc } from '@/lib/test-support/replaceGauntletShapeRpc';
import { jsonRequest, MALFORMED_ROUTE_IDS, sessionFor } from '@/lib/test-support/nextRequest';
import { test, report } from '@/lib/test-support/miniTest';
import { POST } from './route';

const ADMIN_ID = 1;
const PLAYER_ID = 2;
const SEASON_ID = 10;

function makeDb(): FakeDb {
  return {
    players: [
      { id: ADMIN_ID, is_admin: true, name: 'Admin' },
      { id: PLAYER_ID, is_admin: false, name: 'Player 2' },
      { id: 3, is_admin: false, name: 'Player 3' },
      { id: 4, is_admin: false, name: 'Player 4' },
    ],
    seasons: [{ id: SEASON_ID, name: 'Season 40', status: 'ARCHIVED', is_gauntlet: false, target_win_rounds: 13 }],
    // A played week/match so isSeasonFullyPlayed() (the materialization gate) sees this regular
    // season as actually done, matching its ARCHIVED status above.
    weeks: [{ id: 1, season_id: SEASON_ID, week_number: 1 }],
    matches: [{ id: 1, week_id: 1, match_number: 1, final_score: '13-9' }],
    player_season_leaderboard: [1, 2, 3, 4].map((id, i) => ({ season_id: SEASON_ID, player_id: id, player_name: `Player ${id}`, win_rate_percentage: 100 - i * 10 })),
    gauntlet_pods: [],
    gauntlet_pod_slots: [],
    ops_errors: [],
  };
}

function installFixture(): FakeDb {
  const db = makeDb();
  const client = createFakeSupabaseClient(db, {
    reconcile_gauntlet_draft: makeReconcileGauntletDraftRpc(),
    replace_gauntlet_shape: makeReplaceGauntletShapeRpc(),
  });
  __setTestAdminClient(client);
  return db;
}

const url = (seasonId: number | string) => `http://localhost/api/seasons/${seasonId}/gauntlet/pods`;

function call(seasonId: number | string, sessionPlayerId: number | null, body: unknown) {
  __setTestSession(sessionPlayerId == null ? null : sessionFor(sessionPlayerId));
  return POST(jsonRequest(url(seasonId), 'POST', body), { params: Promise.resolve({ id: String(seasonId) }) });
}

/** By default the Final of a one-pod bracket seating seeds 1-4: complete, the top 4 qualify. */
const validPod = (overrides: Record<string, unknown> = {}) => ({
  key: 'final',
  persistedId: null,
  advance_rule: 'single',
  is_final: true,
  round_number: 1,
  pod_index: 0,
  slots: [{ kind: 'seed', seed: 1 }, { kind: 'seed', seed: 2 }, { kind: 'seed', seed: 3 }, { kind: 'seed', seed: 4 }],
  ...overrides,
});

async function main() {
  await test('POST — unauthenticated request is rejected (401)', async () => {
    installFixture();
    assert.equal((await call(SEASON_ID, null, { pods: [] })).status, 401);
  });

  await test('POST — non-admin is rejected (403)', async () => {
    installFixture();
    assert.equal((await call(SEASON_ID, PLAYER_ID, { pods: [] })).status, 403);
  });

  await test('POST — a malformed season id is rejected (400)', async () => {
    installFixture();
    for (const bad of MALFORMED_ROUTE_IDS) {
      assert.equal((await call(bad, ADMIN_ID, { pods: [] })).status, 400, `id ${JSON.stringify(bad)}`);
    }
  });

  await test('POST — an invalid start_date format is rejected (400)', async () => {
    installFixture();
    const res = await call(SEASON_ID, ADMIN_ID, { start_date: '01/01/2026', pods: [] });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'Invalid date format (expected YYYY-MM-DD)');
  });

  await test('POST — a non-array pods field is rejected (400)', async () => {
    installFixture();
    const res = await call(SEASON_ID, ADMIN_ID, { pods: 'nope' });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'pods must be an array');
  });

  await test('POST — a malformed pod is rejected (400)', async () => {
    installFixture();
    const res = await call(SEASON_ID, ADMIN_ID, { pods: [{ key: 'a' }] });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'One or more pods are malformed');
  });

  await test('POST — a malformed slot (bad seed number) is rejected (400)', async () => {
    installFixture();
    const res = await call(SEASON_ID, ADMIN_ID, { pods: [validPod({ slots: [{ kind: 'seed', seed: 0 }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }] })] });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'One or more pods are malformed');
  });

  await test('POST — an integrity violation (two Finals) is rejected (400)', async () => {
    installFixture();
    const res = await call(SEASON_ID, ADMIN_ID, {
      pods: [validPod({ key: 'a', is_final: true }), validPod({ key: 'b', is_final: true })],
    });
    assert.equal(res.status, 400);
  });

  await test('POST — admin locks in a whole bracket, creating the gauntlet season and seeding it once the regular season is done (200)', async () => {
    const db = installFixture();
    const res = await call(SEASON_ID, ADMIN_ID, { pods: [validPod()], start_date: '2026-05-01' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body), ['gauntletSeasonId']);

    const gauntletSeason = db.seasons.find((s) => s.id === body.gauntletSeasonId)!;
    assert.equal(gauntletSeason.name, 'Season 40 Gauntlet');
    assert.equal(gauntletSeason.start_date, '2026-05-01');
    assert.equal((gauntletSeason.format_settings as { shape?: string }).shape, 'custom');

    const final = db.gauntlet_pods.find((p) => p.is_final)!;
    assert.ok(final.match1_id != null, 'the final should have materialized once seeded');
  });

  await test('POST — a lock-in that skips a seed is rejected (400)', async () => {
    installFixture();
    const pod = validPod({ slots: [{ kind: 'seed', seed: 1 }, { kind: 'seed', seed: 2 }, { kind: 'seed', seed: 3 }, { kind: 'seed', seed: 5 }] });
    const res = await call(SEASON_ID, ADMIN_ID, { pods: [pod] });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /missing 4/);
  });

  await test('POST — a lock-in of a seeded bracket is refused (409), and writes nothing', async () => {
    const db = installFixture();
    assert.equal((await call(SEASON_ID, ADMIN_ID, { pods: [validPod()] })).status, 200);
    const podIds = db.gauntlet_pods.map((p) => p.id);
    const res = await call(SEASON_ID, ADMIN_ID, { pods: [validPod()] });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /Confirm the repair/);
    assert.deepEqual(db.gauntlet_pods.map((p) => p.id), podIds);
  });

  await test('POST — a confirmed repair reconciles the draft, resolving seeds to players at save (200)', async () => {
    const db = installFixture();
    db.seasons.push({ id: 11, name: 'Season 40 Gauntlet', status: 'ACTIVE', is_gauntlet: true, target_win_rounds: 13 });
    const res = await call(SEASON_ID, ADMIN_ID, { pods: [validPod()], repair: true });
    assert.equal(res.status, 200);
    const final = db.gauntlet_pods.find((p) => p.is_final)!;
    assert.deepEqual(
      db.gauntlet_pod_slots.filter((s) => s.pod_id === final.id).map((s) => s.player_id),
      [1, 2, 3, 4],
    );
    assert.equal(db.seasons.find((s) => s.is_gauntlet)!.format_settings ?? null, null, 'a repair stores no playoffs phase');
  });

  await test('POST — a season not found is rejected (404)', async () => {
    installFixture();
    const res = await call(999, ADMIN_ID, { pods: [validPod()] });
    assert.equal(res.status, 404);
  });

  __setTestSession(undefined);
  __setTestAdminClient(undefined);
  report();
}

await main();
