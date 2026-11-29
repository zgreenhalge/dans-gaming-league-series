// Live in-match score, derived from MatchZy remote-log events (`going_live`, `round_end`,
// `map_result`) and shown on the match page while a match is actually being played — well before the
// demo lands. `live_match_score` is a one-row-per-match table (Postgres, in the `supabase_realtime`
// publication) rather than an R2 artifact, so the match page can subscribe to it directly the same way
// `MatchServerPanel` subscribes to `matches` — no polling. `match_id` is this table's primary key, so
// Postgres's default replica identity (which always includes the primary key) is enough for Realtime
// to deliver DELETE events matching a `match_id=eq.` filter — no `REPLICA IDENTITY FULL` needed; if
// this table's key ever changes, re-verify that.
//
// The row is cleared as soon as the match's demo is confirmed present in R2 — `demo-ingest.ts` and
// `replay-extract.ts` both pull their demo through `pullDemoAndClearLiveScore()` below rather than
// calling `ensureDemoInR2()` (`fetchFromDathost.ts`) directly, so the pairing can't be forgotten by a
// future caller; whichever of them actually owns the pull clears it, and the other's redundant call is
// a cheap no-op. `/api/matches/[id]/demo/parse` (the in-request path `DemoUploadModal` uses to edit an
// already-played match's stats from a fresh demo) clears it too, the moment it confirms the R2 read
// succeeded — before attempting to parse, since a demo salvaged after a server issue can be partial/
// corrupt and fail to parse without that making it any less proof the match is over. Not at
// `map_result` (GOTV's flush can lag well behind the event, so the demo may not exist yet) and not
// once a score is confirmed (auto-commit or a human confirm can lag well behind the demo landing,
// especially for a quarantined/staged-for-review match). A demo existing is proof the match is over
// regardless of whether its stats have been derived yet, so that's the point the "Live" label should
// stop being true. `writeMatchScore()` (`matchScore.ts`) also clears the row as a fallback, for the
// rare case a score gets confirmed with no demo ever pulled (e.g. a manual override after a failed
// DatHost pull) — by the time any demo-backed score lands, this has always already run.
//
// Field names for `round_end`'s payload match `map_result`'s confirmed shape (`matchid`,
// `team1.score`/`team2.score` — `buildMatchzyConfig` fixes team1 = SHIRTS, team2 = SKINS), plus a
// `team1.players[]`/`team2.players[]` per-player stats list (`steamid`, `name`,
// `stats.{kills,deaths,assists,damage,rounds_played,...}`) that both events also carry.
// `parseLiveScoreEvent` fails soft (returns `null`) on an unrecognized shape rather than throwing, so
// a wrong guess here just means the live display doesn't update for that event. `map_result` reuses
// the same `team1`/`team2` reader as `round_end` (it's the same shape, just with no round number).

import type { SupabaseClient } from '@supabase/supabase-js';
import { ensureDemoInR2 } from './fetchFromDathost';
import { recordOpsError, clearOpsError } from '../ops-errors';

const LIVE_SCORE_CLEAR_OP = 'live_score_clear';

/** One player's running per-match stats as of a `round_end`/`map_result` event — MatchZy's own
 *  `name` is kept alongside `steamId` so a caller resolving to a rostered player can still show
 *  *something* readable for a steam_id it doesn't recognize (an unlinked sub, e.g.). */
export interface LiveRoundPlayerStat {
  steamId: string;
  name: string;
  kills: number;
  deaths: number;
  assists: number;
  damage: number;
  roundsPlayed: number;
}

export interface LiveScoreRow {
  matchId: number;
  shirts: number;
  skins: number;
  /** Rounds completed so far, or `null` when not reported (`going_live`, or `map_result`, which
   *  doesn't carry a round number). */
  round: number | null;
  /** Per-player running stats, split by side (team1 = shirts, team2 = skins) — present only for a
   *  `round_end`/`map_result` event whose payload actually carried a `players[]` list (`going_live`
   *  never does, since no round has happened yet). This is derived from the event body at parse time,
   *  not a `live_match_score` column — nothing reads it back from the DB, so it's never persisted;
   *  it exists purely for a same-request consumer (`notifyMatchLiveScore()`) to build a live box score
   *  without a second pass over the raw body. Always `null` on a row read back via `getLiveScore()`/
   *  `rowToLiveScore()` for that reason. */
  players: { shirts: LiveRoundPlayerStat[]; skins: LiveRoundPlayerStat[] } | null;
  /** When this row was last written — lets a consumer that reads from more than one source (an
   *  initial GET racing a Realtime subscription, e.g. `MatchScoreHero`/`LiveMatchTicker`) tell which
   *  one is newer instead of trusting arrival order. */
  updatedAt: string;
}

