/**
 * Route-handler harness for POST/DELETE /api/seasons/[id]/players — the first `route.ts` covered
 * by dedicated tests. Exercises `requireSeasonRosterAccess()`'s admin-vs-self branches and
 * its `UPCOMING`-only status gate directly through the exported handlers, using:
 *  - `jsonRequest()` (test-support/nextRequest.ts) to build a real `NextRequest`
 *  - `__setTestSession()` (lib/session.ts) to stand in for `getServerSession()`
 *  - `__setTestAdminClient()` with a fake Supabase client
 *    (test-support/fakeSupabase.ts) backing the one server client (`isPlayerAdmin()` and the route
 *    both read/write through it)
 *
 * Run:  npx vitest run src/app/api/seasons/[id]/players/route.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { __setTestAfterMode, __flushTestAfter } from '@/lib/after';
import { createFakeSupabaseClient, type FakeDb, type Row } from '@/lib/test-support/fakeSupabase';
import { jsonRequest, MALFORMED_ROUTE_IDS, sessionFor } from '@/lib/test-support/nextRequest';
import { test, report } from '@/lib/test-support/miniTest';
import { POST, DELETE } from './route';
import { findPhase, seasonTables } from '@/lib/test-support/seasonRows';
import { seasonRosterRpcs } from '@/lib/test-support/seasonRosterRpc';

const ADMIN_ID = 1;
const PLAYER_ID = 2;
const OTHER_PLAYER_ID = 3;
const UPCOMING_SEASON_ID = 10;
const ACTIVE_SEASON_ID = 20;

function makeDb(): FakeDb {
  return {
    players: [
      { id: ADMIN_ID, is_admin: true },
      { id: PLAYER_ID, is_admin: false },
      { id: OTHER_PLAYER_ID, is_admin: false },
    ],
    ...seasonTables(
      { id: UPCOMING_SEASON_ID, name: 'Season 1', regular: { status: 'UPCOMING' } },
      { id: ACTIVE_SEASON_ID, name: 'Season 2', regular: { status: 'ACTIVE' } },
    ),
    season_players: [
      { season_id: UPCOMING_SEASON_ID, player_id: PLAYER_ID },
      { season_id: ACTIVE_SEASON_ID, player_id: PLAYER_ID },
    ],
    // A played match closes the ACTIVE season's roster.
    weeks: [{ id: 1, season_id: ACTIVE_SEASON_ID, week_number: 1, phase: 'regular' }],
    matches: [{ id: 1, week_id: 1, final_score: '13-7' }],
  };
}

/** Fresh fixture per test, wired as the server client that `isPlayerAdmin()`,
 * `requireSeasonRosterAccess()` and the route all read and write through. */
function installFixture(): FakeDb {
  const db = makeDb();
  const client = createFakeSupabaseClient(db, seasonRosterRpcs);
  __setTestAdminClient(client);
  return db;
}

function seasonPlayersOf(db: FakeDb, seasonId: number): Row[] {
  return db.season_players.filter((r) => r.season_id === seasonId);
}

const url = (seasonId: number | string) => `http://localhost/api/seasons/${seasonId}/players`;

type Handler = typeof POST;

/** Builds and calls the request the same way for every case: a JSON body carrying `player_id`, and
 * the dynamic route's `id` param matching the season id in the URL. */
function call(handler: Handler, method: 'POST' | 'DELETE', seasonId: number | string, playerId: number | string) {
  return handler(jsonRequest(url(seasonId), method, { player_id: playerId }), {
    params: Promise.resolve({ id: String(seasonId) }),
  });
}

