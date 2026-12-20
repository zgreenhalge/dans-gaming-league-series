import { notFound } from 'next/navigation';
import { TopbarShell } from '@/components/TopbarShell';
import { GauntletPodEditor } from '@/components/GauntletPodEditor';
import { getSeason, getSeasonLeaderboard, getLinkedGauntlet, getGauntletBracketShape } from '@/lib/queries';
import { parseRouteId } from '@/lib/util';
import { buildPlayoffsBracket, defaultPlayoffsSettings } from '@/lib/playoffs-format';
import { fromPersistedShape, fromGeneratedPlan, emptyDraftPod, isBracketSeeded, type DraftPod } from '@/lib/gauntlet-draft';

export const metadata = {
  title: 'Gauntlet Bracket Editor',
  description: 'Hand-build a gauntlet bracket, every round at once.',
};

// Admin gate lives in this route group's layout.tsx (#336) — this page doesn't need the session
// itself.
export default async function ManualGauntletPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const regularSeasonId = parseRouteId(id);
  if (regularSeasonId === null) notFound();

  // getSeasonLeaderboard() depends only on regularSeasonId, not on getSeason()'s result, so it
  // runs alongside it instead of waiting for it. getLinkedGauntlet() genuinely needs
  // regularSeason.name, so it still has to wait.
  const [regularSeason, leaderboard] = await Promise.all([
    getSeason(regularSeasonId),
    getSeasonLeaderboard(regularSeasonId),
  ]);
  if (!regularSeason || regularSeason.is_gauntlet) notFound();

  const gauntletSeason = await getLinkedGauntlet(regularSeason.name);
  const players = leaderboard.map((r) => ({ id: r.player_id, name: r.player_name }));

  // Loading the initial draft: an already-persisted shape (generated or locked in here) always wins;
  // otherwise the standard gauntlet for the field (`defaultPlayoffsSettings()`), or — for a field
  // outside its supported range — a single empty round with one empty pod. A seeded shape opens in
  // repair mode.
  let initialDraft: DraftPod[];
  let seeded = false;
  if (gauntletSeason) {
    const shape = await getGauntletBracketShape(gauntletSeason.id);
    initialDraft = fromPersistedShape(shape);
    seeded = isBracketSeeded(shape);
  } else {
    const settings = defaultPlayoffsSettings(players.length);
    initialDraft = settings ? fromGeneratedPlan(buildPlayoffsBracket(players.length, settings)) : [emptyDraftPod('1:0', 1, 0)];
  }

  return (
    <div className="min-h-screen">
      <TopbarShell
        crumbs={[
          { label: 'DGLS', href: '/' },
          { label: 'Admin', href: '/admin' },
          { label: 'Manage Gauntlet', href: '/admin/seasons/gauntlet' },
          { label: 'Bracket Editor' },
        ]}
      />
      <main className="max-w-[900px] mx-auto px-6 pb-16">
        <div className="mt-8 mb-8">
          <div className="font-display text-[28px] font-semibold leading-tight">Gauntlet Bracket Editor</div>
          <div className="font-mono text-[12px] text-[var(--color-text-secondary)] mt-2">
            {seeded ? (
              <>
                {regularSeason.name} — this bracket is seeded. Pods with matches are locked; a repair
                changes the rest in place, and needs a confirmation.
              </>
            ) : (
              <>
                {regularSeason.name} — design every round, then lock the whole bracket in at once. The
                top seeds you place qualify, and the bracket is seeded from the final standings when the
                regular season ends. Nothing is saved until you review and lock it in.
              </>
            )}
          </div>
        </div>
        <GauntletPodEditor
          // Remounts (discarding client-side edit state) whenever the persisted shape actually
          // changes underneath it — e.g. right after this same editor's own save, via
          // `router.refresh()`. A plain prop change wouldn't reset `useState(initialPods)`.
          key={initialDraft.map((p) => p.key).join(',')}
          regularSeasonId={regularSeasonId}
          players={players}
          initialPods={initialDraft}
          mode={seeded ? 'repair' : 'lock-in'}
        />
      </main>
    </div>
  );
}
