/**
 * Gauntlet bracket plans, on abstract seed numbers (1..N, seed 1 = canonical-sort leader) — the caller
 * maps seeds to player_ids from the paired regular season's leaderboard order. A plan comes from
 * playoffs settings (`buildPlayoffsBracket()`, `playoffs-format.ts`); `buildGauntletBracket()` is the
 * standard gauntlet, from `defaultPlayoffsSettings()`. See docs/calculations.md#canonical-gauntlet-ranking
 * and `canonicalGauntletRankMap` in gauntlet-ranking.ts for the read-path contract a bracket must
 * satisfy: the final pod is the sole pod in the maximum round_number, and an eliminated player's last
 * appearance is the round they lost (both hold for every plan the settings make). The reference
 * oracle in gauntlet-bracket.test.ts pins the standard shapes.
 */

import { buildPlayoffsBracket, defaultPlayoffsSettings, PLAYOFFS_MAX_FIELD, PLAYOFFS_MIN_FIELD } from './playoffs-format';

/** The field sizes the standard gauntlet (`buildGauntletBracket()`) has a shape for. */
export const GAUNTLET_MIN_QUALIFIERS = PLAYOFFS_MIN_FIELD;
export const GAUNTLET_MAX_QUALIFIERS = PLAYOFFS_MAX_FIELD;

export type AdvanceRule = 'single' | 'wildcard';

export interface PodSlotPlan {
  slot_index: 0 | 1 | 2 | 3;
  source_kind: 'seed' | 'pod';
  source_seed?: number;
  source_round?: number;
  source_pod_index?: number;
}

export interface PodPlan {
  round_number: number;
  pod_index: number;
  advance_rule: AdvanceRule;
  is_final: boolean;
  slots: PodSlotPlan[];
}

export interface BracketPlan {
  pods: PodPlan[];
  games: number;
  drops: number[];
}

/** The standard gauntlet for a regular season of `N` players: the bracket `defaultPlayoffsSettings()`
 * (`playoffs-format.ts`) gives for that field. Throws outside `GAUNTLET_MIN_QUALIFIERS`-
 * `GAUNTLET_MAX_QUALIFIERS` rather than guessing a shape. */
export function buildGauntletBracket(N: number): BracketPlan {
  const settings = defaultPlayoffsSettings(N);
  if (!settings) throw new Error(`buildGauntletBracket: unsupported qualifier count N=${N} (supported: ${GAUNTLET_MIN_QUALIFIERS}-${GAUNTLET_MAX_QUALIFIERS})`);
  return buildPlayoffsBracket(N, settings);
}

/** Where a single seed would land if the bracket were built right now. */
export type SeedPlacement =
  | { qualifies: false }
  | { qualifies: true; round: number; podIndex: number; isFinal: boolean; isBye: boolean };

/** A pod as seed placement reads it — a planned pod (`PodPlan`) or a stored one (`BracketPod`). */
type PlacementPod = {
  round_number: number;
  pod_index: number;
  is_final: boolean;
  slots: { source_kind: 'seed' | 'pod'; source_seed?: number | null }[];
};

/**
 * Every seed's fate in a bracket shape, keyed by seed number, for a field of `fieldSize` players: a
 * seed either owns one 'seed'-sourced slot somewhere in the shape, or doesn't qualify. Works for any
 * shape — a planned one or a stored, still-unseeded one — and the caller maps seeds to players from
 * the regular season's current standings (seed 1 = canonical-sort leader). `isBye` is true only when
 * the seed's slot is in the final pod itself (a live player who rests all the way to the final); a
 * seed placed in an intermediate round still plays that round, so it isn't a bye.
 */
export function seedPlacementsBySeed(pods: PlacementPod[], fieldSize: number): Map<number, SeedPlacement> {
  const placements = new Map<number, SeedPlacement>();
  for (let seed = 1; seed <= fieldSize; seed++) placements.set(seed, { qualifies: false });
  for (const pod of pods) {
    for (const slot of pod.slots) {
      if (slot.source_kind !== 'seed' || slot.source_seed == null) continue;
      placements.set(slot.source_seed, {
        qualifies: true,
        round: pod.round_number,
        podIndex: pod.pod_index,
        isFinal: pod.is_final,
        isBye: pod.round_number > 1 && pod.is_final,
      });
    }
  }
  return placements;
}

