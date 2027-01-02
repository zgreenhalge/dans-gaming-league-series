/**
 * Test-local fake for the `set_season_signups_lock` Postgres RPC
 * (`supabase/migrations/20270103110000_season_phase_states.sql`) — see fakeSupabase.ts's own header
 * comment on why `.rpc()` has no generic in-memory equivalent and needs a per-name fake. Returns the
 * same `{ status }` the real function does and writes only on `ok`.
 */

import type { RpcHandler } from './fakeSupabase';
import { isMaterialized } from './seasonScheduleDraftRpc';
import { findPhase } from './seasonRows';
import { isPreGame } from '../util';
import type { SeasonStatus } from '../types';

export const seasonSignupsLockRpcs: Record<string, RpcHandler> = {
  set_season_signups_lock: (args, db) => {
    const seasonId = args.p_season_id as number;
    const phase = findPhase(db, seasonId, 'regular');
    if (!phase) return { status: 'not-found' };
    if (!isPreGame(phase.status as SeasonStatus)) return { status: 'started' };
    if (!args.p_locked && isMaterialized(db, seasonId)) return { status: 'schedule-confirmed' };
    phase.status = args.p_locked ? 'LOCKED' : 'UPCOMING';
    return { status: 'ok' };
  },
};
