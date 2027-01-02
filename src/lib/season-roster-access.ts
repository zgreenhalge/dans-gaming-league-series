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
import { isPreGame } from './util';
import type { SeasonStatus } from './types';

export type SeasonRosterAccess = AccessResult<{ targetPlayerId: number }>;

const CLOSED_ERROR = "Roster can only be edited until the season's first match is played";

// Players join and leave only while signups are open (the regular phase is UPCOMING). Admins edit any
// roster until the season's first match is played. This pre-check is a friendly rejection; the
// `season_players_upcoming_only` DB trigger is the atomic source of truth for the admin window. It
// can't tell an admin from a player, so closed signups are checked here alone.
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
    return { ok: false, status: 400, error: 'Signups are closed for this season' };
  }
  if (admin && !isPreGame(status)) {
    return { ok: false, status: 400, error: CLOSED_ERROR };
  }

  return { ok: true, targetPlayerId: target.targetPlayerId };
}

/** Maps the `season_players_upcoming_only` trigger's raised exception (Postgres default SQLSTATE
 * P0001) to the 400 `requireSeasonRosterAccess()` returns, and everything else to a 500. The trigger
 * row-locks the season and re-checks the window inside the same transaction as the write. */
export function mapSeasonRosterWriteError(error: { code?: string; message: string }) {
  if (error.code === 'P0001') return { error: CLOSED_ERROR, status: 400 as const };
  return { error: error.message, status: 500 as const };
}
