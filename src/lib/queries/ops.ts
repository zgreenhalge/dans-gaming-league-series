import { gunzipMaybe } from '../gzip';
import { getAdminClient } from '../supabase-admin';
import { getR2Object, demoResultKey } from '../r2';
import { DEMO_INGEST_JOB_TYPE, type DemoIngestResult } from '../demo/ingestResult';
import {
  BACKGROUND_JOB_TYPES,
  type BackgroundJobType,
  type BackgroundJobSubject,
  type BackgroundJobRow,
} from '../jobs';
import type { OpsErrorEntityType } from '../ops-errors';
import type { Match, Season } from '../types';
import { matchLabel, extractSeasonNumber, seasonPhaseName } from '../util';
import { asPage, batchedIn, fetchAllPages, getWeekLookup } from './_shared';


/** Job statuses that still have a staged `demo-result.json` artifact in R2 to read detail from. */
const DEMO_INGEST_STAGED_STATUSES: ReadonlySet<string> = new Set(['parsed', 'quarantined']);

/** Display context for a match-keyed background job (`buildJobSubject` turns this into a subject). */
interface MatchJobContext {
  label: string;
  seasonNumber: number | null;
  weekNumber: number | null;
  matchNumber: number | null;
  pickedMap: string | null;
  finalScore: string | null;
  isGauntlet: boolean;
}

/**
 * Batch-load display context (match → week → season) for match-keyed background jobs in
 * three queries, not per-row. Shared by the jobs dashboard so demo and replay rows label
 * identically.
 */
async function loadMatchJobContext(matchIds: number[]): Promise<Map<number, MatchJobContext>> {
  const out = new Map<number, MatchJobContext>();
  if (!matchIds.length) return out;

  const [matches, weekLookup] = await Promise.all([
    batchedIn<Pick<Match, 'id' | 'match_number' | 'skins_pick' | 'final_score' | 'week_id'>>(
      'matches',
      'id',
      matchIds,
      'id, match_number, skins_pick, final_score, week_id',
    ),
    getWeekLookup(),
  ]);

  const seasonIds = Array.from(
    new Set(
      matches
        .map((m) => weekLookup.get(m.week_id)?.season_id)
        .filter((id): id is number => id != null),
    ),
  );
  const { data: seasonRows } = seasonIds.length
    ? await getAdminClient().from('seasons').select('id, name').in('id', seasonIds).throwOnError()
    : { data: [] as Pick<Season, 'id' | 'name'>[] };
  const seasons = (seasonRows ?? []) as Pick<Season, 'id' | 'name'>[];
  const seasonById = new Map(seasons.map((s) => [s.id, s]));

  for (const m of matches) {
    const w = weekLookup.get(m.week_id) ?? null;
    const s = w ? seasonById.get(w.season_id) ?? null : null;
    const isGauntlet = w?.phase === 'playoffs';
    out.set(m.id, {
      label: matchLabel({
        matchId: m.id,
        seasonName: s ? seasonPhaseName(s.name, isGauntlet) : null,
        weekNumber: w?.week_number ?? null,
        matchNumber: m.match_number ?? null,
      }),
      seasonNumber: s?.name ? extractSeasonNumber(s.name) : null,
      weekNumber: w?.week_number ?? null,
      matchNumber: m.match_number ?? null,
      pickedMap: m.skins_pick ?? null,
      finalScore: m.final_score ?? null,
      isGauntlet,
    });
  }
  return out;
}

/** Resolve a job row's subject (match vs map) to a labeled, linkable descriptor. */
function buildJobSubject(
  job: { jobType: BackgroundJobType; matchId: number | null; mapId: number | null },
  matchCtx: Map<number, MatchJobContext>,
  mapById: Map<number, { name: string; slug: string }>,
): BackgroundJobSubject {
  if (job.jobType === 'radar_build') {
    const mapId = job.mapId ?? 0;
    const m = mapId ? mapById.get(mapId) : undefined;
    return {
      kind: 'map',
      mapId,
      slug: m?.slug ?? '',
      label: m?.name ?? `Map #${mapId}`,
      href: m?.slug ? `/maps/${m.slug}` : '/maps',
    };
  }
  const matchId = job.matchId ?? 0;
  const ctx = matchId ? matchCtx.get(matchId) : undefined;
  return {
    kind: 'match',
    matchId,
    label: ctx?.label ?? `Match #${matchId}`,
    href: `/matches/${matchId}`,
    seasonNumber: ctx?.seasonNumber ?? null,
    weekNumber: ctx?.weekNumber ?? null,
    matchNumber: ctx?.matchNumber ?? null,
    pickedMap: ctx?.pickedMap ?? null,
    finalScore: ctx?.finalScore ?? null,
    isGauntlet: ctx?.isGauntlet ?? false,
  };
}

