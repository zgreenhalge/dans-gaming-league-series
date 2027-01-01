/** Builds the `seasons` and `season_phases` rows a fake database holds for some seasons. */

import type { Row } from './fakeSupabase';

export interface SeasonSpec extends Row {
  id: number;
  name: string;
  /** The regular phase's columns; a season always has one. */
  regular?: Row;
  /** The playoffs phase's columns; omit for a season with no gauntlet. */
  playoffs?: Row;
}

/** One `season_phases` row, with the column defaults the database gives it. */
export function phaseRow(seasonId: number, phase: 'regular' | 'playoffs', columns: Row = {}): Row {
  return {
    season_id: seasonId,
    phase,
    status: 'UPCOMING',
    start_date: null,
    target_win_rounds: 13,
    veto_format: phase === 'playoffs' ? 'gauntlet' : 'regular',
    format_settings: null,
    format_stage_weeks: null,
    ...columns,
  };
}

export function seasonTables(...specs: SeasonSpec[]): { seasons: Row[]; season_phases: Row[] } {
  return {
    seasons: specs.map((spec) => {
      const season: Row = { buy_in_amount: null, roster_locked: false, map_pool: null, schedule_requirement: 'round-robin', ...spec };
      delete season.regular;
      delete season.playoffs;
      return season;
    }),
    season_phases: specs.flatMap(({ id, regular, playoffs }) => [
      phaseRow(id, 'regular', regular),
      ...(playoffs ? [phaseRow(id, 'playoffs', playoffs)] : []),
    ]),
  };
}

/** The `phase` row of `seasonId` in a fake database, undefined when the season has none. */
export function findPhase(db: Record<string, Row[]>, seasonId: number, phase: 'regular' | 'playoffs'): Row | undefined {
  return (db.season_phases ?? []).find((p) => p.season_id === seasonId && p.phase === phase);
}
