'use client';

import type { VetoFormat } from '@/lib/veto';
import { useState, useMemo, useEffect } from 'react';
import { rankChangesSinceLastWeek } from '@/lib/season-standings';
import { useTabState, resolveTab } from './useTabState';
import { useUrlState, useSetUrlParams } from './useUrlState';
import { useUrlStateContext } from './UrlStateProvider';
import LeaderboardTable from './LeaderboardTable';
import ScheduleList from './ScheduleList';
import GauntletStandings from './GauntletStandings';
import GauntletRoundsList from './GauntletRoundsList';
import { GauntletBracketDiagram } from './GauntletBracketDiagram';
import H2HSection from './H2HSection';
import { useH2HPairUrlState } from './useH2HPairUrlState';
import { BasicStatsView } from './BasicStatsView';
import SabremetricsLeaderboardView from './SabremetricsLeaderboardView';
import TabBar from './TabBar';
import { TabLoadingSkeleton, TabLoadError } from './Skeleton';
import type { WeekWithMatches, GauntletRound, BracketPod, H2HData, SeasonStatsView } from '@/lib/queries';
import type { LeaderboardRowWithId } from '@/lib/types';
import type { MatchPickBanInput } from '@/lib/mapSideStats';
import { isPlayedScore, anyMatchPlayed, tabCls, weekAnchorId, roundAnchorId, finalRoundNumberOf } from '@/lib/util';
import { canonicalGauntletRankMap } from '@/lib/gauntlet-ranking';
import { projectGauntletSeeding, seedPlacementsByPlayer, seedPlacementsBySeed, type SeedPlacement } from '@/lib/gauntlet-bracket';
import { podMightBeMine } from '@/lib/gauntlet-draft';

type Tab = 'leaderboard' | 'groups' | 'schedule' | 'h2h' | 'stats' | 'advanced';

function playerInMatch(
  match: { shirts_stats: { player_id: number }[]; skins_stats: { player_id: number }[] },
  playerId: number,
): boolean {
  return (
    match.shirts_stats.some((p) => p.player_id === playerId) ||
    match.skins_stats.some((p) => p.player_id === playerId)
  );
}

// The `week`/`round` param's id-set encoding: a comma-separated list of ids ("1,3,5"). An explicit
// empty string means "the user collapsed everything, open nothing" — distinct from the param being
// absent, which `useUrlState` already resolves to the default-open heuristic on its own.
function idsFromRawOpen(raw: string): number[] {
  return raw === '' ? [] : raw.split(',').map(Number);
}

function serializeIdSet(ids: Set<number>): string {
  return [...ids].sort((a, b) => a - b).join(',');
}

type RegularMode = {
  kind: 'regular';
  schedule: WeekWithMatches[];
  seasonStartDate: string | null;
  /** The season's regular-season map pool — feeds the Bans/No-picks columns in the Maps & Sides tab. */
  mapPool?: string[] | null;
  /** The paired gauntlet's real, materialized bracket shape, once one exists — lets this season's
   *  own leaderboard prefer real seed-placement data over the theoretical live projection. See the
   *  `gauntletSeeding` memo below. */
  gauntletBracketShape?: BracketPod[];
};
type GauntletMode = {
  kind: 'gauntlet';
  rounds: GauntletRound[];
  bracketShape: BracketPod[];
  /** Seed number → player name from the paired regular season's current standings — lets the
   *  bracket diagram name an unseeded seed slot before the gauntlet is actually seeded. */
  seedNames?: Map<number, string>;
};

export type { Tab as SeasonTab };

// Every possible tab key, for `useTabState`'s own missing/invalid-param fallback. This is broader
// than what's actually shown for a given season — the `resolveTab(...)` call further down still
// hides tabs with no data behind them — but `useTabState` needs a fixed list to validate against.
// Exported so `CombinedSeasonTabView`'s own `subTab` (shared between this component's regular and
// gauntlet instances) validates against the same list instead of a second, driftable copy.
export const SEASON_TABS: readonly Tab[] = ['leaderboard', 'stats', 'advanced', 'h2h', 'groups', 'schedule'];

