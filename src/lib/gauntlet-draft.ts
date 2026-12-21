/**
 * Pure, DB-free model for the gauntlet pod editor. A `DraftPod[]` is the client-side working copy the
 * admin edits — round/pod/slot structure mirrors `gauntlet_pods`/`gauntlet_pod_slots` exactly (see
 * `getGauntletBracketShape()` in `queries.ts`), but every pod carries a stable `key` (not yet a real
 * id for a brand-new pod) and every slot is either still empty, a directly-picked *seed number*, or
 * an as-yet-unresolved reference to an earlier pod's Nth survivor. Nothing here talks to the
 * database: `lockInCustomBracket()` in `gauntlet-engine.ts` writes an unseeded bracket's whole draft
 * at once, and `saveManualDraft()` reconciles a repair to a seeded one.
 *
 * A seed slot's driving data is the seed *number*, not a player id — the admin picks "Seed 3", not
 * a specific person, and the current name shown next to it is a reference guide only. An admin locks
 * in every round at once, placing the top seeds (`lockInIssues()`), and the bracket is seeded from the
 * final standings like a generated one (`trySeedGauntlet()`).
 */

import type { BracketPlan, AdvanceRule } from './gauntlet-bracket';
import { survivorsOf } from './playoffs-format';
import type { BracketPod, BracketSlot } from './stage-types';

export type { AdvanceRule };

export type DraftSlot =
  | { kind: 'empty' }
  | { kind: 'seed'; seed: number }
  | { kind: 'advance'; sourcePodKey: string; ordinal: number };

export interface DraftPod {
  /** Stable client-side identity. A persisted pod uses `String(persistedId)`; a brand-new pod gets
   * one minted at "Add Pod" time (e.g. a counter or `crypto.randomUUID()`) — never recomputed from
   * round/pod_index, so reordering or editing a pod never invalidates anything that references it. */
  key: string;
  persistedId: number | null;
  /** True once this pod's matches already exist (`match1_id` set) — read-only in the editor. */
  materialized: boolean;
  round_number: number;
  pod_index: number;
  advance_rule: AdvanceRule;
  is_final: boolean;
  /** Always length 4. */
  slots: DraftSlot[];
  /** Materialized pods only: the actual player occupying each slot index, frozen at the real match's
   *  creation time — never re-resolved against current standings, since the real match already has
   *  real, fixed participants regardless of how the standings move afterward. `null` for a
   *  'pod'-sourced slot (nothing to show beyond the advancement itself). `undefined` (rather than
   *  this array) for an unmaterialized pod, whose occupants are always derived live from `slots`
   *  instead. */
  materializedOccupants?: ({ playerId: number; playerName: string } | null)[];
}


export function emptyDraftPod(key: string, round_number: number, pod_index: number): DraftPod {
  return {
    key,
    persistedId: null,
    materialized: false,
    round_number,
    pod_index,
    advance_rule: 'wildcard',
    is_final: false,
    slots: [{ kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }, { kind: 'empty' }],
  };
}

/** Human name for a pod, shared by the diagram and the editor's slot picker so both read
 * "Round 1 Group 1 Winner" / "2nd-best seed of Round 1 Group 2" identically. Groups are 1-indexed for
 * display; `pod_index` is 0-indexed. */
export function groupLabel(pod: { round_number: number; pod_index: number; is_final: boolean }): string {
  return pod.is_final ? 'the Final' : `Round ${pod.round_number} Group ${pod.pod_index + 1}`;
}

/** The "advances from this pod" label — "Round 1 Group 1 Winner", or "Final Winner" for the pod with
 * the bracket's one final. Deliberately not built off `groupLabel()`'s own "the Final" text (which
 * reads fine mid-sentence, e.g. "beyond the Final's capacity", but not as a standalone label). Shared
 * by `pendingSlotLabel()` and `availableAdvancements()`, the two single-advance ("this pod sends
 * exactly one survivor on") label sites. */
function winnerLabel(pod: { round_number: number; pod_index: number; is_final: boolean }): string {
  return pod.is_final ? 'Final Winner' : `${groupLabel(pod)} Winner`;
}

const SEED_RANKS = ['best seed', '2nd-best seed', '3rd-best seed'];
/** Which survivor of a multi-advance pod a slot takes: the 0-based `ordinal` read as a rank among the
 * survivors' original tournament seeds ("best seed", "2nd-best seed", …), the order
 * `assignSurvivorsToSlots()` fills them in. */
