/**
 * Regression harness for og.ts's leaderboard-rate call sites — getPlayerMeta and
 * getSeasonMetaLeaderboard (gauntlet branch). Both derive win rate / K-D / RWR / ADR from raw
 * totals and must match `deriveRates()` (util.ts) for the same input, so a duplicate inline
 * reimplementation can't silently reappear. Also covers getMatchMeta()'s injectable-client param —
 * see that test's own comment for why.
 *
 * Run:  npx vitest run src/lib/seo/og.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from '../supabase-admin';
import { createFakeSupabaseClient } from '../test-support/fakeSupabase';
import { buildFakeDb } from '../test-support/fixtures';
import { deriveRates } from '../util';
import { test, report } from '../test-support/miniTest';

const fakeClient = createFakeSupabaseClient(buildFakeDb());
__setTestAdminClient(fakeClient);

import { getPlayerMeta, getSeasonMetaLeaderboard, getMatchMeta } from './og';

async function main() {
  await test('getPlayerMeta(1) — WR/K-D/ADR match deriveRates() for the same totals', async () => {
    const meta = await getPlayerMeta(1);
    assert.notEqual(meta, null);
    // Alice's player_season_leaderboard row (matches_played 1, matches_won 1, kills 20, deaths 15,
    // damage 1881, rounds 22) plus her gauntlet match 200 (win, 22 kills, 18 deaths, 2112 damage,
    // 24 rounds), which the playoff-game read adds on top.
    const rates = deriveRates({
      matches_played: 2,
      matches_won: 2,
      total_kills: 42,
      total_deaths: 33,
      total_rounds_played: 46,
      total_rounds_won: 0,
      total_damage: 3993,
    });
    assert.equal(meta!.stats.wr, rates.win_rate_percentage.toFixed(0));
    assert.equal(meta!.stats.kd, rates.kd_ratio.toFixed(2));
    assert.equal(meta!.stats.adr, rates.overall_adr.toFixed(2));
  });

  await test('getSeasonMetaLeaderboard(4) — a season with only gauntlet matches has no card leaderboard', async () => {
    assert.deepEqual(await getSeasonMetaLeaderboard(4), []);
  });

  await test('getMatchMeta(): works with an explicit client even when the default singleton is unconfigured', async () => {
    // discord-notify.ts's notify functions pass their own supabaseAdmin here rather than relying on
    // the default — scripts/demo-ingest.ts (the GH Action that auto-commits a demo-derived score)
    // runs as a standalone script outside any Next.js request, where the default singleton may
    // not be configured at all. __setTestAdminClient(undefined) simulates exactly that: it stops swapping in
    // a fake client, so any code path that still falls through to the real singleton throws (this
    // process has no Supabase env vars set either). getMatchMeta() must not depend on it.
    __setTestAdminClient(undefined);
    try {
      const meta = await getMatchMeta(100, fakeClient);
      assert.notEqual(meta, null);
    } finally {
      __setTestAdminClient(fakeClient);
    }
  });

  report();
}

await main();
