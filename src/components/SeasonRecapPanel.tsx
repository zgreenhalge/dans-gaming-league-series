// The season hub's Recap tab: what a finished season came to, top to bottom, with storyline cards
// between the stat sections. It renders what `getSeasonRecap()` and the superlatives results hand it.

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
  SuperlativeResults,
} from '@/lib/queries';
import { formatStat, seasonTitle } from '@/lib/util';
import { toSentenceCase } from '@/lib/maps';
import { seasonHref } from '@/lib/crumbs';
import { PlayerLink } from './PlayerLink';
import { LocalTime } from './LocalTime';
import { PlayerCell, StatTable, Td, Tr } from './StatTable';
import Th from './Th';
import { CompactTable, CompactTd, CompactTh, CompactTr } from './CompactTable';
import SectionLabel from './SectionLabel';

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
    if ('player' in part) return <Name key={i} player={part.player} className="font-semibold" />;
    return <MatchLink key={i} matchId={part.matchId}>{part.label}</MatchLink>;
  });
}

function Stories({ stories }: { stories: RecapStory[] }) {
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

function Section({ title, children }: { title: string; children: React.ReactNode }) {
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

function Masthead({ recap }: { recap: SeasonRecapView }) {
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
  return (
    <header className="flex flex-col gap-4">
      {champion && (
        <div className={`${CARD_CLS} overflow-hidden`}>
          <div className="accent-stripe h-[3px]" />
          <div className="px-4 py-4 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <SectionLabel as="span">Gauntlet champion</SectionLabel>
            <Name player={champion} className="font-display text-[34px] font-bold uppercase leading-none" />
            <span className="font-mono text-[12px] text-[var(--color-text-secondary)]">
              {champion.regularRecord && `Regular season ${champion.regularRecord} · `}Gauntlet {champion.gauntletRecord}
            </span>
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

function Chips({ recap }: { recap: SeasonRecapView }) {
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
  if (longestMap) chips.push(`Longest map: ${toSentenceCase(longestMap.map)}, ${longestMap.avgRounds.toFixed(1)} rounds`);
  if (shortestMap) chips.push(`Shortest map: ${toSentenceCase(shortestMap.map)}, ${shortestMap.avgRounds.toFixed(1)} rounds`);
  return (
    <ul className="flex flex-wrap gap-2">
      {chips.map((chip, i) => (
        <li key={i} className={`${CARD_CLS} font-mono text-[11px] px-2.5 py-1.5`}>{chip}</li>
      ))}
    </ul>
  );
}

function Standings({ recap }: { recap: SeasonRecapView }) {
  return (
    <StatTable>
      <thead>
        <tr>
          <Th sticky>Player</Th>
          <Th align="right">W-L</Th>
          <Th align="right">RWR%</Th>
          <Th align="right">K/D</Th>
          <Th align="right">ADR</Th>
        </tr>
      </thead>
      <tbody>
        {recap.standings.map((r) => (
          <Tr key={r.player_id}>
            <PlayerCell id={r.player_id} name={r.player_name} />
            <Td>{r.matches_won}-{r.matches_lost}</Td>
            <Td>{formatStat(r.rwr_percentage, 1)}</Td>
            <Td>{formatStat(r.kd_ratio, 2)}</Td>
            <Td>{formatStat(r.overall_adr, 2)}</Td>
          </Tr>
        ))}
      </tbody>
    </StatTable>
  );
}

function Gauntlet({ rounds }: { rounds: RecapRound[] }) {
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
function Superlative({ superlative }: { superlative: SuperlativeResult }) {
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

function Leader({ leader }: { leader: RecapLeader }) {
  return <Names players={leader.players} />;
}

function QuickHits({ recap }: { recap: SeasonRecapView }) {
  return (
    <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(230px,1fr))]">
      {recap.quickHits.map(({ title, entries, note }) => {
        const [first, ...rest] = entries;
        return (
          <div key={title} className={`${CARD_CLS} px-4 py-3`}>
            <h3 className="font-display text-[22px] font-bold uppercase leading-tight">{title}</h3>
            <div className="flex items-baseline justify-between gap-3 my-2">
              <span className="font-display text-[16px] font-semibold uppercase"><Leader leader={first} /></span>
              <span className="font-mono text-[17px] font-semibold text-[var(--color-site-accent)] tnum">{first.value}</span>
            </div>
            <ol className="text-[12px] text-[var(--color-text-secondary)]">
              {rest.map((entry) => (
                <li key={entry.value} className="flex justify-between gap-3 border-t border-[var(--color-border-tertiary)] py-1">
                  <span><Leader leader={entry} /></span>
                  <span className="font-mono tnum">{entry.value}</span>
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

export function SeasonRecapPanel({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults }) {
  const voted = superlatives.superlatives.filter((s) => s.totalVotes > 0);
  const { nextSeason } = recap;
  return (
    <div className="flex flex-col gap-10">
      <Masthead recap={recap} />
      <Section title="The Season">
        <Chips recap={recap} />
        <Standings recap={recap} />
      </Section>
      <Stories stories={recap.stories.season} />
      {recap.gauntlet.length > 0 && (
        <Section title="The Gauntlet">
          <Gauntlet rounds={recap.gauntlet} />
        </Section>
      )}
      <Stories stories={recap.stories.gauntlet} />
      <Section title="Superlatives">
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(250px,1fr))] items-start">
          {voted.map((s) => <Superlative key={s.id} superlative={s} />)}
        </div>
      </Section>
      <Stories stories={recap.stories.halves} />
      <Section title="Quick Hits">
        <QuickHits recap={recap} />
      </Section>
      <Stories stories={recap.stories.performances} />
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
    </div>
  );
}