export function seedRankPhrase(ordinal: number): string {
  return SEED_RANKS[ordinal] ?? `${ordinal + 1}th-best seed`;
}

/** "Best seed of Round 1 Group 2" — the label for one survivor of a pod that sends several onward. */
function advanceLabel(pod: { round_number: number; pod_index: number; is_final: boolean }, ordinal: number): string {
  const phrase = seedRankPhrase(ordinal);
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)} of ${groupLabel(pod)}`;
}

/** Derives a stable 0-based ordinal for every pod-sourced slot among all slots fed by the same
 * source pod, in (round_number, pod_index, slot_index) order — the order `assignSurvivorsToSlots()`
 * hands the source pod's survivors out in — the same derivation
 * `GauntletBracketDiagram` uses for display labels, shared here so a freshly-loaded persisted shape
 * (which has no stored ordinal — the DB doesn't track "which survivor" a slot expects, only that
 * it's fed by a given source pod) gets the identical assignment. Keyed by `${consumingPodId}:${slot_index}`. */
export function computeAdvanceOrdinals(pods: BracketPod[]): Map<string, number> {
  const bySource = new Map<number, { podId: number; slotIndex: number }[]>();
  const ordered = [...pods].sort((a, b) => a.round_number - b.round_number || a.pod_index - b.pod_index);
  for (const pod of ordered) {
    for (const slot of [...pod.slots].sort((a, b) => a.slot_index - b.slot_index)) {
      if (slot.source_kind === 'pod' && slot.source_pod_id != null) {
        const list = bySource.get(slot.source_pod_id) ?? [];
        list.push({ podId: pod.id, slotIndex: slot.slot_index });
        bySource.set(slot.source_pod_id, list);
      }
    }
  }
  const result = new Map<string, number>();
  for (const list of bySource.values()) {
    list.forEach((entry, i) => result.set(`${entry.podId}:${entry.slotIndex}`, i));
  }
  return result;
}

/** Which advancing player fills which downstream slot of a finished pod. Survivors are ranked by
 * original tournament seed (`seedByPlayerId()`, best first; an unseeded player sorts last, then by
 * player id) and the downstream slots by (round_number, pod_index, slot_index) of the pod they
 * belong to — the order `computeAdvanceOrdinals()` labels them in — so the Nth-best seed takes the
 * slot labelled `seedRankPhrase(N)`. Pairs up to the shorter of the two lists. */
export function assignSurvivorsToSlots(
  survivors: number[],
  seedByPlayer: Map<number, number>,
  slots: { id: number; pod_id: number; slot_index: number }[],
  pods: { id: number; round_number: number; pod_index: number }[],
): { slotId: number; playerId: number }[] {
  const podsById = new Map(pods.map((p) => [p.id, p]));
  const seedOf = (playerId: number) => seedByPlayer.get(playerId) ?? Infinity;
  const rankedPlayers = [...survivors].sort((a, b) => (seedOf(a) === seedOf(b) ? a - b : seedOf(a) - seedOf(b)));
  const orderedSlots = [...slots].sort((a, b) => {
    const pa = podsById.get(a.pod_id);
    const pb = podsById.get(b.pod_id);
    return (
      (pa?.round_number ?? Number.MAX_SAFE_INTEGER) - (pb?.round_number ?? Number.MAX_SAFE_INTEGER) ||
      (pa?.pod_index ?? Number.MAX_SAFE_INTEGER) - (pb?.pod_index ?? Number.MAX_SAFE_INTEGER) ||
      a.slot_index - b.slot_index
    );
  });
  const count = Math.min(rankedPlayers.length, orderedSlots.length);
  return Array.from({ length: count }, (_, i) => ({ slotId: orderedSlots[i].id, playerId: rankedPlayers[i] }));
}

/** A bracket shape's pods keyed by id — the lookup both `GauntletBracketDiagram` and
 * `GauntletRoundsList` need to resolve a pod-sourced slot's `source_pod_id` back to the pod itself
 * (for `pendingSlotLabel()`'s "... Winner" naming and, in the diagram, drawing the connector
 * line). */
export function podsById(pods: BracketPod[]): Map<number, BracketPod> {
  return new Map(pods.map((p) => [p.id, p]));
}

/** Every player's original tournament seed, keyed by player_id, derived from a season's own
 * 'seed'-sourced slots — the entry point every occupant traces back to, whether round 1 or a later
 * bye. The single derivation shared by `getSeedByPlayer()` (gauntlet-engine.ts, ranking a pod's
 * occupants to pair its two real games) and `slotRank()` below (ranking a pod's slots for display),
 * so the order games get generated in and the order they're shown in can never drift apart. */
export function seedByPlayerId(slots: Pick<BracketSlot, 'source_kind' | 'source_seed' | 'player_id'>[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const slot of slots) {
    if (slot.source_kind === 'seed' && slot.player_id != null && slot.source_seed != null) {
      map.set(slot.player_id, slot.source_seed);
    }
  }
  return map;
}

/** A slot's rank for "best to worst" display ordering — its own seed number for a direct seed pick,
 * or (once a 'pod'-sourced advancement slot resolves) the occupant's original seed via
 * `seedByPlayerId()`. `Infinity` for a still-unresolved slot, so unknowns always sort last. Matches
 * `materializePod()`'s own occupant ranking, so a pod's slots always read in the same order its two
 * games actually get paired. */
export function slotRank(slot: BracketSlot, seedByPlayer: Map<number, number>): number {
  if (slot.source_kind === 'seed' && slot.source_seed != null) return slot.source_seed;
  return slot.player_id != null ? (seedByPlayer.get(slot.player_id) ?? Infinity) : Infinity;
}

/** Whether a not-yet-materialized pod might still turn out to involve the given player once it
 * resolves — only false once some slot is positively known to be someone else and none are them yet;
 * a pod with nothing resolved at all always might still be theirs (e.g. they're still alive in an
 * earlier pod this one is waiting on). The "should a pending pod still show under 'My games only'"
 * check, shared by `GauntletRoundsList` (which pod to render) and `SeasonTabView` (which round to
 * keep from being filtered away entirely when none of its *real* matches involve the player). */
export function podMightBeMine(pod: BracketPod, playerId: number): boolean {
  const anyResolved = pod.slots.some((s) => s.player_id != null);
  const mineResolved = pod.slots.some((s) => s.player_id === playerId);
  return !anyResolved || mineResolved;
}

/** Whether a persisted bracket shape is seeded: a slot holds a player or a pod has matches. From then
 * on the pod editor only repairs it (`saveManualDraft()`); before, it locks in the whole bracket
 * (`lockInCustomBracket()`). */
export function isBracketSeeded(pods: BracketPod[]): boolean {
  return pods.some((pod) => pod.materialized || pod.slots.some((slot) => slot.player_id != null));
}

/** Describes a slot whose occupant isn't decided yet, without ever surfacing a bare "TBD" — a seed
 * slot names the seed, and a pod-sourced slot names the pod it comes from plus, for a pod that sends
 * more than one survivor onward, which of those survivors ("First"/"Second"/...) this slot expects.
 * `ordinal` is this slot's 0-based position among every slot fed by the same source pod, from
 * `computeAdvanceOrdinals()`. `seedNames` (seed number → player name, from the paired regular
 * season's *current* standings) fills in who that seed would be today — only ever shown before the
 * bracket is actually seeded, since a seeded slot already has its own `player_name` and never reaches
 * this function. Shared by `GauntletBracketDiagram` (the Groups tab) and `GauntletRoundsList` (the
 * Schedule tab's pending-pod placeholders) so an undecided slot reads identically in both. */
export function pendingSlotLabel(
  slot: BracketSlot,
  sourcePod: BracketPod | undefined,
  ordinal: number,
  seedNames?: Map<number, string>,
): string {
  if (slot.source_kind === 'seed' && slot.source_seed != null) {
    const name = seedNames?.get(slot.source_seed);
    return name ? `Seed ${slot.source_seed} (${name})` : `Seed ${slot.source_seed}`;
  }
  if (slot.source_kind === 'pod' && sourcePod) {
    if (survivorsOf(sourcePod.advance_rule) <= 1) return winnerLabel(sourcePod);
    return advanceLabel(sourcePod, ordinal);
  }
  return 'TBD';
}

/** Loads an already-persisted bracket shape (unseeded or seeded, generated or locked in from the
 * editor) into the editor's draft form. A seed slot's driving data is its seed number
 * (`source_seed`), whether or not a player holds it yet. For a materialized pod specifically, the
 * real occupant is *also* captured into `materializedOccupants` so the (read-only) editor shows
 * who's actually in the real match, not whoever the seed number currently resolves to. */
export function fromPersistedShape(pods: BracketPod[]): DraftPod[] {
  const ordinals = computeAdvanceOrdinals(pods);
  return pods.map((pod) => {
    const sortedSlots = [...pod.slots].sort((a, b) => a.slot_index - b.slot_index);
    return {
      key: String(pod.id),
      persistedId: pod.id,
      materialized: pod.materialized,
      round_number: pod.round_number,
      pod_index: pod.pod_index,
      advance_rule: pod.advance_rule,
      is_final: pod.is_final,
      slots: sortedSlots.map((slot): DraftSlot => {
        // Check 'pod'-sourced before player_id: resolveAndPropagate() fills in a downstream slot's
        // player_id the moment its feeder pod resolves, independent of whether the rest of *this*
        // pod is filled yet — so an advancement slot can have a real player_id long before this pod
        // materializes. Checking player_id first would misread that as an (unrepresentable, since it
        // has no source_seed) direct pick and drop it to 'empty', losing a real, already-decided
        // survivor the instant the admin reopens the editor.
        if (slot.source_kind === 'pod' && slot.source_pod_id != null) {
          const ordinal = ordinals.get(`${pod.id}:${slot.slot_index}`) ?? 0;
          return { kind: 'advance', sourcePodKey: String(slot.source_pod_id), ordinal };
        }
        if (slot.source_kind === 'seed' && slot.source_seed != null) {
          return { kind: 'seed', seed: slot.source_seed };
        }
        return { kind: 'empty' };
      }),
      materializedOccupants: pod.materialized
        ? sortedSlots.map((slot) =>
            slot.player_id != null ? { playerId: slot.player_id, playerName: slot.player_name ?? '' } : null,
          )
        : undefined,
    };
  });
}

/** Loads a fresh (not yet persisted) planned bracket (`buildPlayoffsBracket()`) into the editor's
 * draft form, its abstract seed numbers carried straight over. The manual page starts from the
 * standard gauntlet for the field this way when the season has no gauntlet yet. */
export function fromGeneratedPlan(plan: BracketPlan): DraftPod[] {
  const keyFor = (round: number, index: number) => `${round}:${index}`;

  const ordinalsBySource = new Map<string, number>();
  {
    const bySource = new Map<string, { round: number; index: number; slotIndex: number }[]>();
    const ordered = [...plan.pods].sort((a, b) => a.round_number - b.round_number || a.pod_index - b.pod_index);
    for (const pod of ordered) {
      for (const slot of pod.slots) {
        if (slot.source_kind === 'pod' && slot.source_round != null && slot.source_pod_index != null) {
          const sourceKey = keyFor(slot.source_round, slot.source_pod_index);
          const list = bySource.get(sourceKey) ?? [];
          list.push({ round: pod.round_number, index: pod.pod_index, slotIndex: slot.slot_index });
          bySource.set(sourceKey, list);
        }
      }
    }
    for (const [sourceKey, list] of bySource) {
      list.forEach((entry, i) => ordinalsBySource.set(`${sourceKey}:${keyFor(entry.round, entry.index)}:${entry.slotIndex}`, i));
    }
  }

  return plan.pods.map((pod) => ({
    key: keyFor(pod.round_number, pod.pod_index),
    persistedId: null,
    materialized: false,
    round_number: pod.round_number,
    pod_index: pod.pod_index,
    advance_rule: pod.advance_rule,
    is_final: pod.is_final,
    slots: [...pod.slots]
      .sort((a, b) => a.slot_index - b.slot_index)
      .map((slot): DraftSlot => {
        if (slot.source_kind === 'seed' && slot.source_seed != null) {
          return { kind: 'seed', seed: slot.source_seed };
        }
        if (slot.source_kind === 'pod' && slot.source_round != null && slot.source_pod_index != null) {
          const sourceKey = keyFor(slot.source_round, slot.source_pod_index);
          const consumerKey = keyFor(pod.round_number, pod.pod_index);
          const ordinal = ordinalsBySource.get(`${sourceKey}:${consumerKey}:${slot.slot_index}`) ?? 0;
          return { kind: 'advance', sourcePodKey: sourceKey, ordinal };
        }
        return { kind: 'empty' };
      }),
  }));
}

/** Re-derives every `advance` slot's validity after a local edit or delete — clears (`empty`) any
 * reference whose source pod no longer exists, whose ordinal exceeds its source's (possibly
 * just-shrunk) capacity, or that duplicates another slot's claim on the same source+ordinal (first
 * one in array order wins). Pure client-side array logic — nothing is persisted until Save, so
 * there's no DB-side cascade to run. */
export function pruneInvalidReferences(pods: DraftPod[]): DraftPod[] {
  const byKey = new Map(pods.map((p) => [p.key, p]));
  const claimedOrdinals = new Map<string, Set<number>>();

  return pods.map((pod) => ({
    ...pod,
    slots: pod.slots.map((slot): DraftSlot => {
      if (slot.kind !== 'advance') return slot;
      const source = byKey.get(slot.sourcePodKey);
      if (!source) return { kind: 'empty' };
      const capacity = survivorsOf(source.advance_rule);
      if (slot.ordinal >= capacity) return { kind: 'empty' };
      const seen = claimedOrdinals.get(slot.sourcePodKey) ?? new Set<number>();
      if (seen.has(slot.ordinal)) return { kind: 'empty' };
      seen.add(slot.ordinal);
      claimedOrdinals.set(slot.sourcePodKey, seen);
      return slot;
    }),
  }));
}

/** Every seed number a draft places, ascending. */
export function placedSeeds(pods: DraftPod[]): number[] {
  const seeds = new Set<number>();
  for (const pod of pods) {
    for (const slot of pod.slots) {
      if (slot.kind === 'seed') seeds.add(slot.seed);
    }
  }
  return [...seeds].sort((a, b) => a - b);
}

/** Seed numbers 1-`rosterSize` (the regular season's current standings) not already placed in some
 * `seed` slot. */
export function availableSeeds(pods: DraftPod[], rosterSize: number): number[] {
  const used = new Set(placedSeeds(pods));
  return Array.from({ length: rosterSize }, (_, i) => i + 1).filter((seed) => !used.has(seed));
}

export interface AdvancementOption {
  sourcePodKey: string;
  ordinal: number;
  label: string;
}

/** Every (source pod, ordinal) advancement not yet claimed by an existing `advance` slot anywhere
 * in the draft — the options a slot picker offers for "seed this slot from an earlier pod's
 * survivor" instead of a direct player pick. */
export function availableAdvancements(pods: DraftPod[]): AdvancementOption[] {
  const claimed = new Set<string>();
  for (const pod of pods) {
    for (const slot of pod.slots) {
      if (slot.kind === 'advance') claimed.add(`${slot.sourcePodKey}:${slot.ordinal}`);
    }
  }
  const options: AdvancementOption[] = [];
  for (const pod of pods) {
    if (pod.is_final) continue;
    const capacity = survivorsOf(pod.advance_rule);
    for (let ordinal = 0; ordinal < capacity; ordinal++) {
      if (claimed.has(`${pod.key}:${ordinal}`)) continue;
      options.push({
        sourcePodKey: pod.key,
        ordinal,
        label: capacity === 1 ? winnerLabel(pod) : advanceLabel(pod, ordinal),
      });
    }
  }
  return options;
}

export type IntegrityResult = { valid: true } | { valid: false; errors: string[] };

/** Hard rules — checked client-side to gate the Save button, and re-checked server-side
 * defensively. Violating any of these would corrupt `canonicalGauntletRankMap()` or
 * `resolveAndPropagate()`'s assumptions, so these always block, unlike `validateComplete()` below. */
export function validateIntegrity(pods: DraftPod[]): IntegrityResult {
  const errors = new Set<string>();

  const finals = pods.filter((p) => p.is_final);
  if (finals.length > 1) errors.add('Only one pod can be marked Final.');

  const seedUseCount = new Map<number, number>();
  for (const pod of pods) {
    for (const slot of pod.slots) {
      if (slot.kind === 'seed') seedUseCount.set(slot.seed, (seedUseCount.get(slot.seed) ?? 0) + 1);
    }
  }
  if ([...seedUseCount.values()].some((n) => n > 1)) {
    errors.add('A seed cannot be placed in more than one slot.');
  }

  const byKey = new Map(pods.map((p) => [p.key, p]));
  const seenOrdinals = new Map<string, Set<number>>();
  for (const pod of pods) {
    for (const slot of pod.slots) {
      if (slot.kind !== 'advance') continue;
      const source = byKey.get(slot.sourcePodKey);
      if (!source) {
        errors.add('A slot references a pod that no longer exists.');
        continue;
      }
      if (slot.ordinal >= survivorsOf(source.advance_rule)) {
        errors.add(`A slot references an advancement beyond ${groupLabel(source)}'s capacity.`);
        continue;
      }
      const seen = seenOrdinals.get(slot.sourcePodKey) ?? new Set<number>();
      if (seen.has(slot.ordinal)) {
        errors.add(`${groupLabel(source)}'s ${seedRankPhrase(slot.ordinal)} advancement is claimed by more than one slot.`);
      }
      seen.add(slot.ordinal);
      seenOrdinals.set(slot.sourcePodKey, seen);
    }
  }

  return errors.size === 0 ? { valid: true } : { valid: false, errors: [...errors] };
}

