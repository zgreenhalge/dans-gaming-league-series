/**
 * Coverage for the runtime gauntlet engine's DB-touching surface: `materializePod()` (pod ->
 * matches/stats), `resolveAndPropagate()` (score commit -> survivor propagation -> downstream
 * auto-materialization), and `saveManualDraft()` (the manual pod editor's `DraftPod[]` ->
 * gauntlet_pods/gauntlet_pod_slots reconciliation, including its `reconcile_gauntlet_draft` RPC).
 *
 * Both `gauntlet-engine.ts` itself (via its `supabaseAdmin` parameter) and the `./queries` helpers
 * it calls into (`getSeason`, `getSeasonLeaderboard`, etc. — all built on the
 * `getAdminClient()` singleton, not `supabaseAdmin`) must point at the *same* fake db, or the
 * two halves of one call would read/write different in-memory databases — hence wiring both
 * `__setTestAdminClient()` and passing the fake as `supabaseAdmin` in every test below.
 *
 * The `reconcile_gauntlet_draft` RPC has no generic in-memory equivalent (see fakeSupabase.ts's own
 * header comment) — `makeReconcileGauntletDraftRpc()` (test-support/reconcileGauntletDraftRpc.ts,
 * shared with seasons/[id]/gauntlet/pods/route.test.ts) is a test-local fake implementation
 * registered via `createFakeSupabaseClient(db, { reconcile_gauntlet_draft: ... })`, covering exactly
 * the delete/insert/update/slot-rewrite/materialization-race-skip shape `saveManualDraft()` actually
 * calls it with. `replace_gauntlet_shape`, which the bracket build and a settings change write
 * through, is faked the same way (`makeReplaceGauntletShapeRpc()`, test-support/replaceGauntletShapeRpc.ts).
 *
 * Run:  npx vitest run src/lib/gauntlet-engine.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient, type FakeDb, type Row, type RpcHandler } from './test-support/fakeSupabase';
import { makeReconcileGauntletDraftRpc } from './test-support/reconcileGauntletDraftRpc';
import { makeReplaceGauntletShapeRpc } from './test-support/replaceGauntletShapeRpc';
import { makeSetGauntletVetoFormatRpc } from './test-support/setGauntletVetoFormatRpc';
import { test, report } from './test-support/miniTest';
import { materializePod, resolveAndPropagate, saveManualDraft, deleteGauntlet, trySeedGauntlet, tryBuildGauntletShape, tryReplaceGauntletSettings, tryReplacePairingAndVeto, trySetGauntletVetoFormat, lockInCustomBracket } from './gauntlet-engine';
import { emptyDraftPod, type DraftPod } from './gauntlet-draft';
import { defaultPlayoffsSettings, type PlayoffsPhase, type PlayoffsSettings } from './playoffs-format';
import { findPhase, phaseRow, seasonTables } from './test-support/seasonRows';

// ─── shared fixture plumbing ─────────────────────────────────────────────────

function makePlayers(ids: number[]): Row[] {
  return ids.map((id) => ({ id, name: `Player ${id}`, is_admin: false }));
}

/** Wires `db` up as both the `getAdminClient()` singleton (via `__setTestAdminClient()`, for the
 * `./queries`/`gauntlet-engine.ts` helpers built on it) and returns the same client for direct use as
 * a test's `supabaseAdmin` argument — one fake client per fixture, not two independent ones pointed
 * at the same `db`. */
function installFixture(db: FakeDb): ReturnType<typeof createFakeSupabaseClient> {
  const client = createFakeSupabaseClient(db, {
    reconcile_gauntlet_draft: makeReconcileGauntletDraftRpc(),
    replace_gauntlet_shape: makeReplaceGauntletShapeRpc(),
    set_gauntlet_veto_format: makeSetGauntletVetoFormatRpc(),
  });
  __setTestAdminClient(client);
  return client;
}

function podsOf(db: FakeDb, seasonId: number): Row[] {
  return (db.gauntlet_pods ?? []).filter((p) => p.season_id === seasonId);
}
function slotsOf(db: FakeDb, podId: number): Row[] {
  return (db.gauntlet_pod_slots ?? []).filter((s) => s.pod_id === podId).sort((a, b) => (a.slot_index as number) - (b.slot_index as number));
}

/** The season the materializePod fixtures' pod belongs to, its gauntlet storing no playoffs settings
 *  unless `playoffs` gives some. */
