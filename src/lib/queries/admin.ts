import { seasonVetoFormat, type VetoFormat } from '../veto';
import { getAdminClient } from '../supabase-admin';
import type { Match, Player } from '../types';
import { matchLabel, extractSeasonNumber, compareMatchRefDesc, weekWindow } from '../util';
import { podGames } from '../gauntlet-pod';
import { getLinkedRegularSeason } from './seasons';
import { asPage, fetchAllPages, onlyLeagueMatches } from './_shared';


/** One row of the admin match-management console (#144) — a full match plus the context its editors
 *  (reschedule, clear/redo pick-ban, feature toggle) need. */
export interface AdminMatchRow {
  match: Match;
  label: string;
  seasonNumber: number | null;
  weekNumber: number | null;
  isGauntlet: boolean;
  /** The pick/ban format of the match's season (`seasonVetoFormat()`). */
  vetoFormat: VetoFormat;
  mapPool: string[] | null;
  /** Week window (yyyy-mm-dd) for the schedule editor's out-of-window warning; null if undated. */
  weekStart: string | null;
  weekEnd: string | null;
  /** The other match in this one's gauntlet pod, if any — null for a non-gauntlet match or a
   *  gauntlet match with no resolvable pod. Excluded from the schedule editor's own collision
   *  candidates — the pod's two games are meant to be scheduled close together for one session (a
   *  synced Discord Scheduled Event always puts them exactly 30 minutes apart), which isn't a
   *  double-booking the way two unrelated matches contending for the server would be. */
  podSiblingId: number | null;
  /** 1 or 2 — which of the pod's two games this is (by materialization order), null when
   *  `podSiblingId` is null. Each game has its own independently editable schedule
   *  (`PATCH /api/matches/[id]/schedule`); only a Discord Scheduled Event sync pairs them 30
   *  minutes apart automatically. */
  podGameNumber: 1 | 2 | null;
}

/**
 * Every match with the context the admin match console (#144) needs to reschedule, clear/redo the
 * pick-ban, or toggle the feature flag: the full row plus season/week labels, map pool, gauntlet flag,
 * and week window. Sorted newest (season → week → match) first — same canonical order as the rest of
 * the site. Admin-only surface; the page gates access.
 */
export async function getAdminMatches(): Promise<AdminMatchRow[]> {
  type Row = Match & {
    weeks: {
      week_number: number | null;
      seasons: {
        name: string | null;
        is_gauntlet: boolean | null;
        format_settings: unknown;
        map_pool: string[] | null;
        start_date: string | null;
      } | null;
    } | null;
  };
  type PodRow = { match1_id: number | null; match2_id: number | null };
  // `asPage()` also covers the embedded to-one relations, which Supabase types as arrays but
  // returns as objects at runtime (the same cast `getScheduledUnplayedMatches()` in match.ts makes).
  const [rows, podRows] = await Promise.all([
    fetchAllPages<Row>((from, to) =>
      asPage(
        onlyLeagueMatches(getAdminClient().from('matches').select('*, weeks(week_number, seasons(name, is_gauntlet, format_settings, map_pool, start_date))'))
          .order('id')
          .range(from, to),
      ),
    ),
    fetchAllPages<PodRow>((from, to) =>
      asPage(getAdminClient().from('gauntlet_pods').select('match1_id, match2_id').order('id').range(from, to)),
    ),
  ]);

  const podInfoByMatchId = new Map<number, { siblingId: number; gameNumber: 1 | 2 }>();
  for (const p of podRows) {
    if (p.match1_id != null && p.match2_id != null) {
      for (const g of podGames({ match1_id: p.match1_id, match2_id: p.match2_id })) {
        podInfoByMatchId.set(g.matchId, { siblingId: g.siblingId, gameNumber: g.gameNumber });
      }
    }
  }

  const out = await Promise.all(rows.map(async (r): Promise<AdminMatchRow> => {
    const { weeks, ...match } = r;
    const season = weeks?.seasons ?? null;
    const weekNumber = weeks?.week_number ?? null;
    const win =
      season?.start_date && weekNumber != null ? weekWindow(season.start_date, weekNumber) : null;
    const fmt = (d: Date) => d.toISOString().slice(0, 10);
    // A gauntlet season's own map_pool can be null for a pre-existing row — the pool it bans from
    // is always the paired regular season's, resolved the same way as getMatch()/the veto route.
    // getLinkedRegularSeason() reads through the request-cached getSeasons(), so resolving this per
    // row costs no extra query beyond the first.
    const mapPool = season?.is_gauntlet
      ? (await getLinkedRegularSeason(season.name ?? ''))?.map_pool ?? null
      : (season?.map_pool ?? null);
    return {
      match: match as Match,
      label: matchLabel({
        matchId: r.id,
        seasonName: season?.name ?? null,
        weekNumber,
        matchNumber: r.match_number,
      }),
      seasonNumber: season?.name ? extractSeasonNumber(season.name) : null,
      weekNumber,
      isGauntlet: season?.is_gauntlet ?? false,
      vetoFormat: seasonVetoFormat({ is_gauntlet: season?.is_gauntlet ?? false, format_settings: season?.format_settings }),
      mapPool,
      weekStart: win ? fmt(win.start) : null,
      weekEnd: win ? fmt(win.end) : null,
      podSiblingId: podInfoByMatchId.get(r.id)?.siblingId ?? null,
      podGameNumber: podInfoByMatchId.get(r.id)?.gameNumber ?? null,
    };
  }));

  out.sort((a, b) =>
    compareMatchRefDesc(
      { seasonNumber: a.seasonNumber, isGauntlet: a.isGauntlet, weekNumber: a.weekNumber ?? 0, matchNumber: a.match.match_number ?? 0 },
      { seasonNumber: b.seasonNumber, isGauntlet: b.isGauntlet, weekNumber: b.weekNumber ?? 0, matchNumber: b.match.match_number ?? 0 },
    ),
  );
  return out;
}

/**
 * All players for the admin player console (#144), sorted by display name. Returns the full `Player`
 * row (name, `is_admin`, and the steam-link fields) so the console can edit them in place.
 */
export async function getAdminPlayers(): Promise<Player[]> {
  return fetchAllPages<Player>((from, to) =>
    asPage(getAdminClient().from('players').select('*').order('name').order('id').range(from, to)),
  );
}

// ---------------------------------------------------------------------------
// Admin check
// ---------------------------------------------------------------------------

/** Whether `playerId` is a site admin (`players.is_admin`); `false` for an unknown id. A failed read
 *  throws rather than answering `false`, so every access gate built on it fails closed with a 500
 *  instead of a misleading 403. */
export async function isPlayerAdmin(playerId: number): Promise<boolean> {
  const { data } = await getAdminClient()
    .from('players')
    .select('is_admin')
    .eq('id', playerId)
    .maybeSingle()
    .throwOnError();
  return !!(data as { is_admin?: boolean } | null)?.is_admin;
}