export type CompleteResult = { complete: true } | { complete: false; issues: string[] };

/** Whether the bracket, as currently drafted, reduces every player it places to one Final: every slot
 * filled, every advancement routed, and the Final alone in the last round. One part of
 * `lockInIssues()`; the editor also shows it as a status banner while the admin builds. */
export function validateComplete(pods: DraftPod[]): CompleteResult {
  if (pods.length === 0) return { complete: false, issues: ['No pods yet.'] };
  const issues: string[] = [];

  const finals = pods.filter((p) => p.is_final);
  if (finals.length === 0) {
    issues.push('No pod is marked as the Final yet.');
  } else if (finals.length === 1) {
    const maxRound = Math.max(...pods.map((p) => p.round_number));
    if (finals[0].round_number !== maxRound) issues.push('The Final must be in the last round.');
    if (pods.filter((p) => p.round_number === maxRound).length > 1) {
      issues.push('The last round must contain only the Final.');
    }
  }

  const emptySlotCount = pods.reduce((n, p) => n + p.slots.filter((s) => s.kind === 'empty').length, 0);
  if (emptySlotCount > 0) {
    issues.push(`${emptySlotCount} slot${emptySlotCount === 1 ? '' : 's'} still unassigned.`);
  }

  const unclaimed = availableAdvancements(pods);
  if (unclaimed.length > 0) {
    issues.push(`${unclaimed.length} advancement${unclaimed.length === 1 ? '' : 's'} not yet routed anywhere.`);
  }

  return issues.length === 0 ? { complete: true } : { complete: false, issues };
}

