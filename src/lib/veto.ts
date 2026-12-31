// A match's pick/ban: the veto formats a season can use, the completion check, and the veto window,
// shared by the match page (rendering) and the veto route (which uses the completion check to detect
// the incomplete→complete transition that fires server provisioning, and the window to refuse a
// non-admin's step before it opens).
//
// A season names its format in `season_phases.veto_format`, so a new pick/ban process is a new entry in
// `VETO_FORMATS` set on the seasons that use it, and seasons already played keep the format they were
// played under. See docs/glossary.md's Veto entry.

export interface VetoFields {
  shirts_ban: string | null;
  shirts_ban2: string | null;
  skins_ban1: string | null;
  skins_ban2: string | null;
  shirts_pick: string | null;
  skins_starting_side: string | null;
}

/** Every pick/ban field on a match, in the order `VetoFields` declares them. The
 *  `set_gauntlet_veto_format()` DB function clears these columns (and `skins_pick`) by name. */
export const VETO_FIELDS = ['shirts_ban', 'shirts_ban2', 'skins_ban1', 'skins_ban2', 'shirts_pick', 'skins_starting_side'] as const;

export type VetoField = (typeof VETO_FIELDS)[number];

/** One step of a pick/ban: the field it fills, the faction that fills it, and what it is — a map
 *  ban, a map pick, or SKINS' starting side (`CT`/`T`). A side step is always SKINS filling
 *  `skins_starting_side`, the one column that stores a side. */
export type VetoStep =
  | { field: Exclude<VetoField, 'skins_starting_side'>; faction: 'SHIRTS' | 'SKINS'; kind: 'ban' | 'pick'; label: string }
  | { field: 'skins_starting_side'; faction: 'SKINS'; kind: 'side'; label: string };

export interface VetoFormat {
  /** The steps, in the order they are shown and, for a `sequential` format, filled. */
  steps: readonly VetoStep[];
  /** `sequential`: a new entry fills the next empty step. `open`: a faction fills any of its own empty
   *  steps, in any order. Either way a player may overwrite a filled step of their own faction. */
  order: 'sequential' | 'open';
  /** The map is the one the bans leave in the pool, set into `shirts_pick` once every ban is in
   *  (`vetoAutoPick()`), rather than picked as a step. */
  autoPick: boolean;
}

/** The veto formats a season can use (`season_phases.veto_format`; the column's check lists the same names).
 *  A format with no `side` step leaves the starting side to a knife round on the server
 *  (`sideSelection()`, `src/lib/side-selection.ts`). */
export const VETO_FORMATS = {
  /** SHIRTS bans one, SKINS bans two, SHIRTS picks from the two left, SKINS picks its starting side. */
  regular: {
    order: 'sequential',
    autoPick: false,
    steps: [
      { field: 'shirts_ban', faction: 'SHIRTS', kind: 'ban', label: 'Shirts ban' },
      { field: 'skins_ban1', faction: 'SKINS', kind: 'ban', label: 'Skins ban' },
      { field: 'skins_ban2', faction: 'SKINS', kind: 'ban', label: 'Skins ban' },
      { field: 'shirts_pick', faction: 'SHIRTS', kind: 'pick', label: 'Shirts pick' },
      { field: 'skins_starting_side', faction: 'SKINS', kind: 'side', label: 'Skins start' },
    ],
  },
  /** Each faction bans two, in any order; the map left is played and a knife round decides sides. */
  gauntlet: {
    order: 'open',
    autoPick: true,
    steps: [
      { field: 'shirts_ban', faction: 'SHIRTS', kind: 'ban', label: 'Shirts ban' },
      { field: 'skins_ban1', faction: 'SKINS', kind: 'ban', label: 'Skins ban' },
      { field: 'shirts_ban2', faction: 'SHIRTS', kind: 'ban', label: 'Shirts ban' },
      { field: 'skins_ban2', faction: 'SKINS', kind: 'ban', label: 'Skins ban' },
    ],
  },
} as const satisfies Record<string, VetoFormat>;

/** A format's name, as `season_phases.veto_format` stores it. */
export type VetoFormatName = keyof typeof VETO_FORMATS;

/** True when `name` names a format in `VETO_FORMATS`. */
export function isVetoFormatName(name: unknown): name is VetoFormatName {
  return typeof name === 'string' && Object.hasOwn(VETO_FORMATS, name);
}

/** The format of a season row created without naming one (the column's default). */
export const DEFAULT_VETO_FORMAT: VetoFormatName = 'regular';

/** The format a season names. Throws on a name `VETO_FORMATS` doesn't have. */
export function vetoFormat(name: string): VetoFormat {
  const format = (VETO_FORMATS as Record<string, VetoFormat>)[name];
  if (!format) throw new Error(`Unknown veto format "${name}"`);
  return format;
}

/** The step of `format` that fills `field`, or `undefined` when the format has none. */
export function vetoStep(format: VetoFormat, field: string): VetoStep | undefined {
  return format.steps.find((s) => s.field === field);
}

/** The fields `format` bans maps in. */
export function vetoBanFields(format: VetoFormat): VetoField[] {
  return format.steps.filter((s) => s.kind === 'ban').map((s) => s.field);
}

/** The step of `format` that picks the starting side, or `undefined` when a knife round decides it. */
export function vetoSideStep(format: VetoFormat): VetoStep | undefined {
  return format.steps.find((s) => s.kind === 'side');
}

/** The map an auto-pick format plays: the one map left in `mapPool` once every ban is set, or `null`
 *  while a ban is missing, the bans leave more or fewer than one map, or the format has no auto-pick. */
export function vetoAutoPick(m: VetoFields, format: VetoFormat, mapPool: string[]): string | null {
  if (!format.autoPick) return null;
  const banFields = vetoBanFields(format);
  const bans = banFields.map((f) => m[f]).filter((v): v is string => v !== null);
  if (bans.length !== banFields.length) return null;
  const remaining = mapPool.filter((map) => !bans.includes(map));
  return remaining.length === 1 ? remaining[0] : null;
}

/** Whether the pick/ban is fully resolved: every step of the format is filled (an auto-pick format's
 *  map is set along with its last ban). */
export function isVetoComplete(m: VetoFields, format: VetoFormat): boolean {
  return format.steps.every((s) => !!m[s.field]);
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
 * (`isVetoComplete()` under its season's `vetoFormatName`), a scrim match — which has no season and no
 * pick/ban — once its lobby has set the map (`shirts_pick`).
 */
export function isReadyToPlay(m: VetoFields & { scrim_night_id: number | null }, vetoFormatName: string | null): boolean {
  if (m.scrim_night_id != null || vetoFormatName === null) return !!m.shirts_pick;
  return isVetoComplete(m, vetoFormat(vetoFormatName));
}

/**
 * The map a match is played on. The two pick columns are mutually exclusive: `shirts_pick` holds the
 * map when SHIRTS picked (and an auto-pick format's map, always), `skins_pick` holds it only when SKINS
 * picked in the regular veto flow — so neither alone is "the picked map". See docs/glossary.md's Veto
 * entry.
 */
export function effectivePickedMap(m: { shirts_pick: string | null; skins_pick: string | null }): string | null {
  return m.shirts_pick ?? m.skins_pick;
}
