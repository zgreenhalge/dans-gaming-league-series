// Core of a match score write — validates the payload, writes `matches.final_score` +
// `player_match_stats`, persists sabremetrics, and runs the rating-recompute + gauntlet-or-season
// completion + steam-id-learning + Discord score-announcement/thread-close hooks. Shared by the
// session-gated `PATCH /api/matches/[id]/score` route (human confirm) and the demo-ingest Action's
// trusted auto-commit (#138), so the write — and every hook it fires — behaves identically regardless
// of who triggers it. This is the only place any of those hooks fire from; a caller never fires them
// itself, so a future caller can't forget to. A scrim match (no week, so no season) is outside the
// league and gets only the steam-id-learning hook.
//
// The Discord hooks fire unconditionally on every write, not just a match's first score — an admin
// correcting an already-played match's score or stats has genuinely changed what the announcement
// message should show, and `notifyMatchScoreReported()` just edits that message in place from current
// truth, so a correction that changes nothing produces an identical edit, not a duplicate post.
// `closeMatchThread()` archiving/locking an already-archived thread is likewise a harmless no-op on
// Discord's side. Neither hook throws internally, so a Discord-side failure here never blocks or
// rolls back the score write itself.
//
// Has no dependency on `next/server` — the demo-ingest Action runs this outside any request scope, so
// `after()` isn't available there. Pass `opts.after` (the route's own `after` import) to defer the
// hooks past the HTTP response; omit it to await them directly, which the Action needs since its
// process exits once `main()` returns.

import type { SupabaseClient } from '@supabase/supabase-js';
import { triggerRatingRecompute } from './ehog-recompute';
import { parseEliminationWarning } from './parsers/rosterResolver';
import { resolvePlayerMatchStatsIds } from './demo/_shared';
import { persistSabremetrics, clearSabremetrics } from './demo/sabremetrics';
import { persistWeaponStats, clearWeaponStats } from './demo/weaponStats';
import { persistMatchKills, clearMatchKills } from './demo/matchKills';
import { persistMatchRounds, clearMatchRounds } from './demo/matchRounds';
import { persistMatchUtilityThrows, clearMatchUtilityThrows } from './demo/matchUtilityThrows';
import { persistMatchRoundEconomy, clearMatchRoundEconomy } from './demo/matchRoundEconomy';
import { persistMatchDamageEvents, clearMatchDamageEvents } from './demo/matchDamageEvents';
import { clearLiveScoreBestEffort } from './demo/liveScore';
import { resolveAndPropagate } from './gauntlet-engine';
import { checkSeasonCompletion, checkGauntletCompletion } from './season-lifecycle';
import { recordOpsError, clearOpsError } from './ops-errors';
import { advanceJobStatus, matchJobKey } from './background-jobs';
import { DEMO_INGEST_JOB_TYPE } from './demo/ingestResult';
import { notifyMatchScoreReported } from './discord-notify';
import { notifyScrimMatchProgress } from './discord-scrim-notify';
import { closeMatchThread, closeGauntletPodThreadIfDone } from './discord-threads';
import { skinsSideFromRoundHistory } from './side-selection';
import type {
  DemoSabremetricStat, DemoWeaponStat, DemoMatchKill, DemoMatchRound,
  DemoMatchUtilityThrow, DemoMatchRoundEconomy, DemoMatchDamageEvent, RoundHistoryEntry,
} from './types';

type PlayerStatInput = {
  player_id: number;
  kills: number;
  assists: number;
  deaths: number;
  damage: number;
  adr?: number | null;
};

/** A match's `player_match_stats` rows keyed by `player_id` — shared shape between the score route
 *  (authorizing the request) and this file's own fallback fetch, so both build the same lookup the
 *  same way. */
export function toStatsByPlayerId(
  rows: { player_id: number; faction: string }[],
): Map<number, { player_id: number; faction: string }> {
  const byPlayerId = new Map<number, { player_id: number; faction: string }>();
  for (const row of rows) byPlayerId.set(row.player_id, row);
  return byPlayerId;
}

const ROUND_CONDITIONS = new Set(['elim', 'bomb', 'defuse', 'time']);

