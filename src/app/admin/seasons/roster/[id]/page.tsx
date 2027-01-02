import { notFound, redirect } from 'next/navigation';
import { getServerSession } from 'next-auth';
import { TopbarShell } from '@/components/TopbarShell';
import { SeasonRosterPanel } from '@/components/SeasonRosterPanel';
import { authOptions } from '@/lib/authOptions';
import { getPlayersById, getSeason, getSeasonRoster, hasSeasonScheduleDraft, isSeasonOver } from '@/lib/queries';
import { isPreGame, parseRouteId, seasonTitle } from '@/lib/util';

export const metadata = {
  title: 'Roster Editor',
  description: 'Add and remove a season’s players.',
};

// Admin gate lives in this route group's layout.tsx — the session here only names the viewer, whose
// own place on the roster has its own button.
export default async function SeasonRosterEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) notFound();

  const [season, session, roster, playersById, hasDraft] = await Promise.all([
    getSeason(seasonId),
    getServerSession(authOptions),
    getSeasonRoster(seasonId),
    getPlayersById(),
    hasSeasonScheduleDraft(seasonId),
  ]);
  if (!season) notFound();
  // A finished season's roster is fixed.
  if (isSeasonOver(season)) redirect(`/seasons/${seasonId}`);

  return (
    <div className="min-h-screen">
      <TopbarShell
        crumbs={[
          { label: 'DGLS', href: '/' },
          { label: 'Admin', href: '/admin' },
          { label: seasonTitle(season.name), href: `/seasons/${seasonId}` },
          { label: 'Roster' },
        ]}
      />
      <main className="max-w-[900px] mx-auto px-6 pb-16">
        <div className="mt-8 mb-8 font-display text-[28px] font-semibold leading-tight">Roster Editor</div>
        <SeasonRosterPanel
          seasonId={seasonId}
          roster={roster}
          allPlayers={Array.from(playersById.values()).map((p) => ({ id: p.id, name: p.name }))}
          isAdmin
          currentPlayerId={session?.user?.playerId ?? null}
          buyInAmount={season.buy_in_amount}
          locked={season.regular.status === 'LOCKED'}
          scheduled={season.schedule_confirmed}
          live={!isPreGame(season.regular.status)}
          hasSchedule={season.schedule_confirmed || hasDraft}
        />
      </main>
    </div>
  );
}