/** Raw `live_match_score` columns, as both a Postgres `select()` and a Realtime `payload.new` return
 *  them. Shared by `getLiveScore` below and `MatchScoreHero`/`LiveMatchTicker`'s Realtime handlers so
 *  the snake_case → camelCase mapping lives in exactly one place. */
export interface LiveScoreDbRow {
  shirts_score: number;
  skins_score: number;
  round: number | null;
  updated_at: string;
}

export function rowToLiveScore(matchId: number, row: LiveScoreDbRow): LiveScoreRow {
  return { matchId, shirts: row.shirts_score, skins: row.skins_score, round: row.round, players: null, updatedAt: row.updated_at };
}

/** A live-score update's position in time for a given match — its `updated_at`, or `'deleted'` once
 *  the row's gone (a delete carries no timestamp to compare, and is always the last word for that
 *  match). */
export type LiveScoreVersion = string | 'deleted';

/**
 * Guards a live-score display fed by more than one out-of-order source — an initial GET racing a
 * Realtime subscription, both `MatchScoreHero` (one fixed match for its whole mount) and
 * `LiveMatchTicker` (the match it's tracking can change over time, as different matches go live) hit
 * this same race. Returns an `accept(matchId, version)` function: call it with each update as it
 * arrives, and only apply the accompanying value when it returns `true`.
 *
 * An update for a *different* match than the last-accepted one is always accepted — that's
 * unambiguously fresh, not a race. An update for the *same* match is accepted only if it's newer than
 * what's already landed; once that match's version is `'deleted'`, nothing else for it is accepted
 * (a live score never comes back for a scored match) — but a later update naming a different match
 * still is, so the guard itself isn't a one-shot: it keeps working for whatever match comes next. */
export function createLiveScoreGuard() {
  let state: { matchId: number; version: LiveScoreVersion } | null = null;
  return function accept(matchId: number, version: LiveScoreVersion): boolean {
    if (state && state.matchId === matchId) {
      if (state.version === 'deleted') return false;
      if (version !== 'deleted' && version <= state.version) return false;
    }
    state = { matchId, version };
    return true;
  };
}

/** What's parsed out of an incoming remote-log body — no `updatedAt`, since that's stamped at write
 *  time, not carried by the event itself. */
interface ParsedLiveScoreEvent {
  matchId: number;
  shirts: number;
  skins: number;
  round: number | null;
  players: { shirts: LiveRoundPlayerStat[]; skins: LiveRoundPlayerStat[] } | null;
}

/** Reads one side's `players[]` list off a `round_end`/`map_result` team object, skipping any entry
 *  missing a `steamid` or `stats` block rather than failing the whole parse over one bad entry.
 *  Returns `[]` (not `null`) when `team.players` is absent entirely — the caller decides what an empty
 *  list on both sides means. */
function parsePlayerStats(team: Record<string, unknown> | undefined): LiveRoundPlayerStat[] {
  const rawPlayers = Array.isArray(team?.players) ? team.players : [];
  const players: LiveRoundPlayerStat[] = [];
  for (const raw of rawPlayers) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    const steamId = String(p.steamid ?? '');
    const stats = p.stats as Record<string, unknown> | undefined;
    if (!steamId || !stats) continue;
    players.push({
      steamId,
      name: String(p.name ?? ''),
      kills: Number(stats.kills) || 0,
      deaths: Number(stats.deaths) || 0,
      assists: Number(stats.assists) || 0,
      damage: Number(stats.damage) || 0,
      roundsPlayed: Number(stats.rounds_played) || 0,
    });
  }
  return players;
}

/** `going_live` seeds the display at 0-0 with no players yet; `round_end`/`map_result` carry the
 *  running/final score plus each side's `players[]` list, when the payload includes one. Anything
 *  else returns `null`. */
function parseLiveScoreEvent(body: unknown): ParsedLiveScoreEvent | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const matchId = Number(b.matchid);
  if (!Number.isInteger(matchId) || matchId <= 0) return null;

  if (b.event === 'going_live') {
    return { matchId, shirts: 0, skins: 0, round: null, players: null };
  }

  if (b.event === 'round_end' || b.event === 'map_result') {
    const team1 = b.team1 as Record<string, unknown> | undefined;
    const team2 = b.team2 as Record<string, unknown> | undefined;
    const shirts = Number(team1?.score);
    const skins = Number(team2?.score);
    if (!Number.isInteger(shirts) || !Number.isInteger(skins) || shirts < 0 || skins < 0) return null;
    const roundRaw = b.round_number ?? b.roundnumber ?? b.round;
    const round = Number(roundRaw);
    const shirtsPlayers = parsePlayerStats(team1);
    const skinsPlayers = parsePlayerStats(team2);
    return {
      matchId,
      shirts,
      skins,
      round: Number.isInteger(round) && round >= 0 ? round : null,
      players: shirtsPlayers.length > 0 || skinsPlayers.length > 0 ? { shirts: shirtsPlayers, skins: skinsPlayers } : null,
    };
  }

  return null;
}