async function main() {
  // Cases that only assert the response status — no roster-state side effect to check.
  const statusOnlyCases: {
    name: string;
    handler: Handler;
    method: 'POST' | 'DELETE';
    sessionPlayerId: number | null;
    seasonId: number | string;
    playerId: number | string;
    status: number;
  }[] = [
    { name: 'POST — unauthenticated request is rejected (401)', handler: POST, method: 'POST', sessionPlayerId: null, seasonId: UPCOMING_SEASON_ID, playerId: PLAYER_ID, status: 401 },
    ...MALFORMED_ROUTE_IDS.flatMap((bad) => [
      { name: `POST — malformed season id ${JSON.stringify(bad)} is rejected (400)`, handler: POST, method: 'POST' as const, sessionPlayerId: ADMIN_ID, seasonId: bad, playerId: PLAYER_ID, status: 400 },
      { name: `DELETE — malformed season id ${JSON.stringify(bad)} is rejected (400)`, handler: DELETE, method: 'DELETE' as const, sessionPlayerId: ADMIN_ID, seasonId: bad, playerId: PLAYER_ID, status: 400 },
    ]),
    ...[...MALFORMED_ROUTE_IDS, 1.5, 1e21].flatMap((bad) => [
      { name: `POST — malformed player_id ${JSON.stringify(bad)} is rejected (400)`, handler: POST, method: 'POST' as const, sessionPlayerId: ADMIN_ID, seasonId: UPCOMING_SEASON_ID, playerId: bad, status: 400 },
      { name: `DELETE — malformed player_id ${JSON.stringify(bad)} is rejected (400)`, handler: DELETE, method: 'DELETE' as const, sessionPlayerId: ADMIN_ID, seasonId: UPCOMING_SEASON_ID, playerId: bad, status: 400 },
    ]),
    { name: 'POST — unknown season id is rejected (404)', handler: POST, method: 'POST', sessionPlayerId: ADMIN_ID, seasonId: 999, playerId: PLAYER_ID, status: 404 },
    { name: 'POST — non-admin adding a different player is rejected (403)', handler: POST, method: 'POST', sessionPlayerId: PLAYER_ID, seasonId: UPCOMING_SEASON_ID, playerId: OTHER_PLAYER_ID, status: 403 },
    { name: 'POST — a player not in the players table is rejected (404)', handler: POST, method: 'POST', sessionPlayerId: ADMIN_ID, seasonId: UPCOMING_SEASON_ID, playerId: 9999, status: 404 },
    { name: 'POST — once a match is played, an edit without `void_played` is rejected (400)', handler: POST, method: 'POST', sessionPlayerId: ADMIN_ID, seasonId: ACTIVE_SEASON_ID, playerId: OTHER_PLAYER_ID, status: 400 },
    { name: 'DELETE — unauthenticated request is rejected (401)', handler: DELETE, method: 'DELETE', sessionPlayerId: null, seasonId: UPCOMING_SEASON_ID, playerId: PLAYER_ID, status: 401 },
    { name: 'DELETE — once a match is played, an edit without `void_played` is rejected (400)', handler: DELETE, method: 'DELETE', sessionPlayerId: ADMIN_ID, seasonId: ACTIVE_SEASON_ID, playerId: PLAYER_ID, status: 400 },
  ];
  for (const c of statusOnlyCases) {
    await test(c.name, async () => {
      installFixture();
      __setTestSession(c.sessionPlayerId == null ? null : sessionFor(c.sessionPlayerId));
      const res = await call(c.handler, c.method, c.seasonId, c.playerId);
      assert.equal(res.status, c.status);
    });
  }

  await test('POST — admin adds a player to a LOCKED season, voiding its schedule; the player cannot (201/400)', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    db.matches[0].final_score = null;
    findPhase(db, ACTIVE_SEASON_ID, 'regular')!.status = 'LOCKED';
    __setTestSession(sessionFor(OTHER_PLAYER_ID));
    assert.equal((await call(POST, 'POST', ACTIVE_SEASON_ID, OTHER_PLAYER_ID)).status, 400);
    __setTestSession(sessionFor(ADMIN_ID));
    assert.equal((await call(POST, 'POST', ACTIVE_SEASON_ID, OTHER_PLAYER_ID)).status, 201);
    await __flushTestAfter();
    assert.equal(seasonPlayersOf(db, ACTIVE_SEASON_ID).length, 2);
    assert.equal(db.weeks.length, 0);
    assert.equal(db.matches.length, 0);
    __setTestAfterMode(false);
  });

  await test('POST and DELETE — a locked roster refuses the player and accepts the admin', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    findPhase(db, UPCOMING_SEASON_ID, 'regular')!.status = 'LOCKED';
    __setTestSession(sessionFor(PLAYER_ID));
    assert.equal((await call(DELETE, 'DELETE', UPCOMING_SEASON_ID, PLAYER_ID)).status, 400);
    __setTestSession(sessionFor(OTHER_PLAYER_ID));
    assert.equal((await call(POST, 'POST', UPCOMING_SEASON_ID, OTHER_PLAYER_ID)).status, 400);
    assert.equal(seasonPlayersOf(db, UPCOMING_SEASON_ID).length, 1);
    __setTestSession(sessionFor(ADMIN_ID));
    assert.equal((await call(POST, 'POST', UPCOMING_SEASON_ID, OTHER_PLAYER_ID)).status, 201);
    await __flushTestAfter();
    __setTestAfterMode(false);
  });

  await test('DELETE — `void_played` lets an admin, never a player, change a live season (400/200)', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    const remove = () =>
      DELETE(jsonRequest(url(ACTIVE_SEASON_ID), 'DELETE', { player_id: PLAYER_ID, void_played: true }), {
        params: Promise.resolve({ id: String(ACTIVE_SEASON_ID) }),
      });
    __setTestSession(sessionFor(PLAYER_ID));
    assert.equal((await remove()).status, 400);
    assert.equal(db.matches.length, 1);
    __setTestSession(sessionFor(ADMIN_ID));
    assert.equal((await remove()).status, 200);
    assert.equal(seasonPlayersOf(db, ACTIVE_SEASON_ID).length, 0);
    assert.equal(db.matches.length, 0);
    // Left unflushed: the deferred rating recompute and Discord sync reach outside.
    __setTestAfterMode(false);
  });

  // Cases that also assert the resulting `season_players` roster state, kept as individual tests.
  // Each reaches the route's success path, which defers a discord-roles sync via afterBestEffort() —
  // __setTestAfterMode(true)/__flushTestAfter() let that run deterministically under test instead of
  // after() throwing (it requires a real Next.js request scope, which a directly-invoked handler
  // never has — see after.ts).
  await test('POST — admin adds another player to the roster (201)', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    __setTestSession(sessionFor(ADMIN_ID));
    const res = await call(POST, 'POST', UPCOMING_SEASON_ID, OTHER_PLAYER_ID);
    await __flushTestAfter();
    assert.equal(res.status, 201);
    assert.deepEqual(
      seasonPlayersOf(db, UPCOMING_SEASON_ID).map((r) => r.player_id).sort(),
      [PLAYER_ID, OTHER_PLAYER_ID].sort(),
    );
    __setTestAfterMode(false);
  });

  await test('POST — non-admin adds themselves to the roster (201)', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    __setTestSession(sessionFor(OTHER_PLAYER_ID));
    const res = await call(POST, 'POST', UPCOMING_SEASON_ID, OTHER_PLAYER_ID);
    await __flushTestAfter();
    assert.equal(res.status, 201);
    assert.ok(seasonPlayersOf(db, UPCOMING_SEASON_ID).some((r) => r.player_id === OTHER_PLAYER_ID));
    __setTestAfterMode(false);
  });

  await test('DELETE — admin removes another player from the roster (200)', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    __setTestSession(sessionFor(ADMIN_ID));
    const res = await call(DELETE, 'DELETE', UPCOMING_SEASON_ID, PLAYER_ID);
    await __flushTestAfter();
    assert.equal(res.status, 200);
    assert.equal(seasonPlayersOf(db, UPCOMING_SEASON_ID).length, 0);
    __setTestAfterMode(false);
  });

  await test('DELETE — non-admin removes themselves from the roster (200)', async () => {
    __setTestAfterMode(true);
    const db = installFixture();
    __setTestSession(sessionFor(PLAYER_ID));
    const res = await call(DELETE, 'DELETE', UPCOMING_SEASON_ID, PLAYER_ID);
    await __flushTestAfter();
    assert.equal(res.status, 200);
    assert.equal(seasonPlayersOf(db, UPCOMING_SEASON_ID).length, 0);
    __setTestAfterMode(false);
  });

  await test('DELETE — non-admin removing a different player is rejected (403)', async () => {
    const db = installFixture();
    __setTestSession(sessionFor(OTHER_PLAYER_ID));
    const res = await call(DELETE, 'DELETE', UPCOMING_SEASON_ID, PLAYER_ID);
    assert.equal(res.status, 403);
    assert.equal(seasonPlayersOf(db, UPCOMING_SEASON_ID).length, 1);
  });

  __setTestSession(undefined);
  __setTestAdminClient(undefined);
  report();
}

await main();