/** Advancements a stored bracket can't keep as drafted. A stored slot records only which pod feeds
 * it, and a finished pod's survivors fill its slots best seed first, in (round, group, slot) order
 * (`assignSurvivorsToSlots()`), so the draft must give each pod's survivors out in that order too. */
function advanceOrderIssues(pods: DraftPod[]): string[] {
  const byKey = new Map(pods.map((p) => [p.key, p]));
  const ordered = pods
    .map((pod, i) => ({ pod, i }))
    .sort((a, b) => a.pod.round_number - b.pod.round_number || a.pod.pod_index - b.pod.pod_index || a.i - b.i);
  const ordinalsBySource = new Map<string, number[]>();
  for (const { pod } of ordered) {
    for (const slot of pod.slots) {
      if (slot.kind !== 'advance') continue;
      ordinalsBySource.set(slot.sourcePodKey, [...(ordinalsBySource.get(slot.sourcePodKey) ?? []), slot.ordinal]);
    }
  }
  const issues: string[] = [];
  for (const [key, ordinals] of ordinalsBySource) {
    const source = byKey.get(key);
    if (source && ordinals.some((ordinal, i) => ordinal !== i)) {
      issues.push(`${groupLabel(source)}'s survivors go out best seed first: its best seed must take its earliest slot (by round, then group), its 2nd-best the next.`);
    }
  }
  return issues;
}

