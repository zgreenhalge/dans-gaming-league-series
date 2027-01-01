import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { getSeason } from '@/lib/queries';
import { syncParticipantRolesBestEffort } from '@/lib/season-lifecycle';
import { after } from '@/lib/after';
import { parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';

/**
 * Locks or reopens an UPCOMING season's signups (`{ locked: boolean }`). Admin-only. A locked
 * season is the one that holds `@Participants` (`getParticipantSeason()`), so either change re-syncs
 * the role after the response.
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

  const season = await getSeason(seasonId);
  if (!season) return NextResponse.json({ error: 'Season not found' }, { status: 404 });
  if (season.regular.status !== 'UPCOMING') {
    return NextResponse.json({ error: `Season is ${season.regular.status}, not UPCOMING` }, { status: 409 });
  }

  const supabaseAdmin = getAdminClient();
  const { error } = await supabaseAdmin.from('seasons').update({ roster_locked: locked }).eq('id', seasonId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  after(() => syncParticipantRolesBestEffort(supabaseAdmin, seasonId));

  return NextResponse.json({ ok: true });
}
