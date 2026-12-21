// @vitest-environment jsdom
/**
 * Component tests for `GauntletPodEditor`'s two save gates: a lock-in is enabled only for a draft
 * `lockInIssues()` accepts and posts the draft alone, and a repair posts `repair: true` only after its
 * armed confirmation.
 * Run: npx vitest run src/components/GauntletPodEditor.test.tsx
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { emptyDraftPod, type DraftPod } from '@/lib/gauntlet-draft';
import { GauntletPodEditor } from './GauntletPodEditor';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh }) }));

const players = [1, 2, 3, 4, 5].map((id) => ({ id, name: `Player ${id}` }));

/** The Final alone, seating the given seeds. */
function finalOf(seeds: number[]): DraftPod[] {
  return [{ ...emptyDraftPod('final', 1, 0), is_final: true, advance_rule: 'single', slots: seeds.map((seed) => ({ kind: 'seed', seed })) }];
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  refresh.mockClear();
  fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

function postedBody() {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(init.body as string);
}

describe('GauntletPodEditor', () => {
  test('a draft that skips a seed cannot be locked in', async () => {
    render(<GauntletPodEditor regularSeasonId={10} players={players} initialPods={finalOf([1, 2, 3, 5])} mode="lock-in" />);
    await userEvent.click(screen.getByRole('button', { name: 'Review Bracket' }));
    expect(screen.getByText(/missing 4/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lock In Bracket' })).toBeDisabled();
  });

  test('a complete draft placing the top seeds locks in with the draft alone', async () => {
    render(<GauntletPodEditor regularSeasonId={10} players={players} initialPods={finalOf([1, 2, 3, 4])} mode="lock-in" />);
    expect(screen.getByText(/the top 4 seeds placed qualify/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review Bracket' }));
    await userEvent.click(screen.getByRole('button', { name: 'Lock In Bracket' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postedBody().repair).toBeUndefined();
    expect(refresh).toHaveBeenCalled();
  });

  test('a repair is sent only after its confirmation, with repair: true', async () => {
    render(<GauntletPodEditor regularSeasonId={10} players={players} initialPods={finalOf([1, 2, 3, 4])} mode="repair" />);
    expect(screen.getByText(/already seeded/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review Bracket' }));
    await userEvent.click(screen.getByRole('button', { name: 'Repair Bracket' }));
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm repair of a bracket in play' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(postedBody().repair).toBe(true);
  });
});
