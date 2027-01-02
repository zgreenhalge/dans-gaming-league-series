import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { hasSeasonSchedule, getSeason, getSeasonLeaderboard } from '@/lib/queries';
import { defaultPlayoffsSettings, PLAYOFFS_MAX_FIELD, PLAYOFFS_MIN_FIELD } from '@/lib/playoffs-format';
import { parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';

/**
 * What `POST /api/seasons/[id]/gauntlet` would plan from, without writing anything: the field size
 * (the regular season's roster) and the standard gauntlet's settings for it
 * (`defaultPlayoffsSettings()`). `CreateGauntletForm` starts its settings editor from these and draws
 * each change's bracket in the browser (`buildPlayoffsBracket()` is pure) before the admin confirms.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const regularSeason = await getSeason(seasonId);
  if (!regularSeason) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }
  const { status } = regularSeason.regular;
  if (status !== 'ACTIVE' && !(status === 'LOCKED' && (await hasSeasonSchedule(seasonId)))) {
    return NextResponse.json({ error: 'The season’s schedule must be confirmed to preview its gauntlet' }, { status: 400 });
  }

  if (regularSeason.playoffs) {
    return NextResponse.json({ error: 'This season already has a gauntlet' }, { status: 409 });
  }

  const fieldSize = (await getSeasonLeaderboard(seasonId)).length;
  const settings = defaultPlayoffsSettings(fieldSize);
  if (!settings) {
    return NextResponse.json(
      { error: `No gauntlet for ${fieldSize} players (supported: ${PLAYOFFS_MIN_FIELD}-${PLAYOFFS_MAX_FIELD})` },
      { status: 400 },
    );
  }

  return NextResponse.json({ fieldSize, settings });
}
