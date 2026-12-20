import { useId, type ReactNode } from 'react';
import {
  divisionSizesFor,
  stageCount,
  FORMAT_MAX_WEEKS,
  FORMAT_MIN_DIVISION_SIZE,
  FORMAT_MIN_WEEKS,
  type DraftBasis,
  type DraftOrder,
  type SeasonFormatSettings,
  type StageRedraft,
  type WeekShape,
} from '@/lib/season-format';
import { tabCls } from '@/lib/util';
import TabBar from './TabBar';
import SectionLabel from './SectionLabel';
import { Stepper } from './Stepper';

/** The settings the form edits; each generate or save adds the seed. */
export type FormatSettingsInput = Omit<SeasonFormatSettings, 'seed'>;

export const WEEK_SHAPES: { value: WeekShape; label: string }[] = [
  { value: 'match', label: '1 match' },
  { value: 'group', label: '1 group (2 games)' },
];
export const DRAFT_BASES: { value: DraftBasis; label: string }[] = [
  { value: 'ehog', label: 'EHOG' },
  { value: 'win-rate', label: 'Win rate' },
  { value: 'random', label: 'Random' },
];
export const DRAFT_ORDERS: { value: DraftOrder; label: string }[] = [
  { value: 'snake', label: 'Snake' },
  { value: 'straight', label: 'Straight' },
  { value: 'tiered', label: 'Tiered' },
  { value: 'balanced', label: 'Balanced' },
];
export const STAGE_REDRAFTS: { value: StageRedraft; label: string }[] = [
  { value: 'win-rate', label: 'Win rate so far' },
  { value: 'new-pairings', label: 'Most new pairings' },
];

/** `chosen` as the roster supports it: the division count lowered to what `rosterSize` players can
 * fill, and the tier sizes the admin set while they still fit the roster and division count, else an
 * even split. `effective` is what a plan is built from (tier sizes only for a tiered draft). */
export function normalizeFormatSettings(chosen: FormatSettingsInput, rosterSize: number) {
  const maxDivisions = Math.max(1, Math.floor(rosterSize / FORMAT_MIN_DIVISION_SIZE));
  const settings: FormatSettingsInput = { ...chosen, divisions: Math.min(chosen.divisions, maxDivisions) };
  const setSizes = settings.tierSizes;
  const tierSizes =
    setSizes && setSizes.length === settings.divisions && setSizes.reduce((a, v) => a + v, 0) === rosterSize
      ? setSizes
      : divisionSizesFor(rosterSize, settings.divisions);
  const effective: FormatSettingsInput = { ...settings, tierSizes: settings.draftOrder === 'tiered' ? tierSizes : null };
  return { maxDivisions, settings, tierSizes, effective };
}

/** The controls for a season's format settings, shared by the Schedule Lab and a season's own settings
 * form. `draftSource` is shown beside the draft basis when it is a win-rate draft (the Lab picks the
 * season whose records it ranks by there). */
export function FormatSettingsFields({
  chosen,
  rosterSize,
  onChange,
  weeksLabel,
  periodOne,
  draftSource,
}: {
  chosen: FormatSettingsInput;
  rosterSize: number;
  onChange: (next: FormatSettingsInput) => void;
  weeksLabel: string;
  periodOne: string;
  draftSource?: ReactNode;
}) {
  const { maxDivisions, settings, tierSizes } = normalizeFormatSettings(chosen, rosterSize);
  const update = (patch: Partial<FormatSettingsInput>) => onChange({ ...chosen, ...patch });
  const setTierSize = (d: number, size: number) => {
    const next = [...tierSizes];
    next[d] = size;
    next[next.length - 1] = rosterSize - next.slice(0, -1).reduce((a, v) => a + v, 0);
    update({ tierSizes: next });
  };
  return (
    <>
      <div className="flex flex-wrap items-end gap-x-8 gap-y-5">
        <Stepper label={weeksLabel} value={settings.weeks} min={FORMAT_MIN_WEEKS} max={FORMAT_MAX_WEEKS} onChange={(weeks) => update({ weeks })} />
        <Choice label={`Each ${periodOne}`} options={WEEK_SHAPES} value={settings.weekShape} onChange={(weekShape) => update({ weekShape })} />
        <Stepper label="Divisions" value={settings.divisions} min={1} max={maxDivisions} onChange={(divisions) => update({ divisions })} />
      </div>
      {settings.divisions > 1 && (
        <div className="flex flex-wrap items-end gap-x-8 gap-y-5">
          <div className="flex flex-wrap items-end gap-3">
            <Choice label="Draft divisions by" options={DRAFT_BASES} value={settings.draftBasis} onChange={(draftBasis) => update({ draftBasis })} />
            {settings.draftBasis === 'win-rate' && draftSource}
          </div>
          <Choice label="Draft order" options={DRAFT_ORDERS} value={settings.draftOrder} onChange={(draftOrder) => update({ draftOrder })} />
          {settings.draftOrder === 'tiered' && (
            <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
              {tierSizes.slice(0, -1).map((size, d) => (
                <Stepper
                  key={d}
                  label={`Division ${d + 1}`}
                  value={size}
                  min={FORMAT_MIN_DIVISION_SIZE}
                  max={size + tierSizes[tierSizes.length - 1] - FORMAT_MIN_DIVISION_SIZE}
                  onChange={(v) => setTierSize(d, v)}
                />
              ))}
              <div className="flex flex-col gap-1.5">
                <span className="tracked text-[10px] text-[var(--color-text-secondary)]">Division {tierSizes.length}</span>
                <span className="font-mono text-[14px] h-8 flex items-center">{tierSizes[tierSizes.length - 1]}</span>
              </div>
            </div>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-x-8 gap-y-5">
        <div className="flex flex-col gap-2 font-mono text-[12px]">
          <label className="flex items-center gap-2">
            <input
              type="number"
              min={1}
              max={Math.max(1, settings.weeks)}
              value={settings.stages}
              onChange={(e) => update({ stages: Math.max(1, Math.floor(Number(e.target.value)) || 1) })}
              className="w-14 bg-transparent border border-[var(--color-border-primary)] px-1 py-0.5"
            />
            Stages (divisions re-draft at each)
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={settings.ehogBalance} onChange={(e) => update({ ehogBalance: e.target.checked })} />
            Avoid lopsided teams (EHOG)
          </label>
        </div>
      </div>
      {stageCount(settings) > 1 && (
        <Choice label="Re-draft by" options={STAGE_REDRAFTS} value={settings.stageRedraft} onChange={(stageRedraft) => update({ stageRedraft })} />
      )}
    </>
  );
}

export function Choice<T extends string>({ label, options, value, onChange }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1.5">
      <SectionLabel as="span" id={labelId}>
        {label}
      </SectionLabel>
      <TabBar bordered>
        {options.map((o) => (
          <button key={o.value} type="button" role="tab" aria-selected={value === o.value} className={tabCls(value === o.value, { compact: true })} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </TabBar>
    </div>
  );
}

