import { Suspense } from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import type { Metadata } from 'next';
import { TopbarShell } from '@/components/TopbarShell';
import { buildCrumbs, gauntletHref, gauntletScheduleHref } from '@/lib/crumbs';
import {
  getSeason,
  getSeasonLeaderboard,
  getSeasonMatchSummaries,
  getSeasonRoster,
  hasSeasonSchedule,
  getSeasonPlayerCount,
  getKnownMapNames,
  getPlayersById,
  hasSeasonScheduleDraft,
  isSeasonScheduleGenerated,
  getGauntletBracketShape,
  getGauntletSeasonProgress,
  getRegularSeasonLightView,
  getGauntletSeasonLightView,
  getSeasonSurveyView,
  getSeasonSuperlativesView,
  getSeasonMatchesRealtimeFilter,
  getStatsVersion,
  getSeasonRecap,
  isSeasonOver,
  type RegularSeasonLightView,
  type GauntletSeasonLightView,
} from '@/lib/queries';
import { StatusPill } from '@/components/StatusPill';
import SeasonTabView from '@/components/SeasonTabView';
import CombinedSeasonTabView from '@/components/CombinedSeasonTabView';
import { UrlStateProvider } from '@/components/UrlStateProvider';
import type { Season } from '@/lib/types';
import { SEASON_ID_ALIASES } from '@/lib/season-id-aliases';
import { SeasonSetupDetails } from '@/components/SeasonSetupDetails';
import { UpcomingSeasonTag } from '@/components/UpcomingSeasonTag';
import { SeasonRosterPanel } from '@/components/SeasonRosterPanel';
import { SeasonScheduleEntryPoint } from '@/components/SeasonScheduleEntryPoint';
import { PlanNextStage } from '@/components/PlanNextStage';
import { SeasonFormatSettingsForm } from '@/components/SeasonFormatSettingsForm';
import { FeedbackBanner } from '@/components/FeedbackBanner';
import { SeasonFeedbackTabs } from '@/components/SeasonFeedbackTabs';
import { buildRecapTab, buildSurveyTab, buildSuperlativesTab } from '@/components/feedbackTabs';
import { authOptions } from '@/lib/authOptions';
import { stageCount, storedFormat } from '@/lib/season-format';
import { seasonTitle, weekWindow, matchTitle, extractSeasonNumber, parseRouteId, needsSignup, isPreGame, seasonStage, type SeasonStage } from '@/lib/util';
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
  const stage = seasonStage(season);
  const statusLabel = stage === 'regular' || stage === 'gauntlet' ? ' · Live' : isPreGame(season.regular.status) ? ' · Soon' : '';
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

/** The last calendar day of a season's final week/round, derived from its week-numbering scheme. */
function seasonEndDate(startDate: string | null, finalWeekNumber: number | null): string | null {
  if (finalWeekNumber == null) return null;
  const window = weekWindow(startDate, finalWeekNumber);
  return window ? window.end.toISOString().slice(0, 10) : null;
}

function Topbar({ season }: { season: Season }) {
  return <TopbarShell crumbs={buildCrumbs({ season })} />;
}

