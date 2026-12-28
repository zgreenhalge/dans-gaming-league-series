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
import { extractSeasonNumber, formatStat, seasonTitle } from '@/lib/util';
import { toSentenceCase } from '@/lib/maps';
import { seasonHref } from '@/lib/crumbs';
import { ehogColorFor } from '../EhogBadge';
import { PlayerLink } from '../PlayerLink';
import { LocalTime } from '../LocalTime';
import { PlayerCell, StatTable, Td, Tr } from '../StatTable';
import Th from '../Th';
import SectionLabel from '../SectionLabel';

export const CARD_CLS = 'border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)] min-w-0';

export function Name({ player, className = '' }: { player: RecapPlayer; className?: string }) {
  return (
    <PlayerLink playerId={player.player_id} className={`hover:underline ${className}`}>
      {player.player_name}
    </PlayerLink>
  );
}

export function Names({ players, className }: { players: RecapPlayer[]; className?: string }) {
  return players.map((p, i) => (
    <Fragment key={p.player_id}>
      {i > 0 && ', '}
      <Name player={p} className={className} />
    </Fragment>
  ));
}

export function MatchLink({ matchId, children }: { matchId: number; children: React.ReactNode }) {
  return (
    <Link href={`/matches/${matchId}`} className="underline decoration-[var(--color-border-primary)] underline-offset-2 hover:text-[var(--color-site-accent)]">
      {children}
    </Link>
  );
}

export function Text({ parts }: { parts: RecapText[] }) {
  return parts.map((part, i) => {
    if (typeof part === 'string') return <Fragment key={i}>{part}</Fragment>;
    if ('strong' in part) return <strong key={i}>{part.strong}</strong>;
    if ('player' in part) return <Name key={i} player={part.player} className="font-semibold" />;
    return <MatchLink key={i} matchId={part.matchId}>{part.label}</MatchLink>;
  });
}

