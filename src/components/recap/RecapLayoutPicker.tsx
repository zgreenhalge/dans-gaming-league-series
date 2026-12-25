'use client';

// Switches the Recap tab between its server-rendered layouts; `?layout=` names the showing one.

import type { ReactNode } from 'react';
import TabBar from '../TabBar';
import { resolveTab, useTabState } from '../useTabState';
import { tabCls } from '@/lib/util';

const KEYS = ['broadcast', 'trophy', 'slides'] as const;
type LayoutKey = (typeof KEYS)[number];

export function RecapLayoutPicker({ layouts }: { layouts: { key: LayoutKey; label: string; content: ReactNode }[] }) {
  const [rawLayout, setLayout] = useTabState(KEYS, 'broadcast', 'layout');
  const layout = resolveTab(rawLayout, layouts);
  return (
    <div className="flex flex-col gap-6">
      <TabBar>
        {layouts.map((l) => (
          <button key={l.key} role="tab" aria-selected={layout === l.key} onClick={() => setLayout(l.key)} className={tabCls(layout === l.key, { compact: true })}>
            {l.label}
          </button>
        ))}
      </TabBar>
      {layouts.find((l) => l.key === layout)?.content}
    </div>
  );
}
