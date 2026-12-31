'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArmedConfirmButton } from './ArmedConfirmButton';
import { useAsyncAction } from './useAsyncAction';
import { DiscordThreadPublisher } from './DiscordThreadPublisher';
import { PlayoffsSettingsEditor, VETO_CHOICES } from './PlayoffsSettingsEditor';
import { Choice } from './FormatSettingsFields';
import type { VetoFormatName } from '@/lib/veto';
import { ADMIN_PRIMARY_BUTTON_CLS } from './buttonStyles';
import ErrorText from '@/components/ErrorText';
import { routeError } from '@/lib/util';
import { defaultPlayoffsSettings, pairingAndVeto, playoffsIssues, type PlayoffsPhase, type PlayoffsSettings } from '@/lib/playoffs-format';

export interface GauntletRow {
  seasonId: number;
  seasonName: string;
  gauntletName: string;
  seeded: boolean;
  started: boolean;
  /** The season's current roster: the field a replaced bracket is planned for. */
  rosterSize: number;
  /** The gauntlet's current pick/ban format. */
  vetoFormat: VetoFormatName;
  /** The gauntlet's stored playoffs phase (`storedPlayoffsPhase()`), null when it stores none. */
  phase: PlayoffsPhase | null;
}

type SeedBands = { byes: string[]; playing: string[]; relegated: string[] };

/** The settings an unseeded gauntlet's editor starts from: its stored ones while they were planned
 *  for the current roster, else the standard gauntlet for that roster — keeping the pod pairing and
 *  pick/ban format of a bracket locked in from the pod editor. */
function startingSettings(season: GauntletRow): PlayoffsSettings | null {
  const { phase, rosterSize } = season;
  const standard = defaultPlayoffsSettings(rosterSize);
  if (phase?.shape === 'custom') return standard && { ...standard, ...pairingAndVeto(phase.settings) };
  if (phase?.fieldSize === rosterSize) return phase.settings;
  return standard;
}

/** Edits an unseeded gauntlet's playoffs settings and replaces its bracket with the one they make
 *  (`PUT /api/seasons/[id]/gauntlet`). A bracket locked in from the pod editor can instead keep its
 *  pods and take only the new pod pairing and pick/ban format (`keepShape`); replacing it needs a
 *  confirmation, since it discards the hand-built bracket. */
