/**
 * A test-local fake for the `set_gauntlet_veto_format` Postgres RPC
 * (supabase/migrations/20261231120000_set_gauntlet_veto_format.sql) — see fakeSupabase.ts's header
 * on why `.rpc()` needs a per-name fake.
 * The SQL itself is covered by supabase/tests/database/set_gauntlet_veto_format.test.sql.
 */

import type { FakeDb, RpcHandler, Row } from './fakeSupabase';
import { findPhase } from './seasonRows';
import { VETO_FIELDS } from '../veto';
import { RUNNING_SERVER_STATES } from '../scrim-matches';

export function makeSetGauntletVetoFormatRpc(): RpcHandler {
  return (args, db: FakeDb) => {
    const seasonId = args.p_season_id as number;
    const veto = args.p_veto as string;
    const playoffs = findPhase(db, seasonId, 'playoffs');
    if (!playoffs) return 'no-playoffs';

    const weekIds = new Set((db.weeks ?? []).filter((w) => w.season_id === seasonId && w.phase === 'playoffs').map((w) => w.id));
    const matches = (db.matches ?? []).filter((m) => weekIds.has(m.week_id));
    const matchIds = new Set(matches.map((m) => m.id));

    if (matches.some((m) => m.final_score != null)) return 'started';
    if ((db.match_server_state ?? []).some((s) => matchIds.has(s.match_id) && RUNNING_SERVER_STATES.has(s.server_state as string))) {
      return 'server-busy';
    }
    const winRounds = playoffs.target_win_rounds as number;
    const gameOver = (s: Row) => Math.max(s.shirts_score as number, s.skins_score as number) >= winRounds;
    if ((db.live_match_score ?? []).some((s) => matchIds.has(s.match_id) && gameOver(s))) return 'started';

    if (playoffs.veto_format !== veto) {
      for (const m of matches) for (const field of [...VETO_FIELDS, 'skins_pick']) m[field] = null;
    }
    playoffs.veto_format = veto;
    const stored = playoffs.format_settings as { settings?: object } | null | undefined;
    if (stored?.settings) playoffs.format_settings = { ...stored, settings: { ...stored.settings, veto } };
    return 'replaced';
  };
}
