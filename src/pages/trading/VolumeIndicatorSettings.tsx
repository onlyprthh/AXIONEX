// ── Volume indicator settings dialog (A-031) ──────────────────────────────
// TradingView's Volume dialog, rebuilt from the live capture at
// ~/workspace/axionex-issues/A-031-tv-capture-volume.md: exactly 3 tabs
// (Inputs, Style, Visibility), Style opens by default, subtitle "Vol ·
// Ticks". Height is NOT a TV control — TradingView sets it by dragging the
// pane divider — but our pane-height control stays functional at the bottom
// of the Style tab so the existing behaviour keeps working.

import { useState } from "react";
import { Modal } from "../chart/ui.tsx";
import { useChartPreferences, updateChartPreferences } from "../../hooks/useChartPreferences.ts";
import {
  VOLUME_PLOT_STYLES,
  volumeSettingsFromPrefs,
  volumeSettingsToPrefsPatch,
  type VolumeLineStyle,
  type VolumePlotStyle,
  type VolumeSettings,
  type VolumeVisibility,
} from "./volume-settings.ts";
import {
  ColorRow,
  LineStyleButtons,
  NumRow,
  OpacitySlider,
  RangeRow,
  SettingsRow,
  ToggleRow,
} from "./drawing-settings-widgets.tsx";

type VolumeTab = "inputs" | "style" | "visibility";

const TABS: { id: VolumeTab; label: string }[] = [
  { id: "inputs", label: "Inputs" },
  { id: "style", label: "Style" },
  { id: "visibility", label: "Visibility" },
];

const PRECISION_OPTIONS = ["Default", "0", "1", "2", "3", "4", "5", "6", "7", "8"];

/** TradingView's 4 thickness radios (1–4), unlike the drawing widths. */
function ThicknessButtons({
  current,
  onPick,
}: {
  current: number;
  onPick: (n: number) => void;
}) {
  return (
    <div className="flex items-center gap-0.5">
      {[1, 2, 3, 4].map((n) => (
        <button
          key={n}
          type="button"
          title={`${n}px`}
          aria-label={`${n}px`}
          aria-pressed={current === n}
          onClick={() => onPick(n)}
          className={
            current === n
              ? "rounded bg-primary/15 px-1.5 py-1.5 text-primary hover:bg-secondary"
              : "rounded px-1.5 py-1.5 text-muted-foreground hover:bg-secondary"
          }
        >
          <span className="flex h-4 w-5 items-center justify-center">
            <svg width="20" height="12" viewBox="0 0 20 12" aria-hidden="true">
              <path d="M 1 6 H 19" stroke="currentColor" strokeWidth={n} />
            </svg>
          </span>
        </button>
      ))}
    </div>
  );
}

function SelectRow({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
}) {
  return (
    <SettingsRow label={label}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-40 rounded border border-border bg-secondary px-1.5 py-1 text-xs"
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </SettingsRow>
  );
}

function SectionHeading({ children }: { children: string }) {
  return <div className="pt-1 text-xs font-semibold">{children}</div>;
}

/** A group of controls that is greyed out and unclickable while disabled. */
function DisabledGroup({ disabled, children }: { disabled: boolean; children: React.ReactNode }) {
  return <div className={disabled ? "pointer-events-none space-y-3 opacity-40" : "space-y-3"}>{children}</div>;
}

