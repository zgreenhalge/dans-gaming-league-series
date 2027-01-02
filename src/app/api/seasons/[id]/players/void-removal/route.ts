import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { getSeason } from '@/lib/queries';
import { changeSeasonRoster } from '@/lib/season-roster-engine';
import { parseRouteId } from '@/lib/util';
import { accessDenied, selfOrAdminTarget } from '@/lib/access-control';

/**
 * Emergency removal of a player from a live season: deletes the season's whole schedule, played
 * matches and their stats included, and takes the player off the roster. Admin-only, and the body's
 * `season_name` must repeat the season's name, so it can't be sent by reflex. Refused once the season
 * is over.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season id' }, { status: 400 });

  const [season, body] = await Promise.all([getSeason(seasonId), req.json().catch(() => null)]);
  if (!season) return NextResponse.json({ error: 'Season not found' }, { status: 404 });

  const target = selfOrAdminTarget(body, access.playerId, true);
  if (!target.ok) return accessDenied(target);

  if ((body as { season_name?: unknown }).season_name !== season.name) {
    return NextResponse.json({ error: `Type the season's name (${season.name}) to confirm` }, { status: 400 });
  }

  const result = await changeSeasonRoster(getAdminClient(), {
    seasonId,
    playerId: target.targetPlayerId,
    onRoster: false,
    voidPlayed: true,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  return NextResponse.json({ ok: true });
}