/**
 * All background jobs across every pipeline, newest activity first. The admin jobs
 * dashboard is the single notification channel for anything that would otherwise
 * fail silently. A failed read throws, so an unreadable table never looks like "no jobs"; the
 * caller decides how to show the failure (the admin console renders it inline in its own panel).
 */
export async function getBackgroundJobs(): Promise<BackgroundJobRow[]> {
  type JobRow = {
    job_type: BackgroundJobType;
    match_id: number | null;
    map_id: number | null;
    status: string | null;
    stage: string | null;
    error_message: string | null;
    gh_run_url: string | null;
    created_at: string | null;
    updated_at: string | null;
    started_at: string | null;
    finished_at: string | null;
  };
  const jobRows = await fetchAllPages<JobRow>((from, to) =>
    asPage(
      getAdminClient()
        .from('background_jobs')
        .select(
          'job_type, match_id, map_id, status, stage, error_message, gh_run_url, created_at, updated_at, started_at, finished_at',
        )
        .in('job_type', [...BACKGROUND_JOB_TYPES])
        .order('updated_at', { ascending: false })
        .order('id')
        .range(from, to),
    ),
  );

  // Batch subject context: match → week → season for match-keyed jobs, and maps for radar.
  const matchIds = Array.from(
    new Set(jobRows.filter((j) => j.match_id != null).map((j) => j.match_id as number)),
  );
  const mapIds = Array.from(
    new Set(jobRows.filter((j) => j.map_id != null).map((j) => j.map_id as number)),
  );

  const matchCtx = await loadMatchJobContext(matchIds);

  const { data: mapRows } = mapIds.length
    ? await getAdminClient().from('maps').select('id, name, slug').in('id', mapIds).throwOnError()
    : { data: [] as { id: number; name: string; slug: string }[] };
  const mapById = new Map(
    ((mapRows ?? []) as { id: number; name: string; slug: string }[]).map((m) => [m.id, m]),
  );

  // Enrich staged demo-ingest jobs with parse warnings / quarantine flags from R2 (bounded:
  // only `parsed`/`quarantined` rows still have an artifact). Read in parallel.
  const staged = jobRows.filter(
    (j) =>
      j.job_type === DEMO_INGEST_JOB_TYPE &&
      j.match_id != null &&
      DEMO_INGEST_STAGED_STATUSES.has(j.status ?? ''),
  );
  const detailByMatch = new Map<number, { warnings: string[]; quarantineFlags: string[]; hasPayload: boolean }>();
  await Promise.all(
    staged.map(async (j) => {
      const matchId = j.match_id as number;
      try {
        const buf = await getR2Object(demoResultKey(matchId));
        if (!buf) return;
        const r = JSON.parse(gunzipMaybe(buf).toString()) as DemoIngestResult;
        detailByMatch.set(matchId, {
          warnings: r.warnings ?? [],
          quarantineFlags: r.quarantineFlags ?? [],
          hasPayload: r.payload != null,
        });
      } catch {
        /* corrupt/partial artifact — leave detail empty, status still shows */
      }
    }),
  );

  return jobRows.map((j): BackgroundJobRow => {
    const detail = j.match_id != null ? detailByMatch.get(j.match_id) : undefined;
    return {
      jobType: j.job_type,
      status: j.status ?? 'unknown',
      stage: j.stage,
      errorMessage: j.error_message,
      ghRunUrl: j.gh_run_url,
      createdAt: j.created_at,
      updatedAt: j.updated_at,
      startedAt: j.started_at,
      finishedAt: j.finished_at,
      subject: buildJobSubject(
        { jobType: j.job_type, matchId: j.match_id, mapId: j.map_id },
        matchCtx,
        mapById,
      ),
      warnings: detail?.warnings ?? [],
      quarantineFlags: detail?.quarantineFlags ?? [],
      hasPayload: detail?.hasPayload ?? false,
    };
  });
}

export interface OpsErrorRow {
  id: number;
  entityType: OpsErrorEntityType;
  entityId: number;
  operation: string;
  message: string;
  occurredAt: string;
  /** Human-readable name for the row's entity — a season/match/player name, a scrim night's date, or "EHOG Recompute"
   * for the system-wide singleton — resolved here so the admin UI never has to. */
  label: string;
}

/**
 * Every currently-live best-effort-operation failure, newest first — the single admin surface for
 * anything recorded via `recordOpsError()` (`src/lib/ops-errors.ts`). Resolves each row's
 * `entity_id` to a display name with a handful of batched follow-up queries, one per entity type
 * present.
 */
