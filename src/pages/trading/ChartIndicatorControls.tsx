import { useState } from "react";
import { Eye, EyeOff, Settings, Trash2 } from "lucide-react";
import { Modal } from "../chart/ui.tsx";

export function ChartIndicatorRow({
  label,
  value,
  hidden,
  onToggle,
  onSettings,
  onRemove,
}: {
  label: string;
  value?: React.ReactNode;
  hidden?: boolean;
  onToggle: () => void;
  onSettings: () => void;
  onRemove: () => void;
}) {
  const visibilityLabel = `${hidden ? "Show" : "Hide"} ${label}`;
  const Visibility = hidden ? EyeOff : Eye;
  const buttonClass = "flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-secondary";
  return (
    <div className="flex w-fit max-w-full items-center gap-1 rounded bg-card/80 px-1 text-foreground">
      <span className="min-w-0 truncate" title={label}>{label}</span>
      {value}
      <div className="pointer-events-auto flex items-center">
        <button type="button" title={visibilityLabel} aria-label={visibilityLabel} onClick={onToggle} className={buttonClass}>
          <Visibility aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
        </button>
        <button type="button" title={`${label} settings`} aria-label={`${label} settings`} onClick={onSettings} className={buttonClass}>
          <Settings aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
        </button>
        <button type="button" title={`Remove ${label}`} aria-label={`Remove ${label}`} onClick={onRemove} className={buttonClass}>
          <Trash2 aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
        </button>
      </div>
    </div>
  );
}

const FIELDS: Record<string, { label: string; min?: number; max?: number; step?: number }> = {
  period: { label: "Length" },
  fast: { label: "Fast length" },
  slow: { label: "Slow length" },
  signal: { label: "Signal length" },
  stdDev: { label: "Standard deviations", max: 100, step: 0.1 },
  kPeriod: { label: "%K length" },
  dPeriod: { label: "%D length" },
  lineWidth: { label: "Line width", max: 4 },
  rows: { label: "Rows", max: 200 },
  valueArea: { label: "Value area (%)", max: 100 },
  height: { label: "Pane height (%)", min: 5, max: 75 },
};

export function ChartIndicatorSettings({
  label,
  values,
  onSave,
  onClose,
}: {
  label: string;
  values: Record<string, number>;
  onSave: (values: Record<string, number>) => void;
  onClose: () => void;
}) {
  const [error, setError] = useState("");
  return (
    <Modal open title={`${label} settings`} onClose={onClose} width={420}>
      <form
        className="min-h-0 space-y-3 overflow-y-auto px-5 pb-5"
        onSubmit={(event) => {
          event.preventDefault();
          const params = Object.fromEntries(
            [...new FormData(event.currentTarget)].map(([key, value]) => [key, Number(value)]),
          );
          if (params.fast !== undefined && params.slow !== undefined && params.fast >= params.slow) {
            setError("Fast length must be smaller than slow length.");
            return;
          }
          onSave(params);
          onClose();
        }}
      >
        {Object.entries(values).map(([name, value]) => {
          const field = FIELDS[name];
          return (
            <label key={name} className="flex items-center justify-between gap-4 text-sm">
              <span>{field?.label ?? name}</span>
              <input
                className="w-24 rounded border border-border bg-background px-2 py-1 text-foreground"
                name={name}
                type="number"
                defaultValue={value}
                min={field?.min ?? field?.step ?? 1}
                max={field?.max ?? 10000}
                step={field?.step ?? 1}
                required
              />
            </label>
          );
        })}
        {error && <p role="alert" className="text-sm">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="rounded border border-border px-3 py-1 hover:bg-secondary">Cancel</button>
          <button type="submit" className="rounded bg-tv-active px-3 py-1 text-tv-active-foreground">Apply</button>
        </div>
      </form>
    </Modal>
  );
}
