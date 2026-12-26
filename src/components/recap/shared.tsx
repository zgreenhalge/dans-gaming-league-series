// The pieces `SeasonRecapPanel` composes. Each renders what it is handed.

import { Fragment } from 'react';
import Link from 'next/link';
import type {
  RecapLeader,
  RecapPlayer,
  RecapRound,
  RecapStory,
  RecapText,
  SeasonRecapView,
  SuperlativeResult,
  RecapPodiumPlace,
} from '@/lib/queries';
import { extractSeasonNumber, formatStat, seasonTitle } from '@/lib/util';
import { toSentenceCase } from '@/lib/maps';
import { seasonHref } from '@/lib/crumbs';
import { ehogColorFor } from '../EhogBadge';
import { PlayerLink } from '../PlayerLink';
import { LocalTime } from '../LocalTime';
import { PlayerCell, StatTable, Td, Tr } from '../StatTable';
import Th from '../Th';
import { CompactTable, CompactTd, CompactTh, CompactTr } from '../CompactTable';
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
    if ('player' in part) return <Name key={i} player={part.player} className="font-semibold" />;
    return <MatchLink key={i} matchId={part.matchId}>{part.label}</MatchLink>;
  });
}

export function Stories({ stories }: { stories: RecapStory[] }) {
  if (stories.length === 0) return null;
  return (
    <div className="grid gap-4 md:grid-cols-[repeat(auto-fit,minmax(260px,1fr))]">
      {stories.map((s) => (
        <article key={s.title} className={`${CARD_CLS} border-l-4 border-l-[var(--color-site-accent)] px-4 py-3`}>
          <h3 className="font-display text-[20px] font-semibold uppercase leading-tight mb-2">{s.title}</h3>
          {s.paragraphs.map((p, i) => (
            <p key={i} className="text-[14px] leading-relaxed mt-1.5">
              <Text parts={p} />
            </p>
          ))}
        </article>
      ))}
    </div>
  );
}

export function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="flex items-center gap-3 font-display text-[26px] font-bold uppercase">
        {title}
        <span className="flex-1 h-px bg-[var(--color-border-primary)]" />
      </h2>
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
      label: 'First game to last',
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
            {champion && (
              <p className="text-center font-mono text-[12px] text-[var(--color-text-secondary)]">
                Champion: {champion.regularRecord && `regular season ${champion.regularRecord} · `}gauntlet {champion.gauntletRecord}
              </p>
            )}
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
  const { regularGames, shirtsWins, longestGame, shutouts, longestMap, shortestMap } = recap;
  const chips: React.ReactNode[] = [];
  if (regularGames > 0) {
    chips.push(`Shirts won ${shirtsWins} of ${regularGames} (${Math.round((shirtsWins / regularGames) * 100)}%)`);
  }
  if (longestGame) {
    chips.push(
      <>
        Longest game:{' '}
        <MatchLink matchId={longestGame.matchId}>
          Week {longestGame.weekNumber} {longestGame.map && toSentenceCase(longestGame.map)}, {longestGame.score}
        </MatchLink>
        , {longestGame.rounds} rounds
      </>,
    );
  }
  for (const s of shutouts) {
    chips.push(
      <>
        Shutout: <Names players={s.winners} />,{' '}
        <MatchLink matchId={s.matchId}>
          Week {s.weekNumber} {s.map && toSentenceCase(s.map)}, {s.score}
        </MatchLink>
      </>,
    );
  }
  if (longestMap) chips.push(`Longest map: ${toSentenceCase(longestMap.map)}, ${longestMap.avgRounds.toFixed(1)} rounds a game on average`);
  if (shortestMap) chips.push(`Shortest map: ${toSentenceCase(shortestMap.map)}, ${shortestMap.avgRounds.toFixed(1)} rounds a game on average`);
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
    <div className="flex flex-col gap-2">
      <StatTable>
        <thead>
          <tr>
            <Th className="w-6">#</Th>
            <Th sticky>Player</Th>
            <Th align="right">W-L</Th>
            <Th align="right">RWR%</Th>
            <Th align="right">K/D</Th>
            <Th align="right">ADR</Th>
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
      <p className="font-mono text-[11px] text-[var(--color-text-secondary)]">
        W-L counts games. RWR%, K/D and ADR are rates over every round played. EHOG is the rating at the season&apos;s end.
      </p>
    </div>
  );
}

