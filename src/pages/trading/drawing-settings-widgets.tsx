import { cn } from "../../lib/utils.ts";
import { drawingWidthsFor, type DrawingLine, type DrawingLineStyle } from "./constants.ts";
import { FONT_SIZES, LINE_STYLES } from "./drawing-settings-schema.ts";

// Field widgets for the drawing settings dialog, extracted from
// DrawingToolsOverlay.tsx (drawings-recon 01 §6.2). The schema declares
// which widgets appear, in what order, on which tab; these widgets only
// render them. No tool-specific branching lives here.

export function SettingsRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function WidthButtons({ current, onPick, tool = "" }: { current: number; onPick: (w: number) => void; fine?: boolean; tool?: string }) {
  return (
    <div className="flex items-center gap-0.5">
      {drawingWidthsFor(tool).map((w) => (
        <button
          key={w}
          type="button"
          title={`${w}px`}
          aria-label={`${w}px`}
          aria-pressed={current === w}
          onClick={() => onPick(w)}
          className={cn(
            "px-1.5 py-1.5 rounded hover:bg-secondary",
            current === w ? "bg-primary/15 text-primary" : "text-muted-foreground",
          )}
        >
          <span className="flex h-4 w-5 items-center justify-center"><svg width="20" height="12" viewBox="0 0 20 12" aria-hidden="true"><path d="M 1 6 H 19" stroke="currentColor" strokeWidth={w} /></svg></span>
        </button>
      ))}
    </div>
  );
}

export function LineStyleButtons({
  current,
  onPick,
}: {
  current: DrawingLineStyle;
  onPick: (s: DrawingLineStyle) => void;
}) {
  return (
    <div className="flex items-center gap-0.5">
      {LINE_STYLES.map(({ style, dash }) => (
        <button
          key={style}
          type="button"
          title={style}
          onClick={() => onPick(style)}
          className={cn(
            "px-1 py-1.5 rounded hover:bg-secondary",
            current === style ? "bg-primary/15 text-primary" : "text-muted-foreground",
          )}
        >
          <svg width="20" height="4" viewBox="0 0 20 4" aria-hidden="true">
            <line
              x1="1"
              y1="2"
              x2="19"
              y2="2"
              stroke="currentColor"
              strokeWidth="1"
              strokeDasharray={dash || undefined}
            />
          </svg>
        </button>
      ))}
    </div>
  );
}

export function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}

export function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <SettingsRow label={label}><input aria-label={label} type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" /></SettingsRow>;
}

export function OpacityRow({ drawing, patch }: { drawing: DrawingLine; patch: (p: Partial<DrawingLine>) => void }) {
  return <SettingsRow label="Background opacity"><div className="flex items-center gap-2"><input aria-label="Background opacity" type="range" min={0} max={1} step={0.05} value={drawing.fillOpacity ?? 0.2} onChange={(e) => patch({ fillOpacity: Number(e.target.value) })} /><span className="w-9 text-right text-xs tabular-nums">{Math.round((drawing.fillOpacity ?? 0.2) * 100)}%</span></div></SettingsRow>;
}

/** Number input that rejects non-finite input and clamps to [min, max] (S4). */
export function NumRow({
  label,
  value,
  onChange,
  min,
  max,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
}) {
  const clamp = (v: number) => {
    if (!Number.isFinite(v)) return null;
    let out = v;
    if (min !== undefined) out = Math.max(min, out);
    if (max !== undefined) out = Math.min(max, out);
    return out;
  };
  return (
    <SettingsRow label={label}>
      <input
        type="number"
        aria-label={label}
        step="any"
        min={min}
        max={max}
        value={value != null && Number.isFinite(value) ? value : ""}
        onChange={(e) => {
          const v = Number.parseFloat(e.target.value);
          const c = clamp(v);
          if (c !== null) onChange(c);
        }}
        className="bg-secondary text-xs rounded px-1.5 py-1 border border-border w-28 text-right tabular-nums"
      />
    </SettingsRow>
  );
}

// One min–max interval row of the Visibility tab.
export function RangeRow({
  label,
  value,
  onChange,
  disabled,
  toggle,
}: {
  label: string;
  value: [number, number];
  onChange: (v: [number, number]) => void;
  /** Disabled rows (TradingView's Seconds row while Seconds is off) keep their values but cannot be edited. */
  disabled?: boolean;
  /** Optional enable checkbox rendered before the range (Visibility Seconds row). */
  toggle?: { checked: boolean; onToggle: (v: boolean) => void };
}) {
  const num = "w-16 rounded border border-border bg-secondary px-1.5 py-1 text-xs text-right";
  return (
    <SettingsRow label={label}>
      <div className="flex items-center gap-1.5">
        {toggle && (
          <input
            type="checkbox"
            aria-label={label}
            checked={toggle.checked}
            onChange={(e) => toggle.onToggle(e.target.checked)}
          />
        )}
        <div className={cn("flex items-center gap-1.5", disabled && "pointer-events-none opacity-40")}>
          <input
            type="number"
            aria-label={`${label} from`}
            disabled={disabled}
            value={value[0]}
            onChange={(e) => {
              const v = Number.parseInt(e.target.value, 10);
              if (Number.isFinite(v)) onChange([Math.min(v, value[1]), value[1]]);
            }}
            className={num}
          />
          <span className="text-xs text-muted-foreground">–</span>
          <input
            type="number"
            aria-label={`${label} to`}
            disabled={disabled}
            value={value[1]}
            onChange={(e) => {
              const v = Number.parseInt(e.target.value, 10);
              if (Number.isFinite(v)) onChange([value[0], Math.max(v, value[0])]);
            }}
            className={num}
          />
        </div>
      </div>
    </SettingsRow>
  );
}