export async function getOpsErrors(): Promise<OpsErrorRow[]> {
  type Row = {
    id: number;
    entity_type: OpsErrorEntityType;
    entity_id: number;
    operation: string;
    message: string;
    occurred_at: string;
  };
  const rows = await fetchAllPages<Row>((from, to) =>
    asPage(
      getAdminClient()
        .from('ops_errors')
        .select('id, entity_type, entity_id, operation, message, occurred_at')
        .is('dismissed_at', null)
        .order('occurred_at', { ascending: false })
        .order('id')
        .range(from, to),
    ),
  );
  if (rows.length === 0) return [];

  const idsOf = (type: OpsErrorEntityType) => [...new Set(rows.filter((r) => r.entity_type === type).map((r) => r.entity_id))];
  type MatchJoinRow = {
    id: number;
    match_number: number | null;
    is_playoff_game: boolean;
    weeks: { week_number: number | null; seasons: { name: string | null } | null } | null;
  };
  const [seasonRows, matchRows, playerRows, nightRows] = await Promise.all([
    batchedIn<{ id: number; name: string }>('seasons', 'id', idsOf('season'), 'id, name'),
    batchedIn<MatchJoinRow>('matches', 'id', idsOf('match'), 'id, match_number, is_playoff_game, weeks(week_number, seasons(name))'),
    batchedIn<{ id: number; name: string }>('players', 'id', idsOf('player'), 'id, name'),
    batchedIn<{ id: number; starts_at: string }>('scrim_nights', 'id', idsOf('scrim_night'), 'id, starts_at'),
  ]);

  const seasonName = new Map(seasonRows.map((s) => [s.id, s.name]));
  const playerName = new Map(playerRows.map((p) => [p.id, p.name]));
  const nightStart = new Map(nightRows.map((n) => [n.id, n.starts_at]));
  const matchLbl = new Map(
    matchRows.map((m) => [
      m.id,
      matchLabel({
        matchId: m.id,
        seasonName: m.weeks?.seasons?.name && seasonPhaseName(m.weeks.seasons.name, m.is_playoff_game),
        weekNumber: m.weeks?.week_number,
        matchNumber: m.match_number,
      }),
    ]),
  );

  const labelFor = (r: Row): string => {
    switch (r.entity_type) {
      case 'season':
        return seasonName.get(r.entity_id) ?? `Season #${r.entity_id}`;
      case 'match':
        return matchLbl.get(r.entity_id) ?? `Match #${r.entity_id}`;
      case 'player':
        return playerName.get(r.entity_id) ?? `Player #${r.entity_id}`;
      case 'scrim_night': {
        const startsAt = nightStart.get(r.entity_id);
        return startsAt ? `Scrim night #${r.entity_id} · ${startsAt.slice(0, 10)}` : `Scrim night #${r.entity_id}`;
      }
      case 'system':
        return 'EHOG Recompute';
    }
  };

  return rows.map((r) => ({
    id: r.id,
    entityType: r.entity_type,
    entityId: r.entity_id,
    operation: r.operation,
    message: r.message,
    occurredAt: r.occurred_at,
    label: labelFor(r),
  }));
}

export interface OpsErrorHistoryRow {
  operation: string;
  /** ISO date (UTC, Monday) of the week this count falls in. */
  weekStart: string;
  count: number;
}

const OPS_ERROR_HISTORY_WEEKS = 8;

/** Start (UTC, Monday) of the calendar week containing `iso`, as `YYYY-MM-DD`. */
function weekStartOf(iso: string): string {
  const d = new Date(iso);
  const dayOfWeek = (d.getUTCDay() + 6) % 7; // Monday = 0 .. Sunday = 6
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dayOfWeek));
  return monday.toISOString().slice(0, 10);
}

/**
 * Recent-failure history for the admin console's History tab: every `ops_errors` row from
 * the last `OPS_ERROR_HISTORY_WEEKS` weeks — dismissed or still live — grouped into a flat
 * `(operation, week)` count so a pattern of intermittent failures shows up even after the rows
 * behind it have been dismissed. Not a full analytics layer, just enough to spot a trend a flat
 * list of currently-unresolved items can't show.
 */
export async function getOpsErrorHistory(): Promise<OpsErrorHistoryRow[]> {
  const since = new Date(Date.now() - OPS_ERROR_HISTORY_WEEKS * 7 * 86_400_000).toISOString();
  const rows = await fetchAllPages<{ operation: string; occurred_at: string }>((from, to) =>
    asPage(
      getAdminClient().from('ops_errors').select('operation, occurred_at').gte('occurred_at', since).order('id').range(from, to),
    ),
  );

  const counts = new Map<string, OpsErrorHistoryRow>();
  for (const r of rows) {
    const weekStart = weekStartOf(r.occurred_at);
    const key = `${weekStart}:${r.operation}`;
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, { operation: r.operation, weekStart, count: 1 });
  }

  return Array.from(counts.values()).sort(
    (a, b) => b.weekStart.localeCompare(a.weekStart) || b.count - a.count,
  );
}
