/**
 * Route-handler harness for PATCH /api/seasons/[id]/format-settings — a season's stored settings are
 * replaced while the stages already planned keep their weeks.
 *
 * Run:  npx vitest run "src/app/api/seasons/[id]/format-settings/route.test.ts"
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { jsonRequest, sessionFor } from '@/lib/test-support/nextRequest';
import { makeSeasonScheduleDraftRpcHandlers } from '@/lib/test-support/seasonScheduleDraftRpc';
import { BASE_FORMAT_SETTINGS } from '@/lib/test-support/formatPlanFixtures';
import { test, report } from '@/lib/test-support/miniTest';
import { PATCH } from './route';
import { findPhase, seasonTables } from '@/lib/test-support/seasonRows';

const ADMIN_ID = 1;
const SEASON_ID = 10;
const ROSTER = [1, 2, 3, 4, 5, 6, 7, 8];
const STORED = { ...BASE_FORMAT_SETTINGS, weeks: 8, stages: 2 };

function installFixture(season: Record<string, unknown> = {}, rpc = makeSeasonScheduleDraftRpcHandlers()): FakeDb {
  const db: FakeDb = {
    players: ROSTER.map((id) => ({ id, is_admin: id === ADMIN_ID, name: `Player ${id}` })),
    ...seasonTables({ id: SEASON_ID, name: 'Season 20', regular: { status: 'ACTIVE', format_settings: STORED, format_stage_weeks: [4], ...season } }),
    season_players: ROSTER.map((id, i) => ({ id: i + 1, season_id: SEASON_ID, player_id: id })),
    ops_errors: [],
  };
  __setTestAdminClient(createFakeSupabaseClient(db, rpc));
  __setTestSession(sessionFor(ADMIN_ID));
  return db;
}

const patch = (body: unknown) =>
  PATCH(jsonRequest(`http://localhost/api/seasons/${SEASON_ID}/format-settings`, 'PATCH', body), { params: Promise.resolve({ id: String(SEASON_ID) }) });
const stored = (db: FakeDb) => findPhase(db, SEASON_ID, 'regular')!;

async function main() {
  await test('stores settings that split the weeks the planned stages leave (200)', async () => {
    const db = installFixture();
    const settings = { ...STORED, weeks: 9, draftOrder: 'straight' };
    assert.equal((await patch({ settings })).status, 200);
    assert.deepEqual(stored(db).format_settings, settings);
    assert.deepEqual(stored(db).format_stage_weeks, [4], 'the planned stage keeps its weeks');
  });

  await test('a stage planned after the route checked is refused by the database (409) and nothing is stored', async () => {
    const real = makeSeasonScheduleDraftRpcHandlers();
    const db = installFixture(
      {},
      {
        ...real,
        // An append lands between the route's check and its write.
        set_season_format_settings: (args, fakeDb) => {
          stored(fakeDb).format_stage_weeks = [4, 4];
          return real.set_season_format_settings(args, fakeDb);
        },
      },
    );
    const res = await patch({ settings: { ...STORED, weeks: 9 } });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /now hold 4, 4 weeks/);
    assert.deepEqual(stored(db).format_settings, STORED);
  });

  await test('refuses settings that leave a later stage no week (400) and stores nothing', async () => {
    const db = installFixture();
    const res = await patch({ settings: { ...STORED, weeks: 4 } });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /need at least 1 more/);
    assert.deepEqual(stored(db).format_settings, STORED);
  });

  await test('refuses settings the roster cannot play (400)', async () => {
    installFixture();
    assert.equal((await patch({ settings: { ...STORED, divisions: 3 } })).status, 400);
  });

  await test('refuses settings of the wrong shape (400)', async () => {
    installFixture();
    assert.equal((await patch({ settings: { weeks: 9 } })).status, 400);
  });

  await test('refuses a season with no stored settings (400) or one that is archived (400)', async () => {
    installFixture({ format_settings: null, format_stage_weeks: null });
    assert.equal((await patch({ settings: STORED })).status, 400);
    installFixture({ status: 'ARCHIVED' });
    assert.equal((await patch({ settings: STORED })).status, 400);
  });

  report();
}

await main();
