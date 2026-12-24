'use client';

// Top-level tabs for a season page that has no gauntlet tab (`CombinedSeasonTabView` owns the bar
// when there is one): the season's own content plus the Recap / Survey / Superlatives tabs. With no feedback
// tab to show it renders the season content alone, so a season with nothing to ask or show keeps
// its plain layout.

import type { ReactNode } from 'react';
import TopTabBar, { type FeedbackTab } from './TopTabBar';
import { resolveTab, useTabState } from './useTabState';

type Key = 'season' | FeedbackTab['key'];
const KEYS: readonly Key[] = ['season', 'recap', 'survey', 'superlatives'];

export function SeasonFeedbackTabs({ feedbackTabs, children }: { feedbackTabs: FeedbackTab[]; children: ReactNode }) {
  const [rawTab, setTab] = useTabState(KEYS, 'season', 'view');
  const tabs: { key: Key; label: string }[] = [
    { key: 'season', label: 'Season' },
    ...feedbackTabs,
  ];
  const tab = resolveTab(rawTab, tabs);

  if (feedbackTabs.length === 0) return <>{children}</>;

  return (
    <>
      <TopTabBar tabs={tabs} tab={tab} setTab={setTab} />
      {tab === 'season' ? children : feedbackTabs.find((t) => t.key === tab)?.content}
    </>
  );
}
