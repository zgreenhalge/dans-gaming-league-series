/**
 * Test-local fake for the `change_season_roster` Postgres RPC
 * (`supabase/migrations/20270104120000_change_season_roster.sql`) — see fakeSupabase.ts's own header
 * comment on why `.rpc()` has no generic in-memory equivalent and needs a per-name fake. The fake
 * database has no cascades, so it deletes the dependent rows a route test reads.
 */

import type { RpcHandler } from './fakeSupabase';
import { deleteDraft } from './seasonScheduleDraftRpc';
import { findPhase } from './seasonRows';
import { isPlayedScore, isPreGame } from '../util';
import type { SeasonStatus } from '../types';

export const seasonRosterRpcs: Record<string, RpcHandler> = {
  change_season_roster: (args, db) => {
    const seasonId = args.p_season_id as number;
    const playerId = args.p_player_id as number;
    const onRoster = args.p_on_roster as boolean;
    const regular = findPhase(db, seasonId, 'regular');
    if (!regular) return { status: 'not-found' };
    if (args.p_self_service && regular.status !== 'UPCOMING') return { status: 'closed' };
    const isThisPlayer = (r: Record<string, unknown>) => r.season_id === seasonId && r.player_id === playerId;
    if ((db.season_players ?? []).some(isThisPlayer) === onRoster) return { status: 'unchanged' };

    const weekIds = (db.weeks ?? []).filter((w) => w.season_id === seasonId).map((w) => w.id);
    const matches = (db.matches ?? []).filter((m) => weekIds.includes(m.week_id));
    let played = 0;
    if (!isPreGame(regular.status as SeasonStatus)) {
      const playoffs = findPhase(db, seasonId, 'playoffs');
      if (regular.status === 'ARCHIVED' && (playoffs?.status ?? 'ARCHIVED') === 'ARCHIVED') return { status: 'complete' };
      if (!args.p_void_played) return { status: 'live' };
      played = matches.filter((m) => isPlayedScore(m.final_score as string | null)).length;
      regular.status = 'LOCKED';
    }

    db.matches = (db.matches ?? []).filter((m) => !matches.includes(m));
    db.weeks = (db.weeks ?? []).filter((w) => w.season_id !== seasonId);
    db.season_phases = (db.season_phases ?? []).filter((p) => !(p.season_id === seasonId && p.phase === 'playoffs'));
    deleteDraft(db, seasonId);
    Object.assign(regular, { format_settings: null, format_stage_weeks: null });

    db.season_players = onRoster
      ? [...(db.season_players ?? []), { season_id: seasonId, player_id: playerId }]
      : (db.season_players ?? []).filter((r) => !isThisPlayer(r));
    return { status: 'changed', played_voided: played };
  },
};