/** A story's figures as plain ruled rows, one line per label. */
function StoryTable({ table }: { table: RecapTable }) {
  const headed = table.caption || table.columns.some((c) => c.label);
  return (
    <table className="w-full border-collapse">
      {headed && (
        <thead>
          <tr className="border-b border-[var(--color-border-primary)]">
            <th className="text-left align-bottom">{table.caption && <SectionLabel>{table.caption}</SectionLabel>}</th>
            {table.columns.map((c, i) => (
              <th key={i} title={c.title} className="pl-3 text-right align-bottom font-normal">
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
              <Text parts={[row.label]} />
              {row.detail && (
                <div className="font-mono text-[11px] whitespace-nowrap">
                  <Text parts={[row.detail]} />
                </div>
              )}
            </th>
            {row.cells.map((cell, j) => (
              <td
                key={j}
                className={`py-1.5 pl-3 text-right whitespace-nowrap font-mono tnum ${table.columns.length > 2 ? 'text-[14px]' : 'text-[16px]'} ${table.columns[j].muted ? 'text-[var(--color-text-secondary)]' : 'font-semibold'}`}
              >
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Stories({ stories }: { stories: RecapStory[] }) {
  if (stories.length === 0) return null;
  return (
    <div className="grid gap-4 md:grid-cols-[repeat(auto-fit,minmax(260px,1fr))]">
      {stories.map((s) => (
        <article key={s.title} className={`${CARD_CLS} border-l-4 border-l-[var(--color-site-accent)] px-4 py-3`}>
          <h3 className="font-display text-[20px] font-semibold uppercase leading-tight mb-2">{s.title}</h3>
          {s.player && <div className="font-display text-[28px] font-bold uppercase leading-none mb-2"><Name player={s.player} /></div>}
          {s.tables?.map((t, i) => <StoryTable key={i} table={t} />)}
          {s.paragraphs?.map((p, i) => (
            <p key={i} className="text-[14px] leading-relaxed mt-1.5">
              <Text parts={p} />
            </p>
          ))}
        </article>
      ))}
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

export function Masthead({ recap }: { recap: SeasonRecapView }) {
  const { champion, firstPlayedAt, lastPlayedAt } = recap;
  const tiles: { label: string; value: React.ReactNode }[] = [
    { label: 'Players', value: recap.playerCount },
    { label: 'Weeks', value: recap.weekCount },
    {
      label: recap.gauntletGames ? 'Season + gauntlet games' : 'Games',
      value: recap.gauntletGames ? `${recap.regularGames} + ${recap.gauntletGames}` : recap.regularGames,
    },
  ];
  if (firstPlayedAt && lastPlayedAt) {
    const day = { month: 'short', day: 'numeric' } as const;
    tiles.push({
      label: 'Dates',
      value: (
        <>
          <LocalTime iso={firstPlayedAt} opts={day} /> – <LocalTime iso={lastPlayedAt} opts={day} />
        </>
      ),
    });
  }
  const number = extractSeasonNumber(recap.seasonName);
  return (
    <header className="flex flex-col gap-4">
      <div>
        <SectionLabel>Dan&apos;s Gaming League Series</SectionLabel>
        <div className="flex flex-wrap items-end gap-x-5 gap-y-2">
          <h2 className="font-display text-[44px] sm:text-[72px] font-bold uppercase leading-none">Season Recap</h2>
          {number !== null && (
            <span className="display-numeral ghost-accent text-[96px] sm:text-[160px] font-bold">{number}</span>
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
      <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px border border-[var(--color-border-primary)] bg-[var(--color-border-secondary)]">
        {tiles.map((t) => (
          <div key={t.label} className="bg-[var(--color-bg-primary)] px-3 py-3 flex flex-col gap-1">
            <dd className="font-display text-[24px] font-bold leading-none tnum">{t.value}</dd>
            <dt><SectionLabel as="span">{t.label}</SectionLabel></dt>
          </div>
        ))}
      </dl>
    </header>
  );
}

export function Chips({ recap }: { recap: SeasonRecapView }) {
  const { regularGames, shirtsWins, longestMap, shortestMap } = recap;
  const chips: React.ReactNode[] = [];
  if (regularGames > 0) {
    chips.push(`Shirts won ${shirtsWins} of ${regularGames} (${Math.round((shirtsWins / regularGames) * 100)}%)`);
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

export function Leader({ leader }: { leader: RecapLeader }) {
  return <Names players={leader.players} />;
}

/** A leader's figure, linked to its game when it names one. */
function Value({ leader }: { leader: RecapLeader }) {
  return leader.matchId ? <MatchLink matchId={leader.matchId}>{leader.value}</MatchLink> : leader.value;
}

export function QuickHits({ recap }: { recap: SeasonRecapView }) {
  return (
    <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(230px,1fr))]">
      {recap.quickHits.map(({ title, basis, entries, note }) => {
        const [first, ...rest] = entries;
        return (
          <div key={title} className={`${CARD_CLS} px-4 py-3`}>
            <h3 className="font-display text-[22px] font-bold uppercase leading-tight">{title}</h3>
            <div className="tracked text-[10px] text-[var(--color-text-secondary)] mt-0.5">{basis}</div>
            <div className="flex items-baseline justify-between gap-3 my-2">
              <span className="font-display text-[16px] font-semibold uppercase"><Leader leader={first} /></span>
              <span className="font-mono text-[17px] font-semibold text-[var(--color-site-accent)] tnum"><Value leader={first} /></span>
            </div>
            <ol className="text-[12px] text-[var(--color-text-secondary)]">
              {rest.map((entry) => (
                <li key={entry.value} className="flex justify-between gap-3 border-t border-[var(--color-border-tertiary)] py-1">
                  <span><Leader leader={entry} /></span>
                  <span className="font-mono tnum"><Value leader={entry} /></span>
                </li>
              ))}
            </ol>
            {note && (
              <p className="text-[12px] text-[var(--color-text-secondary)] mt-1">
                {note.label}: <Leader leader={note.leader} />, {note.leader.value}
              </p>
            )}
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

const TINTS = ['var(--color-site-accent)', 'var(--color-ct)', 'var(--color-t)', 'var(--color-accent-green-fg)'];

/** A storyline's headline figure and text, as a large tinted card. */
export function StorySlide({ story, tint }: { story: RecapStory; tint: number }) {
  const color = TINTS[tint % TINTS.length];
  return (
    <section
      className="border-2 px-5 py-8 flex flex-col justify-center gap-3 min-h-[260px]"
      style={{ borderColor: color, background: `linear-gradient(150deg, color-mix(in srgb, ${color} 28%, var(--color-bg-primary)), var(--color-bg-primary) 75%)` }}
    >
      <div>
        <h3 className="tracked text-[18px] font-bold">{story.title}</h3>
        {story.subtitle && <p className="font-mono text-[12px] text-[var(--color-text-secondary)]">{story.subtitle}</p>}
      </div>
      {story.player ? (
        <div className="font-display text-[24px] font-semibold leading-tight -mt-1">
          <Name player={story.player} />
        </div>
      ) : story.stat && (
        <>
          <div className="font-display font-bold uppercase leading-none text-[64px] sm:text-[80px] tnum">{story.stat}</div>
          <div className="font-mono text-[12px] text-[var(--color-text-secondary)] -mt-2">{story.statLabel}</div>
        </>
      )}
      {story.figures && (
        <dl className="grid grid-cols-3 gap-2">
          {story.figures.map((f) => (
            <div key={f.label} title={f.title}>
              <dt><SectionLabel>{f.label}</SectionLabel></dt>
              <dd className="font-mono text-[24px] font-semibold whitespace-nowrap tnum">{f.value}</dd>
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
      {story.paragraphs?.map((p, i) => (
        <p key={i} className="font-display text-[20px] leading-snug">
          <Text parts={p} />
        </p>
      ))}
    </section>
  );
}

/** Up to three players, given in finishing order, stood second, first, third. */
export function Podium({ places }: { places: RecapPlayer[] }) {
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
