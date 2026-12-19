/**
 * A gauntlet pod's two games: which pairs of its four players team up, and which pair plays SHIRTS.
 * Any two different splits of four players give exactly one 2-0 and one 0-2 across the pod, so the
 * pod's advance rule holds whichever splits are chosen; the playoffs settings' `podPairing`
 * (`PodPairing`, `playoffs-format.ts`) decides them:
 *
 * - `seed-advantage` (`seedAdvantageGames()`): with the players ranked by seed, best first, game 1
 *   is {1+2 vs 3+4} and game 2 is {1+3 vs 2+4}, so the best seed always has a strong partner.
 * - `balanced` (`balancedGames()`): the schedule engine (`buildFormatPlan()`, one `'group'` week of
 *   the four with `ehogBalance`) picks the two splits whose games are closest to even by EHOG.
 *
 * Either way the SHIRTS/SKINS labels even out each player's career side balance: `chooseSides()`
 * labels the seed-advantage games one at a time, and the engine labels its own games against the
 * same balance. Pure: the caller reads the ratings and the balance (`materializePod()`,
 * `gauntlet-engine.ts`).
 */

import type { PlayerRating } from './ehog';
import { buildFormatPlan, type SeasonFormatSettings } from './season-format';
import { chooseSides } from './season-schedule';

export interface PodGame {
  shirts: [number, number];
  skins: [number, number];
}

/** The seed-advantage splits of `rankedIds` (best seed first), labeled against `sideBalance`
 *  (updated in place with the games' sides, as `chooseSides()` does). */
export function seedAdvantageGames(rankedIds: number[], sideBalance: Map<number, number>): [PodGame, PodGame] {
  const [r0, r1, r2, r3] = rankedIds;
  return [
    chooseSides([r0, r1], [r2, r3], sideBalance),
    chooseSides([r0, r2], [r1, r3], sideBalance),
  ];
}

/** The engine settings for one pod: a single `'group'` week of the four players, as even by EHOG as
 *  the engine can make it. The seed is fixed, so the same ratings and balance give the same games. */
const POD_PLAN_SETTINGS: SeasonFormatSettings = {
  weeks: 1,
  weekShape: 'group',
  divisions: 1,
  draftBasis: 'ehog',
  draftOrder: 'snake',
  tierSizes: null,
  stages: 1,
  stageRedraft: 'win-rate',
  ehogBalance: true,
  seed: 1,
};

/** The balanced splits of `players` (the pod's four, with their EHOG state), labeled against
 *  `sideBalance`. Throws when the engine doesn't return two games over two different splits of the
 *  four — the guarantee the pod's advance rule rests on. */
export function balancedGames(players: PlayerRating[], sideBalance: Map<number, number>): [PodGame, PodGame] {
  if (players.length !== 4) throw new Error(`A pod has 4 players, got ${players.length}`);
  const result = buildFormatPlan(players, POD_PLAN_SETTINGS, { seed: { sideBalance } });
  if (!result.ok) throw new Error(`The engine could not plan the pod: ${result.issues.join(' ')}`);
  const games = result.plan.weeks[0]?.divisions[0]?.games ?? [];
  const ids = new Set(players.map((p) => p.playerId));
  const splitKey = (g: PodGame) => [g.shirts, g.skins].map((team) => [...team].sort((a, b) => a - b).join('+')).sort().join(' vs ');
  const valid =
    games.length === 2 &&
    games.every((g) => new Set([...g.shirts, ...g.skins]).size === 4 && [...g.shirts, ...g.skins].every((id) => ids.has(id))) &&
    splitKey(games[0]) !== splitKey(games[1]);
  if (!valid) throw new Error('The engine did not plan two games over two different splits of the pod');
  return [
    { shirts: games[0].shirts, skins: games[0].skins },
    { shirts: games[1].shirts, skins: games[1].skins },
  ];
}
