/**
 * A test-local fake for the `replace_gauntlet_shape` Postgres RPC
 * (supabase/migrations/20261225120000_add_season_phases.sql) — see fakeSupabase.ts's header
 * on why `.rpc()` needs a per-name fake. Shared by every test that builds or replaces a gauntlet's
 * bracket shape (`tryBuildGauntletShape()`, `tryReplaceGauntletSettings()`, `lockInCustomBracket()` in
 * `gauntlet-engine.ts`).
 * The SQL itself is covered by supabase/tests/database/replace_gauntlet_shape.test.sql.
 */

import type { FakeDb, RpcHandler, Row } from './fakeSupabase';
import { findPhase } from './seasonRows';

type RpcPod = {
  key: string;
  round_number: number;
  pod_index: number;
  advance_rule: string;
  is_final: boolean;
  slots: { slot_index: number; source_kind: 'seed' | 'pod'; source_seed: number | null; source_key: string | null }[];
};

/** Mirrors the real function: refuses a season with no playoffs phase (`'no-playoffs'`) or a seeded
 *  bracket (`'seeded'`), otherwise replaces the season's pods and slots and its playoffs settings — or,
 *  for null pods, the settings alone. Storing them sets `format_settings`, and `veto_format` to the
 *  settings' `veto`. */
export function makeReplaceGauntletShapeRpc(): RpcHandler {
  return (args, db: FakeDb) => {
    const seasonId = args.p_season_id as number;
    const playoffs = findPhase(db, seasonId, 'playoffs');
    if (!playoffs) return 'no-playoffs';

    const pods = (db.gauntlet_pods ??= []);
    const slots = (db.gauntlet_pod_slots ??= []);
    const seasonPodIds = new Set(pods.filter((p) => p.season_id === seasonId).map((p) => p.id as number));
    const seeded =
      pods.some((p) => p.season_id === seasonId && (p.match1_id != null || p.week_id != null)) ||
      slots.some((s) => seasonPodIds.has(s.pod_id as number) && s.player_id != null);
    if (seeded) return 'seeded';
    const veto = (args.p_phase as { settings?: { veto?: string } } | null)?.settings?.veto;
    const storePhase = () => {
      playoffs.format_settings = args.p_phase;
      if (veto != null) playoffs.veto_format = veto;
    };
    if (args.p_pods == null) {
      storePhase();
      return 'replaced';
    }

    db.gauntlet_pod_slots = slots.filter((s) => !seasonPodIds.has(s.pod_id as number));
    db.gauntlet_pods = pods.filter((p) => p.season_id !== seasonId);
    storePhase();

    const nextId = (rows: Row[]) => 1 + Math.max(0, ...rows.map((r) => r.id as number));
    const idByKey = new Map<string, number>();
    for (const pod of args.p_pods as RpcPod[]) {
      const id = nextId(db.gauntlet_pods);
      db.gauntlet_pods.push({
        id, season_id: seasonId, round_number: pod.round_number, pod_index: pod.pod_index,
        advance_rule: pod.advance_rule, is_final: pod.is_final, week_id: null, match1_id: null, match2_id: null,
      });
      idByKey.set(pod.key, id);
    }
    for (const pod of args.p_pods as RpcPod[]) {
      for (const slot of pod.slots) {
        const sourcePodId = slot.source_key == null ? null : idByKey.get(slot.source_key);
        if (slot.source_kind === 'pod' && sourcePodId == null) throw new Error(`unknown source pod ${slot.source_key}`);
        db.gauntlet_pod_slots.push({
          id: nextId(db.gauntlet_pod_slots), pod_id: idByKey.get(pod.key), slot_index: slot.slot_index,
          source_kind: slot.source_kind, source_seed: slot.source_seed, source_pod_id: sourcePodId ?? null, player_id: null,
        });
      }
    }
    return 'replaced';
  };
}
