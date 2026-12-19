// How a match's starting sides are decided, and which side SKINS started on.
//
// `matches.skins_starting_side` holds the side SKINS actually started on, for every kind of match;
// `null` only ever means it isn't known yet. A pick/ban or a scrim lobby sets it before the match;
// a knife round leaves it to the demo, and `writeMatchScore()` fills it from the scored match's
// `round_history`.
//
// *How* the sides were decided is not stored on the match: `sideSelection()` works it out from a
// scrim match's lobby choice, or a league match's season veto format (`VETO_FORMATS`, src/lib/veto.ts),
// whose `side` step, when it has one, names the faction that picks. Every reader that needs that
// answer — the server config, replays, demo auto-commit, the "side chosen" stats — asks
// `sideSelection()` rather than reading match kind or a `null` side itself, so a new way of picking
// sides is a new veto format or lobby choice, with no reader to change.

import type { RoundHistoryEntry } from './types';
import type { Side } from './replay/types';
import type { ScrimSideChoice } from './scrim-matches';
import { oppositeSide } from './parsers/roundSides';
import { vetoFormat } from './veto';

export type SideSelection =
  /** A team picks its starting side as a step of the pick/ban. */
  | { method: 'pick'; chooser: 'SHIRTS' | 'SKINS' }
  /** A knife round on the server decides; its winner picks. Which team won it isn't recorded. */
  | { method: 'knife' }
  /** Fixed before the match by no team's choice: a scrim lobby's set or random side. */
  | { method: 'preset' };

export interface SideSelectionMatch {
  /** A league match's season veto format (`seasons.veto_format`); `null` for a scrim match. */
  veto_format: string | null;
  /** A scrim match's lobby choice; absent or `null` for every league match. */
  scrim_side_choice?: ScrimSideChoice | null;
}

/** How `m`'s starting sides are decided. A scrim match follows its lobby choice. A league match whose
 *  veto format has a `side` step has that step's faction pick; a format without one leaves the side to
 *  a knife round. */
export function sideSelection(m: SideSelectionMatch): SideSelection {
  if (m.scrim_side_choice != null) return m.scrim_side_choice === 'knife' ? { method: 'knife' } : { method: 'preset' };
  const sideStep = m.veto_format ? vetoFormat(m.veto_format).steps.find((s) => s.kind === 'side') : undefined;
  return sideStep ? { method: 'pick', chooser: sideStep.faction } : { method: 'knife' };
}

/** Whether `m` opens with a knife round on the server — the one case where the starting side is
 *  known only once the match has been played. */
export function playsKnifeRound(m: SideSelectionMatch): boolean {
  return sideSelection(m).method === 'knife';
}

/** The side SKINS started on, as a played match's round history shows it: the first round's winner
 *  and the side it won on (`round_history` numbers rounds from the live match, so the lowest `n` is
 *  round 1). `null` with no rounds. */
export function skinsSideFromRoundHistory(rounds: RoundHistoryEntry[] | null): Side | null {
  const first = rounds?.reduce<RoundHistoryEntry | null>((a, r) => (!a || r.n < a.n ? r : a), null);
  if (!first) return null;
  return first.winner === 'SKINS' ? first.side : oppositeSide(first.side);
}

/** The side the picking team chose and which faction that was, for a match whose sides were picked
 *  in the pick/ban; `null` for a knife round or a preset side (no team chose), or when the side
 *  isn't known. */
export function chosenSide(
  m: SideSelectionMatch & { skins_starting_side: Side | null },
): { side: Side; chooser: 'SHIRTS' | 'SKINS' } | null {
  const sel = sideSelection(m);
  if (sel.method !== 'pick' || !m.skins_starting_side) return null;
  return {
    side: sel.chooser === 'SKINS' ? m.skins_starting_side : oppositeSide(m.skins_starting_side),
    chooser: sel.chooser,
  };
}
