// @vitest-environment jsdom
/**
 * Component tests for `PlayoffsSettingsEditor.tsx` — the playoffs settings controls and the bracket
 * they make, drawn in the browser by the same `buildPlayoffsBracket()` the server stores.
 *
 * Run:  npx vitest run src/components/PlayoffsSettingsEditor.test.tsx
 */

import { describe, expect, test } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { PlayoffsSettingsEditor } from './PlayoffsSettingsEditor';
import { defaultPlayoffsSettings, type PlayoffsSettings } from '@/lib/playoffs-format';

/** The editor with its own state, as the forms that use it hold it. */
function Harness({ fieldSize, initial }: { fieldSize: number; initial: PlayoffsSettings }) {
  const [settings, setSettings] = useState(initial);
  return (
    <>
      <PlayoffsSettingsEditor fieldSize={fieldSize} settings={settings} onChange={setSettings} />
      <output data-testid="settings">{JSON.stringify(settings)}</output>
    </>
  );
}

const current = () => JSON.parse(screen.getByTestId('settings').textContent!) as PlayoffsSettings;

describe('PlayoffsSettingsEditor', () => {
  test('the standard gauntlet shows its bracket summary', () => {
    render(<Harness fieldSize={10} initial={defaultPlayoffsSettings(10)!} />);
    expect(screen.getByText(/9 of 10 qualify \(seeds 10–10 sit out\), 8 games across 3 rounds\./)).toBeInTheDocument();
  });

  test('settings the field can\'t play show the reasons instead of a bracket', async () => {
    render(<Harness fieldSize={8} initial={defaultPlayoffsSettings(8)!} />);
    await userEvent.click(screen.getByRole('button', { name: 'More pods' }));
    expect(screen.getByText(/Round 1 seats 12, but only 8 players are still in\./)).toBeInTheDocument();
    expect(screen.queryByText(/games across/)).not.toBeInTheDocument();
  });

  test('pod pairing, pick/ban and advance rules edit the settings', async () => {
    render(<Harness fieldSize={8} initial={defaultPlayoffsSettings(8)!} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Balanced' }));
    await userEvent.click(screen.getByRole('tab', { name: 'Pick/ban, side pick' }));
    await userEvent.click(screen.getByRole('group', { name: 'Pod 1 advances' }).querySelector('[role=tab]')!);
    expect(current()).toMatchObject({ podPairing: 'balanced', veto: 'pick-ban', rounds: [{ pods: ['single', 'single'] }] });
    expect(screen.getByText('The final needs 4 players, but 2 are left after the last round.')).toBeInTheDocument();
  });

  test('Standard gauntlet puts the standard settings back', async () => {
    render(<Harness fieldSize={8} initial={{ ...defaultPlayoffsSettings(8)!, podPairing: 'balanced', rounds: [] }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Standard gauntlet' }));
    expect(current()).toEqual(defaultPlayoffsSettings(8));
  });
});