/** What `putLiveScoreEvent()` wrote: the row, plus the scrim night the match belongs to (`null` for a
 *  league match). */
export interface LiveScoreWrite extends LiveScoreRow {
  scrimNightId: number | null;
}

/** Parse a raw remote-log body and upsert it if it's a live-score-relevant event; a no-op (returning
 *  `null`) for any other event type. Returns the row it just wrote, plus that same event's parsed
 *  `players` (see `LiveScoreRow.players` — never itself written to `live_match_score`) — so a caller
 *  that also needs to react to the new score (`matchzy-log`'s route, feeding `notifyMatchLiveScore()`)
 *  doesn't have to pay for a second pass over the raw body to get back what this function already
 *  parsed a moment earlier. The upsert reads the match's `scrim_night_id` back in the same round
 *  trip, so the route can tell a scrim match without a lookup of its own. */
export async function putLiveScoreEvent(admin: SupabaseClient, body: unknown): Promise<LiveScoreWrite | null> {
  const row = parseLiveScoreEvent(body);
  if (!row) return null;
  const updatedAt = new Date().toISOString();
  const { data } = await admin
    .from('live_match_score')
    .upsert(
      {
        match_id: row.matchId,
        shirts_score: row.shirts,
        skins_score: row.skins,
        round: row.round,
        updated_at: updatedAt,
      },
      { onConflict: 'match_id' },
    )
    .select('matches(scrim_night_id)')
    .single()
    .throwOnError();
  const match = (data as unknown as { matches: { scrim_night_id: number | null } | { scrim_night_id: number | null }[] | null } | null)?.matches;
  const scrimNightId = (Array.isArray(match) ? match[0] : match)?.scrim_night_id ?? null;
  return { matchId: row.matchId, shirts: row.shirts, skins: row.skins, round: row.round, players: row.players, updatedAt, scrimNightId };
}

export async function getLiveScore(admin: SupabaseClient, matchId: number): Promise<LiveScoreRow | null> {
  const { data } = await admin
    .from('live_match_score')
    .select('shirts_score, skins_score, round, updated_at')
    .eq('match_id', matchId)
    .maybeSingle();
  if (!data) return null;
  return rowToLiveScore(matchId, data as LiveScoreDbRow);
}

/** Called once the match's demo is confirmed present in R2, with `writeMatchScore()` calling it too
 *  as a fallback — see the header comment for why. Throws on a Supabase-level failure (surfaced by
 *  `clearLiveScoreBestEffort` below), rather than the delete silently no-oping. */
export async function clearLiveScore(admin: SupabaseClient, matchId: number): Promise<void> {
  const { error } = await admin.from('live_match_score').delete().eq('match_id', matchId);
  if (error) throw error;
}

/** `clearLiveScore`, routed through the `ops_errors` surface instead of throwing — every caller treats
 *  clearing the ticker as best-effort, since it must never fail an otherwise-successful demo pull or
 *  score write, but a stuck row still needs to be visible to an admin (the same `recordOpsError`/
 *  `clearOpsError` pattern `writeMatchScore()` uses for its own sibling best-effort ops, e.g.
 *  `sabremetrics_persist`) rather than only `console.error`'d. Shared so each call site doesn't
 *  restate the same try/catch. */
export async function clearLiveScoreBestEffort(admin: SupabaseClient, matchId: number): Promise<void> {
  try {
    await clearLiveScore(admin, matchId);
    await clearOpsError(admin, 'match', matchId, LIVE_SCORE_CLEAR_OP);
  } catch (e) {
    console.error(`clearLiveScore(${matchId}) failed (non-fatal):`, e);
    await recordOpsError(admin, 'match', matchId, LIVE_SCORE_CLEAR_OP, `Live score clear failed: ${(e as Error).message}`);
  }
}

/** `ensureDemoInR2()` (`fetchFromDathost.ts`) plus the live-score clear that must always follow a
 *  resolved call — the demo pipeline's only entry point for "get the demo, and keep the site's Live
 *  indicator in sync with that." `demo-ingest.ts` and `replay-extract.ts` both call this instead of
 *  `ensureDemoInR2()` directly, so a future caller can't pull a demo without also clearing the row. */
export async function pullDemoAndClearLiveScore(
  admin: SupabaseClient,
  serverId: string,
  matchId: number,
  demoBaseName: string,
  opts: { shouldWaitForConcurrentPull?: () => Promise<boolean>; getFlushFloorMs?: () => Promise<number> } = {},
): Promise<Buffer> {
  const bytes = await ensureDemoInR2(serverId, matchId, demoBaseName, opts);
  await clearLiveScoreBestEffort(admin, matchId);
  return bytes;
}
