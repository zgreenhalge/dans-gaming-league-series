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

/** A piece of a storyline's text: plain words, a player (linked) or a match (linked). */
export type RecapText = string | { player: RecapPlayer } | { matchId: number; label: string };

export interface RecapStory {
  title: string;
  /** One paragraph per entry. */
  paragraphs: RecapText[][];
  /** The card's headline figure, and what it measures. */
  stat: string;
  statLabel: string;
}

export interface RecapGame {
  matchId: number;
  winners: RecapPlayer[];
  losers: RecapPlayer[];
  /** Winner's rounds first. */
  score: string;
}

export interface RecapGroupRow extends RecapPlayer {
  wins: number;
  losses: number;
  rwr: number;
  adr: number;
  /** Played again in a later round, or won the title. */
  advanced: boolean;
}

export interface RecapGroup {
  /** Null when the round is a single group. */
  label: string | null;
  games: RecapGame[];
  table: RecapGroupRow[];
}

export interface RecapRound {
  label: string;
  groups: RecapGroup[];
}

export interface RecapLeader {
  /** Everyone tied on this value. */
  players: RecapPlayer[];
  value: string;
  /** The game the value was set in, for a single-game category with one holder. */
  matchId?: number;
}

export interface RecapPodiumPlace extends RecapPlayer {
  /** The record this place was earned with, e.g. "3-0 in the final". */
  detail: string;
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
  champion: (RecapPlayer & { regularRecord: string | null; gauntletRecord: string }) | null;
  playerCount: number;
  weekCount: number;
  regularGames: number;
  gauntletGames: number;
  /** The earliest and latest scheduled time of a played game; null when none has one. */
  firstPlayedAt: string | null;
  lastPlayedAt: string | null;
  shirtsWins: number;
  longestGame: RecapGameRef | null;
  shutouts: (RecapGameRef & { winners: RecapPlayer[] })[];
  longestMap: { map: string; avgRounds: number } | null;
  shortestMap: { map: string; avgRounds: number } | null;
  standings: LeaderboardRowWithId[];
  /** The top three in finishing order: the gauntlet final's, else the regular season's. */
  podium: RecapPodiumPlace[];
  gauntlet: RecapRound[];
  quickHits: RecapQuickHit[];
  stories: {
    season: RecapStory[];
    gauntlet: RecapStory[];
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
const BLOWOUT_MARGIN = 9;
const CLOSE_MARGIN = 3;
/** A streak shorter than this isn't a storyline. */
const MIN_STREAK = 3;
/** Runs this long are listed even when a longer one exists. */
const NOTABLE_STREAK = 5;
/** A player needs this many games in each half for a first-half vs second-half comparison. */
const MIN_HALF_GAMES = 2;

const ref = (p: RecapPlayer): RecapText => ({ player: { player_id: p.player_id, player_name: p.player_name } });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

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

function gameRef(g: PlayedGame): RecapGameRef {
  return { matchId: g.matchId, weekNumber: g.weekNumber, map: g.map, score: gameScore(g), rounds: g.rounds };
}

const matchText = (g: PlayedGame): RecapText => ({
  matchId: g.matchId,
  label: `Week ${g.weekNumber}${g.map ? ` ${toSentenceCase(g.map)}` : ''}, ${gameScore(g)}`,
});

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
  const oneDp = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const twoDp = (n: number) => n.toFixed(2);
  const avgRounds = (r: LeaderboardRowWithId) => r.total_rounds_played / r.matches_played;
  const hit = (title: string, basis: string, entries: RecapLeader[]): RecapQuickHit => ({ title, basis, entries });
  const total = 'Season total';

  return [
    hit('Kills', total, leaders(standings, (r) => r.total_kills, whole)),
    hit('Assists', total, leaders(standings, (r) => r.total_assists, whole)),
    hit('Least Deaths', total, leaders(regulars, (r) => r.total_deaths, whole, 'low')),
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

/** Per-player totals over a set of gauntlet games, canonically sorted. */
function tally(matches: GauntletMatch[]) {
  const byPlayer = new Map<number, Parameters<typeof deriveRates>[0] & RecapPlayer>();
  for (const s of matches.flatMap(allStats)) {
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

function recapGame(m: GauntletMatch): RecapGame | null {
  const score = isPlayedScore(m.final_score) ? parseScore(m.final_score) : null;
  if (!score) return null;
  const side = (won: boolean) =>
    allStats(m)
      .filter((s) => s.is_win === won)
      .map((s) => ({ player_id: s.player_id, player_name: s.player_name }));
  return {
    matchId: m.id,
    winners: side(true),
    losers: side(false),
    score: `${Math.max(score.shirts, score.skins)}-${Math.min(score.shirts, score.skins)}`,
  };
}

/** A round's games by pod, in pod order. A round with no pod data is one group. */
function roundPods(round: GauntletRound): [number, GauntletMatch[]][] {
  const pods = new Map<number, GauntletMatch[]>();
  for (const m of round.matches) {
    const key = m.pod_index ?? 0;
    pods.set(key, [...(pods.get(key) ?? []), m]);
  }
  return [...pods].sort(([a], [b]) => a - b);
}

function gauntletRounds(rounds: GauntletRound[], champion: RecapPlayer | null): RecapRound[] {
  const ordered = [...rounds]
    .sort((a, b) => a.round_number - b.round_number)
    .filter((r) => r.matches.some((m) => isPlayedScore(m.final_score)));

  return ordered.map((round, i) => {
    const later = new Set(ordered.slice(i + 1).flatMap((r) => r.matches.flatMap(allStats).map((s) => s.player_id)));
    const pods = roundPods(round);
    return {
      label: round.is_final_round ? 'Final' : weekLabel(round.round_number, true),
      groups: pods.map(([podIndex, matches]) => {
        const played = matches.filter((m) => isPlayedScore(m.final_score)).sort((a, b) => a.match_number - b.match_number);
        return {
          label: pods.length > 1 ? groupName(podIndex, false) : null,
          games: played.flatMap((m) => recapGame(m) ?? []),
          table: tally(played).map((t) => ({
            player_id: t.player_id,
            player_name: t.player_name,
            wins: t.matches_won,
            losses: t.matches_played - t.matches_won,
            rwr: t.rwr_percentage,
            adr: t.overall_adr,
            advanced: later.has(t.player_id) || (round.is_final_round && champion?.player_id === t.player_id),
          })),
        };
      }),
    };
  });
}

function podium(
  gauntlet: RecapRound[],
  standings: LeaderboardRowWithId[],
  champion: RecapPlayer | null,
): RecapPodiumPlace[] {
  const final = gauntlet.at(-1)?.groups[0]?.table;
  if (champion && final) {
    // The title decides first place; the final's table orders the rest.
    return [...final]
      .sort((a, b) => Number(b.player_id === champion.player_id) - Number(a.player_id === champion.player_id))
      .slice(0, 3)
      .map((r) => ({ player_id: r.player_id, player_name: r.player_name, detail: `${r.wins}-${r.losses} in the final` }));
  }
  return standings.slice(0, 3).map((r) => ({
    player_id: r.player_id,
    player_name: r.player_name,
    detail: `${r.matches_won}-${r.matches_lost} regular season`,
  }));
}

// ─── Storylines ───────────────────────────────────────────────────────────────

function leaderStory(standings: LeaderboardRowWithId[]): RecapStory | null {
  const first = standings[0];
  if (!first) return null;
  return {
    title: 'Top of the Table',
    stat: `${first.matches_won}-${first.matches_lost}`,
    statLabel: 'Regular season record',
    paragraphs: [[
      ref(first),
      ` finished first in the regular season, with ${first.overall_adr.toFixed(1)} ADR and ` +
      `${first.rwr_percentage.toFixed(1)}% of rounds won.`,
    ]],
  };
}

function marginStory(games: PlayedGame[], targetWinRounds: number): RecapStory | null {
  if (games.length === 0) return null;
  const avg = games.reduce((sum, g) => sum + margin(g), 0) / games.length;
  const blowouts = games.filter((g) => margin(g) >= BLOWOUT_MARGIN).length;
  const close = games.filter((g) => margin(g) <= CLOSE_MARGIN).length;
  const overtime = games.filter((g) => g.rounds > 2 * (targetWinRounds - 1)).length;
  return {
    title: close > blowouts ? 'Down to the Wire' : 'Statement Wins',
    stat: avg.toFixed(1),
    statLabel: 'Average winning margin, rounds',
    paragraphs: [[
      `The average game was decided by ${avg.toFixed(1)} rounds. ${blowouts} of ${games.length} were won by ${BLOWOUT_MARGIN} or more, ` +
      `${close} finished within ${CLOSE_MARGIN} rounds and ${overtime === 0 ? 'none' : overtime} went to overtime.`,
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
  const longestWin = Math.max(0, ...streaks(games, true).map((s) => s.length));
  const paragraphs = [true, false].flatMap((win) => {
    const all = streaks(games, win);
    const longest = Math.max(0, ...all.map((s) => s.length));
    if (longest < MIN_STREAK) return [];
    const span = (s: Streak): RecapText[] => [ref(s.player), ` (Weeks ${s.from} to ${s.to})`];
    const paragraph: RecapText[] = [
      `Longest ${win ? 'winning' : 'losing'} streak, ${longest} games: `,
      ...listed(all.filter((s) => s.length === longest).map(span)),
      '.',
    ];
    const others = all
      .filter((s) => s.length < longest && s.length >= NOTABLE_STREAK)
      .sort((a, b) => b.length - a.length || a.from - b.from);
    if (others.length > 0) {
      paragraph.push(
        ` Also ${NOTABLE_STREAK} or more: `,
        ...listed(others.map((s) => [ref(s.player), ` (${s.length}, Weeks ${s.from} to ${s.to})`])),
        '.',
      );
    }
    return [paragraph];
  });
  return paragraphs.length ? { title: 'Streaks', stat: String(longestWin), statLabel: 'Games in the longest winning run', paragraphs } : null;
}

function marathonStory(games: PlayedGame[]): RecapStory | null {
  const longest = games.reduce<PlayedGame | null>((best, g) => (!best || g.rounds > best.rounds ? g : best), null);
  if (!longest) return null;
  const winners = longest.stats.filter((s) => s.is_win);
  const losers = longest.stats.filter((s) => !s.is_win);
  const topKills = [...longest.stats].sort((a, b) => b.kills - a.kills)[0];
  const paragraph: RecapText[] = [
    matchText(longest),
    `: ${longest.rounds} rounds, the longest game of the season. `,
    ...listed(winners.map((w) => [ref(w)])),
    ' beat ',
    ...listed(losers.map((l) => [ref(l)])),
    '.',
  ];
  if (topKills) paragraph.push(' ', ref(topKills), ` led the server with ${plural(topKills.kills, 'kill')}.`);
  return { title: 'The Marathon', stat: String(longest.rounds), statLabel: 'Rounds in one game', paragraphs: [paragraph] };
}

function bestGameStory(games: PlayedGame[]): RecapStory | null {
  const performances = games.flatMap((g) =>
    g.stats.filter((s) => s.rounds_played > 0).map((s) => ({ g, s, adr: s.damage / s.rounds_played })),
  );
  const best = performances.sort((a, b) => b.adr - a.adr)[0];
  if (!best) return null;
  return {
    title: 'Lights Out',
    stat: best.adr.toFixed(1),
    statLabel: 'ADR in a single game',
    paragraphs: [[
      ref(best.s),
      ` put up ${plural(best.s.kills, 'kill')} and ${plural(best.s.deaths, 'death')} in ${best.s.rounds_played} rounds for a ` +
      `${best.adr.toFixed(1)} ADR, the best single game of the season: `,
      matchText(best.g),
      '.',
    ]],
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
  const line = (p: Split): RecapText[] => [
    ref(p.player),
    ` went ${p.first.record} with ${p.first.rwr.toFixed(1)}% of rounds won, ${p.first.adr.toFixed(1)} ADR and a ` +
    `${p.first.kd.toFixed(2)} K/D through Week ${splitWeek}, then ${p.second.record} with ${p.second.rwr.toFixed(1)}%, ` +
    `${p.second.adr.toFixed(1)} ADR and a ${p.second.kd.toFixed(2)} K/D after it.`,
  ];
  const adrGain = (p: Split) => p.second.adr - p.first.adr;
  // Results decide the surge: points of win rate plus points of RWR%, with ADR only separating ties.
  const resultsGain = (p: Split) => p.second.winRate - p.first.winRate + (p.second.rwr - p.first.rwr);
  const surge = players
    .filter((p) => p.second.winRate > p.first.winRate && p.second.rwr > p.first.rwr)
    .sort((a, b) => resultsGain(b) - resultsGain(a) || adrGain(b) - adrGain(a))[0];
  if (surge) stories.push({ title: 'Second-Half Surge', stat: surge.second.record, statLabel: 'Second-half record', paragraphs: [line(surge)] });
  // The same comparison on individual play, for someone the surge card doesn't already name.
  const sharper = players
    .filter((p) => p !== surge && p.second.adr > p.first.adr && p.second.kd > p.first.kd)
    .sort((a, b) => adrGain(b) - adrGain(a))[0];
  if (sharper) stories.push({
    title: 'Leveled Up',
    stat: `+${adrGain(sharper).toFixed(1)}`,
    statLabel: 'Gain in average damage per round',
    paragraphs: [line(sharper)],
  });
  const start = [...players].sort((a, b) => b.first.kd - a.first.kd)[0];
  if (start && start !== surge && start !== sharper) {
    stories.push({ title: 'Fast Start', stat: start.first.kd.toFixed(2), statLabel: 'First-half K/D', paragraphs: [line(start)] });
  }
  return stories;
}

function gauntletStories(
  rounds: GauntletRound[],
  standings: LeaderboardRowWithId[],
  champion: RecapPlayer | null,
): RecapStory[] {
  const stories: RecapStory[] = [];
  const table = tally(rounds.flatMap((r) => r.matches).filter((m) => isPlayedScore(m.final_score)));
  if (champion) {
    const seed = standings.findIndex((r) => r.player_id === champion.player_id) + 1;
    const run = table.find((t) => t.player_id === champion.player_id);
    if (seed > 0 && run) {
      stories.push({
        title: 'Road to the Title',
        stat: `#${seed}`,
        statLabel: 'Gauntlet seed',
        paragraphs: [[
          ref(champion),
          ` entered the gauntlet as the #${seed} seed and finished it ${run.matches_won}-${run.matches_played - run.matches_won}.`,
        ]],
      });
    }
  }
  const top = [...table].sort((a, b) => b.overall_adr - a.overall_adr)[0];
  if (top) {
    stories.push({
      title: 'Gauntlet Firepower',
      stat: top.overall_adr.toFixed(1),
      statLabel: 'Average damage per round, all gauntlet games',
      paragraphs: [[
        ref(top),
        ` averaged ${top.overall_adr.toFixed(1)} ADR across ${plural(top.matches_played, 'game')}, the highest of anyone in the gauntlet.`,
      ]],
    });
  }
  return stories;
}

// ─── Recap ────────────────────────────────────────────────────────────────────

export function buildSeasonRecap({ standings, weeks, rounds, champion, targetWinRounds }: SeasonRecapInput): SeasonRecap {
  const games = playedGames(weeks);
  const played = standings.filter((r) => r.matches_played > 0);
  const gauntletMatches = rounds.flatMap((r) => r.matches).filter((m) => isPlayedScore(m.final_score));

  const times = [...weeks.flatMap((w) => w.matches), ...gauntletMatches]
    .filter((m) => isPlayedScore(m.final_score))
    .flatMap((m) => (m.scheduled_at ? [new Date(m.scheduled_at).toISOString()] : []))
    .sort();

  const lengths = mapLengths(games);
  const longest = games.reduce<PlayedGame | null>((best, g) => (!best || g.rounds > best.rounds ? g : best), null);

  let championRecap: SeasonRecap['champion'] = null;
  if (champion) {
    const regular = played.find((r) => r.player_id === champion.player_id);
    const run = tally(gauntletMatches).find((t) => t.player_id === champion.player_id);
    championRecap = {
      ...champion,
      regularRecord: regular ? `${regular.matches_won}-${regular.matches_lost}` : null,
      gauntletRecord: run ? `${run.matches_won}-${run.matches_played - run.matches_won}` : '0-0',
    };
  }

  const compact = (stories: (RecapStory | null)[]) => stories.filter((s): s is RecapStory => s !== null);

  const gauntlet = gauntletRounds(rounds, champion);

  return {
    champion: championRecap,
    playerCount: new Set([...games.flatMap((g) => g.stats), ...gauntletMatches.flatMap(allStats)].map((s) => s.player_id)).size,
    weekCount: new Set(games.map((g) => g.weekNumber)).size,
    regularGames: games.length,
    gauntletGames: gauntletMatches.length,
    firstPlayedAt: times[0] ?? null,
    lastPlayedAt: times.at(-1) ?? null,
    shirtsWins: games.filter((g) => g.shirts > g.skins).length,
    longestGame: longest ? gameRef(longest) : null,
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
    gauntlet,
    quickHits: [...quickHits(played), ...singleGameHits(games)],
    stories: {
      season: compact([leaderStory(played), marginStory(games, targetWinRounds), streakStory(games), marathonStory(games)]),
      gauntlet: gauntletStories(rounds, played, champion),
      halves: halfStories(games),
      performances: compact([bestGameStory(games)]),
    },
  };
}
