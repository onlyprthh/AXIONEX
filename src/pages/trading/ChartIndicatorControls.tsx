import { useState } from "react";
import { Eye, EyeOff, MoreHorizontal, Settings, Trash2 } from "lucide-react";
import { Modal } from "../chart/ui.tsx";
import { FIELDS } from "../../lib/indicator-fields.ts";

export function ChartIndicatorRow({
  label,
  value,
  hidden,
  showTitle = true,
  showBackground = true,
  backgroundOpacity = 0,
  onToggle,
  onSettings,
  onRemove,
  showMore,
}: {
  label: string;
  value?: React.ReactNode;
  hidden?: boolean;
  /** Status-line setting: show the indicator title (label). */
  showTitle?: boolean;
  /** Status-line setting: shaded background behind the row. */
  showBackground?: boolean;
  /** Status-line setting: background opacity 0–100 (the slider beside Background). */
  backgroundOpacity?: number;
  onToggle: () => void;
  onSettings: () => void;
  onRemove: () => void;
  /**
   * Show the "…" More options button (A-031: Volume's legend row, per
   * TradingView's "More options" menu — Hide, Settings…, Remove). The
   * menu reuses the row's own callbacks.
   */
  showMore?: boolean;
}) {
  const visibilityLabel = `${hidden ? "Show" : "Hide"} ${label}`;
  const Visibility = hidden ? EyeOff : Eye;
  const buttonClass = "flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-secondary";
  const [moreOpen, setMoreOpen] = useState(false);
  return (
    <div
      className="flex w-fit max-w-full items-center gap-1 rounded px-1 text-foreground"
      style={showBackground ? { backgroundColor: `hsl(var(--card) / ${Math.min(100, Math.max(0, backgroundOpacity)) / 100})` } : undefined}
    >
      {showTitle && <span className="min-w-0 truncate" title={label}>{label}</span>}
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
        {showMore && (
          <div className="relative">
            <button
              type="button"
              title={`More options for ${label}`}
              aria-label={`More options for ${label}`}
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((o) => !o)}
              className={buttonClass}
            >
              <MoreHorizontal aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
            </button>
            {moreOpen && (
              <>
                <button
                  type="button"
                  aria-label="Close more options"
                  className="fixed inset-0 z-40 cursor-default"
                  onClick={() => setMoreOpen(false)}
                />
                <div className="absolute right-0 z-50 mt-1 w-36 overflow-hidden rounded-lg border border-border bg-popover py-1 text-xs shadow-lg">
                  <button
                    type="button"
                    className="block w-full px-3 py-1.5 text-left hover:bg-secondary"
                    onClick={() => { setMoreOpen(false); onToggle(); }}
                  >
                    {hidden ? "Show" : "Hide"}
                  </button>
                  <button
                    type="button"
                    className="block w-full px-3 py-1.5 text-left hover:bg-secondary"
                    onClick={() => { setMoreOpen(false); onSettings(); }}
                  >
                    Settings…
                  </button>
                  <button
                    type="button"
                    className="block w-full px-3 py-1.5 text-left hover:bg-secondary"
                    onClick={() => { setMoreOpen(false); onRemove(); }}
                  >
                    Remove
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}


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
