import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase-admin';
import { requireSeasonRosterAccess } from '@/lib/season-roster-access';
import { changeSeasonRoster } from '@/lib/season-roster-engine';
import { parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';

/** Adds a player to the roster, voiding the season's schedule. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season id' }, { status: 400 });

  const access = await requireSeasonRosterAccess(req, seasonId);
  if (!access.ok) return accessDenied(access);

  const { data: player, error: playerErr } = await getAdminClient()
    .from('players')
    .select('id')
    .eq('id', access.targetPlayerId)
    .maybeSingle();
  if (playerErr) return NextResponse.json({ error: playerErr.message }, { status: 500 });
  if (!player) return NextResponse.json({ error: 'Player not found' }, { status: 404 });

  const result = await changeSeasonRoster(getAdminClient(), {
    seasonId,
    playerId: access.targetPlayerId,
    onRoster: true,
    selfService: access.selfService,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  return NextResponse.json({ ok: true }, { status: 201 });
}

/** Takes a player off the roster before the season's first game, voiding its schedule. A live season's
 * removal is `POST /api/seasons/[id]/players/void-removal`. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season id' }, { status: 400 });

  const access = await requireSeasonRosterAccess(req, seasonId);
  if (!access.ok) return accessDenied(access);

  const result = await changeSeasonRoster(getAdminClient(), {
    seasonId,
    playerId: access.targetPlayerId,
    onRoster: false,
    selfService: access.selfService,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  return NextResponse.json({ ok: true });
}
