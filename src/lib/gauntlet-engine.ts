/**
 * Runtime gauntlet bracket engine: materializes a pod's matches, and on each gauntlet score commit,
 * resolves the scored pod, propagates survivors into downstream slots, and materializes any pod
 * that just became fully filled. No stored state machine — a pod is waiting/playable/resolved
 * purely by reading `gauntlet_pod_slots.player_id` and the linked matches' `final_score`.
 *
 * Forward-only: a pod resolves exactly once (scores aren't edited after the fact), so this never
 * needs to un-propagate or re-materialize.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { allMatchesPlayed, extractSeasonNumber } from './util';
import { GAUNTLET_MAX_QUALIFIERS, GAUNTLET_MIN_QUALIFIERS, type AdvanceRule, type BracketPlan } from './gauntlet-bracket';
import { buildPlayoffsBracket, customPlayoffsPhase, defaultPlayoffsSettings, playoffsIssues, storedPlayoffsPhase, type PlayoffsPhase, type PlayoffsSettings, type PodPairing } from './playoffs-format';
import { balancedGames, seedAdvantageGames, type PodGame } from './pod-games';
import {
  getSeason,
  getSeasonLeaderboard,
  getLinkedGauntlet,
  getLinkedRegularSeason,
  getGauntletRounds,
  getGauntletBracketShape,
  getSideBalance,
  getPlayerRatings,
  isSeasonFullyPlayed,
} from './queries';
import { clearOpsError, recordOpsError } from './ops-errors';
import { validateIntegrity, validateComplete, lockInIssues, placedSeeds, groupLabel, seedByPlayerId, assignSurvivorsToSlots, type DraftPod } from './gauntlet-draft';

export interface GauntletPodRow {
  id: number;
  season_id: number;
  round_number: number;
  pod_index: number;
  advance_rule: AdvanceRule;
  is_final: boolean;
  week_id: number | null;
  match1_id: number | null;
  match2_id: number | null;
}

type PlayerStatWin = { player_id: number; is_win: boolean };

/** Seed number -> player_id, from a leaderboard already in canonical-sort order (seed 1 = index 0) —
 * the standard "current standings define the seeding" mapping shared by every path that resolves a
 * seed to a real player (`saveManualDraft()`'s live re-resolution, `trySeedGauntlet()`'s real seed
 * time). */
function playerBySeedFromLeaderboard(leaderboard: { player_id: number }[]): Map<number, number> {
  const playerBySeed = new Map<number, number>();
  leaderboard.forEach((row, i) => playerBySeed.set(i + 1, row.player_id));
  return playerBySeed;
}

/** Every player's original tournament seed, keyed by player_id — every occupant traces back to
 * exactly one 'seed'-sourced slot (their entry point, whether round 1 or a later bye). */
async function getSeedByPlayer(supabaseAdmin: SupabaseClient, seasonId: number): Promise<Map<number, number>> {
  // gauntlet_pod_slots has two FKs into gauntlet_pods (pod_id and source_pod_id), so the embed
  // is ambiguous without the `!pod_id` hint telling PostgREST which relationship to join on.
  const { data, error } = await supabaseAdmin
    .from('gauntlet_pods')
    .select('id, gauntlet_pod_slots!pod_id(source_kind, source_seed, player_id)')
    .eq('season_id', seasonId);
  if (error) throw error;
  const slots = (data ?? []).flatMap(
    (pod: { gauntlet_pod_slots: { source_kind: 'seed' | 'pod'; source_seed: number | null; player_id: number | null }[] }) =>
      pod.gauntlet_pod_slots,
  );
  return seedByPlayerId(slots);
}

/** Resolves the pod's round week (creating it if this is the round's first materializing pod) and
 * the next free match_number within it. Select-then-insert, not a DB-enforced upsert (weeks has no
 * unique constraint on (season_id, week_number)) — two concurrent first-materializations of the same
 * round could each insert their own week row. The gauntlet_pods claim below still prevents duplicate
 * matches/stats in that case; the worst outcome is an orphaned empty week row for the losing caller. */
async function resolveWeekAndNextMatchNumber(
  supabaseAdmin: SupabaseClient,
  pod: Pick<GauntletPodRow, 'season_id' | 'round_number'>,
): Promise<{ weekId: number; nextMatchNumber: number }> {
  const { data: existingWeek, error: weekSelErr } = await supabaseAdmin
    .from('weeks')
    .select('id')
    .eq('season_id', pod.season_id)
    .eq('week_number', pod.round_number)
    .maybeSingle();
  if (weekSelErr) throw weekSelErr;

  let weekId = (existingWeek as { id: number } | null)?.id ?? null;
  if (weekId == null) {
    const { data: newWeek, error: weekInsErr } = await supabaseAdmin
      .from('weeks')
      .insert({ season_id: pod.season_id, week_number: pod.round_number })
      .select('id')
      .single();
    if (weekInsErr) throw weekInsErr;
    weekId = (newWeek as { id: number }).id;
  }

  const { data: existingMatches, error: matchSelErr } = await supabaseAdmin
    .from('matches')
    .select('match_number')
    .eq('week_id', weekId);
  if (matchSelErr) throw matchSelErr;
  const nextMatchNumber =
    1 + Math.max(0, ...((existingMatches ?? []) as { match_number: number }[]).map((m) => m.match_number));

  return { weekId, nextMatchNumber };
}

/** The gauntlet season's stored `podPairing`, `seed-advantage` when it has no playoffs phase. */
async function readPodPairing(supabaseAdmin: SupabaseClient, seasonId: number): Promise<PodPairing> {
  const { data, error } = await supabaseAdmin.from('seasons').select('format_settings').eq('id', seasonId).single();
  if (error) throw error;
  return storedPlayoffsPhase(data as { format_settings: unknown })?.settings.podPairing ?? 'seed-advantage';
}

/** Creates the pod's two `matches` rows (+ 4 `player_match_stats` rows each) and links them back
 * onto `gauntlet_pods`. The two games' teams and sides come from the gauntlet's playoffs settings'
 * `podPairing` (`pod-games.ts`): `seedAdvantageGames()` over the occupants ranked by seed, or
 * `balancedGames()` over their EHOG ratings (`getPlayerRatings()`); a gauntlet with no stored
 * playoffs phase pairs by seed advantage. Either way any two different splits give exactly one 2-0
 * and one 0-2, and the SHIRTS/SKINS labels even out the occupants' real running side balance
 * (`getSideBalance()`), which is unified across regular season and gauntlet play, including this
 * same gauntlet's own already-materialized-but-unplayed pods. */