/** Why a draft isn't a whole, consistent bracket that stores as drafted: `validateIntegrity()`'s
 * errors, `validateComplete()`'s issues and `advanceOrderIssues()`; empty when it is. What a repair
 * (`saveManualDraft()`) requires, and the start of `lockInIssues()`. */
export function draftIssues(pods: DraftPod[]): string[] {
  const integrity = validateIntegrity(pods);
  const complete = validateComplete(pods);
  return [
    ...(integrity.valid ? [] : integrity.errors),
    ...(complete.complete ? [] : complete.issues),
    ...advanceOrderIssues(pods),
  ];
}

/** Why a draft can't be locked in as a gauntlet's whole bracket, for a regular season of `rosterSize`
 * players; empty when it can. Beyond `draftIssues()`:
 * - rounds run 1, 2, 3… with none skipped, and every advancement comes from an earlier round — a
 *   seed itself can enter in any round, the Final included, so top seeds can bye past early rounds;
 * - the seeds placed are the top Q of the standings (1-Q, none skipped), the "top N qualify" rule
 *   seeding relies on (`trySeedGauntlet()`), and Q is no more than the roster. */
export function lockInIssues(pods: DraftPod[], rosterSize: number): string[] {
  const issues = draftIssues(pods);

  const rounds = [...new Set(pods.map((p) => p.round_number))].sort((a, b) => a - b);
  if (rounds.some((r, i) => r !== i + 1)) issues.push('Rounds must run 1, 2, 3… with none skipped.');

  const byKey = new Map(pods.map((p) => [p.key, p]));
  const backwards = pods.some((pod) =>
    pod.slots.some((slot) => {
      if (slot.kind !== 'advance') return false;
      const source = byKey.get(slot.sourcePodKey);
      return source != null && source.round_number >= pod.round_number;
    }),
  );
  if (backwards) issues.push("A slot can only take a survivor of a pod in an earlier round.");

  const seeds = placedSeeds(pods);
  const qualifiers = seeds.length;
  const missing = availableSeeds(pods, seeds.at(-1) ?? 0);
  if (missing.length > 0) {
    issues.push(`The top seeds qualify: place seeds 1-${seeds.at(-1)} with none skipped (missing ${missing.join(', ')}).`);
  } else if (qualifiers > rosterSize) {
    issues.push(`The bracket places ${qualifiers} seeds, but the season has ${rosterSize} players.`);
  }
  return issues;
}

