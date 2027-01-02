import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { hasSeasonSchedule, getSeason } from '@/lib/queries';
import { isPreGame, parseRouteId } from '@/lib/util';
import { parseMapPoolInput } from '@/lib/season-map-pool';
import { setSeasonMapPool } from '@/lib/season-setup';
import { accessDenied } from '@/lib/access-control';
import { internalError } from '@/lib/route-errors';

/**
 * Sets (or clears, with an empty `map_pool`) an UPCOMING regular season's map pool — a season can
 * be created, and take roster signups, before its maps are decided. Newly-entered maps are added
 * to the `maps` table the same way season creation does. Once a season is live or archived its
 * pool is part of the veto history and is no longer editable.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const season = await getSeason(seasonId);
  if (!season) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }
  if (!isPreGame(season.regular.status) || (await hasSeasonSchedule(seasonId))) {
    return NextResponse.json({ error: 'Only an upcoming season’s map pool can be edited' }, { status: 400 });
  }

  const input = parseMapPoolInput(await req.json().catch(() => null));
  if (!input.ok) {
    return NextResponse.json({ error: input.error }, { status: 400 });
  }

  try {
    await setSeasonMapPool(getAdminClient(), seasonId, input.mapPool, input.newMaps);
  } catch (err) {
    return internalError(err, 'Saving the map pool failed');
  }

  return NextResponse.json({ ok: true });
}
