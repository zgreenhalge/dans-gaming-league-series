'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import ErrorText from './ErrorText';
import { CANCEL_BUTTON_CLS, SMALL_BUTTON_CLS, SMALL_GREEN_BUTTON_CLS } from './buttonStyles';
import { sendJsonRequest } from './sendJsonRequest';
import { useAsyncAction } from './useAsyncAction';
import type { DraftScheduleWeek } from '@/lib/season-schedule-validation';

/** Season-page action for admins of an `ACTIVE` season planned from stored format settings: plans the
 * stage after the ones played (`POST /api/seasons/[id]/schedule/append`) and shows its weeks, then
 * **Add to schedule** stores those same weeks (`POST … { weeks }`). Nothing is written until then. */
export function PlanNextStage({ seasonId }: { seasonId: number }) {
  const router = useRouter();
  const { busy, error, run } = useAsyncAction();
  const [weeks, setWeeks] = useState<DraftScheduleWeek[] | null>(null);
  const url = `/api/seasons/${seasonId}/schedule/append`;

  if (!weeks) {
    return (
      <div className="flex flex-col gap-1 self-start">
        <button
          type="button"
          disabled={busy}
          className={`${SMALL_BUTTON_CLS} disabled:opacity-40`}
          onClick={() => run(async () => setWeeks((await sendJsonRequest<{ weeks: DraftScheduleWeek[] }>('POST', url, {})).weeks))}
        >
          {busy ? 'Planning…' : 'Plan next stage'}
        </button>
        <ErrorText error={error} size={12} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 self-start">
      <div className="font-mono text-[11px] text-[var(--color-text-secondary)]">
        Next stage: {weeks.map((w) => `week ${w.week_number} (${w.matches.length} matches)`).join(', ')}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          className={`${SMALL_GREEN_BUTTON_CLS} disabled:opacity-40`}
          onClick={() =>
            run(async () => {
              await sendJsonRequest('POST', url, { weeks });
              setWeeks(null);
              router.refresh();
            })
          }
        >
          {busy ? '…' : 'Add to schedule'}
        </button>
        <button type="button" disabled={busy} className={CANCEL_BUTTON_CLS} onClick={() => setWeeks(null)}>
          Discard
        </button>
      </div>
      <ErrorText error={error} size={12} />
    </div>
  );
}
