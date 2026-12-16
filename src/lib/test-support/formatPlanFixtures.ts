import assert from 'node:assert/strict';
import { fromEhog, SIGMA_DEFAULT } from '../ehog';
import { buildFormatPlan, type FormatPlan, type FormatPlayer, type SeasonFormatSettings } from '../season-format';

/** `n` players, ids 1..n, spread evenly from EHOG 90 down to 15. */
export function ratedPlayers(n: number): FormatPlayer[] {
  return Array.from({ length: n }, (_, i) => {
    const ehog = 90 - (75 * i) / Math.max(1, n - 1);
    return { playerId: i + 1, mu: fromEhog(ehog, SIGMA_DEFAULT), sigma: SIGMA_DEFAULT, ehogRating: ehog };
  });
}

export const BASE_FORMAT_SETTINGS: SeasonFormatSettings = {
  weeks: 4,
  weekShape: 'match',
  divisions: 1,
  draftBasis: 'ehog',
  draftOrder: 'snake',
  tierSizes: null,
  halfwayShuffle: false,
  halfwayRedraft: 'win-rate',
  ehogBalance: true,
  seed: 1,
};

/** A short-search plan over `n` rated players; asserts the settings are accepted. */
export function formatPlanFor(n: number, settings: Partial<SeasonFormatSettings> = {}): FormatPlan {
  const result = buildFormatPlan(ratedPlayers(n), { ...BASE_FORMAT_SETTINGS, ...settings }, { effort: 0.2 });
  assert.ok(result.ok, JSON.stringify(result));
  return result.plan;
}
