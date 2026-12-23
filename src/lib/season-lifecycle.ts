/**
 * Season phase status transitions and their gauntlet side effects. UPCOMING -> ACTIVE (`activateSeason`) fires automatically the moment a season's schedule is
 * confirmed (`POST /api/seasons/[id]/schedule/confirm`, via `activateSeasonBestEffort`) — confirming
 * is already the point of no return for the roster/schedule, so there's nothing left for a separate
 * manual step to gate. `useActivateSeason()` (the season page's Mark active…, and
 * `MarkSeasonActiveButton` in the admin console) is a manual fallback for the rare case where the
 * auto-trigger's own status write fails; every other transition is automatic,
 * detected from the score route:
 *   - The regular phase goes ACTIVE -> ARCHIVED once every match in it has been played
 *     (`checkSeasonCompletion`), which also best-effort seeds the season's gauntlet. `@Participants`
 *     stays granted to the roster at this point — a gauntlet outlives the regular phase's archival,
 *     so the role revoke is deferred to the gauntlet's own completion (see below) unless there's no
 *     gauntlet to defer to.
 *   - The playoffs phase goes -> ARCHIVED once every match in it has been played *and* its Final pod
 *     is specifically decided (`checkGauntletCompletion`), which also archives the regular phase
 *     if it isn't already (a gauntlet repaired in the pod editor can still be going after the regular
 *     season archived), then best-effort revokes `@Participants` from the season's roster.
 * All side effects are best-effort: a failure here never blocks the status transition that
 * triggered it. Every failure (or roster-drift outcome that needs admin attention) is recorded via
 * `recordOpsError()` (`src/lib/ops-errors.ts`, entity type `season`, operation
 * `season_complete`/`gauntlet_build`/`gauntlet_seed`/`gauntlet_archive`/`discord_role_sync`) —
 * cleared automatically the next time that same operation succeeds, whether that's another
 * auto-trigger or a manual retry from the admin UI (`tryBuildGauntletShape` and `trySeedGauntlet`
 * clear it themselves on success; `checkGauntletCompletion` clears `gauntlet_archive` on success;
 * `deleteGauntlet` clears `gauntlet_build`/`gauntlet_seed` on reset).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { tryBuildGauntletShape, trySeedGauntlet, seedDriftMessage, isGauntletBracketDecided } from './gauntlet-engine';
import { getSeasonParticipants, isSeasonFullyPlayed } from './queries';
import type { PhaseName } from './types';
import { recordOpsError, clearOpsError } from './ops-errors';
import { grantParticipantRoleToRoster, revokeParticipantRoleFromRoster, type RosterRoleEntry } from './discord-roles';

export interface ActivateSeasonResult {
  gauntletBuilt: boolean;
  /** Why the gauntlet wasn't built, when `gauntletBuilt` is false — surfaced by the PATCH route so
   * the admin sees it in the UI at the moment of the click, not just in server logs. */
  gauntletBuildError: string | null;
}

/** Shared shape behind the `@Participants` grant/revoke passes in `activateSeason()` and
 * `checkSeasonCompletion()` below — fetch the roster, hand it to whichever roster-wide sync
 * function the caller needs, and record (never throw) if the roster fetch itself fails. `sync`
 * (grant/revoke to the roster) never throws on its own — each per-player Discord API failure inside
 * it is already recorded to `ops_errors` at the player level (`discord-roles.ts`) — so the only
 * failure this can catch is `getSeasonParticipants()` itself, surfaced here at the season level so a
 * transient DB hiccup on this best-effort step is visible in the admin console instead of only a
 * Vercel function log, without ever blocking the season transition it rides along with. */
async function syncParticipantRoleForRoster(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  label: string,
  sync: (supabaseAdmin: SupabaseClient, roster: RosterRoleEntry[]) => Promise<void>,
): Promise<void> {
  try {
    const roster = await getSeasonParticipants(seasonId);
    await sync(supabaseAdmin, roster);
    await clearOpsError(supabaseAdmin, 'season', seasonId, 'discord_role_sync');
  } catch (err) {
    console.error(`@Participants ${label}(season ${seasonId}) failed:`, err);
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'discord_role_sync', `@Participants ${label} failed: ${(err as Error).message}`);
  }
}

function setPhaseStatus(supabaseAdmin: SupabaseClient, seasonId: number, phase: PhaseName, status: 'ACTIVE' | 'ARCHIVED') {
  return supabaseAdmin.from('season_phases').update({ status }).eq('season_id', seasonId).eq('phase', phase);
}

