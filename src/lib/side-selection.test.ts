/**
 * Unit tests for how a match's starting sides are decided (`sideSelection()`, from a scrim lobby
 * choice or a league season's veto format), the side a picking
 * team chose (`chosenSide()`), and the side a played match's round history shows
 * (`skinsSideFromRoundHistory()`).
 *
 * Run:  npx vitest run src/lib/side-selection.test.ts
 */

import assert from 'node:assert/strict';
import { chosenSide, playsKnifeRound, sideSelection, skinsSideFromRoundHistory } from './side-selection';
import type { ScrimSideChoice } from './scrim-matches';
import { VETO_FORMATS } from './veto';
import { test, report } from './test-support/miniTest';

const regular = { veto_format: 'regular', scrim_side_choice: null };
const gauntlet = { veto_format: 'gauntlet', scrim_side_choice: null };

test('sideSelection: a regular-season match has SKINS pick its side, as the regular format\'s side step says', () => {
  assert.deepEqual(sideSelection(regular), { method: 'pick', chooser: 'SKINS' });
});

test('sideSelection: a league match follows its format\'s side step, or a knife round when it has none', () => {
  for (const [name, format] of Object.entries(VETO_FORMATS)) {
    const sideStep = format.steps.find((s) => s.kind === 'side');
    const expected = sideStep ? { method: 'pick', chooser: sideStep.faction } : { method: 'knife' };
    assert.deepEqual(sideSelection({ veto_format: name, scrim_side_choice: null }), expected, name);
  }
});

test('sideSelection: a gauntlet match plays a knife round', () => {
  assert.deepEqual(sideSelection(gauntlet), { method: 'knife' });
  assert.equal(playsKnifeRound(gauntlet), true);
});

test('sideSelection: a scrim match follows its lobby choice', () => {
  const scrim = (choice: ScrimSideChoice) => ({ veto_format: null, scrim_side_choice: choice });
  assert.deepEqual(sideSelection(scrim('knife')), { method: 'knife' });
  for (const choice of ['skins_t', 'shirts_t', 'random'] as const) assert.deepEqual(sideSelection(scrim(choice)), { method: 'preset' });
});

test('chosenSide: the picking team and the side it took', () => {
  assert.deepEqual(chosenSide({ ...regular, skins_starting_side: 'T' }), { side: 'T', chooser: 'SKINS' });
});

test('chosenSide: null when no team picked the side, or it is not known', () => {
  assert.equal(chosenSide({ ...gauntlet, skins_starting_side: 'CT' }), null);
  assert.equal(chosenSide({ veto_format: null, scrim_side_choice: 'skins_t', skins_starting_side: 'T' }), null);
  assert.equal(chosenSide({ ...regular, skins_starting_side: null }), null);
});

test('skinsSideFromRoundHistory: the first recorded round gives SKINS\' side', () => {
  const rounds = (winner: 'SHIRTS' | 'SKINS', side: 'CT' | 'T') => [
    { n: 5, winner: 'SHIRTS' as const, side: 'T' as const, condition: 'elim' as const },
    { n: 3, winner, side, condition: 'elim' as const },
  ];
  assert.equal(skinsSideFromRoundHistory(rounds('SKINS', 'T')), 'T');
  assert.equal(skinsSideFromRoundHistory(rounds('SHIRTS', 'CT')), 'T');
  assert.equal(skinsSideFromRoundHistory(rounds('SHIRTS', 'T')), 'CT');
});

test('skinsSideFromRoundHistory: null with no rounds', () => {
  assert.equal(skinsSideFromRoundHistory(null), null);
  assert.equal(skinsSideFromRoundHistory([]), null);
});

report();