/**
 * Validate the optional round-history payload. Returns a clean array, or null
 * if absent/malformed — never throws, since this data is display-only.
 */
function sanitizeRoundHistory(input: unknown): RoundHistoryEntry[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const clean: RoundHistoryEntry[] = [];
  for (const r of input) {
    if (!r || typeof r !== 'object') return null;
    const { n, winner, side, condition } = r as Record<string, unknown>;
    if (
      typeof n !== 'number' ||
      !Number.isInteger(n) ||
      (winner !== 'SHIRTS' && winner !== 'SKINS') ||
      (side !== 'CT' && side !== 'T') ||
      typeof condition !== 'string' ||
      !ROUND_CONDITIONS.has(condition)
    ) {
      return null;
    }
    clean.push({ n, winner, side, condition: condition as RoundHistoryEntry['condition'] });
  }
  return clean;
}

/**
 * Persist demo-learned steam ids. When exactly one player in this match was resolved by elimination
 * (the ambiguous fallback), the warning carries that demo's steam id + the roster player it was
 * matched to — write it onto the player so future parses resolve by exact id. Guarded to the
 * single-elimination case only; a unique-constraint hit is skipped (that id belongs to someone else).
 */
async function applyEliminationSteamIds(
  supabaseAdmin: SupabaseClient,
  matchId: number,
  warnings: string[],
): Promise<void> {
  const elims = warnings
    .map(parseEliminationWarning)
    .filter((e): e is NonNullable<typeof e> => e !== null);
  if (elims.length !== 1) return; // safety: only when a single player was inferred
  const { rosterName, steamId, demoName } = elims[0];

  const { data: statRows } = await supabaseAdmin
    .from('player_match_stats')
    .select('player_id')
    .eq('match_id', matchId);
  const ids = ((statRows ?? []) as { player_id: number }[]).map((r) => r.player_id);
  if (ids.length === 0) return;

  const { data: players } = await supabaseAdmin.from('players').select('id, name').in('id', ids);
  const target = ((players ?? []) as { id: number; name: string }[]).find((p) => p.name === rosterName);
  if (!target) return;

  // Never duplicate a steam id across players — don't rely on a DB constraint that may not exist.
  const { data: clash } = await supabaseAdmin
    .from('players')
    .select('id')
    .eq('steam_id', steamId)
    .neq('id', target.id)
    .limit(1);
  if (clash && clash.length > 0) {
    console.warn(`learn steam id skipped: ${steamId} already belongs to player ${(clash[0] as { id: number }).id}`);
    return;
  }

  const { error } = await supabaseAdmin
    .from('players')
    .update({ steam_id: steamId, steam_nickname: demoName })
    .eq('id', target.id);
  if (error) console.warn(`learn steam id skipped for player ${target.id}: ${error.message}`);
}

export interface WriteMatchScoreInput {
  shirts: unknown;
  skins: unknown;
  player_stats: unknown;
  sabremetrics?: DemoSabremetricStat[];
  weaponStats?: DemoWeaponStat[];
  matchKills?: DemoMatchKill[];
  matchRounds?: DemoMatchRound[];
  matchUtilityThrows?: DemoMatchUtilityThrow[];
  matchRoundEconomy?: DemoMatchRoundEconomy[];
  matchDamageEvents?: DemoMatchDamageEvent[];
  round_history?: unknown;
  /** The overtime half size the demo showed (`ParsedDemoResult.ot_rounds_per_half`). Stored as
   *  `matches.ot_rounds_per_half` when a positive integer; anything else leaves the column as is. */
  ot_rounds_per_half?: unknown;
  /** Parser warnings, forwarded so a single elimination-resolved match can learn a steam id. Only
   *  applied when `opts.learnSteamIds` is set. */
  warnings?: string[];
}

