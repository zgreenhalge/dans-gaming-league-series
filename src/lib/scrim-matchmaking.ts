// Picks a scrim night's next 2v2 from whoever is checked in, one match at a time — attendance changes
// through the night, so there's no fixed schedule to build up front. Pure: ratings, the night's
// earlier matches and the random source all come in as arguments.
//
// Built from the season scheduler's pieces: `pairKey()` for who has partnered or faced whom,
// `rankSplits()` (`win-probability.ts`) for the most even EHOG split, and `chooseSides()` for
// shirts/skins balance.
//
//   1. Who plays: the four checked-in players with the fewest matches tonight, longest-waiting first;
//      ties are broken at random, so equal claims rotate fairly.
//   2. Teams: of the three ways to split those four, the one repeating the fewest teammate pairs
//      from earlier tonight, then the most even by EHOG win probability, then the fewest repeated
//      opponent pairs.
//   3. Sides: whichever orientation leaves the four players' shirts/skins counts most even.

import { SCRIM_MATCH_SIZE } from './scrim-schedule';
import type { PlayerRating } from './ehog';
import { chooseSides } from './season-schedule';
import { buildLedger, pairKey, sidedWinProb, type MatchupLedger } from './matchup-ledger';
import { rankSplits, lopsidedness } from './win-probability';
import { shuffled } from './rng';

export interface ScrimTeams {
  shirts: [number, number];
  skins: [number, number];
}

export interface ScrimMatchPlan extends ScrimTeams {
  /** EHOG probability the shirts side wins. */
  pShirtsWin: number;
}


/** The four players who should play next: fewest matches tonight, then longest since their last
 *  one (never played counts as longest), with `rand` breaking remaining ties. `ledger` is
 *  `history`'s, for a caller that already built it. */
export function pickNextFour(playerIds: number[], history: ScrimTeams[], rand: () => number, ledger: MatchupLedger = buildLedger(history)): number[] {
  const { appearances: played, lastPlayed } = ledger;
  return shuffled(playerIds, rand)
    .sort((a, b) => (played.get(a) ?? 0) - (played.get(b) ?? 0) || (lastPlayed.get(a) ?? -1) - (lastPlayed.get(b) ?? -1))
    .slice(0, SCRIM_MATCH_SIZE);
}

/**
 * The next match for the checked-in `players`, or `null` with fewer than four. `history` is the
 * night's earlier matches, oldest first.
 */
export function pickNextScrimMatch(players: PlayerRating[], history: ScrimTeams[], rand: () => number = Math.random): ScrimMatchPlan | null {
  if (players.length < SCRIM_MATCH_SIZE) return null;
  const byId = new Map(players.map((p) => [p.playerId, p]));
  const ledger = buildLedger(history);
  const four = pickNextFour([...byId.keys()], history, rand, ledger).map((id) => byId.get(id)!);

  const { teammateCounts, opponentPairs: opponents, sideBalance: balance } = ledger;

  const ids = (team: PlayerRating[]) => [team[0].playerId, team[1].playerId] as [number, number];
  const repeatedTeammates = (a: [number, number], b: [number, number]) =>
    Number(teammateCounts.has(pairKey(...a))) + Number(teammateCounts.has(pairKey(...b)));
  const repeatedOpponents = (a: [number, number], b: [number, number]) =>
    a.reduce((n, x) => n + b.filter((y) => opponents.has(pairKey(x, y))).length, 0);

  // rankSplits() is already most-even first, so a stable sort on teammate repeats keeps that order
  // within each repeat count; opponent repeats only break exact-evenness ties.
  const [best] = rankSplits(four)
    .map((m) => ({ m, shirts: ids(m.shirts), skins: ids(m.skins) }))
    .sort(
      (x, y) =>
        repeatedTeammates(x.shirts, x.skins) - repeatedTeammates(y.shirts, y.skins) ||
        lopsidedness(x.m) - lopsidedness(y.m) ||
        repeatedOpponents(x.shirts, x.skins) - repeatedOpponents(y.shirts, y.skins),
    );

  const sided = chooseSides(best.shirts, best.skins, balance);
  return { shirts: sided.shirts, skins: sided.skins, pShirtsWin: sidedWinProb(best.m.pShirtsWin, best, sided) };
}