/** Renders the current draft into the same shape `GauntletBracketDiagram` already knows how to
 * draw, so the editor gets a live preview for free. Unsaved pods get negative synthetic ids
 * (persisted ones already have real positive ids), kept unique within one draft only.
 *
 * `playerBySeed` is the season's *current* standings (seed number -> player) — used to label a
 * `seed` slot in an unmaterialized pod, since that's a live reference, not fixed data. A
 * materialized pod's occupants come from its own frozen `materializedOccupants` instead, never from
 * `playerBySeed`, so the preview never shows a materialized pod's real match as if it currently held
 * different players than it actually does. */
export function draftToPreviewPods(pods: DraftPod[], playerBySeed: Map<number, { id: number; name: string }>): BracketPod[] {
  const idByKey = new Map(pods.map((pod, i) => [pod.key, pod.persistedId ?? -(i + 1)]));
  return pods.map((pod) => ({
    id: idByKey.get(pod.key)!,
    round_number: pod.round_number,
    pod_index: pod.pod_index,
    advance_rule: pod.advance_rule,
    is_final: pod.is_final,
    played: false,
    materialized: pod.materialized,
    slots: pod.slots.map((slot, slot_index) => {
      if (slot.kind === 'seed') {
        const occupant = pod.materializedOccupants?.[slot_index];
        const live = playerBySeed.get(slot.seed);
        return {
          slot_index,
          source_kind: 'seed' as const,
          source_seed: slot.seed,
          source_pod_id: null,
          player_id: occupant ? occupant.playerId : (live?.id ?? null),
          player_name: occupant ? occupant.playerName : (live?.name ?? null),
        };
      }
      if (slot.kind === 'advance') {
        return {
          slot_index,
          source_kind: 'pod' as const,
          source_seed: null,
          source_pod_id: idByKey.get(slot.sourcePodKey) ?? null,
          player_id: null,
          player_name: null,
        };
      }
      return {
        slot_index,
        source_kind: 'seed' as const,
        source_seed: null,
        source_pod_id: null,
        player_id: null,
        player_name: null,
      };
    }),
  }));
}
