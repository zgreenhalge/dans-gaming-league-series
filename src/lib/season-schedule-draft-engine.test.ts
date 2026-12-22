/**
 * Coverage for the DB-touching counterpart to season-schedule-engine.ts's pure planning:
 * generateSeasonScheduleDraft()/deleteSeasonScheduleDraft()/saveSeasonScheduleDraft()/
 * confirmSeasonScheduleDraft()/rollbackSeasonScheduleDraft(), the already-materialized guard each
 * one's underlying RPC enforces, and mapScheduleDraftError()'s error-code mapping.
 *
 * Both this file's functions (via their `supabaseAdmin` parameter) and the `./queries` helpers they
 * call into (`getSeasonRoster`, `getSeasonScheduleDraft`, both built on the `getAdminClient()`
 * singleton) must point at the same fake db — hence wiring both `__setTestAdminClient()` and passing the
 * fake as `supabaseAdmin` in every test below. The five `*_season_schedule_draft` RPCs this file's
 * functions call have no generic in-memory equivalent (arbitrary PL/pgSQL) — see
 * `test-support/seasonScheduleDraftRpc.ts`'s fakes, registered on every fixture below.
 *
 * Run:  npx vitest run src/lib/season-schedule-draft-engine.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient, type FakeDb } from './test-support/fakeSupabase';
import { makeSeasonScheduleDraftRpcHandlers } from './test-support/seasonScheduleDraftRpc';
import { test, report } from './test-support/miniTest';
import { buildRosterSchedule } from './season-schedule-engine';
import { validateDraftCompleteness, type CompletenessRequirement } from './season-schedule-validation';
import {
  generateSeasonScheduleDraft,
  deleteSeasonScheduleDraft,
  saveSeasonScheduleDraft,
  confirmSeasonScheduleDraft,
  rollbackSeasonScheduleDraft,
  mapScheduleDraftError,
  ScheduleAlreadyMaterializedError,
} from './season-schedule-draft-engine';
import { getSeasonScheduleDraft, toDraftScheduleWeeks } from './queries';
import type { DraftScheduleWeek } from './season-schedule-validation';
import { findPhase, seasonTables } from './test-support/seasonRows';

const SEASON_ID = 1;
const ROSTER = [1, 2, 3, 4, 5, 6, 7];

function makeDb(): FakeDb {
  return {
    ...seasonTables({ id: SEASON_ID, name: 'Season 20', regular: { status: 'UPCOMING' } }),
    weeks: [],
    matches: [],
    player_match_stats: [],
    players: ROSTER.map((id) => ({ id, name: `Player ${id}` })),
    season_players: ROSTER.map((id, i) => ({ id: i + 1, season_id: SEASON_ID, player_id: id })),
    season_schedule_draft_weeks: [],
    season_schedule_draft_matches: [],
    ops_errors: [],
  };
}

function installFixture(db: FakeDb): ReturnType<typeof createFakeSupabaseClient> {
  const client = createFakeSupabaseClient(db, makeSeasonScheduleDraftRpcHandlers());
  __setTestAdminClient(client);
  return client;
}

function draftWeeksOf(db: FakeDb) {
  return (db.season_schedule_draft_weeks ?? []).filter((w) => w.season_id === SEASON_ID);
}
function draftMatchesOf(db: FakeDb, weekId: unknown) {
  return (db.season_schedule_draft_matches ?? []).filter((m) => m.draft_week_id === weekId);
}


/** Seeds a played gauntlet of an earlier season whose matches all put players 1 and 2 on SHIRTS against players 3
 * and 4 on SKINS — so, in a career-wide `getSideBalance()`, players 1 and 2 end `count` up and
 * players 3 and 4 end `count` down, without touching this season's own weeks. */
