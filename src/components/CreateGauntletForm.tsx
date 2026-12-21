'use client';

import { useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { PlayoffsSettingsEditor } from './PlayoffsSettingsEditor';
import EmptyState from './EmptyState';
import { ADMIN_PRIMARY_BUTTON_CLS } from './buttonStyles';
import { playoffsIssues, type PlayoffsSettings } from '@/lib/playoffs-format';
import ErrorText from '@/components/ErrorText';
import FieldLabel from './FieldLabel';
import { routeError } from '@/lib/util';

interface Props {
  seasons: { id: number; name: string }[];
}

/** The field the gauntlet is planned for and the settings being edited for it. */
type Draft = { fieldSize: number; settings: PlayoffsSettings };

export function CreateGauntletForm({ seasons }: Props) {
  const router = useRouter();
  const seasonFieldId = useId();
  const startDateFieldId = useId();
  const [seasonId, setSeasonId] = useState<number | ''>(seasons[0]?.id ?? '');
  const [startDate, setStartDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Set once the standard settings have been fetched — the admin edits them and sees the bracket they
  // make; nothing is written to the DB until the admin confirms it.
  const [preview, setPreview] = useState<Draft | null>(null);

  // Falls back to the first eligible season whenever `seasonId` no longer names one in the current
  // `seasons` list — most notably right after a build, when `router.refresh()` drops the just-built
  // season from `seasons` and the previously selected id would otherwise dangle.
  const selectedSeasonId = seasons.some((s) => s.id === seasonId) ? seasonId : (seasons[0]?.id ?? '');

  async function loadPreview() {
    if (!selectedSeasonId) return;
    setError(null);
    setPreviewing(true);
    try {
      const res = await fetch(`/api/seasons/${selectedSeasonId}/gauntlet/preview`, { method: 'POST' });
      if (!res.ok) {
        setError(await routeError(res, 'Failed to preview the gauntlet bracket.'));
        return;
      }
      const body = (await res.json()) as Draft;
      setPreview({ fieldSize: body.fieldSize, settings: body.settings });
    } finally {
      setPreviewing(false);
    }
  }

  async function confirm() {
    if (!selectedSeasonId || !preview) return;
    setError(null);
    setConfirming(true);
    try {
      const res = await fetch(`/api/seasons/${selectedSeasonId}/gauntlet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start_date: startDate || null, settings: preview.settings }),
      });
      if (!res.ok) {
        setError(await routeError(res, 'Failed to build the gauntlet bracket.'));
        return;
      }
      // Nothing left to preview — the built season now shows up under "Existing Gauntlets" once the
      // page's server data refreshes, so there's no separate "just built" state to hold onto here.
      setPreview(null);
      router.refresh();
    } finally {
      setConfirming(false);
    }
  }

  function cancelPreview() {
    setPreview(null);
    setError(null);
  }

  if (preview) {
    const playable = playoffsIssues(preview.fieldSize, preview.settings).length === 0;
    return (
      <div className="flex flex-col gap-4">
        <div className="border border-[var(--color-accent-amber-border)] bg-[var(--color-accent-amber-bg)] px-4 py-3">
          <div className="tracked text-[10px] text-[var(--color-accent-amber-fg)] mb-1">Preview — Nothing Saved Yet</div>
          <div className="font-mono text-[12px] text-[var(--color-text-primary)]">
            The standard gauntlet for {preview.fieldSize} players. Change the settings to see the bracket they make.
          </div>
        </div>
        <PlayoffsSettingsEditor
          fieldSize={preview.fieldSize}
          settings={preview.settings}
          onChange={(settings) => setPreview({ ...preview, settings })}
        />
        <ErrorText error={error} size={12} />
        <div className="flex gap-3">
          <button
            type="button"
            onClick={confirm}
            disabled={confirming || !playable}
            className={`${ADMIN_PRIMARY_BUTTON_CLS} disabled:opacity-40`}
          >
            {confirming ? 'Saving…' : 'Confirm & Build'}
          </button>
          <button
            type="button"
            onClick={cancelPreview}
            disabled={confirming}
            className="tracked text-[11px] font-semibold px-4 py-2.5 border border-[var(--color-border-primary)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:border-[var(--color-border-secondary)] transition-colors disabled:opacity-40"
          >
            Cancel
          </button>
        </div>
        <div className="flex flex-col gap-1">
          <div className="tracked text-[9px] text-[var(--color-text-secondary)]">
            Doesn&apos;t fit? Build a custom bracket by hand instead — it opens pre-loaded with the
            standard shape:
          </div>
          <Link
            href={`/admin/seasons/gauntlet/manual/${selectedSeasonId}`}
            className="font-mono text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] underline decoration-dotted w-fit"
          >
            Build manually →
          </Link>
        </div>
      </div>
    );
  }

  if (seasons.length === 0) {
    return (
      <EmptyState message="No active seasons are eligible — either nothing is ACTIVE, or every active season already has a gauntlet." />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {seasons.length > 1 && (
        <div>
          <FieldLabel htmlFor={seasonFieldId} className="mb-2">Season</FieldLabel>
          <select
            id={seasonFieldId}
            value={selectedSeasonId}
            onChange={(e) => setSeasonId(Number(e.target.value))}
            className="w-full font-mono text-[13px] px-3 py-2 border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-text-secondary)]"
          >
            {seasons.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <FieldLabel htmlFor={startDateFieldId} className="mb-2">Start Date (optional)</FieldLabel>
        <input
          id={startDateFieldId}
          type="date"
          value={startDate}
          onChange={(e) => setStartDate(e.target.value)}
          className="font-mono text-[13px] px-3 py-2 border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)] focus:outline-none focus:border-[var(--color-text-secondary)]"
        />
      </div>

      <ErrorText error={error} size={12} />

      <button
        type="button"
        onClick={loadPreview}
        disabled={previewing || !selectedSeasonId}
        className={`${ADMIN_PRIMARY_BUTTON_CLS} disabled:opacity-40 self-start`}
      >
        {previewing ? 'Loading Preview…' : 'Preview Bracket'}
      </button>
    </div>
  );
}
