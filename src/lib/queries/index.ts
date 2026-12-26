// Barrel — re-exports every domain module so `@/lib/queries` keeps resolving unchanged for all
// existing callers. `_shared.ts` (batchedIn, …) and `_paging.ts` (fetchAllPages, asPage) are
// intentionally not re-exported here — they're plumbing imported directly by the code that pages a read.
export * from './seasons';
export * from './feedback';
export * from './recap';
export type * from '../season-recap';
export * from './season-schedule-draft';
export * from './schedule';
export * from './schedule-lab';
export * from './win-probability';
export * from './gauntlet-preview';
export * from './match';
export * from './admin';
export * from './player';
export * from './leaderboard';
export * from './gauntlet';
export * from './groups';
export * from './trophies';
export * from './maps';
export * from './h2h';
export * from './home';
export * from './statistics';
export * from './playerSummary';
export * from './myStats';
export * from './ehog';
export * from './sabremetrics';
export * from './replay';
export * from './ops';
export * from './weaponStats';
export * from './kills';
export * from './rounds';
export * from './utility';
export * from './damage';
export * from './duels';
export * from './roundEconomy';
export * from './scrims';
export * from './scrimStats';
