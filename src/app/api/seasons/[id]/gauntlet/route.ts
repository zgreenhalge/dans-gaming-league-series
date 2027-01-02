import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { hasSeasonSchedule, getSeason, getGauntletRounds, getGauntletBracketShape } from '@/lib/queries';
import { isDateOnly, isPlayedScore, parseRouteId } from '@/lib/util';
import { tryBuildGauntletShape, tryReplaceGauntletSettings, tryReplacePairingAndVeto, trySetGauntletVetoFormat, deleteGauntlet } from '@/lib/gauntlet-engine';
import { isPlayoffsSettings } from '@/lib/playoffs-format';
import { isVetoFormatName } from '@/lib/veto';
import { accessDenied } from '@/lib/access-control';

/**
 * Adds a season's playoffs phase and builds its bracket
 * *shape* — pods and slots, with every slot unseeded (`player_id` null). The shape only depends on
 * the qualifier count, not on who qualified, so this can run as soon as the regular season's roster
 * is fixed (its full match schedule exists) — well before standings are final. Nothing is
 * materialized and nothing is playable until `POST .../gauntlet/seed` fills in seeds later. The
 * bracket is planned from the body's `settings` (`PlayoffsSettings`) or, without them, the standard
 * gauntlet for the roster.
 *
 * `prepareConfirmedSeason()` builds the shape automatically when a schedule is confirmed — this route
 * is the admin equivalent, for a season whose automatic build failed or whose gauntlet was reset.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const supabaseAdmin = getAdminClient();
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const start_date: unknown = (body as { start_date?: unknown })?.start_date ?? null;
  if (start_date !== null && !isDateOnly(start_date)) {
    return NextResponse.json({ error: 'Invalid date format (expected YYYY-MM-DD)' }, { status: 400 });
  }

  const settings: unknown = (body as { settings?: unknown })?.settings;
  if (settings !== undefined && !isPlayoffsSettings(settings)) {
    return NextResponse.json({ error: 'Invalid playoffs settings' }, { status: 400 });
  }

  const season = await getSeason(seasonId);
  if (!season) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }
  const { status } = season.regular;
  if (status !== 'ACTIVE' && !(status === 'LOCKED' && (await hasSeasonSchedule(seasonId)))) {
    return NextResponse.json({ error: 'The season’s schedule must be confirmed to start its gauntlet' }, { status: 400 });
  }

  let result;
  try {
    result = await tryBuildGauntletShape(supabaseAdmin, seasonId, { startDate: start_date, settings });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  if (result.status === 'already-exists') {
    return NextResponse.json({ error: 'This season already has a gauntlet' }, { status: 409 });
  }
  if (result.status === 'not-eligible') {
    return NextResponse.json({ error: result.reason }, { status: 400 });
  }

  const pods = await getGauntletBracketShape(seasonId);

  return NextResponse.json(
    {
      shape: { qualifiers: result.qualifiers, games: result.games, rounds: result.rounds },
      pods,
    },
    { status: 201 },
  );
}

/**
 * Replaces an unseeded gauntlet bracket with one planned from the body's `settings`
 * (`PlayoffsSettings`) for the regular season's current roster, storing the settings with it in one
 * write (`tryReplaceGauntletSettings()`). With `keepShape: true` it keeps the bracket and stores only
 * the settings' pod pairing and pick/ban format (`tryReplacePairingAndVeto()`) — the change a bracket
 * locked in from the pod editor takes. Refused with 409 once the bracket is seeded: from then on its
 * shape changes only through the pod editor's repair.
 */
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const settings: unknown = (body as { settings?: unknown } | null)?.settings;
  if (!isPlayoffsSettings(settings)) {
    return NextResponse.json({ error: 'Invalid playoffs settings' }, { status: 400 });
  }

  const season = await getSeason(seasonId);
  if (!season) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }

  const keepShape = (body as { keepShape?: unknown }).keepShape === true;

  let result;
  try {
    result = keepShape
      ? await tryReplacePairingAndVeto(getAdminClient(), seasonId, settings)
      : await tryReplaceGauntletSettings(getAdminClient(), seasonId, settings);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  if (result.status === 'no-gauntlet') {
    return NextResponse.json({ error: 'This season has no gauntlet yet' }, { status: 404 });
  }
  if (result.status === 'seeded') {
    return NextResponse.json({ error: 'The gauntlet is already seeded — repair its bracket in the pod editor' }, { status: 409 });
  }
  if (result.status === 'not-eligible') {
    return NextResponse.json({ error: result.reason }, { status: 400 });
  }

  return NextResponse.json({ ok: true });
}

/**
 * Changes the gauntlet's pick/ban format to the body's `veto` (a `VETO_FORMATS` name), seeded or not
 * (`trySetGauntletVetoFormat()`). Pick/bans already entered on its matches are cleared. Refused with
 * 409 once a gauntlet game is played, or while a gauntlet match's server is up.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const veto: unknown = (body as { veto?: unknown } | null)?.veto;
  if (!isVetoFormatName(veto)) {
    return NextResponse.json({ error: 'Invalid pick/ban format' }, { status: 400 });
  }

  let result;
  try {
    result = await trySetGauntletVetoFormat(getAdminClient(), seasonId, veto);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  if (result.status === 'no-gauntlet') {
    return NextResponse.json({ error: 'This season has no gauntlet yet' }, { status: 404 });
  }
  if (result.status === 'started') {
    return NextResponse.json({ error: 'A gauntlet game has been played — the pick/ban format is fixed' }, { status: 409 });
  }
  if (result.status === 'server-busy') {
    return NextResponse.json({ error: 'A gauntlet match server is running — stop it first' }, { status: 409 });
  }

  return NextResponse.json({ ok: true });
}

/**
 * Resets a gauntlet — deletes the season's playoffs phase and everything materialized under it (pods,
 * slots, matches, stats, weeks), freeing the season up to have its bracket rebuilt. Refuses
 * once any match has a played score unless `force: true` is passed, since that discards real
 * results with no way to recover them. A mid-sequence failure can leave the gauntlet partially
 * deleted, but every step is a no-op on an already-deleted target, so simply retrying the same
 * request finishes the reset (`deleteGauntlet()` records the failure via `recordOpsError()`
 * in the meantime).
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const supabaseAdmin = getAdminClient();
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const force = (body as { force?: boolean })?.force === true;

  const season = await getSeason(seasonId);
  if (!season) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }

  if (!season.playoffs) {
    return NextResponse.json({ error: 'This season has no gauntlet to reset' }, { status: 404 });
  }

  const rounds = await getGauntletRounds(seasonId);
  const started = rounds.some((r) => r.matches.some((m) => isPlayedScore(m.final_score)));
  if (started && !force) {
    return NextResponse.json(
      { error: 'This gauntlet has already started — pass force to clear it anyway (results are not recoverable)' },
      { status: 409 },
    );
  }

  try {
    await deleteGauntlet(supabaseAdmin, seasonId);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, forced: started && force });
}
