'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import ErrorText from './ErrorText';
import { ADMIN_PRIMARY_BUTTON_CLS } from './buttonStyles';
import { FormatSettingsFields, normalizeFormatSettings, type FormatSettingsInput } from './FormatSettingsFields';
import { sendJsonRequest } from './sendJsonRequest';
import { useAsyncAction } from './useAsyncAction';
import { formatEditIssues, type SeasonFormatSettings } from '@/lib/season-format';

/** Season-page form for admins: edits the format settings the season's next stage is planned from
 * (`PATCH /api/seasons/[id]/format-settings`). The `plannedWeeks` stages (week counts, in order) are
 * fixed; a change to the weeks or stages re-splits the weeks they leave over the stages after them.
 * Saving only changes the settings — nothing is planned until **Plan next stage**. */
export function SeasonFormatSettingsForm({
  seasonId,
  settings,
  plannedWeeks,
  rosterSize,
}: {
  seasonId: number;
  settings: SeasonFormatSettings;
  plannedWeeks: number[];
  rosterSize: number;
}) {
  const router = useRouter();
  const { busy, error, run } = useAsyncAction();
  const [chosen, setChosen] = useState<FormatSettingsInput>(settings);
  const next: SeasonFormatSettings = { ...normalizeFormatSettings(chosen, rosterSize).effective, seed: settings.seed };
  const issues = formatEditIssues(rosterSize, next, plannedWeeks);
  const plannedTotal = plannedWeeks.reduce((sum, count) => sum + count, 0);

  return (
    <details className="self-start">
      <summary className="cursor-pointer tracked text-[10px] text-[var(--color-text-secondary)]">Format settings</summary>
      <div className="mt-3 flex flex-col gap-4">
        <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">
          {plannedWeeks.length} stage(s) planned, {plannedTotal} weeks: they keep their weeks. A change applies to the stages after them.
        </div>
        <FormatSettingsFields chosen={chosen} rosterSize={rosterSize} onChange={setChosen} weeksLabel="Weeks" periodOne="week" />
        {issues.map((issue) => (
          <ErrorText key={issue} error={issue} size={12} />
        ))}
        <ErrorText error={error} size={12} />
        <button
          type="button"
          className={`${ADMIN_PRIMARY_BUTTON_CLS} disabled:opacity-40 self-start`}
          disabled={busy || issues.length > 0}
          onClick={() =>
            run(async () => {
              await sendJsonRequest('PATCH', `/api/seasons/${seasonId}/format-settings`, { settings: next });
              router.refresh();
            })
          }
        >
          {busy ? 'Saving…' : 'Save settings'}
        </button>
      </div>
    </details>
  );
}
