import { getAdminClient } from '../supabase-admin';
import { asPage, fetchAllPages, getWeekLookup } from './_shared';
import { getSeasonSchedule, getSeasonWeekNav } from './schedule';
import { getSeason } from './seasons';
import { getSeasonStandingNames } from './leaderboard';
import { getGauntletBracketShape, getGauntletRounds } from './gauntlet';
import { roundHref, groupHref, weekHref } from '../crumbs';
import {
  deriveGroupPageView,
  deriveRoundView,
  deriveWeekSummary,
  deriveWeekView,
  type GauntletStageData,
  type GroupPageView,
  type RoundView,
  type WeekSummary,
  type WeekView,
} from '../stage-views';
import type { PhaseName, Season } from '../types';
import { persistentQuery } from './_persistentCache';

// Data for the week, round and group pages. The shaping lives in `stage-views.ts` (pure); this file
// only fetches.

/** The `weeks` row behind a regular week's id: which season it belongs to and its number. `null` if
 *  it doesn't exist. Lets a page confirm the id sits under the season in its URL before fetching more. */
export const getWeekRow = persistentQuery('getWeekRow', async (weekId: number): Promise<{ id: number; season_id: number; week_number: number; phase: PhaseName } | null> => {
  const w = (await getWeekLookup()).get(weekId);
  return w ? { id: weekId, season_id: w.season_id, week_number: w.week_number, phase: w.phase } : null;
});

/** A regular season's week page: the week, its scorecard and the navigation across the season's
 *  weeks. `null` if `weekId` isn't one of the season's regular weeks. Reads full rosters only for the weeks
 *  up to this one (standings are cumulative), plus a light listing of every week for the chip strip. */
export const getWeekView = persistentQuery('getWeekView', async (seasonId: number, weekId: number): Promise<WeekView | null> => {
  const row = await getWeekRow(weekId);
  if (!row || row.season_id !== seasonId || row.phase !== 'regular') return null;
  const [schedule, navWeeks] = await Promise.all([
    getSeasonSchedule(seasonId, undefined, { throughWeek: row.week_number }),
    getSeasonWeekNav(seasonId),
  ]);
  return deriveWeekView(seasonId, schedule, navWeeks, weekId);
});

/** A regular season's week on its own — the week and its scorecard, with no standings movement or
 *  navigation, so it reads only this week's matches. Enough for the week's Open Graph image. `null`
 *  if `weekId` isn't one of the season's weeks. */
export const getWeekSummary = persistentQuery('getWeekSummary', async (seasonId: number, weekId: number): Promise<WeekSummary | null> => {
  const row = await getWeekRow(weekId);
  if (!row || row.season_id !== seasonId || row.phase !== 'regular') return null;
  const [week] = await getSeasonSchedule(seasonId, undefined, { onlyWeek: row.week_number });
  return week ? deriveWeekSummary(week) : null;
});

/** Everything the gauntlet round and group pages derive from: real rounds and the full bracket shape
 *  (pending pods included). */
export const getGauntletStageData = persistentQuery('getGauntletStageData', async (seasonId: number): Promise<GauntletStageData> => {
  const [rounds, bracketShape] = await Promise.all([
    getGauntletRounds(seasonId),
    getGauntletBracketShape(seasonId),
  ]);
  return { rounds, bracketShape };
});

/** Seed number → the player currently holding it, from the regular season's standings — names an
 *  undecided "Seed 3" slot on a group that hasn't been scheduled yet. */
export const getSeedNames = persistentQuery('getSeedNames', async (seasonId: number): Promise<Map<number, string>> => {
  const names = await getSeasonStandingNames(seasonId);
  return new Map(names.map((name, i) => [i + 1, name]));
});

/** The number of a gauntlet's first round (the lowest in its bracket), or `null` while it has no
 *  bracket — where a week page's Gauntlet chip leads. One narrow read, not the whole bracket shape. */
