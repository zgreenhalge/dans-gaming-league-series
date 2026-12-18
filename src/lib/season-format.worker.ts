// Web Worker entry for the fixed-length season planner: receives a roster and settings, replies
// with the `buildFormatPlan()` result. The planner is pure and deterministic for a seed, so the
// reply equals a main-thread call with the same input; only the thread differs.

import type { MatchPlan } from './season-schedule';
import { buildFormatPlan, type FormatPlayer, type FormatResult, type SeasonFormatSettings } from './season-format';

export interface FormatWorkerRequest {
  players: FormatPlayer[];
  settings: SeasonFormatSettings;
  /** Career side balance per player id, which the plan's sides start from. */
  sideBalance?: Record<number, number>;
  /** Matches already made, oldest first, that the plan continues from. */
  history?: MatchPlan[];
}

self.onmessage = (e: MessageEvent<FormatWorkerRequest>) => {
  const result: FormatResult = buildFormatPlan(e.data.players, e.data.settings, {
    seed: {
      matches: e.data.history,
      sideBalance: new Map(Object.entries(e.data.sideBalance ?? {}).map(([id, balance]) => [Number(id), balance])),
    },
  });
  self.postMessage(result);
};
