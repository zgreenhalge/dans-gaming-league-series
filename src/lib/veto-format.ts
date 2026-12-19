/** How a match's map and starting sides are decided:
 * - `pick-ban` — Shirts ban, Skins ban, Skins ban, Shirts pick, then Skins picks its starting side.
 * - `four-ban` — each team bans two maps, the one map left is played, and a knife round decides
 *   sides.
 * A season's phase sets it for every match in it (`seasonVetoFormat()`, `veto.ts`). */
export type VetoFormat = 'pick-ban' | 'four-ban';

export const VETO_FORMATS: readonly VetoFormat[] = ['pick-ban', 'four-ban'];