export const getFirstGauntletRound = persistentQuery('getFirstGauntletRound', async (seasonId: number): Promise<number | null> => {
  const { data, error } = await getAdminClient()
    .from('gauntlet_pods')
    .select('round_number')
    .eq('season_id', seasonId)
    .order('round_number', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? (data as { round_number: number }).round_number : null;
});

/** The season a gauntlet pod belongs to, from its id. `null` if there's no such pod. */
export const getPodSeasonId = persistentQuery('getPodSeasonId', async (podId: number): Promise<number | null> => {
  const { data, error } = await getAdminClient().from('gauntlet_pods').select('season_id').eq('id', podId).maybeSingle();
  if (error) throw error;
  return data ? (data as { season_id: number }).season_id : null;
});

/** Site-relative paths of every week, round and group page (the sitemap's list). A gauntlet's rounds
 *  are the bracket's and any round that already has games. */
export const getStagePagePaths = persistentQuery('getStagePagePaths', async (): Promise<string[]> => {
  type PodRow = { id: number; season_id: number; round_number: number };
  const [weekLookup, pods] = await Promise.all([
    getWeekLookup(),
    fetchAllPages<PodRow>((from, to) =>
      asPage(getAdminClient().from('gauntlet_pods').select('id, season_id, round_number').order('id').range(from, to)),
    ),
  ]);

  const paths = new Set<string>();
  for (const [weekId, w] of weekLookup) {
    paths.add(w.phase === 'playoffs' ? roundHref(w.season_id, w.week_number) : weekHref(w.season_id, weekId));
  }
  for (const pod of pods) {
    paths.add(roundHref(pod.season_id, pod.round_number));
    paths.add(groupHref(pod.season_id, pod.id));
  }
  return [...paths];
});

// ─── Page resolvers ──────────────────────────────────────────────────────────────────────────────
// Each turns the id(s) in a stage page's URL into everything the page and its Open Graph image render,
// or `null` when nothing is there. They never redirect or 404 themselves: a page checks `season.id`
// against the season id in its URL and redirects to the canonical one; an Open Graph image just
// renders what it's given.

/** A week id → its `weeks` row and the season that owns it. `null` if either is missing. */
async function resolveWeekOwner(weekId: number): Promise<{ row: { id: number; week_number: number; phase: PhaseName }; owner: Season } | null> {
  const row = await getWeekRow(weekId);
  const owner = row ? await getSeason(row.season_id) : null;
  return row && owner ? { row, owner } : null;
}

/** A week id → its season and (for a regular week) view. A gauntlet round's `weeks` row resolves
 *  too, with no view, so the page can send it to the round page. */
export const resolveWeekPage = persistentQuery('resolveWeekPage', async (
  weekId: number,
): Promise<{ week: { id: number; week_number: number; phase: PhaseName }; season: Season; view: WeekView | null } | null> => {
  const found = await resolveWeekOwner(weekId);
  if (!found) return null;
  const { row, owner } = found;
  const view = row.phase === 'playoffs' ? null : await getWeekView(owner.id, weekId);
  return { week: row, season: owner, view };
});

/** A week id → what the week's Open Graph image renders: the season and the week's own summary.
 *  `null` for an unknown week or a gauntlet round's `weeks` row (it has no week page). */
export const resolveWeekOgData = persistentQuery('resolveWeekOgData', async (
  weekId: number,
): Promise<{ owner: Season; summary: WeekSummary } | null> => {
  const found = await resolveWeekOwner(weekId);
  if (!found || found.row.phase === 'playoffs') return null;
  const { owner } = found;
  const summary = await getWeekSummary(owner.id, weekId);
  return summary ? { owner, summary } : null;
});

/** A season id and round number → the gauntlet round's view (`null` if the season has no gauntlet). */
export const resolveRoundPage = persistentQuery('resolveRoundPage', async (
  seasonId: number,
  roundNumber: number,
): Promise<{ season: Season; data: GauntletStageData; view: RoundView } | null> => {
  const season = await getSeason(seasonId);
  if (!season?.playoffs) return null;
  const data = await getGauntletStageData(season.id);
  const view = deriveRoundView(season.id, data, roundNumber);
  return view ? { season, data, view } : null;
});

/** A pod id → the gauntlet group's page view. */
export const resolveGroupPage = persistentQuery('resolveGroupPage', async (
  podId: number,
): Promise<{ season: Season; data: GauntletStageData; view: GroupPageView } | null> => {
  const seasonId = await getPodSeasonId(podId);
  const season = seasonId === null ? null : await getSeason(seasonId);
  if (!season) return null;
  const data = await getGauntletStageData(season.id);
  const view = deriveGroupPageView(season.id, data, podId);
  return view ? { season, data, view } : null;
});
