/**
 * Route-handler tests for PATCH /api/seasons/[id]/roster-lock.
 *
 * Run:  npx vitest run src/app/api/seasons/[id]/roster-lock/route.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { jsonRequest, sessionFor } from '@/lib/test-support/nextRequest';
import { test, report } from '@/lib/test-support/miniTest';
import { findPhase, seasonTables } from '@/lib/test-support/seasonRows';
import { seasonSignupsLockRpcs } from '@/lib/test-support/seasonSignupsLockRpc';
import { PATCH } from './route';

const ADMIN_ID = 1;
const PLAYER_ID = 2;
const UPCOMING_ID = 10;
const ACTIVE_ID = 20;

function installFixture(): FakeDb {
  const db: FakeDb = {
    players: [
      { id: ADMIN_ID, name: 'Alice', is_admin: true },
      { id: PLAYER_ID, name: 'Bob', is_admin: false },
    ],
    ...seasonTables(
      { id: UPCOMING_ID, name: 'Season 2' },
      { id: ACTIVE_ID, name: 'Season 1', regular: { status: 'ACTIVE' } },
    ),
    season_players: [],
    weeks: [],
    matches: [],
    player_match_stats: [],
    ops_errors: [],
  };
  __setTestAdminClient(createFakeSupabaseClient(db, seasonSignupsLockRpcs));
  return db;
}

async function call(seasonId: number, sessionPlayerId: number, body: unknown) {
  __setTestSession(sessionFor(sessionPlayerId));
  const res = await PATCH(jsonRequest(`http://localhost/api/seasons/${seasonId}/roster-lock`, 'PATCH', body), {
    params: Promise.resolve({ id: String(seasonId) }),
  });
  return res;
}

async function main() {
  await test('an admin locks and reopens an UPCOMING season', async () => {
    const db = installFixture();
    const regular = () => findPhase(db, UPCOMING_ID, 'regular')!;
    assert.equal((await call(UPCOMING_ID, ADMIN_ID, { locked: true })).status, 200);
    assert.equal(regular().status, 'LOCKED');
    assert.equal((await call(UPCOMING_ID, ADMIN_ID, { locked: false })).status, 200);
    assert.equal(regular().status, 'UPCOMING');
  });

  await test('a non-admin, a live season and a bad body are refused', async () => {
    const db = installFixture();
    assert.equal((await call(UPCOMING_ID, PLAYER_ID, { locked: true })).status, 403);
    assert.equal((await call(ACTIVE_ID, ADMIN_ID, { locked: true })).status, 409);
    assert.equal((await call(UPCOMING_ID, ADMIN_ID, { locked: 'yes' })).status, 400);
    assert.equal(findPhase(db, UPCOMING_ID, 'regular')!.status, 'UPCOMING');
  });

  await test('signups can’t reopen once the schedule is confirmed', async () => {
    const db = installFixture();
    findPhase(db, UPCOMING_ID, 'regular')!.status = 'LOCKED';
    db.weeks.push({ id: 1, season_id: UPCOMING_ID, phase: 'regular', week_number: 1 });
    assert.equal((await call(UPCOMING_ID, ADMIN_ID, { locked: false })).status, 409);
    assert.equal(findPhase(db, UPCOMING_ID, 'regular')!.status, 'LOCKED');
  });

  __setTestSession(undefined);
  __setTestAdminClient(undefined);
  report();
}

await main();