export function Gauntlet({ rounds }: { rounds: RecapRound[] }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 items-start">
      {rounds.map((round) => (
        <div key={round.label} className={`${CARD_CLS} px-4 py-3 flex flex-col gap-3`}>
          <h3 className="font-display text-[20px] font-semibold uppercase">{round.label}</h3>
          {round.groups.map((group) => (
            <div key={group.label ?? round.label} className="flex flex-col gap-2 border-t border-[var(--color-border-secondary)] pt-2">
              {group.label && <SectionLabel>{group.label}</SectionLabel>}
              {group.games.map((g) => (
                <div key={g.matchId} className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 text-[13px] leading-snug">
                  <div className="flex flex-col font-semibold min-w-0">
                    {g.winners.map((p) => <Name key={p.player_id} player={p} className="truncate" />)}
                  </div>
                  <span className="font-mono text-[12px] font-semibold tnum"><MatchLink matchId={g.matchId}>{g.score}</MatchLink></span>
                  <div className="flex flex-col items-end text-[var(--color-text-secondary)] min-w-0">
                    {g.losers.map((p) => <Name key={p.player_id} player={p} className="truncate" />)}
                  </div>
                </div>
              ))}
              <CompactTable>
                <thead>
                  <tr>
                    <CompactTh>Player</CompactTh>
                    <CompactTh align="right">W-L</CompactTh>
                    <CompactTh align="right">RWR%</CompactTh>
                    <CompactTh align="right">ADR</CompactTh>
                  </tr>
                </thead>
                <tbody>
                  {group.table.map((r) => (
                    <CompactTr key={r.player_id}>
                      <td className={`px-2 py-1 font-display text-[12px] font-semibold ${r.advanced ? 'text-[var(--color-site-accent)]' : ''}`}>
                        <Name player={r} />
                      </td>
                      <CompactTd>{r.wins}-{r.losses}</CompactTd>
                      <CompactTd>{formatStat(r.rwr, 1)}</CompactTd>
                      <CompactTd>{formatStat(r.adr, 2)}</CompactTd>
                    </CompactTr>
                  ))}
                </tbody>
              </CompactTable>
            </div>
          ))}
        </div>
      ))}
    </div>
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
  return (
    <div className={`${CARD_CLS} border-l-4 border-l-[var(--color-site-accent)] px-5 py-5 flex flex-wrap items-center justify-between gap-4`}>
      <h3 className="font-display text-[28px] font-bold uppercase">Thanks for playing!</h3>
      {nextSeason && (
        <Link
          href={seasonHref(nextSeason.id)}
          className="lift-card font-display text-[17px] font-bold uppercase px-5 py-3 bg-[var(--color-site-accent)] text-[var(--color-bg-primary)]"
        >
          Sign up for {seasonTitle(nextSeason.name)}
        </Link>
      )}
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
      <div className="tracked text-[11px] font-semibold text-[var(--color-text-secondary)]">{story.title}</div>
      <div className="font-display font-bold uppercase leading-none text-[64px] sm:text-[80px] tnum">{story.stat}</div>
      <div className="font-mono text-[12px] text-[var(--color-text-secondary)] -mt-2">{story.statLabel}</div>
      {story.paragraphs.map((p, i) => (
        <p key={i} className="font-display text-[20px] leading-snug">
          <Text parts={p} />
        </p>
      ))}
    </section>
  );
}

/** Up to three places, given in finishing order, stood second, first, third. */
export function Podium({ places }: { places: RecapPodiumPlace[] }) {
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
          <span className="font-mono text-[11px] text-[var(--color-text-secondary)] text-center">{entry.detail}</span>
          <div className={`${CARD_CLS} ${height} w-full flex items-center justify-center ${place === 1 ? 'border-t-4 border-t-[var(--color-site-accent)]' : ''}`}>
            <span className="display-numeral text-[44px] font-bold">{place}</span>
          </div>
        </div>
      ))}
    </div>
  );
}
