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
import { seasonTables } from '@/lib/test-support/seasonRows';

const ADMIN_ID = 1;
const SEASON_ID = 10;
const ROSTER = [1, 2, 3, 4, 5, 6, 7, 8];
const TWO_STAGES = { ...BASE_FORMAT_SETTINGS, weeks: 4, stages: 2 };
const STAGE_ONE = [2];

function installFixture(season: Record<string, unknown>): FakeDb {
  const db: FakeDb = {
    players: ROSTER.map((id) => ({ id, is_admin: id === ADMIN_ID, name: `Player ${id}` })),
    ...seasonTables({ id: SEASON_ID, name: 'Season 20', regular: { status: 'ACTIVE', ...season } }),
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

  const week = (n: number) => ({
    week_number: n,
    bye_player_ids: [],
    matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }, { match_number: 2, shirts: [5, 6], skins: [7, 8] }],
  });

  await test('stores reviewed weeks without planning again (201)', async () => {
    const db = installFixture({ format_settings: TWO_STAGES, format_stage_weeks: STAGE_ONE });
    db.weeks.push({ id: 1, season_id: SEASON_ID, phase: 'regular', week_number: 1 }, { id: 2, season_id: SEASON_ID, phase: 'regular', week_number: 2 });
    const rpcCalls: unknown[] = [];
    __setTestAdminClient(
      createFakeSupabaseClient(db, {
        append_season_weeks: (args) => {
          rpcCalls.push(args.p_weeks);
          return { status: 'appended', weeks_created: 2, matches_created: 4 };
        },
      }),
    );
    const res = await post({ weeks: [week(3), week(4)] });
    assert.equal(res.status, 201);
    assert.equal(rpcCalls.length, 1);
    assert.deepEqual(
      (rpcCalls[0] as { week_number: number }[]).map((w) => w.week_number),
      [3, 4],
    );
  });

  await test('refuses reviewed weeks the next stage no longer has room for (409)', async () => {
    // The settings now give the stage after the first 3 weeks, not 2.
    installFixture({ format_settings: { ...TWO_STAGES, weeks: 5 }, format_stage_weeks: STAGE_ONE });
    const res = await post({ weeks: [week(3), week(4)] });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /next stage is now 3 weeks, not 2/);
  });

  await test('refuses weeks once every stage is planned (409), and weeks of the wrong shape (400)', async () => {
    installFixture({ format_settings: TWO_STAGES, format_stage_weeks: [2, 2] });
    assert.equal((await post({ weeks: [week(5)] })).status, 409);
    assert.equal((await post({ weeks: [{ week_number: 5 }] })).status, 400);
  });

  report();
}

await main();
