import { sessionPlayerId } from '@/lib/session';
import { TopbarShell } from '@/components/TopbarShell';
import { AdminConsole } from '@/components/AdminConsole';
import {
  getBackgroundJobs,
  getOpsErrors,
  getOpsErrorHistory,
  getAdminMatches,
  getAdminPlayers,
  getMapsForWorkshopPicker,
  getSeasons,
  getGauntletSeasonProgress,
  getSeasonLeaderboard,
} from '@/lib/queries';
import { getActiveServerMatch } from '@/lib/dathost-lifecycle';
import { listConfigSets } from '@/lib/dathost-config';
import { getAdminClient } from '@/lib/supabase-admin';
import { buildRegularToGauntletMap, nextRegularSeasonName } from '@/lib/util';
import { storedPlayoffsPhase } from '@/lib/playoffs-format';
import { loadPanel, mapPanel, type PanelData } from '@/lib/panel-load';
import type { OpsErrorItem } from '@/components/OpsErrorList';
import type { GauntletRow } from '@/components/GauntletLifecycleList';

export const metadata = {
  title: 'Admin',
  description: 'DGLS admin console — activity, jobs, and management in one view.',
};

// Live operational surface — don't cache.
export const dynamic = 'force-dynamic';

/** The Season panel's data: season lifecycle + gauntlet pairing, plus the season-scoped ops errors,
 *  which are their own `PanelData` so a failed ops-errors read leaves the seasons rendering. */
async function loadSeasonPanel(opsErrorsPanel: Promise<PanelData<OpsErrorItem[]>>) {
  const seasons = await getSeasons();
  // Season lifecycle + gauntlet pairing — same derivation the old /admin/seasons/gauntlet page used.
  const regularSeasons = seasons.filter((s) => !s.is_gauntlet);
  const gauntletSeasons = seasons.filter((s) => s.is_gauntlet);
  const paired = buildRegularToGauntletMap(regularSeasons, gauntletSeasons);
  const gauntletById = new Map(gauntletSeasons.map((g) => [g.id, g]));
  const seasonOpsErrors = mapPanel(await opsErrorsPanel, 'season ops errors', (errors) =>
    errors.filter((e) => e.entityType === 'season'),
  );
  // A paired gauntlet stays "in progress" for the admin console until it archives — a regular season
  // itself archives the moment its last match is played, typically before its gauntlet has even
  // started, so gating this on the regular season's own status would strand its build/seed/reset and
  // pod-thread controls right when they're needed.
  const gauntletsInProgress: GauntletRow[] = await Promise.all(
    regularSeasons
      .filter((s) => {
        const gauntletId = paired.get(s.id);
        return gauntletId !== undefined && gauntletById.get(gauntletId)?.status !== 'ARCHIVED';
      })
      .map(async (s) => {
        const gauntletId = paired.get(s.id)!;
        const gauntlet = gauntletById.get(gauntletId);
        const [{ seeded, started }, leaderboard] = await Promise.all([
          getGauntletSeasonProgress(gauntletId),
          getSeasonLeaderboard(s.id),
        ]);
        return {
          regularSeasonId: s.id,
          regularSeasonName: s.name,
          gauntletSeasonId: gauntletId,
          gauntletName: gauntlet?.name ?? `Season ${gauntletId} Gauntlet`,
          seeded,
          started,
          rosterSize: leaderboard.length,
          phase: gauntlet ? storedPlayoffsPhase(gauntlet) : null,
        };
      }),
  );

  // Next season's default name — shown on the "+ New Season" link, which now points at its own page
  // (/admin/seasons/new) rather than an inline form; the create flow's own map-pool derivation lives
  // there.
  const nextSeasonName = nextRegularSeasonName(seasons);

  // One row per regular season, carrying its paired gauntlet's status; a gauntlet with no paired
  // regular season keeps its own row.
  const pairedGauntletIds = new Set(paired.values());
  const allSeasons = seasons
    .filter((s) => !pairedGauntletIds.has(s.id))
    .sort((a, b) => b.id - a.id)
    .map((s) => {
      const gauntletId = paired.get(s.id);
      const gauntlet = gauntletId === undefined ? undefined : gauntletById.get(gauntletId);
      return {
        id: s.id,
        name: s.name,
        status: s.status,
        isGauntlet: s.is_gauntlet,
        gauntletStatus: gauntlet?.status ?? null,
      };
    });

  return { allSeasons, gauntletsInProgress, seasonOpsErrors, nextSeasonName };
}

/**
 * Unified admin console (issue #262). One page, replacing the seven separate admin routes: a
 * standalone Server panel, an Activity feed (background jobs + ops errors), and Manage
 * (Match/Player/Season). This server component only gates access and fetches — `AdminConsole` owns
 * all the interactive composition, reusing the same panels/forms the old routes used unmodified.
 */
export default async function AdminPage() {
  // Admin gate lives in this route group's layout.tsx (#336) — sessionPlayerId() trusts that
  // guarantee instead of re-deriving and re-checking it.
  const selfId = await sessionPlayerId();

  const adminClient = getAdminClient();
  // Each panel's reads are isolated by `loadPanel()`: a failed read renders as an inline error in
  // its own panel while the rest of the console stays usable. The ops-errors read feeds both the
  // Activity feed and the Season panel, so it runs once and both use the same `PanelData`.
  const opsErrorsPanel = loadPanel('ops errors', getOpsErrors);
  const [serverActive, serverPickers, jobs, opsErrors, opsErrorHistory, matches, players, season] = await Promise.all([
    loadPanel('the server status', () => getActiveServerMatch(adminClient)),
    loadPanel('the config-set and map pickers', async () => {
      const [configSets, maps] = await Promise.all([listConfigSets(adminClient), getMapsForWorkshopPicker()]);
      return { configSets, maps };
    }),
    loadPanel('background jobs', getBackgroundJobs),
    opsErrorsPanel,
    loadPanel('failure history', getOpsErrorHistory),
    loadPanel('matches', getAdminMatches),
    loadPanel('players', getAdminPlayers),
    loadPanel('seasons', () => loadSeasonPanel(opsErrorsPanel)),
  ]);

  return (
    <div className="min-h-screen">
      <TopbarShell crumbs={[{ label: 'DGLS', href: '/' }, { label: 'Admin' }]} />
      <main className="max-w-[1200px] mx-auto px-6 pb-16">
        <div className="mt-8 mb-6">
          <div className="font-display text-[28px] font-semibold leading-tight">Admin</div>
        </div>

        <AdminConsole
          jobs={jobs}
          opsErrors={opsErrors}
          opsErrorHistory={opsErrorHistory}
          matches={matches}
          players={players}
          selfId={selfId}
          serverActive={serverActive}
          serverPickers={serverPickers}
          season={season}
        />
      </main>
    </div>
  );
}
