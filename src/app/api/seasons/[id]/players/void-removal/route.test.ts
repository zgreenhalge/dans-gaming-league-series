/**
 * Route-handler tests for POST /api/seasons/[id]/players/void-removal: the admin-only gate, the
 * season-name confirmation, and the removal that deletes a live season's schedule.
 *
 * Run:  npx vitest run src/app/api/seasons/[id]/players/void-removal/route.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { __setTestAfterMode } from '@/lib/after';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { jsonRequest, sessionFor } from '@/lib/test-support/nextRequest';
import { test, report } from '@/lib/test-support/miniTest';
import { seasonTables } from '@/lib/test-support/seasonRows';
import { seasonRosterRpcs } from '@/lib/test-support/seasonRosterRpc';
import { POST } from './route';

const ADMIN_ID = 1;
const PLAYER_ID = 2;
const LIVE_ID = 20;
const OVER_ID = 30;

function installFixture(): FakeDb {
  const db: FakeDb = {
    players: [
      { id: ADMIN_ID, is_admin: true },
      { id: PLAYER_ID, is_admin: false },
    ],
    ...seasonTables(
      { id: LIVE_ID, name: 'Season 2', regular: { status: 'ACTIVE' } },
      { id: OVER_ID, name: 'Season 3', regular: { status: 'ARCHIVED' } },
    ),
    season_players: [
      { season_id: LIVE_ID, player_id: PLAYER_ID },
      { season_id: OVER_ID, player_id: PLAYER_ID },
    ],
    weeks: [{ id: 1, season_id: LIVE_ID, week_number: 1, phase: 'regular' }],
    matches: [{ id: 1, week_id: 1, final_score: '13-7' }],
  };
  __setTestAdminClient(createFakeSupabaseClient(db, seasonRosterRpcs));
  return db;
}

function call(sessionPlayerId: number, seasonId: number, seasonName: string) {
  __setTestSession(sessionFor(sessionPlayerId));
  const url = `http://localhost/api/seasons/${seasonId}/players/void-removal`;
  return POST(jsonRequest(url, 'POST', { player_id: PLAYER_ID, season_name: seasonName }), {
    params: Promise.resolve({ id: String(seasonId) }),
  });
}

async function main() {
  const refusals = [
    { name: 'a player cannot, even for themselves (403)', as: PLAYER_ID, season: LIVE_ID, typed: 'Season 2', status: 403 },
    { name: 'the wrong season name is refused (400)', as: ADMIN_ID, season: LIVE_ID, typed: 'Season 1', status: 400 },
    { name: 'a finished season keeps its roster (400)', as: ADMIN_ID, season: OVER_ID, typed: 'Season 3', status: 400 },
  ];
  for (const c of refusals) {
    await test(c.name, async () => {
      const db = installFixture();
      assert.equal((await call(c.as, c.season, c.typed)).status, c.status);
      assert.equal(db.season_players.length, 2);
      assert.equal(db.matches.length, 1);
    });
  }

  await test('an admin removes a player from a live season, voiding its played matches (200)', async () => {
    // Queued and left unflushed: the deferred rating recompute and Discord sync reach outside.
    __setTestAfterMode(true);
    const db = installFixture();
    assert.equal((await call(ADMIN_ID, LIVE_ID, 'Season 2')).status, 200);
    assert.deepEqual(db.season_players.map((r) => r.season_id), [OVER_ID]);
    assert.equal(db.matches.length, 0);
    __setTestAfterMode(false);
  });

  __setTestSession(undefined);
  __setTestAdminClient(undefined);
  report();
}

await main();
