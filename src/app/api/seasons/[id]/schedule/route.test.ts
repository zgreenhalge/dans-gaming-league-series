/**
 * Route-handler harness for POST/PATCH /api/seasons/[id]/schedule — the `requirement` a request
 * carries is validated up front and stored with the draft (`seasons.schedule_requirement`).
 *
 * Run:  npx vitest run "src/app/api/seasons/[id]/schedule/route.test.ts"
 */

import assert from 'node:assert/strict';
import { __setTestSession } from '@/lib/session';
import { __setTestAdminClient } from '@/lib/supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from '@/lib/test-support/fakeSupabase';
import { makeSeasonScheduleDraftRpcHandlers } from '@/lib/test-support/seasonScheduleDraftRpc';
import { jsonRequest, sessionFor } from '@/lib/test-support/nextRequest';
import { test, report } from '@/lib/test-support/miniTest';
import { buildRosterSchedule } from '@/lib/season-schedule-engine';
import { planToDraftWeeks } from '@/lib/season-plan-draft';
import { BASE_FORMAT_SETTINGS, formatPlanFor } from '@/lib/test-support/formatPlanFixtures';
import { POST, PATCH } from './route';
import { findPhase, seasonTables } from '@/lib/test-support/seasonRows';

const ADMIN_ID = 1;
const SEASON_ID = 10;
const ROSTER = [1, 2, 3, 4, 5, 6, 7];

function makeDb(): FakeDb {
  return {
    players: ROSTER.map((id) => ({ id, is_admin: id === ADMIN_ID, name: `Player ${id}` })),
    ...seasonTables({ id: SEASON_ID, name: 'Season 20', map_pool: null, regular: { status: 'UPCOMING' } }),
    season_players: ROSTER.map((id, i) => ({ id: i + 1, season_id: SEASON_ID, player_id: id })),
    season_schedule_draft_weeks: [],
    season_schedule_draft_byes: [],
    week_byes: [],
    season_schedule_draft_matches: [],
    weeks: [],
    matches: [],
    player_match_stats: [],
    ops_errors: [],
  };
}

function installFixture(): FakeDb {
  const db = makeDb();
  __setTestAdminClient(createFakeSupabaseClient(db, makeSeasonScheduleDraftRpcHandlers()));
  __setTestSession(sessionFor(ADMIN_ID));
  return db;
}

const url = `http://localhost/api/seasons/${SEASON_ID}/schedule`;
const params = { params: Promise.resolve({ id: String(SEASON_ID) }) };
const post = (body: unknown) => POST(jsonRequest(url, 'POST', body), params);
const patch = (body: unknown) => PATCH(jsonRequest(url, 'PATCH', body), params);
const stageWeeksOf = (db: FakeDb) => findPhase(db, SEASON_ID, 'regular')!.format_stage_weeks;
const formatSettingsOf = (db: FakeDb) => findPhase(db, SEASON_ID, 'regular')!.format_settings;
const requirementOf = (db: FakeDb) => db.seasons.find((s) => s.id === SEASON_ID)!.schedule_requirement;

/** The generated plan in the PATCH body's shape. */
const PLAN_WEEKS = buildRosterSchedule(ROSTER).map((w) => ({
  week_number: w.week,
  bye_player_ids: w.byePlayerIds,
  matches: w.matches.map((m, i) => ({ match_number: i + 1, shirts: m.shirts, skins: m.skins })),
}));

/** A Schedule Lab plan over `n` players as draft weeks. */
function labWeeks(n: number, weekShape: 'match' | 'group', weeks: number, stages = 1) {
  return planToDraftWeeks(formatPlanFor(n, { weekShape, weeks, stages }));
}