/** Projects every seed's fate in the standard gauntlet for `qualifierCount` players
 * (`seedPlacementsBySeed()` over `buildGauntletBracket()`), or `null` outside its supported range
 * (4-20) — there's no shape to project. */
export function projectGauntletSeeding(qualifierCount: number): Map<number, SeedPlacement> | null {
  let plan: BracketPlan;
  try {
    plan = buildGauntletBracket(qualifierCount);
  } catch {
    return null;
  }
  return seedPlacementsBySeed(plan.pods, qualifierCount);
}

/**
 * Reads seed placement straight off a real, materialized bracket shape instead of projecting one —
 * a seed-sourced slot's round/pod tells you everything `projectGauntletSeeding()` would otherwise
 * compute, just sourced from `gauntlet_pod_slots` rather than `buildGauntletBracket()`. Keyed by
 * `player_id` (not seed number, unlike `projectGauntletSeeding()`) since a real slot already carries
 * one — no separate seed-to-player lookup needed. There's no "won't qualify" case here: a real
 * bracket's pods only ever contain players who already qualified into it. `isBye` is true only for a
 * seed-sourced slot in the final pod itself — a seed placed directly into an intermediate round still
 * plays that round, so it isn't a bye.
 */
export function seedPlacementsByPlayer(pods: { round_number: number; pod_index: number; is_final: boolean; slots: { source_kind: 'seed' | 'pod'; player_id: number | null }[] }[]): Map<number, SeedPlacement> {
  const placements = new Map<number, SeedPlacement>();
  for (const pod of pods) {
    for (const slot of pod.slots) {
      if (slot.source_kind !== 'seed' || slot.player_id == null) continue;
      placements.set(slot.player_id, {
        qualifies: true,
        round: pod.round_number,
        podIndex: pod.pod_index,
        isFinal: pod.is_final,
        isBye: pod.round_number > 1 && pod.is_final,
      });
    }
  }
  return placements;
}

export interface PreviewSlot {
  slot_index: number;
  source_kind: 'seed' | 'pod';
  source_seed: number | null;
  source_pod_id: number | null;
  player_id: null;
  player_name: null;
}

export interface PreviewPod {
  id: number;
  round_number: number;
  pod_index: number;
  advance_rule: AdvanceRule;
  is_final: boolean;
  played: false;
  materialized: false;
  slots: PreviewSlot[];
}

/** Renders a freshly-computed (not yet persisted) bracket plan into the same shape
 * `getGauntletBracketShape()` reads back from the database, so `GauntletBracketDiagram` can preview
 * a plan before anything is written. Synthesizes sequential ids for pods since none exist yet —
 * stable within one plan, not meaningful across calls or once the shape is actually persisted. */
export function planToPreviewPods(plan: BracketPlan): PreviewPod[] {
  const idByKey = new Map<string, number>();
  const key = (round: number, index: number) => `${round}:${index}`;
  plan.pods.forEach((pod, i) => idByKey.set(key(pod.round_number, pod.pod_index), i + 1));

  return plan.pods.map((pod) => ({
    id: idByKey.get(key(pod.round_number, pod.pod_index))!,
    round_number: pod.round_number,
    pod_index: pod.pod_index,
    advance_rule: pod.advance_rule,
    is_final: pod.is_final,
    played: false,
    materialized: false,
    slots: pod.slots.map((slot) => ({
      slot_index: slot.slot_index,
      source_kind: slot.source_kind,
      source_seed: slot.source_kind === 'seed' ? (slot.source_seed ?? null) : null,
      source_pod_id:
        slot.source_kind === 'pod' ? (idByKey.get(key(slot.source_round!, slot.source_pod_index!)) ?? null) : null,
      player_id: null,
      player_name: null,
    })),
  }));
}
