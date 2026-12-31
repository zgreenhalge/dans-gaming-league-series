// The season recap: every section stacked in order, the storyline slides and the subplots each
// gathered into a stack and the winning margins in their own section.

import type { RecapStory, SeasonRecapView, SuperlativeResults } from '@/lib/queries';
import { Chips, Masthead, QuickHits, Section, Standings, StatTiles, StorySlide, Superlative, Thanks, Timeline } from './shared';
import { SlideStack } from './SlideStack';

function Deck({ title, stories }: { title: string; stories: RecapStory[] }) {
  if (stories.length === 0) return null;
  return (
    <Section title={title}>
      <SlideStack labels={stories.map((s) => s.title)}>
        {stories.map((story, i) => (
          <StorySlide key={story.title} story={story} position={i + 1} total={stories.length} />
        ))}
      </SlideStack>
    </Section>
  );
}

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
      <Deck title="Highlights" stories={recap.stories} />
      {recap.quickHits.length > 0 && (
        <Section title="Quick Hits">
          <QuickHits recap={recap} />
        </Section>
      )}
      <Deck title="Call Outs" stories={recap.subplots} />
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
