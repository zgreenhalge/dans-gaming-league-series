// A finished season's recap, derived from data already read: the regular season's schedule and
// standings, the gauntlet's rounds, and the champion. Pure — `getSeasonRecap()`
// (`src/lib/queries/recap.ts`) does the reading. Figures are regular season only unless a field is
// named for the gauntlet. Definitions: docs/calculations.md, "Season Recap".

import { toSentenceCase } from './maps';
import { effectivePickedMap } from './veto';
import { groupName } from './crumbs';
import { canonicalSort, deriveRates, isPlayedScore, parseScore, weekLabel } from './util';
import type { GauntletMatch, GauntletPlayerStat, GauntletRound, RosterStat, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';

export interface RecapPlayer {
  player_id: number;
  player_name: string;
}

/** A piece of a storyline's text: plain words, emphasised words, a player (linked) or a match (linked). */
export type RecapText = string | { strong: string } | { player: RecapPlayer } | { matchId: number; label: string };

/** A storyline's figures: a label column, then one column per figure. */
export interface RecapTable {
  /** Heading over the label column. */
  caption?: string;
  columns: { label: string; title?: string; muted?: boolean }[];
  rows: { label: RecapText; detail?: RecapText; cells: string[]; muted?: boolean }[];
}

/** A card or slide: its headline is a player or a figure, followed by tables or sentences. */
export interface RecapStory {
  title: string;
  player?: RecapPlayer;
  /** A headline figure, and what it measures. */
  stat?: string;
  statLabel?: string;
  /** What the title means, in a few words. */
  subtitle?: string;
  /** The headline player's own figures, and where they were set. */
  figures?: { label: string; title?: string; value: string }[];
  detail?: RecapText;
  tables?: RecapTable[];
  /** One paragraph per entry. */
  paragraphs?: RecapText[][];
}

export interface RecapLeader {
  /** Everyone tied on this value. */
  players: RecapPlayer[];
  value: string;
  /** The game the value was set in, for a single-game category with one holder. */
  matchId?: number;
}

/** One player's result in one gauntlet group. */
export interface RecapTile extends RecapPlayer {
  record: string;
  /** Played in a later round, or won the title. */
  advanced: boolean;
  champion: boolean;
}

export interface RecapGroup {
  label: string;
  tiles: RecapTile[];
  /** Callouts for the group's notable games. */
  lines: RecapText[][];
}

/** One stop on the season's timeline, a week or the gauntlet, and what happened in it. */
export interface RecapEvent {
  when: string;
  lines: RecapText[][];
  /** The gauntlet's groups, round by round. */
  groups?: RecapGroup[];
}

export interface RecapQuickHit {
  title: string;
  /** What the values are: a total, an average, or one game's figure. */
  basis: string;
  /** The leader(s), then the next two values. */
  entries: RecapLeader[];
  note?: { label: string; leader: RecapLeader };
}

export interface RecapGameRef {
  matchId: number;
  weekNumber: number;
  map: string | null;
  score: string;
  rounds: number;
}

export interface SeasonRecap {
  champion: RecapPlayer | null;
  playerCount: number;
  weekCount: number;
  regularGames: number;
  gauntletGames: number;
  /** The earliest and latest scheduled time of a played game; null when none has one. */
  firstPlayedAt: string | null;
  lastPlayedAt: string | null;
  shirtsWins: number;
  shutouts: (RecapGameRef & { winners: RecapPlayer[] })[];
  longestMap: { map: string; avgRounds: number } | null;
  shortestMap: { map: string; avgRounds: number } | null;
  standings: LeaderboardRowWithId[];
  /** The top three in finishing order: the gauntlet final's, else the regular season's. */
  podium: RecapPlayer[];
  timeline: RecapEvent[];
  quickHits: RecapQuickHit[];
  stories: {
    season: RecapStory[];
    opening: RecapStory[];
    halves: RecapStory[];
    performances: RecapStory[];
  };
}

export interface SeasonRecapInput {
  /** The canonically sorted regular-season standings. */
  standings: LeaderboardRowWithId[];
  weeks: WeekWithMatches[];
  rounds: GauntletRound[];
  champion: RecapPlayer | null;
  /** The regular phase's `target_win_rounds`. */
  targetWinRounds: number;
  /** The playoffs phase's. */
  gauntletTargetWinRounds: number;
}

interface PlayedGame {
  matchId: number;
  weekNumber: number;
  matchNumber: number;
  map: string | null;
  shirts: number;
  skins: number;
  rounds: number;
  stats: RosterStat[];
}

/** A winning margin at or above this is a blowout, at or below `CLOSE_MARGIN` a close game. */
const FAST_START = 'Fast Start';
/** Rows in the Lights Out table. */
const BEST_GAMES = 5;
const BLOWOUT_MARGIN = 9;
const CLOSE_MARGIN = 3;
/** A streak shorter than this isn't a storyline. */
const MIN_STREAK = 3;
/** Runs this long are listed even when a longer one exists. */
const NOTABLE_STREAK = 5;
/** A player needs this many games in each half for a first-half vs second-half comparison. */
const MIN_HALF_GAMES = 2;

const playerOf = (p: RecapPlayer): RecapPlayer => ({ player_id: p.player_id, player_name: p.player_name });
const ref = (p: RecapPlayer): RecapText => ({ player: playerOf(p) });

/** `items` as a sentence list: "A", "A and B", "A, B and C". */
function listed(items: RecapText[][]): RecapText[] {
  return items.flatMap((item, i) => {
    if (i === 0) return item;
    return [i === items.length - 1 ? ' and ' : ', ', ...item];
  });
}

function playedGames(weeks: WeekWithMatches[]): PlayedGame[] {
  return weeks.flatMap((w) =>
    w.matches.flatMap((m) => {
      const score = isPlayedScore(m.final_score) ? parseScore(m.final_score) : null;
      if (!score) return [];
      return [{
        matchId: m.id,
        weekNumber: w.week_number,
        matchNumber: m.match_number,
        map: effectivePickedMap(m),
        shirts: score.shirts,
        skins: score.skins,
        rounds: score.shirts + score.skins,
        stats: [...m.shirts_stats, ...m.skins_stats],
      }];
    }),
  ).sort((a, b) => a.weekNumber - b.weekNumber || a.matchNumber - b.matchNumber);
}

const gameScore = (g: PlayedGame) => `${Math.max(g.shirts, g.skins)}-${Math.min(g.shirts, g.skins)}`;
const margin = (g: PlayedGame) => Math.abs(g.shirts - g.skins);
/** More rounds than regulation allows at `targetWinRounds`. */
const isOvertime = (rounds: number, targetWinRounds: number) => rounds > 2 * (targetWinRounds - 1);
const longestGame = (games: PlayedGame[]) =>
  games.reduce<PlayedGame | null>((best, g) => (!best || g.rounds > best.rounds ? g : best), null);

function gameRef(g: PlayedGame): RecapGameRef {
  return { matchId: g.matchId, weekNumber: g.weekNumber, map: g.map, score: gameScore(g), rounds: g.rounds };
}


/** Average rounds per game for each map played at least twice, longest first. Map names compare
 *  case-insensitively. */
function mapLengths(games: PlayedGame[]): { map: string; avgRounds: number }[] {
  const byMap = new Map<string, { map: string; games: number; rounds: number }>();
  for (const g of games) {
    if (!g.map) continue;
    const key = g.map.toLowerCase();
    const agg = byMap.get(key) ?? { map: g.map, games: 0, rounds: 0 };
    agg.games += 1;
    agg.rounds += g.rounds;
    byMap.set(key, agg);
  }
  return [...byMap.values()]
    .filter((m) => m.games > 1)
    .map((m) => ({ map: m.map, avgRounds: m.rounds / m.games }))
    .sort((a, b) => b.avgRounds - a.avgRounds);
}

/** The leader and the next two values of one category. Players whose values format alike are tied. */
function leaders(
  rows: LeaderboardRowWithId[],
  value: (r: LeaderboardRowWithId) => number,
  format: (n: number) => string,
  direction: 'high' | 'low' = 'high',
): RecapLeader[] {
  const sorted = [...rows].sort((a, b) => (direction === 'high' ? value(b) - value(a) : value(a) - value(b)));
  const groups: RecapLeader[] = [];
  for (const r of sorted) {
    const formatted = format(value(r));
    const last = groups.at(-1);
    if (last?.value === formatted) last.players.push({ player_id: r.player_id, player_name: r.player_name });
    else if (groups.length === 3) break;
    else groups.push({ players: [{ player_id: r.player_id, player_name: r.player_name }], value: formatted });
  }
  return groups;
}

function quickHits(standings: LeaderboardRowWithId[]): RecapQuickHit[] {
  if (standings.length === 0) return [];
  // Rates and "least" categories need at least half as many games as the busiest player, so a
  // one-game substitute can't top them.
  const minGames = Math.ceil(Math.max(...standings.map((r) => r.matches_played)) / 2);
  const regulars = standings.filter((r) => r.matches_played >= minGames);
  const whole = (n: number) => n.toLocaleString('en-US');
  const twoDp = (n: number) => n.toFixed(2);
  const oneDp = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const avgRounds = (r: LeaderboardRowWithId) => r.total_rounds_played / r.matches_played;
  const hit = (title: string, basis: string, entries: RecapLeader[]): RecapQuickHit => ({ title, basis, entries });
  const total = 'Season total';

  return [
    hit('Kills', total, leaders(standings, (r) => r.total_kills, whole)),
    hit('Assists', total, leaders(standings, (r) => r.total_assists, whole)),
    hit('Fewest Deaths', total, leaders(regulars, (r) => r.total_deaths, whole, 'low')),
    hit('K/D', 'Season kills ÷ deaths', leaders(regulars, (r) => r.kd_ratio, twoDp)),
    hit('Most Rounds Played', total, leaders(standings, (r) => r.total_rounds_played, whole)),
    hit('Least Rounds Played', total, leaders(regulars, (r) => r.total_rounds_played, whole, 'low')),
    hit('Best Round WR%', 'Share of all rounds played', leaders(regulars, (r) => r.rwr_percentage, (n) => `${oneDp(n)}%`)),
    hit('Most Damage', total, leaders(standings, (r) => r.total_damage, whole)),
    hit('Most Dmg/Game', 'Average per game', leaders(regulars, (r) => r.total_damage / r.matches_played, oneDp)),
    hit('Best ADR', 'Average damage per round', leaders(regulars, (r) => r.overall_adr, twoDp)),
    {
      title: 'Longest Avg Game',
      basis: 'Average rounds per game',
      entries: leaders(regulars, avgRounds, oneDp),
      note: { label: 'Shortest', leader: leaders(regulars, avgRounds, oneDp, 'low')[0] },
    },
  ];
}

/** The best single-game lines: the top value and the next two, one entry per value. */
function gameLeaders(games: PlayedGame[], value: (s: RosterStat) => number, only: (s: RosterStat) => boolean = () => true): RecapLeader[] {
  const lines = games
    .flatMap((g) => g.stats.filter(only).map((s) => ({ g, s, n: value(s) })))
    .sort((a, b) => b.n - a.n);
  const groups: { n: number; players: RecapPlayer[]; matchIds: number[] }[] = [];
  for (const { g, s, n } of lines) {
    const player = { player_id: s.player_id, player_name: s.player_name };
    const last = groups.at(-1);
    if (last?.n === n) {
      if (!last.players.some((p) => p.player_id === s.player_id)) last.players.push(player);
      last.matchIds.push(g.matchId);
    } else if (groups.length === 3) break;
    else groups.push({ n, players: [player], matchIds: [g.matchId] });
  }
  return groups.map(({ n, players, matchIds }) => ({
    players,
    value: n.toLocaleString('en-US'),
    ...(matchIds.length === 1 && { matchId: matchIds[0] }),
  }));
}

function singleGameHits(games: PlayedGame[]): RecapQuickHit[] {
  return [
    { title: 'Kills in a Game', basis: 'Single game', entries: gameLeaders(games, (s) => s.kills) },
    { title: 'Damage in a Game', basis: 'Single game', entries: gameLeaders(games, (s) => s.damage) },
    { title: 'Deaths in a Win', basis: 'Single game', entries: gameLeaders(games, (s) => s.deaths, (s) => s.is_win) },
  ].filter((h) => h.entries.length > 0);
}

// ─── Gauntlet ─────────────────────────────────────────────────────────────────

const allStats = (m: GauntletMatch): GauntletPlayerStat[] => [...m.shirts_stats, ...m.skins_stats];

/** Per-player totals over a set of games' stat lines, canonically sorted. */
function tally(stats: (GauntletPlayerStat | RosterStat)[]) {
  const byPlayer = new Map<number, Parameters<typeof deriveRates>[0] & RecapPlayer>();
  for (const s of stats) {
    const t = byPlayer.get(s.player_id) ?? {
      player_id: s.player_id,
      player_name: s.player_name,
      matches_played: 0,
      matches_won: 0,
      total_kills: 0,
      total_deaths: 0,
      total_rounds_played: 0,
      total_rounds_won: 0,
      total_damage: 0,
    };
    t.matches_played += 1;
    t.matches_won += s.is_win ? 1 : 0;
    t.total_kills += s.kills;
    t.total_deaths += s.deaths;
    t.total_rounds_played += s.rounds_played;
    t.total_rounds_won += s.rounds_won;
    t.total_damage += s.damage;
    byPlayer.set(s.player_id, t);
  }
  return [...byPlayer.values()].map((t) => ({ ...t, ...deriveRates(t) })).sort(canonicalSort);
}

/** The gauntlet's rounds that have a result, in order, each holding its played games only. */
function playedRounds(rounds: GauntletRound[]): GauntletRound[] {
  return [...rounds]
    .sort((a, b) => a.round_number - b.round_number)
    .map((r) => ({
      ...r,
      matches: r.matches
        .filter((m) => isPlayedScore(m.final_score))
        .sort((a, b) => (a.pod_index ?? 0) - (b.pod_index ?? 0) || a.match_number - b.match_number),
    }))
    .filter((r) => r.matches.length > 0);
}

function podium(rounds: GauntletRound[], standings: LeaderboardRowWithId[], champion: RecapPlayer | null): RecapPlayer[] {
  const final = rounds.at(-1);
  // The title decides first place; the final's totals order the rest.
  const places = champion && final
    ? tally(final.matches.flatMap(allStats))
      .sort((a, b) => Number(b.player_id === champion.player_id) - Number(a.player_id === champion.player_id))
    : standings;
  return places.slice(0, 3).map((p) => ({ player_id: p.player_id, player_name: p.player_name }));
}

// ─── Timeline ─────────────────────────────────────────────────────────────────

type Tally = ReturnType<typeof tally>[number];

/** How `next` got ahead of `previous`: the first canonical sort key they differ on. */
function edge(next: Tally, previous: Tally): RecapText[] {
  const keys = [
    { name: 'wins', value: (t: Tally) => t.matches_won, format: String },
    { name: 'round win rate', value: (t: Tally) => t.rwr_percentage, format: (n: number) => `${n.toFixed(1)}%` },
    { name: 'ADR', value: (t: Tally) => t.overall_adr, format: (n: number) => n.toFixed(1) },
  ];
  const key = keys.find((k) => k.value(next) !== k.value(previous));
  if (!key) return [', moving ahead of ', ref(previous)];
  return [', moving ahead of ', ref(previous), ` on ${key.name}, ${key.format(key.value(next))} to ${key.format(key.value(previous))}`];
}

/** How the timeline names a match, everywhere it mentions one: "13-7 on Memento", linked. */
const matchLink = (matchId: number, score: string, map: string | null): RecapText => ({
  matchId,
  label: `${score}${map ? ` on ${toSentenceCase(map)}` : ''}`,
});
const timelineMatch = (g: PlayedGame) => matchLink(g.matchId, gameScore(g), g.map);

const OVERTIME = { icon: '⏱️', name: 'Overtime' };
const MARATHON = { icon: '🏃', name: 'Marathon' };

/** What makes a game notable, as the marks the timeline puts on it. The marathon isn't also marked
 *  overtime. */
function callouts(g: PlayedGame, longest: PlayedGame | null, targetWinRounds: number) {
  return [
    ...(g === longest ? [MARATHON] : isOvertime(g.rounds, targetWinRounds) ? [OVERTIME] : []),
    ...(Math.min(g.shirts, g.skins) === 0 ? [{ icon: '🧹', name: 'Shutout' }] : []),
  ];
}

const side = (g: PlayedGame, won: boolean) => listed(g.stats.filter((s) => s.is_win === won).map((s) => [ref(s)]));

/** A change of leader: the new leader's win that week, then the outgoing leader's loss, or the figure
 *  that decided it when they didn't lose. */
function leadChange(next: Tally, previous: Tally, weekGames: PlayedGame[], mention: (g: PlayedGame) => RecapText[]): RecapText[] {
  const played = (g: PlayedGame, id: number, won: boolean) => g.stats.some((s) => s.player_id === id && s.is_win === won);
  const won = weekGames.find((g) => played(g, next.player_id, true));
  const lost = weekGames.find((g) => played(g, previous.player_id, false));
  const line: RecapText[] = [ref(next), ' takes first place'];
  if (won) line.push(' with a win over ', ...side(won, false), ', ', ...mention(won));
  // One game can be both, and then the win already says it.
  if (lost && lost !== won) line.push(`${won ? ',' : ''} as `, ref(previous), ' loses to ', ...side(lost, true), ', ', ...mention(lost));
  if (!lost) line.push(...edge(next, previous));
  return [...line, '.'];
}

/** Each week that changes the standings' leader or holds a notable game. */
function weekEvents(games: PlayedGame[], targetWinRounds: number): RecapEvent[] {
  const longest = longestGame(games);
  const mention = (g: PlayedGame): RecapText[] => {
    const icons = callouts(g, longest, targetWinRounds).map((c) => c.icon).join('');
    return icons ? [timelineMatch(g), ` ${icons}`] : [timelineMatch(g)];
  };
  const events: RecapEvent[] = [];
  let leader: number | null = null;
  for (const week of new Set(games.map((g) => g.weekNumber))) {
    const lines: RecapText[][] = [];
    const weekGames = games.filter((g) => g.weekNumber === week);
    const table = tally(games.filter((g) => g.weekNumber <= week).flatMap((g) => g.stats));
    const first = table[0];
    if (first && first.player_id !== leader) {
      // The outgoing leader's totals as of this week, to compare like with like.
      const previous = table.find((t) => t.player_id === leader);
      lines.push(previous ? leadChange(first, previous, weekGames, mention) : [ref(first), ' leads after the opening week.']);
      leader = first.player_id;
    }
    for (const g of weekGames) {
      const marks = callouts(g, longest, targetWinRounds);
      if (marks.length === 0) continue;
      lines.push([
        { strong: marks.map((c) => `${c.icon} ${c.name}`).join(' · ') },
        ': ',
        ...side(g, true),
        ' beat ',
        ...side(g, false),
        ' ',
        timelineMatch(g),
        g === longest || isOvertime(g.rounds, targetWinRounds) ? `, ${g.rounds} rounds.` : '.',
      ]);
    }
    if (lines.length > 0) events.push({ when: `Week ${week}`, lines });
  }
  return events;
}

/** A round's games by pod, in pod order. A round with no pod data is one pod. */
function roundPods(round: GauntletRound): [number, GauntletMatch[]][] {
  const pods = new Map<number, GauntletMatch[]>();
  for (const m of round.matches) {
    const key = m.pod_index ?? 0;
    pods.set(key, [...(pods.get(key) ?? []), m]);
  }
  return [...pods];
}

/** The callout for a gauntlet game that went to overtime; none otherwise. */
function overtimeLine(m: GauntletMatch, targetWinRounds: number): RecapText[][] {
  const score = parseScore(m.final_score!)!;
  if (!isOvertime(score.shirts + score.skins, targetWinRounds)) return [];
  const names = (won: boolean) => listed(allStats(m).filter((s) => s.is_win === won).map((s) => [ref(s)]));
  const map = effectivePickedMap(m);
  return [[
    { strong: `${OVERTIME.icon} ${OVERTIME.name}` },
    ': ',
    ...names(true),
    ' beat ',
    ...names(false),
    ' ',
    matchLink(m.id, `${Math.max(score.shirts, score.skins)}-${Math.min(score.shirts, score.skins)}`, map),
    '.',
  ]];
}

/** The whole gauntlet as one stop: each round's groups with every player's record, those who advanced
 *  first. */
function gauntletEvents(rounds: GauntletRound[], champion: RecapPlayer | null, targetWinRounds: number): RecapEvent[] {
  if (rounds.length === 0) return [];
  const groups = rounds.flatMap((round, i) => {
    const later = new Set(rounds.slice(i + 1).flatMap((r) => r.matches.flatMap(allStats).map((s) => s.player_id)));
    const name = round.is_final_round ? 'Final' : weekLabel(round.round_number, true);
    const pods = roundPods(round);
    return pods.map(([podIndex, matches]): RecapGroup => {
      const tiles = tally(matches.flatMap(allStats)).map((t) => {
        const isChampion = round.is_final_round && champion?.player_id === t.player_id;
        return {
          player_id: t.player_id,
          player_name: t.player_name,
          record: `${t.matches_won}-${t.matches_played - t.matches_won}`,
          advanced: isChampion || later.has(t.player_id),
          champion: isChampion,
        };
      });
      return {
        label: pods.length > 1 ? `${name}, ${groupName(podIndex, false)}` : name,
        tiles: tiles.sort((a, b) => Number(b.advanced) - Number(a.advanced)),
        lines: matches.flatMap((m) => overtimeLine(m, targetWinRounds)),
      };
    });
  });
  return [{ when: 'Gauntlet', lines: [], groups }];
}

// ─── Storylines ───────────────────────────────────────────────────────────────

function marginStory(games: PlayedGame[], targetWinRounds: number): RecapStory | null {
  if (games.length === 0) return null;
  const avg = games.reduce((sum, g) => sum + margin(g), 0) / games.length;
  const blowouts = games.filter((g) => margin(g) >= BLOWOUT_MARGIN).length;
  const close = games.filter((g) => margin(g) <= CLOSE_MARGIN).length;
  const overtime = games.filter((g) => isOvertime(g.rounds, targetWinRounds)).length;
  return {
    title: close > blowouts ? 'Down to the Wire' : 'Statement Wins',
    stat: avg.toFixed(1),
    statLabel: 'Average winning margin, rounds',
    paragraphs: [[
      `Average margin: ${avg.toFixed(1)} rounds. ${blowouts} of ${games.length} games were won by ${BLOWOUT_MARGIN} or more, ${close} by ${CLOSE_MARGIN} or fewer, ` +
      `and ${overtime === 0 ? 'none' : overtime} in overtime.`,
    ]],
  };
}

interface Streak {
  player: RecapPlayer;
  from: number;
  to: number;
  length: number;
}

/** Every run of consecutive wins (or losses) across each player's own games; byes don't break one. */
function streaks(games: PlayedGame[], win: boolean): Streak[] {
  const byPlayer = new Map<number, { week: number; stat: RosterStat }[]>();
  for (const g of games) {
    for (const stat of g.stats) {
      byPlayer.set(stat.player_id, [...(byPlayer.get(stat.player_id) ?? []), { week: g.weekNumber, stat }]);
    }
  }
  return [...byPlayer.values()].flatMap((results) => {
    const runs: Streak[] = [];
    let run: Streak | null = null;
    for (const { week, stat } of results) {
      if (stat.is_win !== win) {
        run = null;
      } else if (run) {
        run.to = week;
        run.length += 1;
      } else {
        run = { player: stat, from: week, to: week, length: 1 };
        runs.push(run);
      }
    }
    return runs;
  });
}

function streakStory(games: PlayedGame[]): RecapStory | null {
  const tables = [true, false].flatMap((win): RecapTable[] => {
    const all = streaks(games, win);
    const longest = Math.max(0, ...all.map((s) => s.length));
    if (longest < MIN_STREAK) return [];
    const shown = all
      .filter((s) => s.length === longest || s.length >= NOTABLE_STREAK)
      .sort((a, b) => b.length - a.length || a.from - b.from);
    return [{
      caption: win ? 'Wins in a row' : 'Losses in a row',
      columns: [{ label: '' }, { label: '' }],
      rows: shown.map((s) => ({
        label: ref(s.player),
        cells: [String(s.length), s.from === s.to ? `Wk ${s.from}` : `Wk ${s.from}–${s.to}`],
        muted: s.length < longest,
      })),
    }];
  });
  return tables.length > 0 ? { title: 'Streaks', tables } : null;
}

/** The season's best single games by ADR. */
function bestGameStory(games: PlayedGame[]): RecapStory | null {
  const performances = games
    .flatMap((g) => g.stats.filter((s) => s.rounds_played > 0).map((s) => ({ g, s, adr: s.damage / s.rounds_played })))
    .sort((a, b) => b.adr - a.adr)
    .slice(0, BEST_GAMES);
  const [best, ...others] = performances;
  if (!best) return null;
  const columns = [
    { label: 'K-D', title: 'Kills–Deaths' },
    { label: 'ADR', title: 'Average Damage per Round' },
    { label: 'RWR%', title: 'Round Win Rate' },
  ];
  const figures = ({ s, adr }: (typeof performances)[number]) => [
    `${s.kills}-${s.deaths}`,
    adr.toFixed(1),
    ((s.rounds_won / s.rounds_played) * 100).toFixed(1),
  ];
  return {
    title: 'Lights Out',
    player: playerOf(best.s),
    subtitle: 'The best single game performance of the season',
    figures: figures(best).map((value, i) => ({ ...columns[i], value })),
    detail: timelineMatch(best.g),
    tables: others.length === 0 ? [] : [{
      caption: 'Other notable performances',
      columns,
      rows: others.map((p) => ({ label: ref(p.s), detail: timelineMatch(p.g), cells: figures(p) })),
    }],
  };
}

/** Each player's record, RWR%, K/D and ADR in the first and second half of the season, for those with enough games
 *  in both. */
function halfSplits(games: PlayedGame[]) {
  const lastWeek = Math.max(0, ...games.map((g) => g.weekNumber));
  const splitWeek = Math.floor(lastWeek / 2);
  const blank = () => ({ games: 0, wins: 0, kills: 0, deaths: 0, damage: 0, rounds: 0, roundsWon: 0 });
  const byPlayer = new Map<number, { player: RecapPlayer; halves: ReturnType<typeof blank>[] }>();
  for (const g of games) {
    for (const s of g.stats) {
      const entry = byPlayer.get(s.player_id) ?? { player: s, halves: [blank(), blank()] };
      const half = entry.halves[g.weekNumber <= splitWeek ? 0 : 1];
      half.games += 1;
      half.wins += s.is_win ? 1 : 0;
      half.kills += s.kills;
      half.deaths += s.deaths;
      half.damage += s.damage;
      half.rounds += s.rounds_played;
      half.roundsWon += s.rounds_won;
      byPlayer.set(s.player_id, entry);
    }
  }
  const rates = (h: ReturnType<typeof blank>) => ({
    record: `${h.wins}-${h.games - h.wins}`,
    winRate: h.games > 0 ? (h.wins / h.games) * 100 : 0,
    rwr: h.rounds > 0 ? (h.roundsWon / h.rounds) * 100 : 0,
    kd: h.deaths > 0 ? h.kills / h.deaths : h.kills,
    adr: h.rounds > 0 ? h.damage / h.rounds : 0,
  });
  return {
    splitWeek,
    players: [...byPlayer.values()]
      .filter((p) => p.halves.every((h) => h.games >= MIN_HALF_GAMES))
      .map((p) => ({ player: p.player, first: rates(p.halves[0]), second: rates(p.halves[1]) })),
  };
}

function halfStories(games: PlayedGame[]): RecapStory[] {
  const { splitWeek, players } = halfSplits(games);
  const stories: RecapStory[] = [];
  type Split = (typeof players)[number];
  const lastWeek = Math.max(0, ...games.map((g) => g.weekNumber));
  /** `told` is the half the story is about; the other one is muted. */
  const story = (title: string, p: Split, told: 'first' | 'second' = 'second'): RecapStory => {
    const row = (label: string, value: (h: Split['first']) => string) => ({ label, cells: [value(p.first), value(p.second)] });
    return {
      title,
      player: playerOf(p.player),
      tables: [{
        columns: [
          { label: `Wk 1–${splitWeek}`, muted: told !== 'first' },
          { label: `Wk ${splitWeek + 1}–${lastWeek}`, muted: told !== 'second' },
        ],
        rows: [
          row('Record', (h) => h.record),
          row('Win %', (h) => h.winRate.toFixed(1)),
          row('Round win %', (h) => h.rwr.toFixed(1)),
          row('K/D', (h) => h.kd.toFixed(2)),
          row('ADR', (h) => h.adr.toFixed(1)),
        ],
      }],
    };
  };
  const adrGain = (p: Split) => p.second.adr - p.first.adr;
  // Results decide the surge: points of win rate plus points of RWR%, with ADR only separating ties.
  const resultsGain = (p: Split) => p.second.winRate - p.first.winRate + (p.second.rwr - p.first.rwr);
  const surge = players
    .filter((p) => p.second.winRate > p.first.winRate && p.second.rwr > p.first.rwr)
    .sort((a, b) => resultsGain(b) - resultsGain(a) || adrGain(b) - adrGain(a))[0];
  if (surge) stories.push(story('Second-Half Surge', surge));
  // The same comparison on individual play, for someone the surge card doesn't already name.
  const sharper = players
    .filter((p) => p !== surge && p.second.adr > p.first.adr && p.second.kd > p.first.kd)
    .sort((a, b) => adrGain(b) - adrGain(a))[0];
  if (sharper) stories.push(story('Leveled Up', sharper));
  const start = [...players].sort((a, b) => b.first.kd - a.first.kd)[0];
  if (start && start !== surge && start !== sharper) stories.push(story(FAST_START, start, 'first'));
  return stories;
}

// ─── Recap ────────────────────────────────────────────────────────────────────

export function buildSeasonRecap({ standings, weeks, rounds, champion, targetWinRounds, gauntletTargetWinRounds }: SeasonRecapInput): SeasonRecap {
  const games = playedGames(weeks);
  const played = standings.filter((r) => r.matches_played > 0);
  const gauntlet = playedRounds(rounds);
  const gauntletMatches = gauntlet.flatMap((r) => r.matches);

  const times = [...weeks.flatMap((w) => w.matches), ...gauntletMatches]
    .filter((m) => isPlayedScore(m.final_score))
    .flatMap((m) => (m.scheduled_at ? [new Date(m.scheduled_at).toISOString()] : []))
    .sort();

  const lengths = mapLengths(games);

  const compact = (stories: (RecapStory | null)[]) => stories.filter((s): s is RecapStory => s !== null);

  return {
    champion,
    playerCount: new Set([...games.flatMap((g) => g.stats), ...gauntletMatches.flatMap(allStats)].map((s) => s.player_id)).size,
    weekCount: new Set(games.map((g) => g.weekNumber)).size,
    regularGames: games.length,
    gauntletGames: gauntletMatches.length,
    firstPlayedAt: times[0] ?? null,
    lastPlayedAt: times.at(-1) ?? null,
    shirtsWins: games.filter((g) => g.shirts > g.skins).length,
    shutouts: games
      .filter((g) => Math.min(g.shirts, g.skins) === 0)
      .map((g) => ({
        ...gameRef(g),
        winners: g.stats.filter((s) => s.is_win).map((s) => ({ player_id: s.player_id, player_name: s.player_name })),
      })),
    longestMap: lengths[0] ?? null,
    shortestMap: lengths.length > 1 ? lengths[lengths.length - 1] : null,
    standings: played,
    podium: podium(gauntlet, played, champion),
    timeline: [...weekEvents(games, targetWinRounds), ...gauntletEvents(gauntlet, champion, gauntletTargetWinRounds)],
    quickHits: [...quickHits(played), ...singleGameHits(games)],
    stories: {
      season: compact([streakStory(games), marginStory(games, targetWinRounds)]),
      // The fast start opens the recap; the second-half comparisons come after the season's story.
      opening: halfStories(games).filter((s) => s.title === FAST_START),
      halves: halfStories(games).filter((s) => s.title !== FAST_START),
      performances: compact([bestGameStory(games)]),
    },
  };
}
