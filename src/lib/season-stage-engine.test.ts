/**
 * The append path's DB-touching functions: `planNextStage()` refuses a stage count or a season whose
 * week count doesn't match the settings, and `appendSeasonWeeks()` validates the weeks, calls
 * `append_season_weeks()` and maps its statuses. The RPC body itself is covered by the pgTAP suite.
 *
 * Run:  npx vitest run src/lib/season-stage-engine.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient, FakeRpcError, type FakeDb } from './test-support/fakeSupabase';
import { BASE_FORMAT_SETTINGS } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';
import { isFormatSettings } from './season-format';
import { appendSeasonWeeks, planNextStage } from './season-stage-engine';
import type { DraftScheduleWeek } from './season-schedule-validation';
import { seasonTables } from './test-support/seasonRows';

const SEASON_ID = 1;
const ROSTER = [1, 2, 3, 4];

function makeDb(): FakeDb {
  return {
    ...seasonTables({ id: SEASON_ID, name: 'Season 20', regular: { status: 'ACTIVE' } }),
    weeks: [],
    matches: [],
    player_match_stats: [],
    players: ROSTER.map((id) => ({ id, name: `Player ${id}` })),
    season_players: ROSTER.map((id, i) => ({ id: i + 1, season_id: SEASON_ID, player_id: id })),
    ops_errors: [],
  };
}

const week = (week_number: number, shirts: [number, number], skins: [number, number]): DraftScheduleWeek => ({
  week_number,
  bye_player_ids: [],
  matches: [{ match_number: 1, shirts, skins, pod_number: null, division: null }],
});

async function main() {
  await test('isFormatSettings: accepts real settings, rejects a wrong shape', () => {
    assert.equal(isFormatSettings(BASE_FORMAT_SETTINGS), true);
    assert.equal(isFormatSettings({ ...BASE_FORMAT_SETTINGS, stageRedraft: 'nope' }), false);
    assert.equal(isFormatSettings({ ...BASE_FORMAT_SETTINGS, stages: '2' }), false);
    assert.equal(isFormatSettings(null), false);
  });

  await test('planNextStage: refuses a season whose weeks differ from its planned stages', async () => {
    const db = makeDb();
    __setTestAdminClient(createFakeSupabaseClient(db));
    const result = await planNextStage(SEASON_ID, { ...BASE_FORMAT_SETTINGS, stages: 2 }, [2]);
    assert.ok(!result.ok);
    assert.match(result.issues[0], /season has 0 weeks, but its 1 planned stage\(s\) hold 2/);
  });

  /** A season with weeks 1-2 numbered as `numbers`, each holding one match scored unless `unscoredWeek` is its number. */
  const seasonWithWeeks = (numbers: number[], unscoredWeek?: number): FakeDb => {
    const db = makeDb();
    db.weeks = numbers.map((week_number, i) => ({ id: i + 1, season_id: SEASON_ID, phase: 'regular', week_number }));
    db.week_byes = [];
    db.matches = numbers.map((week_number, i) => ({ id: i + 1, week_id: i + 1, match_number: 1, final_score: week_number === unscoredWeek ? null : '13-5' }));
    db.player_match_stats = [];
    return db;
  };
  const twoStages = { ...BASE_FORMAT_SETTINGS, weeks: 4, stages: 2 };

  await test('planNextStage: refuses weeks that are not numbered 1 to the played count', async () => {
    __setTestAdminClient(createFakeSupabaseClient(seasonWithWeeks([1, 3])));
    const result = await planNextStage(SEASON_ID, twoStages, [2]);
    assert.ok(!result.ok);
    assert.match(result.issues[0], /numbered 1, 3/);
  });

  await test('planNextStage: refuses a season whose stages are all planned', async () => {
    __setTestAdminClient(createFakeSupabaseClient(seasonWithWeeks([1, 2, 3, 4])));
    const result = await planNextStage(SEASON_ID, twoStages, [2, 2]);
    assert.ok(!result.ok);
    assert.match(result.issues[0], /Every stage .* already planned/);
  });

  await test('planNextStage: refuses played stages that still hold an unscored match', async () => {
    __setTestAdminClient(createFakeSupabaseClient(seasonWithWeeks([1, 2], 2)));
    const result = await planNextStage(SEASON_ID, twoStages, [2]);
    assert.ok(!result.ok);
    assert.match(result.issues[0], /1 unscored match\(es\)/);
  });

  await test('appendSeasonWeeks: rejects weeks that fail integrity without calling the RPC', async () => {
    const db = makeDb();
    let called = false;
    const client = createFakeSupabaseClient(db, { append_season_weeks: () => ((called = true), { status: 'appended', weeks_created: 0, matches_created: 0 }) });
    __setTestAdminClient(client);
    const result = await appendSeasonWeeks(client, SEASON_ID, [week(3, [1, 2], [3, 99])]);
    assert.equal(result.status, 'invalid');
    assert.equal(called, false);
  });

  await test('appendSeasonWeeks: maps each RPC status', async () => {
    const statuses: Record<string, unknown> = {
      a: { status: 'not-materialized' },
      b: { status: 'week-number-conflict', last_week_number: 4 },
      c: { status: 'appended', weeks_created: 1, matches_created: 1 },
    };
    const outcomes: Record<string, unknown> = {
      a: { status: 'not-materialized' },
      b: { status: 'week-number-conflict', lastWeekNumber: 4 },
      c: { status: 'appended', weeksCreated: 1, matchesCreated: 1 },
    };
    for (const key of Object.keys(statuses)) {
      const db = makeDb();
      const client = createFakeSupabaseClient(db, { append_season_weeks: () => statuses[key] });
      __setTestAdminClient(client);
      assert.deepEqual(await appendSeasonWeeks(client, SEASON_ID, [week(3, [1, 2], [3, 4])]), outcomes[key]);
    }
  });

  await test('appendSeasonWeeks: an RPC error is recorded as an ops error and rethrown', async () => {
    const db = makeDb();
    const client = createFakeSupabaseClient(db, {
      append_season_weeks: () => {
        throw new FakeRpcError('boom');
      },
    });
    __setTestAdminClient(client);
    await assert.rejects(() => appendSeasonWeeks(client, SEASON_ID, [week(3, [1, 2], [3, 4])]));
    assert.equal(db.ops_errors?.length, 1);
  });

  report();
}

await main();
