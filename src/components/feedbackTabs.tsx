// Server-side builders for the season page's Recap, Survey and Superlatives tabs: each turns its view
// (`getSeasonRecap()` / `getSeasonSurveyView()` / `getSeasonSuperlativesView()`) into a ready-rendered
// tab body for the client tab components. Survey and Superlatives are independent of each other; the
// recap also needs the superlatives results.

import Link from 'next/link';
import type { SurveyTabView, SuperlativesTabView, SeasonRecapView } from '@/lib/queries';
import { RecapLayoutPicker } from './recap/RecapLayoutPicker';
import { BroadcastLayout } from './recap/BroadcastLayout';
import { TrophyLayout } from './recap/TrophyLayout';
import { SlidesLayout } from './recap/SlidesLayout';
import type { FeedbackTab } from './TopTabBar';
import { SurveyForm } from './SurveyForm';
import { SuperlativesBallot } from './SuperlativesBallot';
import { SuperlativeResultsPanel } from './SuperlativeResults';
import { FeedbackFormFrame } from './FeedbackFormFrame';
import { SMALL_BUTTON_CLS } from './buttonStyles';

/** Admin-only link from a tab to its admin page (`/admin/seasons/<kind>/<id>`). */
function manageLink(kind: 'survey' | 'superlatives', seasonId: number, isAdmin: boolean) {
  if (!isAdmin) return null;
  return (
    <Link href={`/admin/seasons/${kind}/${seasonId}`} className={SMALL_BUTTON_CLS}>
      Manage →
    </Link>
  );
}

export function buildRecapTab(recap: SeasonRecapView | null, superlatives: SuperlativesTabView | null): FeedbackTab[] {
  if (!recap || superlatives?.mode !== 'results') return [];
  const props = { recap, superlatives: superlatives.results };
  const content = (
    <RecapLayoutPicker
      layouts={[
        { key: 'broadcast', label: 'Broadcast', content: <BroadcastLayout {...props} /> },
        { key: 'trophy', label: 'Trophy room', content: <TrophyLayout {...props} /> },
        { key: 'slides', label: 'Slides', content: <SlidesLayout {...props} /> },
      ]}
    />
  );
  return [{ key: 'recap', label: 'Recap', content }];
}

export function buildSurveyTab(seasonId: number, view: SurveyTabView | null, isAdmin: boolean): FeedbackTab[] {
  if (!view) return [];
  return [
    {
      key: 'survey',
      label: 'Survey',
      content: (
        <SurveyForm
          seasonId={seasonId}
          questions={view.questions}
          initialAnswers={view.answers}
          responded={view.responded}
          manage={manageLink('survey', seasonId, isAdmin)}
          note="Your answers are anonymous. You can come back and change them until the survey closes."
        />
      ),
    },
  ];
}

export function buildSuperlativesTab(seasonId: number, view: SuperlativesTabView | null, isAdmin: boolean): FeedbackTab[] {
  if (!view) return [];
  return [
    {
      key: 'superlatives',
      label: 'Superlatives',
      content:
        view.mode === 'ballot' ? (
          <SuperlativesBallot
            seasonId={seasonId}
            superlatives={view.superlatives}
            nominees={view.nominees}
            initialVotes={view.votes}
            manage={manageLink('superlatives', seasonId, isAdmin)}
            note="Pick anyone who played this season, yourself included. You can change your votes until voting closes."
          />
        ) : (
          <FeedbackFormFrame manage={manageLink('superlatives', seasonId, isAdmin)} wide>
            <SuperlativeResultsPanel results={view.results} />
          </FeedbackFormFrame>
        ),
    },
  ];
}
