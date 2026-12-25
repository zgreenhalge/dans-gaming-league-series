// The recap as a broadcast package: every section stacked in order, storyline cards between them.

import type { SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { Chips, Gauntlet, Masthead, QuickHits, Section, Standings, Stories, Superlative, Thanks } from './shared';

export function BroadcastLayout({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults }) {
  const voted = superlatives.superlatives.filter((s) => s.totalVotes > 0);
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
      <Thanks recap={recap} />
    </div>
  );
}
