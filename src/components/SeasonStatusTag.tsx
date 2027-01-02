import { StatusPill } from '@/components/StatusPill';
import { UpcomingSeasonTag } from '@/components/UpcomingSeasonTag';
import type { SeasonStage } from '@/lib/util';

/** The tag that names where a season is (`seasonStage()`). A complete season has none. */
export function SeasonStatusTag({ stage, needsSignup }: { stage: SeasonStage; needsSignup: boolean }) {
  switch (stage) {
    case 'signups-open':
    case 'signups-locked':
      return <UpcomingSeasonTag needsSignup={needsSignup} />;
    case 'regular':
    case 'gauntlet':
      return <StatusPill variant="live">Live</StatusPill>;
    case 'awaiting-seeding':
      return <StatusPill variant="amber">Awaiting seeding</StatusPill>;
    case 'awaiting-gauntlet':
      return <StatusPill variant="amber">Gauntlet next</StatusPill>;
    case 'complete':
      return null;
  }
}
