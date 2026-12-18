import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { getSeason, getSeasonRoster, getSeasonScheduleDraft } from '@/lib/queries';
import {
  generateSeasonScheduleDraft,
  createSeasonScheduleDraftFromWeeks,
  deleteSeasonScheduleDraft,
  saveSeasonScheduleDraft,
  mapScheduleDraftError,
} from '@/lib/season-schedule-draft-engine';
import { MIN_SEED_COUNT, MAX_SEED_COUNT, type DoubleheaderPolicy } from '@/lib/season-schedule';
import { isCompletenessRequirement, type CompletenessRequirement, type DraftScheduleWeek } from '@/lib/season-schedule-validation';
import { isFormatSettings } from '@/lib/season-format';
import { parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';

/** A body's optional `requirement`: absent or null leaves the season's stored one unchanged, anything
 * else must be a `CompletenessRequirement` (else the 400 to return). */
function parseRequirement(body: unknown): { ok: true; requirement: CompletenessRequirement | undefined } | { ok: false; response: NextResponse } {
  const value = (body as { requirement?: unknown } | null)?.requirement;
  if (value === undefined || value === null) return { ok: true, requirement: undefined };
  if (!isCompletenessRequirement(value)) {
    return { ok: false, response: NextResponse.json({ error: 'requirement must be round-robin, every-pair-meets or none' }, { status: 400 }) };
  }
  return { ok: true, requirement: value };
}

/**
 * Generates (or fully regenerates) a regular season's matchup draft from its current roster
 * (`season_players`) — `buildRosterSchedule()`'s output persisted into
 * `season_schedule_draft_weeks`/`_matches`. Admin-only, and only while the season is `UPCOMING`,
 * matching the window `SeasonRosterPanel` keeps the roster editable in — the draft is meant to be
 * generated once the roster is settled, then hand-edited, then confirmed. A body with `weeks` (draft
 * weeks built by `planToDraftWeeks()`) stores those instead of generating the round robin, after
 * `createSeasonScheduleDraftFromWeeks()` validates them; the optional `settings` those weeks were
 * planned with (`SeasonFormatSettings`) are stored on the season, which later plans its next stage
 * from them (`POST /api/seasons/[id]/schedule/append`). An optional `requirement`
 * (`round-robin`, `every-pair-meets` or `none`) is stored with the draft. Always a full regenerate;
 * there's no partial/reset-remaining mode yet since that depends on confirm/materialize existing
 * first. Refuses with 409 once the season's schedule has already been confirmed
 * (generateSeasonScheduleDraft()'s ScheduleAlreadyMaterializedError) — the UPCOMING check above
 * doesn't catch this, since confirming deliberately leaves season.status alone.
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

  // Independent reads — none depends on another's result, so they run concurrently rather than
  // paying three sequential round trips.
  const [season, roster, body] = await Promise.all([
    getSeason(seasonId),
    getSeasonRoster(seasonId),
    req.json().catch(() => ({})),
  ]);

  if (!season || season.is_gauntlet) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }
  if (season.status !== 'UPCOMING') {
    return NextResponse.json({ error: 'Season must be UPCOMING to generate its matchup draft' }, { status: 400 });
  }

  const requestedPolicy = (body as { doubleheaderPolicy?: unknown })?.doubleheaderPolicy;
  if (requestedPolicy !== undefined && requestedPolicy !== 'auto' && requestedPolicy !== 'never') {
    return NextResponse.json({ error: "doubleheaderPolicy must be 'auto' or 'never'" }, { status: 400 });
  }
  const doubleheaderPolicy: DoubleheaderPolicy = requestedPolicy === 'never' ? 'never' : 'auto';
  const parsedRequirement = parseRequirement(body);
  if (!parsedRequirement.ok) return parsedRequirement.response;
  const requirement = parsedRequirement.requirement;

  // A draft built elsewhere (a Schedule Lab plan) replaces the generated round robin.
  const suppliedWeeks = (body as { weeks?: unknown })?.weeks;
  if (suppliedWeeks !== undefined) {
    if (!isPlausibleDraftWeeks(suppliedWeeks)) {
      return NextResponse.json({ error: 'weeks must be an array of draft weeks' }, { status: 400 });
    }
    const suppliedSettings = (body as { settings?: unknown })?.settings;
    if (suppliedSettings !== undefined && suppliedSettings !== null && !isFormatSettings(suppliedSettings)) {
      return NextResponse.json({ error: 'settings must be season format settings' }, { status: 400 });
    }
    try {
      const result = await createSeasonScheduleDraftFromWeeks(
        supabaseAdmin,
        seasonId,
        suppliedWeeks,
        roster.map((r) => r.player_id),
        requirement,
        suppliedSettings ?? null,
      );
      if (!result.ok) {
        return NextResponse.json({ error: result.issues.map((i) => i.message).join('; '), issues: result.issues }, { status: 400 });
      }
    } catch (err) {
      const mapped = mapScheduleDraftError(err);
      return NextResponse.json({ error: mapped.error }, { status: mapped.status });
    }
    return NextResponse.json({ draft: await getSeasonScheduleDraft(seasonId) }, { status: 201 });
  }

  const playerIds = roster.map((r) => r.player_id);

  if (playerIds.length < MIN_SEED_COUNT || playerIds.length > MAX_SEED_COUNT) {
    return NextResponse.json(
      { error: `This season's roster has ${playerIds.length} players — matchup generation supports ${MIN_SEED_COUNT}-${MAX_SEED_COUNT}` },
      { status: 400 },
    );
  }

  try {
    await generateSeasonScheduleDraft(supabaseAdmin, seasonId, playerIds, { doubleheaderPolicy, requirement });
  } catch (err) {
    const mapped = mapScheduleDraftError(err);
    return NextResponse.json({ error: mapped.error }, { status: mapped.status });
  }

  const draft = await getSeasonScheduleDraft(seasonId);
  return NextResponse.json({ draft }, { status: 201 });
}

/** Shallow structural check on a PATCH body's `weeks` — just enough to reject garbage with a clean
 * 400 instead of a raw crash inside validation/save; doesn't check for missing/extra weeks or
 * matches (saveSeasonScheduleDraft() itself throws on those, since they'd mean the editor sent a
 * structure generation never created). */
function isPlausibleDraftWeeks(value: unknown): value is DraftScheduleWeek[] {
  if (!Array.isArray(value)) return false;
  return value.every(
    (w) =>
      typeof w === 'object' &&
      w !== null &&
      typeof (w as DraftScheduleWeek).week_number === 'number' &&
      Array.isArray((w as DraftScheduleWeek).bye_player_ids) &&
      (w as DraftScheduleWeek).bye_player_ids.every((id) => typeof id === 'number') &&
      Array.isArray((w as DraftScheduleWeek).matches) &&
      (w as DraftScheduleWeek).matches.every(
        (m) =>
          typeof m === 'object' &&
          m !== null &&
          typeof m.match_number === 'number' &&
          (m.pod_number == null || typeof m.pod_number === 'number') &&
          (m.division == null || typeof m.division === 'number') &&
          Array.isArray(m.shirts) &&
          m.shirts.length === 2 &&
          m.shirts.every((id) => typeof id === 'number') &&
          Array.isArray(m.skins) &&
          m.skins.length === 2 &&
          m.skins.every((id) => typeof id === 'number'),
      ),
  );
}

/**
 * Saves a hand-edit to a season's matchup draft — reassigns players within the existing generated
 * week/match structure via `saveSeasonScheduleDraft()`. Admin-only, only while the season is
 * `UPCOMING`. Refuses with 400 (and the specific issues) if the edit fails
 * `validateDraftIntegrity()` — nothing is written in that case, so a rejected save can just be
 * retried after fixing the flagged slots. Also refuses with 409 once the season's schedule has
 * already been confirmed (saveSeasonScheduleDraft()'s ScheduleAlreadyMaterializedError).
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const supabaseAdmin = getAdminClient();
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const [season, body] = await Promise.all([getSeason(seasonId), req.json().catch(() => null)]);
  if (!season || season.is_gauntlet) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }
  if (season.status !== 'UPCOMING') {
    return NextResponse.json({ error: 'Season must be UPCOMING to edit its matchup draft' }, { status: 400 });
  }

  const weeks = (body as { weeks?: unknown } | null)?.weeks;
  if (!isPlausibleDraftWeeks(weeks)) {
    return NextResponse.json({ error: 'weeks must be an array of draft weeks' }, { status: 400 });
  }

  const parsedRequirement = parseRequirement(body);
  if (!parsedRequirement.ok) return parsedRequirement.response;
  const requirement = parsedRequirement.requirement;

  let result;
  try {
    result = await saveSeasonScheduleDraft(supabaseAdmin, seasonId, weeks, requirement);
  } catch (err) {
    const mapped = mapScheduleDraftError(err);
    return NextResponse.json({ error: mapped.error }, { status: mapped.status });
  }

  if (!result.ok) {
    return NextResponse.json({ error: 'Draft has integrity issues', issues: result.issues }, { status: 400 });
  }

  const draft = await getSeasonScheduleDraft(seasonId);
  return NextResponse.json({ draft });
}

/** Clears a season's matchup draft. Refuses with 409 once the season's schedule has already been
 * confirmed (deleteSeasonScheduleDraft()'s ScheduleAlreadyMaterializedError) — mirrors the gauntlet
 * DELETE route's played-match check, just against the draft/real-schedule boundary instead. */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const supabaseAdmin = getAdminClient();
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const season = await getSeason(seasonId);
  if (!season || season.is_gauntlet) {
    return NextResponse.json({ error: 'Regular season not found' }, { status: 404 });
  }

  try {
    await deleteSeasonScheduleDraft(supabaseAdmin, seasonId);
  } catch (err) {
    const mapped = mapScheduleDraftError(err);
    return NextResponse.json({ error: mapped.error }, { status: mapped.status });
  }
  return NextResponse.json({ ok: true });
}
