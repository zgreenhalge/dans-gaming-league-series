// The recap as a slide show: one big moment per tinted card, swipeable rows for awards and stat
// leaders, and the full tables folded away at the end.

import type { SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { seasonTitle } from '@/lib/util';
import { BIG, CARD_CLS, Gauntlet, Name, Names, Slide, Standings, Text, Thanks, Chips, Superlative } from './shared';

/** A row that scrolls sideways and snaps to a card, so the page itself never does. */
function Swipe({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2 min-w-0">
      <h2 className="font-display text-[24px] font-bold uppercase">
        {title} <span className="font-mono text-[11px] font-normal normal-case text-[var(--color-text-secondary)]">swipe →</span>
      </h2>
      <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-3 [&>*]:snap-center [&>*]:shrink-0 [&>*]:w-[78%] sm:[&>*]:w-[300px]">
        {children}
      </div>
    </section>
  );
}

function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className={`${CARD_CLS} px-4 py-3`}>
      <summary className="cursor-pointer font-display text-[18px] font-bold uppercase">{title}</summary>
      <div className="mt-3 flex flex-col gap-3">{children}</div>
    </details>
  );
}

export function SlidesLayout({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults }) {
  const { champion, stories } = recap;
  const voted = superlatives.superlatives.filter((s) => s.totalVotes > 0);
  const cards = [...stories.season, ...stories.gauntlet, ...stories.halves, ...stories.performances];
  return (
    <div className="flex flex-col gap-5 max-w-[640px] w-full mx-auto">
      <Slide tint={0} eyebrow={`${seasonTitle(recap.seasonName)} wrapped`}>
        <div className={`${BIG} text-[76px] tnum`}>{recap.regularGames + recap.gauntletGames}</div>
        <p className="font-display text-[22px]">games, {recap.playerCount} players, {recap.weekCount} weeks.</p>
      </Slide>
      {champion && (
        <Slide tint={1} eyebrow="Your champion">
          <Name player={champion} className={`${BIG} text-[64px] break-all`} />
          <p className="font-display text-[20px]">
            {champion.regularRecord && `${champion.regularRecord} in the regular season, then `}{champion.gauntletRecord} in the gauntlet.
          </p>
        </Slide>
      )}
      {cards.map((s, i) => (
        <Slide key={s.title} tint={i + 2} eyebrow={s.title}>
          {s.paragraphs.map((p, j) => (
            <p key={j} className="font-display text-[24px] leading-snug"><Text parts={p} /></p>
          ))}
        </Slide>
      ))}
      <Swipe title="Superlatives">
        {voted.map((s) => <Superlative key={s.id} superlative={s} />)}
      </Swipe>
      <Swipe title="Quick Hits">
        {recap.quickHits.map(({ title, entries }, i) => (
          <Slide key={title} tint={i} eyebrow={title}>
            <div className={`${BIG} text-[44px] tnum`}>{entries[0].value}</div>
            <div className={`${BIG} text-[22px]`}><Names players={entries[0].players} /></div>
            <div className="text-[12px] text-[var(--color-text-secondary)]">
              {entries.slice(1).map((e) => (
                <div key={e.value}><Names players={e.players} /> {e.value}</div>
              ))}
            </div>
          </Slide>
        ))}
      </Swipe>
      <Fold title="Full standings">
        <Standings recap={recap} />
        <Chips recap={recap} />
      </Fold>
      {recap.gauntlet.length > 0 && (
        <Fold title="Gauntlet results">
          <div className="[&>div]:!grid-cols-1"><Gauntlet rounds={recap.gauntlet} /></div>
        </Fold>
      )}
      <Thanks recap={recap} />
    </div>
  );
}