// Stable empty-array fallbacks so `schedule`/`rounds` keep a consistent identity across
// renders when the season is the other kind — a fresh `[]` literal here would break the
// downstream `useMemo` dependency checks below.
const EMPTY_SCHEDULE: WeekWithMatches[] = [];
const EMPTY_ROUNDS: GauntletRound[] = [];
const EMPTY_BRACKET_SHAPE: BracketPod[] = [];

type SeasonTabViewProps = (RegularMode | GauntletMode) & {
  /** The season's pick/ban format (`seasonVetoFormat()`), which decides how each match's sides were
   *  chosen in the Maps & Sides tab. */
  vetoFormat: VetoFormat;
  leaderboard: LeaderboardRowWithId[];
  seasonStatus: string;
  currentPlayerId: number | null;
  subStyle?: boolean;
  h2hData: H2HData;
  tab?: Tab;
  onTabChange?: (t: Tab) => void;
  ehogRatings?: Record<number, number>;
  /** This season/kind's own id — used to lazily fetch `SeasonStatsView` (sabremetrics, per-match
   *  rounds/kills/weapon-class/economy breakdowns) itself the first time the Stats or Advanced
   *  Stats sub-tab is opened, via `GET /api/seasons/[id]/stats`. Only meaningful in uncontrolled
   *  mode — see `onStatsRetry`'s doc comment below. */
  seasonId?: number;
  /** The season hub's id (the regular season) — the season id in the week/round/group page links.
   *  Falls back to `seasonId`; only differs for the gauntlet tab, whose `seasonId` is the gauntlet's. */
  hubSeasonId?: number;
  /** Whether this season has at least one match with parsed sabremetrics — decides whether the
   *  Advanced Stats tab shows at all, independent of whether `statsData` has loaded yet. */
  hasAdvancedStats?: boolean;
  /**
   * The Stats/Advanced Stats sub-tabs' own data — two modes, mirroring `tab`/`onTabChange` above:
   *
   * - **Controlled** (`CombinedSeasonTabView`, which must cache this tier across top-tab switches
   *   the same way it already does the light view — this component gets unmounted/remounted on
   *   every switch, so its own local state can't survive that): pass `statsData`/`statsError` (the
   *   parent owns the fetch, keyed by top tab) and `onStatsRetry` (the parent's retry handler).
   * - **Uncontrolled** (`SeasonPage`'s direct, non-paired render, which never unmounts this
   *   component due to a tab switch): omit `statsData`/`statsError`/`onStatsRetry` and pass
   *   `seasonId` instead — this component fetches and caches `SeasonStatsView` itself.
   */
  statsData?: SeasonStatsView;
  statsError?: boolean;
  onStatsRetry?: () => void;
  /** Uncontrolled mode only: the content version the page rendered at (`getStatsVersion()`). When a
   *  refresh brings a new one, the fetched stats are dropped and refetched. */
  statsVersion?: string;
};

