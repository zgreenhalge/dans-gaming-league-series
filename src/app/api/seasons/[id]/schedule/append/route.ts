import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { accessDenied } from '@/lib/access-control';
import { getAdminClient } from '@/lib/supabase-admin';
import { getSeason } from '@/lib/queries';
import { nextStageLength, storedFormat } from '@/lib/season-format';
import { isDraftScheduleWeeks } from '@/lib/season-schedule-validation';
import { appendSeasonWeeks, planNextStage } from '@/lib/season-stage-engine';
import { parseRouteId } from '@/lib/util';

/**
 * Plans and stores the next stage of a regular season that is under way. `POST {}` plans it from the
 * season's real weeks and results (`planNextStage()`) and returns the weeks, writing nothing.
 * `POST { weeks }` stores those weeks — the ones the plan returned and the admin reviewed — as the
 * next stage (`appendSeasonWeeks()`), so what is stored is what was shown rather than a fresh plan.
 * Both use the format settings the season was planned with (`season_phases.format_settings`) and its
 * planned stages (`season_phases.format_stage_weeks`). Stored weeks must be as many as the settings give
 * the next stage now: when the settings or the planned stages changed since the plan, the route
 * refuses with 409 so the stage is planned again. Admin-only, and only for an `ACTIVE` regular season
 * that has stored settings.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const seasonId = parseRouteId((await params).id);
  if (seasonId === null) return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });

  const season = await getSeason(seasonId);
  if (!season) return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  if (season.regular.status !== 'LOCKED' && season.regular.status !== 'ACTIVE') return NextResponse.json({ error: 'The season’s schedule must be confirmed to plan its next stage' }, { status: 400 });

  const format = storedFormat(season.regular);
  if (!format) {
    return NextResponse.json({ error: 'This season has no stored format settings to plan its next stage from' }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { weeks?: unknown } | null;

  try {
    if (body?.weeks === undefined) {
      const next = await planNextStage(seasonId, format.settings, format.plannedWeeks);
      if (!next.ok) return NextResponse.json({ error: next.issues.join(' ') }, { status: 400 });
      return NextResponse.json({ ok: true, weeks: next.weeks });
    }

    if (!isDraftScheduleWeeks(body.weeks)) return NextResponse.json({ error: 'weeks must be an array of draft weeks' }, { status: 400 });
    const expectedWeeks = nextStageLength(format.settings, format.plannedWeeks);
    if (expectedWeeks === null) return NextResponse.json({ error: 'Every stage of the season is already planned.' }, { status: 409 });
    if (body.weeks.length !== expectedWeeks) {
      return NextResponse.json(
        { error: `The season's next stage is now ${expectedWeeks} weeks, not ${body.weeks.length}: its format changed since this stage was planned. Plan it again.` },
        { status: 409 },
      );
    }

    const result = await appendSeasonWeeks(getAdminClient(), seasonId, body.weeks);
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
