'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import ErrorText from './ErrorText';
import { SMALL_GREEN_BUTTON_CLS } from './buttonStyles';
import { SELECT_CLS } from './formStyles';
import { sendJsonRequest } from './sendJsonRequest';
import { useAsyncAction } from './useAsyncAction';
import { planToDraftWeeks } from '@/lib/season-plan-draft';
import type { FormatPlan } from '@/lib/season-format';

/** The weeks a season starts from: the plan's first stage. Each later stage is planned once the one
 * before it is played, from its results, rather than from the simulated ones the plan used. */
function firstStageWeeks(plan: FormatPlan) {
  return planToDraftWeeks(plan).filter((w) => w.week_number <= plan.stages[0].lastWeek);
}

/** Schedule Lab action for admins: stores the previewed plan as an upcoming season's editable
 * schedule draft (`POST /api/seasons/[id]/schedule` with the plan's `planToDraftWeeks()` and the
 * `settings` it was built with, which the season keeps to plan its later stages), replacing any draft
 * it has, then opens the draft editor. A plan with several stages stores only its first. The server checks the plan against the season's
 * roster, so the roster has to be settled first. */
export function UsePlanForSeason({ plan, seasons }: { plan: FormatPlan; seasons: { id: number; label: string }[] }) {
  const { data: session } = useSession();
  const router = useRouter();
  const { busy, error, run } = useAsyncAction();
  const [chosen, setChosen] = useState<number>();

  if (!session?.user?.isAdmin || seasons.length === 0) return null;
  const target = chosen ?? seasons[0].id;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <select
          value={target}
          onChange={(e) => setChosen(Number(e.target.value))}
          disabled={busy}
          aria-label="Season to use this schedule for"
          className={SELECT_CLS}
        >
          {seasons.map((s) => (
            <option key={s.id} value={s.id}>{s.label}</option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy}
          title={`Replaces the season’s schedule draft with ${plan.stages.length > 1 ? 'the first stage of this plan' : 'this plan'}`}
          className={`${SMALL_GREEN_BUTTON_CLS} disabled:opacity-40`}
          onClick={() =>
            run(async () => {
              await sendJsonRequest('POST', `/api/seasons/${target}/schedule`, { weeks: firstStageWeeks(plan), settings: plan.settings });
              router.push(`/admin/seasons/schedule/${target}`);
            })
          }
        >
          {busy ? '…' : 'Use for season'}
        </button>
      </div>
      <ErrorText error={error} size={12} />
    </div>
  );
}
