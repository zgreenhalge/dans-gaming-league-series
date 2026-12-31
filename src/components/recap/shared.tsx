// The pieces `SeasonRecapPanel` composes. Each renders what it is handed.

import { Fragment } from 'react';
import Link from 'next/link';
import type {
  RecapLeader,
  RecapPlayer,
  RecapEvent,
  RecapGroup,
  RecapStory,
  RecapTable,
  RecapText,
  SeasonRecapView,
  SuperlativeResult,
} from '@/lib/queries';
import { extractSeasonNumber, formatStat, seasonTitle, winRatePct } from '@/lib/util';
import { toSentenceCase } from '@/lib/maps';
import { seasonHref } from '@/lib/crumbs';
import { ehogColorFor } from '../EhogBadge';
import { PlayerLink } from '../PlayerLink';
import { LocalTime } from '../LocalTime';
import { PlayerCell, StatTable, Td, Tr } from '../StatTable';
import Th from '../Th';
import SectionLabel from '../SectionLabel';

const CARD_CLS = 'border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)] min-w-0';

function Name({ player, className = '' }: { player: RecapPlayer; className?: string }) {
  return (
    <PlayerLink playerId={player.player_id} className={`hover:underline ${className}`}>
      {player.player_name}
    </PlayerLink>
  );
}

function Names({ players, className }: { players: RecapPlayer[]; className?: string }) {
  return players.map((p, i) => (
    <Fragment key={p.player_id}>
      {i > 0 && ', '}
      <Name player={p} className={className} />
    </Fragment>
  ));
}

function MatchLink({ matchId, children }: { matchId: number; children: React.ReactNode }) {
  return (
    <Link href={`/matches/${matchId}`} className="underline decoration-[var(--color-border-primary)] underline-offset-2 hover:text-[var(--color-site-accent)]">
      {children}
    </Link>
  );
}

function Text({ parts }: { parts: RecapText[] }) {
  return parts.map((part, i) => {
    if (typeof part === 'string') return <Fragment key={i}>{part}</Fragment>;
    if ('strong' in part) return <strong key={i}>{part.strong}</strong>;
    if ('player' in part) return <Name key={i} player={part.player} className="font-semibold" />;
    return <MatchLink key={i} matchId={part.matchId}>{part.label}</MatchLink>;
  });
}

