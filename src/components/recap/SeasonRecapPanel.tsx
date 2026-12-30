// The season recap: every section stacked in order, the storyline slides and the subplots each
// gathered into a stack and the winning margins in their own section.

import type { SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { Chips, Masthead, QuickHits, Section, Standings, StatTiles, StorySlide, SubplotSlide, Superlative, Thanks, Timeline } from './shared';
import { SlideStack } from './SlideStack';

export function SeasonRecapPanel({ recap, superlatives }: { recap: SeasonRecapView; superlatives: SuperlativeResults | null }) {
  const voted = superlatives?.superlatives.filter((s) => s.totalVotes > 0) ?? [];
  return (
    <div className="flex flex-col gap-10">
      <Masthead recap={recap} />
      {recap.standings.length > 0 && (
        <Section title="The Season">
          <Chips recap={recap} />
          <Standings recap={recap} />
        </Section>
      )}
      {recap.margin && (
        <Section title="The Games" subtitle={recap.margin.subtitle}>
          <StatTiles tiles={recap.margin.tiles} />
        </Section>
      )}
      {recap.timeline.length > 0 && (
        <Section title="How It Unfolded">
          <Timeline events={recap.timeline} />
        </Section>
      )}
      {recap.stories.length > 0 && (
        <Section title="Highlights">
          <SlideStack labels={recap.stories.map((s) => s.title)}>
            {recap.stories.map((story, i) => (
              <StorySlide key={story.title} story={story} position={i + 1} total={recap.stories.length} />
            ))}
          </SlideStack>
        </Section>
      )}
      {recap.subplots.length > 0 && (
        <Section title="Subplots">
          <SlideStack labels={recap.subplots.map((s) => s.title)}>
            {recap.subplots.map((subplot, i) => (
              <SubplotSlide key={subplot.title} subplot={subplot} position={i + 1} total={recap.subplots.length} />
            ))}
          </SlideStack>
        </Section>
      )}
      {recap.quickHits.length > 0 && (
        <Section title="Quick Hits">
          <QuickHits recap={recap} />
        </Section>
      )}
      {voted.length > 0 && (
        <Section title="Superlatives" subtitle="Voted for by the players">
          <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(250px,1fr))] items-start">
            {voted.map((s) => <Superlative key={s.id} superlative={s} />)}
          </div>
        </Section>
      )}
      <Thanks recap={recap} />
    </div>
  );
}
