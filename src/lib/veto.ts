// Pick/ban formats, completion check and veto window, shared by the match page (rendering) and the
// veto route (which uses the completion check to detect the incomplete→complete transition that fires
// server provisioning, and the window to refuse a non-admin's step before it opens).
//
// A season's phase decides its pick/ban format (`seasonVetoFormat()`), the same for every match in it;
// every reader asks that one helper, so changing a phase's format, or adding one, happens here.

import { storedPlayoffsPhase } from './playoffs-format';
import type { VetoFormat } from './veto-format';

export { VETO_FORMATS, type VetoFormat } from './veto-format';

export interface VetoFields {
  shirts_ban: string | null;
  shirts_ban2: string | null;
  skins_ban1: string | null;
  skins_ban2: string | null;
  shirts_pick: string | null;
  skins_starting_side: string | null;
}

/** The pick/ban format of every match in `season`: a gauntlet's is its playoffs settings' `veto`
 *  (four-ban when it stores none), a regular season's is pick-ban. */
export function seasonVetoFormat(season: { is_gauntlet: boolean; format_settings?: unknown }): VetoFormat {
  if (!season.is_gauntlet) return 'pick-ban';
  return storedPlayoffsPhase({ format_settings: season.format_settings })?.settings.veto ?? 'four-ban';
}

/** Every pick/ban field on a match, in the order `VetoFields` declares them. */
export const VETO_FIELDS = ['shirts_ban', 'shirts_ban2', 'skins_ban1', 'skins_ban2', 'shirts_pick', 'skins_starting_side'] as const;

type VetoField = (typeof VETO_FIELDS)[number];

/** Each format's steps in play order. A `pick-ban` step is filled in turn; `four-ban` bans are
 *  filled in any order, and the map left is picked for the match (`fourBanPick()`). */
export const VETO_STEPS: Record<VetoFormat, readonly VetoField[]> = {
  'pick-ban': ['shirts_ban', 'skins_ban1', 'skins_ban2', 'shirts_pick', 'skins_starting_side'],
  'four-ban': ['shirts_ban', 'skins_ban1', 'shirts_ban2', 'skins_ban2'],
};

/** The four ban fields of a four-ban match (two per faction). */
export const FOUR_BAN_FIELDS = ['shirts_ban', 'shirts_ban2', 'skins_ban1', 'skins_ban2'] as const;

/** The map a four-ban match plays: the one map left in `mapPool` once all four bans are set, or `null`
 *  while a ban is missing or the bans leave more or fewer than one map. */
export function fourBanPick(m: VetoFields, mapPool: string[]): string | null {
  const bans = FOUR_BAN_FIELDS.map((f) => m[f]).filter((v): v is string => v !== null);
  if (bans.length !== FOUR_BAN_FIELDS.length) return null;
  const remaining = mapPool.filter((map) => !bans.includes(map));
  return remaining.length === 1 ? remaining[0] : null;
}

/** Whether the pick/ban is fully resolved: every step of `format` is filled (a four-ban match's map
 *  is picked as its last ban is set). */
export function isVetoComplete(m: VetoFields, format: VetoFormat): boolean {
  return VETO_STEPS[format].every((f) => !!m[f]);
}

/** How long before a match's scheduled time its players can start the pick/ban. An admin can at any time. */
export const VETO_WINDOW_LEAD_MS = 10 * 60 * 1000;

/** The instant, in epoch ms, the veto window opens for a match scheduled at `scheduledAt`. */
export function vetoWindowOpensAt(scheduledAt: string): number {
  return Date.parse(scheduledAt) - VETO_WINDOW_LEAD_MS;
}

/** Whether a match's players can work its pick/ban at `now` (epoch ms): it has a scheduled time and
 *  `vetoWindowOpensAt()` has passed. */
export function isVetoWindowOpen(scheduledAt: string | null, now: number): boolean {
  return scheduledAt != null && now >= vetoWindowOpensAt(scheduledAt);
}

/**
 * Whether a match can be played and scored: a league match once its pick/ban is resolved
 * (`isVetoComplete()`), a scrim match — which has no pick/ban — once its lobby has set the map
 * (`shirts_pick`).
 */
export function isReadyToPlay(m: VetoFields & { scrim_night_id: number | null }, format: VetoFormat): boolean {
  return m.scrim_night_id != null ? !!m.shirts_pick : isVetoComplete(m, format);
}

/**
 * The map a match is played on. The two pick columns are mutually exclusive: `shirts_pick` holds the
 * map when SHIRTS picked (and a four-ban match's map, always), `skins_pick` holds it only when SKINS
 * picked in the regular veto flow — so neither alone is "the picked map". See docs/glossary.md's Veto
 * entry.
 */
export function effectivePickedMap(m: { shirts_pick: string | null; skins_pick: string | null }): string | null {
  return m.shirts_pick ?? m.skins_pick;
}
