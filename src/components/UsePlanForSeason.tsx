'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import ErrorText from './ErrorText';
import { SMALL_GREEN_BUTTON_CLS } from './buttonStyles';
import { sendJsonRequest } from './sendJsonRequest';
import { useAsyncAction } from './useAsyncAction';
import { planDraftIssue, planToDraftWeeks } from '@/lib/season-plan-draft';
import type { FormatPlan } from '@/lib/season-format';

/** Schedule Lab action for admins: stores the previewed plan as an upcoming season's editable
 * schedule draft (`POST /api/seasons/[id]/schedule` with the plan's `planToDraftWeeks()`), replacing
 * any draft it has, then opens the draft editor. The server checks the plan against the season's
 * roster, so the roster has to be settled first. */
export function UsePlanForSeason({ plan, seasons }: { plan: FormatPlan; seasons: { id: number; label: string }[] }) {
  const { data: session } = useSession();
  const router = useRouter();
  const { busy, error, run } = useAsyncAction();
  const [seasonId, setSeasonId] = useState<number | null>(seasons[0]?.id ?? null);

  if (!session?.user?.isAdmin || seasons.length === 0) return null;
  const blocked = planDraftIssue(plan);
  const target = seasonId ?? seasons[0].id;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <select
          value={target}
          onChange={(e) => setSeasonId(Number(e.target.value))}
          disabled={busy}
          aria-label="Season to use this schedule for"
          className="font-mono text-[12px] px-2 py-1 border border-[var(--color-border-primary)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)]"
        >
          {seasons.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || blocked !== null}
          title={blocked ?? 'Replaces the season’s schedule draft with this plan'}
          className={`${SMALL_GREEN_BUTTON_CLS} disabled:opacity-40`}
          onClick={() =>
            run(async () => {
              await sendJsonRequest('POST', `/api/seasons/${target}/schedule`, { weeks: planToDraftWeeks(plan) });
              router.push(`/admin/seasons/schedule/${target}`);
            })
          }
        >
          {busy ? '…' : 'Use for season'}
        </button>
      </div>
      <ErrorText error={blocked ?? error} size={12} />
    </div>
  );
}
