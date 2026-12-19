import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAdminClient } from '../supabase-admin';
import {
  hasScrimNightEnded,
  hasScrimNightStarted,
  isScrimCheckInOpen,
  upcomingScrimNights,
  type ScrimCommitment,
  type ScrimNight,
} from '../scrim-schedule';
import { persistentQuery } from './_persistentCache';
import { asPage, fetchAllPages } from './_shared';
import { getPlayersById } from './player';
import { computeH2H, scrimMatchesToH2HInput, type H2HData } from '../h2h';
import { aggregatePlayerStats, type PlayerAggregateRow, type PlayerAggregateStats } from '../player-stats';
import { canonicalSortValues, isPlayedScore } from '../util';
import type { LeaderboardStatLine, Player, PlayerMatchStat, RoundHistoryEntry } from '../types';
import { toMatchStatRows, type MatchStatRow } from './match';
import type { ScrimSideChoice } from '../scrim-matches';

export interface ScrimSignupEntry {
  player_id: number;
  player_name: string;
  steam_avatar_url: string | null;
  commitment: ScrimCommitment;
  signed_up_at: string;
  /** When they checked in on the night, or `null`. */
  checked_in_at: string | null;
}

const SCRIM_NIGHT_COLUMNS = 'id, starts_at, ended_at, last_active_at';
type ScrimNightRow = { id: number; starts_at: string; ended_at: string | null; last_active_at: string | null };

function toScrimNight(r: ScrimNightRow): ScrimNight {
  const iso = (t: string | null) => (t ? new Date(t).toISOString() : null);
  return { id: r.id, startsAt: new Date(r.starts_at).toISOString(), endedAt: iso(r.ended_at), lastActiveAt: iso(r.last_active_at) };
}

/** Every scrim night, in id order. */
export const getScrimNightRows = persistentQuery('getScrimNightRows', async (): Promise<ScrimNight[]> => {
  const rows = await fetchAllPages<ScrimNightRow>((from, to) =>
    asPage(getAdminClient().from('scrim_nights').select(SCRIM_NIGHT_COLUMNS).order('id').range(from, to)),
  );
  return rows.map(toScrimNight);
});

/** A night's signups: definite before maybe, then in signup order. A signup whose player row is
 *  missing is omitted, as in `getSeasonRoster()`. */
export const getScrimSignups = persistentQuery('getScrimSignups', async (nightId: number): Promise<ScrimSignupEntry[]> => {
  const [{ data, error }, playersById] = await Promise.all([
    getAdminClient().from('scrim_signups').select('player_id, commitment, signed_up_at, checked_in_at').eq('night_id', nightId),
    getPlayersById(),
  ]);
  if (error) throw error;

  const entries: ScrimSignupEntry[] = [];
  for (const r of (data ?? []) as { player_id: number; commitment: ScrimCommitment; signed_up_at: string; checked_in_at: string | null }[]) {
    const player = playersById.get(r.player_id);
    if (!player) continue;
    entries.push({ ...r, player_name: player.name, steam_avatar_url: player.steam_avatar_url });
  }
  return entries.sort(compareScrimSignups);
});

/** Definite before maybe, then in signup order — the order every roster lists a night's signups. */
function compareScrimSignups(a: { commitment: ScrimCommitment; signed_up_at: string }, b: { commitment: ScrimCommitment; signed_up_at: string }): number {
  const rank = (c: ScrimCommitment) => (c === 'definite' ? 0 : 1);
  return rank(a.commitment) - rank(b.commitment) || a.signed_up_at.localeCompare(b.signed_up_at);
}

/** One signup as a Discord notification lists it. */
export interface ScrimDiscordSignup {
  name: string;
  commitment: ScrimCommitment;
  checkedIn: boolean;
}

/** A night and its signups (in `compareScrimSignups()` order), read fresh through `db` — the Discord
 *  notifications for a night (`discord-scrim-notify.ts`) rebuild their roster from this on every
 *  change, so they take the caller's client and never read through the data-version cache. `null`
 *  when the night doesn't exist. A signup whose player row is missing is omitted, as in
 *  `getScrimSignups()`. */