export default function SeasonTabView(props: SeasonTabViewProps) {
  const { leaderboard, seasonStatus, currentPlayerId, subStyle, h2hData, ehogRatings, seasonId, hasAdvancedStats } = props;
  const hasSab = !!hasAdvancedStats;
  const isGauntlet = props.kind === 'gauntlet';
  const schedule = props.kind === 'regular' ? props.schedule : EMPTY_SCHEDULE;
  // A live regular season's standings show who moved since last week (`rankChangesSinceLastWeek()`).
  const rankChanges = useMemo(
    () => (props.kind === 'regular' && seasonStatus === 'ACTIVE' ? rankChangesSinceLastWeek(schedule) : undefined),
    [props.kind, seasonStatus, schedule],
  );
  const rounds = props.kind === 'gauntlet' ? props.rounds : EMPTY_ROUNDS;
  const bracketShape = props.kind === 'gauntlet' ? props.bracketShape : EMPTY_BRACKET_SHAPE;
  const seasonStartDate = props.kind === 'regular' ? props.seasonStartDate : null;
  const seedNames = props.kind === 'gauntlet' ? props.seedNames : undefined;
  const mapPool = props.kind === 'regular' ? (props.mapPool ?? null) : null;
  const gauntletBracketShape = props.kind === 'regular' ? (props.gauntletBracketShape ?? EMPTY_BRACKET_SHAPE) : EMPTY_BRACKET_SHAPE;

  // The full set of rounds the Schedule tab should see — real, materialized rounds (`rounds`, from
  // getGauntletRounds()) plus an empty shell for any round_number bracketShape knows about but that
  // has no week/matches yet (e.g. an unscheduled final), so a round always exists to attach that
  // round's pending-pod placeholders to (#528) and GauntletRoundsList's final-round badge to. Distinct
  // from `rounds` itself, which stays untouched for any other purpose (Discord threads, event-sync,
  // ranking, …) — an empty shell round carries no real data of its own.
  const scheduleRounds = useMemo(() => {
    if (!isGauntlet) return rounds;
    const byNumber = new Map(rounds.map((r) => [r.round_number, r]));
    const missingRoundNumbers = new Set(bracketShape.map((p) => p.round_number).filter((n) => !byNumber.has(n)));
    for (const n of missingRoundNumbers) {
      byNumber.set(n, { round_number: n, matches: [], is_final_round: bracketShape.some((p) => p.round_number === n && p.is_final) });
    }
    return [...byNumber.values()].sort((a, b) => a.round_number - b.round_number);
  }, [isGauntlet, rounds, bracketShape]);

  // Ranks off the real, unpadded `rounds` (never `scheduleRounds`) — `finalRoundNumberOf(bracketShape)`
  // tells canonicalGauntletRankMap the bracket's true final round number directly, so it correctly
  // returns "not complete" when that round hasn't materialized yet without needing a placeholder round
  // to stand in for it.
  const gauntletRanking = useMemo(
    () => (isGauntlet ? canonicalGauntletRankMap(rounds, finalRoundNumberOf(bracketShape)) : undefined),
    [isGauntlet, rounds, bracketShape],
  );

  // Seed-placement row tinting for a regular season's own leaderboard — gold for a bye, red for a
  // seed that wouldn't fit the bracket. Never shown on a gauntlet's own leaderboard: that view gets
  // a podium once the gauntlet completes (`GauntletStandings`) and has nothing worth tinting rows
  // for before then.
  //
  // Sources, in preference order:
  //   1. A seeded bracket for the paired gauntlet (`gauntletBracketShape` slots holding players) —
  //      read directly off `gauntlet_pod_slots`, so it reflects reality whatever shape the bracket
  //      has. A seed-sourced slot in the final pod itself is a real bye — a seed placed directly into
  //      an intermediate round still has to play it, so that's not a bye. Preferred regardless of
  //      season status — a real bracket is never wrong to prefer over a guess.
  //   2. Otherwise, while this season is ACTIVE, a live "if the season ended today" projection from
  //      the *current standings*: over the gauntlet's stored, unseeded bracket when it has one
  //      (planned from its settings or locked in from the pod editor), else over the standard
  //      gauntlet (`projectGauntletSeeding`). `leaderboard` is already in canonical-sort order
  //      (`getSeasonLeaderboard` sorts it), which is the seeding order itself: index 0 = seed 1.
  const gauntletSeeding = useMemo<Map<number, SeedPlacement> | undefined>(() => {
    if (isGauntlet) return undefined;

    if (gauntletBracketShape.length > 0) {
      const byPlayer = seedPlacementsByPlayer(gauntletBracketShape);
      if (byPlayer.size > 0) return byPlayer;
    }

    if (seasonStatus !== 'ACTIVE') return undefined;
    const placementBySeed =
      gauntletBracketShape.length > 0
        ? seedPlacementsBySeed(gauntletBracketShape, leaderboard.length)
        : projectGauntletSeeding(leaderboard.length);
    if (!placementBySeed) return undefined;
    const byPlayer = new Map<number, SeedPlacement>();
    leaderboard.forEach((row, i) => {
      const placement = placementBySeed.get(i + 1);
      if (placement) byPlayer.set(row.player_id, placement);
    });
    return byPlayer;
  }, [isGauntlet, seasonStatus, leaderboard, gauntletBracketShape]);

  const defaultOpenSet = useMemo<Set<number>>(() => {
    if (isGauntlet) {
      const idx = scheduleRounds.findIndex((r) => r.matches.some((m) => !isPlayedScore(m.final_score)));
      if (idx !== -1) return new Set([scheduleRounds[idx].round_number]);
      if (scheduleRounds.length > 0) return new Set([scheduleRounds[scheduleRounds.length - 1].round_number]);
    } else {
      const idx = schedule.findIndex((w) => w.matches.some((m) => !isPlayedScore(m.final_score)));
      if (idx !== -1) return new Set([schedule[idx].id]);
      if (schedule.length > 0) return new Set([schedule[schedule.length - 1].id]);
    }
    return new Set();
  }, [isGauntlet, scheduleRounds, schedule]);

  const [localTab, setLocalTab] = useTabState(SEASON_TABS, 'leaderboard');
  const rawTab = props.tab ?? localTab;
  const setTab = props.onTabChange ?? setLocalTab;

  // A tab with nothing behind it (e.g. a gauntlet before any pod is seeded) is hidden rather than
  // shown with a "nothing here yet" message — mirrors the H2H empty check in `H2HSection`.
  // A regular season's leaderboard and stats both hide until its schedule has a played match:
  // getSeasonLeaderboard() merges in zero-stat placeholder rows for every rostered player regardless
  // of whether a match exists yet, so `leaderboard.length > 0` alone is true from roster size — any
  // rows before the first played match are leftover/placeholder, not real standings, for either tab.
  // A season auto-activates on schedule confirm (see activateSeasonBestEffort()), so `seasonStatus`
  // alone can't tell "just confirmed, nothing played" apart from "well underway" — hence the played
  // check rather than gating on UPCOMING.
  const notRealStandingsYet =
    !isGauntlet && !anyMatchPlayed(schedule.flatMap((w) => w.matches));
  const hasLeaderboard = leaderboard.length > 0 && !notRealStandingsYet;
  const hasStats = leaderboard.length > 0 && !notRealStandingsYet;
  const hasH2H = h2hData.players.length > 0 && (h2hData.duos.length > 0 || h2hData.rivals.length > 0);
  // Split from `hasSchedule` (regular season has no analog — a round-robin has no bracket to show).
  const hasGroups = isGauntlet && bracketShape.length > 0;
  const hasSchedule = isGauntlet ? scheduleRounds.length > 0 : schedule.length > 0;

  // "My games" is URL state too (`mine=1`, omitted when off) — not just for its own sake, but
  // because it changes what a shared `week`/`round` link *means*: those ids are drawn from the
  // "my games"-filtered week/round list while it's active (see `toggleMyGames` below), so a link
  // that carries the ids without also carrying `mine=1` would show a teammate a schedule with the
  // wrong weeks pre-expanded and no visible reason why.
  const [myGamesRaw] = useUrlState<'0' | '1'>('mine', '0');
  const myGamesOnly = myGamesRaw === '1';

  // Which weeks/rounds are expanded is itself URL state (issue #90's "the exact view can be easily
  // shared" ask) — `?week=<ids>` (regular season) or `?round=<ids>` (gauntlet), a comma-separated id
  // list, replacing (not pushing — expand/collapse shouldn't spam the back button) on every toggle.
  // Built on `useUrlState` rather than hand-rolled: its `parse` option both validates each id against
  // this season's actual weeks/rounds (dropping ones that don't exist) *and* signals "fall back to
  // `defaultOpenSet`" by returning `undefined` when every id in a non-empty override turns out
  // invalid (a stale or hand-edited link) — that's different from an explicit empty string, which
  // `useUrlState` passes through untouched as "the user collapsed everything, open nothing." Writing
  // a set that serializes to the same string as `defaultOpenSet` omits the param entirely, via
  // `useUrlState`'s own "writing the default removes the param" behavior — no separate comparison
  // needed here.
  const { searchParams } = useUrlStateContext();
  const setUrlParams = useSetUrlParams();
  const { initialPair: urlInitialPair, onPairChange: handleH2HPairChange } = useH2HPairUrlState(h2hData.players);

  const openParam = isGauntlet ? 'round' : 'week';
  const itemExists = (id: number) => (isGauntlet ? scheduleRounds.some((r) => r.round_number === id) : schedule.some((w) => w.id === id));

  const [rawOpen, setRawOpen] = useUrlState(openParam, serializeIdSet(defaultOpenSet), {
    parse: (raw) => {
      if (raw === '') return raw;
      const valid = serializeIdSet(new Set(idsFromRawOpen(raw).filter((id) => Number.isFinite(id) && itemExists(id))));
      return valid === '' ? undefined : valid;
    },
  });

  const openItems = useMemo<Set<number>>(() => new Set(idsFromRawOpen(rawOpen)), [rawOpen]);

  function writeOpenItems(next: Set<number>) {
    setRawOpen(serializeIdSet(next));
  }

  // Scrolls to the lowest explicitly-open id from a shared link, once on mount — not on every
  // `openItems` change, which would yank the page around on every expand/collapse click.
  // Re-validates the *raw* param itself rather than reading `rawOpen` (which is always a resolved
  // string — the default-open fallback included, once `useUrlState`'s `parse` rejects an all-invalid
  // override) — otherwise a stale/typo'd link like `?week=999` would still scroll to wherever the
  // default happened to land, an unsolicited jump on what's otherwise a plain page load. Pair
  // `week`/`round` with `tab=schedule` in a shared link so the Schedule tab is already showing when
  // this fires; this alone doesn't switch tabs.
  const [scrollTargetId] = useState<number | null>(() => {
    const raw = searchParams.get(openParam);
    if (raw == null || raw === '') return null;
    const ids = idsFromRawOpen(raw).filter((id) => Number.isFinite(id) && itemExists(id));
    return ids.length > 0 ? Math.min(...ids) : null;
  });

  useEffect(() => {
    if (scrollTargetId == null) return;
    const anchorId = isGauntlet ? roundAnchorId(scrollTargetId) : weekAnchorId(scrollTargetId);
    document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [scrollTargetId, isGauntlet]);

  const mySchedule = useMemo(
    () =>
      currentPlayerId
        ? schedule
            .map((w) => ({ ...w, matches: w.matches.filter((m) => playerInMatch(m, currentPlayerId)) }))
            .filter((w) => w.matches.length > 0)
        : schedule,
    [schedule, currentPlayerId],
  );

  const myRounds = useMemo(
    () =>
      currentPlayerId
        ? scheduleRounds
            .map((r) => ({ ...r, matches: r.matches.filter((m) => playerInMatch(m, currentPlayerId)) }))
            .filter(
              (r) =>
                r.matches.length > 0 ||
                // A round can also be "mine" through a pending pod that hasn't resolved who's in it
                // yet — dropping the round here (because none of its *real* matches involve me) would
                // hide that placeholder from GauntletRoundsList entirely, before it ever gets a
                // chance to show it (#528).
                bracketShape.some(
                  (p) => p.round_number === r.round_number && !p.materialized && podMightBeMine(p, currentPlayerId),
                ),
            )
        : scheduleRounds,
    [scheduleRounds, currentPlayerId, bracketShape],
  );

  const displaySchedule = myGamesOnly ? mySchedule : schedule;
  const displayRounds = myGamesOnly ? myRounds : scheduleRounds;
  const displayCount = isGauntlet ? displayRounds.length : displaySchedule.length;

  const allMatches = useMemo<MatchPickBanInput[]>(() => {
    if (isGauntlet) {
      return rounds.flatMap((r) => r.matches).map((m) => ({
        final_score: m.final_score,
        skins_pick: m.skins_pick,
        shirts_pick: m.shirts_pick,
        skins_starting_side: m.skins_starting_side,
        veto_format: props.vetoFormat,
        shirts_stats: m.shirts_stats,
        skins_stats: m.skins_stats,
      }));
    }
    return schedule.flatMap((w) => w.matches).map((m) => ({
      final_score: m.final_score,
      skins_pick: m.skins_pick,
      shirts_pick: m.shirts_pick,
      skins_starting_side: m.skins_starting_side,
      veto_format: props.vetoFormat,
      shirts_stats: m.shirts_stats,
      skins_stats: m.skins_stats,
      shirts_ban: m.shirts_ban,
      shirts_ban2: m.shirts_ban2,
      skins_ban1: m.skins_ban1,
      skins_ban2: m.skins_ban2,
      map_pool: mapPool,
    }));
  }, [isGauntlet, rounds, schedule, mapPool, props.vetoFormat]);

  const allOpen = isGauntlet
    ? displayRounds.length > 0 && displayRounds.every((r) => openItems.has(r.round_number))
    : displaySchedule.length > 0 && displaySchedule.every((w) => openItems.has(w.id));

  function toggleItem(id: number) {
    const next = new Set(openItems);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    writeOpenItems(next);
  }

  function toggleAll() {
    if (allOpen) {
      writeOpenItems(new Set());
    } else if (isGauntlet) {
      writeOpenItems(new Set(displayRounds.map((r) => r.round_number)));
    } else {
      writeOpenItems(new Set(displaySchedule.map((w) => w.id)));
    }
  }

  function toggleMyGames() {
    // Writes `mine` and the open-items param atomically (via `setUrlParams`, not the `useUrlState`
    // setter above) — two separate URL writes in one handler would clobber each other, since the
    // second call's `useSetUrlParams` snapshot doesn't see the first call's change until the next
    // render (see that hook's docstring on why it keeps a post-commit-synced ref).
    const next = !myGamesOnly;
    const nextOpen = next && currentPlayerId
      ? (isGauntlet ? new Set(myRounds.map((r) => r.round_number)) : new Set(mySchedule.map((w) => w.id)))
      : defaultOpenSet;
    const serializedOpen = serializeIdSet(nextOpen);
    setUrlParams({
      mine: next ? '1' : undefined,
      [openParam]: serializedOpen === serializeIdSet(defaultOpenSet) ? undefined : serializedOpen,
    });
  }

  const tabs: { key: Tab; label: string }[] = [
    ...(hasLeaderboard ? [{ key: 'leaderboard' as const, label: 'Leaderboard' }] : []),
    ...(hasStats ? [{ key: 'stats' as const, label: 'Stats' }] : []),
    ...(hasSab ? [{ key: 'advanced' as const, label: 'Advanced Stats' }] : []),
    ...(hasH2H ? [{ key: 'h2h' as const, label: 'H2H' }] : []),
    ...(hasGroups ? [{ key: 'groups' as const, label: 'Groups' }] : []),
    ...(hasSchedule ? [{ key: 'schedule' as const, label: 'Schedule' }] : []),
  ];
  // Falls back to the first surviving tab when the caller-controlled `tab` (shared between the
  // regular and gauntlet sub-views in `CombinedSeasonTabView`) points at one this side has hidden.
  const tab = resolveTab(rawTab, tabs);

  // The Stats and Advanced Stats sub-tabs share one lazy fetch (`SeasonStatsView`) — the most
  // expensive queries this app runs, so they're only fetched the first time either sub-tab is
  // actually opened, not on every page load regardless of which sub-tab (if any) gets used.
  // Controlled/uncontrolled, same split as `tab`/`onTabChange` above — see `onStatsRetry`'s own doc
  // comment on the props type for which mode each caller needs and why.
  const isStatsControlled = props.onStatsRetry != null;
  const [localStatsData, setLocalStatsData] = useState<SeasonStatsView | undefined>(undefined);
  const [localStatsLoading, setLocalStatsLoading] = useState(false);
  const [localStatsError, setLocalStatsError] = useState(false);
  // Bumped by the error state's "Retry" button to force the effect below to re-run — same reasoning
  // as `CombinedSeasonTabView`'s own top-tab fetch retry.
  const [localStatsRetryNonce, setLocalStatsRetryNonce] = useState(0);
  const [statsDataVersion, setStatsDataVersion] = useState(props.statsVersion);
  if (statsDataVersion !== props.statsVersion) {
    setStatsDataVersion(props.statsVersion);
    setLocalStatsData(undefined);
    setLocalStatsLoading(false);
  }

  const statsData = isStatsControlled ? props.statsData : localStatsData;
  const statsError = isStatsControlled ? !!props.statsError : localStatsError;
  const retryStats = isStatsControlled ? props.onStatsRetry! : () => setLocalStatsRetryNonce((n) => n + 1);

  // Only fetches in uncontrolled mode — a controlled caller owns the fetch itself (its own effect,
  // keyed the same way, mirrors this one server-side of the props boundary).
  useEffect(() => {
    if (isStatsControlled) return;
    if ((tab !== 'stats' && tab !== 'advanced') || localStatsData || localStatsLoading || seasonId == null) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocalStatsLoading(true);
    setLocalStatsError(false);
    fetch(`/api/seasons/${seasonId}/stats?kind=${props.kind}`)
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load');
        return res.json();
      })
      .then((data) => {
        if (!cancelled) setLocalStatsData(data);
      })
      .catch(() => {
        if (!cancelled) setLocalStatsError(true);
      })
      .finally(() => {
        if (!cancelled) setLocalStatsLoading(false);
      });
    return () => {
      cancelled = true;
      // A switch between 'stats' and 'advanced' before this fetch settles re-runs this effect (both
      // satisfy the guard above) — without resetting the flag here, the `!cancelled` checks above
      // would skip `setLocalStatsLoading(false)` on the in-flight fetch's own resolution, leaving
      // it stuck `true` and permanently short-circuiting the guard on every later run.
      setLocalStatsLoading(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isStatsControlled, tab, seasonId, props.kind, localStatsRetryNonce, props.statsVersion]);

  // Scrolls to the default-open week/round whenever the Schedule tab becomes active with no
  // explicit `week`/`round` override (that case already scrolls via `scrollTargetId` above) — without
  // this, switching to the tab expands the current week but leaves the page wherever it already was,
  // which can be well above it in a season with many played weeks.
  useEffect(() => {
    if (tab !== 'schedule' || scrollTargetId != null) return;
    const [firstDefault] = defaultOpenSet;
    if (firstDefault == null) return;
    const anchorId = isGauntlet ? roundAnchorId(firstDefault) : weekAnchorId(firstDefault);
    document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [tab, scrollTargetId, isGauntlet, defaultOpenSet]);

  const scheduleControls = tab === 'schedule' && (
    <>
      {currentPlayerId !== null && (
        <button
          onClick={toggleMyGames}
          className={`tracked text-[10px] font-semibold px-2 py-1 border transition-colors ${
            myGamesOnly
              ? 'text-[var(--color-text-primary)] border-[var(--color-border-secondary)] bg-[var(--color-bg-secondary)]'
              : 'text-[var(--color-text-secondary)] border-[var(--color-border-primary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-secondary)]'
          }`}
        >
          My games
        </button>
      )}
      {displayCount > 1 && (
        <button
          onClick={toggleAll}
          className="tracked text-[9px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors"
        >
          {allOpen ? 'Collapse all' : 'Expand all'}
        </button>
      )}
    </>
  );

  const tabBarButtons = tabs.map((t) => (
    <button
      key={t.key}
      role="tab"
      aria-selected={tab === t.key}
      onClick={() => setTab(t.key)}
      className={tabCls(tab === t.key, { compact: subStyle, accent: subStyle })}
    >
      {t.label}
    </button>
  ));

  const tabBar = (
    <TabBar bordered={!subStyle} className="mb-6" controls={scheduleControls || undefined}>
      {tabBarButtons}
    </TabBar>
  );

  return (
    <>
      {tabBar}

      {tab === 'leaderboard' && hasLeaderboard && (
        <>
          {isGauntlet && <GauntletStandings rankMap={gauntletRanking} leaderboard={leaderboard} />}
          <LeaderboardTable
            rows={leaderboard}
            showMedals={seasonStatus === 'ARCHIVED'}
            gauntletSeeding={gauntletSeeding}
            canonicalRanking={gauntletRanking}
            ehogRatings={ehogRatings}
            rankChanges={rankChanges}
          />
        </>
      )}

      {tab === 'groups' && hasGroups && (
        <GauntletBracketDiagram
          pods={bracketShape}
          currentPlayerId={currentPlayerId}
          rankMap={gauntletRanking}
          seedNames={seedNames}
        />
      )}

      {tab === 'schedule' && hasSchedule && (
        isGauntlet ? (
          <GauntletRoundsList
            displayRounds={displayRounds}
            allRounds={scheduleRounds}
            bracketShape={bracketShape}
            rankMap={gauntletRanking}
            seedNames={seedNames}
            hubSeasonId={props.hubSeasonId ?? seasonId}
            myGamesOnly={myGamesOnly}
            openRounds={openItems}
            onToggleRound={toggleItem}
            currentPlayerId={currentPlayerId}
          />
        ) : (
          <ScheduleList
            displaySchedule={displaySchedule}
            openWeeks={openItems}
            onToggleWeek={toggleItem}
            seasonStartDate={seasonStartDate}
            hubSeasonId={props.hubSeasonId ?? seasonId}
            currentPlayerId={currentPlayerId}
          />
        )
      )}

      {tab === 'stats' && hasStats && (
        statsData ? (
          <BasicStatsView rows={leaderboard} matches={allMatches} rounds={statsData.matchRounds} />
        ) : statsError ? (
          <TabLoadError label="stats" onRetry={retryStats} />
        ) : (
          <TabLoadingSkeleton />
        )
      )}

      {tab === 'advanced' && hasSab && (
        statsData ? (
          <SabremetricsLeaderboardView
            rows={statsData.sabremetrics}
            kills={statsData.matchKills}
            weaponClassStats={statsData.matchWeaponClassStats}
            economyRows={statsData.matchEconomyStats}
            hasEconomyData={statsData.matchEconomyStats.length > 0}
            matches={allMatches}
            rounds={statsData.matchRounds}
            hasSideData={allMatches.length > 0}
          />
        ) : statsError ? (
          <TabLoadError label="advanced stats" onRetry={retryStats} />
        ) : (
          <TabLoadingSkeleton />
        )
      )}

      {tab === 'h2h' && hasH2H && <H2HSection data={h2hData} initialPair={urlInitialPair} onPairChange={handleH2HPairChange} />}
    </>
  );
}
