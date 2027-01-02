import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';

const REFUSALS = {
  'not-found': { error: 'Season not found', status: 404 },
  started: { error: 'This season has already been played', status: 409 },
  'schedule-confirmed': { error: 'Signups can’t reopen once the schedule is confirmed', status: 409 },
} as const;

/**
 * Locks or reopens a season's signups (`{ locked: boolean }`): the regular phase between `UPCOMING`
 * and `LOCKED` (`set_season_signups_lock()`). Admin-only.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season id' }, { status: 400 });

  const body = (await req.json().catch(() => null)) as { locked?: unknown } | null;
  const locked = body?.locked;
  if (typeof locked !== 'boolean') return NextResponse.json({ error: 'locked must be true or false' }, { status: 400 });

  const { data, error } = await getAdminClient().rpc('set_season_signups_lock', { p_season_id: seasonId, p_locked: locked });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const { status } = data as { status: 'ok' | 'not-found' | 'started' | 'schedule-confirmed' };
  if (status !== 'ok') {
    const refusal = REFUSALS[status];
    return NextResponse.json({ error: refusal.error }, { status: refusal.status });
  }

  return NextResponse.json({ ok: true });
}
