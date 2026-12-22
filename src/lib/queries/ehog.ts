import { getAdminClient } from '../supabase-admin';
import { extractSeasonNumber } from '../util';
import { MU_DEFAULT, SIGMA_DEFAULT, DEFAULT_EHOG, fromEhog } from '../ehog';
import { asPage, batchedIn, chunk, fetchAllPages, SUPABASE_IN_BATCH, matchIdsForSeasons } from './_shared';
import { persistentQuery } from './_persistentCache';


// ---------------------------------------------------------------------------
// EHOG rating data
// ---------------------------------------------------------------------------

interface MatchContext {
  matchById: Map<number, { match_number: number; week_id: number; is_playoff_game: boolean }>;
  weekById: Map<number, { season_id: number; week_number: number }>;
  seasonById: Map<number, { name: string }>;
}

async function resolveMatchContext(matchIds: number[]): Promise<MatchContext> {
  const matches = await batchedIn<{ id: number; match_number: number; week_id: number; is_playoff_game: boolean }>(
    'matches', 'id', matchIds, 'id, match_number, week_id, is_playoff_game',
  );
  const matchById = new Map(matches.map((m) => [m.id, m]));

  const weekIds = Array.from(new Set(matches.map((m) => m.week_id)));
  const weeks = await batchedIn<{ id: number; season_id: number; week_number: number }>(
    'weeks', 'id', weekIds, 'id, season_id, week_number',
  );
  const weekById = new Map(weeks.map((w) => [w.id, w]));

  const seasonIds = Array.from(new Set(weeks.map((w) => w.season_id)));
  const seasons = await batchedIn<{ id: number; name: string }>(
    'seasons', 'id', seasonIds, 'id, name',
  );
  const seasonById = new Map(seasons.map((s) => [s.id, s]));

  return { matchById, weekById, seasonById };
}

function matchSeasonInfo(
  matchId: number,
  ctx: MatchContext,
): { seasonName: string; seasonNumber: number | null; isGauntlet: boolean; weekNumber: number; matchNumber: number } {
  const m = ctx.matchById.get(matchId);
  const w = m ? ctx.weekById.get(m.week_id) : undefined;
  const s = w ? ctx.seasonById.get(w.season_id) : undefined;
  return {
    seasonName: s?.name ?? '',
    seasonNumber: s ? extractSeasonNumber(s.name) : null,
    isGauntlet: m?.is_playoff_game ?? false,
    weekNumber: w?.week_number ?? 0,
    matchNumber: m?.match_number ?? 0,
  };
}

export interface EhogRatingPoint {
  matchId: number;
  sequenceIndex: number;
  ehogRating: number;
  ratingDelta: number;
  seasonName: string;
  seasonNumber: number | null;
  isGauntlet: boolean;
  weekNumber: number;
  matchNumber: number;
}

export interface EhogPlayerData {
  currentRating: number | null;
  history: EhogRatingPoint[];
}

/** A player's current EHOG rating, or `null` before they have one. */
export const getCurrentEhogRating = persistentQuery('getCurrentEhogRating', async (playerId: number): Promise<number | null> => {
  const { data, error } = await getAdminClient()
    .from('player_current_ratings')
    .select('ehog_v1')
    .eq('player_id', playerId)
    .maybeSingle();
  if (error) throw error;
  return data?.ehog_v1 ?? null;
});

export const getPlayerEhogRating = persistentQuery('getPlayerEhogRating', async (playerId: number): Promise<EhogPlayerData> => {
  const [currentRating, historyRes] = await Promise.all([
    getCurrentEhogRating(playerId),
    getAdminClient()
      .from('player_rating_history')
      .select('match_id, sequence_index, ehog_rating, rating_delta')
      .eq('player_id', playerId)
      .eq('formula_version', 'ehog_v1')
      .order('sequence_index', { ascending: true }),
  ]);
  if (historyRes.error) throw historyRes.error;

  const rows = historyRes.data ?? [];

  if (rows.length === 0) return { currentRating, history: [] };

  const ctx = await resolveMatchContext(rows.map((r) => r.match_id));

  const history: EhogRatingPoint[] = rows.map((r) => ({
    matchId: r.match_id,
    sequenceIndex: r.sequence_index,
    ehogRating: r.ehog_rating,
    ratingDelta: r.rating_delta,
    ...matchSeasonInfo(r.match_id, ctx),
  }));

  return { currentRating, history };
});