/** A story's figures as plain ruled rows, one line per label. */
function StoryTable({ table }: { table: RecapTable }) {
  const headed = table.columns.some((c) => c.label);
  return (
    <div>
      {table.caption && (
        <div className={headed ? '' : 'border-b border-[var(--color-border-primary)]'}>
          <SectionLabel>{table.caption}</SectionLabel>
        </div>
      )}
      <table className="w-full border-collapse">
        {headed && (
          <thead>
            <tr className="border-b border-[var(--color-border-primary)]">
              <th />
              {table.columns.map((c, i) => (
                <th key={i} title={c.title} className="pl-2 text-right align-bottom font-normal">
                  <SectionLabel>{c.label}</SectionLabel>
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {table.rows.map((row, i) => (
            <tr key={i} className={`border-b border-[var(--color-border-primary)] last:border-b-0 ${row.muted ? 'text-[var(--color-text-secondary)]' : ''}`}>
              <th scope="row" className="py-1.5 text-left font-normal text-[14px]">
                <Text parts={[row.label].flat()} />
                {row.detail && (
                  <div className="font-mono text-[10px] whitespace-nowrap">
                    <Text parts={[row.detail].flat()} />
                  </div>
                )}
              </th>
              {row.cells.map((cell, j) => (
                <td
                  key={j}
                  className={`py-1.5 text-right whitespace-nowrap font-mono tnum ${table.columns.length > 2 ? 'pl-2 text-[13px]' : 'pl-3 text-[16px]'} ${table.columns[j].muted ? 'text-[var(--color-text-secondary)]' : 'font-semibold'}`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="flex items-center gap-3 font-display text-[26px] font-bold uppercase">
          {title}
          <span className="flex-1 h-px bg-[var(--color-border-primary)]" />
        </h2>
        {subtitle && <p className="font-mono text-[12px] text-[var(--color-text-secondary)]">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

/** Headline figures in ruled tiles, two across on a phone. */
export function StatTiles({ tiles }: { tiles: { label: string; value: string; unit?: string }[] }) {
  return (
    <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px border border-[var(--color-border-primary)] bg-[var(--color-border-secondary)]">
      {tiles.map((t) => (
        <div key={t.label} className="bg-[var(--color-bg-primary)] px-3 py-3 flex flex-col gap-1">
          <dd className="font-display text-[24px] font-bold leading-none tnum">
            {t.value}
            {t.unit && <span className="ml-1.5 text-[15px] font-semibold text-[var(--color-text-secondary)]">{t.unit}</span>}
          </dd>
          <dt><SectionLabel as="span">{t.label}</SectionLabel></dt>
        </div>
      ))}
    </dl>
  );
}

export function Masthead({ recap }: { recap: SeasonRecapView }) {
  const { champion, firstPlayedAt, lastPlayedAt } = recap;
  const day = { month: 'short', day: 'numeric' } as const;
  const number = extractSeasonNumber(recap.seasonName);
  return (
    <header className="flex flex-col gap-4">
      <div>
        <SectionLabel>Dan&apos;s Gaming League Series</SectionLabel>
        <div className="flex items-start gap-3 sm:gap-6 mt-1.5">
          <div className={number === null ? '' : 'border-r-[3px] border-[var(--color-border-primary)] pr-3 sm:pr-6'}>
            <h2 aria-label={number === null ? undefined : `Season ${number} Recap`} className="font-display text-[44px] sm:text-[72px] font-bold uppercase leading-[0.95]">
              Season<br />Recap
            </h2>
            {firstPlayedAt && lastPlayedAt && (
              <p className="font-mono text-[13px] text-[var(--color-text-secondary)] mt-1.5">
                <LocalTime iso={firstPlayedAt} opts={day} /> – <LocalTime iso={lastPlayedAt} opts={day} />
              </p>
            )}
          </div>
          {number !== null && (
            <span aria-hidden className="font-display text-[120px] sm:text-[180px] font-bold leading-[0.8] -mt-0.5 sm:-mt-1 tnum text-[var(--color-site-accent)]">
              {number}
            </span>
          )}
        </div>
      </div>
      {recap.podium.length > 0 && (
        <div className={`${CARD_CLS} overflow-hidden`}>
          <div className="accent-stripe h-[3px]" />
          <div className="px-3 py-5 flex flex-col gap-3">
            <SectionLabel className="text-center">{champion ? 'Gauntlet champion' : 'Top of the table'}</SectionLabel>
            <Podium places={recap.podium} />
          </div>
        </div>
      )}
    </header>
  );
}

export function Chips({ recap }: { recap: SeasonRecapView }) {
  const { regularGames, shirtsWins, longestMap, shortestMap } = recap;
  const chips: React.ReactNode[] = [];
  if (regularGames > 0) {
    chips.push(`Shirts won ${shirtsWins} of ${regularGames} (${winRatePct(shirtsWins, regularGames)}%)`);
  }
  if (longestMap) chips.push(`Longest map: ${toSentenceCase(longestMap.map)}, ${longestMap.avgRounds.toFixed(1)} rounds per game`);
  if (shortestMap) chips.push(`Shortest map: ${toSentenceCase(shortestMap.map)}, ${shortestMap.avgRounds.toFixed(1)} rounds per game`);
  return (
    <ul className="flex flex-wrap gap-2">
      {chips.map((chip, i) => (
        <li key={i} className={`${CARD_CLS} font-mono text-[11px] px-2.5 py-1.5`}>{chip}</li>
      ))}
    </ul>
  );
}

function EhogCell({ rating }: { rating: number | undefined }) {
  if (rating === undefined) return <Td muted>—</Td>;
  return <Td bold style={{ color: ehogColorFor(rating) }}>{rating.toFixed(1)}</Td>;
}

export function Standings({ recap }: { recap: SeasonRecapView }) {
  return (
    <StatTable>
      <thead>
        <tr>
          <Th className="w-6">#</Th>
          <Th sticky>Player</Th>
          <Th align="right" title="Match Record (Wins–Losses)">W-L</Th>
          <Th align="right" title="Round Win Rate">RWR%</Th>
          <Th align="right" title="Kill/Death Ratio">K/D</Th>
          <Th align="right" title="Average Damage per Round">ADR</Th>
          <Th align="right" title="EHOG rating at the season's end">EHOG</Th>
        </tr>
      </thead>
      <tbody>
        {recap.standings.map((r, i) => (
          <Tr key={r.player_id}>
            <Td align="left" muted>{i + 1}</Td>
            <PlayerCell id={r.player_id} name={r.player_name} />
            <Td>{r.matches_won}-{r.matches_lost}</Td>
            <Td>{formatStat(r.rwr_percentage, 1)}</Td>
            <Td>{formatStat(r.kd_ratio, 2)}</Td>
            <Td>{formatStat(r.overall_adr, 2)}</Td>
            <EhogCell rating={recap.ehogRatings[r.player_id]} />
          </Tr>
        ))}
      </tbody>
    </StatTable>
  );
}

/** A gauntlet group as equal columns of text, name over record, so it never wraps. Those who advanced
 *  are in the accent colour. */
function GroupColumns({ group }: { group: RecapGroup }) {
  return (
    <div className="mt-3">
      <SectionLabel>{group.label}</SectionLabel>
      <ul className="mt-1 grid gap-1" style={{ gridTemplateColumns: `repeat(${group.tiles.length}, minmax(0, 1fr))` }}>
        {group.tiles.map((t) => (
          <li key={t.player_id} className={`min-w-0 ${t.advanced ? 'text-[var(--color-site-accent)] font-semibold' : 'text-[var(--color-text-secondary)]'}`}>
            <Name player={t} className="block truncate text-[14px]" />
            <span className="block font-mono text-[12px] tnum">{t.record}{t.champion && <span aria-label="Champion"> 🏆</span>}</span>
          </li>
        ))}
      </ul>
      {group.lines.map((line, i) => (
        <p key={i} className="text-[14px] leading-relaxed mt-1">
          <Text parts={line} />
        </p>
      ))}
    </div>
  );
}

export function Timeline({ events }: { events: RecapEvent[] }) {
  return (
    <ol className="ml-1.5 border-l-2 border-[var(--color-border-primary)]">
      {events.map((e) => (
        <li key={e.when} className="relative pl-5 pb-5 last:pb-0">
          <span aria-hidden className="absolute -left-[7px] top-1 size-3 bg-[var(--color-site-accent)]" />
          <div className="font-display text-[18px] font-bold uppercase leading-tight">{e.when}</div>
          {e.groups?.map((group) => <GroupColumns key={group.label} group={group} />)}
          {e.lines.map((line, i) => (
            <p key={i} className="text-[14px] leading-relaxed mt-1">
              <Text parts={line} />
            </p>
          ))}
        </li>
      ))}
    </ol>
  );
}

type Nominee = SuperlativeResult['nominees'][number];

/** A long tail of one-vote-count nominees below the leaders collapses into one "N others" bar. */
export function Superlative({ superlative }: { superlative: SuperlativeResult }) {
  const top = superlative.nominees[0].votes;
  const last = superlative.nominees[superlative.nominees.length - 1].votes;
  const tail = last < top ? superlative.nominees.filter((n) => n.votes === last) : [];
  const collapsed = tail.length >= 3 ? tail : [];
  const shown = superlative.nominees.filter((n) => !collapsed.includes(n));
  const winners = superlative.nominees.filter((n) => n.votes === top);
  const bar = (key: string | number, label: React.ReactNode, votes: Nominee['votes']) => (
    <li key={key} className="grid grid-cols-[84px_1fr_20px] items-center gap-2 text-[12px]">
      <span className="truncate">{label}</span>
      <span className="h-1.5 bg-[var(--color-site-accent)]" style={{ width: `${(votes / top) * 100}%` }} />
      <span className="font-mono text-right tnum">{votes}</span>
    </li>
  );
  return (
    <div className={`${CARD_CLS} px-4 py-3 flex flex-col gap-2`}>
      <h3 className="font-display text-[22px] font-bold uppercase leading-tight">{superlative.title}</h3>
      <div className="font-display text-[16px] font-semibold uppercase">
        <Names players={winners} />
        <span className="ml-2 font-mono text-[11px] font-normal normal-case text-[var(--color-text-secondary)]">
          {winners.length > 1 ? `tie, ${top} each` : `${top} of ${superlative.totalVotes} votes`}
        </span>
      </div>
      <ul className="flex flex-col gap-1">
        {shown.map((n) => bar(n.player_id, <Name player={n} />, n.votes))}
        {collapsed.length > 0 && bar('others', `${collapsed.length} others`, last)}
      </ul>
    </div>
  );
}

/** A leader's figure, linked to its game when it names one. */
function Value({ leader }: { leader: RecapLeader }) {
  return leader.matchId ? <MatchLink matchId={leader.matchId}>{leader.value}</MatchLink> : leader.value;
}

export function QuickHits({ recap }: { recap: SeasonRecapView }) {
  return (
    <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(230px,1fr))]">
      {recap.quickHits.map(({ title, basis, entries }) => {
        const [first, ...rest] = entries;
        return (
          <div key={title} className={`${CARD_CLS} px-4 py-3`}>
            <h3 className="font-display text-[22px] font-bold uppercase leading-tight">{title}</h3>
            <div className="tracked text-[10px] text-[var(--color-text-secondary)] mt-0.5">{basis}</div>
            <div className="flex items-baseline justify-between gap-3 my-2">
              <span className="font-display text-[16px] font-semibold uppercase"><Names players={first.players} /></span>
              <span className="font-mono text-[17px] font-semibold text-[var(--color-site-accent)] tnum"><Value leader={first} /></span>
            </div>
            <ol className="text-[12px] text-[var(--color-text-secondary)]">
              {rest.map((entry) => (
                <li key={entry.value} className="flex justify-between gap-3 border-t border-[var(--color-border-tertiary)] py-1">
                  <span><Names players={entry.players} /></span>
                  <span className="font-mono tnum"><Value leader={entry} /></span>
                </li>
              ))}
            </ol>
          </div>
        );
      })}
    </div>
  );
}

/** The closing card: thanks, and the way to sign up for the next season when one is open. */
export function Thanks({ recap }: { recap: SeasonRecapView }) {
  const { nextSeason } = recap;
  const heading = <h3 className="font-display text-[24px] font-bold uppercase whitespace-nowrap">Thanks for playing!</h3>;
  if (!nextSeason) return <div className={`${CARD_CLS} px-5 py-5 text-center`}>{heading}</div>;
  return (
    <div className="mt-10 border-4 border-[var(--color-site-accent)] px-5 py-10 flex flex-col items-center gap-5 text-center bg-[color-mix(in_srgb,var(--color-site-accent)_16%,var(--color-bg-primary))]">
      {heading}
      <Link
        href={seasonHref(nextSeason.id)}
        className="lift-card w-full max-w-sm font-display text-[18px] font-bold uppercase px-3 py-4 bg-[var(--color-site-accent)] text-[var(--color-bg-primary)]"
      >
        Sign up for {seasonTitle(nextSeason.name)}
      </Link>
    </div>
  );
}

interface Spotlight {
  name: React.ReactNode;
  figures: { label: string; title?: string; value: string }[];
  detail?: RecapText | RecapText[];
}

/** What a card with a single entry shows large: its headline player, or the one row of its table.
 *  Null when the card has others to list. */
function spotlightOf({ player, figures = [], detail, tables = [] }: RecapStory): Spotlight | null {
  if (player) return tables.length === 0 ? { name: <Name player={player} />, figures, detail } : null;
  const [table, ...more] = tables;
  if (!table || more.length > 0 || table.rows.length !== 1) return null;
  const [row] = table.rows;
  return {
    name: <Text parts={[row.label].flat()} />,
    figures: table.columns.map((c, i) => ({ ...c, value: row.cells[i] })),
    detail: row.detail,
  };
}

function SpotlightBody({ name, figures, detail }: Spotlight) {
  return (
    <div className="flex-1 px-5 py-6 flex flex-col items-center justify-center gap-5 text-center">
      <div className="font-display text-[40px] font-bold leading-tight">{name}</div>
      <dl className="flex flex-wrap justify-center gap-x-6 gap-y-3">
        {figures.map((f) => (
          <div key={f.label} title={f.title}>
            <dd className="font-mono text-[32px] font-semibold leading-none whitespace-nowrap tnum text-[var(--color-site-accent)]">{f.value}</dd>
            <dt><SectionLabel>{f.label}</SectionLabel></dt>
          </div>
        ))}
      </dl>
      {detail && (
        <p className="font-mono text-[13px]">
          <Text parts={[detail].flat()} />
        </p>
      )}
    </div>
  );
}

/** One card of a deck: its title on an accent bar with its place in the deck. */
export function StorySlide({ story, position, total }: { story: RecapStory; position: number; total: number }) {
  const spotlight = spotlightOf(story);
  return (
    <section className="border-[3px] border-[var(--color-site-accent)] bg-[var(--color-bg-primary)] flex flex-col min-h-[260px] min-w-0">
      <header className="bg-[var(--color-site-accent)] text-[var(--color-bg-primary)] px-4 py-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-display text-[21px] font-bold uppercase leading-tight">{story.title}</h3>
          <span className="font-mono text-[12px] tnum">{position}/{total}</span>
        </div>
        {story.subtitle && <p className="font-mono text-[11px]">{story.subtitle}</p>}
      </header>
      {spotlight ? <SpotlightBody {...spotlight} /> : (
        <div className="px-5 py-4 flex flex-col gap-3">
          {story.player && (
            <div className="font-display text-[28px] font-bold leading-tight">
              <Name player={story.player} />
            </div>
          )}
          {story.figures && (
            <dl className="grid grid-cols-3 gap-2">
              {story.figures.map((f) => (
                <div key={f.label} title={f.title}>
                  <dt><SectionLabel>{f.label}</SectionLabel></dt>
                  <dd className="font-mono text-[22px] font-semibold whitespace-nowrap tnum text-[var(--color-site-accent)]">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {story.detail && (
            <p className="font-mono text-[12px] -mt-2">
              <Text parts={[story.detail]} />
            </p>
          )}
          {story.tables?.map((t, i) => <StoryTable key={i} table={t} />)}
        </div>
      )}
    </section>
  );
}

/** Up to three players, given in finishing order, stood second, first, third. */
function Podium({ places }: { places: RecapPlayer[] }) {
  const blocks = [
    { entry: places[1], place: 2, height: 'h-20' },
    { entry: places[0], place: 1, height: 'h-28' },
    { entry: places[2], place: 3, height: 'h-14' },
  ];
  return (
    <div className="grid grid-cols-3 items-end gap-2">
      {blocks.map(({ entry, place, height }) => entry && (
        <div key={place} className="flex flex-col items-center gap-1 min-w-0" style={{ gridColumnStart: place === 1 ? 2 : place === 2 ? 1 : 3 }}>
          {place === 1 && <div className="text-[40px] leading-none" aria-hidden>🏆</div>}
          <Name player={entry} className={`font-display font-bold uppercase max-w-full truncate ${place === 1 ? 'text-[28px] sm:text-[40px]' : 'text-[18px]'}`} />
          <div className={`${CARD_CLS} ${height} w-full flex items-center justify-center ${place === 1 ? 'border-t-4 border-t-[var(--color-site-accent)]' : ''}`}>
            <span className="display-numeral text-[44px] font-bold">{place}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