export function VolumeIndicatorSettings({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const chartPrefs = useChartPreferences();
  const [tab, setTab] = useState<VolumeTab>("style");
  const [draft, setDraft] = useState<{ settings: VolumeSettings; volumeOn: boolean }>(() => ({
    settings: volumeSettingsFromPrefs(chartPrefs),
    volumeOn: chartPrefs.showVolume,
  }));
  // Re-read the saved prefs when the dialog opens, so Cancel never leaves
  // a stale draft behind and the dialog always shows the live values.
  // Render-time adjustment (React's documented pattern for "adjust state
  // when a prop changes") — not an effect, so no cascading render.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setDraft({ settings: volumeSettingsFromPrefs(chartPrefs), volumeOn: chartPrefs.showVolume });
      setTab("style");
    }
  }

  if (!open) return null;
  const s = draft.settings;
  const patch = (p: Partial<VolumeSettings>) =>
    setDraft((d) => ({ ...d, settings: { ...d.settings, ...p } }));
  const patchVisibility = (p: Partial<VolumeVisibility>) =>
    patch({ visibility: { ...s.visibility, ...p } });
  const v = s.visibility;

  const apply = () => {
    updateChartPreferences(volumeSettingsToPrefsPatch(s, draft.volumeOn));
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={520}
      title={
        <span>
          Volume
          <span className="ml-2 text-sm font-normal text-muted-foreground">Vol · Ticks</span>
        </span>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 gap-1 border-b border-border px-5 pb-0">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={
                tab === t.id
                  ? "border-b-2 border-primary px-3 py-2 text-sm font-medium text-foreground"
                  : "border-b-2 border-transparent px-3 py-2 text-sm text-muted-foreground hover:text-foreground"
              }
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {tab === "inputs" && (
            <>
              <NumRow label="MA Length" value={s.maLength} min={1} max={500} onChange={(n) => patch({ maLength: n })} />
              <ToggleRow label="Color based on previous close" checked={s.colorPrevClose} onChange={(b) => patch({ colorPrevClose: b })} />
            </>
          )}

          {tab === "style" && (
            <>
              <ToggleRow label="Volume" checked={draft.volumeOn} onChange={(b) => setDraft((d) => ({ ...d, volumeOn: b }))} />
              <DisabledGroup disabled={!draft.volumeOn}>
                <SectionHeading>Growing</SectionHeading>
                <ColorRow label="Color" value={s.growingColor} onChange={(c) => patch({ growingColor: c })} />
                <SettingsRow label="Opacity">
                  <OpacitySlider label="Opacity" value={s.growingOpacity / 100} onChange={(f) => patch({ growingOpacity: Math.round(f * 100) })} />
                </SettingsRow>
                <SettingsRow label="Thickness">
                  <ThicknessButtons current={s.growingWidth} onPick={(n) => patch({ growingWidth: n })} />
                </SettingsRow>
                <SettingsRow label="Line style">
                  <LineStyleButtons
                    current={s.growingStyle}
                    onPick={(st: VolumeLineStyle) => patch({ growingStyle: st })}
                  />
                </SettingsRow>
                <SelectRow
                  label="Plot style"
                  value={s.plotStyle}
                  options={VOLUME_PLOT_STYLES}
                  onChange={(v2) => patch({ plotStyle: v2 as VolumePlotStyle })}
                />

                <SectionHeading>Falling</SectionHeading>
                <ColorRow label="Color" value={s.fallingColor} onChange={(c) => patch({ fallingColor: c })} />
                <SettingsRow label="Opacity">
                  <OpacitySlider label="Opacity" value={s.fallingOpacity / 100} onChange={(f) => patch({ fallingOpacity: Math.round(f * 100) })} />
                </SettingsRow>
                <SettingsRow label="Thickness">
                  <ThicknessButtons current={s.fallingWidth} onPick={(n) => patch({ fallingWidth: n })} />
                </SettingsRow>
                <SettingsRow label="Line style">
                  <LineStyleButtons
                    current={s.fallingStyle}
                    onPick={(st: VolumeLineStyle) => patch({ fallingStyle: st })}
                  />
                </SettingsRow>

                <SectionHeading>Volume MA</SectionHeading>
                <ToggleRow label="Volume MA" checked={s.maEnabled} onChange={(b) => patch({ maEnabled: b })} />
                <DisabledGroup disabled={!s.maEnabled}>
                  <ColorRow label="Color" value={s.maColor} onChange={(c) => patch({ maColor: c })} />
                  <SettingsRow label="Opacity">
                    <OpacitySlider label="Opacity" value={s.maOpacity / 100} onChange={(f) => patch({ maOpacity: Math.round(f * 100) })} />
                  </SettingsRow>
                  <SettingsRow label="Thickness">
                    <ThicknessButtons current={s.maWidth} onPick={(n) => patch({ maWidth: n })} />
                  </SettingsRow>
                  <SelectRow
                    label="Plot style"
                    value={s.maStyle}
                    options={VOLUME_PLOT_STYLES}
                    onChange={(v2) => patch({ maStyle: v2 as VolumePlotStyle })}
                  />
                </DisabledGroup>

                <SectionHeading>Output values</SectionHeading>
                <SelectRow
                  label="Precision"
                  value={s.precision}
                  options={PRECISION_OPTIONS}
                  onChange={(v2) => patch({ precision: v2 })}
                />
                <ToggleRow label="Labels on price scale" checked={s.labelsOnPriceScale} onChange={(b) => patch({ labelsOnPriceScale: b })} />
                <ToggleRow label="Values in status line" checked={s.valuesInStatusLine} onChange={(b) => patch({ valuesInStatusLine: b })} />

                <SectionHeading>Input values</SectionHeading>
                <ToggleRow label="Inputs in status line" checked={s.inputsInStatusLine} onChange={(b) => patch({ inputsInStatusLine: b })} />

                <SectionHeading>Pane</SectionHeading>
                <NumRow label="Pane height (%)" value={s.height} min={5} max={75} onChange={(n) => patch({ height: n })} />
                <p className="text-xs text-muted-foreground">
                  TradingView sets the pane height by dragging the divider; this control keeps the same height
                  adjustable here.
                </p>
              </DisabledGroup>
            </>
          )}

          {tab === "visibility" && (
            <>
              <ToggleRow label="Ticks" checked={v.ticks} onChange={(b) => patchVisibility({ ticks: b })} />
              <RangeRow
                label="Seconds"
                value={v.seconds}
                disabled={!v.secondsOn}
                toggle={{ checked: v.secondsOn, onToggle: (b) => patchVisibility({ secondsOn: b }) }}
                onChange={(r) => patchVisibility({ seconds: r })}
              />
              <RangeRow
                label="Minutes"
                value={v.minutes}
                disabled={!v.minutesOn}
                toggle={{ checked: v.minutesOn, onToggle: (b) => patchVisibility({ minutesOn: b }) }}
                onChange={(r) => patchVisibility({ minutes: r })}
              />
              <RangeRow
                label="Hours"
                value={v.hours}
                disabled={!v.hoursOn}
                toggle={{ checked: v.hoursOn, onToggle: (b) => patchVisibility({ hoursOn: b }) }}
                onChange={(r) => patchVisibility({ hours: r })}
              />
              <RangeRow
                label="Days"
                value={v.days}
                disabled={!v.daysOn}
                toggle={{ checked: v.daysOn, onToggle: (b) => patchVisibility({ daysOn: b }) }}
                onChange={(r) => patchVisibility({ days: r })}
              />
              <RangeRow
                label="Weeks"
                value={v.weeks}
                disabled={!v.weeksOn}
                toggle={{ checked: v.weeksOn, onToggle: (b) => patchVisibility({ weeksOn: b }) }}
                onChange={(r) => patchVisibility({ weeks: r })}
              />
              <RangeRow
                label="Months"
                value={v.months}
                disabled={!v.monthsOn}
                toggle={{ checked: v.monthsOn, onToggle: (b) => patchVisibility({ monthsOn: b }) }}
                onChange={(r) => patchVisibility({ months: r })}
              />
              <ToggleRow label="Ranges" checked={v.ranges} onChange={(b) => patchVisibility({ ranges: b })} />
            </>
          )}
        </div>

        <div className="flex shrink-0 justify-end gap-2 border-t border-border px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-border px-4 py-1.5 text-sm hover:bg-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={apply}
            className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
          >
            Ok
          </button>
        </div>
      </div>
    </Modal>
  );
}
