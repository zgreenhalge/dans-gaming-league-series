import { cache } from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import type { Metadata } from 'next';
import { TopbarShell } from '@/components/TopbarShell';
import { StageHeader } from '@/components/StageHeader';
import { StageNavStrip } from '@/components/StageNavStrip';
import { GroupPanel } from '@/components/GroupPanel';
import EmptyState from '@/components/EmptyState';
import { RefreshOnServerState } from '@/components/RefreshOnServerState';
import { getSeasonMatchesRealtimeFilter, getSeedNames, resolveRoundPage } from '@/lib/queries';
import { authOptions } from '@/lib/authOptions';
import { buildCrumbs, regularSeasonLink, roundHref, stageHeading } from '@/lib/crumbs';
import { describeMatchups, roundTitle } from '@/lib/seo/stage-meta';
import { parseRouteId } from '@/lib/util';
import { SEASON_ID_ALIASES } from '@/lib/season-id-aliases';

type Params = { id: string; round: string };

/** Resolves the URL to its gauntlet round. A round is identified by its number within the gauntlet,
 *  so it has a page as soon as the bracket does — scheduled or not. An aliased season id in the path
 *  redirects to the round's page under the season it names. */
const loadRound = cache(async (idParam: string, roundParam: string) => {
  const seasonId = parseRouteId(idParam);
  const roundNumber = parseRouteId(roundParam);
  if (seasonId === null || roundNumber === null) notFound();
  const found = await resolveRoundPage(seasonId, roundNumber);
  if (!found) {
    const alias = SEASON_ID_ALIASES[seasonId];
    if (alias !== undefined) permanentRedirect(roundHref(alias, roundNumber));
    notFound();
  }
  const [seedNames, matchesFilter] = await Promise.all([
    found.view.groups.some((g) => g.matches.length === 0) ? getSeedNames(found.season.id) : undefined,
    getSeasonMatchesRealtimeFilter(found.season.id, 'playoffs'),
  ]);
  return { season: found.season, data: found.data, view: found.view, seedNames, matchesFilter };
});

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { id, round } = await params;
  const { season, view } = await loadRound(id, round);
  const title = roundTitle(season.name, view.roundNumber);
  const matchups = describeMatchups(view.groups.flatMap((g) => g.matches));
  const description = matchups ? `${title} — ${matchups}` : `${title} — groups and results in DGLS.`;
  return {
    title,
    description,
    alternates: { canonical: roundHref(season.id, view.roundNumber) },
    openGraph: { title: `DGLS · ${title}`, description },
    twitter: { card: 'summary_large_image', title: `DGLS · ${title}`, description },
  };
}

export default async function RoundPage({ params }: { params: Promise<Params> }) {
  const { id, round } = await params;
  const [{ season, data, view, seedNames, matchesFilter }, session] = await Promise.all([loadRound(id, round), getServerSession(authOptions)]);
  const currentPlayerId = session?.user?.playerId ?? null;

  const trail = { season, gauntlet: true, round: view.roundNumber };

  return (
    <div className="min-h-screen">
      <TopbarShell crumbs={buildCrumbs(trail)} />
      {/* A result anywhere in the gauntlet can fill this round's groups, so the page follows every
          gauntlet match, and its pods for a group scheduled into a round's new week. */}
      {matchesFilter && <RefreshOnServerState table="matches" filter={matchesFilter} />}
      <RefreshOnServerState table="gauntlet_pods" filter={`season_id=eq.${season.id}`} />
      <main className="max-w-[1080px] mx-auto px-6 pb-16">
        <StageHeader heading={stageHeading(trail)} status={view.status} details={[view.isFinal && 'Final round']} />
        <div className="mb-6">
          <StageNavStrip items={view.nav} label="Rounds" meta={regularSeasonLink(season.id)} />
        </div>
        {view.groups.length > 0 ? (
          view.groups.map((g, i) => (
            <GroupPanel
              key={g.pod?.id ?? `solo-${i}`}
              group={g}
              hubSeasonId={season.id}
              bracketShape={data.bracketShape}
              seedNames={seedNames}
              currentPlayerId={currentPlayerId}
            />
          ))
        ) : (
          <EmptyState message="No groups in this round yet." size="lg" />
        )}
      </main>
    </div>
  );
}
