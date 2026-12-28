// The season recap: every section stacked in order, with a slide of a standout storyline ahead of it
// and any storyline cards after it.

import type { RecapStory, SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { Chips, Masthead, QuickHits, Section, Standings, Stories, StorySlide, Superlative, Thanks, Timeline } from './shared';

export function SeasonRecapPanel({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults }) {
  const voted = superlatives.superlatives.filter((s) => s.totalVotes > 0);
  const { season, halves, performances } = recap.stories;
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
      {recap.timeline.length > 0 && (
        <Section title="How It Unfolded">
          <Timeline events={recap.timeline} />
        </Section>
      )}
      {/* The half-season comparisons sit together. */}
      {halves.map((story, i) => <StorySlide key={story.title} story={story} tint={[2, 1, 0][i]} />)}
      <Section title="Superlatives" subtitle="Voted for by the players">
        <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(250px,1fr))] items-start">
          {voted.map((s) => <Superlative key={s.id} superlative={s} />)}
        </div>
      </Section>
      {lead(performances, 3)}
      <Section title="Quick Hits">
        <QuickHits recap={recap} />
      </Section>
      <Stories stories={performances.slice(1)} />
      <Thanks recap={recap} />
    </div>
  );
}
