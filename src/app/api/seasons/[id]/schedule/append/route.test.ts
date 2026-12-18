/**
 * Route-handler harness for POST /api/seasons/[id]/schedule/append — the plan uses the format
 * settings stored on the season, and the weeks it has decide which stage is next.
 *
 * Run:  npx vitest run "src/app/api/seasons/[id]/schedule/append/route.test.ts"
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { jsonRequest, sessionFor } from '@/lib/test-support/nextRequest';
import { BASE_FORMAT_SETTINGS } from '@/lib/test-support/formatPlanFixtures';
import { test, report } from '@/lib/test-support/miniTest';
import { POST } from './route';

const ADMIN_ID = 1;
const SEASON_ID = 10;
const ROSTER = [1, 2, 3, 4, 5, 6, 7, 8];
const TWO_STAGES = { ...BASE_FORMAT_SETTINGS, weeks: 4, stages: 2 };
const STAGE_ONE = [2];

function installFixture(season: Record<string, unknown>): FakeDb {
  const db: FakeDb = {
    players: ROSTER.map((id) => ({ id, is_admin: id === ADMIN_ID, name: `Player ${id}` })),
    seasons: [{ id: SEASON_ID, name: 'Season 20', status: 'ACTIVE', is_gauntlet: false, target_win_rounds: 13, ...season }],
    season_players: ROSTER.map((id, i) => ({ id: i + 1, season_id: SEASON_ID, player_id: id })),
    weeks: [],
    week_byes: [],
    matches: [],
    player_match_stats: [],
    ops_errors: [],
  };
  __setTestAdminClient(createFakeSupabaseClient(db));
  __setTestSession(sessionFor(ADMIN_ID));
  return db;
}

const post = (body: unknown) =>
  POST(jsonRequest(`http://localhost/api/seasons/${SEASON_ID}/schedule/append`, 'POST', body), { params: Promise.resolve({ id: String(SEASON_ID) }) });

async function main() {
  await test('refuses a season with no stored format settings (400)', async () => {
    installFixture({ format_settings: null, format_stage_weeks: null });
    const res = await post({});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /no stored format settings/);
  });

  await test('refuses stored settings of the wrong shape (400)', async () => {
    installFixture({ format_settings: { weeks: 4 }, format_stage_weeks: STAGE_ONE });
    assert.equal((await post({})).status, 400);
  });

  await test('plans from the stored settings: a season whose weeks differ from its planned stages is refused (400)', async () => {
    installFixture({ format_settings: TWO_STAGES, format_stage_weeks: STAGE_ONE });
    const res = await post({});
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /season has 0 weeks, but its 1 planned stage\(s\) hold 2/);
  });

  await test('refuses a season that is not ACTIVE (400)', async () => {
    installFixture({ status: 'UPCOMING', format_settings: TWO_STAGES, format_stage_weeks: STAGE_ONE });
    assert.equal((await post({})).status, 400);
  });

  report();
}

await main();
