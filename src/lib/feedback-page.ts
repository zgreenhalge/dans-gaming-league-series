// Resolves an admin survey/superlatives page's `[id]` to its season, or 404s.

import { notFound } from 'next/navigation';
import { getSeason } from './queries';
import { parseRouteId } from './util';
import type { Season } from './types';

export async function resolveFeedbackAdminSeason(rawId: string): Promise<Season> {
  const seasonId = parseRouteId(rawId);
  if (seasonId == null) notFound();

  const season = await getSeason(seasonId);
  if (!season) notFound();
  return season;
}
