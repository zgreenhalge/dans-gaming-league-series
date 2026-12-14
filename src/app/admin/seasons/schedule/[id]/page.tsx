import { notFound } from 'next/navigation';
import { TopbarShell } from '@/components/TopbarShell';
import { SeasonScheduleDraftEditor } from '@/components/SeasonScheduleDraftEditor';
import { getSeason, getSeasonRoster, getSeasonScheduleDraft, toDraftScheduleWeeks } from '@/lib/queries';
import { DEFAULT_COMPLETENESS_REQUIREMENT } from '@/lib/season-schedule-validation';
import { parseRouteId, seasonTitle } from '@/lib/util';

export const metadata = {
  title: 'Schedule Editor',
  description: 'Generate or hand-edit a regular season’s schedule.',
};

// Admin gate lives in this route group's layout.tsx (#336) — this page doesn't need the session
// itself.
export default async function SeasonScheduleEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const seasonId = parseRouteId(id);
  if (seasonId === null) notFound();

  // getSeasonRoster()/getSeasonScheduleDraft() depend only on seasonId, not on getSeason()'s
  // result — the `notFound()` check below is all that needs `season` — so all three run together.
  const [season, roster, draft] = await Promise.all([
    getSeason(seasonId),
    getSeasonRoster(seasonId),
    getSeasonScheduleDraft(seasonId),
  ]);
  if (!season || season.is_gauntlet) notFound();
  const players = roster.map((r) => ({ id: r.player_id, name: r.player_name }));
  const initialWeeks = toDraftScheduleWeeks(draft);

  return (
    <div className="min-h-screen">
      <TopbarShell
        crumbs={[
          { label: 'DGLS', href: '/' },
          { label: 'Admin', href: '/admin' },
          { label: seasonTitle(season.name), href: `/seasons/${seasonId}` },
          { label: 'Schedule' },
        ]}
      />
      <main className="max-w-[900px] mx-auto px-6 pb-16">
        <div className="mt-8 mb-8">
          <div className="font-display text-[28px] font-semibold leading-tight">Schedule Editor</div>
          <div className="font-mono text-[12px] text-[var(--color-text-secondary)] mt-2">
            {seasonTitle(season.name)} — generate a schedule from the current roster, then hand-edit
            any match before confirming. Confirming requires the coverage chosen below; nothing
            here touches the real schedule until then.
          </div>
        </div>
        <SeasonScheduleDraftEditor
          // Remounts (discarding client-side edit state) whenever the persisted draft actually
          // changes underneath it — e.g. right after this same editor's own generate/save, via
          // router.refresh(). A plain prop change wouldn't reset useState(initialWeeks).
          key={initialWeeks.map((w) => `${w.week_number}:${w.bye_player_id}:${w.matches.map((m) => `${m.match_number}-${m.shirts.join(',')}-${m.skins.join(',')}`).join('|')}`).join(';')}
          seasonId={seasonId}
          players={players}
          initialWeeks={initialWeeks}
          initialRequirement={season.schedule_requirement ?? DEFAULT_COMPLETENESS_REQUIREMENT}
        />
      </main>
    </div>
  );
}