export async function materializePod(
  supabaseAdmin: SupabaseClient,
  pod: Pick<GauntletPodRow, 'id' | 'season_id' | 'round_number'>,
  occupants: { player_id: number }[],
  seedByPlayer: Map<number, number>,
): Promise<void> {
  const ranked = [...occupants].sort(
    (a, b) => (seedByPlayer.get(a.player_id) ?? Infinity) - (seedByPlayer.get(b.player_id) ?? Infinity),
  );
  const rankedIds = ranked.map((o) => o.player_id);

  // Independent reads — run concurrently rather than one after another.
  const [{ weekId, nextMatchNumber }, balance, pairing] = await Promise.all([
    resolveWeekAndNextMatchNumber(supabaseAdmin, pod),
    getSideBalance(rankedIds, { includeUnplayedInSeasonId: pod.season_id }),
    readPodPairing(supabaseAdmin, pod.season_id),
  ]);

  const games: PodGame[] =
    pairing === 'balanced'
      ? balancedGames(await getPlayerRatings(rankedIds), balance)
      : seedAdvantageGames(rankedIds, balance);

  const insertMatch = async (matchNumber: number) => {
    const { data: matchRow, error: matchInsErr } = await supabaseAdmin
      .from('matches')
      .insert({
        week_id: weekId,
        match_number: matchNumber,
        is_playoff_game: true,
        final_score: null,
        skins_pick: null,
        shirts_ban: null,
        shirts_ban2: null,
        skins_ban1: null,
        skins_ban2: null,
        shirts_pick: null,
        skins_starting_side: null,
      })
      .select('id')
      .single();
    if (matchInsErr) throw matchInsErr;
    return (matchRow as { id: number }).id;
  };

  const insertStats = async (matchId: number, game: (typeof games)[number]) => {
    const zeroStats = { kills: 0, assists: 0, deaths: 0, damage: 0, adr: 0, rounds_played: 0, rounds_won: 0, is_win: false };
    const statRows = [
      ...game.shirts.map((playerId) => ({ match_id: matchId, player_id: playerId, faction: 'SHIRTS', ...zeroStats })),
      ...game.skins.map((playerId) => ({ match_id: matchId, player_id: playerId, faction: 'SKINS', ...zeroStats })),
    ];
    const { error: statsInsErr } = await supabaseAdmin.from('player_match_stats').insert(statRows);
    if (statsInsErr) throw statsInsErr;
  };

  // Create match 1 first, then atomically claim the pod with it before doing anything else. Two
  // concurrent resolveAndPropagate calls can both reach this point for the same downstream pod
  // (e.g. its last two feeder pods resolving within moments of each other) — the `.is('match1_id',
  // null)` guard means only one caller's update actually matches a row. The loser deletes its
  // orphaned match1 row and backs out before creating match 2 or any stats, so the pod is never
  // double-materialized. This is also the one place that decides "match1_id is Game 1" — it's always
  // inserted with the lower match_number, which is the invariant `podGamePairs()`
  // (queries/gauntlet.ts) relies on to sort a pod's two games without needing match1_id/match2_id
  // identity at hand.
  const match1Id = await insertMatch(nextMatchNumber);
  const { data: claimed, error: claimErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .update({ week_id: weekId, match1_id: match1Id })
    .eq('id', pod.id)
    .is('match1_id', null)
    .select('id');
  if (claimErr) throw claimErr;
  if (!claimed || claimed.length === 0) {
    const { error: cleanupErr } = await supabaseAdmin.from('matches').delete().eq('id', match1Id);
    if (cleanupErr) throw cleanupErr;
    return;
  }

  await insertStats(match1Id, games[0]);
  const match2Id = await insertMatch(nextMatchNumber + 1);
  await insertStats(match2Id, games[1]);

  const { error: podUpdErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .update({ match2_id: match2Id })
    .eq('id', pod.id);
  if (podUpdErr) throw podUpdErr;
}

/** One pod of an unseeded bracket shape as `replace_gauntlet_shape()` takes it: a `pod` slot's
 * `source_key` names the feeding pod's `key`. */
type ShapePod = {
  key: string;
  round_number: number;
  pod_index: number;
  advance_rule: AdvanceRule;
  is_final: boolean;
  slots: { slot_index: number; source_kind: 'seed' | 'pod'; source_seed: number | null; source_key: string | null }[];
};

/** A planned bracket (`buildPlayoffsBracket()`) as shape pods. */
function planToShapePods(plan: BracketPlan): ShapePod[] {
  const key = (round: number, index: number) => `${round}:${index}`;
  return plan.pods.map((pod) => ({
    key: key(pod.round_number, pod.pod_index),
    round_number: pod.round_number,
    pod_index: pod.pod_index,
    advance_rule: pod.advance_rule,
    is_final: pod.is_final,
    slots: pod.slots.map((slot) => ({
      slot_index: slot.slot_index,
      source_kind: slot.source_kind,
      source_seed: slot.source_kind === 'seed' ? (slot.source_seed ?? null) : null,
      source_key: slot.source_kind === 'pod' ? key(slot.source_round!, slot.source_pod_index!) : null,
    })),
  }));
}

/** A pod-editor draft that `lockInIssues()` accepts as shape pods. Each round's pods are renumbered
 * 0, 1, 2… in their draft order, since deleting a pod in the editor can leave a gap. */
function draftToShapePods(pods: DraftPod[]): ShapePod[] {
  const ordered = [...pods].sort((a, b) => a.round_number - b.round_number || a.pod_index - b.pod_index);
  const indexInRound = new Map<number, number>();
  return ordered.map((pod) => {
    const pod_index = indexInRound.get(pod.round_number) ?? 0;
    indexInRound.set(pod.round_number, pod_index + 1);
    return {
      key: pod.key,
      round_number: pod.round_number,
      pod_index,
      advance_rule: pod.is_final ? 'single' : pod.advance_rule,
      is_final: pod.is_final,
      slots: pod.slots.map((slot, slot_index) => ({
        slot_index,
        source_kind: slot.kind === 'advance' ? 'pod' : 'seed',
        source_seed: slot.kind === 'seed' ? slot.seed : null,
        source_key: slot.kind === 'advance' ? slot.sourcePodKey : null,
      })),
    };
  });
}

/** Stores a gauntlet season's playoffs phase and its unseeded bracket shape together, replacing any
 * shape it has, in one transaction (`replace_gauntlet_shape()`). Null `pods` keeps the shape it has
 * and stores only the phase. Every slot's `player_id` is left null, including 'seed' slots — the
 * shape only encodes the field, not who qualified, so it can be built as soon as the regular season's
 * roster is fixed (its full match schedule exists), well before standings are final. Nothing is
 * materialized; nothing is playable yet. Call `seedBracket()` once seeds are known to fill it in.
 * Returns `'seeded'` and writes nothing once any slot holds a player or any pod has a match; throws
 * on any other failure. */
async function replaceGauntletShape(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  phase: PlayoffsPhase,
  pods: ShapePod[] | null,
): Promise<'replaced' | 'seeded'> {
  const { data, error } = await supabaseAdmin.rpc('replace_gauntlet_shape', {
    p_season_id: seasonId,
    p_phase: phase,
    p_pods: pods,
  });
  if (error) throw new Error(error.message);
  if (data === 'replaced' || data === 'seeded') return data;
  throw new Error(`replace_gauntlet_shape(${seasonId}) returned ${JSON.stringify(data)}`);
}

/** All `gauntlet_pods.id` rows for a season — the two-step "get pod ids, then filter slots by
 * them" shape used throughout this file, since `gauntlet_pod_slots` has two FKs into
 * `gauntlet_pods` (`pod_id` and `source_pod_id`), making a direct embedded join ambiguous. */
async function getPodIds(supabaseAdmin: SupabaseClient, seasonId: number): Promise<number[]> {
  const { data, error } = await supabaseAdmin.from('gauntlet_pods').select('id').eq('season_id', seasonId);
  if (error) throw error;
  return ((data ?? []) as { id: number }[]).map((p) => p.id);
}

/** True only once this gauntlet's actual Final pod both exists and has been played — not merely
 * once every currently-persisted match is played. A bracket written whole (planned, locked in or
 * repaired, all of which hold the Final) makes the two equivalent; checking the Final itself keeps a
 * bracket without one from reading as decided just because every match that exists is finished. Callers deciding
 * whether to archive a gauntlet should treat this as a precondition alongside "no match anywhere in
 * the season is still outstanding", not a replacement for it — a gauntlet can have its Final decided
 * while an unrelated earlier-round game is still unplayed. */
export async function isGauntletBracketDecided(supabaseAdmin: SupabaseClient, gauntletSeasonId: number): Promise<boolean> {
  const { data: finalPod, error: finalErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .select('match1_id, match2_id')
    .eq('season_id', gauntletSeasonId)
    .eq('is_final', true)
    .maybeSingle();
  if (finalErr) throw finalErr;
  const pod = finalPod as { match1_id: number | null; match2_id: number | null } | null;
  if (!pod || pod.match1_id == null || pod.match2_id == null) return false;

  const { data: matches, error: matchesErr } = await supabaseAdmin
    .from('matches')
    .select('id, final_score')
    .in('id', [pod.match1_id, pod.match2_id]);
  if (matchesErr) throw matchesErr;
  return allMatchesPlayed((matches ?? []) as { id: number; final_score: string | null }[]);
}

export interface SeedBands {
  /** Seeds that play round 1. */
  round1: number[];
  /** Seeds whose only seed-sourced slot is in a later round (bye straight past round 1). */
  byes: number[];
  /** Seeds with no seed-sourced slot anywhere in the bracket (relegated at build time). */
  dropped: number[];
}

/** Derives which seeds play round 1, which bye past it, and which were dropped entirely, from the
 * persisted shape alone — works whether or not it's been seeded yet. `round1.length + byes.length`
 * is the qualifier count N the shape was built for, used by `seedBracket()`'s caller to catch a
 * roster that's drifted since the shape was built. */
async function getSeedBands(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  qualifierCount: number,
): Promise<SeedBands> {
  const { data: pods, error: podsErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .select('id, round_number')
    .eq('season_id', seasonId);
  if (podsErr) throw podsErr;
  const podRows = (pods ?? []) as { id: number; round_number: number }[];
  const roundByPodId = new Map(podRows.map((p) => [p.id, p.round_number]));
  const podIds = podRows.map((p) => p.id);
  if (podIds.length === 0) {
    return { round1: [], byes: [], dropped: Array.from({ length: qualifierCount }, (_, i) => i + 1) };
  }

  // `player_id IS NULL` matters here, not `source_seed IS NOT NULL`: a seed slot written by a repair
  // (`saveManualDraft()`) carries both its seed number and its player from the moment it's saved.
  // Only *unseeded* seed slots (numbered, awaiting `seedBracket()`) — a planned or locked-in
  // bracket's — belong in this accounting.
  const { data: seedSlots, error: slotsErr } = await supabaseAdmin
    .from('gauntlet_pod_slots')
    .select('pod_id, source_seed')
    .eq('source_kind', 'seed')
    .not('source_seed', 'is', null)
    .is('player_id', null)
    .in('pod_id', podIds);
  if (slotsErr) throw slotsErr;

  const round1: number[] = [];
  const byes: number[] = [];
  const seenSeeds = new Set<number>();
  for (const slot of (seedSlots ?? []) as { pod_id: number; source_seed: number }[]) {
    seenSeeds.add(slot.source_seed);
    if (roundByPodId.get(slot.pod_id) === 1) round1.push(slot.source_seed);
    else byes.push(slot.source_seed);
  }
  const dropped: number[] = [];
  for (let seed = 1; seed <= qualifierCount; seed++) {
    if (!seenSeeds.has(seed)) dropped.push(seed);
  }

  return {
    round1: round1.sort((a, b) => a - b),
    byes: byes.sort((a, b) => a - b),
    dropped,
  };
}

/** True once every match in the gauntlet's paired regular season has been played — or once there's
 * no paired regular season to check at all (an orphan gauntlet has no still-moving standings to
 * protect against). Gates every materialization path uniformly (`materializeIfReady()`, below) so a
 * pod can never go live with real matches while the regular season its seed numbers are resolved
 * from could still change who holds which seed. Deliberately checks match completion
 * (`isSeasonFullyPlayed()`) rather than `regularSeason.status`: the status is the admin-visible
 * lifecycle stage and can move independently of the season's own match history (a reset gauntlet
 * reverts its paired regular season from `ARCHIVED` back to `ACTIVE` via `deleteGauntletSeason()`,
 * even though every match is still played), so tying this gate to status would deadlock a
 * rebuilt bracket. */
async function regularSeasonIsDone(supabaseAdmin: SupabaseClient, gauntletSeasonId: number): Promise<boolean> {
  const gauntletSeason = await getSeason(gauntletSeasonId);
  if (!gauntletSeason) return true;
  const regularSeason = await getLinkedRegularSeason(gauntletSeason.name);
  if (!regularSeason) return true;
  return isSeasonFullyPlayed(regularSeason.id, supabaseAdmin);
}

export type MaterializeOutcome = 'materialized' | 'not-ready' | 'already-materialized' | 'regular-season-not-done';

/** Materializes a pod if all four of its slots are now filled and it hasn't been materialized
 * already — shared by the seeding step (which can immediately ready round 1, or any all-bye pod)
 * and the propagation hook (which readies later pods as their feeders resolve). Also shared by the
 * manual editor's save path, which is the one caller that actually needs to know *why* nothing
 * happened (see `regularSeasonIsDone()`) well enough to tell the admin.
 *
 * `seasonDone`, if passed, skips the `regularSeasonIsDone()` lookup — every current caller loops
 * over multiple pods from the *same* gauntlet season in one call, so the answer doesn't change
 * pod-to-pod and each loop computes it once up front instead of re-querying per pod. Omit it (the
 * default) for a one-off call, which still gets the same guard, just computed fresh. */
async function materializeIfReady(supabaseAdmin: SupabaseClient, podId: number, seasonDone?: boolean): Promise<MaterializeOutcome> {
  const { data: allSlots, error: allSlotsErr } = await supabaseAdmin
    .from('gauntlet_pod_slots')
    .select('player_id')
    .eq('pod_id', podId);
  if (allSlotsErr) throw allSlotsErr;
  const occupants = (allSlots ?? []) as { player_id: number | null }[];
  if (occupants.length !== 4 || occupants.some((o) => o.player_id == null)) return 'not-ready';

  const { data: podRow, error: podErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .select('id, season_id, round_number, match1_id')
    .eq('id', podId)
    .single();
  if (podErr) throw podErr;
  const pod = podRow as { id: number; season_id: number; round_number: number; match1_id: number | null };
  if (pod.match1_id != null) return 'already-materialized';

  if (!(seasonDone ?? (await regularSeasonIsDone(supabaseAdmin, pod.season_id)))) return 'regular-season-not-done';

  const seedByPlayer = await getSeedByPlayer(supabaseAdmin, pod.season_id);
  await materializePod(
    supabaseAdmin,
    { id: pod.id, season_id: pod.season_id, round_number: pod.round_number },
    occupants.map((o) => ({ player_id: o.player_id! })),
    seedByPlayer,
  );
  return 'materialized';
}

/** Fills in every 'seed'-sourced slot of an already-built bracket shape from the given seed →
 * player snapshot, then materializes every pod that becomes fully filled as a result (round 1,
 * plus any all-bye pod). Call once the regular season's standings are final — nothing about the
 * shape itself needs to change, only the previously-null seed slots. */
async function seedBracket(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  playerBySeed: Map<number, number>,
): Promise<void> {
  const podIds = await getPodIds(supabaseAdmin, seasonId);
  const { data: seedSlots, error: seedSlotsErr } =
    podIds.length === 0
      ? { data: [], error: null }
      : await supabaseAdmin
          .from('gauntlet_pod_slots')
          .select('id, pod_id, source_seed')
          .eq('source_kind', 'seed')
          .in('pod_id', podIds);
  if (seedSlotsErr) throw seedSlotsErr;
  const slots = (seedSlots ?? []) as { id: number; pod_id: number; source_seed: number }[];

  for (const slot of slots) {
    const playerId = playerBySeed.get(slot.source_seed);
    if (playerId == null) continue;
    const { data: updated, error } = await supabaseAdmin
      .from('gauntlet_pod_slots')
      .update({ player_id: playerId })
      .eq('id', slot.id)
      .select('id');
    if (error) throw error;
    // The shape was replaced (`replaceGauntletShape()`) between the read above and this write.
    if (!updated || updated.length === 0) throw new Error(`Gauntlet slot ${slot.id} no longer exists — the bracket changed while it was being seeded`);
  }

  const affectedPodIds = [...new Set(slots.map((s) => s.pod_id))];
  if (affectedPodIds.length > 0) {
    const seasonDone = await regularSeasonIsDone(supabaseAdmin, seasonId);
    for (const podId of affectedPodIds) {
      await materializeIfReady(supabaseAdmin, podId, seasonDone);
    }
  }
}

/** Deletes a gauntlet season and everything materialized under it: pod slots, pods,
 * player_match_stats, matches, weeks, and the season row itself. Slots are deleted before pods
 * since `gauntlet_pod_slots` has two FKs into `gauntlet_pods` (`pod_id` and `source_pod_id`) and
 * there's no ON DELETE CASCADE on either. If its paired regular season was
 * ARCHIVED (i.e. this gauntlet had already completed and archived it via `checkGauntletCompletion`),
 * reverts that season back to ACTIVE — an archived season with no gauntlet behind it is a confusing
 * dead end, and ACTIVE is what makes it manageable again (rebuild-eligible) in the admin console.
 * Also clears any stale build/seed `ops_errors` on the regular season, and any
 * stale archive `ops_errors` on the gauntlet season itself (otherwise it'd outlive the row it
 * references and show up as a phantom "Season #N" entry) — resetting the gauntlet is the recovery
 * action for a roster-drift seed failure, so a fresh start shouldn't carry the old failure forward.
 * Used both to clean up a failed bracket build and to let an admin reset a gauntlet — callers are
 * responsible for deciding whether it's safe to delete (e.g. force-clearing one that has already
 * started play) before calling this. A mid-sequence failure is recorded via `recordOpsError()`
 * (`season`/`gauntlet_delete`, keyed on the gauntlet season) rather than thrown bare — every step
 * is a no-op against an already-empty target, so the recorded error is safe to retry, and is
 * cleared on the next successful delete. */
export async function deleteGauntletSeason(supabaseAdmin: SupabaseClient, gauntletSeasonId: number): Promise<void> {
  try {
    const { data: gauntletRow, error: gauntletSelErr } = await supabaseAdmin
      .from('seasons')
      .select('name')
      .eq('id', gauntletSeasonId)
      .maybeSingle();
    if (gauntletSelErr) throw gauntletSelErr;
    const gauntletName = (gauntletRow as { name: string } | null)?.name ?? null;

    const podIds = await getPodIds(supabaseAdmin, gauntletSeasonId);
    if (podIds.length > 0) {
      const { error: slotsErr } = await supabaseAdmin.from('gauntlet_pod_slots').delete().in('pod_id', podIds);
      if (slotsErr) throw slotsErr;
    }
    const { error: podsErr } = await supabaseAdmin.from('gauntlet_pods').delete().eq('season_id', gauntletSeasonId);
    if (podsErr) throw podsErr;

    const { data: weekRows, error: weekSelErr } = await supabaseAdmin
      .from('weeks')
      .select('id')
      .eq('season_id', gauntletSeasonId);
    if (weekSelErr) throw weekSelErr;
    const weekIds = ((weekRows ?? []) as { id: number }[]).map((w) => w.id);

    if (weekIds.length > 0) {
      const { data: matchRows, error: matchSelErr } = await supabaseAdmin
        .from('matches')
        .select('id')
        .in('week_id', weekIds);
      if (matchSelErr) throw matchSelErr;
      const matchIds = ((matchRows ?? []) as { id: number }[]).map((m) => m.id);

      if (matchIds.length > 0) {
        const { error: statsErr } = await supabaseAdmin.from('player_match_stats').delete().in('match_id', matchIds);
        if (statsErr) throw statsErr;
        const { error: matchDelErr } = await supabaseAdmin.from('matches').delete().in('id', matchIds);
        if (matchDelErr) throw matchDelErr;
      }

      const { error: weekDelErr } = await supabaseAdmin.from('weeks').delete().in('id', weekIds);
      if (weekDelErr) throw weekDelErr;
    }

    // Revert the paired regular season (and clear its stale ops-errors) BEFORE deleting the
    // gauntlet season row below — `gauntletName` is only resolvable while that row still exists, so
    // a retry after a failure in this block must still find the row to redo it. Ordering the season
    // row delete last means it's the one step ever retried in isolation once this one has landed,
    // which is what makes every step here genuinely a no-op on retry rather than silently skipped.
    if (gauntletName) {
      const regularSeason = await getLinkedRegularSeason(gauntletName);
      if (regularSeason) {
        if (regularSeason.status === 'ARCHIVED') {
          const { error: revertErr } = await supabaseAdmin
            .from('seasons')
            .update({ status: 'ACTIVE' })
            .eq('id', regularSeason.id);
          if (revertErr) throw revertErr;
        }
        await clearOpsError(supabaseAdmin, 'season', regularSeason.id, 'gauntlet_build');
        await clearOpsError(supabaseAdmin, 'season', regularSeason.id, 'gauntlet_seed');
      }
    }

    const { error: seasonDelErr } = await supabaseAdmin.from('seasons').delete().eq('id', gauntletSeasonId);
    if (seasonDelErr) throw seasonDelErr;

    await clearOpsError(supabaseAdmin, 'season', gauntletSeasonId, 'gauntlet_archive');
  } catch (err) {
    // Mid-sequence failure leaves the gauntlet partially deleted — safe to retry (each step is a
    // no-op against an already-empty target), but worth a persistent trace so an admin isn't left
    // guessing why a reset silently stalled.
    const message = (err as Error).message;
    await recordOpsError(supabaseAdmin, 'season', gauntletSeasonId, 'gauntlet_delete', `Gauntlet delete failed: ${message}. Retry the reset.`);
    throw err;
  }

  await clearOpsError(supabaseAdmin, 'season', gauntletSeasonId, 'gauntlet_delete');
}

/** Called from the score route's post-commit hook for every gauntlet match. No-op if the match
 * isn't part of a pod, if the pod's other match isn't played yet, or if the pod is the final
 * (nobody advances from it — canonicalGauntletRankMap computes the podium on read). */
export async function resolveAndPropagate(supabaseAdmin: SupabaseClient, matchId: number): Promise<void> {
  const { data: podRow, error: podErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .select('id, season_id, round_number, pod_index, advance_rule, is_final, week_id, match1_id, match2_id')
    .or(`match1_id.eq.${matchId},match2_id.eq.${matchId}`)
    .maybeSingle();
  if (podErr) throw podErr;
  const pod = podRow as GauntletPodRow | null;
  if (!pod || pod.is_final || pod.match1_id == null || pod.match2_id == null) return;

  const { data: matches, error: matchesErr } = await supabaseAdmin
    .from('matches')
    .select('id, final_score')
    .in('id', [pod.match1_id, pod.match2_id]);
  if (matchesErr) throw matchesErr;
  const matchRows = (matches ?? []) as { id: number; final_score: string | null }[];
  if (matchRows.length !== 2 || !allMatchesPlayed(matchRows)) return;

  const { data: stats, error: statsErr } = await supabaseAdmin
    .from('player_match_stats')
    .select('player_id, is_win')
    .in('match_id', [pod.match1_id, pod.match2_id]);
  if (statsErr) throw statsErr;

  const winsByPlayer = new Map<number, number>();
  for (const s of (stats ?? []) as PlayerStatWin[]) {
    winsByPlayer.set(s.player_id, (winsByPlayer.get(s.player_id) ?? 0) + (s.is_win ? 1 : 0));
  }

  const survivors =
    pod.advance_rule === 'single'
      ? [...winsByPlayer.entries()].filter(([, wins]) => wins === 2).map(([id]) => id)
      : [...winsByPlayer.entries()].filter(([, wins]) => wins > 0).map(([id]) => id);

  if (survivors.length === 0) return; // shouldn't happen given the pairing invariant; defensive no-op

  const { data: downstreamSlots, error: slotsErr } = await supabaseAdmin
    .from('gauntlet_pod_slots')
    .select('id, pod_id, slot_index')
    .eq('source_pod_id', pod.id);
  if (slotsErr) throw slotsErr;
  const slots = (downstreamSlots ?? []) as { id: number; pod_id: number; slot_index: number }[];
  if (slots.length === 0) return;

  const downstreamPodIds = [...new Set(slots.map((s) => s.pod_id))];
  const { data: downstreamPods, error: downstreamPodsErr } = await supabaseAdmin
    .from('gauntlet_pods')
    .select('id, round_number, pod_index')
    .in('id', downstreamPodIds);
  if (downstreamPodsErr) throw downstreamPodsErr;

  const seedByPlayer = await getSeedByPlayer(supabaseAdmin, pod.season_id);
  const assignments = assignSurvivorsToSlots(
    survivors,
    seedByPlayer,
    slots,
    (downstreamPods ?? []) as { id: number; round_number: number; pod_index: number }[],
  );
  for (const { slotId, playerId } of assignments) {
    const { error } = await supabaseAdmin.from('gauntlet_pod_slots').update({ player_id: playerId }).eq('id', slotId);
    if (error) throw error;
  }

  if (downstreamPodIds.length > 0) {
    const seasonDone = await regularSeasonIsDone(supabaseAdmin, pod.season_id);
    for (const downstreamPodId of downstreamPodIds) {
      await materializeIfReady(supabaseAdmin, downstreamPodId, seasonDone);
    }
  }
}

type CreateSeasonRowResult =
  | { status: 'created'; gauntletSeasonId: number }
  | { status: 'already-exists' }
  | { status: 'not-eligible'; reason: string };

/** Parses the gauntlet name from an already-validated regular season and inserts its paired
 * "Season N Gauntlet" row. Callers own the "regular season exists" / "not already linked" checks —
 * this only does the name-parse + insert, so `tryBuildGauntletShape` and `saveManualDraft` can
 * order those checks around their own extra validation (bracket-plan computation, for the
 * automated path) without duplicating them here. */
async function createGauntletSeasonRow(
  supabaseAdmin: SupabaseClient,
  regularSeason: { name: string; target_win_rounds: number; map_pool: string[] | null },
  opts: { startDate?: string | null } = {},
): Promise<CreateSeasonRowResult> {
  const seasonNumber = extractSeasonNumber(regularSeason.name);
  if (seasonNumber == null) {
    return { status: 'not-eligible', reason: `Could not parse a season number from "${regularSeason.name}"` };
  }
  const gauntletName = `Season ${seasonNumber} Gauntlet`;

  // Bans draw from the paired regular season's pool (`docs/glossary.md`'s Gauntlet entry) — carried
  // over here so nothing downstream ever needs to resolve it at read time.
  const { data: gauntletSeason, error: insertErr } = await supabaseAdmin
    .from('seasons')
    .insert({
      name: gauntletName,
      is_gauntlet: true,
      status: 'ACTIVE',
      start_date: opts.startDate ?? null,
      target_win_rounds: regularSeason.target_win_rounds,
      map_pool: regularSeason.map_pool,
    })
    .select('id')
    .single();
  if (insertErr) throw insertErr;

  return { status: 'created', gauntletSeasonId: (gauntletSeason as { id: number }).id };
}

export type BuildShapeResult =
  | { status: 'built'; gauntletSeasonId: number; qualifiers: number; games: number; rounds: number }
  | { status: 'already-exists' }
  | { status: 'not-eligible'; reason: string };

/** Creates the paired "Season N Gauntlet" season row and persists an unseeded bracket shape for the
 * regular season's current roster, planned from `opts.settings` or, by default, the standard
 * gauntlet for that field (`defaultPlayoffsSettings()`). The settings and the field size are stored on
 * the gauntlet row as its playoffs phase (`PlayoffsPhase`). Shared by the admin creation route and
 * `activateSeason()`'s auto-build — both just need to interpret the result differently. */
export async function tryBuildGauntletShape(
  supabaseAdmin: SupabaseClient,
  regularSeasonId: number,
  opts: { startDate?: string | null; settings?: PlayoffsSettings } = {},
): Promise<BuildShapeResult> {
  const regularSeason = await getSeason(regularSeasonId);
  if (!regularSeason || regularSeason.is_gauntlet) {
    return { status: 'not-eligible', reason: 'Regular season not found' };
  }

  const existingGauntlet = await getLinkedGauntlet(regularSeason.name);
  if (existingGauntlet) return { status: 'already-exists' };

  const leaderboard = await getSeasonLeaderboard(regularSeasonId);
  const N = leaderboard.length;

  const settings = opts.settings ?? defaultPlayoffsSettings(N);
  if (!settings) {
    return { status: 'not-eligible', reason: `No standard gauntlet for ${N} players (supported: ${GAUNTLET_MIN_QUALIFIERS}-${GAUNTLET_MAX_QUALIFIERS})` };
  }
  const issues = playoffsIssues(N, settings);
  if (issues.length > 0) return { status: 'not-eligible', reason: issues.join(' ') };
  const plan = buildPlayoffsBracket(N, settings);

  const phase: PlayoffsPhase = { kind: 'playoffs', fieldSize: N, settings };
  const created = await createGauntletSeasonRow(supabaseAdmin, regularSeason, { startDate: opts.startDate });
  if (created.status !== 'created') return created;
  const { gauntletSeasonId } = created;

  try {
    const written = await replaceGauntletShape(supabaseAdmin, gauntletSeasonId, phase, planToShapePods(plan));
    // A season row created a moment ago holds no pods, so it can't be seeded yet.
    if (written !== 'replaced') throw new Error(`The new gauntlet season ${gauntletSeasonId} read as already seeded`);
  } catch (err) {
    // Best-effort cleanup so a retry isn't permanently blocked by the "already has a gauntlet"
    // check above.
    await deleteGauntletSeason(supabaseAdmin, gauntletSeasonId).catch((cleanupErr) => {
      console.error(`gauntlet build cleanup(${gauntletSeasonId}) failed:`, cleanupErr);
    });
    throw err;
  }

  await clearOpsError(supabaseAdmin, 'season', regularSeasonId, 'gauntlet_build');

  return {
    status: 'built',
    gauntletSeasonId,
    qualifiers: settings.qualifiers,
    games: plan.games,
    rounds: Math.max(...plan.pods.map((p) => p.round_number)),
  };
}

export type ReplaceSettingsResult =
  | { status: 'replaced'; gauntletSeasonId: number; qualifiers: number; games: number; rounds: number }
  | { status: 'no-gauntlet' }
  | { status: 'seeded' }
  | { status: 'not-eligible'; reason: string };

/** Replaces the unseeded bracket of a regular season's gauntlet with one planned from `settings` for
 * the season's current roster, storing the new playoffs phase with it (`replaceGauntletShape()`).
 * Refused once the bracket is seeded — from then on the pod editor changes its shape — and for
 * settings `playoffsIssues()` rejects. Planning for the current roster also clears a roster drift
 * (`trySeedGauntlet()`'s `'drift'`). */
export async function tryReplaceGauntletSettings(
  supabaseAdmin: SupabaseClient,
  regularSeasonId: number,
  settings: PlayoffsSettings,
): Promise<ReplaceSettingsResult> {
  const regularSeason = await getSeason(regularSeasonId);
  if (!regularSeason || regularSeason.is_gauntlet) {
    return { status: 'not-eligible', reason: 'Regular season not found' };
  }
  const gauntlet = await getLinkedGauntlet(regularSeason.name);
  if (!gauntlet) return { status: 'no-gauntlet' };

  const N = (await getSeasonLeaderboard(regularSeasonId)).length;
  const issues = playoffsIssues(N, settings);
  if (issues.length > 0) return { status: 'not-eligible', reason: issues.join(' ') };
  const plan = buildPlayoffsBracket(N, settings);

  const written = await replaceGauntletShape(supabaseAdmin, gauntlet.id, { kind: 'playoffs', fieldSize: N, settings }, planToShapePods(plan));
  if (written === 'seeded') return { status: 'seeded' };

  return {
    status: 'replaced',
    gauntletSeasonId: gauntlet.id,
    qualifiers: settings.qualifiers,
    games: plan.games,
    rounds: Math.max(...plan.pods.map((p) => p.round_number)),
  };
}

/** Stores new pod pairing and pick/ban format on a regular season's gauntlet, keeping its unseeded
 * bracket as it is — the change a bracket locked in from the pod editor takes, since its shape isn't
 * planned from settings. Refused once the bracket is seeded, like a full replace, so every match of a
 * gauntlet plays the same format; `'not-eligible'` when the gauntlet stores no playoffs phase. */
export async function tryReplacePairingAndVeto(
  supabaseAdmin: SupabaseClient,
  regularSeasonId: number,
  choice: Pick<PlayoffsSettings, 'podPairing' | 'veto'>,
): Promise<ReplaceSettingsResult> {
  const regularSeason = await getSeason(regularSeasonId);
  if (!regularSeason || regularSeason.is_gauntlet) {
    return { status: 'not-eligible', reason: 'Regular season not found' };
  }
  const gauntlet = await getLinkedGauntlet(regularSeason.name);
  if (!gauntlet) return { status: 'no-gauntlet' };
  const phase = storedPlayoffsPhase(gauntlet);
  if (!phase) return { status: 'not-eligible', reason: 'This gauntlet stores no playoffs settings to change.' };

  const next: PlayoffsPhase = { ...phase, settings: { ...phase.settings, podPairing: choice.podPairing, veto: choice.veto } };
  const written = await replaceGauntletShape(supabaseAdmin, gauntlet.id, next, null);
  if (written === 'seeded') return { status: 'seeded' };

  const shape = await getGauntletBracketShape(gauntlet.id);
  return {
    status: 'replaced',
    gauntletSeasonId: gauntlet.id,
    qualifiers: phase.settings.qualifiers,
    games: shape.length * 2,
    rounds: Math.max(0, ...shape.map((p) => p.round_number)),
  };
}

export type LockInResult =
  | { status: 'locked'; gauntletSeasonId: number; qualifiers: number; games: number; rounds: number; seeded: boolean }
  | { status: 'invalid'; errors: string[] }
  | { status: 'seeded' }
  | { status: 'not-eligible'; reason: string };

/** Writes the pod editor's whole draft as a regular season's unseeded gauntlet bracket, every round at
 * once, replacing any unseeded shape it has (`replaceGauntletShape()`) and creating the paired
 * "Season N Gauntlet" row when there is none. The draft must pass `lockInIssues()` for the current
 * roster: complete, and placing exactly the top Q seeds. Its phase is stored as a custom shape
 * (`customPlayoffsPhase()`), keeping the gauntlet's pod pairing and pick/ban format. Seed slots are
 * written as seed numbers only, so the bracket is seeded from the final standings like a generated
 * one — at once here when the regular season is already fully played, otherwise when it completes
 * (`trySeedGauntlet()`). Refused (`'seeded'`) once the bracket is seeded: a seeded bracket changes
 * only through `saveManualDraft()`'s repair. */
export async function lockInCustomBracket(
  supabaseAdmin: SupabaseClient,
  regularSeasonId: number,
  draftPods: DraftPod[],
  opts: { startDate?: string | null } = {},
): Promise<LockInResult> {
  const regularSeason = await getSeason(regularSeasonId);
  if (!regularSeason || regularSeason.is_gauntlet) {
    return { status: 'not-eligible', reason: 'Regular season not found' };
  }

  const N = (await getSeasonLeaderboard(regularSeasonId)).length;
  const issues = lockInIssues(draftPods, N);
  if (issues.length > 0) return { status: 'invalid', errors: issues };
  const qualifiers = placedSeeds(draftPods).length;

  const existing = await getLinkedGauntlet(regularSeason.name);
  let gauntletSeasonId: number;
  if (existing) {
    gauntletSeasonId = existing.id;
  } else {
    const created = await createGauntletSeasonRow(supabaseAdmin, regularSeason, opts);
    if (created.status === 'already-exists') return { status: 'invalid', errors: ['This season already has a gauntlet — reload and try again.'] };
    if (created.status !== 'created') return created;
    gauntletSeasonId = created.gauntletSeasonId;
  }

  const phase = customPlayoffsPhase(N, qualifiers, existing ? (storedPlayoffsPhase(existing)?.settings ?? null) : null);
  try {
    const written = await replaceGauntletShape(supabaseAdmin, gauntletSeasonId, phase, draftToShapePods(draftPods));
    if (written === 'seeded') return { status: 'seeded' };
  } catch (err) {
    if (!existing) {
      // Same cleanup as `tryBuildGauntletShape()`: a retry mustn't find a gauntlet with no bracket.
      await deleteGauntletSeason(supabaseAdmin, gauntletSeasonId).catch((cleanupErr) => {
        console.error(`gauntlet lock-in cleanup(${gauntletSeasonId}) failed:`, cleanupErr);
      });
    }
    throw err;
  }

  await clearOpsError(supabaseAdmin, 'season', regularSeasonId, 'gauntlet_manual_save');

  const seeded = (await isSeasonFullyPlayed(regularSeasonId, supabaseAdmin))
    ? (await trySeedGauntlet(supabaseAdmin, regularSeasonId)).status === 'seeded'
    : false;

  return {
    status: 'locked',
    gauntletSeasonId,
    qualifiers,
    games: draftPods.length * 2,
    rounds: Math.max(...draftPods.map((p) => p.round_number)),
    seeded,
  };
}

export type SaveDraftResult =
  | { status: 'saved'; gauntletSeasonId: number; warnings?: string[] }
  | { status: 'invalid'; errors: string[] }
  | { status: 'not-eligible'; reason: string };

/** Repairs a seeded gauntlet bracket from the pod editor (`GauntletPodEditor`): reconciles the draft
 * against what's persisted, inserting new pods, updating or deleting not-yet-materialized ones that
 * changed or were removed, and leaving materialized pods untouched. An unseeded bracket is written
 * whole by `lockInCustomBracket()` instead; this path is the admin's explicit, confirmed repair of a
 * bracket already in play (`POST /api/seasons/[id]/gauntlet/pods` with `repair: true`). It creates the
 * paired "Season N Gauntlet" row if there is none. The client already ran
 * `pruneInvalidReferences()` (`gauntlet-draft.ts`) so the submitted draft is internally
 * self-consistent by construction — this only re-validates defensively (`validateIntegrity()`)
 * rather than repeating cascade-clearing logic server-side, and, like a lock-in, takes only a complete
 * bracket (`validateComplete()`). The pod/slot shape diff itself is
 * applied atomically via the `reconcile_gauntlet_draft()` DB function (one Postgres transaction) —
 * see the comment above that RPC call below for why materialization afterward is a separate step.
 * A pod that becomes fully seeded while the paired regular season still has matches unplayed is
 * saved but deliberately *not* materialized into real matches yet (`regularSeasonIsDone()`) — the
 * standings its seed numbers resolve against could still change who holds which seed, so nothing
 * should go live until they're final. Each seed slot it writes holds the seed's current player,
 * resolved at save. */
export async function saveManualDraft(
  supabaseAdmin: SupabaseClient,
  regularSeasonId: number,
  draftPods: DraftPod[],
  opts: { startDate?: string | null } = {},
): Promise<SaveDraftResult> {
  const integrity = validateIntegrity(draftPods);
  if (!integrity.valid) return { status: 'invalid', errors: integrity.errors };
  const complete = validateComplete(draftPods);
  if (!complete.complete) return { status: 'invalid', errors: complete.issues };

  const regularSeason = await getSeason(regularSeasonId);
  if (!regularSeason || regularSeason.is_gauntlet) {
    return { status: 'not-eligible', reason: 'Regular season not found' };
  }

  const existingGauntlet = await getLinkedGauntlet(regularSeason.name);
  let gauntletSeasonId: number;
  if (existingGauntlet) {
    gauntletSeasonId = existingGauntlet.id;
  } else {
    const created = await createGauntletSeasonRow(supabaseAdmin, regularSeason, opts);
    // 'already-exists' can't actually happen here — `getLinkedGauntlet()` just returned nothing —
    // but `createGauntletSeasonRow()`'s return type is shared with the auto-build path, which does
    // need it. Treat it as the same "reload and try again" defensive case as a stale materialized
    // pod below, rather than widening `SaveDraftResult` for an unreachable branch.
    if (created.status === 'already-exists') {
      return { status: 'invalid', errors: ['This season already has a gauntlet — reload and try again.'] };
    }
    if (created.status !== 'created') return created;
    gauntletSeasonId = created.gauntletSeasonId;
  }

  // A `seed`-kind slot's driving data is the seed number the admin picked, not a player — resolved
  // to a real player from the regular season's *current* standings every save, the same mapping
  // `trySeedGauntlet()` uses at real seed time. This is what makes a not-yet-materialized slot track
  // whoever currently holds that seed rather than freezing in whoever held it at pick time.
  const [leaderboard, currentPods] = await Promise.all([
    getSeasonLeaderboard(regularSeasonId),
    getGauntletBracketShape(gauntletSeasonId),
  ]);
  const playerBySeed = playerBySeedFromLeaderboard(leaderboard);
  const currentById = new Map(currentPods.map((p) => [p.id, p]));
  const submittedIds = new Set(draftPods.map((p) => p.persistedId).filter((id): id is number => id != null));

  // A seed the current standings can't resolve (out of range, or — defensively — non-positive,
  // though the API route already rejects that) would otherwise write a slot with no player_id and
  // no way to ever materialize, silently: it doesn't count as "unassigned" for validateComplete()'s
  // purposes, so nothing would flag the pod as stuck. Only checked against not-yet-materialized
  // pods — a materialized pod's slots are frozen and never touched, so a historical seed number
  // outside today's roster size there is expected, not an error.
  const unresolvedSeeds = new Set<number>();
  for (const pod of draftPods) {
    if (pod.persistedId != null && currentById.get(pod.persistedId)?.materialized) continue;
    for (const slot of pod.slots) {
      if (slot.kind === 'seed' && !playerBySeed.has(slot.seed)) unresolvedSeeds.add(slot.seed);
    }
  }
  if (unresolvedSeeds.size > 0) {
    const seeds = [...unresolvedSeeds].sort((a, b) => a - b).join(', ');
    return {
      status: 'invalid',
      errors: [`Seed${unresolvedSeeds.size === 1 ? '' : 's'} ${seeds} — the season currently only has ${leaderboard.length} players.`],
    };
  }

  for (const current of currentPods) {
    if (current.materialized && !submittedIds.has(current.id)) {
      return { status: 'invalid', errors: ['A materialized pod is missing from this save — reload and try again.'] };
    }
  }

  const toDelete = currentPods.filter((p) => !p.materialized && !submittedIds.has(p.id)).map((p) => p.id);
  const updatedExisting = draftPods.filter((p) => {
    if (p.persistedId == null) return false;
    const current = currentById.get(p.persistedId);
    return !!current && !current.materialized;
  });
  const warnings: string[] = [];

  const newPods = draftPods.filter((p) => p.persistedId == null);
  const newPodKeys = new Set(newPods.map((p) => p.key));
  // A persisted pod's `key` is always `String(persistedId)` (see `fromPersistedShape()` in
  // gauntlet-draft.ts) and a new pod's is a locally-minted temp key — this tells the DB function
  // which one it's looking at without needing a separate lookup round-trip.
  const podRef = (key: string): { kind: 'id' | 'temp'; value: number | string } =>
    newPodKeys.has(key) ? { kind: 'temp', value: key } : { kind: 'id', value: Number(key) };

  // Not-yet-materialized pods have no matches depending on their slots yet, so a changed pod's
  // slots are simply replaced wholesale rather than diffed row-by-row.
  const podsNeedingSlotWrite = [...newPods, ...updatedExisting];
  const keyToId = new Map<string, number>();
  for (const pod of draftPods) {
    if (pod.persistedId != null) keyToId.set(pod.key, pod.persistedId);
  }

  try {
    if (toDelete.length > 0 || podsNeedingSlotWrite.length > 0) {
      const changedExisting = updatedExisting.filter((pod) => {
        const current = currentById.get(pod.persistedId!)!;
        return current.advance_rule !== pod.advance_rule || current.is_final !== pod.is_final;
      });
      const slots = podsNeedingSlotWrite.flatMap((pod) => {
        // Not-yet-materialized pods have no matches depending on their slots yet, so a changed pod's
        // slots are simply replaced wholesale rather than diffed row-by-row — but "replaced" must
        // not mean "reset": resolveAndPropagate() can already have written a real survivor into one
        // of this pod's 'advance' slots (independent of whether the pod's *other* slots are filled
        // yet), and that slot is getting rewritten here too since every submitted unmaterialized pod
        // does, not just the ones that actually changed. Look up what's currently persisted at each
        // slot so an advance slot whose source pod reference didn't change keeps its resolved
        // player_id instead of losing it back to "not yet decided" on every unrelated save.
        const currentSlots = pod.persistedId != null ? currentById.get(pod.persistedId)?.slots : undefined;
        return pod.slots.map((slot, slot_index) => {
          const base = {
            pod_ref: podRef(pod.key),
            slot_index,
            source_kind: 'seed' as const,
            source_seed: null as number | null,
            source_pod_ref: null as ReturnType<typeof podRef> | null,
            player_id: null as number | null,
          };
          if (slot.kind === 'seed') {
            return { ...base, source_seed: slot.seed, player_id: playerBySeed.get(slot.seed) ?? null };
          }
          if (slot.kind === 'advance') {
            const sourcePodRef = podRef(slot.sourcePodKey);
            const currentSlot = currentSlots?.find((s) => s.slot_index === slot_index);
            const resolvedFromSameSource =
              currentSlot?.source_kind === 'pod' &&
              sourcePodRef.kind === 'id' &&
              currentSlot.source_pod_id === sourcePodRef.value;
            return {
              ...base,
              source_kind: 'pod' as const,
              source_pod_ref: sourcePodRef,
              player_id: resolvedFromSameSource ? (currentSlot!.player_id ?? null) : null,
            };
          }
          return base;
        });
      });

      // A single DB-side transaction (`reconcile_gauntlet_draft()`) for the whole pod/slot shape
      // diff — delete removed pods, insert new ones, update changed ones, and rewrite touched
      // slots — so a failure partway through can't leave gauntlet_pods/gauntlet_pod_slots in a
      // state that matches neither the old shape nor the submitted draft. It also re-checks, in the
      // same transaction, whether any of the touched already-persisted pods materialized since this
      // function's initial read above (a concurrent match score landing via
      // `resolveAndPropagate()`) and skips deleting/rewriting those instead of clobbering real match
      // data — a check done in a separate query before this call couldn't fully close that race, since
      // materialization could still land in the gap between the check and the write. Returns the new
      // pods' temp-key -> real-id mapping (slot rows referencing a brand-new pod, as either the
      // owning pod or an advancement source, had to be resolved against ids that didn't exist yet
      // when this request was built) and which persisted pod ids it ended up skipping.
      const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc('reconcile_gauntlet_draft', {
        p_delete_pod_ids: toDelete,
        p_new_pods: newPods.map((pod) => ({
          temp_key: pod.key,
          season_id: gauntletSeasonId,
          round_number: pod.round_number,
          pod_index: pod.pod_index,
          advance_rule: pod.advance_rule,
          is_final: pod.is_final,
        })),
        p_updated_pods: changedExisting.map((pod) => ({
          id: pod.persistedId,
          advance_rule: pod.advance_rule,
          is_final: pod.is_final,
        })),
        p_slot_rewrite_pod_ids: updatedExisting.map((p) => p.persistedId!),
        p_slots: slots,
      });
      if (rpcErr) throw rpcErr;
      const result = rpcResult as { key_map: Record<string, number>; skipped_pod_ids: number[] };
      for (const [key, id] of Object.entries(result.key_map ?? {})) {
        keyToId.set(key, id);
      }
      for (const id of result.skipped_pod_ids ?? []) {
        const current = currentById.get(id);
        if (current) {
          warnings.push(`${groupLabel(current)} started playing while you were editing — your changes to it were skipped. Reload to see its current state.`);
        }
      }
    }

    // Materializing a now-ready pod is a separate step outside the transaction above, deliberately:
    // each call is already safe under partial failure or concurrency on its own (see
    // `materializePod()`'s optimistic-locking claim on `match1_id`), unlike the shape diff, which
    // has no such per-statement safety and needed the real transaction instead. Round order matters
    // here in principle (an earlier round's pod should materialize before a later one references
    // it), though in practice each pod's readiness only depends on its own 4 slots' already-persisted
    // `player_id` state, not on materialization order within this save.
    const touched = podsNeedingSlotWrite
      .map((pod) => ({ id: keyToId.get(pod.key)!, round_number: pod.round_number }))
      .sort((a, b) => a.round_number - b.round_number);
    // Computed once here rather than letting materializeIfReady() re-derive it via
    // regularSeasonIsDone() on every pod in the loop.
    const seasonDone = await isSeasonFullyPlayed(regularSeason.id, supabaseAdmin);
    let blockedByRegularSeason = false;
    for (const { id } of touched) {
      const outcome = await materializeIfReady(supabaseAdmin, id, seasonDone);
      if (outcome === 'regular-season-not-done') blockedByRegularSeason = true;
    }
    if (blockedByRegularSeason) {
      warnings.push(
        `${regularSeason.name} isn't complete yet, so fully-seeded pods are saved but not yet turned into real matches — they'll go live automatically once it is.`,
      );
    }
  } catch (err) {
    // The shape diff above is now one transaction, but materialization afterward is still a
    // separate step (see the comment above `touched`) — a failure there leaves a pod fully seeded
    // but not yet materialized, recoverable by re-saving or waiting for the next trigger to touch
    // it, but worth a persistent trace rather than only reaching the browser as a dropped request.
    const message = (err as Error).message;
    await recordOpsError(
      supabaseAdmin,
      'season',
      regularSeasonId,
      'gauntlet_manual_save',
      `Manual bracket save failed: ${message}. Reload and check the bracket before editing further.`,
    );
    throw err;
  }

  await clearOpsError(supabaseAdmin, 'season', regularSeasonId, 'gauntlet_manual_save');

  return { status: 'saved', gauntletSeasonId, warnings: warnings.length > 0 ? warnings : undefined };
}

export type SeedBandNames = { byes: string[]; playing: string[]; relegated: string[] };

export type SeedResult =
  | { status: 'seeded'; bands: SeedBandNames }
  | { status: 'no-shape' }
  | { status: 'already-seeded' }
  | { status: 'drift'; shapeSeedCount: number; currentCount: number };

/** Seeds an already-built (but unseeded) gauntlet bracket from the regular season's *current*
 * leaderboard order and materializes round 1. Shared by the admin seed route and
 * `checkSeasonCompletion()`'s auto-seed — both just need to interpret the result differently. */
export async function trySeedGauntlet(supabaseAdmin: SupabaseClient, regularSeasonId: number): Promise<SeedResult> {
  const regularSeason = await getSeason(regularSeasonId);
  if (!regularSeason || regularSeason.is_gauntlet) return { status: 'no-shape' };

  const gauntletSeason = await getLinkedGauntlet(regularSeason.name);
  if (!gauntletSeason) return { status: 'no-shape' };

  const existingRounds = await getGauntletRounds(gauntletSeason.id);
  if (existingRounds.length > 0) return { status: 'already-seeded' };

  const leaderboard = await getSeasonLeaderboard(regularSeasonId);
  const N = leaderboard.length;

  // round1.length + byes.length is the shape's persisted seed count: the qualifiers it seats.
  const bands = await getSeedBands(supabaseAdmin, gauntletSeason.id, N);
  const shapeSeedCount = bands.round1.length + bands.byes.length;
  if (shapeSeedCount === 0) return { status: 'no-shape' };
  // A bracket planned from settings was planned for the field its stored phase names; a bracket with
  // no stored phase was built as the standard gauntlet, which seats that standard's qualifier count
  // for the field. A bracket locked in from the pod editor seats the top seeds it places, so it seeds
  // any field that still holds them.
  const phase = storedPlayoffsPhase(gauntletSeason);
  const drifted = phase?.shape === 'custom'
    ? shapeSeedCount > N
    : phase ? phase.fieldSize !== N : defaultPlayoffsSettings(N)?.qualifiers !== shapeSeedCount;
  if (drifted) return { status: 'drift', shapeSeedCount, currentCount: N };

  await seedBracket(supabaseAdmin, gauntletSeason.id, playerBySeedFromLeaderboard(leaderboard));

  const nameBySeed = new Map(leaderboard.map((row, i) => [i + 1, row.player_name]));
  const toNames = (seeds: number[]) => seeds.map((seed) => nameBySeed.get(seed)!);

  await clearOpsError(supabaseAdmin, 'season', regularSeasonId, 'gauntlet_seed');

  return {
    status: 'seeded',
    bands: { byes: toNames(bands.byes), playing: toNames(bands.round1), relegated: toNames(bands.dropped) },
  };
}
