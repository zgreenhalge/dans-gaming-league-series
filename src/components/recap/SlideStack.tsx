'use client';

import { Children, useRef, useState } from 'react';

/** Horizontal finger travel that counts as a swipe, in pixels. */
const SWIPE_PX = 50;

/** A deck of cards showing one at a time, switched by the arrows on its sides, the markers below or a
 *  swipe. The cards share one grid cell, so the deck is as tall as its tallest card and switching never
 *  moves the page. */
export function SlideStack({ labels, children }: { labels: string[]; children: React.ReactNode }) {
  const [active, setActive] = useState(0);
  const touchX = useRef<number | null>(null);
  const slides = Children.toArray(children);
  const step = (by: number) => setActive((i) => (i + by + slides.length) % slides.length);
  const arrow = (by: number, label: string, glyph: string, side: string) => (
    <button
      type="button"
      aria-label={label}
      onClick={() => step(by)}
      className={`absolute ${side} top-1/2 -translate-y-1/2 size-11 rounded-full border-[3px] border-[var(--color-bg-primary)] bg-[var(--color-site-accent)] text-[var(--color-bg-primary)] shadow-lg font-display text-[28px] leading-none pb-1 cursor-pointer transition-transform hover:scale-110`}
    >
      {glyph}
    </button>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="relative mx-3.5 mb-3.5">
        {/* The rest of the deck, peeking out behind the top card. */}
        <div aria-hidden className="absolute inset-0 translate-x-3 translate-y-3.5 bg-[var(--color-t)] opacity-35" />
        <div aria-hidden className="absolute inset-0 translate-x-1.5 translate-y-[7px] bg-[var(--color-ct)] opacity-55" />
        <div
          className="relative grid touch-pan-y"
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
        {arrow(-1, 'Previous card', '‹', '-left-5')}
        {arrow(1, 'Next card', '›', '-right-5')}
      </div>
      <div className="flex flex-wrap justify-center">
        {labels.map((label, i) => (
          <button key={label} type="button" aria-label={label} aria-current={i === active} onClick={() => setActive(i)} className="px-1 py-2 cursor-pointer">
            <span className={`block h-1.5 ${i === active ? 'w-6 bg-[var(--color-site-accent)]' : 'w-2.5 bg-[var(--color-border-primary)]'}`} />
          </button>
        ))}
      </div>
    </div>
  );
}
