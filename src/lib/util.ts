import { mapSlug } from './maps';
import type { LeaderboardRowWithId, PhaseName, Season, SeasonPhase, SeasonStatus } from './types';

/**
 * Whether a DatHost server is actually up and reachable — the shared "on and done booting" check
 * every caller that treats a server as live (vs. mid-boot or off) should use, on both the server
 * (`dathost.ts`'s `DathostServer` is a structural match, so no import needed) and the client (this
 * file, unlike `dathost.ts`, is safe to import from a `'use client'` component). A start/stop
 * in-flight indicator that reimplements this check ad hoc instead of calling it can silently drift
 * from what every other consumer (a connect/join link, a roster, a Stop button) considers "live" —
 * always go through this function, never `server.on && !server.booting` inline.
 */
export function isServerLive(server: { on: boolean; booting: boolean } | null | undefined): boolean {
  return !!server?.on && !server.booting;
}

/** The players on a server, counted only while it is running (`isServerLive()`): DatHost can keep
 *  reporting `players_online` after a server has stopped, and an off server has nobody on it. */
export function playersOnServer(server: { on: boolean; booting: boolean; players_online: number | null } | null | undefined): number {
  return isServerLive(server) ? (server?.players_online ?? 0) : 0;
}

/** The complement of `isServerLive` that also excludes mid-boot — fully stopped, not booting either.
 *  The shared "can this be started" check, so it can't drift from `isServerLive`'s definition of the
 *  states in between. */
export function isServerOff(server: { on: boolean; booting: boolean } | null | undefined): boolean {
  return !server?.on && !server?.booting;
}

/**
 * Returns true if a `final_score` string represents a played result. An unplayed match has a
 * `null` score: schedules and gauntlet pods create matches unscored, and `writeMatchScore()` sets
 * the score only when a result is recorded (and refuses a 0-0 one).
 */
export function isPlayedScore(finalScore: string | null | undefined): finalScore is string {
  return finalScore != null;
}

/**
 * True if `rows` is non-empty and every row's `final_score` is a played result — the shared "is
 * this scope of matches fully played" predicate behind `isWeekComplete()` (`queries/schedule.ts`),
 * `isSeasonFullyPlayed()` (`season-lifecycle.ts`), and gauntlet pod/season completion
 * (`queries/gauntlet.ts`, `gauntlet-engine.ts`). An empty scope (no matches at all) is never
 * "fully played".
 */
export function allMatchesPlayed(rows: { final_score: string | null }[]): boolean {
  return rows.length > 0 && rows.every((m) => isPlayedScore(m.final_score));
}

/** True if any row in `rows` has a played `final_score` — the "every" predicate's counterpart, for
 * "has this scope of matches started at all" checks (e.g. a season's standings/stats aren't real
 * until its first match is played, regardless of the season's own status). Callers with a nested
 * weeks/rounds-of-matches shape should flatten to a flat match array first. */
export function anyMatchPlayed(rows: { final_score: string | null }[]): boolean {
  return rows.some((m) => isPlayedScore(m.final_score));
}

/** Every unplayed match in `matches` that already has a `scheduled_at` time, soonest first — the
 *  "scheduled" half of the home page's Upcoming Games panel. Shared by `getUpcomingGames()`
 *  (`queries/schedule.ts`, a regular season) and `getUpcomingGauntletGames()`
 *  (`queries/gauntlet.ts`, a gauntlet) so the two season shapes can't drift on what counts as
 *  "scheduled" or how it's ordered. */
export function upcomingScheduledMatches<T extends { final_score: string | null; scheduled_at: string | null }>(matches: T[]): T[] {
  return matches
    .filter((m) => !isPlayedScore(m.final_score) && m.scheduled_at !== null)
    .sort((a, b) => new Date(a.scheduled_at!).getTime() - new Date(b.scheduled_at!).getTime());
}

/** Every unplayed match in `matches` still missing a `scheduled_at` time, by match number — the
 *  "needs a time" half of the home page's Upcoming Games panel. See `upcomingScheduledMatches()`
 *  above; a caller narrows `matches` to whatever scope "upcoming" means for its season shape (a
 *  regular season's current week vs. every unplayed gauntlet bracket match). */
export function upcomingUnscheduledMatches<T extends { final_score: string | null; scheduled_at: string | null; match_number: number }>(matches: T[]): T[] {
  return matches
    .filter((m) => !isPlayedScore(m.final_score) && m.scheduled_at === null)
    .sort((a, b) => a.match_number - b.match_number);
}

const PLAYER_NAME_MIN_LENGTH = 2;
export const PLAYER_NAME_MAX_LENGTH = 32;
const PLAYER_NAME_RE = /^[A-Za-z]+(?: [A-Za-z]+)*$/;
/** The name rule as shown to people: the hint under a name field and the API's 400 message. */
export const PLAYER_NAME_RULE = `${PLAYER_NAME_MIN_LENGTH}-${PLAYER_NAME_MAX_LENGTH} letters — spaces allowed between words, no numbers or symbols.`;

/** Trims and collapses internal whitespace to single spaces — the shared normalization a rename
 * candidate goes through before length/character validation, so the server route (source of
 * truth) and the client editor (early Save-disable) can't drift on what counts as valid. */