function GauntletSettingsPanel({ season, onClose }: { season: GauntletRow; onClose: () => void }) {
  const router = useRouter();
  const initial = startingSettings(season);
  const [settings, setSettings] = useState<PlayoffsSettings | null>(initial);
  const { busy, error, run } = useAsyncAction();
  if (!settings) {
    return <ErrorText error={`No gauntlet can be planned for ${season.rosterSize} players.`} className="mt-3" />;
  }
  const custom = season.phase?.shape === 'custom';
  const drifted = !custom && season.phase != null && season.phase.fieldSize !== season.rosterSize;
  const replaceBlocked = playoffsIssues(season.rosterSize, settings).length > 0;

  function save(keepShape: boolean) {
    return run(async () => {
      const res = await fetch(`/api/seasons/${season.seasonId}/gauntlet`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(keepShape ? { settings, keepShape } : { settings }),
      });
      if (!res.ok) throw new Error(await routeError(res, 'Failed to save the playoffs settings.'));
      onClose();
      router.refresh();
    });
  }

  return (
    <div className="mt-3 pt-3 border-t border-[var(--color-border-tertiary)] flex flex-col gap-4">
      {drifted && (
        <div className="font-mono text-[11px] text-[var(--color-accent-amber-fg)]">
          The bracket was planned for {season.phase!.fieldSize} players and the season now has {season.rosterSize}; these are the
          standard settings for {season.rosterSize}. Saving replans the bracket for the current roster.
        </div>
      )}
      {custom && (
        <div className="font-mono text-[11px] text-[var(--color-accent-amber-fg)]">
          This bracket was locked in from the pod editor (top {season.phase!.settings.qualifiers} qualify). Saving pick/ban
          and pairing keeps it; replacing it plans a new bracket from these settings and discards the hand-built one.
        </div>
      )}
      <PlayoffsSettingsEditor fieldSize={season.rosterSize} settings={settings} onChange={setSettings} />
      <ErrorText error={error} size={12} />
      <div className="flex items-center gap-3 flex-wrap">
        {custom ? (
          <>
            <button
              type="button"
              onClick={() => save(true)}
              disabled={busy}
              className={`${ADMIN_PRIMARY_BUTTON_CLS} disabled:opacity-40`}
            >
              {busy ? 'Saving…' : 'Save Pick/Ban & Pairing'}
            </button>
            {!replaceBlocked && (
              <ArmedConfirmButton
                onConfirm={() => save(false)}
                busy={busy}
                triggerLabel="Replace Bracket from Settings"
                confirmLabel="Discard the hand-built bracket"
                busyLabel="Replacing…"
                variant="danger"
              />
            )}
          </>
        ) : (
          <button
            type="button"
            onClick={() => save(false)}
            disabled={busy || replaceBlocked}
            className={`${ADMIN_PRIMARY_BUTTON_CLS} disabled:opacity-40`}
          >
            {busy ? 'Saving…' : 'Save & Replace Bracket'}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="font-mono text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Changes a seeded, unplayed gauntlet's pick/ban format (`PATCH /api/seasons/[id]/gauntlet`), the
 *  one setting a seeded gauntlet takes. */
function GauntletPickBanPanel({ season, onClose }: { season: GauntletRow; onClose: () => void }) {
  const router = useRouter();
  const [veto, setVeto] = useState(season.vetoFormat);
  const { busy, error, run } = useAsyncAction();

  function save() {
    return run(async () => {
      const res = await fetch(`/api/seasons/${season.seasonId}/gauntlet`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ veto }),
      });
      if (!res.ok) throw new Error(await routeError(res, 'Failed to save the pick/ban format.'));
      onClose();
      router.refresh();
    });
  }

  return (
    <div className="mt-3 pt-3 border-t border-[var(--color-border-tertiary)] flex flex-col gap-4">
      <Choice label="Pick/ban" options={VETO_CHOICES} value={veto} onChange={setVeto} />
      <div className="font-mono text-[11px] text-[var(--color-accent-amber-fg)]">
        Changing the format clears any pick/bans already entered for this gauntlet&apos;s matches.
      </div>
      <ErrorText error={error} size={12} />
      <div className="flex items-center gap-3 flex-wrap">
        <button
          type="button"
          onClick={save}
          disabled={busy || veto === season.vetoFormat}
          className={`${ADMIN_PRIMARY_BUTTON_CLS} disabled:opacity-40`}
        >
          {busy ? 'Saving…' : 'Save Pick/Ban'}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="font-mono text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function GauntletLifecycleRow({ season }: { season: GauntletRow }) {
  const router = useRouter();
  const [forceArmed, setForceArmed] = useState(false);
  const [forceConfirmText, setForceConfirmText] = useState('');
  const { busy, error, run } = useAsyncAction();
  const [seededResult, setSeededResult] = useState<SeedBands | null>(null);
  const [editingSettings, setEditingSettings] = useState(false);

  function seed() {
    return run(async () => {
      const res = await fetch(`/api/seasons/${season.seasonId}/gauntlet/seed`, { method: 'POST' });
      if (!res.ok) throw new Error(await routeError(res, 'Failed to seed gauntlet.'));
      const body = await res.json().catch(() => ({}));
      setSeededResult(body.seed_bands as SeedBands);
      router.refresh();
    });
  }

  function reset(force: boolean) {
    return run(async () => {
      const res = await fetch(`/api/seasons/${season.seasonId}/gauntlet`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      if (!res.ok) {
        setForceArmed(false);
        throw new Error(await routeError(res, 'Failed to reset gauntlet.'));
      }
      router.refresh();
    });
  }

  return (
    <div className="px-4 py-3 border-b border-[var(--color-border-tertiary)] last:border-b-0">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="font-display text-[14px] font-semibold">{season.gauntletName}</div>
          <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">
            {season.seasonName} —{' '}
            {season.started
              ? 'in progress'
              : season.seeded
                ? 'seeded, round 1 not yet played'
                : 'shape built, not yet seeded'}
          </div>
          <ErrorText error={error} className="mt-1" />
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            href={`/admin/seasons/gauntlet/manual/${season.seasonId}`}
            className="tracked text-[10px] font-semibold px-2 py-1 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-secondary)] transition-colors"
          >
            Manage Bracket
          </Link>
          {!season.seeded && !season.started && !editingSettings && (
            <button
              type="button"
              onClick={() => setEditingSettings(true)}
              className="tracked text-[10px] font-semibold px-2 py-1 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-secondary)] transition-colors"
            >
              Settings
            </button>
          )}
          {season.seeded && !season.started && !editingSettings && (
            <button
              type="button"
              onClick={() => setEditingSettings(true)}
              className="tracked text-[10px] font-semibold px-2 py-1 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-secondary)] transition-colors"
            >
              Pick/Ban
            </button>
          )}
          {!season.seeded && !season.started && (
            <button
              type="button"
              onClick={seed}
              disabled={busy}
              className="tracked text-[10px] font-semibold px-2 py-1 border border-[var(--color-accent-green-border)] bg-[var(--color-accent-green-bg)] text-[var(--color-accent-green-fg)] hover:brightness-110 transition-all disabled:opacity-40"
            >
              {busy ? 'Seeding…' : 'Seed Bracket'}
            </button>
          )}

          {season.started ? (
            !forceArmed && (
              <button
                type="button"
                onClick={() => setForceArmed(true)}
                className="font-mono text-[10px] text-[var(--color-text-secondary)] hover:text-[var(--color-accent-red-fg)] transition-colors underline decoration-dotted"
              >
                Force reset…
              </button>
            )
          ) : (
            // `error` is shown once already, next to the season name above — not passed here too.
            <ArmedConfirmButton
              onConfirm={() => reset(false)}
              busy={busy}
              triggerLabel="Reset"
              confirmLabel="Confirm Reset"
              busyLabel="Resetting…"
              variant="danger"
            />
          )}
        </div>
      </div>

      {editingSettings && !season.seeded && <GauntletSettingsPanel season={season} onClose={() => setEditingSettings(false)} />}
      {editingSettings && season.seeded && !season.started && (
        <GauntletPickBanPanel season={season} onClose={() => setEditingSettings(false)} />
      )}

      {forceArmed && (
        <div className="mt-3 pt-3 border-t border-[var(--color-accent-red-border)] flex flex-col gap-2">
          <div className="font-mono text-[11px] text-[var(--color-accent-red-fg)]">
            This gauntlet has already started. Force-resetting permanently discards every match and
            stat played in it — there is no undo. Type the gauntlet name to confirm:
          </div>
          <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">{season.gauntletName}</div>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              value={forceConfirmText}
              onChange={(e) => setForceConfirmText(e.target.value)}
              placeholder="Gauntlet name"
              className="font-mono text-[12px] px-2 py-1 border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-accent-red-border)]"
            />
            <button
              type="button"
              onClick={() => reset(true)}
              disabled={busy || forceConfirmText !== season.gauntletName}
              className="tracked text-[10px] font-semibold px-2 py-1 border border-[var(--color-accent-red-border)] bg-[var(--color-accent-red-bg)] text-[var(--color-accent-red-fg)] hover:brightness-110 transition-all disabled:opacity-40"
            >
              {busy ? 'Resetting…' : 'Force Delete'}
            </button>
            <button
              type="button"
              onClick={() => {
                setForceArmed(false);
                setForceConfirmText('');
              }}
              disabled={busy}
              className="font-mono text-[10px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {seededResult && (
        <div className="mt-3 pt-3 border-t border-[var(--color-border-tertiary)] flex flex-col gap-2">
          {seededResult.byes.length > 0 && (
            <div>
              <div className="tracked text-[9px] text-[var(--color-text-secondary)] mb-0.5">Bye to the final</div>
              <div className="font-mono text-[12px]">{seededResult.byes.join(', ')}</div>
            </div>
          )}
          <div>
            <div className="tracked text-[9px] text-[var(--color-text-secondary)] mb-0.5">Playing round 1</div>
            <div className="font-mono text-[12px]">{seededResult.playing.join(', ')}</div>
          </div>
          {seededResult.relegated.length > 0 && (
            <div>
              <div className="tracked text-[9px] text-[var(--color-text-secondary)] mb-0.5">Relegated</div>
              <div className="font-mono text-[12px]">{seededResult.relegated.join(', ')}</div>
            </div>
          )}
        </div>
      )}

      {season.seeded && (
        <div className="mt-3 pt-3 border-t border-[var(--color-border-tertiary)]">
          <DiscordThreadPublisher seasonId={season.seasonId} phase="playoffs" />
        </div>
      )}
    </div>
  );
}

/** Lists active seasons that already have a gauntlet, with per-row actions for wherever it is in its
 * lifecycle: an unseeded bracket (planned from settings or locked in from the pod editor) can have
 * its settings changed, be seeded (from the regular season's current leaderboard) or be reset; a
 * seeded one can change its pick/ban format until a game is played; every
 * row links to the pod editor; once any match has been scored, only a force reset is available. */
export function GauntletLifecycleList({ seasons }: { seasons: GauntletRow[] }) {
  return (
    <div className="border border-[var(--color-border-primary)] bg-[var(--color-bg-primary)]">
      {seasons.map((s) => (
        <GauntletLifecycleRow key={s.seasonId} season={s} />
      ))}
    </div>
  );
}