/** Opacity slider (0–100%) for a colour row — TradingView's colour
 * controls carry an opacity, e.g. line 100%, text 100%. */
export function OpacitySlider({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="flex items-center gap-2" title={label}>
      <input
        aria-label={label}
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-20"
      />
      <span className="w-9 text-right text-xs tabular-nums">{Math.round(value * 100)}%</span>
    </div>
  );
}

export function TextFormatBar({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const toggle =
    "h-7 w-7 rounded border border-border flex items-center justify-center text-sm hover:bg-secondary";
  const on = "bg-primary/20 text-primary border-primary/40";
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="color"
        value={drawing.color}
        onChange={(e) => patch({ color: e.target.value })}
        title="Text color"
        className="h-7 w-9 cursor-default rounded bg-transparent border border-border p-0.5"
      />
      <select
        value={drawing.fontSize ?? 14}
        onChange={(e) => patch({ fontSize: Number.parseInt(e.target.value, 10) })}
        className="h-7 rounded border border-border bg-secondary px-1.5 text-xs"
        title="Font size"
      >
        {FONT_SIZES.map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </select>
      <button
        type="button"
        title="Bold"
        onClick={() => patch({ bold: !drawing.bold })}
        className={cn(toggle, "font-bold", drawing.bold && on)}
      >
        B
      </button>
      <button
        type="button"
        title="Italic"
        onClick={() => patch({ italic: !drawing.italic })}
        className={cn(toggle, "italic font-serif", drawing.italic && on)}
      >
        I
      </button>
    </div>
  );
}

export function TextToggleRow({
  label,
  enabled,
  color,
  fallback,
  onToggle,
  onColor,
}: {
  label: string;
  enabled: boolean;
  color: string;
  fallback: string;
  onToggle: (v: boolean) => void;
  onColor: (c: string) => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <label className="flex flex-1 items-center gap-2 text-xs cursor-default">
        <input type="checkbox" checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
        {label}
      </label>
      <input
        type="color"
        value={color || fallback}
        onChange={(e) => onColor(e.target.value)}
        className="h-6 w-8 cursor-default rounded bg-transparent border border-border p-0.5"
      />
    </div>
  );
}

export function ExtendToggles({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  return (
    <SettingsRow label="Extend">
      <div className="flex items-center gap-3 text-xs">
        <label className="flex items-center gap-1.5 cursor-default">
          <input
            type="checkbox"
            checked={drawing.extendLeft ?? false}
            onChange={(e) => patch({ extendLeft: e.target.checked })}
          />
          Left
        </label>
        <label className="flex items-center gap-1.5 cursor-default">
          <input
            type="checkbox"
            checked={drawing.extendRight ?? false}
            onChange={(e) => patch({ extendRight: e.target.checked })}
          />
          Right
        </label>
      </div>
    </SettingsRow>
  );
}

export function ArrowheadToggles({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  return (
    <SettingsRow label="Arrows">
      <div className="flex items-center gap-3 text-xs">
        <label className="flex items-center gap-1.5 cursor-default">
          <input
            type="checkbox"
            checked={drawing.arrowStart ?? false}
            onChange={(e) => patch({ arrowStart: e.target.checked })}
          />
          Start
        </label>
        <label className="flex items-center gap-1.5 cursor-default">
          <input
            type="checkbox"
            checked={drawing.arrowEnd ?? false}
            onChange={(e) => patch({ arrowEnd: e.target.checked })}
          />
          End
        </label>
      </div>
    </SettingsRow>
  );
}

export function FillControls({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  return (
    <SettingsRow label="Fill">
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={drawing.fillColor ?? drawing.color}
          onChange={(e) => patch({ fillColor: e.target.value })}
          className="h-6 w-8 cursor-default bg-transparent border-0 p-0"
        />
        <input
          type="range"
          aria-label="Fill opacity"
          min={0}
          max={1}
          step={0.05}
          value={drawing.fillOpacity ?? 0.14}
          onChange={(e) => patch({ fillOpacity: Number.parseFloat(e.target.value) })}
          className="w-20"
        />
      </div>
    </SettingsRow>
  );
}