export async function getScrimNightForDiscord(
  db: SupabaseClient,
  nightId: number,
): Promise<{ night: ScrimNight; signups: ScrimDiscordSignup[] } | null> {
  type SignupRow = {
    commitment: ScrimCommitment;
    signed_up_at: string;
    checked_in_at: string | null;
    players: { name: string } | null;
  };
  const [nightRes, signupRes] = await Promise.all([
    db.from('scrim_nights').select(SCRIM_NIGHT_COLUMNS).eq('id', nightId).maybeSingle(),
    db.from('scrim_signups').select('commitment, signed_up_at, checked_in_at, players(name)').eq('night_id', nightId),
  ]);
  if (nightRes.error) throw nightRes.error;
  if (signupRes.error) throw signupRes.error;
  if (!nightRes.data) return null;

  const signups = ((signupRes.data ?? []) as unknown as SignupRow[])
    .filter((r) => r.players !== null)
    .sort(compareScrimSignups)
    .map((r) => ({ name: r.players!.name, commitment: r.commitment, checkedIn: r.checked_in_at !== null }));
  return { night: toScrimNight(nightRes.data as ScrimNightRow), signups };
}

/** The Discord messages on record for a night, when its final standings were posted, and when its
 *  queued end-of-night sync fires. */
export interface ScrimNightDiscordState {
  announcement_message_id: string | null;
  reminder_message_id: string | null;
  finalized_at: string | null;
  end_sync_at: string | null;
}

/** A night's `scrim_night_discord_state` row, or `null` when none exists. Read through `db`, like
 *  `getScrimNightForDiscord()`. */
