/**
 * Draft slot edits: a stand-alone match changes one slot; a pod's matches share four players, so an
 * edit swaps the old and new player in every match of the pod and each match keeps its own split.
 *
 * Run:  npx vitest run src/lib/season-schedule-edit.test.ts
 */

import assert from 'node:assert/strict';
import { updateMatchSlot } from './season-schedule-edit';
import type { DraftScheduleWeek } from './season-schedule-validation';
import { validateDraftIntegrity } from './season-schedule-validation';
import { test, report } from './test-support/miniTest';

const POD_WEEK: DraftScheduleWeek = {
  week_number: 1,
  bye_player_ids: [],
  matches: [
    { match_number: 1, pod_number: 1, shirts: [1, 2], skins: [3, 4] },
    { match_number: 2, pod_number: 1, shirts: [1, 3], skins: [2, 4] },
    { match_number: 3, pod_number: null, shirts: [5, 6], skins: [7, 8] },
  ],
};

async function main() {
  await test('updateMatchSlot: a stand-alone match changes only the edited slot', async () => {
    const week = updateMatchSlot(POD_WEEK, 3, 'skins1', 9);
    assert.deepEqual(week.matches[2].skins, [7, 9]);
    assert.deepEqual(week.matches.slice(0, 2), POD_WEEK.matches.slice(0, 2));
  });

  await test('updateMatchSlot: replacing a pod player with an outsider changes both matches', async () => {
    const week = updateMatchSlot(POD_WEEK, 1, 'skins1', 9); // 4 -> 9
    assert.deepEqual(week.matches[0].skins, [3, 9]);
    assert.deepEqual(week.matches[1].skins, [2, 9]);
    assert.deepEqual(week.matches[2], POD_WEEK.matches[2]);
    assert.deepEqual(validateDraftIntegrity([week], [1, 2, 3, 5, 6, 7, 8, 9]).issues, []);
  });

  await test('updateMatchSlot: choosing another pod member swaps them in both matches and keeps both splits', async () => {
    const week = updateMatchSlot(POD_WEEK, 1, 'shirts1', 3); // 2 <-> 3
    assert.deepEqual([week.matches[0].shirts, week.matches[0].skins], [[1, 3], [2, 4]]);
    assert.deepEqual([week.matches[1].shirts, week.matches[1].skins], [[1, 2], [3, 4]]);
    assert.deepEqual(validateDraftIntegrity([week], [1, 2, 3, 4, 5, 6, 7, 8]).issues, []);
  });

  await test('updateMatchSlot: an unknown match number changes nothing', async () => {
    assert.equal(updateMatchSlot(POD_WEEK, 99, 'shirts0', 9), POD_WEEK);
  });

  report();
}

await main();
