/**
 * Unit tests for `src/lib/demo/liveScore.ts`: the pure `rowToLiveScore()`/`createLiveScoreGuard()`
 * helpers, and the DB-touching `putLiveScoreEvent()`/`getLiveScore()`/`clearLiveScore()`/
 * `clearLiveScoreBestEffort()` against `fakeSupabase.ts`. `pullDemoAndClearLiveScore()` is not
 * covered here — it wraps `ensureDemoInR2()`'s real DatHost/R2 IO, out of scope per
 * `docs/patterns.md`'s "test external IO by extracting the logic around it" convention.
 *
 * Run:  npx vitest run src/lib/demo/liveScore.test.ts
 */

import assert from 'node:assert/strict';
import {
  rowToLiveScore,
  createLiveScoreGuard,
  putLiveScoreEvent,
  getLiveScore,
  clearLiveScore,
  clearLiveScoreBestEffort,
} from './liveScore';
import { createFakeSupabaseClient, clientFailingOn, type FakeDb } from '../test-support/fakeSupabase';
import { test, report } from '../test-support/miniTest';

const MATCH_ID = 100;

// --- rowToLiveScore: snake_case DB row -> camelCase ---
test('rowToLiveScore: maps DB columns to the camelCase shape', () => {
  const row = rowToLiveScore(MATCH_ID, { shirts_score: 5, skins_score: 3, round: 8, updated_at: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(row, { matchId: MATCH_ID, shirts: 5, skins: 3, round: 8, players: null, updatedAt: '2026-01-01T00:00:00.000Z' });
});

// --- createLiveScoreGuard: out-of-order update protection ---
test('createLiveScoreGuard: a newer version for the same match is accepted, an older one is not', () => {
  const accept = createLiveScoreGuard();
  assert.equal(accept(MATCH_ID, '2026-01-01T00:00:01.000Z'), true);
  assert.equal(accept(MATCH_ID, '2026-01-01T00:00:00.000Z'), false); // older — race loser
  assert.equal(accept(MATCH_ID, '2026-01-01T00:00:02.000Z'), true); // newer
});

test('createLiveScoreGuard: once deleted, nothing else for that match is accepted', () => {
  const accept = createLiveScoreGuard();
  assert.equal(accept(MATCH_ID, '2026-01-01T00:00:00.000Z'), true);
  assert.equal(accept(MATCH_ID, 'deleted'), true);
  assert.equal(accept(MATCH_ID, '2026-01-01T00:00:05.000Z'), false); // a live score never comes back
});

test('createLiveScoreGuard: an update for a different match is always accepted', () => {
  const accept = createLiveScoreGuard();
  accept(MATCH_ID, 'deleted');
  assert.equal(accept(MATCH_ID + 1, '2026-01-01T00:00:00.000Z'), true); // unambiguously fresh
});

// --- putLiveScoreEvent / getLiveScore: parse + upsert round trip ---
async function main() {
  await test('putLiveScoreEvent: going_live seeds the row at 0-0 with no round, and returns it', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, { event: 'going_live', matchid: MATCH_ID });
    assert.equal(written!.shirts, 0);
    assert.equal(written!.skins, 0);
    assert.equal(written!.round, null);
    const row = await getLiveScore(supabase, MATCH_ID);
    assert.equal(row!.shirts, 0);
    assert.equal(row!.skins, 0);
    assert.equal(row!.round, null);
  });

  await test('putLiveScoreEvent: reports the scrim night the match belongs to, and null for a league match or an unknown one', async () => {
    const db: FakeDb = {
      live_match_score: [],
      matches: [
        { id: MATCH_ID, week_id: null, scrim_night_id: 5 },
        { id: MATCH_ID + 1, week_id: 10, scrim_night_id: null },
      ],
    };
    const supabase = createFakeSupabaseClient(db);
    assert.equal((await putLiveScoreEvent(supabase, { event: 'going_live', matchid: MATCH_ID }))!.scrimNightId, 5);
    assert.equal((await putLiveScoreEvent(supabase, { event: 'going_live', matchid: MATCH_ID + 1 }))!.scrimNightId, null);
    assert.equal((await putLiveScoreEvent(supabase, { event: 'going_live', matchid: MATCH_ID + 2 }))!.scrimNightId, null);
  });

  await test('putLiveScoreEvent: round_end upserts the running score and round number, and returns it', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, {
      event: 'round_end', matchid: MATCH_ID, round_number: 5,
      team1: { score: 3 }, team2: { score: 2 },
    });
    assert.equal(written!.shirts, 3);
    assert.equal(written!.skins, 2);
    assert.equal(written!.round, 5);
    const row = await getLiveScore(supabase, MATCH_ID);
    assert.equal(row!.shirts, 3);
    assert.equal(row!.skins, 2);
    assert.equal(row!.round, 5);
  });

  await test('putLiveScoreEvent: round_end with a players[] list returns per-player stats split by side, but doesn\'t persist them', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, {
      event: 'round_end', matchid: MATCH_ID, round_number: 17,
      team1: {
        score: 13,
        players: [
          { steamid: '76561198047509293', name: 'oof', stats: { kills: 16, deaths: 12, assists: 3, damage: 1743, rounds_played: 17 } },
          { steamid: '76561197989938638', name: 'smigel', stats: { kills: 11, deaths: 7, assists: 2, damage: 1178, rounds_played: 17 } },
        ],
      },
      team2: {
        score: 4,
        players: [
          { steamid: '76561198032737314', name: 'kingfisher', stats: { kills: 10, deaths: 14, assists: 3, damage: 1133, rounds_played: 17 } },
        ],
      },
    });
    assert.deepEqual(written!.players, {
      shirts: [
        { steamId: '76561198047509293', name: 'oof', kills: 16, deaths: 12, assists: 3, damage: 1743, roundsPlayed: 17 },
        { steamId: '76561197989938638', name: 'smigel', kills: 11, deaths: 7, assists: 2, damage: 1178, roundsPlayed: 17 },
      ],
      skins: [
        { steamId: '76561198032737314', name: 'kingfisher', kills: 10, deaths: 14, assists: 3, damage: 1133, roundsPlayed: 17 },
      ],
    });
    // Not a live_match_score column — only score/round land there.
    const row = await getLiveScore(supabase, MATCH_ID);
    assert.equal(row!.players, null);
  });

  await test('putLiveScoreEvent: going_live has no players[] to report', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, { event: 'going_live', matchid: MATCH_ID });
    assert.equal(written!.players, null);
  });

  await test('putLiveScoreEvent: round_end with an empty/absent players[] on both sides reports no players', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, {
      event: 'round_end', matchid: MATCH_ID, round_number: 1, team1: { score: 1 }, team2: { score: 0 },
    });
    assert.equal(written!.players, null);
  });

  await test('putLiveScoreEvent: a players[] entry missing steamid or stats is skipped, not fatal', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, {
      event: 'round_end', matchid: MATCH_ID, round_number: 1,
      team1: { score: 1, players: [{ name: 'no steamid', stats: { kills: 1 } }, { steamid: '111' }] },
      team2: { score: 0, players: [{ steamid: '222', name: 'valid', stats: { kills: 5, deaths: 1, assists: 0, damage: 400, rounds_played: 1 } }] },
    });
    assert.deepEqual(written!.players, {
      shirts: [],
      skins: [{ steamId: '222', name: 'valid', kills: 5, deaths: 1, assists: 0, damage: 400, roundsPlayed: 1 }],
    });
  });

  await test('putLiveScoreEvent: map_result upserts the final score (no round number)', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    await putLiveScoreEvent(supabase, { event: 'map_result', matchid: MATCH_ID, team1: { score: 13 }, team2: { score: 9 } });
    const row = await getLiveScore(supabase, MATCH_ID);
    assert.equal(row!.shirts, 13);
    assert.equal(row!.round, null);
  });

  await test('putLiveScoreEvent: a second event for the same match overwrites, not duplicates, the row', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    await putLiveScoreEvent(supabase, { event: 'going_live', matchid: MATCH_ID });
    await putLiveScoreEvent(supabase, { event: 'round_end', matchid: MATCH_ID, round: 1, team1: { score: 1 }, team2: { score: 0 } });
    assert.equal(db.live_match_score!.length, 1);
    assert.equal((await getLiveScore(supabase, MATCH_ID))!.shirts, 1);
  });

  await test('putLiveScoreEvent: an unrelated event type is a no-op and returns null', async () => {
    const db: FakeDb = { live_match_score: [] };
    const supabase = createFakeSupabaseClient(db);
    const written = await putLiveScoreEvent(supabase, { event: 'series_start', matchid: MATCH_ID });
    assert.equal(written, null);
    assert.equal(db.live_match_score!.length, 0);
  });

  await test('putLiveScoreEvent: a failed upsert throws instead of silently dropping the write (#576)', async () => {
    const db: FakeDb = { live_match_score: [] };
    const failing = clientFailingOn(createFakeSupabaseClient(db), 'live_match_score', 'upsert', {
      code: 'TEST', message: 'simulated upsert failure',
    });
    await assert.rejects(
      () => putLiveScoreEvent(failing, { event: 'going_live', matchid: MATCH_ID }),
      (err: { message?: string }) => err.message === 'simulated upsert failure',
    );
  });

  await test('getLiveScore: null when no row exists for the match', async () => {
    const supabase = createFakeSupabaseClient({ live_match_score: [] });
    assert.equal(await getLiveScore(supabase, MATCH_ID), null);
  });

  await test('clearLiveScore: removes the row for the match, leaving others untouched', async () => {
    const db: FakeDb = {
      live_match_score: [
        { match_id: MATCH_ID, shirts_score: 5, skins_score: 3, round: 10, updated_at: '2026-01-01T00:00:00.000Z' },
        { match_id: MATCH_ID + 1, shirts_score: 1, skins_score: 1, round: 2, updated_at: '2026-01-01T00:00:00.000Z' },
      ],
    };
    const supabase = createFakeSupabaseClient(db);
    await clearLiveScore(supabase, MATCH_ID);
    assert.equal(await getLiveScore(supabase, MATCH_ID), null);
    assert.ok(await getLiveScore(supabase, MATCH_ID + 1));
  });

  await test('clearLiveScoreBestEffort: clears the row and dismisses a stale live_score_clear ops error', async () => {
    const db: FakeDb = {
      live_match_score: [{ match_id: MATCH_ID, shirts_score: 5, skins_score: 3, round: 10, updated_at: '2026-01-01T00:00:00.000Z' }],
      ops_errors: [{ entity_type: 'match', entity_id: MATCH_ID, operation: 'live_score_clear', message: 'prior failure', occurred_at: '2026-01-01T00:00:00.000Z', dismissed_at: null }],
    };
    const supabase = createFakeSupabaseClient(db);
    await clearLiveScoreBestEffort(supabase, MATCH_ID);
    assert.equal(await getLiveScore(supabase, MATCH_ID), null);
    assert.ok(db.ops_errors![0].dismissed_at !== null, 'the live ops error should be dismissed on success');
  });

  report();
}

await main();
