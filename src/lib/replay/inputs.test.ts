/**
 * Unit tests for `getReplayInputs()` — resolves `buildReplay()`'s DB inputs (map, starting side,
 * target rounds, roster, knife-round flag, scheduled date) for a match, shared by the in-app dispatch
 * path and the `replay-extract` Action. Against `fakeSupabase.ts`, exercising the
 * `matches -> weeks -> season_phases` embed chain and the `shirts_pick`/`skins_pick` map fallback.
 *
 * Run:  npx vitest run src/lib/replay/inputs.test.ts
 */

import assert from 'node:assert/strict';
import { getReplayInputs } from './inputs';
import { createFakeSupabaseClient, type FakeDb } from '../test-support/fakeSupabase';
import { test, report } from '../test-support/miniTest';
import { phaseRow } from '../test-support/seasonRows';

function buildDb(): FakeDb {
  return {
    season_phases: [
      phaseRow(1, 'regular'),
      phaseRow(1, 'playoffs', { target_win_rounds: 16 }),
    ],
    weeks: [
      { id: 10, season_id: 1, phase: 'regular' },
      { id: 11, season_id: 1, phase: 'playoffs' },
    ],
    matches: [
      {
        id: 100, week_id: 10, shirts_pick: 'Foroglio', skins_pick: 'Foroglio',
        skins_starting_side: 'CT', scheduled_at: '2026-01-15T19:00:00.000Z',
      },
      {
        // No shirts_pick yet (unveto'd) — falls back to skins_pick.
        id: 101, week_id: 10, shirts_pick: null, skins_pick: 'Vertigo',
        skins_starting_side: null, scheduled_at: null,
      },
      {
        id: 200, week_id: 11, shirts_pick: 'Cobblestone', skins_pick: 'Cobblestone',
        skins_starting_side: 'T', scheduled_at: '2026-03-01T00:00:00.000Z',
      },
      {
        // A scrim match whose lobby chose a knife round.
        id: 300, week_id: null, scrim_night_id: 1, scrim_side_choice: 'knife', shirts_pick: 'Foroglio', skins_pick: null,
        skins_starting_side: null, scheduled_at: null,
      },
      {
        // A scrim match whose lobby chose a side, applied as it started: no knife round.
        id: 301, week_id: null, scrim_night_id: 1, scrim_side_choice: 'skins_t', shirts_pick: 'Foroglio', skins_pick: null,
        skins_starting_side: 'T', scheduled_at: null,
      },
    ],
    player_match_stats: [
      { match_id: 100, player_id: 1, faction: 'SHIRTS' },
      { match_id: 100, player_id: 2, faction: 'SKINS' },
      { match_id: 200, player_id: 1, faction: 'SHIRTS' },
    ],
    players: [
      { id: 1, name: 'Alice', steam_id: '76500000000000001', steam_nickname: 'alice_cs' },
      // Player 2 has no players row (deleted/unlinked) — roster falls back to a placeholder name.
    ],
  };
}

// getReplayInputs() only reads (no insert/update/delete), so a single fake client is safe to
// share across every test below — no cross-test mutation to isolate against.
const supabase = createFakeSupabaseClient(buildDb());

async function main() {
  await test('getReplayInputs: resolves map, side, target rounds, gauntlet flag, and roster for a regular match', async () => {
    const inputs = await getReplayInputs(supabase, 100);
    assert.equal(inputs.map, 'Foroglio');
    assert.equal(inputs.skinsSide, 'CT');
    assert.equal(inputs.targetWinRounds, 13);
    assert.equal(inputs.knifeRound, false);
    assert.equal(inputs.scheduledAt, '2026-01-15T19:00:00.000Z');
    assert.equal(inputs.roster.length, 2);
    const alice = inputs.roster.find((r) => r.player_id === 1)!;
    assert.equal(alice.faction, 'SHIRTS');
    assert.equal(alice.steam_id, '76500000000000001');
    assert.equal(alice.name, 'Alice');
  });

  await test('getReplayInputs: falls back to skins_pick when shirts_pick is not yet set', async () => {
    const inputs = await getReplayInputs(supabase, 101);
    assert.equal(inputs.map, 'Vertigo');
  });

  await test('getReplayInputs: reads target rounds and the gauntlet flag off the playoffs phase', async () => {
    const inputs = await getReplayInputs(supabase, 200);
    assert.equal(inputs.targetWinRounds, 16);
    assert.equal(inputs.knifeRound, true);
  });

  await test('getReplayInputs: a knife-round match gives no stored side, so the demo decides it on every parse', async () => {
    const inputs = await getReplayInputs(supabase, 200);
    assert.equal(inputs.skinsSide, null);
  });

  await test('getReplayInputs: a scrim match whose lobby chose a knife round plays one, to the default 13 rounds', async () => {
    const inputs = await getReplayInputs(supabase, 300);
    assert.equal(inputs.knifeRound, true);
    assert.equal(inputs.targetWinRounds, 13);
    assert.equal(inputs.map, 'Foroglio');
  });

  await test('getReplayInputs: a scrim match with a set side plays no knife round', async () => {
    const inputs = await getReplayInputs(supabase, 301);
    assert.equal(inputs.knifeRound, false);
    assert.equal(inputs.skinsSide, 'T');
  });

  await test('getReplayInputs: a roster player missing its own players row gets a placeholder name and null steam fields', async () => {
    const inputs = await getReplayInputs(supabase, 100);
    const bob = inputs.roster.find((r) => r.player_id === 2)!;
    assert.equal(bob.name, '#2');
    assert.equal(bob.steam_id, null);
    assert.equal(bob.steam_nickname, null);
  });

  await test('getReplayInputs: throws for a match that does not exist', async () => {
    await assert.rejects(() => getReplayInputs(supabase, 9999), /not found/);
  });

  report();
}

await main();