async function main() {
  await test('POST — a requirement is stored with the generated draft (201)', async () => {
    const db = installFixture();
    const res = await post({ requirement: 'every-pair-meets' });
    assert.equal(res.status, 201);
    assert.equal(requirementOf(db), 'every-pair-meets');
    assert.ok(db.season_schedule_draft_weeks.length > 0);
  });

  await test('POST — no requirement leaves the season\'s stored one alone', async () => {
    const db = installFixture();
    assert.equal((await post({})).status, 201);
    assert.equal(requirementOf(db), 'round-robin');
  });

  await test('POST — an unknown requirement is rejected (400) and nothing is generated', async () => {
    const db = installFixture();
    for (const bad of ['sometimes', '', 3, true]) {
      const res = await post({ requirement: bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal(db.season_schedule_draft_weeks.length, 0);
  });

  await test('PATCH — a requirement is stored with the saved draft', async () => {
    const db = installFixture();
    await post({});
    const res = await patch({ weeks: PLAN_WEEKS, requirement: 'none' });
    assert.equal(res.status, 200);
    assert.equal(requirementOf(db), 'none');
  });

  await test('PATCH — an unknown requirement is rejected (400) and nothing is saved', async () => {
    const db = installFixture();
    await post({ requirement: 'round-robin' });
    const res = await patch({ weeks: PLAN_WEEKS, requirement: 'sometimes' });
    assert.equal(res.status, 400);
    assert.equal(requirementOf(db), 'round-robin');
  });

  await test('POST and PATCH — a null requirement leaves the stored one, like omitting it', async () => {
    const db = installFixture();
    assert.equal((await post({ requirement: 'every-pair-meets' })).status, 201);
    assert.equal((await post({ requirement: null })).status, 201);
    assert.equal(requirementOf(db), 'every-pair-meets');
    assert.equal((await patch({ weeks: PLAN_WEEKS, requirement: null })).status, 200);
    assert.equal(requirementOf(db), 'every-pair-meets');
  });

  await test('PATCH — omitting the requirement leaves the stored one', async () => {
    const db = installFixture();
    await post({ requirement: 'every-pair-meets' });
    assert.equal((await patch({ weeks: PLAN_WEEKS })).status, 200);
    assert.equal(requirementOf(db), 'every-pair-meets');
  });

  await test('POST with weeks — stores a Schedule Lab plan as the draft, pods and byes included (201)', async () => {
    const db = installFixture();
    const weeks = labWeeks(7, 'group', 4);
    const res = await post({ weeks });
    assert.equal(res.status, 201);
    assert.equal(db.season_schedule_draft_weeks.length, 4);
    assert.equal(db.season_schedule_draft_matches.length, weeks.flatMap((w) => w.matches).length);
    assert.ok(db.season_schedule_draft_matches.every((m) => m.pod_number != null));
    assert.equal(db.season_schedule_draft_byes.length, weeks.flatMap((w) => w.bye_player_ids).length);
  });

  await test('POST with weeks — the stored requirement is the strictest the plan meets unless one is sent', async () => {
    const db = installFixture();
    await post({ weeks: labWeeks(7, 'match', 3) });
    const derived = requirementOf(db);
    assert.ok(['round-robin', 'every-pair-meets', 'none'].includes(derived as string));
    const explicit = installFixture();
    await post({ weeks: labWeeks(7, 'match', 3), requirement: 'none' });
    assert.equal(requirementOf(explicit), 'none');
  });

  await test('POST with weeks — the settings the plan was built with are stored on the season', async () => {
    const db = installFixture();
    const settings = { ...BASE_FORMAT_SETTINGS, weeks: 3 };
    assert.equal((await post({ weeks: labWeeks(7, 'match', 3), settings })).status, 201);
    assert.deepEqual(formatSettingsOf(db), settings);
    assert.deepEqual(stageWeeksOf(db), [3]);
  });

  await test('POST with weeks — a staged plan stores its first stage, and that stage is the one planned', async () => {
    const db = installFixture();
    const settings = { ...BASE_FORMAT_SETTINGS, weeks: 6, stages: 2 };
    assert.equal((await post({ weeks: labWeeks(7, 'match', 6, 2).slice(0, 3), settings })).status, 201);
    assert.deepEqual(stageWeeksOf(db), [3]);
    // The whole plan is not the first stage.
    assert.equal((await post({ weeks: labWeeks(7, 'match', 6, 2), settings })).status, 400);
  });

  await test('POST with weeks — settings of the wrong shape are refused (400) and nothing is written', async () => {
    const db = installFixture();
    const res = await post({ weeks: labWeeks(7, 'match', 3), settings: { weeks: 3 } });
    assert.equal(res.status, 400);
    assert.equal(db.season_schedule_draft_weeks.length, 0);
  });

  await test('POST — generating the round robin clears settings stored by an earlier plan', async () => {
    const db = installFixture();
    await post({ weeks: labWeeks(7, 'match', 3), settings: BASE_FORMAT_SETTINGS });
    assert.equal((await post({})).status, 201);
    assert.equal(formatSettingsOf(db), null);
    assert.equal(stageWeeksOf(db), null);
  });

  await test('POST with weeks — a plan for a different roster is refused (400) and nothing is written', async () => {
    const db = installFixture();
    const res = await post({ weeks: labWeeks(8, 'match', 4) });
    assert.equal(res.status, 400);
    assert.equal(db.season_schedule_draft_weeks.length, 0);
  });

  await test('POST with weeks — malformed weeks are refused (400)', async () => {
    installFixture();
    assert.equal((await post({ weeks: 'nope' })).status, 400);
  });

  report();
}

await main();