export async function getScrimNightDiscordState(db: SupabaseClient, nightId: number): Promise<ScrimNightDiscordState | null> {
  const { data, error } = await db
    .from('scrim_night_discord_state')
    .select('announcement_message_id, reminder_message_id, finalized_at, end_sync_at')
    .eq('night_id', nightId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** The night a match belongs to, or `null` for a league match or one that doesn't exist. Read through
 *  `db`, like `getScrimNightForDiscord()`. */
export async function getScrimNightIdOfMatch(db: SupabaseClient, matchId: number): Promise<number | null> {
  const { data, error } = await db.from('matches').select('scrim_night_id').eq('id', matchId).maybeSingle();
  if (error) throw error;
  return (data as { scrim_night_id: number | null } | null)?.scrim_night_id ?? null;
}

/** A scrim match's running score, or `null` before its server has reported one (`live_match_score`).
 *  Read through `db`, like `getScrimNightForDiscord()`. */
export async function getScrimLiveScore(db: SupabaseClient, matchId: number): Promise<{ shirts: number; skins: number; round: number | null } | null> {
  const { data, error } = await db.from('live_match_score').select('shirts_score, skins_score, round').eq('match_id', matchId).maybeSingle();
  if (error) throw error;
  const row = data as { shirts_score: number; skins_score: number; round: number | null } | null;
  return row && { shirts: row.shirts_score, skins: row.skins_score, round: row.round };
}

/** A night's standings (`buildScrimNightLeaderboard()`) from matches already read, with the players'
 *  names read through `db`. */
export async function getScrimNightStandings(db: SupabaseClient, matches: ScrimMatch[]): Promise<ScrimLeaderboardRow[]> {
  const playerIds = [...new Set(matches.flatMap((m) => m.players.map((p) => p.player_id)))];
  if (playerIds.length === 0) return [];
  const { data, error } = await db.from('players').select('id, name, steam_avatar_url').in('id', playerIds);
  if (error) throw error;
  const playersById = new Map(((data ?? []) as { id: number; name: string; steam_avatar_url: string | null }[]).map((p) => [p.id, p]));
  return buildScrimNightLeaderboard(matches, playersById);
}

/** A night that hasn't ended, with what its signup panel shows. */
export interface UpcomingScrimNight {
  night: ScrimNight;
  started: boolean;
  /** Whether players can check in (`isScrimCheckInOpen()`). */
  checkInOpen: boolean;
  signups: ScrimSignupEntry[];
}

/** The nights that haven't ended as of `now`, soonest first, with their signups — what the scrims
 *  calendar shows. */
export async function getUpcomingScrimNights(now: Date): Promise<UpcomingScrimNight[]> {
  const nights = upcomingScrimNights(await getScrimNightRows(), now);
  const signups = await Promise.all(nights.map((n) => getScrimSignups(n.id)));
  return nights.map((night, i) => toUpcomingScrimNight(night, signups[i], now));
}

function toUpcomingScrimNight(night: ScrimNight, signups: ScrimSignupEntry[], now: Date): UpcomingScrimNight {
  return { night, started: hasScrimNightStarted(night, now), checkInOpen: isScrimCheckInOpen(night, now), signups };
}

/** One player's line in a scrim match — zeroed until the match is scored. */
export interface ScrimMatchPlayer {
  player_id: number;
  faction: 'SHIRTS' | 'SKINS';
  kills: number;
  assists: number;
  deaths: number;
  damage: number;
  adr: number;
  rounds_played: number;
  rounds_won: number;
  is_win: boolean;
}

export interface ScrimMatch {
  id: number;
  night_id: number;
  match_number: number;
  /** `scrim_revision`: the version a change, discard or start sends back (`updateScrimMatch()`). */
  revision: number;
  /** The match's map (`shirts_pick`), chosen in the lobby. */
  map: string | null;
  /** The workshop item the server loads for it (`scrim_workshop_id`). */
  workshop_id: string | null;
  /** The lobby's starting-side choice (`sideSelection()`); a set or random side becomes `skins_starting_side` as the match starts. */
  side_choice: ScrimSideChoice;
  /** The side SKINS started on: set as the match starts, or for a knife round once it is scored. */
  skins_starting_side: 'CT' | 'T' | null;
  shirts: [number, number];
  skins: [number, number];
  players: ScrimMatchPlayer[];
  final_score: string | null;
  /** `match_server_state.server_state`, or `null` before the match was ever started. */
  server_state: string | null;
}

const SCRIM_MATCH_BASE_COLUMNS =
  'id, scrim_night_id, match_number, scrim_revision, shirts_pick, scrim_workshop_id, scrim_side_choice, skins_starting_side, final_score, ' +
  'match_server_state(server_state)';
const SCRIM_MATCH_STATS_EMBED = 'player_match_stats(player_id, faction, kills, assists, deaths, damage, adr, rounds_played, rounds_won, is_win)';
const SCRIM_MATCH_COLUMNS = `${SCRIM_MATCH_BASE_COLUMNS}, ${SCRIM_MATCH_STATS_EMBED}`;

interface ScrimMatchRow {
  id: number;
  scrim_night_id: number;
  match_number: number;
  scrim_revision: number;
  shirts_pick: string | null;
  scrim_workshop_id: string | null;
  scrim_side_choice: ScrimSideChoice;
  skins_starting_side: 'CT' | 'T' | null;
  final_score: string | null;
  player_match_stats: ScrimMatchPlayer[] | null;
  match_server_state: { server_state: string } | { server_state: string }[] | null;
}

function toScrimMatch(r: ScrimMatchRow): ScrimMatch {
  const players = r.player_match_stats ?? [];
  const state = Array.isArray(r.match_server_state) ? r.match_server_state[0] : r.match_server_state;
  const side = (faction: 'SHIRTS' | 'SKINS') => players.filter((p) => p.faction === faction).map((p) => p.player_id) as [number, number];
  return {
    id: r.id,
    night_id: r.scrim_night_id,
    match_number: r.match_number,
    revision: r.scrim_revision,
    map: r.shirts_pick,
    workshop_id: r.scrim_workshop_id,
    side_choice: r.scrim_side_choice,
    skins_starting_side: r.skins_starting_side,
    shirts: side('SHIRTS'),
    skins: side('SKINS'),
    players,
    final_score: r.final_score,
    server_state: state?.server_state ?? null,
  };
}

/** A scrim night's matches in play order, with lineups, stat lines and server state, read through
 *  `db` (the Discord notifications pass their own client). Not cached: server state is operational and
 *  changes without bumping `data_version`. `withStats: false` leaves out the `player_match_stats` embed
 *  — every match's `players`, `shirts` and `skins` come back empty — for a caller that reads only the
 *  scores and server state. */
export async function getScrimNightMatches(
  nightId: number,
  db: SupabaseClient = getAdminClient(),
  { withStats = true }: { withStats?: boolean } = {},
): Promise<ScrimMatch[]> {
  const { data, error } = await db
    .from('matches')
    .select(withStats ? SCRIM_MATCH_COLUMNS : SCRIM_MATCH_BASE_COLUMNS)
    .eq('scrim_night_id', nightId)
    .order('match_number');
  if (error) throw error;
  return ((data ?? []) as unknown as ScrimMatchRow[]).map(toScrimMatch);
}

/** One scrim match, as `getScrimNightMatches()` returns it, or `null` for a league match. */
export async function getScrimMatch(matchId: number): Promise<ScrimMatch | null> {
  const { data, error } = await getAdminClient()
    .from('matches')
    .select(SCRIM_MATCH_COLUMNS)
    .eq('id', matchId)
    .not('scrim_night_id', 'is', null)
    .maybeSingle();
  if (error) throw error;
  return data ? toScrimMatch(data as unknown as ScrimMatchRow) : null;
}

export interface ScrimLeaderboardRow extends PlayerAggregateStats {
  player_id: number;
  player_name: string;
  steam_avatar_url: string | null;
}

/** A night's standings from its scored matches, ranked the league's way (Wins → RWR% → ADR,
 *  `canonicalSortValues()`). Each player's totals come from `aggregatePlayerStats()`, the same sums
 *  every league leaderboard uses. */
export function buildScrimNightLeaderboard(matches: ScrimMatch[], playersById: Map<number, Pick<Player, 'name' | 'steam_avatar_url'>>): ScrimLeaderboardRow[] {
  const rowsByPlayer = new Map<number, PlayerAggregateRow[]>();
  for (const m of matches) {
    for (const p of m.players) {
      const rows = rowsByPlayer.get(p.player_id) ?? [];
      rows.push({ ...p, final_score: m.final_score, map: m.map });
      rowsByPlayer.set(p.player_id, rows);
    }
  }
  const out: ScrimLeaderboardRow[] = [];
  for (const [playerId, rows] of rowsByPlayer) {
    const totals = aggregatePlayerStats(rows);
    if (totals.matches === 0) continue;
    const player = playersById.get(playerId);
    out.push({ ...totals, player_id: playerId, player_name: player?.name ?? `#${playerId}`, steam_avatar_url: player?.steam_avatar_url ?? null });
  }
  return out.sort(canonicalSortValues);
}

/** A night's standings as the Stats tables' rows (`BasicStatsView`), in the same order. */
export function scrimLeaderboardToStatLines(rows: ScrimLeaderboardRow[]): LeaderboardStatLine[] {
  return rows.map((r) => ({
    player_id: r.player_id,
    player_name: r.player_name,
    steam_avatar_url: r.steam_avatar_url,
    matches_played: r.matches,
    matches_won: r.wins,
    matches_lost: r.losses,
    win_rate_percentage: r.wr,
    total_kills: r.kills,
    total_assists: r.assists,
    total_deaths: r.deaths,
    kd_ratio: r.kd,
    total_damage: r.damage,
    total_rounds_played: r.rounds_played,
    total_rounds_won: r.rounds_won,
    rwr_percentage: r.rwr,
    overall_adr: r.adr,
    kills_in_wins: r.kills_in_wins,
    deaths_in_wins: r.deaths_in_wins,
    kills_in_losses: r.kills_in_losses,
    deaths_in_losses: r.deaths_in_losses,
  }));
}

export interface ScrimNightView extends UpcomingScrimNight {
  /** Not yet ended: upcoming or running, as opposed to over. */
  current: boolean;
  matches: ScrimMatch[];
  leaderboard: ScrimLeaderboardRow[];
  /** The night's partner and opponent records (`computeH2H()` over its scored matches). */
  h2h: H2HData;
}

/** The night with id `nightId`, or `null`. */
export async function getScrimNightById(nightId: number): Promise<ScrimNight | null> {
  return (await getScrimNightRows()).find((n) => n.id === nightId) ?? null;
}

/** Everything a night's page shows, or `null` for an id with no night. */
export async function getScrimNight(nightId: number, now: Date): Promise<ScrimNightView | null> {
  const [night, playersById] = await Promise.all([getScrimNightById(nightId), getPlayersById()]);
  if (!night) return null;
  const [signups, matches] = await Promise.all([getScrimSignups(night.id), getScrimNightMatches(night.id)]);
  return {
    ...toUpcomingScrimNight(night, signups, now),
    current: !hasScrimNightEnded(night, now),
    matches,
    leaderboard: buildScrimNightLeaderboard(matches, playersById),
    h2h: computeH2H(scrimMatchesToH2HInput(matches), playersById),
  };
}

export interface PastScrimNight extends ScrimNight {
  /** Scored matches. */
  matches: number;
  /** Distinct players across those matches. */
  players: number;
}

/** Each night with a scored match: how many, and how many distinct players played them. */
const getScrimNightPlayCounts = persistentQuery('getScrimNightPlayCounts', async (): Promise<{ nightId: number; matches: number; players: number }[]> => {
  type MatchRow = { scrim_night_id: number; final_score: string | null; player_match_stats: { player_id: number }[] | null };
  const data = await fetchAllPages<MatchRow>((from, to) =>
    asPage(getAdminClient().from('matches').select('scrim_night_id, final_score, player_match_stats(player_id)').not('scrim_night_id', 'is', null).order('id').range(from, to)),
  );
  const byNight = new Map<number, { matches: number; players: Set<number> }>();
  for (const m of data) {
    if (!isPlayedScore(m.final_score)) continue;
    const entry = byNight.get(m.scrim_night_id) ?? { matches: 0, players: new Set<number>() };
    entry.matches++;
    for (const p of m.player_match_stats ?? []) entry.players.add(p.player_id);
    byNight.set(m.scrim_night_id, entry);
  }
  return [...byNight].map(([nightId, e]) => ({ nightId, matches: e.matches, players: e.players.size }));
});

/** Nights that are over and had at least one scored match, newest first. */
export async function getPastScrimNights(now: Date): Promise<PastScrimNight[]> {
  const [rows, counts] = await Promise.all([getScrimNightRows(), getScrimNightPlayCounts()]);
  const byNight = new Map(counts.map((c) => [c.nightId, c]));
  return rows
    .filter((r) => hasScrimNightEnded(r, now) && byNight.has(r.id))
    .map((r) => ({ ...r, matches: byNight.get(r.id)!.matches, players: byNight.get(r.id)!.players }))
    .sort((a, b) => b.startsAt.localeCompare(a.startsAt));
}

export interface ScrimMatchDetail {
  id: number;
  match_number: number;
  /** The version a start sends back (`claimScrimMatchStart()`). */
  scrim_revision: number;
  night_id: number;
  /** When the match's night starts. */
  night_starts_at: string;
  final_score: string | null;
  shirts_pick: string | null;
  skins_pick: string | null;
  skins_starting_side: 'CT' | 'T' | null;
  round_history: RoundHistoryEntry[] | null;
  ot_rounds_per_half: number | null;
  recording_url: string | null;
  stats: MatchStatRow[];
}

/** A scrim match's page data — the `getMatch()` counterpart for a match with no week — or `null`
 *  for a match that isn't a scrim match. `cache()`-wrapped so the page and its metadata share one read. */
export const getScrimMatchDetail = cache(async (matchId: number): Promise<ScrimMatchDetail | null> => {
  const [{ data, error }, playersById] = await Promise.all([
    getAdminClient()
      .from('matches')
      .select('id, match_number, scrim_revision, final_score, shirts_pick, skins_pick, skins_starting_side, round_history, ot_rounds_per_half, recording_url, scrim_night_id, scrim_nights(starts_at), player_match_stats(*)')
      .eq('id', matchId)
      .not('scrim_night_id', 'is', null)
      .maybeSingle(),
    getPlayersById(),
  ]);
  if (error) throw error;
  if (!data) return null;
  const row = data as unknown as Omit<ScrimMatchDetail, 'night_id' | 'night_starts_at' | 'stats'> & {
    scrim_night_id: number;
    scrim_nights: { starts_at: string } | null;
    player_match_stats: PlayerMatchStat[] | null;
  };
  const { scrim_night_id, scrim_nights, player_match_stats, ...match } = row;
  return {
    ...match,
    night_id: scrim_night_id,
    night_starts_at: scrim_nights ? new Date(scrim_nights.starts_at).toISOString() : '',
    stats: toMatchStatRows(player_match_stats ?? [], playersById),
  };
});