export interface EhogSnapshotRow {
  playerId: number;
  ehogRating: number;
  sequenceIndex: number;
  seasonNumber: number | null;
  isGauntlet: boolean;
}

export const getAllEhogSnapshots = persistentQuery('getAllEhogSnapshots', async (): Promise<EhogSnapshotRow[]> => {
  type Row = { player_id: number; ehog_rating: number; sequence_index: number; match_id: number };
  const data = await fetchAllPages<Row>((from, to) =>
    asPage(
      getAdminClient()
        .from('player_rating_history')
        .select('player_id, ehog_rating, sequence_index, match_id')
        .eq('formula_version', 'ehog_v1')
        .order('sequence_index', { ascending: true })
        .order('id')
        .range(from, to),
    ),
  );
  if (data.length === 0) return [];

  const matchIds = Array.from(new Set(data.map((r) => r.match_id)));
  const ctx = await resolveMatchContext(matchIds);

  // Reduce to latest snapshot per player per (seasonNumber, isGauntlet) segment
  const latest = new Map<string, EhogSnapshotRow>();
  for (const r of data) {
    const info = matchSeasonInfo(r.match_id, ctx);
    const key = `${r.player_id}:${info.seasonNumber}:${info.isGauntlet}`;
    const prev = latest.get(key);
    if (!prev || r.sequence_index > prev.sequenceIndex) {
      latest.set(key, {
        playerId: r.player_id,
        ehogRating: r.ehog_rating,
        sequenceIndex: r.sequence_index,
        seasonNumber: info.seasonNumber,
        isGauntlet: info.isGauntlet,
      });
    }
  }
  return Array.from(latest.values());
});

export const getSeasonEhogRatings = persistentQuery('getSeasonEhogRatings', async (seasonId: number): Promise<Record<number, number>> => {
  // matchIdsForSeasons() reuses resolveMatchSeasons()'s already-cached map (`_shared.ts`) — every
  // caller of this function also calls getAllSabremetrics()/getAllMatchRounds()/etc. in the same
  // render pass, which already fetch it, so this reuses that read instead of its own `weeks`/
  // `matches` round trip. An unplayed match id here would be harmless anyway (it never has
  // `player_rating_history` rows), but resolveMatchSeasons() already excludes those.
  const matchIds = await matchIdsForSeasons([seasonId]);
  if (matchIds.length === 0) return {};

  // Chunks are independent requests — run them together rather than waiting on one before the next.
  const pages = await Promise.all(
    chunk(matchIds, SUPABASE_IN_BATCH).map(async (idBatch) => {
      const { data, error } = await getAdminClient()
        .from('player_rating_history')
        .select('player_id, ehog_rating, sequence_index')
        .eq('formula_version', 'ehog_v1')
        .in('match_id', idBatch);
      if (error) throw error;
      return data ?? [];
    }),
  );
  const rows = pages.flat();

  const latest: Record<number, { rating: number; seq: number }> = {};
  for (const row of rows) {
    const prev = latest[row.player_id];
    if (!prev || row.sequence_index > prev.seq) {
      latest[row.player_id] = { rating: row.ehog_rating, seq: row.sequence_index };
    }
  }
  const result: Record<number, number> = {};
  for (const [pid, val] of Object.entries(latest)) result[Number(pid)] = val.rating;
  return result;
});

export const getBatchMatchRatingDeltas = persistentQuery('getBatchMatchRatingDeltas', async (matchIds: number[]): Promise<Map<number, Map<number, number>>> => {
  if (matchIds.length === 0) return new Map();
  // Chunks are independent requests — run them together rather than waiting on one before the next.
  const pages = await Promise.all(
    chunk(matchIds, SUPABASE_IN_BATCH).map(async (idBatch) => {
      const { data, error } = await getAdminClient()
        .from('player_rating_history')
        .select('match_id, player_id, rating_delta, ehog_rating, sequence_index')
        .in('match_id', idBatch)
        .eq('formula_version', 'ehog_v1');
      if (error) throw error;
      return data ?? [];
    }),
  );
  const rows = pages.flat();
  const result = new Map<number, Map<number, number>>();
  for (const r of rows) {
    let inner = result.get(r.match_id);
    if (!inner) { inner = new Map(); result.set(r.match_id, inner); }
    inner.set(r.player_id, r.rating_delta);
  }
  return result;
});