const podSeason = (playoffs: Row = {}) =>
  seasonTables({ id: 10, name: 'Season 9', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ACTIVE', ...playoffs } });

async function main() {
  // ─── materializePod ────────────────────────────────────────────────────────

  await test('materializePod: creates a week, two matches, and 8 zero-stat player rows, ranked by seed', async () => {
  const db: FakeDb = {
    ...podSeason(),
    weeks: [],
    matches: [],
    player_match_stats: [],
    gauntlet_pods: [{ id: 900, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: false, week_id: null, match1_id: null, match2_id: null }],
    gauntlet_pod_slots: [],
    players: makePlayers([1, 2, 3, 4]),
  };
  const client = installFixture(db);

  const seedByPlayer = new Map([[1, 1], [2, 2], [3, 3], [4, 4]]);
  await materializePod(client as never, { id: 900, season_id: 10, round_number: 1 }, [
    { player_id: 4 }, { player_id: 2 }, { player_id: 1 }, { player_id: 3 },
  ], seedByPlayer);

  assert.equal(db.weeks.length, 1);
  assert.equal(db.weeks[0].season_id, 10);
  assert.equal(db.weeks[0].phase, 'playoffs');
  assert.equal(db.weeks[0].week_number, 1);

  assert.equal(db.matches.length, 2);
  assert.ok(db.matches.every((m) => m.is_playoff_game === true && m.final_score === null));
  const [m1, m2] = [...db.matches].sort((a, b) => (a.match_number as number) - (b.match_number as number));
  assert.equal(m1.match_number, 1);
  assert.equal(m2.match_number, 2);

  // ranked by seed: r0=seed1(p1), r1=seed2(p2), r2=seed3(p3), r3=seed4(p4)
  // game1 shirts=[r0,r1]=[1,2] skins=[r2,r3]=[3,4]; game2 shirts=[r0,r2]=[1,3] skins=[r1,r3]=[2,4]
  const statsFor = (matchId: unknown) => db.player_match_stats.filter((s) => s.match_id === matchId);
  const game1 = statsFor(m1.id);
  assert.equal(game1.length, 4);
  assert.deepEqual(game1.find((s) => s.player_id === 1)!.faction, 'SHIRTS');
  assert.deepEqual(game1.find((s) => s.player_id === 2)!.faction, 'SHIRTS');
  assert.deepEqual(game1.find((s) => s.player_id === 3)!.faction, 'SKINS');
  assert.deepEqual(game1.find((s) => s.player_id === 4)!.faction, 'SKINS');
  assert.ok(game1.every((s) => s.kills === 0 && s.is_win === false));

  const pod = db.gauntlet_pods.find((p) => p.id === 900)!;
  assert.equal(pod.week_id, db.weeks[0].id);
  assert.equal(pod.match1_id, m1.id);
  assert.equal(pod.match2_id, m2.id);
});

  await test('materializePod: a concurrent claim (match1_id already set) deletes the orphaned match1 and creates nothing else', async () => {
  const db: FakeDb = {
    ...podSeason(),
    weeks: [{ id: 1, season_id: 10, phase: 'playoffs', week_number: 1 }],
    matches: [],
    player_match_stats: [],
    // Already claimed by a "concurrent" winner.
    gauntlet_pods: [{ id: 900, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: false, week_id: 1, match1_id: 555, match2_id: null }],
    gauntlet_pod_slots: [],
    players: makePlayers([1, 2, 3, 4]),
  };
  const client = installFixture(db);

  await materializePod(client as never, { id: 900, season_id: 10, round_number: 1 }, [
    { player_id: 1 }, { player_id: 2 }, { player_id: 3 }, { player_id: 4 },
  ], new Map([[1, 1], [2, 2], [3, 3], [4, 4]]));

  // Only the orphaned match1 attempt should have existed and then been deleted; match2 and stats
  // never get created for the losing caller.
  assert.equal(db.matches.length, 0);
  assert.equal(db.player_match_stats.length, 0);
  assert.equal(db.gauntlet_pods.find((p) => p.id === 900)!.match2_id, null);
});

  await test('materializePod: SHIRTS/SKINS choice favors whichever pair keeps real career balance closer to zero', async () => {
    const db: FakeDb = {
      ...podSeason(),
      weeks: [{ id: 1, season_id: 10, phase: 'regular', week_number: 1 }],
      matches: [
        { id: 800, week_id: 1, match_number: 1, final_score: '13-9', is_playoff_game: false },
        { id: 801, week_id: 1, match_number: 2, final_score: '13-11', is_playoff_game: false },
      ],
      // Player 1 (seed 1, the pod's top seed) already has a real +2 SHIRTS/SKINS career balance from
      // played regular-season matches — enough that the balance-aware choice should land them on
      // SKINS instead, even though they're the pod's top-ranked occupant.
      player_match_stats: [
        { id: 1, match_id: 800, player_id: 1, faction: 'SHIRTS', is_win: true },
        { id: 2, match_id: 801, player_id: 1, faction: 'SHIRTS', is_win: true },
      ],
      gauntlet_pods: [{ id: 900, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: false, week_id: null, match1_id: null, match2_id: null }],
      gauntlet_pod_slots: [],
      players: makePlayers([1, 2, 3, 4]),
    };
    const client = installFixture(db);

    const seedByPlayer = new Map([[1, 1], [2, 2], [3, 3], [4, 4]]);
    await materializePod(client as never, { id: 900, season_id: 10, round_number: 1 }, [
      { player_id: 1 }, { player_id: 2 }, { player_id: 3 }, { player_id: 4 },
    ], seedByPlayer);

    const podWeekId = db.gauntlet_pods.find((p) => p.id === 900)!.week_id;
    const [m1] = [...db.matches].filter((m) => m.week_id === podWeekId).sort((a, b) => (a.match_number as number) - (b.match_number as number));
    const game1 = db.player_match_stats.filter((s) => s.match_id === m1.id);
    assert.equal(game1.find((s) => s.player_id === 1)!.faction, 'SKINS', 'player 1 already +2 real balance should land on SKINS, not SHIRTS');
  });

  await test('materializePod: a balanced gauntlet lets the engine split the pod, keeping the top two seeds apart', async () => {
    const phase: PlayoffsPhase = { kind: 'playoffs', fieldSize: 4, settings: { ...defaultPlayoffsSettings(4)!, podPairing: 'balanced' } };
    const db: FakeDb = {
      ...podSeason({ format_settings: phase }),
      weeks: [],
      matches: [],
      player_match_stats: [],
      // Seeds 1-4 rated from strongest to weakest: the seed-advantage split {1+2 vs 3+4} would be
      // the most lopsided game the pod can hold.
      player_rating_history: [35, 29, 23, 17].map((mu, i) => ({
        id: i + 1, player_id: i + 1, mu, sigma: 2, ehog_rating: mu * 40, formula_version: 'ehog_v1', sequence_index: 1,
      })),
      gauntlet_pods: [{ id: 900, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: false, week_id: null, match1_id: null, match2_id: null }],
      gauntlet_pod_slots: [],
      players: makePlayers([1, 2, 3, 4]),
    };
    const client = installFixture(db);

    await materializePod(client as never, { id: 900, season_id: 10, round_number: 1 }, [
      { player_id: 1 }, { player_id: 2 }, { player_id: 3 }, { player_id: 4 },
    ], new Map([[1, 1], [2, 2], [3, 3], [4, 4]]));

    const pod = db.gauntlet_pods.find((p) => p.id === 900)!;
    for (const matchId of [pod.match1_id, pod.match2_id]) {
      const rows = db.player_match_stats.filter((r) => r.match_id === matchId);
      assert.equal(rows.length, 4);
      const factionOf = (id: number) => rows.find((r) => r.player_id === id)!.faction;
      assert.notEqual(factionOf(1), factionOf(2), `seeds 1 and 2 are teammates in match ${matchId}`);
    }
  });

// ─── resolveAndPropagate ─────────────────────────────────────────────────────

function twoPodFixture(): FakeDb {
  // Pod A (id 100, round 1, single): already materialized as match1=500 / match2=501, with player 1
  // going 2-0 (the sole "single" survivor) — everyone else 0-1 or 1-1.
  // Pod B (id 200, round 2, Final): slot 0 awaits pod A's survivor; slots 1-3 already seeded to
  // players 5, 6, 7 directly, so the moment slot 0 fills, all 4 are present and pod B should
  // auto-materialize.
  return {
    ...seasonTables({ id: 10, name: 'Season 9', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ACTIVE' } }),
    weeks: [
      { id: 1, season_id: 10, phase: 'playoffs', week_number: 1 },
      // A played week for the regular season (id 10) so isSeasonFullyPlayed() sees it as actually
      // done, matching its ARCHIVED status above.
      { id: 2, season_id: 10, phase: 'regular', week_number: 1 },
    ],
    matches: [
      { id: 500, week_id: 1, match_number: 1, final_score: '13-9', is_playoff_game: true },
      { id: 501, week_id: 1, match_number: 2, final_score: '13-11', is_playoff_game: true },
      { id: 502, week_id: 2, match_number: 1, final_score: '13-9' },
    ],
    player_match_stats: [
      { id: 1, match_id: 500, player_id: 1, is_win: true },
      { id: 2, match_id: 500, player_id: 4, is_win: true },
      { id: 3, match_id: 500, player_id: 2, is_win: false },
      { id: 4, match_id: 500, player_id: 3, is_win: false },
      { id: 5, match_id: 501, player_id: 1, is_win: true },
      { id: 6, match_id: 501, player_id: 3, is_win: true },
      { id: 7, match_id: 501, player_id: 2, is_win: false },
      { id: 8, match_id: 501, player_id: 4, is_win: false },
    ],
    gauntlet_pods: [
      { id: 100, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: false, week_id: 1, match1_id: 500, match2_id: 501 },
      { id: 200, season_id: 10, round_number: 2, pod_index: 0, advance_rule: 'single', is_final: true, week_id: null, match1_id: null, match2_id: null },
    ],
    gauntlet_pod_slots: [
      { id: 1, pod_id: 100, slot_index: 0, source_kind: 'seed', source_seed: 1, source_pod_id: null, player_id: 1 },
      { id: 2, pod_id: 100, slot_index: 1, source_kind: 'seed', source_seed: 2, source_pod_id: null, player_id: 2 },
      { id: 3, pod_id: 100, slot_index: 2, source_kind: 'seed', source_seed: 3, source_pod_id: null, player_id: 3 },
      { id: 4, pod_id: 100, slot_index: 3, source_kind: 'seed', source_seed: 4, source_pod_id: null, player_id: 4 },
      { id: 5, pod_id: 200, slot_index: 0, source_kind: 'pod', source_seed: null, source_pod_id: 100, player_id: null },
      { id: 6, pod_id: 200, slot_index: 1, source_kind: 'seed', source_seed: 5, source_pod_id: null, player_id: 5 },
      { id: 7, pod_id: 200, slot_index: 2, source_kind: 'seed', source_seed: 6, source_pod_id: null, player_id: 6 },
      { id: 8, pod_id: 200, slot_index: 3, source_kind: 'seed', source_seed: 7, source_pod_id: null, player_id: 7 },
    ],
    players: makePlayers([1, 2, 3, 4, 5, 6, 7]),
  };
}

  await test('resolveAndPropagate: the single-elim 2-0 survivor is written into the downstream slot, which auto-materializes once full', async () => {
  const db = twoPodFixture();
  const client = installFixture(db);

  await resolveAndPropagate(client as never, 500);

  const podBSlot0 = db.gauntlet_pod_slots.find((s) => s.pod_id === 200 && s.slot_index === 0)!;
  assert.equal(podBSlot0.player_id, 1);

  const podB = db.gauntlet_pods.find((p) => p.id === 200)!;
  assert.ok(podB.match1_id != null, 'pod B should have materialized once all 4 slots filled');
  assert.ok(podB.match2_id != null);
  assert.equal(db.weeks.filter((w) => w.season_id === 10 && w.phase === 'playoffs').length, 2, 'a new week for round 2 should have been created');
});

  await test('resolveAndPropagate: a wildcard pod advances every player with at least one win, up to downstream capacity', async () => {
  const db: FakeDb = {
    ...seasonTables({ id: 10, name: 'Season 9', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ACTIVE' } }),
    weeks: [
      { id: 1, season_id: 10, phase: 'playoffs', week_number: 1 },
      // A played week for the regular season (id 10) so isSeasonFullyPlayed() sees it as actually
      // done, matching its ARCHIVED status above.
      { id: 2, season_id: 10, phase: 'regular', week_number: 1 },
    ],
    matches: [
      { id: 500, week_id: 1, match_number: 1, final_score: '13-9', is_playoff_game: true },
      { id: 501, week_id: 1, match_number: 2, final_score: '13-11', is_playoff_game: true },
      { id: 502, week_id: 2, match_number: 1, final_score: '13-9' },
    ],
    // Wildcard pod: players 1 and 2 each win exactly one game (1 win each -> both survive);
    // players 3 and 4 win nothing.
    player_match_stats: [
      { id: 1, match_id: 500, player_id: 1, is_win: true },
      { id: 2, match_id: 500, player_id: 4, is_win: false },
      { id: 3, match_id: 500, player_id: 2, is_win: false },
      { id: 4, match_id: 500, player_id: 3, is_win: false },
      { id: 5, match_id: 501, player_id: 1, is_win: false },
      { id: 6, match_id: 501, player_id: 3, is_win: false },
      { id: 7, match_id: 501, player_id: 2, is_win: true },
      { id: 8, match_id: 501, player_id: 4, is_win: false },
    ],
    gauntlet_pods: [
      { id: 100, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'wildcard', is_final: false, week_id: 1, match1_id: 500, match2_id: 501 },
      { id: 200, season_id: 10, round_number: 2, pod_index: 0, advance_rule: 'single', is_final: true, week_id: null, match1_id: null, match2_id: null },
    ],
    gauntlet_pod_slots: [
      { id: 1, pod_id: 100, slot_index: 0, source_kind: 'seed', source_seed: 1, source_pod_id: null, player_id: 1 },
      { id: 2, pod_id: 100, slot_index: 1, source_kind: 'seed', source_seed: 2, source_pod_id: null, player_id: 2 },
      { id: 3, pod_id: 100, slot_index: 2, source_kind: 'seed', source_seed: 3, source_pod_id: null, player_id: 3 },
      { id: 4, pod_id: 100, slot_index: 3, source_kind: 'seed', source_seed: 4, source_pod_id: null, player_id: 4 },
      { id: 5, pod_id: 200, slot_index: 0, source_kind: 'pod', source_seed: null, source_pod_id: 100, player_id: null },
      { id: 6, pod_id: 200, slot_index: 1, source_kind: 'pod', source_seed: null, source_pod_id: 100, player_id: null },
      { id: 7, pod_id: 200, slot_index: 2, source_kind: 'seed', source_seed: 5, source_pod_id: null, player_id: 5 },
      { id: 8, pod_id: 200, slot_index: 3, source_kind: 'seed', source_seed: 6, source_pod_id: null, player_id: 6 },
    ],
    players: makePlayers([1, 2, 3, 4, 5, 6]),
  };
  const client = installFixture(db);

  await resolveAndPropagate(client as never, 500);

  const filled = db.gauntlet_pod_slots.filter((s) => s.pod_id === 200 && (s.slot_index === 0 || s.slot_index === 1)).map((s) => s.player_id);
  assert.deepEqual(filled.sort(), [1, 2]);
});

  await test('resolveAndPropagate: survivors fill the downstream slots best seed first, whatever order the stats rows arrive in', async () => {
  // Wildcard pod A (round 1) sends players 1 and 2 on (one win each). Player 2 holds the better
  // seed (1 vs 2) but player 1's stat rows come first, so row order alone would hand player 1 the
  // first slot the database returns. The earlier group (pod 201, pod_index 0) must get the best seed.
  const db: FakeDb = {
    ...seasonTables({ id: 10, name: 'Season 9', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ACTIVE' } }),
    weeks: [
      { id: 1, season_id: 10, phase: 'playoffs', week_number: 1 },
      { id: 2, season_id: 10, phase: 'regular', week_number: 1 },
    ],
    matches: [
      { id: 500, week_id: 1, match_number: 1, final_score: '13-9', is_playoff_game: true },
      { id: 501, week_id: 1, match_number: 2, final_score: '13-11', is_playoff_game: true },
      { id: 502, week_id: 2, match_number: 1, final_score: '13-9' },
    ],
    player_match_stats: [
      { id: 1, match_id: 500, player_id: 1, is_win: true },
      { id: 2, match_id: 500, player_id: 4, is_win: false },
      { id: 3, match_id: 500, player_id: 2, is_win: false },
      { id: 4, match_id: 500, player_id: 3, is_win: false },
      { id: 5, match_id: 501, player_id: 1, is_win: false },
      { id: 6, match_id: 501, player_id: 3, is_win: false },
      { id: 7, match_id: 501, player_id: 2, is_win: true },
      { id: 8, match_id: 501, player_id: 4, is_win: false },
    ],
    gauntlet_pods: [
      { id: 100, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'wildcard', is_final: false, week_id: 1, match1_id: 500, match2_id: 501 },
      { id: 200, season_id: 10, round_number: 2, pod_index: 1, advance_rule: 'single', is_final: true, week_id: null, match1_id: null, match2_id: null },
      { id: 201, season_id: 10, round_number: 2, pod_index: 0, advance_rule: 'single', is_final: false, week_id: null, match1_id: null, match2_id: null },
    ],
    gauntlet_pod_slots: [
      { id: 1, pod_id: 100, slot_index: 0, source_kind: 'seed', source_seed: 2, source_pod_id: null, player_id: 1 },
      { id: 2, pod_id: 100, slot_index: 1, source_kind: 'seed', source_seed: 1, source_pod_id: null, player_id: 2 },
      { id: 3, pod_id: 100, slot_index: 2, source_kind: 'seed', source_seed: 3, source_pod_id: null, player_id: 3 },
      { id: 4, pod_id: 100, slot_index: 3, source_kind: 'seed', source_seed: 4, source_pod_id: null, player_id: 4 },
      { id: 6, pod_id: 201, slot_index: 0, source_kind: 'pod', source_seed: null, source_pod_id: 100, player_id: null },
      { id: 5, pod_id: 200, slot_index: 0, source_kind: 'pod', source_seed: null, source_pod_id: 100, player_id: null },
    ],
    players: makePlayers([1, 2, 3, 4]),
  };
  const client = installFixture(db);

  await resolveAndPropagate(client as never, 500);

  const playerIn = (slotId: number) => db.gauntlet_pod_slots.find((sl) => sl.id === slotId)!.player_id;
  assert.equal(playerIn(6), 2, 'the best seed takes the earlier group (round 2, pod_index 0)');
  assert.equal(playerIn(5), 1, 'the 2nd-best seed takes the later group');
});

  await test('resolveAndPropagate: no-ops when the pod is the Final (nobody advances from it)', async () => {
  const db = twoPodFixture();
  // Make pod A itself the Final so propagation must not touch anything.
  db.gauntlet_pods.find((p) => p.id === 100)!.is_final = true;
  const client = installFixture(db);
  const before = JSON.stringify(db.gauntlet_pod_slots);

  await resolveAndPropagate(client as never, 500);
  assert.equal(JSON.stringify(db.gauntlet_pod_slots), before);
});

  await test('resolveAndPropagate: no-ops while the pod\'s other match is still unplayed', async () => {
  const db = twoPodFixture();
  db.matches.find((m) => m.id === 501)!.final_score = null;
  const client = installFixture(db);

  await resolveAndPropagate(client as never, 500);
  const podBSlot0 = db.gauntlet_pod_slots.find((s) => s.pod_id === 200 && s.slot_index === 0)!;
  assert.equal(podBSlot0.player_id, null);
});

  await test('resolveAndPropagate: no-ops for a match that isn\'t linked to any pod', async () => {
  const db = twoPodFixture();
  const client = installFixture(db);
  // Should simply return without throwing.
  await resolveAndPropagate(client as never, 99999);
});

// ─── saveManualDraft ─────────────────────────────────────────────────────────

function draftFixtureDb(): FakeDb {
  return {
    ...seasonTables({ id: 30, name: 'Season 11', map_pool: ['Foroglio', 'Vertigo', 'Cobblestone', 'Nuke', 'Inferno'], regular: { status: 'ARCHIVED' } }),
    // A played week/match so isSeasonFullyPlayed() (the manual editor's materialization gate) sees
    // this regular season as actually done, matching its ARCHIVED status above.
    weeks: [{ id: 1, season_id: 30, phase: 'regular', week_number: 1 }],
    matches: [{ id: 1, week_id: 1, match_number: 1, final_score: '13-9' }],
    player_match_stats: [],
    gauntlet_pods: [],
    gauntlet_pod_slots: [],
    players: makePlayers([1, 2, 3, 4, 5, 6, 7]),
    // Seeds 1-7 map straight to player_id 1-7 via descending win_rate_percentage.
    player_season_leaderboard: [1, 2, 3, 4, 5, 6, 7].map((id, i) => ({
      season_id: 30, player_id: id, player_name: `Player ${id}`, matches_played: 1, matches_won: 1, matches_lost: 0,
      win_rate_percentage: 100 - i * 10, total_kills: 0, total_deaths: 0, kd_ratio: 0, total_damage: 0, total_rounds_played: 0,
    })),
  };
}

function draftPod(overrides: Partial<DraftPod> & { key: string }): DraftPod {
  return { ...emptyDraftPod(overrides.key, overrides.round_number ?? 1, overrides.pod_index ?? 0), ...overrides };
}

/** A complete one-pod bracket: the Final, seating the given seeds. */
function finalOnly(seeds: number[], overrides: Partial<DraftPod> = {}): DraftPod[] {
  return [draftPod({ key: 'final', is_final: true, advance_rule: 'single', slots: seeds.map((seed) => ({ kind: 'seed', seed })), ...overrides })];
}

  await test('saveManualDraft: an integrity violation is rejected before touching the database', async () => {
  const db = draftFixtureDb();
  const client = installFixture(db);

  const pods: DraftPod[] = [draftPod({ key: 'a', is_final: true }), draftPod({ key: 'b', is_final: true })];
  const result = await saveManualDraft(client as never, 30, pods);
  assert.equal(result.status, 'invalid');
  assert.equal(db.gauntlet_pods.length, 0);
  assert.equal(findPhase(db, 30, 'playoffs'), undefined, 'no playoffs phase should have been created');
});

  await test('saveManualDraft: a missing season is not-eligible', async () => {
  const db = draftFixtureDb();
  const client = installFixture(db);

  const result = await saveManualDraft(client as never, 99999, finalOnly([1, 2, 3, 4]));
  assert.deepEqual(result, { status: 'not-eligible', reason: 'Season not found' });
});

  await test('saveManualDraft: a seed number the current roster can\'t resolve is rejected', async () => {
  const db = draftFixtureDb();
  db.season_phases.push(phaseRow(30, 'playoffs', { status: 'ACTIVE' }));
  const client = installFixture(db);

  const result = await saveManualDraft(client as never, 30, finalOnly([99, 1, 2, 3]));
  assert.equal(result.status, 'invalid');
  assert.ok(result.status === 'invalid' && result.errors[0].includes('Seed 99'));
});

  await test('saveManualDraft: an incomplete bracket is refused before touching the database', async () => {
  const db = draftFixtureDb();
  const client = installFixture(db);

  const pods = finalOnly([1, 2, 3, 4]);
  pods[0].slots[3] = { kind: 'empty' };
  const result = await saveManualDraft(client as never, 30, pods);
  assert.deepEqual(result, { status: 'invalid', errors: ['1 slot still unassigned.'] });
  assert.equal(findPhase(db, 30, 'playoffs'), undefined, 'no playoffs phase should have been created');
});

  await test('saveManualDraft: a season with no gauntlet has nothing to repair', async () => {
  const db = draftFixtureDb();
  const client = installFixture(db);

  const result = await saveManualDraft(client as never, 30, finalOnly([1, 2, 3, 4]));
  assert.deepEqual(result, { status: 'not-eligible', reason: 'This season has no gauntlet to repair' });
  assert.equal(findPhase(db, 30, 'playoffs'), undefined, 'no playoffs phase should have been created');
});

  await test('saveManualDraft: persists new pods/slots, resolving seeds to players, and materializes a fully-seeded pod', async () => {
  const db = draftFixtureDb();
  db.season_phases.push(phaseRow(30, 'playoffs', { status: 'ACTIVE' }));
  const client = installFixture(db);

  const pods: DraftPod[] = [
    draftPod({
      key: 'r1',
      round_number: 1,
      pod_index: 0,
      advance_rule: 'single',
      slots: [{ kind: 'seed', seed: 1 }, { kind: 'seed', seed: 2 }, { kind: 'seed', seed: 3 }, { kind: 'seed', seed: 4 }],
    }),
    draftPod({
      key: 'final',
      round_number: 2,
      pod_index: 0,
      is_final: true,
      slots: [{ kind: 'advance', sourcePodKey: 'r1', ordinal: 0 }, { kind: 'seed', seed: 5 }, { kind: 'seed', seed: 6 }, { kind: 'seed', seed: 7 }],
    }),
  ];

  const result = await saveManualDraft(client as never, 30, pods);
  assert.equal(result.status, 'saved');
  assert.ok(result.status === 'saved');

  assert.equal(podsOf(db, 30).length, 2);
  const r1 = db.gauntlet_pods.find((p) => p.round_number === 1)!;
  const final = db.gauntlet_pods.find((p) => p.is_final)!;

  // r1's seed slots resolved to real player_ids via the leaderboard (seed i -> player i).
  assert.deepEqual(slotsOf(db, r1.id as number).map((s) => s.player_id), [1, 2, 3, 4]);
  // final's advance slot references r1 and has no player yet (nothing has been played).
  const finalSlots = slotsOf(db, final.id as number);
  assert.equal(finalSlots[0].source_kind, 'pod');
  assert.equal(finalSlots[0].source_pod_id, r1.id);
  assert.equal(finalSlots[0].player_id, null);

  // r1 was fully seeded and the regular season is ARCHIVED -> it should have materialized.
  assert.ok(r1.match1_id != null, 'r1 should have materialized');
  assert.equal(final.match1_id, null, 'the final waits on r1\'s winner, so it should not materialize');
});

  await test('saveManualDraft: a pod that materializes between the initial read and the reconcile RPC is skipped, reported as a warning, and left untouched', async () => {
    const db = draftFixtureDb();
    // Persisted but NOT YET materialized when saveManualDraft does its initial getGauntletBracketShape()
    // read — this is what makes the pod eligible for update/slot-rewrite in the first place.
    db.season_phases.push(phaseRow(30, 'playoffs', { status: 'ACTIVE' }));
    db.gauntlet_pods.push({ id: 500, season_id: 30, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: true, week_id: null, match1_id: null, match2_id: null });
    db.gauntlet_pod_slots.push(
      { id: 1, pod_id: 500, slot_index: 0, source_kind: 'seed', source_seed: 1, source_pod_id: null, player_id: 1 },
      { id: 2, pod_id: 500, slot_index: 1, source_kind: 'seed', source_seed: 2, source_pod_id: null, player_id: 2 },
      { id: 3, pod_id: 500, slot_index: 2, source_kind: 'seed', source_seed: 3, source_pod_id: null, player_id: 3 },
      { id: 4, pod_id: 500, slot_index: 3, source_kind: 'seed', source_seed: 4, source_pod_id: null, player_id: 4 },
    );
    // A one-off RPC handler that simulates a concurrent resolveAndPropagate() materializing pod 500
    // in the gap between saveManualDraft()'s initial read and this RPC call actually landing — the
    // exact race `reconcile_gauntlet_draft()`'s own re-check (mirrored by the shared fake's
    // isMaterialized() guard) exists to protect against, per gauntlet-engine.ts's comment above the
    // RPC call. Needs its own client (installFixture()'s default RPC handler won't do), wired as both
    // the singleton and the direct supabaseAdmin argument, same as installFixture() does internally.
    const baseRpc = makeReconcileGauntletDraftRpc();
    const raceRpc: RpcHandler = (args, rpcDb) => {
      const pod = rpcDb.gauntlet_pods.find((p) => p.id === 500);
      if (pod) {
        pod.match1_id = 700;
        pod.match2_id = 701;
      }
      return baseRpc(args, rpcDb);
    };
    const client = createFakeSupabaseClient(db, { reconcile_gauntlet_draft: raceRpc });
    __setTestAdminClient(client);

    // The submitted draft still carries this pod (persistedId 500) and tries to swap seed 4 for
    // seed 5 — since it materialized behind the scenes, the RPC should skip it.
    const pods = finalOnly([1, 2, 3, 5], { key: '500', persistedId: 500 });

    const result = await saveManualDraft(client as never, 30, pods);
    assert.equal(result.status, 'saved');
    assert.ok(result.status === 'saved' && result.warnings?.some((w) => w.includes('started playing while you were editing')));

    const pod = db.gauntlet_pods.find((p) => p.id === 500)!;
    assert.equal(
      db.gauntlet_pod_slots.find((s) => s.pod_id === 500 && s.slot_index === 3)!.player_id,
      4,
      'a pod that raced to materialized must not have its slots rewritten underneath the live match',
    );
    assert.equal(pod.match1_id, 700, 'the race-injected materialization itself must survive untouched');
  });

  // ─── deleteGauntlet -> rebuild ─────────────────────────────────────────

  await test('deleteGauntlet: a rebuilt gauntlet still materializes after the regular season is reverted to ACTIVE', async () => {
    const db: FakeDb = {
      ...seasonTables({ id: 10, name: 'Season 12', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ARCHIVED' } }),
      weeks: [{ id: 1, season_id: 10, phase: 'regular', week_number: 1 }],
      matches: [{ id: 100, week_id: 1, match_number: 1, final_score: '13-9' }],
      player_season_leaderboard: [1, 2, 3, 4].map((id, i) => ({
        season_id: 10, player_id: id, player_name: `Player ${id}`, win_rate_percentage: 100 - i * 10,
      })),
      gauntlet_pods: [{ id: 900, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: true, week_id: null, match1_id: null, match2_id: null }],
      gauntlet_pod_slots: [
        { id: 1, pod_id: 900, slot_index: 0, source_kind: 'seed', source_seed: 1, source_pod_id: null, player_id: null },
        { id: 2, pod_id: 900, slot_index: 1, source_kind: 'seed', source_seed: 2, source_pod_id: null, player_id: null },
        { id: 3, pod_id: 900, slot_index: 2, source_kind: 'seed', source_seed: 3, source_pod_id: null, player_id: null },
        { id: 4, pod_id: 900, slot_index: 3, source_kind: 'seed', source_seed: 4, source_pod_id: null, player_id: null },
      ],
      ops_errors: [],
      players: makePlayers([1, 2, 3, 4]),
    };
    const client = installFixture(db);

    // Delete the already-archived gauntlet — reverts its paired regular season back to ACTIVE.
    await deleteGauntlet(client as never, 10);
    assert.equal(findPhase(db, 10, 'regular')!.status, 'ACTIVE');
    assert.equal(findPhase(db, 10, 'playoffs'), undefined, 'the old playoffs phase is gone');

    // Rebuild: a fresh playoffs phase with an unseeded shape, as tryBuildGauntletShape() would leave it.
    db.season_phases.push(phaseRow(10, 'playoffs', { status: 'ACTIVE' }));
    db.gauntlet_pods.push({ id: 901, season_id: 10, round_number: 1, pod_index: 0, advance_rule: 'single', is_final: true, week_id: null, match1_id: null, match2_id: null });
    db.gauntlet_pod_slots.push(
      { id: 5, pod_id: 901, slot_index: 0, source_kind: 'seed', source_seed: 1, source_pod_id: null, player_id: null },
      { id: 6, pod_id: 901, slot_index: 1, source_kind: 'seed', source_seed: 2, source_pod_id: null, player_id: null },
      { id: 7, pod_id: 901, slot_index: 2, source_kind: 'seed', source_seed: 3, source_pod_id: null, player_id: null },
      { id: 8, pod_id: 901, slot_index: 3, source_kind: 'seed', source_seed: 4, source_pod_id: null, player_id: null },
    );

    // Seeding must still materialize round 1 even though the regular season is ACTIVE, not ARCHIVED —
    // the materialization gate checks match completion, not status, so a reverted-to-ACTIVE season
    // whose matches are still all played doesn't deadlock the rebuilt bracket.
    const result = await trySeedGauntlet(client as never, 10);
    assert.equal(result.status, 'seeded');
    assert.ok(db.gauntlet_pods.find((p) => p.id === 901)!.match1_id != null, 'round 1 should have materialized, not deadlocked behind ACTIVE status');
  });

  // ─── tryBuildGauntletShape / trySeedGauntlet: the stored playoffs phase ───────

  /** A finished regular season (id 40, "Season 13") with `n` players, seeds 1..n = player ids 1..n. */
  const fieldFixture = (n: number): FakeDb => ({
    ...seasonTables({ id: 40, name: 'Season 13', map_pool: ['Foroglio'], regular: { status: 'ACTIVE' } }),
    weeks: [{ id: 1, season_id: 40, phase: 'regular', week_number: 1 }],
    matches: [{ id: 1, week_id: 1, match_number: 1, final_score: '13-9' }],
    player_match_stats: [],
    gauntlet_pods: [],
    gauntlet_pod_slots: [],
    ops_errors: [],
    players: makePlayers(Array.from({ length: n }, (_, i) => i + 1)),
    player_season_leaderboard: Array.from({ length: n }, (_, i) => ({
      season_id: 40, player_id: i + 1, player_name: `Player ${i + 1}`, matches_played: 1, matches_won: 1, matches_lost: 0,
      win_rate_percentage: 100 - i, total_kills: 0, total_deaths: 0, kd_ratio: 0, total_damage: 0, total_rounds_played: 0,
    })),
  });

  await test('tryBuildGauntletShape: stores the standard gauntlet for the field in its playoffs phase', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    const result = await tryBuildGauntletShape(client as never, 40);
    assert.equal(result.status, 'built');
    const gauntlet = findPhase(db, 40, 'playoffs')!;
    assert.deepEqual(gauntlet.format_settings, { kind: 'playoffs', fieldSize: 10, settings: defaultPlayoffsSettings(10) });
    assert.equal(result.status === 'built' && result.qualifiers, 9);
  });

  await test('trySeedGauntlet: a field with dropped seeds seeds, and the dropped seed is relegated', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    await tryBuildGauntletShape(client as never, 40);
    const result = await trySeedGauntlet(client as never, 40);
    assert.equal(result.status, 'seeded');
    assert.deepEqual(result.status === 'seeded' && result.bands.relegated, ['Player 10']);
  });

  await test('tryBuildGauntletShape: builds from given settings, and refuses settings the field can\'t play', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    const settings: PlayoffsSettings = {
      qualifiers: 10,
      podPairing: 'seed-advantage',
      veto: 'gauntlet',
      rounds: [{ pods: ['wildcard', 'wildcard'], seating: 'snake' }, { pods: ['single', 'wildcard'], seating: 'tiered' }],
    };
    const refused = await tryBuildGauntletShape(client as never, 40, { settings: { qualifiers: 11, rounds: [], podPairing: 'seed-advantage', veto: 'gauntlet' } });
    assert.equal(refused.status, 'not-eligible');
    const built = await tryBuildGauntletShape(client as never, 40, { settings });
    assert.equal(built.status, 'built');
    assert.equal(podsOf(db, 40).length, 5);
  });

  await test('trySeedGauntlet: a roster that changed size since the bracket was built is drift', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    await tryBuildGauntletShape(client as never, 40);
    db.player_season_leaderboard.push({
      season_id: 40, player_id: 11, player_name: 'Player 11', matches_played: 1, matches_won: 0, matches_lost: 1,
      win_rate_percentage: 0, total_kills: 0, total_deaths: 0, kd_ratio: 0, total_damage: 0, total_rounds_played: 0,
    });
    db.players.push(...makePlayers([11]));
    const result = await trySeedGauntlet(client as never, 40);
    assert.equal(result.status, 'drift');
  });

  const gauntletOf = (db: FakeDb) => findPhase(db, 40, 'playoffs')!;
  const customTen: PlayoffsSettings = {
    qualifiers: 10,
    podPairing: 'balanced',
    veto: 'regular',
    rounds: [{ pods: ['wildcard', 'wildcard'], seating: 'snake' }, { pods: ['single', 'wildcard'], seating: 'tiered' }],
  };

  await test('tryReplaceGauntletSettings: replaces an unseeded bracket and its stored phase, which then seeds', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    await tryBuildGauntletShape(client as never, 40);
    const before = podsOf(db, 40).length;

    const result = await tryReplaceGauntletSettings(client as never, 40, customTen);
    assert.equal(result.status, 'replaced');
    assert.notEqual(before, 5);
    assert.equal(podsOf(db, 40).length, 5, 'four round pods and the final');
    assert.deepEqual(gauntletOf(db).format_settings, { kind: 'playoffs', fieldSize: 10, settings: customTen });
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'seeded');
  });

  await test('tryReplaceGauntletSettings: planning for the current roster clears a roster drift', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    await tryBuildGauntletShape(client as never, 40);
    db.player_season_leaderboard.push({
      season_id: 40, player_id: 11, player_name: 'Player 11', matches_played: 1, matches_won: 0, matches_lost: 1,
      win_rate_percentage: 0, total_kills: 0, total_deaths: 0, kd_ratio: 0, total_damage: 0, total_rounds_played: 0,
    });
    db.players.push(...makePlayers([11]));
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'drift');

    assert.equal((await tryReplaceGauntletSettings(client as never, 40, defaultPlayoffsSettings(11)!)).status, 'replaced');
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'seeded');
  });

  await test('tryReplaceGauntletSettings: a seeded bracket is kept as it is', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    await tryBuildGauntletShape(client as never, 40);
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'seeded');
    const podIds = podsOf(db, 40).map((p) => p.id);
    const phase = gauntletOf(db).format_settings;

    assert.equal((await tryReplaceGauntletSettings(client as never, 40, customTen)).status, 'seeded');
    assert.deepEqual(podsOf(db, 40).map((p) => p.id), podIds);
    assert.deepEqual(gauntletOf(db).format_settings, phase);
  });

  await test('tryReplaceGauntletSettings: refuses a season with no gauntlet, and settings the field can\'t play', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    assert.equal((await tryReplaceGauntletSettings(client as never, 40, customTen)).status, 'no-gauntlet');
    await tryBuildGauntletShape(client as never, 40);
    const refused = await tryReplaceGauntletSettings(client as never, 40, { ...customTen, qualifiers: 11 });
    assert.equal(refused.status, 'not-eligible');
  });

  // ─── lockInCustomBracket / tryReplacePairingAndVeto ──────────────────────────

  /** Seeds 2-5 play a wildcard pod; seed 1 meets its three survivors in the Final: the top 5 qualify. */
  const topFive = (): DraftPod[] => [
    draftPod({ key: 'r1', round_number: 1, advance_rule: 'wildcard', slots: [2, 3, 4, 5].map((seed) => ({ kind: 'seed' as const, seed })) }),
    draftPod({
      key: 'f',
      round_number: 2,
      is_final: true,
      advance_rule: 'single',
      slots: [{ kind: 'seed', seed: 1 }, ...[0, 1, 2].map((ordinal) => ({ kind: 'advance' as const, sourcePodKey: 'r1', ordinal }))],
    }),
  ];
  /** `fieldFixture()` with a regular-season match still to play. */
  const unfinishedField = (n: number): FakeDb => {
    const db = fieldFixture(n);
    db.matches.push({ id: 2, week_id: 1, match_number: 2, final_score: null });
    return db;
  };

  await test('lockInCustomBracket: writes every round unseeded with a custom phase keeping the stored pairing and pick/ban, then seeds the top 5 at season end', async () => {
    const db = unfinishedField(10);
    const client = installFixture(db);
    await tryBuildGauntletShape(client as never, 40, { settings: customTen });

    const result = await lockInCustomBracket(client as never, 40, topFive());
    assert.deepEqual(result, { status: 'locked' });
    assert.deepEqual(gauntletOf(db).format_settings, {
      kind: 'playoffs',
      fieldSize: 10,
      shape: 'custom',
      settings: { qualifiers: 5, rounds: [], podPairing: 'balanced', veto: 'regular' },
    });
    const pods = podsOf(db, 40);
    assert.equal(pods.length, 2);
    const slots = pods.flatMap((p) => slotsOf(db, p.id as number));
    assert.ok(slots.every((s) => s.player_id == null), 'every slot is unseeded');
    assert.deepEqual(slots.filter((s) => s.source_kind === 'seed').map((s) => s.source_seed).sort(), [1, 2, 3, 4, 5]);

    db.matches.find((m) => m.id === 2)!.final_score = '13-5';
    const seeded = await trySeedGauntlet(client as never, 40);
    assert.equal(seeded.status, 'seeded');
    assert.deepEqual(seeded.status === 'seeded' && seeded.bands.relegated, ['Player 6', 'Player 7', 'Player 8', 'Player 9', 'Player 10']);
  });

  await test('lockInCustomBracket: with no gauntlet yet and the regular season finished, creates the playoffs phase and seeds at once', async () => {
    const db = fieldFixture(6);
    const client = installFixture(db);
    const result = await lockInCustomBracket(client as never, 40, topFive());
    const gauntlet = gauntletOf(db);
    assert.deepEqual(result, { status: 'locked' });
    assert.deepEqual((gauntlet.format_settings as { settings: unknown }).settings, { qualifiers: 5, rounds: [], podPairing: 'seed-advantage', veto: 'gauntlet' });
    const r1 = podsOf(db, 40).find((p) => p.round_number === 1)!;
    assert.deepEqual(slotsOf(db, r1.id as number).map((s) => s.player_id), [2, 3, 4, 5]);
  });

  await test('lockInCustomBracket: a seeding failure after the write still reports the lock-in, with a warning and an ops error', async () => {
    const db = fieldFixture(6);
    const client = installFixture(db);
    // Every slot write refused, so seedBracket() throws after the bracket is already stored.
    const failing = new Proxy(client, {
      get(target, prop) {
        if (prop !== 'from') return Reflect.get(target, prop);
        return (table: string) => {
          const builder = target.from(table);
          if (table === 'gauntlet_pod_slots') (builder as { update: unknown }).update = () => { throw new Error('slot write refused'); };
          return builder;
        };
      },
    });
    const result = await lockInCustomBracket(failing as never, 40, topFive());
    assert.equal(result.status, 'locked');
    assert.ok(result.status === 'locked' && result.warnings?.[0].includes('slot write refused'));
    assert.equal(podsOf(db, 40).length, 2, 'the bracket stays locked in');
    assert.ok(db.ops_errors.some((e) => e.operation === 'gauntlet_seed' && String(e.message).includes('slot write refused')));
  });

  await test('lockInCustomBracket: refuses a draft that skips a seed, and a seeded bracket', async () => {
    const db = fieldFixture(10);
    const client = installFixture(db);
    const skipping = topFive();
    skipping[0].slots[3] = { kind: 'seed', seed: 7 };
    const invalid = await lockInCustomBracket(client as never, 40, skipping);
    assert.equal(invalid.status, 'invalid');
    assert.equal(findPhase(db, 40, 'playoffs'), undefined, 'no playoffs phase should have been created');

    await tryBuildGauntletShape(client as never, 40);
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'seeded');
    const podIds = podsOf(db, 40).map((p) => p.id);
    assert.deepEqual(await lockInCustomBracket(client as never, 40, topFive()), { status: 'seeded' });
    assert.deepEqual(podsOf(db, 40).map((p) => p.id), podIds);
  });

  await test('trySeedGauntlet: a locked-in bracket seeds a grown field, and is drift once the field holds fewer players than it places', async () => {
    const grown = unfinishedField(5);
    const client = installFixture(grown);
    await lockInCustomBracket(client as never, 40, topFive());
    grown.player_season_leaderboard.push({
      season_id: 40, player_id: 6, player_name: 'Player 6', matches_played: 1, matches_won: 0, matches_lost: 1,
      win_rate_percentage: 0, total_kills: 0, total_deaths: 0, kd_ratio: 0, total_damage: 0, total_rounds_played: 0,
    });
    grown.players.push(...makePlayers([6]));
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'seeded');

    const shrunk = unfinishedField(5);
    const shrunkClient = installFixture(shrunk);
    await lockInCustomBracket(shrunkClient as never, 40, topFive());
    shrunk.player_season_leaderboard.pop();
    assert.deepEqual(await trySeedGauntlet(shrunkClient as never, 40), { status: 'drift', shapeSeedCount: 5, currentCount: 4 });
  });

  await test('tryReplacePairingAndVeto: keeps a locked-in bracket and stores the new pairing and pick/ban, the phase\'s veto_format included', async () => {
    const db = unfinishedField(10);
    const client = installFixture(db);
    assert.equal((await tryReplacePairingAndVeto(client as never, 40, { podPairing: 'balanced', veto: 'regular' })).status, 'no-gauntlet');
    await lockInCustomBracket(client as never, 40, topFive());
    const podIds = podsOf(db, 40).map((p) => p.id);

    const result = await tryReplacePairingAndVeto(client as never, 40, { podPairing: 'balanced', veto: 'regular' });
    assert.deepEqual(result, { status: 'replaced' });
    assert.deepEqual(podsOf(db, 40).map((p) => p.id), podIds);
    const phase = gauntletOf(db).format_settings as { shape: string; settings: { podPairing: string; veto: string; qualifiers: number } };
    assert.deepEqual([phase.shape, phase.settings.podPairing, phase.settings.veto, phase.settings.qualifiers], ['custom', 'balanced', 'regular', 5]);
    assert.equal(gauntletOf(db).veto_format, 'regular', "the phase's veto_format follows its settings");

    db.matches.find((m) => m.id === 2)!.final_score = '13-5';
    assert.equal((await trySeedGauntlet(client as never, 40)).status, 'seeded');
    assert.deepEqual(await tryReplacePairingAndVeto(client as never, 40, { podPairing: 'seed-advantage', veto: 'gauntlet' }), { status: 'seeded' });
  });

  await test('trySetGauntletVetoFormat: changes a seeded gauntlet\'s format and clears its pick/bans, until a game is played', async () => {
    const db = unfinishedField(10);
    const client = installFixture(db);
    assert.deepEqual(await trySetGauntletVetoFormat(client as never, 40, 'regular'), { status: 'no-gauntlet' });
    await lockInCustomBracket(client as never, 40, topFive());
    db.matches.find((m) => m.id === 2)!.final_score = '13-5';
    await trySeedGauntlet(client as never, 40);

    const weekIds = new Set(db.weeks.filter((w) => w.season_id === 40 && w.phase === 'playoffs').map((w) => w.id));
    const match = db.matches.find((m) => weekIds.has(m.week_id))!;
    match.shirts_ban = 'Palais';

    assert.deepEqual(await trySetGauntletVetoFormat(client as never, 40, 'regular'), { status: 'replaced' });
    assert.equal(gauntletOf(db).veto_format, 'regular');
    assert.equal((gauntletOf(db).format_settings as { settings: { veto: string } }).settings.veto, 'regular');
    assert.equal(match.shirts_ban, null);

    match.final_score = '13-9';
    assert.deepEqual(await trySetGauntletVetoFormat(client as never, 40, 'gauntlet'), { status: 'started' });
  });
}

await main().then(report);