export function normalizePlayerName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

/** Letters only, spaces allowed between words, within PLAYER_NAME_{MIN,MAX}_LENGTH. Expects an
 * already-`normalizePlayerName()`-d string. */
export function isValidPlayerName(name: string): boolean {
  return (
    name.length >= PLAYER_NAME_MIN_LENGTH &&
    name.length <= PLAYER_NAME_MAX_LENGTH &&
    PLAYER_NAME_RE.test(name)
  );
}

/** A display name from a request body, checked against the name rule every name write follows
 *  (registration, the self-service rename, the admin rename): the normalized name, or the 400
 *  message to return. */
export function parsePlayerName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'Name is required' };
  const name = normalizePlayerName(raw);
  return isValidPlayerName(name) ? { ok: true, name } : { ok: false, error: `Name must be ${PLAYER_NAME_RULE}` };
}

/**
 * True when `e` is the `AbortError` a `fetch` rejects with once its `AbortSignal`
 * fires — the "this request was intentionally superseded, not a real failure" case
 * every lazy fetch effect needs to distinguish before surfacing an error to the user.
 */
export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError';
}

/**
 * Groups rows by map — map names are user-typed strings, so grouping on the raw value
 * would split one map into several buckets on inconsistent casing/punctuation/spacing.
 * Keeps the first-seen casing for display. Buckets by `mapSlug()` (not a looser
 * case/whitespace normalization) so this always agrees with the map-rollup key the
 * `replay-extract` Action derives the same way from a match's own recorded map name —
 * two differently-punctuated names for the same map can never land in different
 * buckets here while still sharing one rollup. `mapOf` returning `null` excludes a row
 * from grouping entirely (e.g. a caller's own eligibility filter), so this stays the
 * one place the normalization lives while callers keep their own filtering/aggregation
 * on top.
 */
export function groupByMap<T>(
  rows: T[],
  mapOf: (row: T) => string | null | undefined,
): Map<string, { display: string; rows: T[] }> {
  const buckets = new Map<string, { display: string; rows: T[] }>();
  for (const r of rows) {
    const map = mapOf(r);
    if (!map) continue;
    const key = mapSlug(map);
    const entry = buckets.get(key) ?? { display: map.trim(), rows: [] };
    entry.rows.push(r);
    buckets.set(key, entry);
  }
  return buckets;
}

// Postgres `integer` ceiling — an id beyond it can't exist and would error in the query instead of
// reading as "not found".
const MAX_INT4 = 2_147_483_647;

/**
 * Parse a route's `[id]` segment into a positive Postgres `integer` id, or `null` if it isn't one.
 * Only plain decimal digits pass — `''`, `0`, negatives, `1.5`, `1e3`, `0x10`, padded whitespace and
 * anything above the int4 ceiling all return `null`, so the route answers 400 instead of letting the
 * value reach Postgres. Every `[id]` API route and page parses through this so the param contract
 * is identical everywhere.
 */
export function parseRouteId(id: string): number | null {
  if (!/^\d+$/.test(id)) return null;
  const n = Number(id);
  return n > 0 && n <= MAX_INT4 ? n : null;
}

/** Whether `value` is a real calendar date written `YYYY-MM-DD`: a string in that form that names a day
 *  that exists (`2027-02-31` is not one). What a route accepts for a date-only column such as
 *  `season_phases.start_date`. */
export function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** A short date label, e.g. `Thu, Nov 5` — the format of a date crumb (`Crumb.localDate`) and of
 *  dates swapped into a page title (`LocalDateInTitle`). */
export const SHORT_DATE_FORMAT: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' };

/** The league's timezone, and the label that names it, for times written where the viewer's own
 *  timezone isn't known — link previews and server-rendered page titles. In-page times render in the
 *  viewer's timezone (`LocalTime`). */
export const LEAGUE_TIMEZONE = 'America/New_York';
export const LEAGUE_TIMEZONE_LABEL = 'ET';

/** `iso`'s date (`SHORT_DATE_FORMAT`) in `LEAGUE_TIMEZONE`, e.g. `Thu, Nov 5`. */
export function formatLeagueDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { ...SHORT_DATE_FORMAT, timeZone: LEAGUE_TIMEZONE });
}

/** `iso` as a date and time in `LEAGUE_TIMEZONE`, labelled so, e.g. `Thu, Nov 5, 8:00 PM ET` — for
 *  text read wherever it's shared, like a link preview. */
export function formatLeagueDateTime(iso: string): string {
  const time = new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: LEAGUE_TIMEZONE });
  return `${formatLeagueDate(iso)}, ${time} ${LEAGUE_TIMEZONE_LABEL}`;
}

