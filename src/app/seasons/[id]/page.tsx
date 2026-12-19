import { Suspense } from 'react';
import { notFound, redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import type { Metadata } from 'next';
import { TopbarShell } from '@/components/TopbarShell';
import { buildCrumbs } from '@/lib/crumbs';
import {
  getSeason,
  getSeasonLeaderboard,
  getSeasonMatchSummaries,
  getSeasonRoster,
  getKnownMapNames,
  getPlayersById,
  hasSeasonScheduleDraft,
  isSeasonScheduleGenerated,
  getGauntletBracketShape,
  getGauntletSeasonProgress,
  getLinkedGauntlet,
  getLinkedRegularSeason,
  getRegularSeasonLightView,
  getGauntletSeasonLightView,
  getSeasonSurveyView,
  getSeasonSuperlativesView,
  getSeasonMatchesRealtimeFilter,
  getStatsVersion,
  type RegularSeasonLightView,
  type GauntletSeasonLightView,
  type GauntletRound,
} from '@/lib/queries';
import { StatusPill } from '@/components/StatusPill';
import SeasonTabView from '@/components/SeasonTabView';
import CombinedSeasonTabView from '@/components/CombinedSeasonTabView';
import { UrlStateProvider } from '@/components/UrlStateProvider';
import type { Season } from '@/lib/types';
import { SeasonSetupDetails } from '@/components/SeasonSetupDetails';
import { UpcomingSeasonTag } from '@/components/UpcomingSeasonTag';
import { SeasonRosterPanel } from '@/components/SeasonRosterPanel';
import { SeasonScheduleEntryPoint } from '@/components/SeasonScheduleEntryPoint';
import { PlanNextStage } from '@/components/PlanNextStage';
import { SeasonFormatSettingsForm } from '@/components/SeasonFormatSettingsForm';
import { FeedbackBanner } from '@/components/FeedbackBanner';
import { SeasonFeedbackTabs } from '@/components/SeasonFeedbackTabs';
import { buildSurveyTab, buildSuperlativesTab } from '@/components/feedbackTabs';
import { authOptions } from '@/lib/authOptions';
import { stageCount, storedFormat } from '@/lib/season-format';
import { seasonVetoFormat } from '@/lib/veto';
import { seasonTitle, weekWindow, matchTitle, extractSeasonNumber, parseRouteId } from '@/lib/util';
import { buildSeasonJsonLd } from '@/lib/seo/structured-data';
import { JsonLd } from '@/components/JsonLd';
import { RefreshOnServerState } from '@/components/RefreshOnServerState';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const seasonId = parseRouteId(id);
  const season = seasonId === null ? null : await getSeason(seasonId);
  if (!season) return { title: 'Season' };

  const title = seasonTitle(season.name);
  const statusLabel = season.status === 'ACTIVE' ? ' · Live' : season.status === 'UPCOMING' ? ' · Soon' : '';
  const description = `${title}${statusLabel} — standings, schedule, and match results in DGLS.`;

  return {
    title: season.name,
    description,
    alternates: { canonical: `/seasons/${seasonId}` },
    openGraph: {
      title: `DGLS · ${title}`,
      description,
    },
    twitter: {
      card: 'summary_large_image',
      title: `DGLS · ${title}`,
      description,
    },
  };
}

function countGauntletMatches(rounds: GauntletRound[]) {
  return rounds.reduce((sum, r) => sum + r.matches.length, 0);
}

/** The last calendar day of a season's final week/round, derived from its week-numbering scheme. */
function seasonEndDate(startDate: string | null, finalWeekNumber: number | null): string | null {
  if (finalWeekNumber == null) return null;
  const window = weekWindow(startDate, finalWeekNumber);
  return window ? window.end.toISOString().slice(0, 10) : null;
}

function Topbar({ season }: { season: Season }) {
  return <TopbarShell crumbs={buildCrumbs({ season })} />;
}

