import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { accessDenied } from '@/lib/access-control';
import { getSeason, getSeasonRoster } from '@/lib/queries';
import { formatEditIssues, isFormatSettings, storedFormat } from '@/lib/season-format';
import { saveFormatSettings } from '@/lib/season-stage-engine';
import { getAdminClient } from '@/lib/supabase-admin';
import { parseRouteId } from '@/lib/util';

/**
 * Replaces the format settings a regular season was planned with (`seasons.format_settings`), which
 * its next stage is planned from. `PATCH { settings }`. The stages already planned keep the weeks
 * they have (`seasons.format_stage_weeks`); the new settings split the weeks they leave over the
 * stages after them, and must leave each of those a week (`formatEditIssues()`, and again in the DB
 * under the season's lock, which refuses with 409 when a stage was planned in between). Admin-only,
 * for an `UPCOMING` or `ACTIVE` season that has stored settings.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const seasonId = parseRouteId((await params).id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });

  const season = await getSeason(seasonId);
  if (!season || season.is_gauntlet) return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  if (season.status !== 'UPCOMING' && season.status !== 'ACTIVE') {
    return NextResponse.json({ error: 'Season must be UPCOMING or ACTIVE to change its format settings' }, { status: 400 });
  }
  const format = storedFormat(season);
  if (!format) {
    return NextResponse.json({ error: 'This season has no stored format settings to change' }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { settings?: unknown } | null;
  if (!body || !isFormatSettings(body.settings)) {
    return NextResponse.json({ error: 'settings must be season format settings' }, { status: 400 });
  }

  const roster = await getSeasonRoster(seasonId);
  const issues = formatEditIssues(roster.length, body.settings, format.plannedWeeks);
  if (issues.length > 0) return NextResponse.json({ error: issues.join(' '), issues }, { status: 400 });

  try {
    const saved = await saveFormatSettings(getAdminClient(), seasonId, body.settings);
    if (saved.status === 'no-settings') return NextResponse.json({ error: 'This season has no stored format settings to change' }, { status: 400 });
    if (saved.status === 'stage-conflict') {
      return NextResponse.json(
        { error: `The season's planned stages changed (they now hold ${saved.plannedStageWeeks.join(', ')} weeks); reload and try again.` },
        { status: 409 },
      );
    }
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Saving the format settings failed' }, { status: 500 });
  }
  return NextResponse.json({ ok: true });
}
