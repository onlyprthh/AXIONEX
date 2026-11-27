import { flipPattern, mirrorPattern } from "../../lib/chart-plugins/drawing-tools/barspattern.ts";
import {
  Bell,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Lock,
  LockOpen,
  type LucideIcon,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { useState } from "react";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { FIB_COLORS, FIB_EXT_LEVELS, FIB_LEVELS } from "../../lib/chart-plugins/drawing-tools/resolve.ts";
import { POSITION_DEFAULTS } from "../../lib/chart-plugins/drawing-tools/position-math.ts";
import { cn } from "../../lib/utils.ts";
import {
  DRAWING_WIDTHS,
  TEXT_TOOLS,
  type DrawingLine,
  type DrawingLineStyle,
  type VisibilityRanges,
} from "./constants.ts";
import { VISIBILITY_DEFAULTS } from "../../lib/chart-plugins/drawing-tools/visibility.ts";
import {
  type DrawingTemplate,
  getTemplates,
  saveTemplate,
  setTypeDefault,
} from "./drawingStyles.ts";

// ── Floating toolbar (TradingView-style) shown while a drawing is selected ──

export interface DrawingToolbarProps {
  drawing: DrawingLine;
  onUpdate: (d: DrawingLine) => void;
  onClone: () => void;
  onRemove: () => void;
  onOpenSettings: () => void;
}

const LINE_STYLES: Array<{ style: DrawingLineStyle; dash: string }> = [
  { style: "solid", dash: "" },
  { style: "dashed", dash: "6 4" },
  { style: "dotted", dash: "2 3" },
];

function WidthButtons({ current, onPick }: { current: number; onPick: (w: number) => void }) {
  return (
    <div className="flex items-center gap-0.5">
      {DRAWING_WIDTHS.map((w) => (
        <button
          key={w}
          type="button"
          title={`${w}px`}
          onClick={() => onPick(w)}
          className={cn(
            "px-1.5 py-1.5 rounded hover:bg-secondary",
            current === w ? "bg-primary/15 text-primary" : "text-muted-foreground",
          )}
        >
          <span className="block w-4 rounded-full bg-current" style={{ height: w }} />
        </button>
      ))}
    </div>
  );
}

function LineStyleButtons({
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
              strokeWidth="2"
              strokeDasharray={dash || undefined}
            />
          </svg>
        </button>
      ))}
    </div>
  );
}

// ── Settings dialog (double-click a drawing or gear button) ──────────────────

export interface DrawingSettingsProps {
  drawing: DrawingLine;
  /** Current chart timeframe — stamped as createdTf when scoping visibility. */
  currentTf: string;
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
}

function SettingsRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function ExtendToggles({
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

const FILLABLE = new Set(["rectangle", "ellipse", "triangle", "channel"]);

function FillControls({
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

function ArrowheadToggles({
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

// Tool-specific settings: only expose controls the renderer consumes.
type DrawingEditorProps = { drawing: DrawingLine; patch: (p: Partial<DrawingLine>) => void };

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <SettingsRow label={label}><input aria-label={label} type="color" value={value} onChange={(e) => onChange(e.target.value)} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" /></SettingsRow>;
}

function OpacityRow({ drawing, patch }: DrawingEditorProps) {
  return <SettingsRow label="Background opacity"><div className="flex items-center gap-2"><input aria-label="Background opacity" type="range" min={0} max={1} step={0.05} value={drawing.fillOpacity ?? 0.2} onChange={(e) => patch({ fillOpacity: Number(e.target.value) })} /><span className="w-9 text-right text-xs tabular-nums">{Math.round((drawing.fillOpacity ?? 0.2) * 100)}%</span></div></SettingsRow>;
}

function FibLevelsRow({ drawing, patch }: DrawingEditorProps) {
  const defaults: readonly number[] = drawing.type === "fibextension" ? FIB_EXT_LEVELS : FIB_LEVELS;
  const active = drawing.fibLevels ?? [...defaults];
  const [custom, setCustom] = useState("");
  const [extra, setExtra] = useState<number[]>(() => active.filter((n) => !defaults.includes(n)));
  const levels = [...new Set([...defaults, ...extra, ...active])].sort((a, b) => a - b);
  const setActive = (next: number[]) => patch({ fibLevels: [...new Set(next)].sort((a, b) => a - b) });
  const changeRatio = (old: number, raw: string) => {
    if (!raw.trim()) return;
    const ratio = Number(raw);
    if (!Number.isFinite(ratio) || ratio === old) return;
    setExtra((prev) => [...new Set([...prev.filter((v) => v !== old), ratio])]);
    const colors = { ...drawing.fibLevelColors };
    colors[String(ratio)] = colors[String(old)] ?? FIB_COLORS[FIB_LEVELS.findIndex((v) => v === old)] ?? "#2962ff";
    patch({ fibLevelColors: colors, fibLevels: active.includes(old) ? [...new Set(active.map((v) => v === old ? ratio : v))].sort((a, b) => a - b) : active });
  };
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-2">
      <ToggleRow label="Trend line" checked={drawing.fibShowConnector !== false} onChange={(fibShowConnector) => patch({ fibShowConnector })} />
      <ToggleRow label="Reverse" checked={drawing.reverse ?? false} onChange={(reverse) => patch({ reverse })} />
      <ToggleRow label="Levels" checked={drawing.fibShowLevels !== false} onChange={(fibShowLevels) => patch({ fibShowLevels })} />
      <ToggleRow label="Prices" checked={drawing.fibShowPrices !== false} onChange={(fibShowPrices) => patch({ fibShowPrices })} />
    </div>
    <ExtendToggles drawing={drawing} patch={patch} />
    <SettingsRow label="Label position"><select aria-label="Label position" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.fibLabelSide ?? "left"} onChange={(e) => patch({ fibLabelSide: e.target.value as "left" | "right" })}><option value="left">Left</option><option value="right">Right</option></select></SettingsRow>
    <OpacityRow drawing={drawing} patch={patch} />
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border pt-3">
      {levels.map((level) => <div key={level} className="flex min-w-0 items-center gap-2">
        <input aria-label={`Show level ${level}`} type="checkbox" checked={active.includes(level)} onChange={(e) => setActive(e.target.checked ? [...active, level] : active.filter((n) => n !== level))} />
        <input aria-label={`Ratio ${level}`} type="number" step="any" defaultValue={level} onBlur={(e) => changeRatio(level, e.target.value)} className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs tabular-nums" />
        <input aria-label={`Color level ${level}`} type="color" value={drawing.fibLevelColors?.[String(level)] ?? FIB_COLORS[FIB_LEVELS.findIndex((v) => v === level)] ?? "#2962ff"} onChange={(e) => patch({ fibLevelColors: { ...drawing.fibLevelColors, [String(level)]: e.target.value } })} className="h-6 w-7 shrink-0 cursor-pointer bg-transparent border-0 p-0" />
      </div>)}
    </div>
    <div className="flex gap-2"><input aria-label="Custom Fibonacci level" type="number" step="any" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Custom level" className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs" /><button type="button" className="rounded border border-border px-3 py-1 text-xs hover:bg-secondary disabled:opacity-40" disabled={!custom.trim() || !Number.isFinite(Number(custom))} onClick={() => { const ratio = Number(custom); setExtra((prev) => [...new Set([...prev, ratio])]); setActive([...active, ratio]); setCustom(""); }}>Add level</button></div>
  </div>;
}

function PositionInputs({ drawing, patch }: DrawingEditorProps) {
  const long = drawing.side !== "short";
  const updateEntry = (price: number) => {
    const delta = price - drawing.price;
    patch({ price, stopPrice: drawing.stopPrice === undefined ? undefined : drawing.stopPrice + delta, targetPrice: drawing.targetPrice === undefined ? undefined : drawing.targetPrice + delta });
  };
  return <div className="space-y-3">
    <NumRow label="Account size" value={drawing.accountSize ?? POSITION_DEFAULTS.accountSize} onChange={(v) => { if (v > 0) patch({ accountSize: v }); }} />
    <NumRow label="Lot size" value={drawing.lotSize ?? POSITION_DEFAULTS.lotSize} onChange={(v) => { if (v > 0) patch({ lotSize: v }); }} />
    <NumRow label="Risk %" value={drawing.riskPct ?? POSITION_DEFAULTS.riskPct} onChange={(v) => { if (v >= 0 && v <= 100) patch({ riskPct: v }); }} />
    <NumRow label="Leverage" value={drawing.leverage ?? POSITION_DEFAULTS.leverage} onChange={(v) => { if (v > 0) patch({ leverage: v }); }} />
    <div className="border-t border-border pt-3 space-y-3">
      <NumRow label="Entry price" value={drawing.price} onChange={updateEntry} />
      <NumRow label="Profit level" value={drawing.targetPrice} onChange={(v) => { if (long ? v > drawing.price : v < drawing.price) patch({ targetPrice: v }); }} />
      <NumRow label="Stop level" value={drawing.stopPrice} onChange={(v) => { if (long ? v < drawing.price : v > drawing.price) patch({ stopPrice: v }); }} />
    </div>
  </div>;
}

const RANGE_TYPES = new Set(["daterange", "pricerange", "datepricerange"]);

function RangeSettings({ drawing, patch }: DrawingEditorProps) {
  return <div className="space-y-3">
    <ColorRow label="Background" value={drawing.fillColor ?? drawing.color} onChange={(fillColor) => patch({ fillColor })} />
    <OpacityRow drawing={drawing} patch={patch} />
    <ToggleRow label="Border" checked={drawing.rangeShowBorder ?? false} onChange={(rangeShowBorder) => patch({ rangeShowBorder })} />
    <ToggleRow label="Show statistics" checked={drawing.rangeShowStats !== false} onChange={(rangeShowStats) => patch({ rangeShowStats })} />
    {drawing.type !== "pricerange" && <ToggleRow label="Volume" checked={drawing.rangeShowVolume !== false} onChange={(rangeShowVolume) => patch({ rangeShowVolume })} />}
    <ColorRow label="Statistics background" value={drawing.rangeLabelColor ?? "#252a34"} onChange={(rangeLabelColor) => patch({ rangeLabelColor })} />
    <ColorRow label="Statistics text" value={drawing.rangeTextColor ?? "#e4e7ed"} onChange={(rangeTextColor) => patch({ rangeTextColor })} />
  </div>;
}

function NumRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number) => void;
}) {
  return (
    <SettingsRow label={label}>
      <input
        type="number"
        aria-label={label}
        step="any"
        value={value != null && Number.isFinite(value) ? value : ""}
        onChange={(e) => {
          const v = Number.parseFloat(e.target.value);
          if (Number.isFinite(v)) onChange(v);
        }}
        className="bg-secondary text-xs rounded px-1.5 py-1 border border-border w-28 text-right"
      />
    </SettingsRow>
  );
}

// Point-list tools must update their real geometry, not just legacy mirrors.
function CoordinateInputs({ drawing, patch }: DrawingEditorProps) {
  const isPos = drawing.type === "position";
  const setPoint = (index: number, p: Partial<{ time: number; price: number }>) => {
    if (!drawing.points?.length) return;
    const points = drawing.points.map((point, i) => i === index ? { ...point, ...p } : point);
    const first = points[0]!;
    const last = points[points.length - 1]!;
    patch({ points, time: first.time, price: first.price, time2: last.time, price2: last.price });
  };
  if (drawing.points?.length) return <div className="space-y-3">
    {drawing.points.map((point, index) => <div key={index} className="space-y-2 border-b border-border/50 pb-2">
      <div className="text-xs font-medium">Point {index + 1}</div>
      <NumRow label={`Price ${index + 1}`} value={point.price} onChange={(price) => setPoint(index, { price })} />
      <NumRow label={`Time ${index + 1} (Unix seconds)`} value={point.time} onChange={(time) => setPoint(index, { time: Math.round(time) })} />
    </div>)}
  </div>;
  return <div className="space-y-3">
    <NumRow label={isPos ? "Entry" : "Price 1"} value={drawing.price} onChange={(price) => {
      if (isPos) {
        const delta = price - drawing.price;
        patch({ price, stopPrice: drawing.stopPrice === undefined ? undefined : drawing.stopPrice + delta, targetPrice: drawing.targetPrice === undefined ? undefined : drawing.targetPrice + delta });
      } else patch({ price });
    }} />
    {drawing.time != null && <NumRow label="Time 1 (Unix seconds)" value={drawing.time} onChange={(time) => patch({ time: Math.round(time) })} />}
    {drawing.price2 != null && !isPos && <NumRow label="Price 2" value={drawing.price2} onChange={(price2) => patch({ price2 })} />}
    {drawing.time2 != null && <NumRow label="Time 2 (Unix seconds)" value={drawing.time2} onChange={(time2) => patch({ time2: Math.round(time2) })} />}
    {drawing.price3 != null && <NumRow label="Price 3" value={drawing.price3} onChange={(price3) => patch({ price3 })} />}
    {drawing.time3 != null && <NumRow label="Time 3 (Unix seconds)" value={drawing.time3} onChange={(time3) => patch({ time3: Math.round(time3) })} />}
  </div>;
}

const FONT_SIZES = [8, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48];

function TextFormatBar({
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

function TextToggleRow({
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

// TradingView-style text editor: large multi-line input plus rich styling.
function TextSettings({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  return (
    <div className="space-y-2.5">
      <TextFormatBar drawing={drawing} patch={patch} />
      <textarea
        value={drawing.text ?? ""}
        onChange={(e) => patch({ text: e.target.value })}
        placeholder="Text"
        rows={5}
        style={{
          fontWeight: drawing.bold ? 700 : 400,
          fontStyle: drawing.italic ? "italic" : "normal",
        }}
        className="min-h-[120px] w-full resize-y rounded-md border border-border bg-secondary px-2.5 py-2 text-sm leading-relaxed focus:outline-none focus:ring-1 focus:ring-primary/40"
      />
      <TextToggleRow
        label="Background"
        enabled={Boolean(drawing.textBg)}
        color={drawing.textBgColor ?? ""}
        fallback="#1e222d"
        onToggle={(textBg) => patch({ textBg })}
        onColor={(textBgColor) => patch({ textBgColor, textBg: true })}
      />
      <TextToggleRow
        label="Border"
        enabled={Boolean(drawing.textBorder)}
        color={drawing.textBorderColor ?? ""}
        fallback={drawing.color}
        onToggle={(textBorder) => patch({ textBorder })}
        onColor={(textBorderColor) => patch({ textBorderColor, textBorder: true })}
      />
    </div>
  );
}

// Line/shape style controls (everything except text drawings).
function LineStyleSection({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  return (
    <>
      <SettingsRow label="Color">
        <input
          type="color"
          value={drawing.color}
          onChange={(e) => patch({ color: e.target.value })}
          className="h-6 w-10 cursor-default bg-transparent border-0 p-0"
        />
      </SettingsRow>
      <SettingsRow label="Width">
        <WidthButtons current={drawing.width ?? 2} onPick={(width) => patch({ width })} />
      </SettingsRow>
      <SettingsRow label="Style">
        <LineStyleButtons
          current={drawing.lineStyle ?? "solid"}
          onPick={(lineStyle) => patch({ lineStyle })}
        />
      </SettingsRow>
      {drawing.type === "trendline" && <ExtendToggles drawing={drawing} patch={patch} />}
      {(drawing.type === "gannbox" || drawing.type === "fibspeedfan" || drawing.type === "gannsquare") && (
        <SettingsRow label="">
          <label className="flex items-center gap-1.5 text-xs cursor-default">
            <input type="checkbox" checked={drawing.reverse ?? false} onChange={(e) => patch({ reverse: e.target.checked })} />
            Reverse
          </label>
        </SettingsRow>
      )}
      {drawing.type === "barspattern" && (
        <>
          <SettingsRow label="Mode">
            <select
              className="rounded border border-border bg-background px-2 py-1 text-xs"
              value={drawing.barsMode ?? "bars"}
              onChange={(e) => patch({ barsMode: e.target.value as NonNullable<DrawingLine["barsMode"]> })}
            >
              <option value="bars">HL Bars</option>
              <option value="openclose">OC Bars</option>
              <option value="line">Line - close</option>
              <option value="lineopen">Line - open</option>
              <option value="linehigh">Line - high</option>
              <option value="linelow">Line - low</option>
              <option value="linehl2">Line - HL/2</option>
            </select>
          </SettingsRow>
          <SettingsRow label="">
            <label className="flex items-center gap-1.5 text-xs cursor-default">
              <input type="checkbox" checked={drawing.mirrored ?? false} onChange={(e) => patch(mirrorBars(drawing, e.target.checked))} />
              Mirrored
            </label>
            <label className="ml-3 flex items-center gap-1.5 text-xs cursor-default">
              <input type="checkbox" checked={drawing.flipped ?? false} onChange={(e) => patch(flipBars(drawing, e.target.checked))} />
              Flipped
            </label>
          </SettingsRow>
        </>
      )}
      {drawing.type === "fibspiral" && (
        <SettingsRow label="">
          <label className="flex items-center gap-1.5 text-xs cursor-default">
            <input
              type="checkbox"
              checked={drawing.counterclockwise ?? false}
              onChange={(e) => patch({ counterclockwise: e.target.checked })}
            />
            Counterclockwise
          </label>
        </SettingsRow>
      )}
      {(drawing.type === "trendline" || drawing.type === "arrow") && (
        <ArrowheadToggles drawing={drawing} patch={patch} />
      )}
      {FILLABLE.has(drawing.type) && <FillControls drawing={drawing} patch={patch} />}
      {drawing.type === "position" && <><ColorRow label="Profit zone" value={drawing.positionProfitColor ?? "#089981"} onChange={(positionProfitColor) => patch({ positionProfitColor })} /><ColorRow label="Stop zone" value={drawing.positionStopColor ?? "#f23645"} onChange={(positionStopColor) => patch({ positionStopColor })} /><OpacityRow drawing={drawing} patch={patch} /><ToggleRow label="Always show statistics" checked={drawing.alwaysShowStats ?? false} onChange={(alwaysShowStats) => patch({ alwaysShowStats })} /></>}
      {RANGE_TYPES.has(drawing.type) && <RangeSettings drawing={drawing} patch={patch} />}
      {(drawing.type === "fibonacci" || drawing.type === "fibextension") && (
        <FibLevelsRow drawing={drawing} patch={patch} />
      )}
    </>
  );
}

// Save the drawing's look as the per-type default (new drawings inherit it) or
// as a named template (applied from the dialog footer's Template dropdown).
function StyleTools({
  drawing,
  onTemplatesChanged,
}: {
  drawing: DrawingLine;
  onTemplatesChanged: () => void;
}) {
  const btn = "px-2 py-1 rounded text-xs bg-secondary hover:bg-secondary/70";
  return (
    <div className="space-y-2 pt-1 border-t border-border/60">
      <div className="flex items-center gap-2">
        <button type="button" className={btn} onClick={() => setTypeDefault(drawing.type, drawing)}>
          Set as default
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => {
            const name = window.prompt("Template name")?.trim();
            if (name) {
              saveTemplate(name, drawing);
              onTemplatesChanged();
            }
          }}
        >
          Save template
        </button>
      </div>
    </div>
  );
}

// TradingView's Text tab, in order: text-colour swatch, font size, Bold /
// Italic, multi-line "Add text" box, Text alignment (vertical, horizontal).
function TextTab({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const defaultH =
    drawing.type === "trendline" || drawing.type === "horizontal" || drawing.type === "horzray"
      ? "right"
      : drawing.type === "crossline"
        ? "left"
        : "center";
  const toggle =
    "h-7 w-7 rounded border border-border flex items-center justify-center text-sm hover:bg-secondary";
  const on = "bg-primary/20 text-primary border-primary/40";
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={drawing.textColor ?? drawing.color}
          onChange={(e) => patch({ textColor: e.target.value })}
          title="Text color"
          className="h-7 w-9 cursor-default rounded bg-transparent border border-border p-0.5"
        />
        <select
          value={drawing.fontSize ?? 12}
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
      <textarea
        value={drawing.text ?? ""}
        onChange={(e) => patch({ text: e.target.value })}
        placeholder="Add text"
        rows={5}
        style={{
          fontWeight: drawing.bold ? 700 : 400,
          fontStyle: drawing.italic ? "italic" : "normal",
        }}
        className="min-h-[120px] w-full resize-y rounded-md border border-border bg-secondary px-2.5 py-2 text-sm leading-relaxed focus:outline-none focus:ring-1 focus:ring-primary/40"
      />
      <div className="space-y-1.5">
        <span className="text-xs text-muted-foreground">Text alignment</span>
        <div className="flex gap-2">
          <select
            value={drawing.textAlignV ?? "middle"}
            onChange={(e) => patch({ textAlignV: e.target.value as NonNullable<DrawingLine["textAlignV"]> })}
            className="h-7 rounded border border-border bg-secondary px-1.5 text-xs"
            title="Vertical alignment"
          >
            <option value="top">Top</option>
            <option value="middle">Middle</option>
            <option value="bottom">Bottom</option>
          </select>
          <select
            value={drawing.textAlignH ?? defaultH}
            onChange={(e) => patch({ textAlignH: e.target.value as NonNullable<DrawingLine["textAlignH"]> })}
            className="h-7 rounded border border-border bg-secondary px-1.5 text-xs"
            title="Horizontal alignment"
          >
            <option value="left">Left</option>
            <option value="center">Center</option>
            <option value="right">Right</option>
          </select>
        </div>
      </div>
    </div>
  );
}

// One min–max interval row of the Visibility tab.
function RangeRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: [number, number];
  onChange: (v: [number, number]) => void;
}) {
  const num = "w-16 rounded border border-border bg-secondary px-1.5 py-1 text-xs text-right";
  return (
    <SettingsRow label={label}>
      <div className="flex items-center gap-1.5">
        <input
          type="number"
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
          value={value[1]}
          onChange={(e) => {
            const v = Number.parseInt(e.target.value, 10);
            if (Number.isFinite(v)) onChange([value[0], Math.max(v, value[0])]);
          }}
          className={num}
        />
      </div>
    </SettingsRow>
  );
}

// TradingView's Visibility tab: scope plus the per-interval ranges the
// drawing shows on. Rows at TradingView's defaults are not stored, so a
// drawing with no visibilityRanges behaves exactly as before.
function VisibilityTab({
  drawing,
  currentTf,
  patch,
}: {
  drawing: DrawingLine;
  currentTf: string;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  const ranges: VisibilityRanges = drawing.visibilityRanges ?? {};
  const setRanges = (next: VisibilityRanges) => {
    const pruned: VisibilityRanges = { ...next };
    (Object.keys(VISIBILITY_DEFAULTS) as (keyof VisibilityRanges)[]).forEach((k) => {
      const def = VISIBILITY_DEFAULTS[k];
      const val = pruned[k];
      const same = Array.isArray(def)
        ? Array.isArray(val) && val[0] === def[0] && val[1] === def[1]
        : val === def;
      if (same) delete pruned[k];
    });
    patch({ visibilityRanges: Object.keys(pruned).length ? pruned : undefined });
  };
  const setRange = <K extends keyof VisibilityRanges>(key: K, value: VisibilityRanges[K]) =>
    setRanges({ ...ranges, [key]: value });
  return (
    <div className="space-y-2.5">
      <SettingsRow label="Show on">
        <select
          value={drawing.visibility === "tf" ? "tf" : "all"}
          onChange={(e) =>
            patch(
              e.target.value === "tf"
                ? { visibility: "tf", createdTf: drawing.createdTf ?? currentTf }
                : { visibility: "all" },
            )
          }
          className="bg-secondary text-xs rounded px-1.5 py-1 border border-border"
        >
          <option value="all">All timeframes</option>
          <option value="tf">Only {drawing.createdTf ?? currentTf}</option>
        </select>
      </SettingsRow>
      {drawing.visibility === "tf" && (
        <p className="text-[11px] text-muted-foreground">
          Scoped to {drawing.createdTf ?? currentTf} — the ranges below apply when shown on all
          timeframes.
        </p>
      )}
      <div className="pt-1 border-t border-border/60" />
      <SettingsRow label="Ticks">
        <input
          type="checkbox"
          checked={ranges.ticks ?? true}
          onChange={(e) => setRange("ticks", e.target.checked)}
        />
      </SettingsRow>
      <RangeRow label="Seconds" value={ranges.seconds ?? [0, 59]} onChange={(v) => setRange("seconds", v)} />
      <RangeRow label="Minutes" value={ranges.minutes ?? [1, 59]} onChange={(v) => setRange("minutes", v)} />
      <RangeRow label="Hours" value={ranges.hours ?? [1, 24]} onChange={(v) => setRange("hours", v)} />
      <RangeRow label="Days" value={ranges.days ?? [1, 366]} onChange={(v) => setRange("days", v)} />
      <RangeRow label="Weeks" value={ranges.weeks ?? [1, 52]} onChange={(v) => setRange("weeks", v)} />
      <RangeRow label="Months" value={ranges.months ?? [1, 12]} onChange={(v) => setRange("months", v)} />
      <SettingsRow label="Ranges">
        <input
          type="checkbox"
          checked={ranges.ranges ?? true}
          onChange={(e) => setRange("ranges", e.target.checked)}
        />
      </SettingsRow>
      <p className="text-[11px] text-muted-foreground">
        Seconds, ticks and ranges have no chart in this terminal; those rows are stored but do not
        hide the drawing here.
      </p>
    </div>
  );
}

const DRAWING_DISPLAY_NAMES: Partial<Record<DrawingLine["type"], string>> = {
  trendline: "Trendline",
  horizontal: "Horizontal line",
  horzray: "Horizontal ray",
  vertical: "Vertical line",
  crossline: "Cross line",
  rectangle: "Rectangle",
  rotatedrect: "Rotated rectangle",
  ellipse: "Ellipse",
  triangle: "Triangle",
  channel: "Parallel channel",
  flatbottom: "Flat top/bottom",
  disjointchannel: "Disjoint channel",
  text: "Text",
  fibonacci: "Fib retracement",
  fibextension: "Fib extension",
  daterange: "Date range",
  pricerange: "Price range",
  datepricerange: "Date and price range",
};

export function DrawingSettingsDialog({
  drawing,
  currentTf,
  onUpdate,
  onRemove,
  onClose,
}: DrawingSettingsProps) {
  const drag = useDragOffset();
  const isText = drawing.type === "text";
  const hasTextTab = isText || TEXT_TOOLS.has(drawing.type);
  const isPosition = drawing.type === "position";
  type SettingsTab = "inputs" | "style" | "text" | "coordinates" | "visibility";
  const tabs: { id: SettingsTab; label: string }[] = [
    ...(isPosition ? [{ id: "inputs" as const, label: "Inputs" }] : []),
    ...(!isText ? [{ id: "style" as const, label: "Style" }] : []),
    ...(hasTextTab ? [{ id: "text" as const, label: "Text" }] : []),
    { id: "coordinates" as const, label: "Coordinates" },
    { id: "visibility" as const, label: "Visibility" },
  ];
  // Edits are a draft until Ok — Cancel (or Escape, or the X) reverts, as on
  // TradingView. The old docked side panel did not match TradingView's
  // centred tabbed dialog, so it is replaced by this one.
  const [draft, setDraft] = useState(drawing);
  const [tab, setTab] = useState<SettingsTab>(isPosition ? "inputs" : isText ? "text" : "style");
  const [templates, setTemplates] = useState<DrawingTemplate[]>(() => getTemplates());
  const patch = (p: Partial<DrawingLine>) => setDraft((prev) => ({ ...prev, ...p }));
  const title =
    (isPosition ? drawing.side === "short" ? "Short position" : "Long position" : DRAWING_DISPLAY_NAMES[drawing.type]) ??
    drawing.type.charAt(0).toUpperCase() + drawing.type.slice(1);
  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
      <div
        role="dialog"
        style={drag.style}
        aria-label={`${title} settings`}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
        className="tv-plate nexus-drawing-settings pointer-events-auto flex max-h-[calc(100%-2rem)] w-[440px] max-w-[calc(100%-2rem)] flex-col rounded-xl p-4 shadow-2xl"
      >
        <div onPointerDown={drag.onPointerDown} onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) drag.reset(); }} title="Drag to move; double-click to center" className="nexus-dialog-grip flex items-center justify-between pb-2">
          <span className="text-sm font-semibold">{title}</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-1 rounded hover:bg-secondary text-muted-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mt-2 flex gap-1 border-b border-border" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                "px-2.5 py-1.5 text-xs border-b-2 -mb-px",
                tab === t.id
                  ? "border-primary text-foreground font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="min-h-0 overflow-y-auto py-3 pr-1">
          {tab === "inputs" && <PositionInputs drawing={draft} patch={patch} />}
          {tab === "style" && (
            <div className="space-y-3">
              <LineStyleSection drawing={draft} patch={patch} />
              <StyleTools drawing={draft} onTemplatesChanged={() => setTemplates(getTemplates())} />
            </div>
          )}
          {tab === "text" &&
            (isText ? (
              <TextSettings drawing={draft} patch={patch} />
            ) : (
              <TextTab drawing={draft} patch={patch} />
            ))}
          {tab === "coordinates" && <CoordinateInputs drawing={draft} patch={patch} />}
          {tab === "visibility" && (
            <VisibilityTab drawing={draft} currentTf={currentTf} patch={patch} />
          )}
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-border">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onRemove();
                onClose();
              }}
              className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-[#f23645] hover:bg-[#f23645]/10"
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </button>
            {templates.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const t = templates.find((x) => x.name === e.target.value);
                  if (t) patch(t.style);
                }}
                aria-label="Template"
                className="bg-secondary text-xs rounded px-1.5 py-1 border border-border max-w-28"
              >
                <option value="">Template…</option>
                {templates.map((t) => (
                  <option key={t.name} value={t.name}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1 rounded text-xs border border-border hover:bg-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                onUpdate(draft);
                onClose();
              }}
              className="nexus-drawing-apply px-4 py-1.5 rounded-md text-xs font-medium"
            >
              Ok
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Right-click context menu ─────────────────────────────────────────────────

export interface DrawingContextMenuProps {
  drawing: DrawingLine;
  x: number;
  y: number;
  onClose: () => void;
  onSettings: () => void;
  onDuplicate: () => void;
  onReorder: (dir: "front" | "back") => void;
  onToggleLock: () => void;
  onToggleAlert: () => void;
  onRemove: () => void;
}

function MenuItem({
  icon: Icon,
  label,
  danger,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-secondary text-left",
        danger ? "text-[#f23645]" : "text-foreground",
      )}
    >
      <Icon className="h-3.5 w-3.5" />
      {label}
    </button>
  );
}

