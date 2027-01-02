'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AddPlayerSelect } from './RosterPlayerRow';
import { FORM_INPUT_CLS } from './ArmedConfirmButton';
import { SMALL_BUTTON_CLS } from './buttonStyles';
import { sendJsonRequest } from './sendJsonRequest';
import { useAsyncAction } from './useAsyncAction';
import ErrorText from '@/components/ErrorText';

interface Props {
  seasonId: number;
  seasonName: string;
  roster: { player_id: number; player_name: string }[];
}

/** An admin's emergency removal of a player from a live season, which deletes the season's whole
 * schedule. It stays folded away until asked for, and confirms only once the season's name is typed
 * (the route checks the same). */
export function EmergencyRemoval({ seasonId, seasonName, roster }: Props) {
  const router = useRouter();
  const { busy: writing, error, run } = useAsyncAction();
  const [refreshing, startTransition] = useTransition();
  const busy = writing || refreshing;
  const [open, setOpen] = useState(false);
  const [playerId, setPlayerId] = useState('');
  const [typedName, setTypedName] = useState('');

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={SMALL_BUTTON_CLS}>
        Emergency player removal…
      </button>
    );
  }

  const players = roster.map((r) => ({ id: r.player_id, name: r.player_name }));

  function remove() {
    return run(async () => {
      await sendJsonRequest('POST', `/api/seasons/${seasonId}/players/void-removal`, {
        player_id: Number(playerId),
        season_name: typedName,
      });
      startTransition(() => router.refresh());
    });
  }

  return (
    <div className="flex flex-col items-start gap-3 p-4 border border-[var(--color-accent-red-border)] bg-[var(--color-bg-primary)]">
      <p className="text-[13px] text-[var(--color-accent-red-fg)]">
        This deletes every match of {seasonName}, played ones included, with their scores, stats and ratings, and the
        gauntlet. It can&apos;t be undone. The schedule is then generated again for the remaining players.
      </p>
      <AddPlayerSelect players={players} excludeIds={new Set()} value={playerId} onChange={setPlayerId} placeholder="Player to remove…" />
      <label className="flex flex-col gap-1 font-mono text-[11px] text-[var(--color-text-secondary)]">
        Type “{seasonName}” to confirm
        <input value={typedName} onChange={(e) => setTypedName(e.target.value)} className={FORM_INPUT_CLS} />
      </label>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={remove}
          disabled={busy || !playerId || typedName !== seasonName}
          className={`${SMALL_BUTTON_CLS} disabled:opacity-40`}
        >
          {busy ? 'Removing…' : 'Remove and delete the schedule'}
        </button>
        <button type="button" onClick={() => setOpen(false)} disabled={busy} className={SMALL_BUTTON_CLS}>
          Cancel
        </button>
      </div>
      <ErrorText error={error} />
    </div>
  );
}
