import type { DraftScheduleMatch, DraftScheduleWeek } from './season-schedule-validation';

export type SlotKey = 'shirts0' | 'shirts1' | 'skins0' | 'skins1';

function slotValue(match: DraftScheduleMatch, slot: SlotKey): number {
  return slot === 'shirts0' ? match.shirts[0] : slot === 'shirts1' ? match.shirts[1] : slot === 'skins0' ? match.skins[0] : match.skins[1];
}

function withSlot(match: DraftScheduleMatch, slot: SlotKey, playerId: number): DraftScheduleMatch {
  const shirts: [number, number] = [...match.shirts];
  const skins: [number, number] = [...match.skins];
  if (slot === 'shirts0') shirts[0] = playerId;
  else if (slot === 'shirts1') shirts[1] = playerId;
  else if (slot === 'skins0') skins[0] = playerId;
  else skins[1] = playerId;
  return { ...match, shirts, skins };
}

/** Swaps `a` and `b` wherever they sit in a match. */
function swapPlayers(match: DraftScheduleMatch, a: number, b: number): DraftScheduleMatch {
  const swap = (id: number) => (id === a ? b : id === b ? a : id);
  return { ...match, shirts: [swap(match.shirts[0]), swap(match.shirts[1])], skins: [swap(match.skins[0]), swap(match.skins[1])] };
}

/** Puts `playerId` in one slot of a match. A stand-alone match changes only that slot. A pod's
 * matches share the same four players, so editing one swaps the old and new player in every match
 * of the pod: the pod keeps its four players and each match keeps its own split. */
export function updateMatchSlot(week: DraftScheduleWeek, matchNumber: number, slot: SlotKey, playerId: number): DraftScheduleWeek {
  const edited = week.matches.find((m) => m.match_number === matchNumber);
  if (!edited) return week;
  const previous = slotValue(edited, slot);
  const pod = edited.pod_number ?? null;
  return {
    ...week,
    matches: week.matches.map((m) => {
      if (m.match_number === matchNumber && pod === null) return withSlot(m, slot, playerId);
      if (pod !== null && m.pod_number === pod) return swapPlayers(m, previous, playerId);
      return m;
    }),
  };
}