/** A season's phase statuses, read fresh: a phase absent from the result doesn't exist. */
async function readPhaseStatuses(supabaseAdmin: SupabaseClient, seasonId: number): Promise<Partial<Record<PhaseName, string>>> {
  const { data, error } = await supabaseAdmin.from('season_phases').select('phase, status').eq('season_id', seasonId);
  if (error) throw error;
  return Object.fromEntries(((data ?? []) as { phase: PhaseName; status: string }[]).map((p) => [p.phase, p.status]));
}

/** Best-effort gauntlet-shape build behind `activateSeason()` — never throws; a build failure is
 * reported in the returned `ActivateSeasonResult` (and recorded as an `ops_error`) instead. */
async function buildGauntletShapeBestEffort(supabaseAdmin: SupabaseClient, seasonId: number): Promise<ActivateSeasonResult> {
  try {
    const result = await tryBuildGauntletShape(supabaseAdmin, seasonId);
    if (result.status === 'built') {
      return { gauntletBuilt: true, gauntletBuildError: null };
    }
    const reason = result.status === 'not-eligible' ? result.reason : 'A gauntlet already exists for this season';
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'gauntlet_build', `Gauntlet build failed: ${reason}`);
    return { gauntletBuilt: false, gauntletBuildError: reason };
  } catch (err) {
    console.error(`gauntlet auto-build(season ${seasonId}) failed:`, err);
    const message = (err as Error).message;
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'gauntlet_build', `Gauntlet build failed: ${message}`);
    return { gauntletBuilt: false, gauntletBuildError: message };
  }
}

/** Transitions a regular season UPCOMING -> ACTIVE, then best-effort builds its gauntlet bracket
 * shape (sized from the roster at go-live time — see `tryBuildGauntletShape`) and grants
 * `@Participants` to the whole roster (a catch-up pass covering anyone whose individual
 * add-to-roster grant, `POST /api/seasons/[id]/players`, was a no-op because they linked Discord
 * after joining). The two run concurrently — neither depends on the other's result, and both are
 * independently best-effort (never reject `Promise.all`). Throws only if the status update itself
 * fails; a shape-build failure is reported in the return value (and recorded as an `ops_error`), not
 * thrown — activation still succeeds either way. */
export async function activateSeason(supabaseAdmin: SupabaseClient, seasonId: number): Promise<ActivateSeasonResult> {
  const { error } = await setPhaseStatus(supabaseAdmin, seasonId, 'regular', 'ACTIVE');
  if (error) throw error;

  const [, result] = await Promise.all([
    syncParticipantRoleForRoster(supabaseAdmin, seasonId, 'catch-up grant', grantParticipantRoleToRoster),
    buildGauntletShapeBestEffort(supabaseAdmin, seasonId),
  ]);
  return result;
}

/** Best-effort wrapper around `activateSeason()` for the schedule-confirm auto-trigger
 * (`POST /api/seasons/[id]/schedule/confirm`) — confirming a season's schedule is real, committed
 * data (weeks/matches now exist) regardless of whether the subsequent ACTIVE flip lands, so a
 * failure here must never fail the confirm response itself. Recorded to `ops_errors`
 * (`season_activate`) rather than thrown; `useActivateSeason()` (the season page's Mark active…) is
 * the manual retry path for exactly this case. */
export async function activateSeasonBestEffort(supabaseAdmin: SupabaseClient, seasonId: number): Promise<void> {
  try {
    await activateSeason(supabaseAdmin, seasonId);
    await clearOpsError(supabaseAdmin, 'season', seasonId, 'season_activate');
  } catch (err) {
    console.error(`auto-activate(season ${seasonId}) after schedule confirm failed:`, err);
    await recordOpsError(
      supabaseAdmin, 'season', seasonId, 'season_activate',
      `Auto-activate after schedule confirm failed: ${(err as Error).message}. Use Mark active… in the season page's admin menu to retry.`,
    );
  }
}

/** Best-effort gauntlet-seed behind `checkSeasonCompletion()` — never throws; a roster-drift skip
 * or a real failure is recorded as an `ops_error` instead. */
