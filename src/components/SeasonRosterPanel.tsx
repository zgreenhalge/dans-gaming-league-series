'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import EmptyState from './EmptyState';
import { RosterPlayerRow, useAddPlayerMenuItem } from './RosterPlayerRow';
import { AdminMenu, type AdminMenuItem } from './AdminMenu';
import { ArmedConfirmButton } from './ArmedConfirmButton';
import { SMALL_BUTTON_CLS, SMALL_GREEN_BUTTON_CLS } from './buttonStyles';
import { sendJsonRequest } from './sendJsonRequest';
import { useAsyncAction } from './useAsyncAction';
import { formatBuyIn } from '@/lib/season-buy-in';
import { GAUNTLET_MIN_QUALIFIERS, GAUNTLET_MAX_QUALIFIERS } from '@/lib/gauntlet-bracket';
import ErrorText from '@/components/ErrorText';
import SectionLabel from './SectionLabel';

interface RosterEntry {
  player_id: number;
  player_name: string;
  steam_avatar_url: string | null;
}

interface AllPlayer {
  id: number;
  name: string;
}

interface Props {
  seasonId: number;
  roster: RosterEntry[];
  allPlayers: AllPlayer[];
  isAdmin: boolean;
  currentPlayerId: number | null;
  buyInAmount: number | null;
  /** Closed to player signups. */
  locked: boolean;
  /** The schedule is confirmed. */
  scheduled: boolean;
  /** A game has been played, so a roster change deletes played matches. */
  live: boolean;
  /** A draft, confirmed schedule or gauntlet bracket exists, which any roster change voids. Read for
   *  admins only. */
  hasSchedule: boolean;
}

/** Roster editor for a season's `season_players` — every viewer signed in as a player, an admin
 * included, gets the same Join / Leave Season button for themselves, which a locked roster replaces
 * with "Signups closed" for everyone but admins. An admin manages everyone else from `AdminMenu`s:
 * one on each other player's row (Remove) and one on the roster header (Add player…, and locking or
 * reopening signups). Rendered on the season page until the schedule is confirmed, and on
 * the admin roster page until the season is over (the API enforces the same gates). Every change voids the season's
 * schedule, so once there is one an admin confirms each change. In a live season that change deletes played matches too, and says so. The season's buy-in, when set, shows
 * in the header so players see the cost before joining. */
