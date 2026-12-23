'use client';

// Admin controls on a player's profile: a button that opens a modal for linking or unlinking that
// player's Discord and Steam accounts by id (`PATCH /api/players/[id]`). An id can only be set while
// that account is unlinked, so changing one goes through Unlink, which also cleans up after the old
// account (the Discord name role, the cached Steam nickname and avatar). Admins can't unlink their
// own Steam account, since that is what they sign in with.

import { useId, useState } from 'react';
import Modal from './Modal';
import ErrorText from './ErrorText';
import FieldLabel from './FieldLabel';
import SectionLabel from './SectionLabel';
import { ArmedConfirmButton, FORM_INPUT_CLS } from './ArmedConfirmButton';
import { SMALL_BUTTON_CLS, SMALL_GREEN_BUTTON_CLS } from './buttonStyles';
import { copyClaimLink } from './copyClaimLink';
import { useAsyncAction } from './useAsyncAction';
import { useRefreshingAction } from './useRefreshingAction';
import { DISCORD_ID_RE, STEAM_ID_RE } from '@/lib/util';

/** One account's section: its Unlink button when linked, otherwise the id input and Link. */
function AccountRow({
  playerId,
  label,
  field,
  linkedAs,
  idPattern,
  placeholder,
  hint,
  unlinkBlocked,
}: {
  playerId: number;
  label: string;
  field: 'discord_id' | 'steam_id';
  /** What the account is linked as, or `null` when unlinked. */
  linkedAs: string | null;
  idPattern: RegExp;
  placeholder: string;
  hint: string;
  /** Why this account can't be unlinked, shown in place of the Unlink button. */
  unlinkBlocked?: string;
}) {
  const { busy, error, act } = useRefreshingAction();
  const [value, setValue] = useState('');
  const inputId = useId();
  const id = value.trim();
  const patch = (next: string | null) => act('PATCH', `/api/players/${playerId}`, { [field]: next });

  return (
    <section className="flex flex-col gap-1.5">
      {linkedAs !== null ? (
        <>
          <SectionLabel>{label}</SectionLabel>
          <div className="flex items-center justify-between gap-3">
            <span className="font-mono text-[12px] min-w-0 truncate">{linkedAs}</span>
            {!unlinkBlocked && (
              <ArmedConfirmButton
                onConfirm={() => patch(null)}
                busy={busy}
                triggerLabel={`Unlink ${label}`}
                confirmLabel="Confirm unlink"
                busyLabel="Unlinking…"
                variant="danger"
              />
            )}
          </div>
          {unlinkBlocked && <p className="font-mono text-[11px] text-[var(--color-text-secondary)]">{unlinkBlocked}</p>}
        </>
      ) : (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={async (e) => {
            e.preventDefault();
            // A refused id stays in the box to be corrected.
            if (await patch(id)) setValue('');
          }}
        >
          <FieldLabel htmlFor={inputId}>{label}</FieldLabel>
          <div className="flex items-center gap-2">
            <input
              id={inputId}
              type="text"
              inputMode="numeric"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={placeholder}
              className={`${FORM_INPUT_CLS} min-w-0 flex-1`}
            />
            <button
              type="submit"
              disabled={busy || !idPattern.test(id)}
              aria-label={`Link ${label}`}
              className={`${SMALL_GREEN_BUTTON_CLS} disabled:opacity-40`}
            >
              {busy ? 'Linking…' : 'Link'}
            </button>
          </div>
          <p className="font-mono text-[11px] text-[var(--color-text-secondary)]">{hint}</p>
        </form>
      )}
      <ErrorText error={error} />
    </section>
  );
}

function ClaimLink({ playerId }: { playerId: number }) {
  const { busy, error, run } = useAsyncAction();
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex flex-col gap-1.5">
      <button
        onClick={() => {
          setCopied(false);
          run(async () => {
            await copyClaimLink(playerId);
            setCopied(true);
          });
        }}
        disabled={busy}
        className={`${SMALL_BUTTON_CLS} self-start disabled:opacity-40`}
      >
        {busy ? 'Copying…' : copied ? 'Copied ✓' : 'Copy claim link'}
      </button>
      <ErrorText error={error} className="break-all" />
    </div>
  );
}

export default function AdminAccountLinks({
  playerId,
  playerName,
  discordId,
  steamId,
  steamNickname,
  isSelf,
}: {
  playerId: number;
  playerName: string;
  discordId: string | null;
  steamId: string | null;
  steamNickname: string | null;
  isSelf: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button onClick={() => setOpen(true)} className={SMALL_BUTTON_CLS}>
        Manage accounts
      </button>
      {open && (
        <Modal
          onClose={() => setOpen(false)}
          ariaLabel={`Linked accounts for ${playerName}`}
          panelClassName="bg-[var(--color-bg-primary)] border border-[var(--color-border-primary)] rounded-lg p-6 w-full max-w-sm mx-4 shadow-xl flex flex-col gap-5"
        >
          <h2 className="font-display font-bold text-[18px]">{playerName}&apos;s accounts</h2>
          <AccountRow
            playerId={playerId}
            label="Discord"
            field="discord_id"
            linkedAs={discordId}
            idPattern={DISCORD_ID_RE}
            placeholder="Discord user ID"
            hint="Turn on Developer Mode in Discord, then right-click the player and choose Copy User ID."
          />
          <AccountRow
            playerId={playerId}
            label="Steam"
            field="steam_id"
            linkedAs={steamId && [steamNickname, steamId].filter(Boolean).join(' · ')}
            idPattern={STEAM_ID_RE}
            placeholder="SteamID64"
            hint="17 digits."
            unlinkBlocked={isSelf ? "You can't unlink your own Steam account." : undefined}
          />
          {steamId === null && <ClaimLink playerId={playerId} />}
          <button onClick={() => setOpen(false)} className={`${SMALL_BUTTON_CLS} self-end`}>
            Close
          </button>
        </Modal>
      )}
    </>
  );
}
