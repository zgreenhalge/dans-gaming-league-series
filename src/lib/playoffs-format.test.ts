/**
 * The playoffs phase's settings: what `playoffsIssues()` refuses, and that every bracket
 * `buildPlayoffsBracket()` accepts is one the gauntlet runtime can play — every qualifier enters
 * exactly once, every pod's survivors are all seated downstream, and the final is the one pod of the
 * last round. The standard shapes themselves are pinned by gauntlet-bracket.test.ts and the golden
 * master in matchmaking-characterization.test.ts.
 *
 * Run:  npx vitest run src/lib/playoffs-format.test.ts
 */

import assert from 'node:assert/strict';
import { buildPlayoffsBracket, defaultPlayoffsSettings, playoffsIssues, survivorsOf, type PlayoffsRound, type PlayoffsSettings } from './playoffs-format';
import type { AdvanceRule, BracketPlan } from './gauntlet-bracket';
import { test, report } from './test-support/miniTest';

function settings(qualifiers: number, rounds: PlayoffsRound[]): PlayoffsSettings {
  return { qualifiers, rounds, podPairing: 'seed-advantage', veto: 'gauntlet' };
}

/** Asserts `plan` is playable: four slots a pod, every qualifier seated once, each pod's survivors
 * seated exactly `survivorsOf()` times in later rounds, and the final the sole pod of the last round. */
function assertPlayable(plan: BracketPlan, qualifiers: number, label: string): void {
  const seeds: number[] = [];
  const references = new Map<string, number>();
  for (const pod of plan.pods) {
    assert.deepEqual(pod.slots.map((s) => s.slot_index), [0, 1, 2, 3], `${label}: r${pod.round_number}.${pod.pod_index} slots`);
    for (const slot of pod.slots) {
      if (slot.source_kind === 'seed') seeds.push(slot.source_seed!);
      else {
        assert.ok(slot.source_round! < pod.round_number, `${label}: a slot is fed by an earlier round`);
        const key = `${slot.source_round}.${slot.source_pod_index}`;
        references.set(key, (references.get(key) ?? 0) + 1);
      }
    }
  }
  assert.deepEqual(seeds.sort((a, b) => a - b), Array.from({ length: qualifiers }, (_, i) => i + 1), `${label}: every qualifier enters once`);
  for (const pod of plan.pods.filter((p) => !p.is_final)) {
    assert.equal(references.get(`${pod.round_number}.${pod.pod_index}`), survivorsOf(pod.advance_rule), `${label}: r${pod.round_number}.${pod.pod_index} survivors all play on`);
  }
  const lastRound = Math.max(...plan.pods.map((p) => p.round_number));
  const last = plan.pods.filter((p) => p.round_number === lastRound);
  assert.equal(last.length, 1, `${label}: one pod in the last round`);
  assert.ok(last[0].is_final, `${label}: the last round's pod is the final`);
  assert.equal(plan.pods.filter((p) => p.is_final).length, 1, `${label}: one final`);
  assert.equal(plan.games, plan.pods.length * 2, `${label}: two games a pod`);
}

/** Every round list of up to `depth` rounds, each of 1-`maxPods` pods of any advance rule. */
function roundLists(depth: number, maxPods: number): PlayoffsRound[][] {
  const podLists: AdvanceRule[][] = [];
  const grow = (prefix: AdvanceRule[]) => {
    if (prefix.length > 0) podLists.push(prefix);
    if (prefix.length < maxPods) for (const rule of ['single', 'wildcard'] as const) grow([...prefix, rule]);
  };
  grow([]);
  const out: PlayoffsRound[][] = [[]];
  let frontier: PlayoffsRound[][] = [[]];
  for (let d = 0; d < depth; d++) {
    frontier = frontier.flatMap((rounds) => podLists.map((pods) => [...rounds, { pods, seating: (['tiered', 'snake', 'straight'] as const)[(rounds.length + pods.length) % 3] }]));
    out.push(...frontier);
  }
  return out;
}

test('defaults cover the supported field sizes and nothing outside them', () => {
  assert.equal(defaultPlayoffsSettings(3), null);
  assert.equal(defaultPlayoffsSettings(21), null);
  for (let n = 4; n <= 20; n++) {
    const s = defaultPlayoffsSettings(n)!;
    assert.deepEqual(playoffsIssues(n, s), [], `N=${n}`);
  }
});