export interface WriteMatchScoreOptions {
  /** Learn a demo-resolved steam id from a single elimination warning. Admin-only in the interactive
   *  route (a non-admin caller could otherwise forge a warning to hijack another player's steam
   *  identity); the demo-ingest Action never sets this since auto-commit requires zero warnings. */
  learnSteamIds?: boolean;
  /** The calling request's `after()` (from `next/server`) — defers the recompute/gauntlet/season hooks
   *  past the HTTP response. Omit outside a request scope (the demo-ingest Action), where the hooks
   *  are awaited directly instead so they finish before the process exits. */
  after?: (fn: () => void | Promise<void>) => void;
  /** The match's season id/gauntlet flag and this match's player→faction map, when the caller already
   *  fetched both — the interactive score route needs them to authorize the request before ever
   *  calling here, so passing them through avoids re-querying `matches`/`player_match_stats` from
   *  scratch. Omit to have this function fetch both itself (the demo-ingest Action, which has
   *  neither in hand). */
  matchContext?: {
    /** `null` for a scrim match, which has no season. */
    seasonId: number | null;
    isGauntlet: boolean;
    statsByPlayerId: Map<number, { player_id: number; faction: string }>;
  };
}

export type WriteMatchScoreResult = { ok: true } | { ok: false; error: string; status: number };

/** Runs `fn`, logging (not throwing) on failure — shared by every post-score hook step below so one
 *  step's failure never blocks a sibling step. */
async function isolateFailure(label: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error(`${label} failed:`, err);
  }
}

/**
 * Gauntlet-only completion step, run as an explicit two-step pipeline rather than two independent
 * hooks: propagate this match's result through the bracket, then check whether the season has now
 * finished. Order matters — checking completion before propagation settles can see an incomplete
 * round (the final round not yet materialized) as "every existing match played" and archive early
 * (see docs/architecture.md). Each step isolates its own failure so one never blocks the other.
 * `deps` defaults to the real implementations; a test can inject fakes to assert ordering.
 */
export async function runGauntletCompletionPipeline(
  supabaseAdmin: SupabaseClient,
  matchId: number,
  gauntletSeasonId: number,
  deps: {
    resolveAndPropagate: typeof resolveAndPropagate;
    checkGauntletCompletion: typeof checkGauntletCompletion;
  } = { resolveAndPropagate, checkGauntletCompletion },
): Promise<void> {
  await isolateFailure(`gauntlet propagate(${matchId})`, () => deps.resolveAndPropagate(supabaseAdmin, matchId));
  await isolateFailure(`gauntlet completion check(${gauntletSeasonId})`, () =>
    deps.checkGauntletCompletion(supabaseAdmin, gauntletSeasonId),
  );
}

async function runSeasonCompletionCheck(supabaseAdmin: SupabaseClient, seasonId: number): Promise<void> {
  await isolateFailure(`season completion check(${seasonId})`, () => checkSeasonCompletion(supabaseAdmin, seasonId));
}

/** `warnings` may be an empty array (a clean confirm) — still clear a stale ops error;
 *  elimination-learning itself is only meaningful with at least one warning to parse. */
async function runSteamIdLearningHook(
  supabaseAdmin: SupabaseClient,
  matchId: number,
  learnSteamIds: boolean | undefined,
  warnings: string[] | undefined,
): Promise<void> {
  if (!learnSteamIds || !warnings) return;
  try {
    if (warnings.length > 0) await applyEliminationSteamIds(supabaseAdmin, matchId, warnings);
    await clearOpsError(supabaseAdmin, 'match', matchId, 'steam_id_learn');
  } catch (err) {
    console.error(`learn steam id(${matchId}) failed:`, err);
    await recordOpsError(supabaseAdmin, 'match', matchId, 'steam_id_learn', `Learn steam id failed: ${(err as Error).message}`);
  }
}

