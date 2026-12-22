/**
 * The playoffs phase of a season: the gauntlet, which crowns one champion from the top of the regular
 * season's standings. Pure, like `season-format.ts` (the regular phase's planner): settings and a
 * field size in, a bracket plan (`BracketPlan`, `gauntlet-bracket.ts`) or the reasons it can't be
 * built out. Nothing here reads or writes the database.
 *
 * Settings (`PlayoffsSettings`):
 * - `qualifiers` — how many of the regular season's top seeds play; the rest are the plan's `drops`.
 * - `rounds` — the rounds before the final, in order. Each round seats every survivor of the round
 *   before it, plus the lowest-ranked seeds still resting, until its pods are full; the top seeds
 *   rest. The seated players are ranked (resting seeds best first, then the survivors in pod order —
 *   a survivor's seed isn't known until the round before it is played) and dealt into pods of four
 *   by the round's `seating`, the same `draftDivisions()` orders the regular phase drafts divisions
 *   by: `tiered` (the best four together, then the next four), `snake` or `straight`. Each pod
 *   plays two games over two different team splits, so exactly one player goes 2-0 and one 0-2; its
 *   advance rule decides who survives: `single` (only the 2-0) or `wildcard` (all but the 0-2).
 * - The final is the four players left after the last round: its 2-0 is the champion.
 * - `podPairing` — how a pod's four players split into its two games' teams (`PodPairing`):
 *   `seed-advantage` (the best seed partners the second seed, then the third) or `balanced` (the
 *   schedule engine picks the two splits with the most even games, `pod-games.ts`).
 * - `veto` — the pick/ban format of every match in the gauntlet: a `VETO_FORMATS` name (`veto.ts`),
 *   which `replace_gauntlet_shape()` also stores in the playoffs phase's `veto_format`.
 *
 * `defaultPlayoffsSettings()` gives the standard gauntlet for a field size: the shapes listed in
 * docs/architecture.md's gauntlet table, which `buildGauntletBracket()` builds.
 */

import { draftDivisions, type DealOrder } from './draft-order';
import { isVetoFormatName, type VetoFormatName } from './veto';
import type { AdvanceRule, BracketPlan, PodPlan, PodSlotPlan } from './gauntlet-bracket';

/** How a round's seated players are dealt into its pods — the `draftDivisions()` orders. */
export type PlayoffsSeating = DealOrder;

export interface PlayoffsRound {
  /** One entry per pod, pod 1 first: who survives it. */
  pods: AdvanceRule[];
  seating: PlayoffsSeating;
}

/** How a pod's four players split into teams for its two games. */
export type PodPairing = 'seed-advantage' | 'balanced';
export const POD_PAIRINGS: readonly PodPairing[] = ['seed-advantage', 'balanced'];

/** The standard gauntlet's pod pairing and pick/ban format — also what a gauntlet that stores no
 *  playoffs phase plays. */
export const STANDARD_PAIRING_AND_VETO: Pick<PlayoffsSettings, 'podPairing' | 'veto'> = { podPairing: 'seed-advantage', veto: 'gauntlet' };

export interface PlayoffsSettings {
  qualifiers: number;
  /** The rounds before the final, round 1 first. */
  rounds: PlayoffsRound[];
  podPairing: PodPairing;
  veto: VetoFormatName;
}

/** The field sizes the standard gauntlet has a shape for. */
export const PLAYOFFS_MIN_FIELD = 4;
export const PLAYOFFS_MAX_FIELD = 20;
/** Every pod, the final included, seats four. */
export const POD_SIZE = 4;

/** Players a pod sends on to the next round. */
export function survivorsOf(rule: AdvanceRule): number {
  return rule === 'single' ? 1 : 3;
}

function round(pods: AdvanceRule[], seating: PlayoffsSeating): PlayoffsRound {
  return { pods, seating };
}

/** The standard gauntlet for a regular season of `fieldSize` players, or null outside
 * `PLAYOFFS_MIN_FIELD`-`PLAYOFFS_MAX_FIELD`:
 * - 4: the final alone.
 * - 5-7: a rest ladder — one wildcard pod a round over the lowest-seeded live players, until four
 *   remain.
 * - 8: a wildcard pod (seeds 1-4) and a single pod (5-8) feed the final.
 * - 9-11: nine qualify; a wildcard pod (2-5) and a single pod (6-9) while seed 1 rests, then a
 *   wildcard pod over the four survivors.
 * - 12: eleven qualify; two single pods snaked over seeds 4-11, then a wildcard pod over seeds 2-3
 *   and the two survivors.
 * - 13-19: thirteen qualify; three single pods snaked over seeds 2-13, and seed 1 rests to the final.
 * - 20: sixteen qualify; four single pods snaked over seeds 1-16.
 * Every standard gauntlet plays the `gauntlet` pick/ban format. */