export function SeasonRosterPanel({ seasonId, roster, allPlayers, isAdmin, currentPlayerId, buyInAmount, locked, scheduled, live, hasSchedule }: Props) {
  const voidsSchedule = isAdmin && (hasSchedule || live);
  // What a confirmed change deletes, as the controls name it.
  const voided = live ? 'delete played matches' : 'void schedule';
  const cost = live
    ? 'deletes every match of the season, played ones included, with their stats and ratings. This can\u2019t be undone.'
    : 'voids the schedule and gauntlet bracket. Generate the schedule again afterwards.';
  const router = useRouter();
  const { busy: writing, error, run } = useAsyncAction();
  const [refreshing, startTransition] = useTransition();
  // One gate for every control: nothing else can start while a roster write or the refresh after
  // it is in flight, so `target` always names the one running write.
  const busy = writing || refreshing;
  // The player whose write is running, held through the refresh so their label doesn't flip back early.
  const [target, setTarget] = useState<number | null>(null);
  const pending = busy ? target : null;

  const rosterIds = new Set(roster.map((r) => r.player_id));
  const selfOnRoster = currentPlayerId != null && rosterIds.has(currentPlayerId);
  // The viewer's own place on the roster is the Join / Leave Season button's, so the picker leaves them out.
  const pickerExcludeIds = currentPlayerId == null ? rosterIds : new Set([...rosterIds, currentPlayerId]);
  // Admin-only: players joining/leaving don't need to see gauntlet-planning warnings.
  const gauntletSizeUnsupported =
    isAdmin && roster.length > 0 && (roster.length < GAUNTLET_MIN_QUALIFIERS || roster.length > GAUNTLET_MAX_QUALIFIERS);

  function mutate(playerId: number, method: 'POST' | 'DELETE') {
    setTarget(playerId);
    return run(async () => {
      await sendJsonRequest(method, `/api/seasons/${seasonId}/players`, { player_id: playerId, ...(live && { void_played: true }) });
      startTransition(() => router.refresh());
    });
  }

  function setLocked(next: boolean) {
    setTarget(null);
    return run(async () => {
      await sendJsonRequest('PATCH', `/api/seasons/${seasonId}/roster-lock`, { locked: next });
      startTransition(() => router.refresh());
    });
  }

  // The roster's admin actions: Add player… opens the player picker in the menu.
  const addPlayerItem = useAddPlayerMenuItem({
    players: allPlayers,
    excludeIds: pickerExcludeIds,
    placeholder: 'Add a player…',
    busy,
    warning: voidsSchedule ? `Adding a player ${cost}` : undefined,
    actions: [
      {
        label: voidsSchedule ? `Add and ${voided}` : 'Add',
        onAdd: (playerId) => mutate(playerId, 'POST'),
        activeCls: `${SMALL_GREEN_BUTTON_CLS} disabled:opacity-40`,
        idleCls: `${SMALL_BUTTON_CLS} disabled:opacity-40`,
      },
    ],
  });

  // A row's Remove runs at once, unless it voids a schedule: then it asks first, inside the menu.
  function removeItem(playerId: number): AdminMenuItem {
    const remove = () => mutate(playerId, 'DELETE');
    if (!voidsSchedule) return { label: 'Remove', onSelect: remove, disabled: busy, danger: true };
    return {
      label: 'Remove',
      disabled: busy,
      danger: true,
      content: () => (
        <div className="flex flex-col items-start gap-2">
          <p className="text-[12px] text-[var(--color-accent-amber-fg)]">
            Removing a player {cost}
          </p>
          <ArmedConfirmButton
            onConfirm={remove}
            busy={busy}
            error={error}
            triggerLabel="Remove"
            confirmLabel={`Remove and ${voided}`}
            busyLabel="Removing…"
            variant="danger"
          />
        </div>
      ),
    };
  }

  const selfMethod = selfOnRoster ? 'DELETE' : 'POST';
  const selfLabel = selfOnRoster ? 'Leave Season' : 'Join Season';

  return (
    <div className="border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)]">
      <div className="px-4 py-3 border-b border-[var(--color-border-tertiary)] flex flex-wrap items-center justify-between gap-3">
        <SectionLabel>
          Roster · {roster.length} {roster.length === 1 ? 'player' : 'players'}
          {buyInAmount != null && <> · Buy-in {formatBuyIn(buyInAmount)}</>}
        </SectionLabel>
        <div className="flex items-center gap-2 shrink-0">
          {locked && !scheduled && <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">Signups closed</span>}
          {currentPlayerId != null && (isAdmin || !locked) && (
            voidsSchedule ? (
              <ArmedConfirmButton
                onConfirm={() => mutate(currentPlayerId, selfMethod)}
                busy={busy}
                triggerLabel={selfLabel}
                confirmLabel={`${selfOnRoster ? 'Leave' : 'Join'} and ${voided}`}
                busyLabel="…"
                variant="danger"
              />
            ) : (
              <button
                type="button"
                onClick={() => mutate(currentPlayerId, selfMethod)}
                disabled={busy}
                className={`${selfOnRoster ? SMALL_BUTTON_CLS : SMALL_GREEN_BUTTON_CLS} disabled:opacity-40`}
              >
                {pending === currentPlayerId ? '…' : selfLabel}
              </button>
            )
          )}
          {isAdmin && (
            <AdminMenu
              label="Roster admin actions"
              items={
                scheduled
                  ? [addPlayerItem]
                  : [addPlayerItem, { label: locked ? 'Reopen signups' : 'Lock signups', onSelect: () => setLocked(!locked), disabled: busy }]
              }
            />
          )}
        </div>
      </div>

      {scheduled && (
        <div className="px-4 py-2 border-b border-[var(--color-accent-amber-border)] bg-[var(--color-accent-amber-bg)] text-[12px] text-[var(--color-accent-amber-fg)]">
          {live ? 'Games have been played. Changing the roster deletes them.' : 'Signups are over. Changing the roster voids the schedule.'}
        </div>
      )}

      {gauntletSizeUnsupported && (
        <div className="px-4 py-2 border-b border-[var(--color-accent-amber-border)] bg-[var(--color-accent-amber-bg)] text-[12px] text-[var(--color-accent-amber-fg)]">
          {roster.length} {roster.length === 1 ? 'player' : 'players'} won&apos;t produce an automated gauntlet
          bracket (needs {GAUNTLET_MIN_QUALIFIERS}–{GAUNTLET_MAX_QUALIFIERS}) — a gauntlet will need to be built
          by hand once the season ends.
        </div>
      )}

      {roster.length === 0 ? (
        <EmptyState message="No players on the roster yet." className="px-4 py-3" />
      ) : (
        roster.map((r) => {
          const isMe = r.player_id === currentPlayerId;
          return (
            <RosterPlayerRow key={r.player_id} playerId={r.player_id} name={r.player_name} avatarUrl={r.steam_avatar_url} isMe={isMe}>
              {/* An admin's own row has no menu: their Leave Season button covers it. */}
              {isAdmin && !isMe && (
                <div className="flex items-center gap-2 shrink-0">
                  {pending === r.player_id && <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">…</span>}
                  <AdminMenu
                    label={`Admin actions for ${r.player_name}`}
                    items={[removeItem(r.player_id)]}
                  />
                </div>
              )}
            </RosterPlayerRow>
          );
        })
      )}
      <ErrorText error={error} size={12} className="px-4 pb-3" />
    </div>
  );
}
