/**
 * Test-local fake for the `delete_upcoming_season` Postgres RPC
 * (`supabase/migrations/20261112120000_delete_upcoming_season.sql`) — see fakeSupabase.ts's own
 * header comment on why `.rpc()` has no generic in-memory equivalent and needs a per-name fake.
 * Mirrors the function's refusals as `FakeRpcError`s and, like the transaction, writes nothing when it
 * refuses.
 */

import { FakeRpcError, type RpcHandler } from './fakeSupabase';
import { deleteDraft, isMaterialized } from './seasonScheduleDraftRpc';
import { findPhase } from './seasonRows';
import { isPreGame } from '../util';
import type { SeasonStatus } from '../types';

export const seasonDeleteRpcs: Record<string, RpcHandler> = {
  delete_upcoming_season: (args, db) => {
    const seasonId = args.p_season_id as number;
    const season = (db.seasons ?? []).find((s) => s.id === seasonId);
    if (!season) throw new FakeRpcError('season-not-found');
    if (!isPreGame(findPhase(db, seasonId, 'regular')?.status as SeasonStatus) || findPhase(db, seasonId, 'playoffs')) throw new FakeRpcError('season-not-upcoming');
    if (isMaterialized(db, seasonId)) throw new FakeRpcError('season-has-schedule');

    deleteDraft(db, seasonId);
    db.season_players = (db.season_players ?? []).filter((p) => p.season_id !== seasonId);
    db.season_phases = (db.season_phases ?? []).filter((p) => p.season_id !== seasonId);
    db.seasons = (db.seasons ?? []).filter((s) => s.id !== seasonId);
    return null;
  },
};