test('playoffsIssues: qualifiers must be at least four and fit the field', () => {
  assert.deepEqual(playoffsIssues(10, settings(3, [])), ['At least 4 players must qualify.']);
  assert.deepEqual(playoffsIssues(10, settings(12, [])), ["12 can't qualify from a field of 10."]);
});

test('playoffsIssues: the final must get exactly four players', () => {
  assert.deepEqual(playoffsIssues(10, settings(5, [])), ['The final needs 4 players, but 5 are left after the last round.']);
  assert.deepEqual(playoffsIssues(10, settings(8, [{ pods: ['wildcard', 'wildcard'], seating: 'tiered' }])), ['The final needs 4 players, but 6 are left after the last round.']);
});

test('playoffsIssues: a round can\'t seat more than are still in, or fewer than the survivors', () => {
  assert.deepEqual(playoffsIssues(10, settings(6, [{ pods: ['single', 'single'], seating: 'tiered' }])), ['Round 1 seats 8, but only 6 players are still in.']);
  const issues = playoffsIssues(20, settings(16, [{ pods: ['wildcard', 'wildcard', 'single', 'single'], seating: 'snake' }, { pods: ['single'], seating: 'tiered' }]));
  assert.equal(issues[0], 'Round 2 seats 4, but 8 survive the round before it; every survivor plays the next round.');
  assert.deepEqual(playoffsIssues(10, settings(4, [{ pods: [], seating: 'tiered' }])), ['Round 1 has no pods.']);
});

test('buildPlayoffsBracket: refuses settings playoffsIssues refuses', () => {
  assert.throws(() => buildPlayoffsBracket(10, settings(5, [])), /The final needs 4 players/);
});

test('buildPlayoffsBracket: a customized field — all ten qualify, two wildcard pods then a single and a wildcard', () => {
  // 10 in: round 1 seats 8 (seeds 3-10), seeds 1-2 rest; 6 survive. Round 2 seats the 6 survivors
  // plus seeds 1-2; 1 + 3 survive to the final.
  const plan = buildPlayoffsBracket(10, settings(10, [
    { pods: ['wildcard', 'wildcard'], seating: 'snake' },
    { pods: ['single', 'wildcard'], seating: 'tiered' },
  ]));
  assertPlayable(plan, 10, 'custom 10');
  assert.deepEqual(plan.drops, []);
  const round1 = plan.pods.filter((p) => p.round_number === 1).map((p) => p.slots.map((s) => s.source_seed));
  assert.deepEqual(round1, [[3, 6, 7, 10], [4, 5, 8, 9]]);
  const round2 = plan.pods.filter((p) => p.round_number === 2);
  assert.deepEqual(round2[0].slots.map((s) => (s.source_kind === 'seed' ? `seed${s.source_seed}` : `pod${s.source_pod_index}`)), ['seed1', 'seed2', 'pod0', 'pod0']);
  assert.equal(plan.games, 10);
});

test('buildPlayoffsBracket: qualifiers below the field drop the bottom seeds', () => {
  const plan = buildPlayoffsBracket(9, settings(5, [{ pods: ['wildcard'], seating: 'tiered' }]));
  assert.deepEqual(plan.drops, [6, 7, 8, 9]);
  assertPlayable(plan, 5, 'qualifiers 5 of 9');
});

test('every bracket the settings accept is playable (sweep over fields 4-20, up to three rounds of up to four pods)', () => {
  const lists = roundLists(3, 4);
  let accepted = 0;
  for (let field = 4; field <= 20; field++) {
    for (let qualifiers = 4; qualifiers <= field; qualifiers++) {
      for (const rounds of lists) {
        const s = settings(qualifiers, rounds);
        if (playoffsIssues(field, s).length > 0) continue;
        accepted++;
        assertPlayable(buildPlayoffsBracket(field, s), qualifiers, `field ${field}, ${qualifiers} in, ${JSON.stringify(rounds)}`);
      }
    }
  }
  assert.ok(accepted > 100, `the sweep only means something if it accepts many brackets (${accepted})`);
});

report();