function addGauntletSideHistory(db: FakeDb, count: number): void {
  const PAST_SEASON_ID = 2;
  const GAUNTLET_WEEK_ID = 50;
  const past = seasonTables({ id: PAST_SEASON_ID, name: 'Season 19', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ARCHIVED' } });
  db.seasons.push(...past.seasons);
  db.season_phases.push(...past.season_phases);
  db.weeks.push({ id: GAUNTLET_WEEK_ID, season_id: PAST_SEASON_ID, phase: 'playoffs', week_number: 1 });
  for (let i = 0; i < count; i++) {
    const matchId = 500 + i;
    db.matches.push({ id: matchId, week_id: GAUNTLET_WEEK_ID, match_number: i + 1, final_score: '13-9', is_playoff_game: true });
    ([[1, 'SHIRTS'], [2, 'SHIRTS'], [3, 'SKINS'], [4, 'SKINS']] as const).forEach(([player_id, faction], j) => {
      db.player_match_stats.push({ id: matchId * 10 + j, match_id: matchId, player_id, faction });
    });
  }
}

/** Each player's SHIRTS minus SKINS appearances across a season's draft. */
function draftSideBalance(db: FakeDb): Map<number, number> {
  const balance = new Map<number, number>(ROSTER.map((id) => [id, 0]));
  const weekIds = new Set(draftWeeksOf(db).map((w) => w.id));
  for (const m of db.season_schedule_draft_matches.filter((row) => weekIds.has(row.draft_week_id))) {
    for (const key of ['shirts_player1_id', 'shirts_player2_id'] as const) balance.set(m[key] as number, balance.get(m[key] as number)! + 1);
    for (const key of ['skins_player1_id', 'skins_player2_id'] as const) balance.set(m[key] as number, balance.get(m[key] as number)! - 1);
  }
  return balance;
}

/** Replaces the season's draft with just the first `count` weeks of the 7-player round robin,
 * written straight into the draft tables. */
async function persistFirstWeeks(client: ReturnType<typeof installFixture>, count: number): Promise<void> {
  const plan = buildRosterSchedule(ROSTER).slice(0, count);
  await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
  await deleteSeasonScheduleDraft(client as never, SEASON_ID);
  for (const week of plan) {
    const { data: weekRow } = await client
      .from('season_schedule_draft_weeks')
      .insert({ season_id: SEASON_ID, phase: 'regular', week_number: week.week })
      .select('id')
      .single();
    const weekId = (weekRow as { id: number }).id;
    if (week.byePlayerIds.length > 0) {
      await client.from('season_schedule_draft_byes').insert(week.byePlayerIds.map((player_id) => ({ draft_week_id: weekId, player_id })));
    }
    await client.from('season_schedule_draft_matches').insert(
      week.matches.map((m, i) => ({
        draft_week_id: weekId,
        match_number: i + 1,
        shirts_player1_id: m.shirts[0],
        shirts_player2_id: m.shirts[1],
        skins_player1_id: m.skins[0],
        skins_player2_id: m.skins[1],
      })),
    );
  }
}

/** The fewest leading weeks of the 7-player round robin in which every pair has met (as teammates
 * or opponents) while some pair has not yet partnered — a draft only the looser requirement accepts. */
function prefixWhereEveryPairMeets(): number {
  const plan = buildRosterSchedule(ROSTER);
  for (let count = 1; count <= plan.length; count++) {
    const weeks = plan.slice(0, count).map((w) => ({
      week_number: w.week,
      bye_player_ids: w.byePlayerIds,
      matches: w.matches.map((m, i) => ({ match_number: i + 1, shirts: m.shirts, skins: m.skins })),
    }));
    const meets = validateDraftCompleteness(weeks, ROSTER, 'every-pair-meets').complete;
    const roundRobin = validateDraftCompleteness(weeks, ROSTER, 'round-robin').complete;
    if (meets && !roundRobin) return count;
  }
  throw new Error('no prefix of the round robin meets every pair before it partners every pair');
}

const expectedWeekCount = buildRosterSchedule(ROSTER).length;

async function main() {
  // ─── generateSeasonScheduleDraft ────────────────────────────────────────────

  await test('generateSeasonScheduleDraft: persists one draft week+matches row set per planned week', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);

    const weeks = draftWeeksOf(db);
    assert.equal(weeks.length, expectedWeekCount);
    for (const w of weeks) {
      assert.ok(draftMatchesOf(db, w.id).length > 0);
    }
  });

  await test('generateSeasonScheduleDraft: regenerating replaces the previous draft wholesale', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    // Hand-edit a bye so a stale leftover from the first generation would be detectable.
    const firstWeek1 = draftWeeksOf(db).find((w) => w.week_number === 1)!;
    db.season_schedule_draft_byes.push({ draft_week_id: firstWeek1.id, player_id: -1 });

    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    const secondWeekIds = draftWeeksOf(db).map((w) => w.id);

    assert.equal(secondWeekIds.length, expectedWeekCount);
    assert.ok(db.season_schedule_draft_byes.every((b) => b.player_id !== -1), 'the hand-edited leftover from the first generation must be gone');
    // Old matches referencing the deleted week rows must not linger.
    assert.ok(db.season_schedule_draft_matches.every((m) => secondWeekIds.includes(m.draft_week_id)));
  });

  await test('generateSeasonScheduleDraft: refuses once the season has a real (materialized) schedule', async () => {
    const db = makeDb();
    db.weeks.push({ id: 999, season_id: SEASON_ID, phase: 'regular', week_number: 1 });
    const client = installFixture(db);
    await assert.rejects(() => generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER), ScheduleAlreadyMaterializedError);
  });

  await test('generateSeasonScheduleDraft: gauntlet-only side history steers the labelling, and every match count stays within one', async () => {
    const control = makeDb();
    await generateSeasonScheduleDraft(installFixture(control) as never, SEASON_ID, ROSTER);
    const controlBalance = draftSideBalance(control);

    // Players 1/2 carry +8 (always SHIRTS) and 3/4 carry -8 (always SKINS) from gauntlet matches
    // alone — no regular-season history — so the generator must seat 1/2 on SKINS more and 3/4 on
    // SHIRTS more than it does for the same roster with no history.
    const withHistory = makeDb();
    addGauntletSideHistory(withHistory, 8);
    await generateSeasonScheduleDraft(installFixture(withHistory) as never, SEASON_ID, ROSTER);
    const historyBalance = draftSideBalance(withHistory);

    for (const id of [1, 2]) {
      assert.ok(historyBalance.get(id)! < controlBalance.get(id)!, `player ${id}: gauntlet SHIRTS history should push this season's labelling toward SKINS`);
    }
    for (const id of [3, 4]) {
      assert.ok(historyBalance.get(id)! > controlBalance.get(id)!, `player ${id}: gauntlet SKINS history should push this season's labelling toward SHIRTS`);
    }

    // The gauntlet's matches add side balance only: they must not change who plays how often.
    const appearances = new Map<number, number>(ROSTER.map((id) => [id, 0]));
    const weekIds = new Set(draftWeeksOf(withHistory).map((w) => w.id));
    for (const m of withHistory.season_schedule_draft_matches.filter((row) => weekIds.has(row.draft_week_id))) {
      for (const key of ['shirts_player1_id', 'shirts_player2_id', 'skins_player1_id', 'skins_player2_id'] as const) {
        appearances.set(m[key] as number, appearances.get(m[key] as number)! + 1);
      }
    }
    const counts = [...appearances.values()];
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, 'gauntlet history must not unbalance match counts');
  });

  // ─── deleteSeasonScheduleDraft ───────────────────────────────────────────────

  await test('deleteSeasonScheduleDraft: removes every draft week and match for the season', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    assert.ok(draftWeeksOf(db).length > 0);

    await deleteSeasonScheduleDraft(client as never, SEASON_ID);
    assert.equal(draftWeeksOf(db).length, 0);
    assert.equal(db.season_schedule_draft_matches.length, 0);
  });

  await test('deleteSeasonScheduleDraft: clears the format settings stored with the draft', async () => {
    const db = makeDb();
    const client = installFixture(db);
    findPhase(db, SEASON_ID, 'regular')!.format_settings = { weeks: 4 };
    await deleteSeasonScheduleDraft(client as never, SEASON_ID);
    assert.equal(findPhase(db, SEASON_ID, 'regular')!.format_settings, null);
  });

  await test('deleteSeasonScheduleDraft: refuses once the season has a real schedule', async () => {
    const db = makeDb();
    db.weeks.push({ id: 999, season_id: SEASON_ID, phase: 'regular', week_number: 1 });
    const client = installFixture(db);
    await assert.rejects(() => deleteSeasonScheduleDraft(client as never, SEASON_ID), ScheduleAlreadyMaterializedError);
  });

  // ─── saveSeasonScheduleDraft ─────────────────────────────────────────────────

  await test('saveSeasonScheduleDraft: an integrity violation is rejected without writing anything', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    const before = JSON.stringify(db.season_schedule_draft_matches);

    // Two weeks claiming the same week_number is a duplicate-week integrity violation.
    const badWeeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
    ];
    const result = await saveSeasonScheduleDraft(client as never, SEASON_ID, badWeeks);
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(db.season_schedule_draft_matches), before);
  });

  await test('saveSeasonScheduleDraft: reassigns bye/match participants for existing draft rows', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    const week1 = draftWeeksOf(db).find((w) => w.week_number === 1)!;
    const match1 = draftMatchesOf(db, week1.id).find((m) => m.match_number === 1)!;

    const edited: DraftScheduleWeek[] = [{ week_number: 1, bye_player_ids: [7], matches: [{ match_number: 1, shirts: [1, 3], skins: [2, 4] }] }];
    const result = await saveSeasonScheduleDraft(client as never, SEASON_ID, edited);
    assert.deepEqual(result, { ok: true });

    assert.deepEqual(
      db.season_schedule_draft_byes.filter((b) => b.draft_week_id === week1.id).map((b) => b.player_id),
      [7],
    );
    const updatedMatch = db.season_schedule_draft_matches.find((m) => m.id === match1.id)!;
    assert.deepEqual(
      [updatedMatch.shirts_player1_id, updatedMatch.shirts_player2_id, updatedMatch.skins_player1_id, updatedMatch.skins_player2_id],
      [1, 3, 2, 4],
    );
  });

  await test('saveSeasonScheduleDraft: a week_number with no matching draft row throws', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);

    const edited: DraftScheduleWeek[] = [{ week_number: 999, bye_player_ids: [], matches: [] }];
    await assert.rejects(() => saveSeasonScheduleDraft(client as never, SEASON_ID, edited), /no draft week 999 exists/);
  });

  await test('saveSeasonScheduleDraft: refuses once the season has a real schedule', async () => {
    const db = makeDb();
    db.weeks.push({ id: 999, season_id: SEASON_ID, phase: 'regular', week_number: 1 });
    const client = installFixture(db);
    await assert.rejects(() => saveSeasonScheduleDraft(client as never, SEASON_ID, []), ScheduleAlreadyMaterializedError);
  });

  // ─── confirmSeasonScheduleDraft ──────────────────────────────────────────────

  await test('confirmSeasonScheduleDraft: no-draft when nothing has been generated yet', async () => {
    const db = makeDb();
    const client = installFixture(db);
    const result = await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    assert.deepEqual(result, { status: 'no-draft' });
  });

  await test('confirmSeasonScheduleDraft: already-materialized once the season has real weeks', async () => {
    const db = makeDb();
    db.weeks.push({ id: 999, season_id: SEASON_ID, phase: 'regular', week_number: 1 });
    const client = installFixture(db);
    const result = await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    assert.deepEqual(result, { status: 'already-materialized' });
  });

  await test('confirmSeasonScheduleDraft: invalid when the draft doesn\'t cover every roster pair yet', async () => {
    const db = makeDb();
    const client = installFixture(db);
    // Persist only the FIRST planned week — a single week of a 7-player round robin can't possibly
    // cover every teammate/opponent pair, so completeness must fail.
    await persistFirstWeeks(client, 1);

    const result = await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    assert.equal(result.status, 'invalid');
    assert.ok(result.status === 'invalid' && (result.missingTeammatePairs.length > 0 || result.missingOpponentPairs.length > 0));
  });

  await test('generateSeasonScheduleDraft: stores the requirement with the draft, and leaves the stored one when omitted', async () => {
    const db = makeDb();
    const client = installFixture(db);
    const requirementOf = () => db.seasons.find((x) => x.id === SEASON_ID)!.schedule_requirement;

    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER, { requirement: 'every-pair-meets' });
    assert.equal(requirementOf(), 'every-pair-meets');

    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    assert.equal(requirementOf(), 'every-pair-meets');
  });

  await test('generateSeasonScheduleDraft: a refused (materialized) season keeps its requirement', async () => {
    const db = makeDb();
    db.weeks.push({ id: 999, season_id: SEASON_ID, phase: 'regular', week_number: 1 });
    const client = installFixture(db);
    await assert.rejects(
      () => generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER, { requirement: 'none' }),
      ScheduleAlreadyMaterializedError,
    );
    assert.equal(db.seasons.find((x) => x.id === SEASON_ID)!.schedule_requirement, 'round-robin');
  });

  await test('saveSeasonScheduleDraft: stores the requirement with the edit', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    const weeks = toDraftScheduleWeeks(await getSeasonScheduleDraft(SEASON_ID));

    const result = await saveSeasonScheduleDraft(client as never, SEASON_ID, weeks, 'none');
    assert.equal(result.ok, true);
    assert.equal(db.seasons.find((x) => x.id === SEASON_ID)!.schedule_requirement, 'none');
  });

  // ─── confirm against each requirement ────────────────────────────────────────

  const REQUIREMENT_OUTCOMES: { requirement: CompletenessRequirement; weeks: () => number; confirms: boolean }[] = [
    { requirement: 'round-robin', weeks: prefixWhereEveryPairMeets, confirms: false },
    { requirement: 'every-pair-meets', weeks: prefixWhereEveryPairMeets, confirms: true },
    { requirement: 'every-pair-meets', weeks: () => 1, confirms: false },
    { requirement: 'none', weeks: () => 1, confirms: true },
  ];
  for (const { requirement, weeks, confirms } of REQUIREMENT_OUTCOMES) {
    const count = weeks();
    await test(`confirmSeasonScheduleDraft: ${count} week(s) of the round robin ${confirms ? 'confirm' : 'are refused'} under '${requirement}'`, async () => {
      const db = makeDb();
      const client = installFixture(db);
      await persistFirstWeeks(client, count);
      db.seasons.find((x) => x.id === SEASON_ID)!.schedule_requirement = requirement;

      const result = await confirmSeasonScheduleDraft(client as never, SEASON_ID);
      assert.equal(result.status, confirms ? 'confirmed' : 'invalid');
      if (result.status === 'invalid' && requirement === 'every-pair-meets') {
        assert.ok(result.neverMetPairs.length > 0, 'the response names the pairs that never met');
        assert.equal(result.missingTeammatePairs.length, 0);
      }
    });
  }

  await test('confirmSeasonScheduleDraft: a complete draft materializes into real weeks/matches/player_match_stats', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);

    const result = await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    assert.equal(result.status, 'confirmed');
    assert.ok(result.status === 'confirmed');
    assert.equal(result.weeksCreated, expectedWeekCount);
    assert.equal(db.weeks.filter((w) => w.season_id === SEASON_ID).length, expectedWeekCount);
    assert.equal(db.matches.length, result.matchesCreated);
    assert.equal(db.player_match_stats.length, result.matchesCreated * 4);
    assert.ok(db.matches.every((m) => m.is_playoff_game === false && m.final_score === null));

    // Confirming twice must not double-materialize.
    const again = await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    assert.deepEqual(again, { status: 'already-materialized' });
  });

  // ─── rollbackSeasonScheduleDraft ──────────────────────────────────────────────

  await test('rollbackSeasonScheduleDraft: not-materialized when the season has no real schedule', async () => {
    const db = makeDb();
    const client = installFixture(db);
    const result = await rollbackSeasonScheduleDraft(client as never, SEASON_ID);
    assert.deepEqual(result, { status: 'not-materialized' });
  });

  await test('rollbackSeasonScheduleDraft: deletes every unplayed week, cascading its matches/stats', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    assert.ok(db.weeks.length > 0);

    const result = await rollbackSeasonScheduleDraft(client as never, SEASON_ID);
    assert.deepEqual(result, { status: 'rolled-back', weeksDeleted: expectedWeekCount, protectedWeekNumbers: [] });
    assert.equal(db.weeks.length, 0);
    assert.equal(db.matches.length, 0);
    assert.equal(db.player_match_stats.length, 0);
  });

  await test('rollbackSeasonScheduleDraft: a week with a played match is protected from deletion', async () => {
    const db = makeDb();
    const client = installFixture(db);
    await generateSeasonScheduleDraft(client as never, SEASON_ID, ROSTER);
    await confirmSeasonScheduleDraft(client as never, SEASON_ID);
    const week1 = db.weeks.find((w) => w.week_number === 1)!;
    const week1Match = db.matches.find((m) => m.week_id === week1.id)!;
    week1Match.final_score = '13-9';

    const result = await rollbackSeasonScheduleDraft(client as never, SEASON_ID);
    assert.equal(result.status, 'rolled-back');
    assert.ok(result.status === 'rolled-back' && result.protectedWeekNumbers.includes(1));
    assert.ok(db.weeks.some((w) => w.id === week1.id), 'the played week must survive rollback');
    assert.ok(db.matches.some((m) => m.id === week1Match.id), "the played week's match must survive rollback");
    // Every other (unplayed) week must still be gone.
    assert.ok(db.weeks.every((w) => w.week_number === 1));
  });

  // ─── mapScheduleDraftError ───────────────────────────────────────────────────

  await test('mapScheduleDraftError: an already-materialized error maps to 409, everything else to 500', async () => {
    assert.deepEqual(mapScheduleDraftError(new ScheduleAlreadyMaterializedError(SEASON_ID)), {
      error: `Season ${SEASON_ID}'s schedule has already been confirmed — its draft can no longer be edited`,
      status: 409,
    });
    assert.deepEqual(mapScheduleDraftError(new Error('boom')), { error: 'boom', status: 500 });
  });

  report();
}

await main();