export function defaultPlayoffsSettings(fieldSize: number): PlayoffsSettings | null {
  const settings = (qualifiers: number, rounds: PlayoffsRound[]): PlayoffsSettings => ({ qualifiers, rounds, ...STANDARD_PAIRING_AND_VETO });
  if (!Number.isInteger(fieldSize) || fieldSize < PLAYOFFS_MIN_FIELD || fieldSize > PLAYOFFS_MAX_FIELD) return null;
  if (fieldSize <= 7) return settings(fieldSize, Array.from({ length: fieldSize - 4 }, () => round(['wildcard'], 'tiered')));
  if (fieldSize === 8) return settings(8, [round(['wildcard', 'single'], 'tiered')]);
  if (fieldSize <= 11) return settings(9, [round(['wildcard', 'single'], 'tiered'), round(['wildcard'], 'tiered')]);
  if (fieldSize === 12) return settings(11, [round(['single', 'single'], 'snake'), round(['wildcard'], 'tiered')]);
  if (fieldSize <= 19) return settings(13, [round(['single', 'single', 'single'], 'snake')]);
  return settings(16, [round(['single', 'single', 'single', 'single'], 'snake')]);
}

/** Why `settings` can't make a bracket for `fieldSize` players; empty when it can. */
export function playoffsIssues(fieldSize: number, settings: PlayoffsSettings): string[] {
  const issues: string[] = [];
  const { qualifiers, rounds } = settings;
  if (!Number.isInteger(qualifiers) || qualifiers < POD_SIZE) issues.push(`At least ${POD_SIZE} players must qualify.`);
  else if (qualifiers > fieldSize) issues.push(`${qualifiers} can't qualify from a field of ${fieldSize}.`);
  if (issues.length > 0) return issues;

  let resting = qualifiers;
  let survivors = 0;
  rounds.forEach((r, i) => {
    const name = `Round ${i + 1}`;
    const seats = r.pods.length * POD_SIZE;
    if (r.pods.length === 0) issues.push(`${name} has no pods.`);
    else if (seats < survivors) issues.push(`${name} seats ${seats}, but ${survivors} survive the round before it; every survivor plays the next round.`);
    else if (seats > resting + survivors) issues.push(`${name} seats ${seats}, but only ${resting + survivors} players are still in.`);
    resting -= Math.max(0, seats - survivors);
    survivors = r.pods.reduce((sum, rule) => sum + survivorsOf(rule), 0);
  });
  const left = resting + survivors;
  if (issues.length === 0 && left !== POD_SIZE) {
    issues.push(`The final needs ${POD_SIZE} players, but ${left} are left after the last round.`);
  }
  return issues;
}

/** A player still in, as a plan sees them: a qualifier who hasn't played yet, or one of a pod's survivors. */
type Entrant = { kind: 'seed'; seed: number } | { kind: 'pod'; round: number; podIndex: number };

function toSlots(entrants: Entrant[]): PodSlotPlan[] {
  return entrants.map((e, i) => {
    const slot_index = i as PodSlotPlan['slot_index'];
    return e.kind === 'seed'
      ? { slot_index, source_kind: 'seed', source_seed: e.seed }
      : { slot_index, source_kind: 'pod', source_round: e.round, source_pod_index: e.podIndex };
  });
}

/** The bracket `settings` make for a regular season of `fieldSize` players. Throws with the
 * reasons when `playoffsIssues()` refuses the settings. */
export function buildPlayoffsBracket(fieldSize: number, settings: PlayoffsSettings): BracketPlan {
  const issues = playoffsIssues(fieldSize, settings);
  if (issues.length > 0) throw new Error(`buildPlayoffsBracket: ${issues.join(' ')}`);

  const pods: PodPlan[] = [];
  // Resting seeds, best first, and the survivors the next round must seat, in pod order.
  let resting = Array.from({ length: settings.qualifiers }, (_, i) => i + 1);
  let survivors: Entrant[] = [];
  settings.rounds.forEach((r, i) => {
    const roundNumber = i + 1;
    const fromRest = r.pods.length * POD_SIZE - survivors.length;
    const seated: Entrant[] = [...resting.slice(resting.length - fromRest).map((seed): Entrant => ({ kind: 'seed', seed })), ...survivors];
    resting = resting.slice(0, resting.length - fromRest);

    // draftDivisions() deals ids; deal positions in the seated ranking and map them back.
    const dealt = draftDivisions(seated.map((_, k) => k), r.pods.map(() => POD_SIZE), r.seating);
    survivors = [];
    dealt.forEach((positions, podIndex) => {
      const rule = r.pods[podIndex];
      pods.push({ round_number: roundNumber, pod_index: podIndex, advance_rule: rule, is_final: false, slots: toSlots(positions.map((k) => seated[k])) });
      for (let s = 0; s < survivorsOf(rule); s++) survivors.push({ kind: 'pod', round: roundNumber, podIndex });
    });
  });

  const finalists: Entrant[] = [...resting.map((seed): Entrant => ({ kind: 'seed', seed })), ...survivors];
  pods.push({ round_number: settings.rounds.length + 1, pod_index: 0, advance_rule: 'single', is_final: true, slots: toSlots(finalists) });

  const drops = Array.from({ length: fieldSize - settings.qualifiers }, (_, i) => settings.qualifiers + 1 + i);
  return { pods, games: pods.length * 2, drops };
}

