// Read / dispose of a match's pending demo-ingest result. Session-gated (admin or in-match).
//   GET    → the staged DemoIngestResult (from R2) + the background_jobs status (`result: null` if
//            none), or 500 if one of those reads fails.
//   DELETE → remove the R2 artifact + mark the job (confirmed | dismissed). Called by the review block
//            after a successful confirm (→ PATCH /score) or a dismiss.

import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase-admin';
import { requireMatchAccess } from '@/lib/match-access';
import { getR2Object, deleteR2Object, headDemoObject, demoResultKey, mapResultKey } from '@/lib/r2';
import { gunzipMaybe } from '@/lib/gzip';
import { isPlayedScore, parseRouteId } from '@/lib/util';
import { isReadyToPlay, seasonVetoFormat, type VetoFields } from '@/lib/veto';
import { DEMO_INGEST_JOB_TYPE as JOB_TYPE, type DemoIngestResult } from '@/lib/demo/ingestResult';
import { recordJobStatus, matchJobKey } from '@/lib/background-jobs';
import { JOB_IN_PROGRESS_STATUSES, isStale } from '@/lib/jobs';
import { accessDenied } from '@/lib/access-control';

/** The job's status plus whether it's an in-progress row stuck past `STALE_IN_FLIGHT_MS` — the same
 *  heartbeat check the admin Activity feed's `jobIsStale()` makes, so a demo stuck behind a dead
 *  GitHub Action reads the same way here as it does there (`isJobInFlight`, `background-jobs.ts`,
 *  already lets a stale row's retry actually redispatch). No job row reads as `status: null`; a
 *  failed read throws, so it can't pass for "no job yet". */
async function jobStatus(matchId: number): Promise<{ status: string | null; stale: boolean }> {
  const { data } = await getAdminClient()
    .from('background_jobs')
    .select('status, updated_at')
    .eq('job_type', JOB_TYPE)
    .eq('match_id', matchId)
    .maybeSingle()
    .throwOnError();
  const row = data as { status?: string; updated_at?: string | null } | null;
  const status = row?.status ?? null;
  if (!status || !JOB_IN_PROGRESS_STATUSES.has(status)) return { status, stale: false };
  return { status, stale: isStale(row?.updated_at ?? null, Date.now()) };
}

type OrphanGateRow = VetoFields & {
  final_score: string | null;
  scrim_night_id: number | null;
  weeks: { seasons: { is_gauntlet: boolean; format_settings: unknown } | null } | null;
};

/**
 * Whether this match is in the one state an unprocessed-but-present demo would actually be
 * suspicious: ready to play (`isReadyToPlay()`: pick/ban finished, or a scrim lobby's map set — so a
 * server could have been provisioned and the match played) but
 * no score recorded yet. Gates the R2 existence check below to that single match, on demand, when its
 * own page is viewed — never a bucket-wide scan across every match. A failed read throws.
 */
async function isAwaitingScoreAfterVeto(matchId: number): Promise<boolean> {
  const { data } = await getAdminClient()
    .from('matches')
    .select(
      'final_score, shirts_ban, shirts_ban2, skins_ban1, skins_ban2, shirts_pick, skins_starting_side, scrim_night_id, weeks(seasons(is_gauntlet, format_settings))',
    )
    .eq('id', matchId)
    .maybeSingle()
    .throwOnError();
  if (!data) return false;
  const m = data as unknown as OrphanGateRow;
  if (isPlayedScore(m.final_score)) return false;
  const season = m.weeks?.seasons;
  return isReadyToPlay(m, season ? seasonVetoFormat(season) : 'pick-ban');
}

// A demo can land in R2 (e.g. a manual browser upload) slightly ahead of its background_jobs row
// being written. Without a grace period, a page load landing in that narrow window would read "demo
// in R2, no job yet" and flash the manual-trigger button during a routine, still-in-progress upload —
// not an actual failure.
const ORPHANED_DEMO_GRACE_MS = 15_000;

