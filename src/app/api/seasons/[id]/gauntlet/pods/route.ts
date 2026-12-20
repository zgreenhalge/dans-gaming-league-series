import { NextRequest, NextResponse } from 'next/server';
import { requireAdminAccess } from '@/lib/admin-access';
import { getAdminClient } from '@/lib/supabase-admin';
import { lockInCustomBracket, saveManualDraft } from '@/lib/gauntlet-engine';
import type { DraftPod, DraftSlot } from '@/lib/gauntlet-draft';
import { recordOpsError } from '@/lib/ops-errors';
import { isDateOnly, parseRouteId } from '@/lib/util';
import { accessDenied } from '@/lib/access-control';

function parseSlot(value: unknown): DraftSlot | null {
  if (!value || typeof value !== 'object') return null;
  const kind = (value as { kind?: unknown }).kind;
  if (kind === 'empty') return { kind: 'empty' };
  if (kind === 'seed') {
    const seed = (value as { seed?: unknown }).seed;
    if (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 1) return null;
    return { kind: 'seed', seed };
  }
  if (kind === 'advance') {
    const sourcePodKey = (value as { sourcePodKey?: unknown }).sourcePodKey;
    const ordinal = (value as { ordinal?: unknown }).ordinal;
    if (typeof sourcePodKey !== 'string' || typeof ordinal !== 'number' || !Number.isInteger(ordinal)) return null;
    return { kind: 'advance', sourcePodKey, ordinal };
  }
  return null;
}

function parsePod(value: unknown): DraftPod | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.key !== 'string') return null;
  if (v.persistedId !== null && typeof v.persistedId !== 'number') return null;
  if (v.advance_rule !== 'single' && v.advance_rule !== 'wildcard') return null;
  if (typeof v.is_final !== 'boolean') return null;
  if (typeof v.round_number !== 'number' || !Number.isInteger(v.round_number) || v.round_number < 1) return null;
  if (typeof v.pod_index !== 'number' || !Number.isInteger(v.pod_index) || v.pod_index < 0) return null;
  if (!Array.isArray(v.slots) || v.slots.length !== 4) return null;
  const slots = v.slots.map(parseSlot);
  if (slots.some((s) => s === null)) return null;

  return {
    key: v.key,
    persistedId: v.persistedId as number | null,
    materialized: false,
    round_number: v.round_number,
    pod_index: v.pod_index,
    advance_rule: v.advance_rule,
    is_final: v.is_final,
    slots: slots as DraftSlot[],
  };
}

/**
 * Saves the pod editor's (`GauntletPodEditor`) whole draft. By default it locks the draft in as the
 * gauntlet's unseeded bracket, every round at once (`lockInCustomBracket()`), and answers 409 once the
 * bracket is seeded. With `repair: true` — sent only after the admin confirms a repair in the editor —
 * it reconciles the draft into a seeded bracket instead (`saveManualDraft()`). Either way the client
 * submits the *entire* current draft, not a diff.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const supabaseAdmin = getAdminClient();
  const access = await requireAdminAccess();
  if (!access.ok) return accessDenied(access);

  const { id } = await params;
  const regularSeasonId = parseRouteId(id);
  if (regularSeasonId === null) {
    return NextResponse.json({ error: 'Invalid season ID' }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const start_date: unknown = (body as { start_date?: unknown })?.start_date ?? null;
  if (start_date !== null && !isDateOnly(start_date)) {
    return NextResponse.json({ error: 'Invalid date format (expected YYYY-MM-DD)' }, { status: 400 });
  }

  const rawPods = (body as { pods?: unknown })?.pods;
  if (!Array.isArray(rawPods)) {
    return NextResponse.json({ error: 'pods must be an array' }, { status: 400 });
  }
  const pods = rawPods.map(parsePod);
  if (pods.some((p) => p === null)) {
    return NextResponse.json({ error: 'One or more pods are malformed' }, { status: 400 });
  }

  const repair = (body as { repair?: unknown })?.repair === true;

  let result;
  try {
    result = repair
      ? await saveManualDraft(supabaseAdmin, regularSeasonId, pods as DraftPod[], { startDate: start_date })
      : await lockInCustomBracket(supabaseAdmin, regularSeasonId, pods as DraftPod[], { startDate: start_date });
  } catch (err) {
    // saveManualDraft() already records `gauntlet_manual_save` itself for a materialize-step
    // failure partway through the save — this catches everything else (e.g. `getSeason()`, the
    // season leaderboard/bracket-shape reads, or the lock-in write throwing) so no failure path
    // reaches the browser as a bare 500 with nothing durable behind it.
    await recordOpsError(
      supabaseAdmin,
      'season',
      regularSeasonId,
      'gauntlet_manual_save',
      `Manual bracket save failed: ${(err as Error).message}. Reload and check the bracket before editing further.`,
    );
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }

  switch (result.status) {
    case 'not-eligible':
      return NextResponse.json({ error: result.reason }, { status: 404 });
    case 'invalid':
      return NextResponse.json({ error: result.errors.join(' ') }, { status: 400 });
    case 'seeded':
      return NextResponse.json(
        { error: 'This bracket is already seeded, so it can only be repaired. Confirm the repair to save it.' },
        { status: 409 },
      );
    case 'locked':
      return NextResponse.json({
        gauntletSeasonId: result.gauntletSeasonId,
        qualifiers: result.qualifiers,
        games: result.games,
        rounds: result.rounds,
        seeded: result.seeded,
      });
    case 'saved':
      return NextResponse.json({ gauntletSeasonId: result.gauntletSeasonId, warnings: result.warnings });
  }
}
