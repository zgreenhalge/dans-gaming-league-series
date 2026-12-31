'use client';

import {
  buildPlayoffsBracket,
  defaultPlayoffsSettings,
  playoffsIssues,
  PLAYOFFS_MAX_FIELD,
  PLAYOFFS_MIN_FIELD,
  POD_SIZE,
  type PlayoffsRound,
  type PlayoffsSeating,
  type PlayoffsSettings,
  type PodPairing,
} from '@/lib/playoffs-format';
import { planToPreviewPods, type AdvanceRule } from '@/lib/gauntlet-bracket';
import type { VetoFormatName } from '@/lib/veto';
import { Choice } from './FormatSettingsFields';
import { Stepper } from './Stepper';
import { GauntletBracketDiagram } from './GauntletBracketDiagram';
import SectionLabel from './SectionLabel';

const POD_PAIRINGS: { value: PodPairing; label: string }[] = [
  { value: 'seed-advantage', label: 'Seed advantage' },
  { value: 'balanced', label: 'Balanced' },
];
export const VETO_CHOICES: { value: VetoFormatName; label: string }[] = [
  { value: 'gauntlet', label: 'Four bans, knife for sides' },
  { value: 'regular', label: 'Pick/ban, side pick' },
];
const ADVANCE_RULES: { value: AdvanceRule; label: string }[] = [
  { value: 'single', label: 'Single' },
  { value: 'wildcard', label: 'Wildcard' },
];
const SEATINGS: { value: PlayoffsSeating; label: string }[] = [
  { value: 'tiered', label: 'Tiered' },
  { value: 'snake', label: 'Snake' },
  { value: 'straight', label: 'Straight' },
];
/** The most pods a round can hold: every qualifier of the largest field seated at once. */
const MAX_PODS = Math.floor(PLAYOFFS_MAX_FIELD / POD_SIZE);

/** The playoffs settings controls (`PlayoffsSettings`) for a regular season of `fieldSize` players,
 * with the bracket they make drawn beneath them (`buildPlayoffsBracket()`, the same pure builder the
 * server stores) or the reasons they can't make one (`playoffsIssues()`). Shared by the gauntlet
 * build form and an unseeded gauntlet's settings. */
export function PlayoffsSettingsEditor({
  fieldSize,
  settings,
  onChange,
}: {
  fieldSize: number;
  settings: PlayoffsSettings;
  onChange: (next: PlayoffsSettings) => void;
}) {
  const update = (patch: Partial<PlayoffsSettings>) => onChange({ ...settings, ...patch });
  const setRound = (i: number, round: PlayoffsRound) => update({ rounds: settings.rounds.map((r, k) => (k === i ? round : r)) });
  const setRoundCount = (count: number) =>
    update({
      rounds: count < settings.rounds.length
        ? settings.rounds.slice(0, count)
        : [...settings.rounds, ...Array.from({ length: count - settings.rounds.length }, (): PlayoffsRound => ({ pods: ['wildcard'], seating: 'tiered' }))],
    });
  const setPodCount = (i: number, count: number) => {
    const pods = settings.rounds[i].pods;
    setRound(i, { ...settings.rounds[i], pods: count < pods.length ? pods.slice(0, count) : [...pods, ...Array<AdvanceRule>(count - pods.length).fill('wildcard')] });
  };
  const standard = defaultPlayoffsSettings(fieldSize);

  const issues = playoffsIssues(fieldSize, settings);
  const plan = issues.length === 0 ? buildPlayoffsBracket(fieldSize, settings) : null;
  const preview = plan && { plan, pods: planToPreviewPods(plan) };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-x-8 gap-y-5">
        <Stepper
          label="Qualifiers"
          value={settings.qualifiers}
          min={PLAYOFFS_MIN_FIELD}
          max={Math.min(fieldSize, PLAYOFFS_MAX_FIELD)}
          onChange={(qualifiers) => update({ qualifiers })}
        />
        <Stepper
          label="Rounds before the final"
          value={settings.rounds.length}
          min={0}
          max={Math.max(0, settings.qualifiers - POD_SIZE)}
          onChange={setRoundCount}
        />
        {standard && (
          <button
            type="button"
            onClick={() => onChange(standard)}
            className="font-mono text-[11px] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] underline decoration-dotted h-8"
          >
            Standard gauntlet
          </button>
        )}
      </div>

      {settings.rounds.map((round, i) => (
        <div key={i} className="flex flex-col gap-3 border-l-2 border-[var(--color-border-primary)] pl-4">
          <SectionLabel as="span">Round {i + 1}</SectionLabel>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
            <Stepper label="Pods" value={round.pods.length} min={1} max={MAX_PODS} onChange={(n) => setPodCount(i, n)} />
            <Choice label="Seating" options={SEATINGS} value={round.seating} onChange={(seating) => setRound(i, { ...round, seating })} />
          </div>
          <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
            {round.pods.map((rule, p) => (
              <Choice
                key={p}
                label={`Pod ${p + 1} advances`}
                options={ADVANCE_RULES}
                value={rule}
                onChange={(next) => setRound(i, { ...round, pods: round.pods.map((r, k) => (k === p ? next : r)) })}
              />
            ))}
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-end gap-x-8 gap-y-5">
        <Choice label="Pod pairing" options={POD_PAIRINGS} value={settings.podPairing} onChange={(podPairing) => update({ podPairing })} />
        <Choice label="Pick/ban" options={VETO_CHOICES} value={settings.veto} onChange={(veto) => update({ veto })} />
      </div>

      {preview ? (
        <>
          <div className="font-mono text-[12px] text-[var(--color-text-primary)]">
            {settings.qualifiers} of {fieldSize} qualify{preview.plan.drops.length > 0 ? ` (seeds ${preview.plan.drops[0]}–${fieldSize} sit out)` : ''},{' '}
            {preview.plan.games} games across {settings.rounds.length + 1} round{settings.rounds.length === 0 ? '' : 's'}.
          </div>
          <GauntletBracketDiagram pods={preview.pods} currentPlayerId={null} />
        </>
      ) : (
        <ul className="font-mono text-[12px] text-[var(--color-accent-red-fg)] list-disc pl-5">
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
