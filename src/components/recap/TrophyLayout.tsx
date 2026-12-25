// The recap as a trophy room: a giant season numeral over the champion, a regular-season podium,
// awards as plaques, stat leaders as big numbers and storylines as pull quotes.

import type { RecapPlayer, RecapStory, SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { extractSeasonNumber, formatStat } from '@/lib/util';
import {
  CARD_CLS, Chips, Gauntlet, Name, Names, Section, Standings, Text, Thanks,
} from './shared';

function Hero({ recap }: { recap: SeasonRecapView }) {
  const { champion } = recap;
  const number = extractSeasonNumber(recap.seasonName);
  return (
    <header className={`${CARD_CLS} relative overflow-hidden text-center px-4 py-10`}>
      <div className="accent-stripe absolute inset-x-0 top-0 h-[4px]" />
      {number !== null && (
        <div aria-hidden className="display-numeral ghost ghost-accent absolute inset-0 flex items-center justify-center text-[220px] opacity-25 select-none">
          {number}
        </div>
      )}
      <div className="relative flex flex-col items-center gap-2">
        <div className="tracked text-[11px] text-[var(--color-text-secondary)]">{champion ? 'Champion' : 'Season recap'}</div>
        {champion && (
          <>
            <div className="text-[40px] leading-none" aria-hidden>🏆</div>
            <Name player={champion} className="font-display text-[56px] sm:text-[72px] font-bold uppercase leading-none break-all" />
            <div className="font-mono text-[12px] text-[var(--color-text-secondary)]">
              {champion.regularRecord && `${champion.regularRecord} regular season · `}{champion.gauntletRecord} gauntlet
            </div>
          </>
        )}
        <div className="mt-4 font-mono text-[11px] text-[var(--color-text-secondary)]">
          {recap.playerCount} players · {recap.weekCount} weeks · {recap.regularGames + recap.gauntletGames} games
        </div>
      </div>
    </header>
  );
}

/** The regular season's top three: second, first, third, each block as tall as its place. */
function Podium({ recap }: { recap: SeasonRecapView }) {
  const [first, second, third] = recap.standings;
  if (!first || !second || !third) return null;
  const places = [
    { row: second, place: 2, height: 'h-24' },
    { row: first, place: 1, height: 'h-32' },
    { row: third, place: 3, height: 'h-16' },
  ];
  return (
    <div className="grid grid-cols-3 items-end gap-2">
      {places.map(({ row, place, height }) => (
        <div key={row.player_id} className="flex flex-col items-center gap-1 min-w-0">
          <Name player={row} className="font-display text-[18px] font-bold uppercase max-w-full truncate" />
          <span className="font-mono text-[11px] text-[var(--color-text-secondary)] text-center">
            {row.matches_won}-{row.matches_lost} · {formatStat(row.overall_adr, 1)} ADR
          </span>
          <div className={`${CARD_CLS} ${height} w-full flex items-center justify-center ${place === 1 ? 'border-t-4 border-t-[var(--color-site-accent)]' : ''}`}>
            <span className="display-numeral text-[44px] font-bold">{place}</span>
          </div>
        </div>
      ))}
    </div>
  );
}

function Quotes({ stories }: { stories: RecapStory[] }) {
  return stories.map((s) => (
    <blockquote key={s.title} className="mx-auto max-w-[640px] text-center px-2">
      <div className="tracked text-[11px] font-semibold text-[var(--color-site-accent)] mb-2">{s.title}</div>
      {s.paragraphs.map((p, i) => (
        <p key={i} className="font-display text-[20px] leading-snug mt-2">
          <Text parts={p} />
        </p>
      ))}
    </blockquote>
  ));
}

export function TrophyLayout({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults }) {
  const voted = superlatives.superlatives.filter((s) => s.totalVotes > 0);
  const winners = (nominees: (RecapPlayer & { votes: number })[]) => nominees.filter((n) => n.votes === nominees[0].votes);
  const { stories } = recap;
  return (
    <div className="flex flex-col gap-12">
      <Hero recap={recap} />
      <Section title="The Podium">
        <Podium recap={recap} />
        <Standings recap={recap} />
        <Chips recap={recap} />
      </Section>
      <Quotes stories={stories.season} />
      {recap.gauntlet.length > 0 && (
        <Section title="Road to the Title">
          <Gauntlet rounds={recap.gauntlet} />
        </Section>
      )}
      <Quotes stories={stories.gauntlet} />
      <Section title="The Awards">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          {voted.map((s) => (
            <div key={s.id} className={`${CARD_CLS} border-t-4 border-t-[var(--color-site-accent)] text-center px-2 py-4 flex flex-col gap-2`}>
              <div className="text-[28px] leading-none" aria-hidden>🏅</div>
              <h3 className="font-display text-[20px] font-bold uppercase leading-tight">{s.title}</h3>
              <div className="font-display text-[16px] font-semibold uppercase"><Names players={winners(s.nominees)} /></div>
              <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">
                {s.nominees[0].votes} of {s.totalVotes} votes{winners(s.nominees).length > 1 ? ' each' : ''}
              </div>
            </div>
          ))}
        </div>
      </Section>
      <Quotes stories={stories.halves} />
      <Section title="Record Book">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {recap.quickHits.map(({ title, entries }) => (
            <div key={title} className={`${CARD_CLS} text-center px-2 py-4 flex flex-col gap-1`}>
              <h3 className="font-display text-[18px] font-bold uppercase leading-tight">{title}</h3>
              <div className="display-numeral text-[30px] font-bold text-[var(--color-site-accent)] tnum">{entries[0].value}</div>
              <div className="font-display text-[14px] font-semibold uppercase"><Names players={entries[0].players} /></div>
              <div className="text-[11px] text-[var(--color-text-secondary)] mt-1">
                {entries.slice(1).map((e) => (
                  <div key={e.value}><Names players={e.players} /> {e.value}</div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Section>
      <Quotes stories={stories.performances} />
      <Thanks recap={recap} />
    </div>
  );
}