export function fmtWindowDate(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** `fmtWindowDate()` for a `YYYY-MM-DD` date string. */
export function fmtWindowDay(dateStr: string): string {
  return fmtWindowDate(new Date(`${dateStr}T12:00:00Z`));
}

/** A `YYYY-MM-DD` date string (a `season_phases.start_date`) with its year: `Nov 5, 2026`, or with `withWeekday`,
 *  `Thu, Nov 5, 2026`. Read in UTC, so the day never shifts with the viewer's timezone. */
export function fmtDateOnly(dateStr: string, withWeekday = false): string {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: withWeekday ? 'short' : undefined,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** A rate as a whole-number percent (`"43%"`), or `—` when the denominator is zero. */
export function fmtPct(num: number, den: number): string {
  if (den === 0) return '—';
  return `${Math.round((num / den) * 100)}%`;
}

/** Countdown clock for a duration in ms: `HH:MM:SS`, prefixed by `1 day ` / `N days ` once it
 *  spans a day, or `starting now` at zero or below. */
export function formatCountdownClock(ms: number): string {
  if (ms <= 0) return 'starting now';
  const s = Math.floor(ms / 1000);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const hms = `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  if (days === 1) return `1 day ${hms}`;
  if (days > 1) return `${days} days ${hms}`;
  return hms;
}

/** The earliest of `instants` (epoch ms) strictly after `now`, as an ISO 8601 string, or `null` when
 *  none is — the `iso` a server page hands `<RefreshAt>` so it re-renders when its next clock check
 *  flips. A page passes every instant its own checks compare `now` against; past ones and `NaN` are
 *  skipped, so the refresh can't fire straight away and loop. */
export function nextRefreshInstant(instants: number[], now: number): string | null {
  const future = instants.filter((t) => t > now);
  return future.length > 0 ? new Date(Math.min(...future)).toISOString() : null;
}

/** Relative countdown to (or since) an instant: `in 2d 3h 4m 5s`, or `2d 3h 4m 5s ago` once past.
 *  `now` defaults to the current time. */
export function formatCountdownRelative(iso: string, now: number = Date.now()): string {
  const diff = new Date(iso).getTime() - now;
  const abs = Math.abs(diff);
  const s = Math.floor(abs / 1000) % 60;
  const m = Math.floor(abs / 60_000) % 60;
  const h = Math.floor(abs / 3_600_000) % 24;
  const d = Math.floor(abs / 86_400_000);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0 || d > 0) parts.push(`${h}h`);
  if (m > 0 || h > 0 || d > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return diff < 0 ? `${parts.join(' ')} ago` : `in ${parts.join(' ')}`;
}

/**
 * Compact, deterministic UTC timestamp (`MM-DD HH:MM UTC`), or `null` for a missing/invalid date.
 * Used by admin/ops surfaces where day-granular relative time is too coarse and a fixed UTC render
 * avoids server/client locale drift.
 */
export function fmtUtcShort(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
}

/**
 * Compact elapsed-time label ("2h 14m", "3d 4h", "45m", "<1m") for a millisecond duration. Used by
 * admin surfaces that show how long a background job has been running or took to finish, where a raw
 * timestamp forces the reader to do the subtraction themselves.
 */
export function formatDuration(ms: number): string {
  const totalMinutes = Math.floor(Math.max(ms, 0) / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return '<1m';
}

/** Human label for a match: "Season · Wk N · Match M", falling back to "Match #id". */
export function matchLabel(opts: {
  matchId: number;
  seasonName?: string | null;
  /** Whether the match is in the season's gauntlet, which names the season accordingly. */
  isPlayoffs?: boolean | null;
  weekNumber?: number | null;
  matchNumber?: number | null;
}): string {
  const parts = [
    opts.seasonName && seasonPhaseName(opts.seasonName, opts.isPlayoffs ?? false),
    opts.weekNumber != null ? `Wk ${opts.weekNumber}` : null,
    opts.matchNumber != null ? `Match ${opts.matchNumber}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : `Match #${opts.matchId}`;
}

/** "Week N" for a regular season, "Round N" for a gauntlet. */
export function weekLabel(weekNumber: number, isGauntlet: boolean): string {
  return `${isGauntlet ? 'Round' : 'Week'} ${weekNumber}`;
}

/** "Week N · Match M" (gauntlets say "Round N" instead of "Week N") — the half of `matchTitle()`'s
 *  output that excludes the season name, for callers that render the season and week/match on
 *  separate lines (e.g. Discord notification embeds). */
export function matchWeekLabel(opts: {
  weekNumber: number;
  matchNumber: number;
  isGauntlet: boolean;
}): string {
  return `${weekLabel(opts.weekNumber, opts.isGauntlet)} · Match ${opts.matchNumber}`;
}

/** Canonical match title: "Season · Week N · Match M" (gauntlets say "Round N" instead of "Week N"). */
export function matchTitle(opts: {
  seasonName: string;
  weekNumber: number;
  matchNumber: number;
  isGauntlet: boolean;
}): string {
  return `${opts.seasonName} · ${matchWeekLabel(opts)}`;
}

export function weekWindow(
  startDate: string | null,
  weekNumber: number,
): { start: Date; end: Date } | null {
  if (!startDate) return null;
  const [y, m, d] = startDate.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d);
  return {
    start: new Date(base + (weekNumber - 1) * 7 * 86_400_000),
    end: new Date(base + ((weekNumber - 1) * 7 + 6) * 86_400_000),
  };
}

export function extractSeasonNumber(name: string): number | null {
  const m = name.match(/Season\s+(\d+)/i);
  return m ? parseInt(m[1], 10) : null;
}

/** Returns the canonical display title for a season, e.g. "Season 1". */
export function seasonTitle(name: string): string {
  const num = extractSeasonNumber(name);
  return num != null ? `Season ${num}` : name;
}

/** What a season's match or stat line is filed under: the season's name, or "Season N Gauntlet" for
 *  one from its playoffs. */
export function seasonPhaseName(name: string, isPlayoffs: boolean): string {
  return isPlayoffs ? `${seasonTitle(name)} Gauntlet` : name;
}

/** The phase a match belongs to, from its `is_playoff_game` flag. */
export function phaseOf(isPlayoffs: boolean): PhaseName {
  return isPlayoffs ? 'playoffs' : 'regular';
}

/** One `phases`-style entry per season and phase played, keyed by both. */
export function seasonPhaseKey(seasonId: number, isPlayoffs: boolean): string {
  return `${seasonId}:${phaseOf(isPlayoffs)}`;
}

/** `season`'s settings for `phase`. Throws for the playoffs of a season that has none. */
export function seasonPhase(season: Pick<Season, 'id' | 'regular' | 'playoffs'>, phase: PhaseName): SeasonPhase {
  const settings = season[phase];
  if (!settings) throw new Error(`Season ${season.id} has no ${phase} phase`);
  return settings;
}

/**
 * The name for the next season to create: one past the highest season number among `seasons`, e.g.
 * "Season 6 Regular Season".
 */
export function nextRegularSeasonName(seasons: { name: string }[]): string {
  let maxNum = 0;
  for (const s of seasons) {
    const n = extractSeasonNumber(s.name);
    if (n !== null && n > maxNum) maxNum = n;
  }
  return `Season ${maxNum + 1} Regular Season`;
}

/** Whether a row from a gauntlet (`isGauntlet`) or regular season passes the include flags — the
 *  per-row half of the season filter, alongside `seasonsInScope()`'s per-list half. */
export function includesSeasonKind(isGauntlet: boolean, includeRegular: boolean, includeGauntlet: boolean): boolean {
  return isGauntlet ? includeGauntlet : includeRegular;
}

/**
 * The season filter as a row predicate: a row of `seasonId` is in when it belongs to `selected` (or
 * any season, for `'all'`) and its phase passes the include flags (`includesSeasonKind()`).
 * `useSeasonFilter()` returns it bound as `inSelection`.
 */
export function seasonSelectionPredicate(
  selected: number | 'all',
  includeRegular: boolean,
  includeGauntlet: boolean,
): (seasonId: number, isGauntlet: boolean) => boolean {
  return (seasonId, isGauntlet) =>
    (selected === 'all' || seasonId === selected) && includesSeasonKind(isGauntlet, includeRegular, includeGauntlet);
}

/** One entry of a season filter's season list: a season and which kinds it has data for. */
export interface FilterSeason {
  id: number;
  name: string;
  hasRegular: boolean;
  hasGauntlet: boolean;
}

/** One `FilterSeason` per season id, in id order, from rows that each name a season and one kind. */
export function toFilterSeasons(rows: { id: number; name: string; is_gauntlet: boolean }[]): FilterSeason[] {
  const byId = new Map<number, FilterSeason>();
  for (const r of rows) {
    const season = byId.get(r.id) ?? { id: r.id, name: r.name, hasRegular: false, hasGauntlet: false };
    if (r.is_gauntlet) season.hasGauntlet = true;
    else season.hasRegular = true;
    byId.set(r.id, season);
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** The seasons with data of a kind the include flags admit. */
export function seasonsInScope(seasons: FilterSeason[], includeRegular: boolean, includeGauntlet: boolean): FilterSeason[] {
  return seasons.filter((s) => (includeRegular && s.hasRegular) || (includeGauntlet && s.hasGauntlet));
}

/**
 * Shared tab button class — matches the bordered-underline tab pattern used throughout the app.
 * `compact` is for smaller sub-navigation tabs; `accent` uses the site accent color for the
 * active border instead of the primary text color (paired with `compact` in season sub-tabs).
 */
export function tabCls(active: boolean, opts?: { compact?: boolean; accent?: boolean }): string {
  const { compact = false, accent = false } = opts ?? {};
  return [
    compact ? 'px-3 py-1.5 text-[10px]' : 'px-4 py-2.5 text-[11px]',
    'tracked font-semibold transition-colors -mb-px border-b-2',
    active
      ? `${accent ? 'border-[var(--color-site-accent)]' : 'border-[var(--color-text-primary)]'} text-[var(--color-text-primary)]`
      : 'border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]',
  ].join(' ');
}

/** Two-letter initials from a display name, e.g. "Dan Smith" → "DS", "Dan" → "DA". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

/** First word of a display name, e.g. "Dan Smith" → "Dan" — a more readable axis label than initials. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

/** The canonical win rate: matches won over matches played, 0–100, unrounded. */
export function deriveWinRate(wins: number, gamesPlayed: number): number {
  return gamesPlayed > 0 ? (wins / gamesPlayed) * 100 : 0;
}

/** `deriveWinRate()` as a whole number, for compact figures (bars, rings, chips). */
export function winRatePct(wins: number, gamesPlayed: number): number {
  return Math.round(deriveWinRate(wins, gamesPlayed));
}

/** `n` rounded to `decimals` places — the value a figure shows, for deciding its sign or colour at
 *  the precision it displays. */
export function roundTo(n: number, decimals: number): number {
  return Number(n.toFixed(decimals));
}

/** `n` to `decimals` places with an explicit `+` when positive (`+1.5`, `-0.4`, `0.0`), rounded
 *  first so a value that displays as zero never shows a sign. */
export function formatSigned(n: number, decimals: number): string {
  const rounded = roundTo(n, decimals);
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(decimals)}`;
}

/** A stat-table figure at `decimals` places, or `—` when the value isn't a finite number (a ratio
 *  over zero games). */
export function formatStat(n: number, decimals: number = 0): string {
  return Number.isFinite(n) ? n.toFixed(decimals) : '—';
}

/** `num / den` at `decimals` places, or `—` when the denominator is zero — the per-event rate
 *  counterpart of `fmtPct()`, so a player with no reloads or no flashes reads as no data, not 0. */
export function formatRatio(num: number, den: number, decimals: number = 0): string {
  return den > 0 ? formatStat(num / den, decimals) : '—';
}

/** A stat-table difference (kill diff, round diff per game): `formatSigned()`, or `—` when the
 *  value isn't a finite number, as `formatStat()`. */
export function formatDiff(n: number, decimals: number = 0): string {
  return Number.isFinite(n) ? formatSigned(n, decimals) : '—';
}

/** Green for a positive value, red for a negative one, `undefined` (the default text color) for
 *  zero — judged at `decimals` places so it matches what `formatSigned()` shows. */
export function signedColor(n: number, decimals: number): string | undefined {
  const rounded = roundTo(n, decimals);
  if (rounded > 0) return 'var(--color-accent-green-fg)';
  if (rounded < 0) return 'var(--color-accent-red-fg)';
  return undefined;
}

/** T→white→CT color-mix for a 0-100 rate — white at 50, deepening to T-orange toward 0 and CT-blue toward 100. Used for round win rate. */
export function rateGradientColor(rate: number): string {
  const t = Math.max(0, Math.min(100, rate));
  if (t <= 50) {
    return `color-mix(in srgb, white ${Math.round((t / 50) * 100)}%, var(--color-t))`;
  }
  return `color-mix(in srgb, var(--color-ct) ${Math.round(((t - 50) / 50) * 100)}%, white)`;
}

/** CSS color for a side — the site-wide CT=blue / T=orange convention (round-history strip,
 *  replay event feed, round-economy chart, …). `undefined`/`null` (no side, or not yet resolved)
 *  returns `undefined` so a caller styling with it just falls through to the element's default
 *  color rather than picking a fallback on this function's behalf. */
export function sideColor(side: 'CT' | 'T' | null | undefined): string | undefined {
  if (side === 'CT') return 'var(--color-ct)';
  if (side === 'T') return 'var(--color-t)';
  return undefined;
}

/** CSS class tinting an element with a side's color (`faction-ct` / `faction-t`); `''` for no
 *  side. The class-name counterpart of `sideColor()`. */
export function factionClass(side: 'CT' | 'T' | null | undefined): string {
  if (side === 'CT') return 'faction-ct';
  if (side === 'T') return 'faction-t';
  return '';
}

/** `1` → `"1st"`, `2` → `"2nd"`, `11` → `"11th"`, `23` → `"23rd"` — a place on a ranked list. */
export function ordinal(n: number): string {
  const lastTwo = n % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`;
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th';
  return `${n}${suffix}`;
}

/**
 * Canonical leaderboard sort: Wins → RWR% → ADR (all descending).
 * Use this wherever player rows are ranked — never sort by ADR alone.
 * For gauntlet standings, use canonicalGauntletRankMap (gauntlet-ranking.ts) instead.
 */
export function canonicalSort(
  a: { matches_won: number; rwr_percentage: number; overall_adr: number },
  b: { matches_won: number; rwr_percentage: number; overall_adr: number },
): number {
  return (
    b.matches_won - a.matches_won ||
    b.rwr_percentage - a.rwr_percentage ||
    b.overall_adr - a.overall_adr
  );
}

/** `canonicalSort()`'s ordering for rows that carry the three values as `wins` / `rwr` / `adr` (per-map and
 *  per-player aggregates) rather than the leaderboard view's column names. */
export function canonicalSortValues(
  a: { wins: number; rwr: number; adr: number },
  b: { wins: number; rwr: number; adr: number },
): number {
  return b.wins - a.wins || b.rwr - a.rwr || b.adr - a.adr;
}

/** The canonical `rwr_percentage` formula (round-weighted win rate) — every RWR% anywhere in the
 * codebase must go through this, directly or via `deriveRates()` below, which delegates to it. Call
 * this directly (not `deriveRates()`) when only round totals are in scope. */
export function deriveRwr(totals: { total_rounds_played: number; total_rounds_won: number }): number {
  return totals.total_rounds_played > 0 ? (totals.total_rounds_won / totals.total_rounds_played) * 100 : 0;
}

/** The canonical `overall_adr` formula (average damage per round) — every ADR anywhere in the
 * codebase must go through this, directly or via `deriveRates()` below, which delegates to it. Call
 * this directly (not `deriveRates()`) when only round/damage totals are in scope. */
export function deriveAdr(totals: { total_rounds_played: number; total_damage: number }): number {
  return totals.total_rounds_played > 0 ? totals.total_damage / totals.total_rounds_played : 0;
}

/** The canonical `kd_ratio` — kills per death, or just the kills when there are no deaths. Call this
 * directly (not `deriveRates()`) when only kill/death totals are in scope. */
export function deriveKd(totals: { total_kills: number; total_deaths: number }): number {
  return totals.total_deaths > 0 ? totals.total_kills / totals.total_deaths : totals.total_kills;
}

/** KDA — kills plus assists per death, or just kills plus assists when there are no deaths (the
 * `deriveKd()` zero-death convention). Informational: no ranking or rating reads it. */
export function deriveKda(totals: { total_kills: number; total_assists: number; total_deaths: number }): number {
  const involvement = totals.total_kills + totals.total_assists;
  return totals.total_deaths > 0 ? involvement / totals.total_deaths : involvement;
}

/**
 * Derives the four canonical leaderboard rates from summed totals — `rwr_percentage`/`overall_adr`
 * (two of the three `canonicalSort` keys, alongside `matches_won` from the raw totals) via
 * `deriveRwr()`/`deriveAdr()` above (the real implementations), `win_rate_percentage`/`kd_ratio`
 * computed directly here. Every place that aggregates per-match stats into a leaderboard row must
 * derive these the same way — keep this the single source so the rankings can't drift between the
 * player, career, and map views. Callers do their own summation (input shapes differ); this only
 * does the division + zero-guards. A caller with only round/damage totals in scope (not the full set
 * below) should call `deriveRwr()`/`deriveAdr()` directly instead of fabricating the other fields to
 * satisfy this signature.
 */
export function deriveRates(totals: {
  matches_played: number;
  matches_won: number;
  total_kills: number;
  total_deaths: number;
  total_rounds_played: number;
  total_rounds_won: number;
  total_damage: number;
}): {
  win_rate_percentage: number;
  kd_ratio: number;
  rwr_percentage: number;
  overall_adr: number;
} {
  const { matches_played: mp, matches_won: mw, total_kills, total_deaths } = totals;
  return {
    win_rate_percentage: deriveWinRate(mw, mp),
    kd_ratio: deriveKd({ total_kills, total_deaths }),
    rwr_percentage: deriveRwr(totals),
    overall_adr: deriveAdr(totals),
  };
}

/**
 * Merges two leaderboards (regular and gauntlet) into one row per player: totals are summed and the
 * rate fields re-derived through `deriveRates()`, so a merged row is what a single combined
 * leaderboard would have produced. Unsorted — rank with `canonicalSort()`. A player in only one
 * list keeps their row as is. This is the "regular + gauntlet" career `CareerStatsView` shows by
 * default and the home page's My Stats ranks against.
 */
export function mergeLeaderboardRows(
  a: LeaderboardRowWithId[],
  b: LeaderboardRowWithId[],
): LeaderboardRowWithId[] {
  const map = new Map<number, LeaderboardRowWithId>();
  for (const row of [...a, ...b]) {
    const prev = map.get(row.player_id);
    if (!prev) {
      map.set(row.player_id, { ...row });
      continue;
    }
    const totals = {
      matches_played: prev.matches_played + row.matches_played,
      matches_won: prev.matches_won + row.matches_won,
      matches_lost: prev.matches_lost + row.matches_lost,
      total_kills: prev.total_kills + row.total_kills,
      total_assists: prev.total_assists + row.total_assists,
      total_deaths: prev.total_deaths + row.total_deaths,
      total_damage: prev.total_damage + row.total_damage,
      total_rounds_played: prev.total_rounds_played + row.total_rounds_played,
      total_rounds_won: prev.total_rounds_won + row.total_rounds_won,
    };
    map.set(row.player_id, {
      ...prev,
      season_id: -1,
      ...totals,
      ...deriveRates(totals),
    });
  }
  return Array.from(map.values());
}

/**
 * Sorts matches of one season most-recent-first: week desc → match number desc. The within-season
 * tail of `compareMatchRefDesc()`, and the order of the standings Form (`buildSeasonForm()`).
 */
export function compareWithinSeasonDesc(
  a: { weekNumber: number; matchNumber: number },
  b: { weekNumber: number; matchNumber: number },
): number {
  if (a.weekNumber !== b.weekNumber) return b.weekNumber - a.weekNumber;
  return b.matchNumber - a.matchNumber;
}

/**
 * Sorts match summaries most-recent-first: season number desc → gauntlet before regular (within
 * the same season number) → `compareWithinSeasonDesc()` (week desc → match number desc). A season’s
 * gauntlet matches share its number with its regular matches but happened later, so they
 * sort above it in the list. Use the negated result for ascending (oldest-first) sorts.
 */
export function compareMatchRefDesc(
  a: { seasonNumber: number | null; isGauntlet: boolean; weekNumber: number; matchNumber: number },
  b: { seasonNumber: number | null; isGauntlet: boolean; weekNumber: number; matchNumber: number },
): number {
  const sa = a.seasonNumber ?? -1;
  const sb = b.seasonNumber ?? -1;
  if (sa !== sb) return sb - sa;
  if (a.isGauntlet !== b.isGauntlet) return a.isGauntlet ? -1 : 1;
  return compareWithinSeasonDesc(a, b);
}

/** Stakes copy for a gauntlet pod, shown in the round list grouped by pod. Not shown for the final
 * pod (advance_rule is unused there; nobody "advances" from it — canonicalGauntletRankMap
 * (gauntlet-ranking.ts) ranks it on read instead). */
export const GAUNTLET_POD_STAKES_LABEL: Record<'single' | 'wildcard', string> = {
  single: 'Elimination — win both games to survive (3 of 4 are out).',
  wildcard: 'Wildcard — only last place is eliminated (3 of 4 advance).',
};

/** The short name of a gauntlet pod's kind — "Final", "Wildcard" or "Elimination" — or `null` for a
 * pod with no `advance_rule` (a legacy pod-less match). */
export function podKindLabel(isFinal: boolean, rule: 'single' | 'wildcard' | null): string | null {
  if (isFinal) return 'Final';
  if (rule === 'wildcard') return 'Wildcard';
  return rule === 'single' ? 'Elimination' : null;
}

/** Picks a gauntlet round list's final round — the one round every "is this over/who won" derivation
 * (`canonicalGauntletRankMap`, `GauntletRoundCard`) needs to single out.
 *
 * `finalRoundNumber`, when supplied as a real number, is the bracket's authoritative final round
 * number (`finalRoundNumberOf(getGauntletBracketShape(...))`) and is trusted over anything in
 * `rounds` itself: it returns that round if it's in `rounds`, or `undefined` if it isn't — the
 * bracket's final round genuinely hasn't been scheduled yet, which is structurally distinct from "no
 * round in this list happens to be flagged final."
 *
 * `null` (the bracket has no known final pod at all — e.g. a legacy CSV-imported gauntlet with no
 * `gauntlet_pods` data) and omitting the parameter entirely (a caller with no bracket data on hand,
 * e.g. a hand-built round list in a test) behave identically: prefer a round explicitly flagged
 * `is_final_round` (set by `getGauntletRounds()` from `gauntlet_pods.is_final`) if any round in the
 * list carries it, else fall back to the highest `round_number`. Returns `undefined` for an empty
 * list. */
export function finalRoundOf<T extends { round_number: number; is_final_round?: boolean }>(
  rounds: T[],
  finalRoundNumber?: number | null,
): T | undefined {
  if (typeof finalRoundNumber === 'number') {
    return rounds.find((r) => r.round_number === finalRoundNumber);
  }
  const declared = rounds.find((r) => r.is_final_round === true);
  if (declared) return declared;
  return rounds.length === 0
    ? undefined
    : rounds.reduce((latest, r) => (r.round_number > latest.round_number ? r : latest));
}

/** Extracts the authoritative final round number from a gauntlet's bracket shape
 * (`getGauntletBracketShape()`), for `finalRoundOf()`/`canonicalGauntletRankMap()`. Returns the final
 * pod's `round_number` if the bracket has one, or `null` if the bracket has no pods at all yet (no
 * `gauntlet_pods` rows for this season). */
export function finalRoundNumberOf(bracketShape: { round_number: number; is_final: boolean }[]): number | null {
  return bracketShape.find((p) => p.is_final)?.round_number ?? null;
}

export function avgOf(arr: number[]): number {
  return arr.reduce((s, v) => s + v, 0) / arr.length;
}

/** Mutates `a` by adding every numeric field of `b` into the matching field of `a`, in place —
 * non-numeric fields are left untouched. The shared accumulation primitive behind every "combine two
 * records of the same numeric-field shape by summing" derivation in this codebase: a running
 * per-player sabremetric total (`queries/sabremetrics.ts`'s `addSabFields()`, used by
 * `aggregateRows()` and `getSabremetricSeasonTotals()`) and a per-player `SabFields` merge across
 * demo segments (`parsers/segmentMerge.ts`'s `mergeSabremetricResults()`). Lives here rather than in
 * `queries/` or `parsers/` so both layers can import it without an illegal `parsers/` -> `queries/`
 * dependency. */
export function addNumericFields<T extends object>(a: T, b: T): void {
  for (const key of Object.keys(b) as (keyof T)[]) {
    const bv = b[key];
    if (typeof bv === 'number') {
      a[key] = (((a[key] as unknown as number) ?? 0) + bv) as T[keyof T];
    }
  }
}

/** Decimals an EHOG rating delta shows on a match, and so the precision its colour is judged at. */
const EHOG_DELTA_DECIMALS = 1;

/** An EHOG rating delta with an explicit `+` when positive (`formatSigned()`). */
export function formatEhogDelta(delta: number): string {
  return formatSigned(delta, EHOG_DELTA_DECIMALS);
}

/** An EHOG rating delta's colour: green, red, or `undefined` for a delta that reads 0.0, judged at
 *  the precision `formatEhogDelta()` shows. */
export function ehogDeltaColor(delta: number): string | undefined {
  return signedColor(delta, EHOG_DELTA_DECIMALS);
}

/** Parses "13-9" / "13 – 9" into { shirts, skins }. Returns null if unparseable. */
export function parseScore(
  s: string | null | undefined,
): { shirts: number; skins: number } | null {
  if (!s) return null;
  const m = s.match(/(\d+)\s*[-–]\s*(\d+)/);
  if (!m) return null;
  return { shirts: Number(m[1]), skins: Number(m[2]) };
}

/** DOM id for a schedule week's row container — the `?week=<id>` deep-link scroll target
 * (`SeasonTabView`'s deep-link handling reads it back via `getElementById`). Shared between
 * `ScheduleList` (which sets it) and `SeasonTabView` (which reads it) so the two can't drift. */
export function weekAnchorId(weekId: number): string {
  return `week-${weekId}`;
}

/** DOM id for a gauntlet round's row container — the `?round=<n>` deep-link scroll target, same
 * shared-contract reasoning as `weekAnchorId`. */
export function roundAnchorId(roundNumber: number): string {
  return `round-${roundNumber}`;
}

/** Narrows a league/season-wide match-scoped row list (round outcomes, kills, ...) down to the
 *  rows belonging to `matches` — the cross-season views (career, map detail, player) fetch such
 *  data unscoped, then filter to whatever season/side selection the caller already applied to
 *  `matches`. */
export function filterByMatchIds<R extends { match_id: number }>(
  rows: R[],
  matches: { match_id: number }[],
): R[] {
  const matchIds = new Set(matches.map((m) => m.match_id));
  return rows.filter((r) => matchIds.has(r.match_id));
}

/** T-orange/CT-blue/neutral color for a faction — shared by every view that colors a
 *  shirts/skins pairing by starting side (Scouting Report, a match's own H2H tab, the win
 *  probability bar). Lives here rather than in a `'use client'` component module so a Server
 *  Component can call it directly without invoking a client-only function reference. */
export function factionColor(f: 'CT' | 'T' | null): string {
  if (f === 'T') return 'var(--color-t)';
  if (f === 'CT') return 'var(--color-ct)';
  return 'var(--color-text-secondary)';
}

/** Per-round average damage as the whole number `player_match_stats.adr` stores. */
export function roundedAdr(damage: number, rounds: number): number {
  return rounds > 0 ? Math.round(damage / rounds) : 0;
}

/**
 * Players who played the short count in a season: when match counts differ at all, everyone on the
 * minimum. Empty when every player has the same count. `appearances` holds one entry per player in
 * the season.
 */
export function shortCountPlayerIds(appearances: Map<number, number>): number[] {
  const counts = [...appearances.values()];
  if (counts.length === 0) return [];
  const min = Math.min(...counts);
  if (min === Math.max(...counts)) return [];
  return [...appearances].filter(([, n]) => n === min).map(([id]) => id);
}

/** A failed API route response's `{ error }` message, or `fallback` when its body carries none (an
 *  empty, non-JSON, non-object, or non-string / empty `error` body). */
export async function routeError(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === 'string' && body.error !== '' ? body.error : fallback;
}

/** SteamID64: 17 decimal digits. */
export const STEAM_ID_RE = /^\d{17}$/;

/** Discord snowflake id: 17-20 decimal digits. */
export const DISCORD_ID_RE = /^\d{17,20}$/;

/** Whether an upcoming season still wants the viewer's signup: they aren't on its roster and its
 *  signups aren't locked. */
export function needsSignup(season: Pick<Season, 'regular'>, onRoster: boolean): boolean {
  return season.regular.status === 'UPCOMING' && !onRoster;
}

/** No game of the phase has been played: it is `UPCOMING` or `LOCKED`. */
export function isPreGame(status: SeasonStatus): boolean {
  return status === 'UPCOMING' || status === 'LOCKED';
}

/** The regular season has matches and isn't finished: its schedule is confirmed and it is `LOCKED` or
 *  `ACTIVE`. */
export function isRegularUnderway({ regular, schedule_confirmed }: Pick<Season, 'regular' | 'schedule_confirmed'>): boolean {
  return regular.status === 'ACTIVE' || (regular.status === 'LOCKED' && schedule_confirmed);
}

/** The gauntlet is seeded and isn't finished. */
export function isGauntletUnderway({ playoffs }: Pick<Season, 'playoffs'>): boolean {
  return playoffs?.status === 'LOCKED' || playoffs?.status === 'ACTIVE';
}

/** Where a season is as a whole, from its two phase statuses (`seasonStage()`). */
export type SeasonStage =
  | 'signups-open'
  | 'signups-locked'
  | 'regular'
  | 'awaiting-seeding'
  | 'awaiting-gauntlet'
  | 'gauntlet'
  | 'complete';

/** A game of the season's current phase has been played and the phase isn't finished. */
export function isLiveStage(stage: SeasonStage): boolean {
  return stage === 'regular' || stage === 'gauntlet';
}

/** The one derivation of a season's stage. A season with no playoffs phase is complete once its
 *  regular phase is archived. */
export function seasonStage({ regular, playoffs }: Pick<Season, 'regular' | 'playoffs'>): SeasonStage {
  if (regular.status === 'UPCOMING') return 'signups-open';
  if (regular.status === 'LOCKED') return 'signups-locked';
  if (regular.status === 'ACTIVE') return 'regular';
  if (!playoffs) return 'complete';
  if (playoffs.status === 'UPCOMING') return 'awaiting-seeding';
  if (playoffs.status === 'LOCKED') return 'awaiting-gauntlet';
  if (playoffs.status === 'ACTIVE') return 'gauntlet';
  return 'complete';
}
