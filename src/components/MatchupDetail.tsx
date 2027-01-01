'use client';

import Link from 'next/link';
import { PlayerLink } from './PlayerLink';
import type { DuoStats, H2HStats, H2HMapStat, MatchRosterPlayer } from '@/lib/queries';
import { FRIENDS_RATING_SUMMARY, RIVAL_RATING_SUMMARY } from '@/lib/h2h-ratings';
import { duoAvgKda, MIN_GAMES_FOR_PERFORMANCE, rivalEvenness, unevenRivalryNote, UPSETS_TITLE } from '@/lib/h2h';
import { formatSigned, rateGradientColor, signedColor, winRatePct } from '@/lib/util';
import { mapSlug, toSentenceCase } from '@/lib/maps';
import { useMapLookup } from './MapContext';
import PlayerAvatar from './PlayerAvatar';
import RatingCircle from './RatingCircle';
import { CompactTable, CompactTh, CompactTr, CompactTd, CompactNameTd } from './CompactTable';

export type H2HPlayer = { id: number; name: string; steam_avatar_url: string | null };

/** Placeholder card for a pair with no H2H history yet (Scouting Report) or no data for this
 *  match (a match's own H2H tab). */
export function EmptyPanel({ label }: { label: string }) {
  return (
    <div className="border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)] flex items-center justify-center p-8 min-h-[80px]">
      <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">{label}</span>
    </div>
  );
}

function StatCell({ label, children, color, title, dim = false }: { label: string; children: React.ReactNode; color?: string; title?: string; dim?: boolean }) {
  return (
    <div className={`border-l-2 border-[var(--color-border-primary)] pl-2.5${dim ? ' opacity-50' : ''}`} title={title}>
      <div className="tracked text-[8px] text-[var(--color-text-secondary)]">{label}</div>
      <div className="font-display text-[16px] font-bold mt-1" style={color ? { color } : undefined}>
        {children}
      </div>
    </div>
  );
}

function RecycleButton({ onClick, title }: { onClick: () => void; title: string }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="inline-flex items-center justify-center w-5 h-5 shrink-0 border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] text-[10px] leading-none text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-text-secondary)] transition-colors"
    >
      ↺
    </button>
  );
}

/**
 * A match's per-side roster (2 players — teammates in Wingman), styled after
 * MatchCard's TeamStatBlock (header row + K/A/D columns per player) so each
 * player reads as its own roster row with its own stats. `bold` marks which
 * rows draw at full weight — the player(s) this card is centered on — with
 * the rest reading as supporting context.
 */
function MatchRosterColumn({
  roster,
  bold,
  color,
  align = 'left',
}: {
  roster: MatchRosterPlayer[];
  bold: (playerId: number) => boolean;
  color: string;
  align?: 'left' | 'right';
}) {
  // K/A/D stay in that left-to-right order on both sides — only the name's
  // position flips — so the columns still line up under a single "K A D"
  // header regardless of which side is mirrored.
  const kad = (values: [React.ReactNode, React.ReactNode, React.ReactNode], cls: string) =>
    values.map((v, i) => (
      <span key={i} className={cls}>{v}</span>
    ));
  const headerCls = 'w-[18px] text-center tracked text-[7px] text-[var(--color-text-secondary)]';
  const statCls = 'w-[18px] text-center font-mono text-[10px] tabular-nums';
  const name = (p: MatchRosterPlayer) => (
    <span
      className={`flex-1 min-w-0 truncate font-display text-[11px] ${bold(p.player_id) ? 'font-bold' : 'opacity-60'} ${align === 'right' ? 'text-right' : ''}`}
      style={{ color }}
    >
      {p.player_name}
    </span>
  );

  const spacer = <span className="flex-1" />;

  return (
    <div className="flex-1 min-w-0 px-2 py-1">
      <div className="flex items-center gap-1">
        {align === 'left' && spacer}
        {kad(['K', 'A', 'D'], headerCls)}
        {align === 'right' && spacer}
      </div>
      {roster.map((p) => (
        <div key={p.player_id} className="flex items-center gap-1">
          {align === 'left' && name(p)}
          {kad([p.kills, p.assists, p.deaths], statCls)}
          {align === 'right' && name(p)}
        </div>
      ))}
    </div>
  );
}

