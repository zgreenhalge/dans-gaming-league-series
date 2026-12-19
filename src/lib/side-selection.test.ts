/**
 * Unit tests for how a match's starting sides are decided (`sideSelection()`), the side a picking
 * team chose (`chosenSide()`), and the side a played match's round history shows
 * (`skinsSideFromRoundHistory()`).
 *
 * Run:  npx vitest run src/lib/side-selection.test.ts
 */

import assert from 'node:assert/strict';
import { chosenSide, playsKnifeRound, sideSelection, skinsSideFromRoundHistory } from './side-selection';
import type { ScrimSideChoice } from './scrim-matches';
import { test, report } from './test-support/miniTest';

const league = { scrim_side_choice: null, shirts_pick: 'Mapa', skins_pick: null };

test('sideSelection: in a pick-ban match the team that did not pick the map picks its side', () => {
  assert.deepEqual(sideSelection({ ...league, veto_format: 'pick-ban' as const }), { method: 'pick', chooser: 'SKINS' });
  assert.deepEqual(
    sideSelection({ veto_format: 'pick-ban' as const, scrim_side_choice: null, shirts_pick: null, skins_pick: 'Mapa' }),
    { method: 'pick', chooser: 'SHIRTS' },
  );
});

test('sideSelection: a four-ban match plays a knife round, whatever its picks', () => {
  assert.deepEqual(sideSelection({ ...league, veto_format: 'four-ban' as const }), { method: 'knife' });
  assert.equal(playsKnifeRound({ ...league, veto_format: 'four-ban' as const }), true);
});

test('sideSelection: a scrim match follows its lobby choice', () => {
  const scrim = (choice: ScrimSideChoice) => ({ veto_format: null, scrim_side_choice: choice, shirts_pick: 'Mapa', skins_pick: null });
  assert.deepEqual(sideSelection(scrim('knife')), { method: 'knife' });
  for (const choice of ['skins_t', 'shirts_t', 'random'] as const) assert.deepEqual(sideSelection(scrim(choice)), { method: 'preset' });
});

test('sideSelection: an absent scrim choice reads as a league match', () => {
  assert.deepEqual(sideSelection({ veto_format: 'pick-ban' as const, shirts_pick: 'Mapa', skins_pick: null }), { method: 'pick', chooser: 'SKINS' });
});

test('chosenSide: the picking team and the side it took', () => {
  assert.deepEqual(chosenSide({ ...league, veto_format: 'pick-ban' as const, skins_starting_side: 'T' }), { side: 'T', chooser: 'SKINS' });
  assert.deepEqual(
    chosenSide({ veto_format: 'pick-ban' as const, scrim_side_choice: null, shirts_pick: null, skins_pick: 'Mapa', skins_starting_side: 'T' }),
    { side: 'CT', chooser: 'SHIRTS' },
  );
});

test('chosenSide: null when no team picked the side, or it is not known', () => {
  assert.equal(chosenSide({ ...league, veto_format: 'four-ban' as const, skins_starting_side: 'CT' }), null);
  assert.equal(chosenSide({ ...league, veto_format: 'pick-ban' as const, scrim_side_choice: 'skins_t', skins_starting_side: 'T' }), null);
  assert.equal(chosenSide({ ...league, veto_format: 'pick-ban' as const, skins_starting_side: null }), null);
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
