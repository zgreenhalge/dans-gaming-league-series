import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { accessDenied } from '@/lib/access-control';
import { getAdminClient } from '@/lib/supabase-admin';
import { getSeason } from '@/lib/queries';
import { isFormatSettings } from '@/lib/season-format';
import { appendSeasonWeeks, planNextStage } from '@/lib/season-stage-engine';
import { parseRouteId } from '@/lib/util';

/**
 * Plans the next stage of a regular season that is under way from its real weeks and results
 * (`planNextStage()`), and — with `commit: true` — adds those weeks to the season
 * (`appendSeasonWeeks()`). `POST { settings, playedStages, commit? }`: `settings` are the format
 * settings the season was planned with and `playedStages` how many of its stages are played. Without
 * `commit` it returns the weeks and writes nothing. Admin-only, and only for an `ACTIVE` regular
 * season.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const seasonId = parseRouteId((await params).id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });

  const season = await getSeason(seasonId);
  if (!season || season.is_gauntlet) return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  if (season.status !== 'ACTIVE') return NextResponse.json({ error: 'Season must be ACTIVE to plan its next stage' }, { status: 400 });

  const body = (await req.json().catch(() => null)) as { settings?: unknown; playedStages?: unknown; commit?: unknown } | null;
  if (!body || !isFormatSettings(body.settings) || !Number.isInteger(body.playedStages) || (body.playedStages as number) < 1) {
    return NextResponse.json({ error: 'Send format settings and the number of played stages' }, { status: 400 });
  }

  try {
    const next = await planNextStage(seasonId, body.settings, body.playedStages as number);
    if (!next.ok) return NextResponse.json({ error: next.issues.join(' ') }, { status: 400 });
    if (body.commit !== true) return NextResponse.json({ ok: true, weeks: next.weeks });

    const result = await appendSeasonWeeks(getAdminClient(), seasonId, next.weeks);
    if (result.status === 'invalid') return NextResponse.json({ error: 'The planned weeks are not valid', issues: result.issues }, { status: 400 });
    if (result.status === 'not-materialized') return NextResponse.json({ error: 'This season has no real schedule to add to' }, { status: 409 });
    if (result.status === 'week-number-conflict') {
      return NextResponse.json({ error: `The season's last week is ${result.lastWeekNumber}; the new weeks must continue from week ${result.lastWeekNumber + 1} with no gaps` }, { status: 409 });
    }
    return NextResponse.json({ ok: true, weeksCreated: result.weeksCreated, matchesCreated: result.matchesCreated }, { status: 201 });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Planning the next stage failed' }, { status: 500 });
  }
}