function SeasonStatusTag({ stage, needsSignup }: { stage: SeasonStage; needsSignup: boolean }) {
  switch (stage) {
    case 'signups-open':
    case 'signups-locked':
      return <UpcomingSeasonTag needsSignup={needsSignup} />;
    case 'regular':
    case 'gauntlet':
      return <StatusPill variant="live">Live</StatusPill>;
    case 'awaiting-seeding':
      return <StatusPill variant="amber">Awaiting seeding</StatusPill>;
    case 'awaiting-gauntlet':
      return <StatusPill variant="amber">Gauntlet next</StatusPill>;
    case 'complete':
      return null;
  }
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default async function SeasonPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ view?: string; tab?: string }>;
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
  const [season, session, playersById] = await Promise.all([
    getSeason(seasonId),
    getServerSession(authOptions),
    getPlayersById(),
  ]);
  if (!season) {
    const alias = SEASON_ID_ALIASES[seasonId];
    // An aliased id names a gauntlet, so it lands on that tab.
    if (alias !== undefined) {
      const { tab } = await searchParams;
      permanentRedirect(tab === 'schedule' ? gauntletScheduleHref(alias) : gauntletHref(alias));
    }
    notFound();
  }

  const currentPlayerId = session?.user?.playerId ?? null;

  // `leaderboard` and `matchSummaries` are both light (the latter deliberately so — see
  // getSeasonMatchSummaries()'s own doc comment) and needed regardless of which tab ends up showing,
  // but nothing before the big Promise.all below depends on their *values*. Started here (not awaited
  // yet) so they run alongside everything below instead of gating it: awaiting them together with
  // `playersById` would make the light-view wave below wait on whichever happens to be slowest, for
  // no reason.
  const leaderboardPromise = getSeasonLeaderboard(seasonId);
  const matchSummariesPromise = getSeasonMatchSummaries(seasonId);
  // Marks both promises "handled" immediately, before the `await` below gives Node a chance to flag
  // an in-flight rejection as unhandled (and crash the process under Node's default
  // --unhandled-rejections=throw) — the real error, if any, still surfaces normally when these are
  // awaited for real in the Promise.all further down; a `.catch()` here doesn't consume it there,
  // since a promise can have more than one handler attached.
  leaderboardPromise.catch(() => {});
  matchSummariesPromise.catch(() => {});

  const { regular, playoffs } = season;
  const isAdmin = currentPlayerId != null ? !!playersById.get(currentPlayerId)?.is_admin : false;
  const preGame = isPreGame(regular.status);
  const scheduled = preGame ? await hasSeasonSchedule(seasonId) : true;
  // The season is still being set up: no game played and no schedule confirmed.
  const isUpcoming = preGame && !scheduled;
  // Everyone sees the roster during setup; admins also see it until the first match is played.
  const showRoster = isUpcoming || (isAdmin && preGame);
  // An admin of a season planned from stored format settings can change them and plan the next stage
  // while stages remain.
  const format = isAdmin && regular.status !== 'ARCHIVED' ? storedFormat(regular) : null;
  const seasonNumber = extractSeasonNumber(season.name);

  // The gauntlet's light cross-link data (bracket shape, seeded/started) plus this page's
  // other light reads, all independent of each other — together with the light view for whichever
  // tab `initialView` names (the other tab's light view is fetched lazily, client-side, once it's
  // actually opened — see CombinedSeasonTabView; either tab's own Stats/Advanced Stats data is a
  // further lazy fetch on top of that, owned by SeasonTabView itself).
  const [gauntletBracketShape, gauntletSeasonProgress, hasSchedule, scheduleGenerated, roster, formatRosterSize, knownMaps, initialLight, leaderboard, matchSummaries, surveyView, superlativesView, matchesFilter, statsVersion, recap] = await Promise.all([
    playoffs ? getGauntletBracketShape(seasonId) : Promise.resolve([]),
    playoffs ? getGauntletSeasonProgress(seasonId) : Promise.resolve({ seeded: false, started: false }),
    isUpcoming && isAdmin ? hasSeasonScheduleDraft(seasonId) : Promise.resolve(false),
    isUpcoming && isAdmin ? isSeasonScheduleGenerated(seasonId) : Promise.resolve(false),
    showRoster ? getSeasonRoster(seasonId) : [],
    format ? getSeasonRoster(seasonId).then((r) => r.length) : Promise.resolve(0),
    isUpcoming && isAdmin ? getKnownMapNames() : Promise.resolve([]),
    initialView === 'gauntlet' && playoffs
      ? getGauntletSeasonLightView(seasonId, seasonNumber)
      : getRegularSeasonLightView(seasonId, seasonNumber),
    leaderboardPromise,
    matchSummariesPromise,
    getSeasonSurveyView(seasonId, currentPlayerId),
    getSeasonSuperlativesView(seasonId, currentPlayerId),
    getSeasonMatchesRealtimeFilter(seasonId),
    getStatsVersion(),
    // Read only once the season is over.
    isSeasonOver(season) ? getSeasonRecap(season) : Promise.resolve(null),
  ]);

  // A playoffs phase can exist with no bracket shape yet (manual shell) and no seeded matches, in
  // which case it's indistinguishable from having no gauntlet at all — not worth a tab.
  const showGauntletTab = !!playoffs && (gauntletBracketShape.length > 0 || gauntletSeasonProgress.seeded);

  let initialLightData: { kind: 'regular'; data: RegularSeasonLightView } | { kind: 'gauntlet'; data: GauntletSeasonLightView } =
    initialView === 'gauntlet' && playoffs
      ? { kind: 'gauntlet', data: initialLight as GauntletSeasonLightView }
      : { kind: 'regular', data: initialLight as RegularSeasonLightView };
  // Rare fallback: a `?view=gauntlet` link landed on a season whose gauntlet turns out to
  // have no real content to show a tab for — fetch the regular view actually needed to render
  // instead. Never reached on a normal page load (only a stale/bogus `view` param takes this path).
  if (!showGauntletTab && initialLightData.kind === 'gauntlet') {
    initialLightData = { kind: 'regular', data: await getRegularSeasonLightView(seasonId, seasonNumber) };
  }

  const canPlanNextStage = format !== null && scheduled && format.plannedWeeks.length < stageCount(format.settings);

  const feedbackTabs = [...buildRecapTab(recap, superlativesView), ...buildSurveyTab(season.id, surveyView, isAdmin), ...buildSuperlativesTab(season.id, superlativesView, isAdmin)];

  const matchCount = matchSummaries.matches.length;
  const playerCount = await getSeasonPlayerCount(seasonId, leaderboard);
  // `matchSummaries.matches` is already sorted ascending by week/match number, so the last entry's
  // week_number is the max without a second pass over the array.
  const finalWeek = matchSummaries.matches.at(-1)?.week_number ?? null;
  const seasonJsonLd = buildSeasonJsonLd({
    seasonId: season.id,
    seasonTitle: seasonTitle(season.name),
    startDate: regular.start_date,
    endDate: seasonEndDate(regular.start_date, finalWeek),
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
            <SeasonStatusTag stage={seasonStage(season)} needsSignup={needsSignup(season, roster.some((r) => r.player_id === currentPlayerId))} />
            <div className="font-display text-[36px] font-semibold leading-tight">
              {seasonTitle(season.name)}
            </div>
          </div>
          <div className="font-mono text-[12px] text-[var(--color-text-secondary)] mt-1.5">
            {playerCount} players · {matchCount} matches · {matchSummaries.weekCount} weeks
          </div>
          <SeasonSetupDetails
            seasonId={season.id}
            setupOpen={isUpcoming}
            isAdmin={isAdmin}
            startDate={regular.start_date}
            regular={{
              mapPool: season.map_pool,
              knownMaps,
              buyInAmount: season.buy_in_amount,
              buyInEditable: !scheduleGenerated,
            }}
          />
        </div>
        {showRoster && (
          <div className="mb-10 flex flex-col gap-3">
            <SeasonRosterPanel
              seasonId={season.id}
              roster={roster}
              allPlayers={Array.from(playersById.values()).map((p) => ({ id: p.id, name: p.name }))}
              isAdmin={isAdmin}
              currentPlayerId={currentPlayerId}
              buyInAmount={season.buy_in_amount}
              locked={regular.status === 'LOCKED'}
              scheduled={scheduled}
            />
            {isUpcoming && isAdmin && <SeasonScheduleEntryPoint seasonId={season.id} hasSchedule={hasSchedule} />}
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
            {showGauntletTab && playoffs ? (
              <CombinedSeasonTabView
                leaderboard={leaderboard}
                seasonStartDate={regular.start_date}
                seasonStatus={regular.status}
                mapPool={season.map_pool}
                gauntletBracketShape={gauntletBracketShape}
                gauntletStatus={playoffs.status}
                vetoFormat={regular.veto_format}
                gauntletVetoFormat={playoffs.veto_format}
                gauntletStarted={gauntletSeasonProgress.started}
                currentPlayerId={currentPlayerId}
                isAdmin={isAdmin}
                seasonId={season.id}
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
                  seasonId={season.id}
                  leaderboard={leaderboard}
                  schedule={initialLightData.data.schedule}
                  seasonStartDate={regular.start_date}
                  seasonStatus={regular.status}
                  vetoFormat={regular.veto_format}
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
