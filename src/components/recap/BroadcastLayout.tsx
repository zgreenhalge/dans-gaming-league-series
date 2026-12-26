// The recap as a broadcast package: every section stacked in order, each led by a slide of its
// standout figure, with the remaining storyline cards after it.

import type { RecapStory, SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { Chips, Gauntlet, Masthead, QuickHits, Section, Standings, Stories, StorySlide, Superlative, Thanks } from './shared';

export function BroadcastLayout({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults }) {
  const voted = superlatives.superlatives.filter((s) => s.totalVotes > 0);
  const { season, gauntlet, halves, performances } = recap.stories;
  const lead = (stories: RecapStory[], tint: number) => stories[0] && <StorySlide story={stories[0]} tint={tint} />;
  return (
    <div className="flex flex-col gap-10">
      <Masthead recap={recap} />
      {lead(season, 0)}
      <Section title="The Season">
        <Chips recap={recap} />
        <Standings recap={recap} />
      </Section>
      <Stories stories={season.slice(1)} />
      {recap.gauntlet.length > 0 && (
        <>
          {lead(gauntlet, 1)}
          <Section title="The Gauntlet">
            <Gauntlet rounds={recap.gauntlet} />
          </Section>
          <Stories stories={gauntlet.slice(1)} />
        </>
      )}
      {lead(halves, 2)}
      <Section title="Superlatives">
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(250px,1fr))] items-start">
          {voted.map((s) => <Superlative key={s.id} superlative={s} />)}
        </div>
      </Section>
      <Stories stories={halves.slice(1)} />
      {lead(performances, 3)}
      <Section title="Quick Hits">
        <QuickHits recap={recap} />
      </Section>
      <Stories stories={performances.slice(1)} />
      <Thanks recap={recap} />
    </div>
  );
}
