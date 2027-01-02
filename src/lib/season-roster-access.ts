// Shared session gate for a season's roster edits: an admin can add/remove any player, a player
// can only add/remove themselves. Mirrors admin-access.ts (admin-only) and match-access.ts
// (admin-or-in-match) — this is the "admin-or-self" access shape, kept in its own file for the
// same reason those are: one small dedicated gate file per access shape, rather than reimplemented
// inline at each consumer.

import { NextRequest } from 'next/server';
import { requireSession } from './session';
import { getAdminClient } from './supabase-admin';
import { isPlayerAdmin } from './queries';
import { selfOrAdminTarget, type AccessResult } from './access-control';
import type { SeasonStatus } from './types';

export type SeasonRosterAccess = AccessResult<{ targetPlayerId: number; selfService: boolean; voidPlayed: boolean }>;

export const LIVE_ERROR = "A game has been played: confirm that the change deletes the season's played matches";
export const SIGNUPS_CLOSED_ERROR = 'Signups are closed for this season';

// Players join and leave only while signups are open (the regular phase is UPCOMING). Admins edit any
// roster until the season is over; once a game is played the body must carry `void_played: true`,
// since the change deletes the played matches. `change_season_roster()` checks all of this in the same
// transaction as the write; the signup check here is a friendly early rejection.
export async function requireSeasonRosterAccess(req: NextRequest, seasonId: number): Promise<SeasonRosterAccess> {
  const session = await requireSession();
  const requestingPlayerId = session?.user?.playerId;
  if (!requestingPlayerId) return { ok: false, status: 401, error: 'Unauthorized' };

  const supabaseAdmin = getAdminClient();
  // Independent reads — none depends on another's result — so they run concurrently.
  const [{ data: phase, error: phaseErr }, body, admin] = await Promise.all([
    supabaseAdmin.from('season_phases').select('status').eq('season_id', seasonId).eq('phase', 'regular').maybeSingle(),
    req.json().catch(() => null),
    isPlayerAdmin(requestingPlayerId),
  ]);
  if (phaseErr) return { ok: false, status: 500, error: phaseErr.message };
  if (!phase) return { ok: false, status: 404, error: 'Season not found' };

  const target = selfOrAdminTarget(body, requestingPlayerId, admin);
  if (!target.ok) return target;

  const { status } = phase as { status: SeasonStatus };
  if (!admin && status !== 'UPCOMING') {
    return { ok: false, status: 400, error: SIGNUPS_CLOSED_ERROR };
  }
  return {
    ok: true,
    targetPlayerId: target.targetPlayerId,
    selfService: !admin,
    voidPlayed: admin && (body as { void_played?: unknown } | null)?.void_played === true,
  };
}
