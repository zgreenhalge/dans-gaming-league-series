'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { toSentenceCase } from '@/lib/maps';
import { hasMapPool } from '@/lib/season-map-pool';
import { formatBuyIn } from '@/lib/season-buy-in';
import { fmtDateOnly } from '@/lib/util';
import { AdminMenu, type AdminMenuItem } from './AdminMenu';
import { SeasonStartDateForm } from './SeasonStartDateForm';
import { SeasonMapPoolForm } from './SeasonMapPoolForm';
import { SeasonBuyInForm } from './SeasonBuyInForm';

/** The regular-season half of `SeasonSetupDetails`: the map pool and buy-in lines. */
interface RegularSetup {
  mapPool: string[] | null;
  knownMaps: string[];
  buyInAmount: number | null;
  /** False once the schedule is generated: the buy-in is fixed from then on. */
  buyInEditable: boolean;
}

interface Props {
  seasonId: number;
  /** No game played and no schedule confirmed. */
  setupOpen: boolean;
  isAdmin: boolean;
  startDate: string | null;
  regular: RegularSetup;
}

type Editing = 'startDate' | 'mapPool' | 'buyIn';

const LINE_CLS = 'font-mono text-[11px] text-[var(--color-text-secondary)]';
const TBD = <span className="opacity-60">TBD</span>;

/** A season's setup, under its title: when it starts and, for a regular season, its map pool and
 * buy-in, each TBD until set. Everyone sees the same lines. An admin also gets one `AdminMenu` beside
 * them for the season's setup: each Set / Edit item opens that line's editor in place of the line.
 * Renders nothing once setup is closed. */
export function SeasonSetupDetails({ seasonId, setupOpen, isAdmin, startDate, regular }: Props) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [editing, setEditing] = useState<Editing | null>(null);

  if (!setupOpen) return null;

  function done(saved: boolean) {
    setEditing(null);
    if (saved) startTransition(() => router.refresh());
  }

  // Every item is held while an editor is open (switching would drop its unsaved draft) and while a
  // save's refresh is pending (the lines and a reopened editor would show the old values).
  const held = editing !== null || refreshing;
  const editItem = (label: string, which: Editing): AdminMenuItem => ({
    label,
    onSelect: () => setEditing(which),
    disabled: held,
  });
  const items: AdminMenuItem[] = [editItem(startDate ? 'Edit start date…' : 'Set start date…', 'startDate')];
  items.push(editItem(hasMapPool(regular.mapPool) ? 'Edit map pool…' : 'Set map pool…', 'mapPool'));
  if (regular.buyInEditable) items.push(editItem('Edit buy-in…', 'buyIn'));

  return (
    <div className="mt-2 flex items-start justify-between gap-3">
      <div className="flex flex-col gap-1.5 min-w-0 flex-1">
        {editing === 'startDate' ? (
          <SeasonStartDateForm seasonId={seasonId} startDate={startDate} onDone={done} />
        ) : (
          <span className={LINE_CLS}>Starts: {startDate ? fmtDateOnly(startDate, true) : TBD}</span>
        )}
        {editing === 'mapPool' ? (
          <SeasonMapPoolForm seasonId={seasonId} mapPool={regular.mapPool} knownMaps={regular.knownMaps} onDone={done} />
        ) : (
          <span className={LINE_CLS}>
            Maps: {hasMapPool(regular.mapPool) ? regular.mapPool!.map(toSentenceCase).join(', ') : TBD}
          </span>
        )}
        {editing === 'buyIn' ? (
          <SeasonBuyInForm seasonId={seasonId} buyInAmount={regular.buyInAmount} onDone={done} />
        ) : (
          <span className={LINE_CLS}>
            Buy-in: {regular.buyInAmount != null ? formatBuyIn(regular.buyInAmount) : TBD}
          </span>
        )}
      </div>
      {isAdmin && <AdminMenu label="Season setup admin actions" items={items} />}
    </div>
  );
}