/** The playoffs settings as the playoffs phase stores them (`season_phases.format_settings`): its settings and the
 * regular-season field size its bracket was built for. A bracket planned from its settings is refused
 * seeding once the field has changed size (`trySeedGauntlet()`), since the settings were chosen for the
 * field they were built from.
 *
 * `shape: 'custom'` marks a bracket the admin locked in from the pod editor (`lockInCustomBracket()`,
 * `gauntlet-engine.ts`): its pods are the editor's, so `settings.rounds` is empty and only
 * `settings.qualifiers` (the top seeds its pods place), `podPairing` and `veto` describe it. It seeds
 * for any field that still holds its qualifiers. */
export interface PlayoffsPhase {
  kind: 'playoffs';
  fieldSize: number;
  settings: PlayoffsSettings;
  shape?: 'custom';
}

/** Whether a stored bracket no longer fits the regular season's field of `fieldSize` players, so it
 * can't be seeded (`trySeedGauntlet()`). `seedCount` is how many seeds the bracket places.
 * - Locked in from the pod editor: it seats the top seeds it places, so it fits any field that still
 *   holds them.
 * - Planned from settings: it fits only the field its phase was planned for.
 * - No stored phase: it was built as the standard gauntlet, so it fits a field whose standard seats
 *   as many seeds. */
export function bracketDrifted(phase: PlayoffsPhase | null, fieldSize: number, seedCount: number): boolean {
  if (phase?.shape === 'custom') return seedCount > fieldSize;
  if (phase) return phase.fieldSize !== fieldSize;
  return defaultPlayoffsSettings(fieldSize)?.qualifiers !== seedCount;
}

/** The settings every gauntlet's matches play by, whatever its bracket: its pod pairing and pick/ban
 *  format, picked out of `from` — the part a bracket's replacement keeps or takes on. */
export function pairingAndVeto(from: Pick<PlayoffsSettings, 'podPairing' | 'veto'>): Pick<PlayoffsSettings, 'podPairing' | 'veto'> {
  return { podPairing: from.podPairing, veto: from.veto };
}

/** The phase a pod-editor bracket placing seeds 1-`qualifiers` is stored with. Its pick/ban format and
 * pod pairing come from `previous` (the gauntlet's stored settings), else the standard gauntlet's. */
export function customPlayoffsPhase(
  fieldSize: number,
  qualifiers: number,
  previous: Pick<PlayoffsSettings, 'podPairing' | 'veto'> | null,
): PlayoffsPhase {
  return {
    kind: 'playoffs',
    fieldSize,
    shape: 'custom',
    settings: {
      qualifiers,
      rounds: [],
      ...pairingAndVeto(previous ?? STANDARD_PAIRING_AND_VETO),
    },
  };
}

const ADVANCE_RULES: readonly AdvanceRule[] = ['single', 'wildcard'];
const SEATINGS: readonly PlayoffsSeating[] = ['tiered', 'snake', 'straight'];

/** True when `value` has the shape of a `PlayoffsSettings` — a stored value is checked on read. */
export function isPlayoffsSettings(value: unknown): value is PlayoffsSettings {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  return (
    Number.isInteger(s.qualifiers) &&
    POD_PAIRINGS.includes(s.podPairing as PodPairing) &&
    isVetoFormatName(s.veto) &&
    Array.isArray(s.rounds) &&
    s.rounds.every((r: unknown) => {
      if (typeof r !== 'object' || r === null) return false;
      const round = r as Record<string, unknown>;
      return (
        Array.isArray(round.pods) &&
        round.pods.every((rule: unknown) => ADVANCE_RULES.includes(rule as AdvanceRule)) &&
        SEATINGS.includes(round.seating as PlayoffsSeating)
      );
    })
  );
}

/** The settings a playoffs phase stores, or null when it stores none (a hand-built bracket). */
export function storedPlayoffsPhase(season: { format_settings: unknown }): PlayoffsPhase | null {
  const v = season.format_settings;
  if (typeof v !== 'object' || v === null) return null;
  const phase = v as Record<string, unknown>;
  if (phase.kind !== 'playoffs' || !Number.isInteger(phase.fieldSize) || !isPlayoffsSettings(phase.settings)) return null;
  if (phase.shape !== undefined && phase.shape !== 'custom') return null;
  return v as PlayoffsPhase;
}