function SeasonStatusTag({ status, needsSignup }: { status: Season['status']; needsSignup: boolean }) {
  if (status === 'ACTIVE') {
    return <StatusPill variant="live">Live</StatusPill>;
  }
  if (status === 'UPCOMING') {
    return <UpcomingSeasonTag needsSignup={needsSignup} />;
  }
  return null;
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function SeasonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ view?: string }>;
}) {
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) notFound();

  // Which of the Regular Season / Gauntlet tabs to eagerly render server-side — the other tab's own
  // light data is fetched lazily, client-side, the first time it's actually opened (see
  // CombinedSeasonTabView). Read from the URL so a direct `?view=gauntlet` link still renders that
  // tab on the first paint, with no client-side flash/refetch.
  const initialView: 'regular' | 'gauntlet' = (await searchParams).view === 'gauntlet' ? 'gauntlet' : 'regular';

  // Independent reads — neither depends on the other's result, so they run together instead of
  // stacking as sequential round trips.
  const [season, session] = await Promise.all([
    getSeason(seasonId),
    getServerSession(authOptions),
  ]);
  if (!season) notFound();

  const currentPlayerId = session?.user?.playerId ?? null;

  if (season.is_gauntlet) {
    const linked = await getLinkedRegularSeason(season.name);
    if (linked) redirect(`/seasons/${linked.id}`);

    // Orphan gauntlet with no paired regular season — render standalone, reusing the same
    // getGauntletSeasonLightView() the paired-season path below fetches for its own Gauntlet tab
    // instead of duplicating its fetch/derive logic. `getPlayersById()` is `cache()`-wrapped
    // (fetched here rather than earlier so a season that redirects above never pays for it at all);
    // it's needed as a value (not just a promise) to build the light-view call, so it's resolved
    // before that fetch starts rather than folded into the same Promise.all — a real but small cost
    // on this rare path (a gauntlet predating bracket-scheduling, or never paired). The Stats/
    // Advanced Stats sub-tabs' own heavier data is a separate lazy fetch — see SeasonTabView.
    const playersById = await getPlayersById();
    const isAdmin = currentPlayerId != null ? !!playersById.get(currentPlayerId)?.is_admin : false;
    const [light, bracketShape, matchesFilter, statsVersion] = await Promise.all([
      getGauntletSeasonLightView(seasonId, extractSeasonNumber(season.name)),
      getGauntletBracketShape(seasonId),
      getSeasonMatchesRealtimeFilter([seasonId]),
      getStatsVersion(),
    ]);
    const { rounds, leaderboard, h2hData, ehogRatings, hasAdvancedStats } = light;
    const matchCount = countGauntletMatches(rounds);
    const finalRound = rounds.length > 0 ? rounds[rounds.length - 1].round_number : null;
    const seasonJsonLd = buildSeasonJsonLd({
      seasonId: season.id,
      seasonTitle: seasonTitle(season.name),
      startDate: season.start_date,
      endDate: seasonEndDate(season.start_date, finalRound),
      matches: rounds.flatMap((r) =>
        r.matches.map((m) => ({
          id: m.id,
          name: matchTitle({ seasonName: season.name, weekNumber: r.round_number, matchNumber: m.match_number, isGauntlet: true }),
          startDate: null,
        })),
      ),
    });

    return (
      <div className="min-h-screen">
        <JsonLd data={seasonJsonLd} />
        <Topbar season={season} />
        {matchesFilter && <RefreshOnServerState table="matches" filter={matchesFilter} onlyPlayed />}
        <main className="max-w-[1080px] mx-auto px-6 pb-16">
          <div className="mt-8 mb-6">
            <div className="flex items-center gap-3">
              <SeasonStatusTag status={season.status} needsSignup={false} />
              <div className="font-display text-[36px] font-semibold leading-tight">
                {seasonTitle(season.name)}
              </div>
            </div>
            <div className="font-mono text-[12px] text-[var(--color-text-secondary)] mt-1.5">
              {matchCount} matches · {rounds.length} rounds
            </div>
            <SeasonSetupDetails
              seasonId={season.id}
              seasonStatus={season.status}
              isAdmin={isAdmin}
              startDate={season.start_date}
            />
          </div>
          <Suspense>
            <UrlStateProvider>
              <SeasonTabView
                kind="gauntlet"
                vetoFormat={seasonVetoFormat(season)}
                seasonId={seasonId}
                rounds={rounds}
                bracketShape={bracketShape}
                leaderboard={leaderboard}
                seasonStatus={season.status}
                currentPlayerId={currentPlayerId}
                h2hData={h2hData}
                ehogRatings={ehogRatings}
                hasAdvancedStats={hasAdvancedStats}
                statsVersion={statsVersion}
              />
            </UrlStateProvider>
          </Suspense>
        </main>
      </div>
    );
  }

  // Regular season — check for paired gauntlet. `leaderboard` and `matchSummaries` are both light
  // (the latter deliberately so — see getSeasonMatchSummaries()'s own doc comment) and needed
  // regardless of which tab ends up showing, but nothing below this point depends on their *values*
  // — only on `linkedGauntlet`/`playersById`. Started here (not awaited yet) so they run alongside
  // everything below instead of gating it: awaiting all four together would make the light-view wave
  // below wait on whichever of these two happens to be slowest, for no reason.
  const leaderboardPromise = getSeasonLeaderboard(seasonId);
  const matchSummariesPromise = getSeasonMatchSummaries(seasonId);
  // Marks both promises "handled" immediately, before the `await` below gives Node a chance to flag
  // an in-flight rejection as unhandled (and crash the process under Node's default
  // --unhandled-rejections=throw) — the real error, if any, still surfaces normally when these are
  // awaited for real in the Promise.all further down; a `.catch()` here doesn't consume it there,
  // since a promise can have more than one handler attached.
  leaderboardPromise.catch(() => {});
  matchSummariesPromise.catch(() => {});

  const [linkedGauntlet, playersById] = await Promise.all([
    getLinkedGauntlet(season.name),
    getPlayersById(),
  ]);
  const isAdmin = currentPlayerId != null ? !!playersById.get(currentPlayerId)?.is_admin : false;
  const isUpcoming = season.status === 'UPCOMING';
  // An admin of a season planned from stored format settings can change them and plan the next stage
  // while stages remain.
  const format = isAdmin && (season.status === 'ACTIVE' || isUpcoming) ? storedFormat(season) : null;
  const seasonNumber = extractSeasonNumber(season.name);

  // The paired gauntlet's light cross-link data (bracket shape, seeded/started) plus this page's
  // other light reads, all independent of each other — together with the light view for whichever
  // tab `initialView` names (the other tab's light view is fetched lazily, client-side, once it's
  // actually opened — see CombinedSeasonTabView; either tab's own Stats/Advanced Stats data is a
  // further lazy fetch on top of that, owned by SeasonTabView itself).
  const [gauntletBracketShape, gauntletSeasonProgress, hasSchedule, scheduleGenerated, roster, formatRosterSize, knownMaps, initialLight, leaderboard, matchSummaries, surveyView, superlativesView, matchesFilter, statsVersion] = await Promise.all([
    linkedGauntlet ? getGauntletBracketShape(linkedGauntlet.id) : Promise.resolve([]),
    linkedGauntlet ? getGauntletSeasonProgress(linkedGauntlet.id) : Promise.resolve({ seeded: false, started: false }),
    isUpcoming && isAdmin ? hasSeasonScheduleDraft(seasonId) : Promise.resolve(false),
    isUpcoming && isAdmin ? isSeasonScheduleGenerated(seasonId) : Promise.resolve(false),
    isUpcoming ? getSeasonRoster(seasonId) : Promise.resolve([]),
    format ? getSeasonRoster(seasonId).then((r) => r.length) : Promise.resolve(0),
    isUpcoming && isAdmin ? getKnownMapNames() : Promise.resolve([]),
    initialView === 'gauntlet' && linkedGauntlet
      ? getGauntletSeasonLightView(linkedGauntlet.id, seasonNumber)
      : getRegularSeasonLightView(seasonId, seasonNumber),
    leaderboardPromise,
    matchSummariesPromise,
    getSeasonSurveyView(seasonId, currentPlayerId),
    getSeasonSuperlativesView(seasonId, currentPlayerId),
    getSeasonMatchesRealtimeFilter(linkedGauntlet ? [seasonId, linkedGauntlet.id] : [seasonId]),
    getStatsVersion(),
  ]);

  // A paired gauntlet season row can exist with no bracket shape yet (manual shell) and no seeded
  // matches, in which case it's indistinguishable from having no gauntlet at all — not worth a tab.
  const showGauntletTab = !!linkedGauntlet && (gauntletBracketShape.length > 0 || gauntletSeasonProgress.seeded);

  let initialLightData: { kind: 'regular'; data: RegularSeasonLightView } | { kind: 'gauntlet'; data: GauntletSeasonLightView } =
    initialView === 'gauntlet' && linkedGauntlet
      ? { kind: 'gauntlet', data: initialLight as GauntletSeasonLightView }
      : { kind: 'regular', data: initialLight as RegularSeasonLightView };
  // Rare fallback: a `?view=gauntlet` link landed on a season whose linked gauntlet turns out to
  // have no real content to show a tab for — fetch the regular view actually needed to render
  // instead. Never reached on a normal page load (only a stale/bogus `view` param takes this path).
  if (!showGauntletTab && initialLightData.kind === 'gauntlet') {
    initialLightData = { kind: 'regular', data: await getRegularSeasonLightView(seasonId, seasonNumber) };
  }

  const canPlanNextStage = format !== null && season.status === 'ACTIVE' && format.plannedWeeks.length < stageCount(format.settings);

  const feedbackTabs = [...buildSurveyTab(season.id, surveyView, isAdmin), ...buildSuperlativesTab(season.id, superlativesView, isAdmin)];

  const matchCount = matchSummaries.matches.length;
  // `matchSummaries.matches` is already sorted ascending by week/match number, so the last entry's
  // week_number is the max without a second pass over the array.
  const finalWeek = matchSummaries.matches.at(-1)?.week_number ?? null;
  const seasonJsonLd = buildSeasonJsonLd({
    seasonId: season.id,
    seasonTitle: seasonTitle(season.name),
    startDate: season.start_date,
    endDate: seasonEndDate(season.start_date, finalWeek),
    matches: matchSummaries.matches.map((m) => ({
      id: m.id,
      name: matchTitle({ seasonName: season.name, weekNumber: m.week_number, matchNumber: m.match_number, isGauntlet: false }),
      startDate: m.scheduled_at,
    })),
  });

  return (
    <div className="min-h-screen">
      <JsonLd data={seasonJsonLd} />
      <Topbar season={season} />
      {/* A reported result changes the standings and stats; nothing else on the hub follows the
          database live. */}
      {matchesFilter && <RefreshOnServerState table="matches" filter={matchesFilter} onlyPlayed />}
      <main className="max-w-[1080px] mx-auto px-6 pb-16">
        <div className="mt-8 mb-6">
          <div className="flex items-center gap-3">
            <SeasonStatusTag status={season.status} needsSignup={!roster.some((r) => r.player_id === currentPlayerId)} />
            <div className="font-display text-[36px] font-semibold leading-tight">
              {seasonTitle(season.name)}
            </div>
          </div>
          <div className="font-mono text-[12px] text-[var(--color-text-secondary)] mt-1.5">
            {leaderboard.length} players · {matchCount} matches · {matchSummaries.weekCount} weeks
          </div>
          <SeasonSetupDetails
            seasonId={season.id}
            seasonStatus={season.status}
            isAdmin={isAdmin}
            startDate={season.start_date}
            regular={{
              mapPool: season.map_pool,
              knownMaps,
              buyInAmount: season.buy_in_amount,
              buyInEditable: !scheduleGenerated,
            }}
          />
        </div>
        {isUpcoming && (
          <div className="mb-10 flex flex-col gap-3">
            <SeasonRosterPanel
              seasonId={season.id}
              roster={roster}
              allPlayers={Array.from(playersById.values()).map((p) => ({ id: p.id, name: p.name }))}
              isAdmin={isAdmin}
              currentPlayerId={currentPlayerId}
              buyInAmount={season.buy_in_amount}
            />
            {isAdmin && <SeasonScheduleEntryPoint seasonId={season.id} hasSchedule={hasSchedule} />}
          </div>
        )}
        {format && (
          <div className="mb-10 flex flex-col gap-3">
            <SeasonFormatSettingsForm seasonId={season.id} settings={format.settings} plannedWeeks={format.plannedWeeks} rosterSize={formatRosterSize} />
            {canPlanNextStage && <PlanNextStage seasonId={season.id} />}
          </div>
        )}
        <FeedbackBanner seasonId={season.id} survey={surveyView} superlatives={superlativesView} />
        <Suspense>
          <UrlStateProvider>
            {showGauntletTab && linkedGauntlet ? (
              <CombinedSeasonTabView
                leaderboard={leaderboard}
                seasonStartDate={season.start_date}
                seasonStatus={season.status}
                mapPool={season.map_pool}
                gauntletBracketShape={gauntletBracketShape}
                gauntletStatus={linkedGauntlet.status}
                gauntletStarted={gauntletSeasonProgress.started}
                currentPlayerId={currentPlayerId}
                isAdmin={isAdmin}
                regularSeasonId={season.id}
                gauntletSeasonId={linkedGauntlet.id}
                regularVetoFormat={seasonVetoFormat(season)}
                gauntletVetoFormat={seasonVetoFormat(linkedGauntlet)}
                seasonNumber={seasonNumber}
                initialView={initialView}
                initialLightData={initialLightData}
                statsVersion={statsVersion}
                feedbackTabs={feedbackTabs}
              />
            ) : initialLightData.kind === 'regular' ? (
              <SeasonFeedbackTabs feedbackTabs={feedbackTabs}>
                <SeasonTabView
                  kind="regular"
                  vetoFormat={seasonVetoFormat(season)}
                  seasonId={season.id}
                  leaderboard={leaderboard}
                  schedule={initialLightData.data.schedule}
                  seasonStartDate={season.start_date}
                  seasonStatus={season.status}
                  mapPool={season.map_pool}
                  currentPlayerId={currentPlayerId}
                  h2hData={initialLightData.data.h2hData}
                  ehogRatings={initialLightData.data.ehogRatings}
                  hasAdvancedStats={initialLightData.data.hasAdvancedStats}
                  statsVersion={statsVersion}
                />
              </SeasonFeedbackTabs>
            ) : (
              // Unreachable: `showGauntletTab` false guarantees `initialLightData.kind === 'regular'`
              // — either there was never a gauntlet-kind fetch to begin with, or the fallback above
              // already replaced it with one. The `kind === 'regular'` check above (rather than an
              // assertion) gives real type narrowing for the branch instead of asserting it per-field.
              null
            )}
          </UrlStateProvider>
        </Suspense>
      </main>
    </div>
  );
}