export const getMatchRatingDeltas = persistentQuery('getMatchRatingDeltas', async (matchId: number): Promise<Map<number, number>> => {
  const { data, error } = await getAdminClient()
    .from('player_rating_history')
    .select('player_id, rating_delta, ehog_rating, sequence_index')
    .eq('match_id', matchId)
    .eq('formula_version', 'ehog_v1');
  if (error) throw error;
  const map = new Map<number, number>();
  for (const row of data ?? []) {
    map.set(row.player_id, row.rating_delta);
  }
  return map;
});

export interface PlayerMuSigma {
  playerId: number;
  mu: number;
  sigma: number;
  ehogRating: number;
}

const LATEST_RATING_CONCURRENCY = 20;

export const getPlayerRatings = persistentQuery('getPlayerRatings', async (playerIds: number[]): Promise<PlayerMuSigma[]> => {
  if (playerIds.length === 0) return [];
  // One `order by sequence_index desc limit 1` read per player (served by the
  // (player_id, formula_version, sequence_index) index), issued `LATEST_RATING_CONCURRENCY` at a
  // time so the in-flight request count stays bounded and the read stays flat as history grows.
  const latestRows = [];
  for (const group of chunk(playerIds, LATEST_RATING_CONCURRENCY)) {
    latestRows.push(
      ...(await Promise.all(
        group.map(async (pid) => {
          const { data, error } = await getAdminClient()
            .from('player_rating_history')
            .select('player_id, mu, sigma, ehog_rating')
            .eq('player_id', pid)
            .eq('formula_version', 'ehog_v1')
            .order('sequence_index', { ascending: false })
            .limit(1);
          if (error) throw error;
          return data?.[0] ?? null;
        }),
      )),
    );
  }

  const latest = new Map<number, { mu: number; sigma: number; ehogRating: number }>();
  for (const r of latestRows) {
    if (r) latest.set(r.player_id, { mu: r.mu, sigma: r.sigma, ehogRating: r.ehog_rating });
  }

  // Players with no rating_history yet may still have a configured seed_ehog (a known new
  // player's starting rating) — use that instead of the global default for their preview.
  const unratedIds = playerIds.filter((pid) => !latest.has(pid));
  const seedRows = unratedIds.length > 0
    ? await batchedIn<{ id: number; seed_ehog: number | null }>('players', 'id', unratedIds, 'id, seed_ehog')
    : [];
  const seedByPlayer = new Map(
    seedRows.filter((r) => r.seed_ehog != null).map((r) => [r.id, r.seed_ehog as number]),
  );

  return playerIds.map((pid) => {
    const s = latest.get(pid);
    if (s) return { playerId: pid, mu: s.mu, sigma: s.sigma, ehogRating: s.ehogRating };
    const seedEhog = seedByPlayer.get(pid);
    if (seedEhog != null) {
      return { playerId: pid, mu: fromEhog(seedEhog, SIGMA_DEFAULT), sigma: SIGMA_DEFAULT, ehogRating: seedEhog };
    }
    return { playerId: pid, mu: MU_DEFAULT, sigma: SIGMA_DEFAULT, ehogRating: DEFAULT_EHOG };
  });
});

export interface RatedPlayer extends PlayerMuSigma {
  name: string;
}

/** Every player in `playersById` with their current EHOG state (`getPlayerRatings()`, including its
 *  seed-rating and default fallbacks), sorted by name — the player list the Schedule Lab and the
 *  win-probability calculator (`/tools/*`) both start from. */
export async function getRatedPlayers(playersById: Map<number, { name: string }>): Promise<RatedPlayer[]> {
  const ratings = await getPlayerRatings([...playersById.keys()]);
  return ratings
    .map((r) => ({ ...r, name: playersById.get(r.playerId)!.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