/** Whether an unprocessed demo has been sitting in R2 long enough to be considered abandoned rather
 *  than mid-upload, for a match where that would actually be suspicious (see above). */
async function findOrphanedDemo(matchId: number): Promise<boolean> {
  if (!(await isAwaitingScoreAfterVeto(matchId))) return false;
  const head = await headDemoObject(matchId);
  if (!head?.lastModified) return false;
  return Date.now() - head.lastModified.getTime() >= ORPHANED_DEMO_GRACE_MS;
}

/** The job status, the staged artifact (`buf`, null when none), and — when there's neither — whether
 *  an orphaned demo is waiting in R2. Any failed read throws. */
async function loadStagedResult(matchId: number) {
  const [{ status, stale }, buf] = await Promise.all([jobStatus(matchId), getR2Object(demoResultKey(matchId))]);
  // No staged artifact. If there's also no job at all (status null — the ingest notify never
  // fired, or its dispatch was lost) *and* this match is actually in the window where a demo could
  // legitimately exist already (veto done, not yet scored), check R2 for one old enough to be
  // considered abandoned rather than still uploading, and offer a manual trigger instead of asking
  // for a re-upload. This never fires for a match that hasn't started or is already scored.
  const hasDemo = !buf && !status ? await findOrphanedDemo(matchId) : false;
  return { status, stale, buf, hasDemo };
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const matchId = parseRouteId(id);
  if (matchId === null) {
    return NextResponse.json({ error: 'Invalid match ID' }, { status: 400 });
  }
  const access = await requireMatchAccess(matchId);
  if (!access.ok) return accessDenied(access);

  // A failed read (job status, match row, or R2) answers 500 rather than a response built on data
  // that was never loaded — e.g. a broken job-status read passing for "no job yet". The detail is
  // logged, not sent to the client.
  let loaded;
  try {
    loaded = await loadStagedResult(matchId);
  } catch (err) {
    console.error(`[demo/result] reading the staged result for match ${matchId} failed:`, err);
    return NextResponse.json({ error: 'Could not load the demo result' }, { status: 500 });
  }
  const { status, stale, buf, hasDemo } = loaded;
  if (!buf) return NextResponse.json({ status, stale, result: null, hasDemo });
  // A truncated/corrupt artifact (partial write, aborted Action) must not 500 into a silently
  // swallowed error — surface it so the UI can show a failure and let the user dismiss it.
  try {
    const result = JSON.parse(gunzipMaybe(buf).toString()) as DemoIngestResult;
    return NextResponse.json({ status, stale, result });
  } catch {
    return NextResponse.json({
      status,
      stale,
      result: null,
      resultError: 'The staged demo result is unreadable (corrupt or incomplete).',
    });
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const matchId = parseRouteId(id);
  if (matchId === null) {
    return NextResponse.json({ error: 'Invalid match ID' }, { status: 400 });
  }
  const access = await requireMatchAccess(matchId);
  if (!access.ok) return accessDenied(access);

  const disposition = req.nextUrl.searchParams.get('disposition') === 'confirmed' ? 'confirmed' : 'dismissed';
  // The map_result oracle's job is done once a score is confirmed; a dismiss leaves it in place in
  // case the demo is reparsed and re-staged. (The live score itself was already cleared by
  // demo-ingest.ts before this result was ever staged — nothing left to do for it here.)
  const cleanup =
    disposition === 'confirmed'
      ? [deleteR2Object(demoResultKey(matchId)), deleteR2Object(mapResultKey(matchId))]
      : [deleteR2Object(demoResultKey(matchId))];
  await Promise.all(cleanup);
  const { error: recordErr } = await recordJobStatus(getAdminClient(), JOB_TYPE, matchJobKey(matchId), {
    status: disposition,
    stage: disposition,
  });
  if (recordErr) {
    return NextResponse.json({ error: `Could not record the job: ${recordErr}` }, { status: 500 });
  }

  return NextResponse.json({ ok: true, status: disposition });
}