/** Compact "S{season}[G] W/R{week} M{match}" reference label for a match-history row; just "M{match}"
 *  for a match with no week (a scrim match). */
function matchRefLabel(seasonNumber: number | null, isGauntlet: boolean, weekNumber: number, matchNumber: number): string {
  if (weekNumber === 0) return `M${matchNumber}`;
  const sLabel = seasonNumber != null ? `S${seasonNumber}${isGauntlet ? 'G' : ''}` : null;
  const wLabel = `${isGauntlet ? 'R' : 'W'}${weekNumber}·M${matchNumber}`;
  return sLabel ? `${sLabel}·${wLabel}` : wLabel;
}

/** Veto context for a match's map — see "Veto" in docs/glossary.md. `null` for gauntlet matches (no veto data). */
function vetoTitle(pickedBy: 'SHIRTS' | 'SKINS' | null, startingSide: 'CT' | 'T' | null): string | undefined {
  const parts: string[] = [];
  if (pickedBy) parts.push(`${pickedBy === 'SHIRTS' ? 'Shirts' : 'Skins'} pick`);
  if (startingSide) parts.push(`Skins started ${startingSide}`);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * A match-history entry, stacked over two lines: a meta line (match ref,
 * full map name, score) and a detail line for per-side content (teammates,
 * K/A/D, etc). Stacking gives the map name and detail content room to
 * breathe at the card's normal width.
 */
function MatchHistoryRow({
  matchId,
  matchLabel,
  labelColor = 'var(--color-text-secondary)',
  map,
  mapColor = 'var(--color-ct)',
  mapTitle,
  scoreLabel,
  scoreColor,
  rightContent,
}: {
  matchId: number;
  matchLabel: string;
  labelColor?: string;
  map: string | null;
  mapColor?: string;
  mapTitle?: string;
  scoreLabel: string | null;
  scoreColor?: string;
  rightContent: React.ReactNode;
}) {
  const score = scoreLabel ? (
    <span className="display-numeral text-[13px] whitespace-nowrap" style={{ color: scoreColor }}>{scoreLabel}</span>
  ) : (
    <span className="tracked text-[8px] text-[var(--color-accent-amber-fg)] whitespace-nowrap">TBD</span>
  );

  return (
    <Link
      href={`/matches/${matchId}`}
      className="lift-row flex flex-col gap-1.5 py-2.5 px-1.5 -mx-1.5 border-b border-[var(--color-border-tertiary)] last:border-b-0 transition-colors"
    >
      <div className="flex items-center gap-2">
        <span className="font-mono text-[10px] shrink-0" style={{ color: labelColor }}>{matchLabel}</span>
        <span title={mapTitle} className="font-mono text-[11px] flex-1 min-w-0 truncate capitalize" style={{ color: mapColor }}>
          {map ?? '—'}
        </span>
        {score}
      </div>
      <div className="flex items-center gap-1.5">{rightContent}</div>
    </Link>
  );
}

/**
 * Per-pair, per-map record — aggregated straight from `computeH2H`'s match
 * history (`duo.mapBreakdown`/`rival.mapBreakdown`), not from either player's
 * individual career map stats. Pass `aLabel`/`bLabel` for rivals, where ADR
 * splits per player; omit them for duos, where ADR is already combined.
 */
function MapIntelTable({ rows, aLabel, bLabel }: { rows: H2HMapStat[]; aLabel?: string; bLabel?: string }) {
  if (rows.length === 0) return null;
  return (
    <div className="mt-3.5 pt-2.5 border-t border-[var(--color-border-primary)]">
      <div className="tracked text-[8px] text-[var(--color-text-secondary)] mb-1.5">Map Intel</div>
      <div className="overflow-x-auto">
        <CompactTable>
          <thead>
            <tr>
              <CompactTh>Map</CompactTh>
              <CompactTh align="right">Games</CompactTh>
              <CompactTh align="right">W-L</CompactTh>
              <CompactTh align="right">Rounds</CompactTh>
              {aLabel ? (
                <>
                  <CompactTh align="right" title={aLabel}>ADR·A</CompactTh>
                  <CompactTh align="right" title={bLabel}>ADR·B</CompactTh>
                </>
              ) : (
                <CompactTh align="right">ADR</CompactTh>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <CompactTr key={r.map}>
                <CompactNameTd href={`/maps/${mapSlug(r.map)}`}>{toSentenceCase(r.map)}</CompactNameTd>
                <CompactTd>{r.games}</CompactTd>
                <CompactTd>{r.wins}–{r.losses}</CompactTd>
                <CompactTd>{r.roundsWon}–{r.roundsPlayed - r.roundsWon}</CompactTd>
                {aLabel ? (
                  <>
                    <CompactTd>{r.aAdr.toFixed(1)}</CompactTd>
                    <CompactTd>{r.bAdr.toFixed(1)}</CompactTd>
                  </>
                ) : (
                  <CompactTd>{r.aAdr.toFixed(1)}</CompactTd>
                )}
              </CompactTr>
            ))}
          </tbody>
        </CompactTable>
      </div>
    </div>
  );
}