export async function writeMatchScore(
  supabaseAdmin: SupabaseClient,
  matchId: number,
  input: WriteMatchScoreInput,
  opts: WriteMatchScoreOptions = {},
): Promise<WriteMatchScoreResult> {
  const {
    shirts, skins, player_stats, sabremetrics, weaponStats, matchKills, matchRounds,
    matchUtilityThrows, matchRoundEconomy, matchDamageEvents, round_history, ot_rounds_per_half, warnings,
  } = input;

  if (typeof shirts !== 'number' || typeof skins !== 'number' || !Number.isInteger(shirts) || !Number.isInteger(skins)) {
    return { ok: false, error: 'shirts and skins must be integers', status: 400 };
  }
  if (shirts < 0 || skins < 0) {
    return { ok: false, error: 'Scores cannot be negative', status: 400 };
  }
  const roundsPlayed = shirts + skins;
  if (roundsPlayed === 0) {
    return { ok: false, error: 'A played match has at least one round', status: 400 };
  }
  if (!Array.isArray(player_stats) || player_stats.length === 0) {
    return { ok: false, error: 'player_stats must be a non-empty array', status: 400 };
  }

  let seasonId: number | null;
  let isGauntlet: boolean;
  let statsByPlayerId: Map<number, { player_id: number; faction: string }>;
  if (opts.matchContext) {
    ({ seasonId, isGauntlet, statsByPlayerId } = opts.matchContext);
  } else {
    // Neither read depends on the other — both need only `matchId` — so they run together rather
    // than as two sequential round trips.
    const [{ data: matchRow }, { data: matchStats }] = await Promise.all([
      supabaseAdmin
        .from('matches')
        .select('id, weeks(season_id, seasons(is_gauntlet))')
        .eq('id', matchId)
        .maybeSingle(),
      supabaseAdmin
        .from('player_match_stats')
        .select('player_id, faction')
        .eq('match_id', matchId),
    ]);
    if (!matchRow) return { ok: false, error: 'Match not found', status: 404 };
    // A scrim match has no week, so no season.
    const m = matchRow as unknown as { weeks: { season_id: number; seasons: { is_gauntlet: boolean } } | null };
    seasonId = m.weeks?.season_id ?? null;
    isGauntlet = m.weeks?.seasons?.is_gauntlet ?? false;
    statsByPlayerId = toStatsByPlayerId((matchStats ?? []) as { player_id: number; faction: string }[]);
  }

  const updates: Array<{
    player_id: number;
    kills: number;
    assists: number;
    deaths: number;
    damage: number;
    adr: number;
    rounds_played: number;
    rounds_won: number;
    is_win: boolean;
  }> = [];

  for (const row of player_stats as PlayerStatInput[]) {
    if (typeof row.player_id !== 'number') {
      return { ok: false, error: 'Each stat row must have a numeric player_id', status: 400 };
    }
    const statRow = statsByPlayerId.get(row.player_id);
    if (!statRow) {
      return { ok: false, error: `player_id ${row.player_id} is not in this match`, status: 400 };
    }
    for (const field of ['kills', 'assists', 'deaths', 'damage'] as const) {
      if (typeof row[field] !== 'number' || !Number.isInteger(row[field]) || row[field] < 0) {
        return {
          ok: false,
          error: `${field} must be a non-negative integer for player_id ${row.player_id}`,
          status: 400,
        };
      }
    }
    if (row.adr != null && (typeof row.adr !== 'number' || row.adr < 0)) {
      return {
        ok: false,
        error: `adr must be a non-negative number for player_id ${row.player_id}`,
        status: 400,
      };
    }

    const faction = statRow.faction;
    const roundsWon = faction === 'SHIRTS' ? shirts : skins;
    const isWin = faction === 'SHIRTS' ? shirts > skins : skins > shirts;
    const adr =
      row.adr != null
        ? Math.round(row.adr)
        : roundsPlayed > 0
          ? Math.round(row.damage / roundsPlayed)
          : 0;

    updates.push({
      player_id: row.player_id,
      kills: row.kills,
      assists: row.assists,
      deaths: row.deaths,
      damage: row.damage,
      adr,
      rounds_played: roundsPlayed,
      rounds_won: roundsWon,
      is_win: isWin,
    });
  }

  const roundHistory = sanitizeRoundHistory(round_history);

  const finalScore = `${shirts}-${skins}`;
  const { error: matchErr } = await supabaseAdmin
    .from('matches')
    .update({
      final_score: finalScore,
      round_history: roundHistory,
      ...(Number.isInteger(ot_rounds_per_half) && (ot_rounds_per_half as number) > 0
        ? { ot_rounds_per_half }
        : {}),
    })
    .eq('id', matchId);
  if (matchErr) return { ok: false, error: matchErr.message, status: 500 };

  // A knife round leaves the starting side to the demo: fill it from the round history, so
  // `skins_starting_side` is `null` only while the side isn't known. A side set before the match is
  // kept (see src/lib/side-selection.ts).
  const demoSide = skinsSideFromRoundHistory(roundHistory);
  if (demoSide) {
    const { error: sideErr } = await supabaseAdmin
      .from('matches')
      .update({ skins_starting_side: demoSide })
      .eq('id', matchId)
      .is('skins_starting_side', null);
    if (sideErr) return { ok: false, error: sideErr.message, status: 500 };
  }

  // Normally a no-op: the demo-ingest/replay-extract pipeline already cleared this row once the demo
  // landed, well before any demo-backed score reaches here. This is the fallback for a score confirmed
  // with no demo ever pulled (e.g. a manual override after a failed DatHost pull), so the row can't
  // linger forever in that case.
  await clearLiveScoreBestEffort(supabaseAdmin, matchId);

  // Same choke point reconciles the demo-ingest job row, if one exists — a manual confirm (browser
  // upload, or the review card) can follow a run that left the row at `failed`/`parsed`/`quarantined`,
  // and nothing else ever moves it off that stale state. No `onlyIfStatus`: the real score landing is
  // authoritative regardless of whatever the row was stuck at. A no-op for a match with no job row at
  // all (e.g. scored without a demo, on a hosting-less season).
  try {
    await advanceJobStatus(supabaseAdmin, DEMO_INGEST_JOB_TYPE, matchJobKey(matchId), {
      status: 'confirmed',
      stage: 'confirmed',
      error_message: null,
      finished_at: new Date().toISOString(),
    });
  } catch (e) {
    console.error(`reconcile demo_ingest job(${matchId}) failed (non-fatal):`, e);
  }

  // A single batched, atomic upsert rather than one round trip per player (at most 4 rows — 2v2
  // Wingman — but still an avoidable cost on the hottest write path in the app). Every row here is
  // already known to exist (validated against `statsByPlayerId` above), so the upsert always takes
  // the update branch; `faction` is carried along unchanged since Postgres' `ON CONFLICT DO UPDATE`
  // still needs a value for every NOT NULL column in the VALUES list.
  const { error: statErr } = await supabaseAdmin
    .from('player_match_stats')
    .upsert(
      updates.map((u) => ({
        match_id: matchId,
        player_id: u.player_id,
        faction: statsByPlayerId.get(u.player_id)!.faction,
        kills: u.kills,
        assists: u.assists,
        deaths: u.deaths,
        damage: u.damage,
        adr: u.adr,
        rounds_played: u.rounds_played,
        rounds_won: u.rounds_won,
        is_win: u.is_win,
      })),
      { onConflict: 'match_id,player_id' },
    );
  if (statErr) return { ok: false, error: statErr.message, status: 500 };

  // Sabremetrics and weapon-category/round-economy breakdowns (#279): upsert or clean up, each
  // non-fatal (never rolls back the committed score) and independent of the other, so they run
  // concurrently rather than serialized behind each other's Supabase round-trip. All six branches
  // resolve the same player_id -> player_match_stats.id map, so it's resolved once up front and
  // handed to each — kept independent of the branches below (caught rather than left to reject
  // anything) so a failure here can't take any branch down with it: a branch that doesn't get a
  // resolved map falls back to resolving its own copy, keeping its own independent error handling.
  let pmsById: Map<number, number> | undefined;
  try {
    pmsById = await resolvePlayerMatchStatsIds(matchId);
  } catch (e) {
    console.error('Shared player_match_stats id resolution failed (non-fatal, each branch will resolve its own):', e);
  }
  await Promise.all([
    (async () => {
      try {
        if (sabremetrics && sabremetrics.length > 0) {
          await persistSabremetrics(matchId, sabremetrics, pmsById);
        } else {
          await clearSabremetrics(matchId, pmsById);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'sabremetrics_persist');
      } catch (e) {
        console.error('Sabremetrics write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'sabremetrics_persist', `Sabremetrics write failed: ${(e as Error).message}`);
      }
    })(),
    (async () => {
      try {
        if (weaponStats && weaponStats.length > 0) {
          await persistWeaponStats(matchId, weaponStats, pmsById);
        } else {
          await clearWeaponStats(matchId);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'weapon_stats_persist');
      } catch (e) {
        console.error('Weapon stats write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'weapon_stats_persist', `Weapon stats write failed: ${(e as Error).message}`);
      }
    })(),
    (async () => {
      try {
        if (matchKills && matchKills.length > 0) {
          await persistMatchKills(matchId, matchKills, pmsById);
        } else {
          await clearMatchKills(matchId);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'match_kills_persist');
      } catch (e) {
        console.error('Match kills write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'match_kills_persist', `Match kills write failed: ${(e as Error).message}`);
      }
    })(),
    (async () => {
      try {
        if (matchRounds && matchRounds.length > 0) {
          await persistMatchRounds(matchId, matchRounds);
        } else {
          await clearMatchRounds(matchId);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'match_rounds_persist');
      } catch (e) {
        console.error('Match rounds write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'match_rounds_persist', `Match rounds write failed: ${(e as Error).message}`);
      }
    })(),
    (async () => {
      try {
        if (matchUtilityThrows && matchUtilityThrows.length > 0) {
          await persistMatchUtilityThrows(matchId, matchUtilityThrows, pmsById);
        } else {
          await clearMatchUtilityThrows(matchId);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'match_utility_throws_persist');
      } catch (e) {
        console.error('Match utility throws write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'match_utility_throws_persist', `Match utility throws write failed: ${(e as Error).message}`);
      }
    })(),
    (async () => {
      try {
        if (matchRoundEconomy && matchRoundEconomy.length > 0) {
          await persistMatchRoundEconomy(matchId, matchRoundEconomy, pmsById);
        } else {
          await clearMatchRoundEconomy(matchId);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'match_round_economy_persist');
      } catch (e) {
        console.error('Match round economy write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'match_round_economy_persist', `Match round economy write failed: ${(e as Error).message}`);
      }
    })(),
    (async () => {
      try {
        if (matchDamageEvents && matchDamageEvents.length > 0) {
          await persistMatchDamageEvents(matchId, matchDamageEvents, pmsById);
        } else {
          await clearMatchDamageEvents(matchId);
        }
        await clearOpsError(supabaseAdmin, 'match', matchId, 'match_damage_events_persist');
      } catch (e) {
        console.error('Match damage events write/delete failed (non-fatal):', e);
        await recordOpsError(supabaseAdmin, 'match', matchId, 'match_damage_events_persist', `Match damage events write failed: ${(e as Error).message}`);
      }
    })(),
  ]);

  // Independent hooks — run concurrently (each already isolates its own failure) rather than
  // serializing behind the recompute's fetch, which never gates the others. The gauntlet branch is
  // itself an ordered two-step pipeline (see runGauntletCompletionPipeline). The Discord
  // score-announcement + thread-close hooks fire unconditionally on every write — see this file's
  // header for why that's correct rather than spammy.
  const runHooks = async (): Promise<void> => {
    // A scrim match (no season) is outside the league: no rating, season or bracket to update, and no
    // Discord match thread or score announcement. Steam-id learning applies, and its night's Discord
    // message shows the final score.
    if (seasonId === null) {
      await Promise.all([
        runSteamIdLearningHook(supabaseAdmin, matchId, opts.learnSteamIds, warnings),
        notifyScrimMatchProgress(supabaseAdmin, matchId),
      ]);
      return;
    }
    const leagueSeasonId = seasonId;
    await Promise.all([
      triggerRatingRecompute(supabaseAdmin, { jobKey: matchJobKey(matchId) }),
      isGauntlet
        ? runGauntletCompletionPipeline(supabaseAdmin, matchId, leagueSeasonId)
        : runSeasonCompletionCheck(supabaseAdmin, leagueSeasonId),
      runSteamIdLearningHook(supabaseAdmin, matchId, opts.learnSteamIds, warnings),
      notifyMatchScoreReported(supabaseAdmin, matchId),
      // A gauntlet pod's thread coordinates both of its games — closing it after only one is scored
      // would cut off coordination for the one still unplayed, so this waits for both.
      isGauntlet ? closeGauntletPodThreadIfDone(supabaseAdmin, matchId) : closeMatchThread(supabaseAdmin, matchId),
    ]);
  };

  if (opts.after) opts.after(runHooks);
  else await runHooks();

  return { ok: true };
}
