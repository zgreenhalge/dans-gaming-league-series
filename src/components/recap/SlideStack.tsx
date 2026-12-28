'use client';

import { Children, useRef, useState } from 'react';

/** Horizontal finger travel that counts as a swipe, in pixels. */
const SWIPE_PX = 50;

/** One slide at a time, switched by the arrows, the markers or a swipe. The slides share one grid cell,
 *  so the stack is as tall as its tallest slide and switching never moves the page. */
export function SlideStack({ labels, children }: { labels: string[]; children: React.ReactNode }) {
  const [active, setActive] = useState(0);
  const touchX = useRef<number | null>(null);
  const slides = Children.toArray(children);
  const step = (by: number) => setActive((i) => (i + by + slides.length) % slides.length);
  const arrowCls = 'lift-card border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)] size-11 font-display text-[22px] leading-none';

  return (
    <div className="flex flex-col gap-3">
      <div
        className="grid touch-pan-y"
        onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
        onTouchEnd={(e) => {
          const moved = e.changedTouches[0].clientX - (touchX.current ?? e.changedTouches[0].clientX);
          if (Math.abs(moved) >= SWIPE_PX) step(moved < 0 ? 1 : -1);
        }}
      >
        {slides.map((slide, i) => (
          <div key={labels[i]} className={`[grid-area:1/1] min-w-0 grid ${i === active ? '' : 'invisible'}`}>
            {slide}
          </div>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <button type="button" aria-label="Previous card" onClick={() => step(-1)} className={arrowCls}>‹</button>
        <div className="flex flex-wrap justify-center">
          {labels.map((label, i) => (
            <button key={label} type="button" aria-label={label} aria-current={i === active} onClick={() => setActive(i)} className="p-2">
              <span className={`block size-2.5 ${i === active ? 'bg-[var(--color-site-accent)]' : 'bg-[var(--color-border-primary)]'}`} />
            </button>
          ))}
        </div>
        <button type="button" aria-label="Next card" onClick={() => step(1)} className={arrowCls}>›</button>
      </div>
    </div>
  );
}
