'use client';

import { useCallback, useMemo } from 'react';
import { extractSeasonNumber, includesSeasonKind, seasonSelectionPredicate, seasonTitle, seasonsInScope, type FilterSeason } from '@/lib/util';
import { SEASON_ID_ALIASES } from '@/lib/season-id-aliases';
import { useUrlState } from './useUrlState';

// ─── Checkbox ────────────────────────────────────────────────────────────────

export function Checkbox({
  checked,
  onToggle,
  label,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 cursor-pointer select-none group">
      <span
        role="checkbox"
        aria-checked={checked}
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onToggle(); }
        }}
        className={[
          'w-4 h-4 border flex-shrink-0 flex items-center justify-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-primary)]',
          checked
            ? 'border-[var(--color-text-primary)] bg-[var(--color-text-primary)]'
            : 'border-[var(--color-border-primary)] bg-[var(--color-bg-primary)]',
        ].join(' ')}
      >
        {checked && (
          <svg width="10" height="8" viewBox="0 0 10 8" fill="none">
            <path
              d="M1 4L3.5 6.5L9 1"
              stroke="var(--color-bg-primary)"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </span>
      <span
        onClick={onToggle}
        className="tracked text-[11px] font-semibold text-[var(--color-text-secondary)] group-hover:text-[var(--color-text-primary)] transition-colors"
      >
        {label}
      </span>
    </label>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

const NO_SEASONS: FilterSeason[] = [];

/** The season a `season` URL value names: an aliased id (`SEASON_ID_ALIASES`) reads as its season
 *  unless one of `seasons` has that id itself. */
function resolveSeasonId(id: number, seasons: { id: number }[]): number {
  return seasons.some((s) => s.id === id) ? id : (SEASON_ID_ALIASES[id] ?? id);
}

export interface SeasonFilterState {
  includeRegular: boolean;
  includeGauntlet: boolean;
  /** `includesSeasonKind()` bound to this filter's include flags. */
  includesKind: (isGauntlet: boolean) => boolean;
  /** `seasonSelectionPredicate()` bound to this filter: whether a row of `seasonId` is in the
   *  current selection and include flags. */
  inSelection: (seasonId: number, isGauntlet: boolean) => boolean;
  selectedSeason: number | 'all';
  /** The selected season's number (`extractSeasonNumber()`); `null` for `'all'` or a season without
   *  one — for data keyed by number rather than id. */
  selectedSeasonNumber: number | null;
  toggleRegular: () => void;
  toggleGauntlet: () => void;
  setSelectedSeason: (s: number | 'all') => void;
}

/**
 * URL-backed season filter — `reg`/`gnt` (`'0'` = off, omitted = on, the default) and `season`
 * (`'all'`, omitted, or a season id). Shared by every view that filters by season
 * (`CareerStatsView`, `PlayerView`, `MapDetailView`, `MapIndexView`), so `reg`/`gnt` are URL-backed
 * for all of them through this one hook rather than a separate migration per view.
 *
 * `seasons` — a caller's season list (unfiltered by `reg`/`gnt`), memoized by the caller. When given,
 * `selectedSeason` also clamps to `'all'` on every read whenever the raw URL value doesn't name an id
 * currently `seasonsInScope()` of this hook's own `includeRegular`/`includeGauntlet` flags — a pure
 * derive-at-read fallback, the same shape as `resolveTab()` (`useTabState.ts`). Toggling `reg`/`gnt`
 * needs no special-casing of `season`: the very next render's include-flags already reflect the
 * toggle, so a selection that's no longer in scope self-corrects with no effect and no second
 * navigation.
 */
export function useSeasonFilter(options?: { seasons?: FilterSeason[] }): SeasonFilterState {
  const [regRaw, setRegRaw] = useUrlState<'0' | '1'>('reg', '1');
  const [gntRaw, setGntRaw] = useUrlState<'0' | '1'>('gnt', '1');
  const [seasonRaw, setSeasonRaw] = useUrlState('season', 'all', {
    parse: (raw) => (raw === 'all' || /^\d+$/.test(raw) ? raw : undefined),
  });

  const includeRegular = regRaw !== '0';
  const includeGauntlet = gntRaw !== '0';
  const seasons = options?.seasons ?? NO_SEASONS;
  const rawSelectedSeason: number | 'all' =
    seasonRaw === 'all' ? 'all' : resolveSeasonId(Number(seasonRaw), seasons);
  const includesKind = useCallback(
    (isGauntlet: boolean) => includesSeasonKind(isGauntlet, includeRegular, includeGauntlet),
    [includeRegular, includeGauntlet],
  );

  const hasValidityInput = options?.seasons !== undefined;
  const inScope = seasonsInScope(seasons, includeRegular, includeGauntlet);
  const selectedSeason: number | 'all' =
    hasValidityInput && rawSelectedSeason !== 'all' && !inScope.some((s) => s.id === rawSelectedSeason)
      ? 'all'
      : rawSelectedSeason;

  const inSelection = useMemo(
    () => seasonSelectionPredicate(selectedSeason, includeRegular, includeGauntlet),
    [selectedSeason, includeRegular, includeGauntlet],
  );
  const selectedSeasonNumber = useMemo(() => {
    if (selectedSeason === 'all') return null;
    const season = seasons.find((s) => s.id === selectedSeason);
    return season ? extractSeasonNumber(season.name) : null;
  }, [selectedSeason, seasons]);

  function toggleRegular() {
    if (includeRegular && !includeGauntlet) return;
    setRegRaw(includeRegular ? '0' : '1');
  }

  function toggleGauntlet() {
    if (includeGauntlet && !includeRegular) return;
    setGntRaw(includeGauntlet ? '0' : '1');
  }

  function setSelectedSeason(s: number | 'all') {
    setSeasonRaw(s === 'all' ? 'all' : String(s));
  }

  return { includeRegular, includeGauntlet, includesKind, inSelection, selectedSeason, selectedSeasonNumber, toggleRegular, toggleGauntlet, setSelectedSeason };
}

// ─── Component ────────────────────────────────────────────────────────────────

export function SeasonFilter({
  filter,
  seasons,
  onSeasonChange,
  showRegular = true,
  showGauntlet = true,
  className = 'flex items-center gap-5',
}: {
  filter: Pick<SeasonFilterState, 'includeRegular' | 'includeGauntlet' | 'toggleRegular' | 'toggleGauntlet' | 'selectedSeason'>;
  seasons?: FilterSeason[];
  onSeasonChange?: (s: number | 'all') => void;
  showRegular?: boolean;
  showGauntlet?: boolean;
  className?: string;
}) {
  const { includeRegular, includeGauntlet, toggleRegular, toggleGauntlet, selectedSeason } = filter;

  const visibleSeasons = useMemo(
    () => seasons && seasonsInScope(seasons, includeRegular, includeGauntlet),
    [seasons, includeRegular, includeGauntlet],
  );

  return (
    <div className={className}>
      {showRegular && <Checkbox checked={includeRegular} onToggle={toggleRegular} label="Regular Season" />}
      {showGauntlet && <Checkbox checked={includeGauntlet} onToggle={toggleGauntlet} label="Gauntlet" />}
      {visibleSeasons && visibleSeasons.length > 1 && onSeasonChange && (
        <select
          value={selectedSeason === 'all' ? 'all' : String(selectedSeason)}
          onChange={(e) => onSeasonChange(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          className="tracked text-[11px] font-semibold border border-[var(--color-border-primary)] px-2.5 py-1 bg-[var(--color-bg-primary)] text-[var(--color-text-primary)] cursor-pointer hover:bg-[var(--color-bg-secondary)] transition-colors"
        >
          <option value="all">All seasons</option>
          {visibleSeasons.map((s) => (
            <option key={s.id} value={s.id}>{seasonTitle(s.name)}</option>
          ))}
        </select>
      )}
    </div>
  );
}

// ─── Career-vocabulary variant ─────────────────────────────────────────────────

/**
 * `SeasonFilter`'s checkboxes plus a season `<select>` labeled "Career" (not "All seasons") for the
 * aggregate option, for the two views (`PlayerView`, `CareerStatsView`) that use "Career" as their
 * own vocabulary for `useSeasonFilter`'s `'all'`. `MapDetailView` doesn't need this variant — it uses
 * `SeasonFilter`'s own built-in `seasons`/`onSeasonChange` dropdown directly, and "All seasons" is the
 * right copy there.
 */
export function CareerSeasonControls({
  includeRegular,
  includeGauntlet,
  toggleRegular,
  toggleGauntlet,
  seasons,
  selectedSeason,
  setSelectedSeason,
}: {
  includeRegular: boolean;
  includeGauntlet: boolean;
  toggleRegular: () => void;
  toggleGauntlet: () => void;
  seasons: FilterSeason[];
  selectedSeason: number | 'all';
  setSelectedSeason: (s: number | 'all') => void;
}) {
  const activeSeasons = useMemo(
    () => seasonsInScope(seasons, includeRegular, includeGauntlet),
    [seasons, includeRegular, includeGauntlet],
  );

  return (
    <>
      <SeasonFilter
        filter={{ includeRegular, includeGauntlet, toggleRegular, toggleGauntlet, selectedSeason: 'all' }}
        showRegular={seasons.some((s) => s.hasRegular)}
        showGauntlet={seasons.some((s) => s.hasGauntlet)}
      />
      <select
        value={String(selectedSeason)}
        onChange={(e) => {
          const v = e.target.value;
          setSelectedSeason(v === 'all' ? 'all' : Number(v));
        }}
        className="tracked text-[11px] font-semibold border border-[var(--color-border-primary)] px-2.5 py-1 bg-[var(--color-bg-primary)] text-[var(--color-text-primary)] cursor-pointer hover:bg-[var(--color-bg-secondary)] transition-colors"
      >
        <option value="all">Career</option>
        {activeSeasons.map((s) => (
          <option key={s.id} value={s.id}>
            {seasonTitle(s.name)}
          </option>
        ))}
      </select>
    </>
  );
}