async function seedGauntletBestEffort(supabaseAdmin: SupabaseClient, seasonId: number): Promise<void> {
  try {
    const result = await trySeedGauntlet(supabaseAdmin, seasonId);
    if (result.status === 'drift') {
      await recordOpsError(
        supabaseAdmin,
        'season',
        seasonId,
        'gauntlet_seed',
        `Auto-seed skipped. ${seedDriftMessage(result)}`,
      );
    }
  } catch (err) {
    console.error(`gauntlet auto-seed(season ${seasonId}) failed:`, err);
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'gauntlet_seed', `Auto-seed failed: ${(err as Error).message}`);
  }
}

/** Called from the score route's post-commit hook for every regular-season match. If this score
 * completed the regular season (every match now played) and its phase is still ACTIVE, marks it
 * ARCHIVED, then best-effort seeds the season's gauntlet from final standings.
 *
 * A gauntlet plays out entirely after the regular season is done, so `@Participants` must stay
 * granted through it. The revoke here only fires immediately when there's no gauntlet to defer to
 * (none was ever built, or it's somehow already `ARCHIVED`); otherwise it's left for
 * `checkGauntletCompletion()` to run once the gauntlet itself finishes. No-op for seasons whose
 * regular phase isn't ACTIVE or still has matches outstanding. */
export async function checkSeasonCompletion(supabaseAdmin: SupabaseClient, seasonId: number): Promise<void> {
  const statuses = await readPhaseStatuses(supabaseAdmin, seasonId);
  if (statuses.regular !== 'ACTIVE') return;

  if (!(await isSeasonFullyPlayed(seasonId, 'regular', supabaseAdmin))) return;

  const { error: updErr } = await setPhaseStatus(supabaseAdmin, seasonId, 'regular', 'ARCHIVED');
  if (updErr) {
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'season_complete', `Marking season ARCHIVED failed: ${updErr.message}`);
    throw updErr;
  }

  const revokeNow = !statuses.playoffs || statuses.playoffs === 'ARCHIVED';

  await Promise.all([
    revokeNow ? syncParticipantRoleForRoster(supabaseAdmin, seasonId, 'revoke', revokeParticipantRoleFromRoster) : Promise.resolve(),
    seedGauntletBestEffort(supabaseAdmin, seasonId),
  ]);
}

/** Called from the score route's post-commit hook for every gauntlet match. Once every match in
 * the gauntlet has been played *and* its actual Final pod has been decided, archives the playoffs
 * phase, and the regular phase too if it isn't already. Both conditions matter, not just one:
 * `isSeasonFullyPlayed()` alone (shared with `checkSeasonCompletion()`) is correct for an automated
 * (pod-based) bracket, whose Final structurally can't materialize until every earlier pod has
 * resolved — but a bracket without its Final pod would make "every match that currently exists is
 * played" true well before the bracket is actually decided; `isGauntletBracketDecided()`
 * (gauntlet-engine.ts) closes that gap by requiring the Final pod specifically to exist and be
 * played. Conversely the Final being decided doesn't alone imply nothing else is outstanding (an
 * earlier-round game unrelated to the Final's path could still be unplayed), hence still checking
 * both. Idempotent: no-ops once both phases are ARCHIVED, or if either condition isn't met yet.
 *
 * Once both phases are archived, best-effort revokes `@Participants` from the season's roster — the
 * revoke `checkSeasonCompletion()` deferred while this gauntlet was still ahead of it. */
export async function checkGauntletCompletion(supabaseAdmin: SupabaseClient, seasonId: number): Promise<void> {
  const statuses = await readPhaseStatuses(supabaseAdmin, seasonId);
  if (!statuses.playoffs) return;

  if (!(await isSeasonFullyPlayed(seasonId, 'playoffs', supabaseAdmin))) return;
  if (!(await isGauntletBracketDecided(supabaseAdmin, seasonId))) return;

  const outstanding = (['playoffs', 'regular'] as const).filter((phase) => statuses[phase] !== 'ARCHIVED');
  if (outstanding.length === 0) return;

  try {
    const { error } = await supabaseAdmin.from('season_phases').update({ status: 'ARCHIVED' }).eq('season_id', seasonId).in('phase', outstanding);
    if (error) throw error;
    await clearOpsError(supabaseAdmin, 'season', seasonId, 'gauntlet_archive');
  } catch (err) {
    console.error(`gauntlet auto-archive(season ${seasonId}) failed:`, err);
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'gauntlet_archive', `Auto-archive failed: ${(err as Error).message}`);
    return;
  }

  await syncParticipantRoleForRoster(supabaseAdmin, seasonId, 'revoke', revokeParticipantRoleFromRoster);
}