export function DuoDetail({
  duo,
  players,
  onFlip,
  minimal,
  headerLabel,
  headerColor,
  statsHref,
  friendshipRating,
  ratingBreakdown,
}: {
  duo: DuoStats;
  players: Map<number, H2HPlayer>;
  onFlip?: () => void;
  minimal?: boolean;
  headerLabel?: string;
  headerColor?: string;
  statsHref?: string;
  friendshipRating?: number;
  ratingBreakdown?: string;
}) {
  const maps = useMapLookup();
  const a = players.get(duo.playerA);
  const b = players.get(duo.playerB);
  if (!a || !b) return null;

  const circleValue = friendshipRating ?? winRatePct(duo.wins, duo.gamesPlayed);
  const mapImg = duo.bestMap ? (maps[mapSlug(duo.bestMap)]?.image_url ?? null) : null;

  const hero = (
    <>
      <RatingCircle value={circleValue} colorStart="white" colorEnd="var(--color-accent-green-fill)" size="lg" title={ratingBreakdown ?? FRIENDS_RATING_SUMMARY} />
      <div className="flex-1 min-w-0">
        <div className="flex items-center">
          <PlayerAvatar name={a.name} imageUrl={a.steam_avatar_url} size="md" />
          <div className="-ml-2.5">
            <PlayerAvatar name={b.name} imageUrl={b.steam_avatar_url} size="md" />
          </div>
          <span className="font-display font-bold text-[17px] ml-2.5 truncate">{a.name} &amp; {b.name}</span>
        </div>
        <div
          className={`font-mono text-[10px] mt-1 truncate ${duo.bestMap ? '' : 'invisible'}`}
          style={{ textShadow: '0 1px 4px rgba(0,0,0,0.8)', color: 'rgba(255,255,255,0.7)' }}
        >
          Best on{' '}
          {duo.bestMap ? (
            <Link
              href={`/maps/${mapSlug(duo.bestMap)}`}
              className="capitalize hover:underline relative z-[2]"
              style={{ color: 'var(--color-ct)' }}
            >
              {toSentenceCase(duo.bestMap)}
            </Link>
          ) : '—'}
        </div>
      </div>
    </>
  );

  return (
    <div className={`border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)]${minimal && statsHref ? ' relative cursor-pointer lift-card' : ''}`}>
      {minimal && statsHref && <Link href={statsHref} className="absolute inset-0 z-[1]" aria-label="View in H2H statistics" />}
      <div className="px-5 py-2.5 border-b border-[var(--color-border-tertiary)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {onFlip && <RecycleButton onClick={onFlip} title="View this pair as rivals" />}
          <span
            className="tracked text-[12px]"
            style={{ color: headerColor ?? 'var(--color-accent-green-fg)' }}
          >
            {headerLabel ?? 'Friend'}
          </span>
        </div>
      </div>
      <div className="p-4">
        <div
          className={`relative overflow-hidden border border-[var(--color-border-primary)] no-hover-ring ${mapImg ? 'map-card-bg' : ''}`}
          style={mapImg ? { ['--map-img' as string]: `url("${mapImg}")` } : undefined}
        >
          {mapImg && (
            <div
              className="absolute inset-0 z-[1]"
              style={{ background: 'radial-gradient(circle at 50% 40%, rgba(10,13,18,0.35), rgba(8,11,16,0.85))' }}
            />
          )}
          <div className="relative z-[2] flex items-center gap-3.5 px-3.5 py-4">{hero}</div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 mt-4">
          <StatCell label="Record" color={duo.wins >= duo.losses ? 'var(--color-accent-green-fg)' : 'var(--color-accent-red-fg)'}>
            {duo.wins}–{duo.losses}
          </StatCell>
          <StatCell label="Rounds" color={rateGradientColor(winRatePct(duo.roundsWon, duo.roundsPlayed))}>
            {duo.roundsWon}–{duo.roundsPlayed - duo.roundsWon}
          </StatCell>
          <StatCell label="Comb. ADR" title={`${a.name}: ${duo.aStats.adr.toFixed(1)}\n${b.name}: ${duo.bStats.adr.toFixed(1)}`}>
            {duo.combinedAdr.toFixed(1)}
          </StatCell>
        </div>

        <div className="grid grid-cols-3 gap-2.5 mt-2.5">
          <StatCell label="Comb. Kills"   title={`${a.name}: ${duo.aStats.kills}\n${b.name}: ${duo.bStats.kills}`}>{duo.combinedKills}</StatCell>
          <StatCell label="Comb. Assists" title={`${a.name}: ${duo.aStats.assists}\n${b.name}: ${duo.bStats.assists}`}>{duo.combinedAssists}</StatCell>
          <StatCell label="Comb. Deaths"  title={`${a.name}: ${duo.aStats.deaths}\n${b.name}: ${duo.bStats.deaths}`}>{duo.combinedDeaths}</StatCell>
        </div>

        <div className="grid grid-cols-3 gap-2.5 mt-2.5">
          <StatCell
            label="vs Odds"
            dim={duo.gamesPlayed < MIN_GAMES_FOR_PERFORMANCE}
            color={signedColor(duo.winsAboveExpected, 1)}
            title={`Won ${duo.wins} of ${duo.gamesPlayed}: ${formatSigned(duo.winsAboveExpected, 1)} wins against what the pre-match odds predicted`}
          >
            {formatSigned(duo.winsAboveExpected, 1)}
          </StatCell>
          <StatCell
            label="ADR lift"
            dim={duo.gamesPlayed < MIN_GAMES_FOR_PERFORMANCE}
            color={signedColor(duo.adrLift * 100, 0)}
            title="Both players' ADR together against their own ADR in every other game, averaged"
          >
            {formatSigned(duo.adrLift * 100, 0)}%
          </StatCell>
          <StatCell label="KDA" title="Average of the two players' KDA, (kills + assists) / deaths, together">{duoAvgKda(duo).toFixed(2)}</StatCell>
        </div>

        {!minimal && <MapIntelTable rows={duo.mapBreakdown} />}

        {!minimal && duo.matches.length > 0 && (
          <div className="mt-3.5 pt-2.5 border-t border-[var(--color-border-primary)]">
            {duo.matches.map((m) => {
              const scoreLabel = m.score ? `${m.score.duo}–${m.score.opponents}` : null;
              const resultColor = m.won ? 'var(--color-accent-green-fg)' : 'var(--color-accent-red-fg)';
              return (
                <MatchHistoryRow
                  key={m.matchId}
                  matchId={m.matchId}
                  matchLabel={matchRefLabel(m.seasonNumber, m.isGauntlet, m.weekNumber, m.matchNumber)}
                  labelColor="var(--color-text-primary)"
                  map={m.map}
                  mapColor="var(--color-text-primary)"
                  mapTitle={vetoTitle(m.pickedBy, m.startingSide)}
                  scoreLabel={scoreLabel}
                  scoreColor={resultColor}
                  rightContent={
                    <div className="w-full flex items-stretch divide-x divide-[var(--color-border-tertiary)] border border-[var(--color-border-tertiary)]">
                      <MatchRosterColumn roster={m.team} bold={() => true} color="var(--color-accent-green-fg)" />
                      <MatchRosterColumn roster={m.opponents} bold={() => false} color="var(--color-text-primary)" align="right" />
                    </div>
                  }
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function kdr(stats: H2HStats['aStats']): number {
  return stats.deaths > 0 ? stats.kills / stats.deaths : stats.kills;
}

export function RivalDetail({
  rival,
  players,
  onFlip,
  minimal,
  statsHref,
  rivalryRating,
  ratingBreakdown,
}: {
  rival: H2HStats;
  players: Map<number, H2HPlayer>;
  onFlip?: () => void;
  minimal?: boolean;
  statsHref?: string;
  rivalryRating?: number;
  ratingBreakdown?: string;
}) {
  const maps = useMapLookup();
  const a = players.get(rival.playerA);
  const b = players.get(rival.playerB);
  if (!a || !b) return null;

  const total = rival.aWins + rival.bWins || 1;
  const mapImg = rival.lastMap ? (maps[mapSlug(rival.lastMap)]?.image_url ?? null) : null;

  const circleValue = rivalryRating ?? 50;
  const rivalCircle = (
    <RatingCircle
      value={circleValue}
      colorStart="black"
      colorEnd="var(--color-accent-red-fg)"
      size="lg"
      title={ratingBreakdown ?? RIVAL_RATING_SUMMARY}
      dimmedReason={rivalryRating != null ? unevenRivalryNote(rival) : undefined}
    />
  );

  const scoreBars = (
    <div className="flex h-8 overflow-hidden">
      <div className="flex items-center justify-center" style={{ width: `${(rival.aWins / total) * 100}%`, background: 'var(--color-t)' }}>
        {rival.aWins > 0 && (
          <span className="display-numeral text-[20px] font-black text-white" style={{ textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>
            {rival.aWins}
          </span>
        )}
      </div>
      <div className="flex items-center justify-center flex-1" style={{ background: 'var(--color-ct)' }}>
        {rival.bWins > 0 && (
          <span className="display-numeral text-[20px] font-black text-white" style={{ textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>
            {rival.bWins}
          </span>
        )}
      </div>
    </div>
  );

  const nameStyle = (color: string): React.CSSProperties => ({ color, WebkitTextStroke: '1px black', paintOrder: 'stroke fill' });
  const smCol = 'w-[24px] text-right font-mono text-[11px] tabular-nums shrink-0';
  const lgCol = 'w-[32px] text-right font-mono text-[11px] tabular-nums shrink-0';
  const smHdr = 'w-[24px] text-right tracked text-[8px] text-[var(--color-text-secondary)] shrink-0';
  const lgHdr = 'w-[32px] text-right tracked text-[8px] text-[var(--color-text-secondary)] shrink-0';
  // ADR is the widest figure here, at up to three digits and two decimals
  const adrCol = 'w-[42px] text-right font-mono text-[11px] tabular-nums shrink-0';
  const adrHdr = 'w-[42px] text-right tracked text-[8px] text-[var(--color-text-secondary)] shrink-0';

  const statsTable = (
    <div className="border-t border-[var(--color-border-primary)] pt-1">
      <div className="flex items-center gap-2 py-1">
        <span className="flex-1" />
        <span className={smHdr}>K</span>
        <span className={smHdr}>A</span>
        <span className={smHdr}>D</span>
        <span className={adrHdr}>ADR</span>
        <span className={lgHdr}>KDR</span>
        <span className={lgHdr}>RWR%</span>
      </div>
      {([
        { player: a, stats: rival.aStats, color: 'var(--color-t)' },
        { player: b, stats: rival.bStats, color: 'var(--color-ct)' },
      ] as const).map(({ player, stats, color }) => (
        <PlayerLink key={player.id} playerId={player.id} className="lift-row relative z-[2] flex items-center gap-2 py-1.5 border-t border-[var(--color-border-tertiary)]">
          <span className="ml-2 shrink-0"><PlayerAvatar name={player.name} imageUrl={player.steam_avatar_url} size="sm" /></span>
          <span className="flex-1 font-display font-semibold text-[12px] truncate" style={{ color }}>{player.name}</span>
          <span className={smCol}>{stats.kills}</span>
          <span className={smCol}>{stats.assists}</span>
          <span className={smCol}>{stats.deaths}</span>
          <span className={adrCol}>{stats.adr.toFixed(2)}</span>
          <span className={lgCol}>{kdr(stats).toFixed(2)}</span>
          <span className={lgCol}>{stats.rwr.toFixed(1)}%</span>
        </PlayerLink>
      ))}
    </div>
  );

  if (minimal) {
    return (
      <div className={`border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)]${statsHref ? ' relative cursor-pointer lift-card' : ''}`}>
        {statsHref && <Link href={statsHref} className="absolute inset-0 z-[1]" aria-label="View in H2H statistics" />}
        <div className="px-4 pt-3.5 pb-1">
          <div className="flex items-center gap-3 mb-2">
            <span className="flex-1 font-display font-bold text-[13px] truncate" style={nameStyle('var(--color-t)')}>{a.name}</span>
            {rivalCircle}
            <span className="flex-1 font-display font-bold text-[13px] truncate text-right" style={nameStyle('var(--color-ct)')}>{b.name}</span>
          </div>
          <div className="mb-3">{scoreBars}</div>
          {statsTable}
        </div>
      </div>
    );
  }

  return (
    <div className="border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)]">
      <div className="px-5 py-2.5 border-b border-[var(--color-border-tertiary)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {onFlip && <RecycleButton onClick={onFlip} title="View this pair as friends" />}
          <span className="tracked text-[12px] text-[var(--color-t)]">Rival</span>
        </div>
      </div>
      <div className="p-4">
        <div
          className={`relative overflow-hidden border border-[var(--color-border-primary)] no-hover-ring ${mapImg ? 'map-card-bg' : ''}`}
          style={mapImg ? { ['--map-img' as string]: `url("${mapImg}")` } : undefined}
        >
          {mapImg && (
            <div className="absolute inset-0 z-[1]" style={{ background: 'radial-gradient(circle at 50% 40%, rgba(10,13,18,0.35), rgba(8,11,16,0.85))' }} />
          )}
          <div className="relative z-[2] flex items-center gap-3 px-3.5 py-4">
            <span className="flex-1 font-display font-bold text-[14px] truncate" style={nameStyle('var(--color-t)')}>{a.name}</span>
            {rivalCircle}
            <span className="flex-1 font-display font-bold text-[14px] truncate text-right" style={nameStyle('var(--color-ct)')}>{b.name}</span>
          </div>
          <div className="relative z-[2]">{scoreBars}</div>
        </div>

        <div className="mt-3.5">{statsTable}</div>

        <div className="grid grid-cols-2 gap-2.5 mt-3.5">
          <StatCell label="Upsets" title={`${UPSETS_TITLE}: ${a.name} ${rival.aUpsetWins}, ${b.name} ${rival.bUpsetWins}`}>
            {rival.aUpsetWins}–{rival.bUpsetWins}
          </StatCell>
          <StatCell label="Evenness" title="1 minus the win difference over meetings; the rating is scaled by its square">
            {Math.round(rivalEvenness(rival) * 100)}%
          </StatCell>
        </div>

        <MapIntelTable rows={rival.mapBreakdown} aLabel={a.name} bLabel={b.name} />

        {rival.meetings > 0 && (
          <div className="mt-3.5 pt-2.5 border-t border-[var(--color-border-primary)]">
            {rival.matches.map((m) => {
              const scoreLabel = m.score ? `${m.score.a}–${m.score.b}` : null;
              const scoreColor = m.aWon == null ? undefined : m.aWon ? 'var(--color-t)' : 'var(--color-ct)';
              return (
                <MatchHistoryRow
                  key={m.matchId}
                  matchId={m.matchId}
                  matchLabel={matchRefLabel(m.seasonNumber, m.isGauntlet, m.weekNumber, m.matchNumber)}
                  labelColor="var(--color-text-primary)"
                  map={m.map}
                  mapColor="var(--color-text-primary)"
                  mapTitle={vetoTitle(m.pickedBy, m.startingSide)}
                  scoreLabel={scoreLabel}
                  scoreColor={scoreColor}
                  rightContent={
                    <div className="w-full flex items-stretch divide-x divide-[var(--color-border-tertiary)] border border-[var(--color-border-tertiary)]">
                      <MatchRosterColumn roster={m.aTeam} bold={(id) => id === rival.playerA} color="var(--color-t)" />
                      <MatchRosterColumn roster={m.bTeam} bold={(id) => id === rival.playerB} color="var(--color-ct)" align="right" />
                    </div>
                  }
                />
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
