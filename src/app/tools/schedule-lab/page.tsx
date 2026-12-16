import type { Metadata } from 'next';
import { TopbarShell } from '@/components/TopbarShell';
import { ScheduleLabView } from '@/components/ScheduleLabView';
import { getScheduleLabData, getSeasons } from '@/lib/queries';
import { seasonTitle } from '@/lib/util';
import { getTool, toolCrumbs } from '@/lib/tools';

export const revalidate = 60;

const tool = getTool('schedule-lab');

export const metadata: Metadata = {
  title: tool.name,
  description: tool.summary,
};

// Plans are generated in the browser from this data; nothing is saved unless an admin uses one for an
// upcoming season's schedule draft.
export default async function ScheduleLabPage() {
  const [data, seasons] = await Promise.all([getScheduleLabData(), getSeasons()]);
  const upcoming = seasons
    .filter((s) => s.status === 'UPCOMING' && !s.is_gauntlet)
    .map((s) => ({ id: s.id, label: seasonTitle(s.name) }));
  return (
    <div className="min-h-screen">
      <TopbarShell crumbs={toolCrumbs(tool)} />
      <main className="max-w-[1100px] mx-auto px-4 sm:px-6 pb-16">
        <h1 className="mt-8 mb-6 font-display text-[28px] font-semibold leading-tight">{tool.name}</h1>
        <ScheduleLabView players={data.players} rosters={data.rosters} careerRecords={data.careerRecords} seasons={upcoming} sideBalance={data.sideBalance} />
      </main>
    </div>
  );
}