export function DrawingContextMenu({
  drawing,
  x,
  y,
  onClose,
  onSettings,
  onDuplicate,
  onReorder,
  onToggleLock,
  onToggleAlert,
  onRemove,
}: DrawingContextMenuProps) {
  const canAlert = drawing.type === "horizontal" || drawing.type === "trendline";
  const act = (fn: () => void) => () => {
    fn();
    onClose();
  };
  return (
    <>
      <button
        type="button"
        aria-label="Close menu"
        className="fixed inset-0 z-40 cursor-default"
        onClick={onClose}
      />
      <div
        role="menu"
        className="fixed z-40 w-44 rounded-md bg-card border border-border shadow-2xl py-1"
        style={{ left: x, top: y }}
      >
        <MenuItem icon={Settings2} label="Settings" onClick={act(onSettings)} />
        <MenuItem icon={Copy} label="Duplicate" onClick={act(onDuplicate)} />
        <MenuItem
          icon={ChevronsUp}
          label="Bring to front"
          onClick={act(() => onReorder("front"))}
        />
        <MenuItem icon={ChevronsDown} label="Send to back" onClick={act(() => onReorder("back"))} />
        <MenuItem
          icon={drawing.locked ? LockOpen : Lock}
          label={drawing.locked ? "Unlock" : "Lock"}
          onClick={act(onToggleLock)}
        />
        {canAlert && (
          <MenuItem
            icon={Bell}
            label={drawing.alertEnabled ? "Remove alert" : "Add alert"}
            onClick={act(onToggleAlert)}
          />
        )}
        <div className="my-1 border-t border-border/60" />
        <MenuItem icon={Trash2} label="Delete" danger onClick={act(onRemove)} />
      </div>
    </>
  );
}

// Bars pattern Mirror / Flip (TradingView's _mirror / _flip): change the copy
// and swap the two points' prices.
function swapPrices(d: DrawingLine): Partial<DrawingLine> {
  const [p, q] = d.points ?? [];
  if (!p || !q) return {};
  const points = [{ ...p, price: q.price }, { ...q, price: p.price }];
  return { points, price: points[0]!.price, price2: points[1]!.price };
}
function mirrorBars(d: DrawingLine, mirrored: boolean): Partial<DrawingLine> {
  return { mirrored, pattern: d.pattern && mirrorPattern(d.pattern), ...swapPrices(d) };
}
function flipBars(d: DrawingLine, flipped: boolean): Partial<DrawingLine> {
  return { flipped, pattern: d.pattern && flipPattern(d.pattern), ...swapPrices(d) };
}
