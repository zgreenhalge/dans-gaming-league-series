/**
 * The write side of a season's roster. `change_season_roster()` (`supabase/migrations/`) changes the
 * roster and voids the season's schedule in one transaction; this module maps its outcomes to route
 * responses and runs what follows a change.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { CLOSED_ERROR, SIGNUPS_CLOSED_ERROR } from './season-roster-access';
import { grantParticipantRole, revokeParticipantRole } from './discord-roles';
import { after, afterBestEffort } from './after';
import { clearOpsError } from './ops-errors';
import { triggerRatingRecompute } from './ehog-recompute';

export interface RosterChange {
  seasonId: number;
  playerId: number;
  onRoster: boolean;
  /** A player editing their own place, allowed only while signups are open. */
  selfService?: boolean;
  /** Lets a removal from a live season delete its played matches. */
  voidPlayed?: boolean;
}

type RpcResult =
  | { status: 'changed'; played_voided: number }
  | { status: 'unchanged' | 'not-found' | 'closed' | 'live' | 'complete' };

const REFUSALS = {
  'not-found': { status: 404, error: 'Season not found' },
  closed: { status: 400, error: SIGNUPS_CLOSED_ERROR },
  live: { status: 400, error: CLOSED_ERROR },
  complete: { status: 400, error: 'This season is over' },
} as const;

export type RosterChangeResult = { ok: true } | { ok: false; status: 400 | 404 | 500; error: string };

/** Makes a roster change, then syncs the player's `@Participants` role. A change that voided a
 * schedule also clears the errors recorded about the voided gauntlet, and one that deleted played
 * matches recomputes ratings without them. */
export async function changeSeasonRoster(supabaseAdmin: SupabaseClient, change: RosterChange): Promise<RosterChangeResult> {
  const { seasonId, playerId, onRoster } = change;
  const { data, error } = await supabaseAdmin.rpc('change_season_roster', {
    p_season_id: seasonId,
    p_player_id: playerId,
    p_on_roster: onRoster,
    p_self_service: change.selfService ?? false,
    p_void_played: change.voidPlayed ?? false,
  });
  if (error) return { ok: false, status: 500, error: error.message };

  const result = data as RpcResult;
  if (result.status !== 'changed' && result.status !== 'unchanged') return { ok: false, ...REFUSALS[result.status] };

  if (result.status === 'changed') {
    await Promise.all(
      (['gauntlet_build', 'gauntlet_seed', 'gauntlet_archive'] as const).map((op) => clearOpsError(supabaseAdmin, 'season', seasonId, op)),
    );
    if (result.played_voided > 0) after(() => triggerRatingRecompute(supabaseAdmin));
  }

  const sync = onRoster ? grantParticipantRole : revokeParticipantRole;
  afterBestEffort(`discord-roles: sync @Participants for player ${playerId}`, async () => {
    const { data: player, error: playerErr } = await supabaseAdmin.from('players').select('discord_id').eq('id', playerId).maybeSingle();
    if (playerErr) throw playerErr;
    await sync(supabaseAdmin, playerId, (player as { discord_id: string | null } | null)?.discord_id ?? null);
  });

  return { ok: true };
}
