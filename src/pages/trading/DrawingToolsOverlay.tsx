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
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { drawingsEqual } from "../../lib/drawing-equals.ts";
import { FIB_EXT_LEVELS, FIB_LEVELS } from "../../lib/chart-plugins/drawing-tools/resolve.ts";
import { FIB_LEVELS_TV, fibLevelColor } from "../../lib/chart-plugins/drawing-tools/fibtools.ts";
import { POSITION_DEFAULTS, POSITION_STATS, levelFromTicks, levelTicks, validatePosition } from "../../lib/chart-plugins/drawing-tools/position-math.ts";
import { cn } from "../../lib/utils.ts";
import {
  DEFAULT_FILL_OPACITY,
  DRAWING_WIDTHS,
  DEFAULT_DRAWING_STROKE,
  MAX_DRAWING_STROKE,
  normalizeDrawingStrokeWidths,
  timeframeMs,
  type DrawingLine,
  type VisibilityRanges,
} from "./constants.ts";
import {
  FONT_SIZES,
  POSITION_CURRENCIES,
  SCHEMA_VERSION,
  getToolSchema,
  schemaDefaultsFor,
  type SettingsTab,
} from "./drawing-settings-schema.ts";
import { FILLABLE_TYPES } from "./drawing-settings-schema.ts";
import { formatAxisTime } from "../../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import { resolveRangeStatsFields } from "../../lib/chart-plugins/drawing-tools/range-stats.ts";
import { baseHex, hexAlpha, withOpacity } from "../chart/colors.ts";
import { ColorPicker } from "../chart/ColorPicker.tsx";
import {
  ColorRow,
  ExtendToggles,
  FillControls,
  LineStyleButtons,
  NumRow,
  OpacityRow,
  OpacitySlider,
  RangeRow,
  SettingsRow,
  TextFormatBar,
  TextToggleRow,
  ToggleRow,
  WidthButtons,
} from "./drawing-settings-widgets.tsx";
import { VISIBILITY_DEFAULTS } from "../../lib/chart-plugins/drawing-tools/visibility.ts";
import { profileValueAreaFor, profilePoints } from "../../lib/chart-plugins/drawing-tools/volume-profile.ts";
import {
  displaceDrawings,
  isFillCapable,
  isLineCapable,
  isPriceLabelCapable,
  isProfile,
  isTextCapable,
  parseDisplacementExpr,
} from "./bulk-style.ts";
import {
  type DrawingTemplate,
  deleteTemplate,
  getStyleDefaults,
  getTemplatesFor,
  saveTemplate,
  setTypeDefault,
  rememberDrawingStyle,
} from "./drawingStyles.ts";

// ── Floating toolbar (TradingView-style) shown while a drawing is selected ──

export interface DrawingToolbarProps {
  drawing: DrawingLine;
  onUpdate: (d: DrawingLine) => void;
  onClone: () => void;
  onRemove: () => void;
  onOpenSettings: () => void;
}

export interface DrawingSettingsProps {
  drawing: DrawingLine;
  /** Current chart timeframe — stamped as createdTf when scoping visibility. */
  currentTf: string;
  /** One tick of the charted instrument (position prices snap to it). */
  tickSize?: number;
  /** Bar-index resolvers for the Coordinates tab — TradingView shows price
   * + bar per anchor. Absent when the chart's candles are not available. */
  barIndexOf?: (time: number) => number | null;
  barTimeAt?: (index: number) => number | null;
  onUpdate: (d: DrawingLine) => void;
  onRemove: () => void;
  onClose: () => void;
  /**
   * Live preview: called with the draft on every edit (the chart renders
   * the draft while the dialog is open) and with null when the dialog
   * closes without committing, so Cancel / Escape / X reverts the chart
   * to the original drawing. Ok commits via onUpdate instead.
   */
  onPreview?: (d: DrawingLine | null) => void;
  initialTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
}

// Tool-specific settings: only expose controls the renderer consumes.
type DrawingEditorProps = {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
  tickSize?: number;
  barIndexOf?: (time: number) => number | null;
  barTimeAt?: (index: number) => number | null;
};

// TradingView's line-end control: Normal or Arrow, one select per end.
function EndMarkerRow({
  label,
  arrow,
  onChange,
}: {
  label: string;
  arrow: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <SettingsRow label={label}>
      <select
        aria-label={label}
        className="rounded border border-border bg-background px-2 py-1 text-xs"
        value={arrow ? "arrow" : "normal"}
        onChange={(e) => onChange(e.target.value === "arrow")}
      >
        <option value="normal">Normal</option>
        <option value="arrow">Arrow</option>
      </select>
    </SettingsRow>
  );
}

function FibPopup({ label, preview, children }: { label: string; preview: React.ReactNode; children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [position,setPosition] = useState({left:0,top:0,maxHeight:0});
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => setOpen(false);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!anchor.current || !menu.current) return;
      const rect=anchor.current.getBoundingClientRect(), width=menu.current.offsetWidth, height=menu.current.scrollHeight;
      const left=Math.max(8,Math.min(rect.left,window.innerWidth-width-8));
      const below=window.innerHeight-rect.bottom-8, above=rect.top-8;
      const useAbove=below<Math.min(height,240)&&above>below;
      const maxHeight=Math.max(0,useAbove?above:below);
      setPosition({left,top:useAbove?Math.max(8,rect.top-Math.min(height,maxHeight)-4):rect.bottom+4,maxHeight});
    };
    place();
    const outside=(event:PointerEvent)=>{const target=event.target as Node;if(!anchor.current?.contains(target)&&!menu.current?.contains(target))setOpen(false);};
    window.addEventListener("pointerdown",outside,true);
    window.addEventListener("resize",place);
    window.addEventListener("scroll",place,true);
    return ()=>{window.removeEventListener("pointerdown",outside,true);window.removeEventListener("resize",place);window.removeEventListener("scroll",place,true);};
  },[open]);
  return <>
    <button ref={anchor} type="button" aria-label={label} aria-expanded={open} className="fib-control fib-popup-trigger" onClick={()=>setOpen(v=>!v)}>{preview}</button>
    {open&&createPortal(<div className="opencharts nexus-hosted" data-theme={document.documentElement.classList.contains("light")?"light":"dark"}><div ref={menu} role="menu" aria-label={label} className="tv-plate fib-picker fib-floating-menu" style={position} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();close();anchor.current?.focus();}}}>{children(close)}</div></div>,document.body)}
  </>;
}
function FibLinePreview({ width, style = "solid" }: { width: number; style?: DrawingLine["lineStyle"] }) {
  return <svg width="54" height="14" viewBox="0 0 54 14" aria-hidden="true"><path d="M2 7 H52" stroke="currentColor" strokeWidth={width} strokeDasharray={style === "dashed" ? "6 4" : style === "dotted" ? "1 4" : undefined}/></svg>;
}
function FibWidthMenu({ current, onPick }: { current: number; onPick: (v: number) => void }) {
  return <FibPopup label="Levels line width" preview={<FibLinePreview width={current}/>}>{close => <div className="fib-menu-list">{DRAWING_WIDTHS.map(width => <button key={width} type="button" title={`${width}px`} aria-pressed={current === width} onClick={() => { onPick(width); close(); }}><FibLinePreview width={width}/></button>)}</div>}</FibPopup>;
}
function FibStyleMenu({ current, onPick }: { current: NonNullable<DrawingLine["lineStyle"]>; onPick: (v: NonNullable<DrawingLine["lineStyle"]>) => void }) {
  return <FibPopup label="Levels line style" preview={<FibLinePreview width={1} style={current}/>}>{close => <div className="fib-menu-list">{(["solid","dashed","dotted"] as const).map(style => <button key={style} type="button" title={style} aria-pressed={current === style} onClick={() => { onPick(style); close(); }}><FibLinePreview width={1} style={style}/><span>{style === "solid" ? "Line" : style === "dashed" ? "Dashed line" : "Dotted line"}</span></button>)}</div>}</FibPopup>;
}
/** Compact trendline-specific controls. All patches use the same dialog draft. */
function PrecisionLinePicker({drawing,patch,showStyle=true,label="Line appearance"}:DrawingEditorProps & {showStyle?:boolean;label?:string}) {
  return (
      <FibPopup label={label} preview={<><span className="position-color-checker"><span style={{background:baseHex(drawing.color),opacity:hexAlpha(drawing.color)}}/></span><FibLinePreview width={drawing.width??DEFAULT_DRAWING_STROKE} style={drawing.lineStyle}/></>}>{()=> <>
        <ColorPicker color={baseHex(drawing.color)} opacity={hexAlpha(drawing.color)} onColorChange={color=>patch({color:withOpacity(color,hexAlpha(drawing.color))})} onOpacityChange={opacity=>patch({color:withOpacity(drawing.color,opacity)})} onClose={()=>{}}/>
        <div className="fib-picker-extra"><span>Thickness</span><WidthButtons current={drawing.width??DEFAULT_DRAWING_STROKE} onPick={width=>patch({width})}/>{showStyle&&<><span>Line style</span><LineStyleButtons current={drawing.lineStyle??"solid"} onPick={lineStyle=>patch({lineStyle})}/></>}</div>
      </>}</FibPopup>);
}
function HorizontalRayStyleSection({drawing,patch}:DrawingEditorProps) {
  return <div className="trendline-style-form horizontal-ray-style-form">
    <div className="fib-form-row"><span>Line</span><div className="flex items-center"><PrecisionLinePicker drawing={drawing} patch={patch}/></div></div>
    <ToggleRow label="Price label" checked={drawing.showPriceLabels!==false} onChange={showPriceLabels=>patch({showPriceLabels})}/>
  </div>;
}
function TrendlineStyleSection({drawing,patch}:DrawingEditorProps) {
  const marker=(left:boolean) => {
    const arrow=left?!!drawing.arrowStart:!!drawing.arrowEnd;
    const label=left?"Left end":"Right end";
    return <FibPopup label={label} preview={<svg width="30" height="18" viewBox="0 0 30 18" aria-hidden="true"><path d="M4 9H26" stroke="currentColor" strokeWidth="1"/>{arrow?<path d={left?"M10 4L4 9L10 14":"M20 4L26 9L20 14"} fill="none" stroke="currentColor"/>:<circle cx={left?4:26} cy="9" r="2.5" fill="var(--settings-field,#151515)" stroke="currentColor"/>}</svg>}>{close=><div className="fib-menu-list">{[false,true].map(value=><button type="button" key={String(value)} aria-pressed={arrow===value} onClick={()=>{patch(left?{arrowStart:value}:{arrowEnd:value});close();}}>{value?"Arrow":"Normal"}</button>)}</div>}</FibPopup>;
  };

  const fields = [["price","Price range"],["pct","Percent change"],["pips","Change in pips"],["bars","Bars range"],["datetime","Date/time range"],["distance","Distance"],["angle","Angle"]] as const;
  return <div className="trendline-style-form">
    <div className="fib-form-row"><span>Line</span><div className="flex items-center gap-2"><PrecisionLinePicker drawing={drawing} patch={patch}/>{marker(true)}{marker(false)}</div></div>
    <div className="fib-form-row"><span>Extend</span><select aria-label="Extend" value={drawing.extendLeft?drawing.extendRight?"both":"left":drawing.extendRight?"right":"none"} onChange={e=>patch({extendLeft:e.target.value==="left"||e.target.value==="both",extendRight:e.target.value==="right"||e.target.value==="both"})}><option value="none">Don't extend</option><option value="left">Extend left</option><option value="right">Extend right</option><option value="both">Extend both ways</option></select></div>
    <ToggleRow label="Middle point" checked={drawing.middlePoint??false} onChange={middlePoint=>patch({middlePoint})}/>
    <ToggleRow label="Price labels" checked={drawing.showPriceLabels??false} onChange={showPriceLabels=>patch({showPriceLabels})}/>
    <span className="trendline-info">INFO</span>
    <div className="fib-form-row"><span>Stats</span><select aria-label="Stats" value={drawing.showStats?"visible":"hidden"} onChange={e=>patch({showStats:e.target.value==="visible"})}><option value="hidden">Hidden</option><option value="visible">Visible</option></select></div>
    {drawing.showStats&&<div className="grid grid-cols-2 gap-3">{fields.map(([key,label])=><ToggleRow key={key} label={label} checked={drawing.statsFields?.[key]!==false} onChange={value=>patch({statsFields:{...drawing.statsFields,[key]:value}})}/>)}</div>}
    <div className="fib-form-row"><span>Stats position</span><select aria-label="Stats position" value={drawing.statsPosition??"end"} onChange={e=>patch({statsPosition:e.target.value as DrawingLine["statsPosition"]})}><option value="end">Right</option><option value="middle">Center</option><option value="start">Left</option><option value="auto">Auto</option></select></div>
    <ToggleRow label="Always show stats" checked={drawing.alwaysShowStats??false} onChange={alwaysShowStats=>patch({alwaysShowStats})}/>
  </div>;
}

function FibConnectorControl({ drawing, patch }: DrawingEditorProps) {
  return <div className="fib-form-row"><ToggleRow label="Trend line" checked={drawing.fibShowConnector !== false} onChange={fibShowConnector => patch({fibShowConnector})}/>
    <FibPopup label="Trend line appearance" preview={<><span className="fib-swatch" style={{background: drawing.color}}/><FibLinePreview width={drawing.width ?? DEFAULT_DRAWING_STROKE} style={drawing.lineStyle ?? "dashed"}/></>}>{() => <>
      <ColorPicker color={baseHex(drawing.color)} opacity={hexAlpha(drawing.color)} onColorChange={color => patch({color:withOpacity(color,hexAlpha(drawing.color))})} onOpacityChange={opacity => patch({color:withOpacity(drawing.color,opacity)})} onClose={() => {}}/>
      <div className="fib-picker-extra"><span>Thickness</span><WidthButtons fine current={drawing.width ?? DEFAULT_DRAWING_STROKE} onPick={width => patch({width})}/><span>Line style</span><LineStyleButtons current={drawing.lineStyle ?? "dashed"} onPick={lineStyle => patch({lineStyle})}/></div>
    </>}</FibPopup>
  </div>;
}

function FibStyleSection({drawing,patch}:DrawingEditorProps) {
  return <div className="fib-style-form">
    <FibConnectorControl drawing={drawing} patch={patch}/>
    <div className="fib-form-row"><span>Levels line</span><div className="flex gap-2"><FibWidthMenu current={drawing.fibLevelsWidth ?? DEFAULT_DRAWING_STROKE} onPick={fibLevelsWidth=>patch({fibLevelsWidth})}/><FibStyleMenu current={drawing.fibLevelsLineStyle ?? "solid"} onPick={fibLevelsLineStyle=>patch({fibLevelsLineStyle})}/></div></div>
    <div className="fib-form-row"><span>Extend</span><select aria-label="Extend" className="fib-control" value={drawing.extendLeft ? drawing.extendRight ? "both" : "left" : drawing.extendRight ? "right" : "none"} onChange={e=>patch({extendLeft:e.target.value==="left"||e.target.value==="both",extendRight:e.target.value==="right"||e.target.value==="both"})}><option value="none">Don't extend</option><option value="left">Extend left</option><option value="right">Extend right</option><option value="both">Extend both ways</option></select></div>
    <FibLevelsRow drawing={drawing} patch={patch}/>
    <UseOneColorRow drawing={drawing} patch={patch}/>
    <div className="fib-form-row"><ToggleRow label="Background" checked={drawing.fibShowBackground !== false} onChange={fibShowBackground=>patch({fibShowBackground})}/><div className="flex items-center gap-2"><input aria-label="Background opacity" type="range" min={0} max={1} step={0.01} disabled={drawing.fibShowBackground===false} value={drawing.fillOpacity??0.2} onChange={e=>patch({fillOpacity:Number(e.target.value)})}/><span className="text-xs">{Math.round((drawing.fillOpacity??0.2)*100)}%</span></div></div>
          <ToggleRow label="Reverse" checked={drawing.reverse ?? false} onChange={(reverse) => patch({ reverse })} />
          <ToggleRow label="Prices" checked={drawing.fibShowPrices !== false} onChange={(fibShowPrices) => patch({ fibShowPrices })} />
          <SettingsRow label="Levels">
            <div className="flex items-center gap-2">
              <input type="checkbox" aria-label="Levels" checked={drawing.fibShowLevels !== false} onChange={(e) => patch({ fibShowLevels: e.target.checked })} />
              <select disabled={drawing.fibShowLevels === false} aria-label="Levels display" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.fibLevelsMode ?? "values"} onChange={(e) => patch({ fibLevelsMode: e.target.value as "values" | "percents" })}>
                <option value="values">Values</option>
                <option value="percents">Percents</option>
              </select>
            </div>
          </SettingsRow>
          <SettingsRow label="Labels"><div className="flex gap-2"><select aria-label="Label position" value={drawing.fibLabelSide??"left"} onChange={e=>patch({fibLabelSide:e.target.value as DrawingLine["fibLabelSide"]})}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select><select aria-label="Label vertical alignment" value={drawing.fibLabelVertical??"middle"} onChange={e=>patch({fibLabelVertical:e.target.value as DrawingLine["fibLabelVertical"]})}><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select></div></SettingsRow>
          <SettingsRow label="Text">
            <div className="flex items-center gap-2">
              <input type="checkbox" aria-label="Text" checked={drawing.fibShowText !== false} onChange={(e) => patch({ fibShowText: e.target.checked })} />
              <select disabled={drawing.fibShowText===false} aria-label="Text position" value={drawing.fibTextSide??"left"} onChange={e=>patch({fibTextSide:e.target.value as DrawingLine["fibTextSide"]})}><option value="left">Left</option><option value="center">Center</option><option value="right">Right</option></select><select disabled={drawing.fibShowText===false} aria-label="Text vertical alignment" value={drawing.fibTextVertical??"middle"} onChange={e=>patch({fibTextVertical:e.target.value as DrawingLine["fibTextVertical"]})}><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select>
            </div>
          </SettingsRow>
          <SettingsRow label="Label font size"><select aria-label="Label font size" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.fibLabelFontSize ?? 12} onChange={(e) => patch({ fibLabelFontSize: Number(e.target.value) })}>{FONT_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select></SettingsRow>
    <label className="flex items-center gap-2 text-muted-foreground"><input type="checkbox" disabled/>Fib levels based on log scale</label>
  </div>;
}

function FibLevelsRow({ drawing, patch }: DrawingEditorProps) {
  const defaults: readonly number[] = drawing.type === "fibextension" ? FIB_EXT_LEVELS : FIB_LEVELS;
  const active = drawing.fibLevels ?? [...defaults];
  const [custom, setCustom] = useState("");
  // The editor has an explicit slot order, separate from the sorted set
  // used for price geometry. Old drawings without slots retain their
  // previous initial ordering; after an edit no factory row is reinserted.
  const storedCustom = Object.keys(drawing.fibLevelColors ?? {}).map(Number).filter(Number.isFinite);
  const initial = [...new Set([...FIB_LEVELS_TV.map(([c]) => c), ...active, ...storedCustom])].sort((a,b)=>a-b);
  const levels = drawing.fibLevelOrder
    ? [...new Set([...drawing.fibLevelOrder.filter(Number.isFinite), ...active.filter(Number.isFinite)])]
    : initial;
  const setActive = (next: number[]) => patch({ fibLevels: [...new Set(next)].sort((a,b)=>a-b) });
  const changeRatio = (old: number, raw: string) => {
    if (!raw.trim()) return old;
    const ratio = Number(raw);
    if (!Number.isFinite(ratio) || ratio === old || levels.includes(ratio)) return old;
    const colors = { ...drawing.fibLevelColors };
    colors[String(ratio)] = colors[String(old)] ?? fibLevelColor(old) ?? "#2962ff";
    delete colors[String(old)];
    const styles = { ...drawing.fibLevelStyles };
    if (styles[String(old)]) { styles[String(ratio)] = styles[String(old)]!; delete styles[String(old)]; }
    const opacities = { ...drawing.fibLevelOpacities };
    if (opacities[String(old)] !== undefined) { opacities[String(ratio)] = opacities[String(old)]!; delete opacities[String(old)]; }
    const texts = { ...drawing.fibLevelTexts };
    if (texts[String(old)] !== undefined) { texts[String(ratio)] = texts[String(old)]!; delete texts[String(old)]; }
    patch({ fibLevelOrder: levels.map(v => v === old ? ratio : v), fibLevelColors: colors, fibLevelStyles: styles, fibLevelOpacities: opacities, fibLevelTexts: texts, fibLevels: active.includes(old) ? [...new Set(active.map((v) => v === old ? ratio : v))].sort((a, b) => a - b) : active });
    return ratio;
  };
  // F3: a custom level can be removed for good — prune it from `extra`
  // and from the active set, so reopening the dialog does not resurrect it.
  const removeLevel = (level: number) => {

    const colors = { ...drawing.fibLevelColors };
    delete colors[String(level)];
    const styles = { ...drawing.fibLevelStyles };
    delete styles[String(level)];
    const opacities = { ...drawing.fibLevelOpacities };
    delete opacities[String(level)];
    const texts = { ...drawing.fibLevelTexts };
    delete texts[String(level)];
    patch({ fibLevelOrder: levels.filter(n => n !== level), fibLevels: active.filter((n) => n !== level), fibLevelColors: colors, fibLevelStyles: styles, fibLevelOpacities: opacities, fibLevelTexts: texts });
  };
  const setLevelStyle = (level: number, style: Partial<{ width: number; lineStyle: DrawingLine["lineStyle"] }>) => {
    const prev = drawing.fibLevelStyles?.[String(level)] ?? {};
    patch({ fibLevelStyles: { ...drawing.fibLevelStyles, [String(level)]: { ...prev, ...style } } });
  };
  const setLevelOpacity = (level: number, pct: number) => {
    const opacities = { ...drawing.fibLevelOpacities };
    if (pct >= 100) delete opacities[String(level)];
    else opacities[String(level)] = Math.max(0, Math.min(100, pct)) / 100;
    patch({ fibLevelOpacities: opacities });
  };
  return <div className="space-y-3">
    <div className="fib-level-grid">
      {levels.map((level, slot) => {
        const style = drawing.fibLevelStyles?.[String(level)];
        const isCustom = !FIB_LEVELS_TV.some(([c]) => c === level);
        const color = drawing.fibLevelColors?.[String(level)] ?? fibLevelColor(level) ?? "#2962ff";
        return <div key={slot} className="fib-level-cell" data-enabled={active.includes(level)}>
          <input aria-label={`Show level ${level}`} type="checkbox" checked={active.includes(level)} onChange={(e) => setActive(e.target.checked ? [...active, level] : active.filter((n) => n !== level))}/>
          <RatioInput level={level} onCommit={raw => changeRatio(level,raw)}/>
          <FibPopup label={`Level ${level} appearance`} preview={<span className="fib-swatch" style={{background: color, opacity: drawing.fibLevelOpacities?.[String(level)] ?? 1}}/>}>{close => <>
            <ColorPicker color={baseHex(color)} opacity={drawing.fibLevelOpacities?.[String(level)] ?? 1} onColorChange={value => patch({fibLevelColors:{...drawing.fibLevelColors,[String(level)]:value}})} onOpacityChange={value => setLevelOpacity(level,value*100)} onClose={() => {}}/>
            <div className="fib-picker-extra">
              <label className="flex items-center justify-between gap-2">Custom color<input aria-label={`Color level ${level}`} type="color" value={baseHex(color)} onChange={e => patch({fibLevelColors:{...drawing.fibLevelColors,[String(level)]:e.target.value}})}/></label>
              <OpacityInput level={level} value={Math.round((drawing.fibLevelOpacities?.[String(level)] ?? 1)*100)} onCommit={pct => setLevelOpacity(level,pct)}/>
              <span>Thickness</span><WidthButtons current={style?.width ?? drawing.fibLevelsWidth ?? DEFAULT_DRAWING_STROKE} onPick={width => setLevelStyle(level,{width})}/>
              <span>Line style</span><LineStyleButtons current={style?.lineStyle ?? drawing.fibLevelsLineStyle ?? "solid"} onPick={lineStyle => setLevelStyle(level,{lineStyle})}/>
              <input aria-label={`Text level ${level}`} type="text" placeholder="Level text" value={drawing.fibLevelTexts?.[String(level)] ?? ""} onChange={e => patch({fibLevelTexts:{...drawing.fibLevelTexts,[String(level)]:e.target.value}})} className="fib-control"/>
              {isCustom && <button type="button" aria-label={`Remove level ${level}`} onClick={() => { close(); removeLevel(level); }} className="text-[#f23645]">Remove custom level</button>}
            </div>
          </>}</FibPopup>
        </div>;
      })}
    </div>
    <div className="flex gap-2"><input aria-label="Custom Fibonacci level" type="number" step="any" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Custom level" className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs" /><button type="button" className="rounded border border-border px-3 py-1 text-xs hover:bg-secondary disabled:opacity-40" disabled={!custom.trim() || !Number.isFinite(Number(custom))} onClick={() => { const ratio = Number(custom); patch({ fibLevelOrder: levels.includes(ratio) ? levels : [...levels, ratio], fibLevels: [...new Set([...active,ratio])].sort((a,b)=>a-b) }); setCustom(""); }}>Add level</button></div>
  </div>;
}

// TV "Use one color": one colour for all the lines and the background
// of the fib retracement — applying it writes the colour into every
// active level (the bands take the levels' colours, so they follow).
function UseOneColorRow({ drawing, patch }: DrawingEditorProps) {
  const defaults: readonly number[] = drawing.type === "fibextension" ? FIB_EXT_LEVELS : FIB_LEVELS;
  const active = drawing.fibLevels ?? [...defaults];
  const first = active[0] ?? 0.618;
  const value = drawing.fibLevelColors?.[String(first)] ?? fibLevelColor(first) ?? "#2962ff";
  return (
    <SettingsRow label="Use one color">
      <input
        type="color"
        aria-label="Use one color"
        value={value}
        onChange={(e) => {
          const colors = { ...drawing.fibLevelColors };
          for (const l of active) colors[String(l)] = e.target.value;
          patch({ fibLevelColors: colors });
        }}
        title="One color for all the lines and the background"
        className="h-6 w-10 cursor-default bg-transparent border-0 p-0"
      />
    </SettingsRow>
  );
}

// F7: a controlled opacity input (percent) — the shown value follows the
// drawing, committed on blur like RatioInput.
function OpacityInput({ level, value, onCommit }: { level: number; value: number; onCommit: (pct: number) => void }) {
  const [text, setText] = useState(String(value));
  return (
    <span className="flex shrink-0 items-center gap-0.5" title="Level opacity">
      <input
        aria-label={`Opacity level ${level}`}
        type="number"
        min={0}
        max={100}
        step={5}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => { const n = Number(text); if (Number.isFinite(n)) onCommit(Math.max(0, Math.min(100, n))); else setText(String(value)); }}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        className="w-12 rounded border border-border bg-background px-1 py-1 text-right text-xs tabular-nums"
      />
      <span className="text-[11px] text-muted-foreground">%</span>
    </span>
  );
}

// F4: a controlled ratio input — the shown value follows the drawing
// (edits elsewhere, or a reopened dialog, refresh it), committed on blur.
function RatioInput({ level, onCommit }: { level: number; onCommit: (raw: string) => number }) {
  const [text, setText] = useState(String(level));
  const [previousLevel, setPreviousLevel] = useState(level);
  if (previousLevel !== level) {
    setPreviousLevel(level);
    setText(String(level));
  }
  return (
    <input
      aria-label={`Ratio ${level}`}
      type="number"
      step="any"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => setText(String(onCommit(text)))}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs tabular-nums"
    />
  );
}

// P4/P5: price rows commit on blur, snap to whole ticks, and reject
// invalid levels inline (with a message) instead of silently swallowing
// them. NumRow fires per keystroke, so it is the wrong widget here.
function PositionPriceRow({
  label, value, tickSize, onCommit, ariaLabel,
}: {
  label: string;
  value: number | undefined;
  tickSize?: number;
  onCommit: (v: number) => string | null;
  /** Accessible name when several rows share the visible label. */
  ariaLabel?: string;
}) {
  const [text, setText] = useState(value != null && Number.isFinite(value) ? String(value) : "");
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const raw = Number(text);
    if (!text.trim() || !Number.isFinite(raw)) {
      setError("Enter a number.");
      setText(value != null && Number.isFinite(value) ? String(value) : "");
      return;
    }
    const snapped = tickSize && tickSize > 0 ? Math.round(raw / tickSize) * tickSize : raw;
    const err = onCommit(snapped);
    if (err) {
      setError(err);
      setText(value != null && Number.isFinite(value) ? String(value) : "");
    } else {
      setError(null);
      setText(String(snapped));
    }
  };
  return (
    <div>
      <SettingsRow label={label}>
        <input
          type="number"
          aria-label={ariaLabel ?? label}
          step="any"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="bg-secondary text-xs rounded px-1.5 py-1 border border-border w-28 text-right"
        />
      </SettingsRow>
      {error && <p role="alert" className="pt-1 text-right text-[11px] text-[#f23645]">{error}</p>}
    </div>
  );
}

/** Stats dropdown for the position Style tab (INFO): TradingView's thirteen
 * stats, all on by default. `positionStats` undefined means all; toggling
 * one off writes the enabled subset, toggling the last one back on clears
 * it to undefined. */
function PositionStatsSection({drawing,patch}:DrawingEditorProps) {
  const enabled = drawing.positionStats ?? POSITION_STATS.map(s=>s.key);
  const summary = POSITION_STATS.filter(s=>enabled.includes(s.key)).map(s=>s.label).join(", ") || "None";
  return <div className="fib-form-row"><span>Stats</span><FibPopup label="Stats" preview={<span className="position-stats-summary" title={summary}>{summary} ▾</span>}>{()=> <div className="position-stats-options">{POSITION_STATS.map(s=><ToggleRow key={s.key} label={s.label} checked={enabled.includes(s.key)} onChange={checked=>patch({positionStats:checked?[...enabled,s.key]:enabled.filter(k=>k!==s.key)})}/>)}</div>}</FibPopup></div>;
}
function PositionStyleSection({drawing,patch}:DrawingEditorProps) {
  const palette=(label:string,color:string,opacity:number,onColor:(c:string)=>void,onOpacity:(n:number)=>void)=> <FibPopup label={label} preview={<span className="position-color-checker"><span style={{background:color,opacity}}/></span>}>{()=> <ColorPicker color={baseHex(color)} opacity={opacity} onColorChange={onColor} onOpacityChange={onOpacity} onClose={()=>{}}/>}</FibPopup>;
  return <div className="trendline-style-form position-style-form">
    <div className="fib-form-row"><span>Lines</span><div><PrecisionLinePicker drawing={drawing} patch={patch} showStyle={false}/></div></div>
    <div className="fib-form-row"><span>Stop color</span><div>{palette("Stop color",drawing.positionStopColor??"#f23645",drawing.positionStopOpacity??drawing.fillOpacity??0.2,positionStopColor=>patch({positionStopColor}),positionStopOpacity=>patch({positionStopOpacity}))}</div></div>
    <div className="fib-form-row"><span>Target color</span><div>{palette("Target color",drawing.positionProfitColor??"#089981",drawing.positionProfitOpacity??drawing.fillOpacity??0.2,positionProfitColor=>patch({positionProfitColor}),positionProfitOpacity=>patch({positionProfitOpacity}))}</div></div>
    <div className="fib-form-row"><span>Text</span><div className="flex items-center gap-2">{palette("Text color",baseHex(drawing.positionTextColor??"#ffffff"),hexAlpha(drawing.positionTextColor??"#ffffff"),color=>patch({positionTextColor:withOpacity(color,hexAlpha(drawing.positionTextColor??"#ffffff"))}),opacity=>patch({positionTextColor:withOpacity(drawing.positionTextColor??"#ffffff",opacity)}))}<select aria-label="Text font size" value={drawing.positionFontSize??12} onChange={e=>patch({positionFontSize:Number(e.target.value)})}>{FONT_SIZES.map(n=><option key={n} value={n}>{n}</option>)}</select></div></div>
    <ToggleRow label="Price labels" checked={drawing.showPriceLabels??true} onChange={showPriceLabels=>patch({showPriceLabels})}/>
    <span className="trendline-info">INFO</span><PositionStatsSection drawing={drawing} patch={patch}/>
    <ToggleRow label="Compact stats mode" checked={drawing.compactStats??false} onChange={compactStats=>patch({compactStats})}/>
    <ToggleRow label="Always show stats" checked={drawing.alwaysShowStats??false} onChange={alwaysShowStats=>patch({alwaysShowStats})}/>
  </div>;
}

/** Ticks row for a profit/stop level: shows the distance from the entry in
 * ticks; committing moves the level to entry ± ticks × tickSize (TV's
 * Inputs-tab Ticks rows — changing ticks moves the price, changing the
 * price recomputes the ticks). */
function PositionTicksRow({
  label, level, entry, side, which, tickSize, onCommit, ariaLabel,
}: {
  label: string;
  level: number | undefined;
  entry: number;
  side: "long" | "short";
  which: "target" | "stop";
  tickSize?: number;
  onCommit: (price: number) => string | null;
  /** Accessible name when several rows share the visible label. */
  ariaLabel?: string;
}) {
  const ticks = level == null ? "" : String(levelTicks(level, entry, tickSize));
  const [text, setText] = useState(ticks);
  const [error, setError] = useState<string | null>(null);
  const commit = () => {
    const raw = Number(text);
    if (!text.trim() || !Number.isFinite(raw) || raw < 0) {
      setError("Enter a number of ticks (0 or more).");
      setText(ticks);
      return;
    }
    const price = levelFromTicks(entry, raw, tickSize, side, which);
    const err = onCommit(price);
    if (err) {
      setError(err);
      setText(ticks);
    } else {
      setError(null);
      setText(String(levelTicks(price, entry, tickSize)));
    }
  };
  return (
    <div>
      <SettingsRow label={label}>
        <input
          type="number"
          aria-label={ariaLabel ?? label}
          step="any"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="bg-secondary text-xs rounded px-1.5 py-1 border border-border w-28 text-right"
        />
      </SettingsRow>
      {error && <p role="alert" className="pt-1 text-right text-[11px] text-[#f23645]">{error}</p>}
    </div>
  );
}

function PositionInputs({ drawing, patch, tickSize }: DrawingEditorProps) {
  const long = drawing.side !== "short";
  const side = long ? ("long" as const) : ("short" as const);
  const check = (next: Partial<DrawingLine>) => {
    const merged = { ...drawing, ...next };
    return validatePosition({
      side: merged.side === "short" ? "short" : "long",
      entry: merged.price,
      stop: merged.stopPrice ?? NaN,
      target: merged.targetPrice ?? NaN,
    });
  };
  const updateEntry = (price: number) => {
    const delta = price - drawing.price;
    const next = { price, stopPrice: drawing.stopPrice === undefined ? undefined : drawing.stopPrice + delta, targetPrice: drawing.targetPrice === undefined ? undefined : drawing.targetPrice + delta };
    const err = check(next);
    if (err) return err;
    patch(next);
    return null;
  };
  const riskMode = drawing.riskMode ?? "percent";
  const riskValue = riskMode === "amount" ? (drawing.riskAmount ?? "") : (drawing.riskPct ?? POSITION_DEFAULTS.riskPct);
  // TradingView's Inputs-tab order (live-TV capture, 3 Dec 2026): Account
  // size (+ currency dropdown), Lot size, Risk (% / USD), Entry price,
  // Leverage, then PROFIT LEVEL / STOP LEVEL (Ticks + Price each), then
  // QTY precision (Default, Integer, 1–10 decimals). TV has no Point
  // value row — the sizing still defaults it to 1 in the math.
  return <div className="position-input-form space-y-3">
    <SettingsRow label="Account size"><div className="flex gap-2 items-center"><input type="number" aria-label="Account size" min={1} step="any" value={drawing.accountSize??POSITION_DEFAULTS.accountSize} onChange={e=>{const n=e.target.valueAsNumber;if(Number.isFinite(n)&&n>0)patch({accountSize:n});}}/><select
      aria-label="Account currency"
      title="Account and risk are calculated in the configured account currency. Currency conversion is not supported."
      value={drawing.accountCurrency ?? "Default"}
      onChange={(e) => patch({ accountCurrency: e.target.value === "Default" ? undefined : e.target.value })}
      className="rounded border border-border bg-background px-2 py-1 text-xs"
    >
      {POSITION_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
    </select></div></SettingsRow>
    <NumRow label="Lot size" value={drawing.lotSize ?? POSITION_DEFAULTS.lotSize} onChange={(v) => { if (v > 0) patch({ lotSize: v }); }} />
    <SettingsRow label="Risk">
      <div className="flex items-center gap-2">
        <input
          type="number"
          aria-label="Risk"
          step="any"
          value={riskValue}
          onChange={(e) => {
            const v = Number.parseFloat(e.target.value);
            if (!Number.isFinite(v)) return;
            if (riskMode === "amount") { if (v > 0) patch({ riskAmount: v }); }
            else if (v >= 0 && v <= 100) patch({ riskPct: v });
          }}
          className="bg-secondary text-xs rounded px-1.5 py-1 border border-border w-28 text-right"
        />
        <select
          aria-label="Risk mode"
          value={riskMode}
          onChange={(e) => patch({ riskMode: e.target.value as "percent" | "amount" })}
          className="rounded border border-border bg-background px-2 py-1 text-xs"
        >
          <option value="percent">%</option>
          <option value="amount">USD</option>
        </select>
      </div>
    </SettingsRow>
    <PositionPriceRow key={`entry-${drawing.price}`} label="Entry price" value={drawing.price} tickSize={tickSize} onCommit={updateEntry} />
    <NumRow label="Leverage" value={drawing.leverage ?? POSITION_DEFAULTS.leverage} onChange={(v) => { if (v > 0) patch({ leverage: v }); }} />
    <div className="space-y-3 border-t border-border pt-3">
      <div className="text-[11px] font-medium text-muted-foreground">PROFIT LEVEL</div>
      <PositionTicksRow key={`target:${drawing.targetPrice}:${drawing.price}`} label="Ticks" ariaLabel="Profit level ticks" level={drawing.targetPrice} entry={drawing.price} side={side} which="target" tickSize={tickSize} onCommit={(v) => {
        const err = check({ targetPrice: v });
        if (err) return err;
        patch({ targetPrice: v });
        return null;
      }} />
      <PositionPriceRow key={`target-${drawing.targetPrice}`} label="Price" ariaLabel="Profit level price" value={drawing.targetPrice} tickSize={tickSize} onCommit={(v) => {
        const err = check({ targetPrice: v });
        if (err) return err;
        patch({ targetPrice: v });
        return null;
      }} />
    </div>
    <div className="space-y-3 border-t border-border pt-3">
      <div className="text-[11px] font-medium text-muted-foreground">STOP LEVEL</div>
      <PositionTicksRow key={`stop:${drawing.stopPrice}:${drawing.price}`} label="Ticks" ariaLabel="Stop level ticks" level={drawing.stopPrice} entry={drawing.price} side={side} which="stop" tickSize={tickSize} onCommit={(v) => {
        const err = check({ stopPrice: v });
        if (err) return err;
        patch({ stopPrice: v });
        return null;
      }} />
      <PositionPriceRow key={`stop-${drawing.stopPrice}`} label="Price" ariaLabel="Stop level price" value={drawing.stopPrice} tickSize={tickSize} onCommit={(v) => {
        const err = check({ stopPrice: v });
        if (err) return err;
        patch({ stopPrice: v });
        return null;
      }} />
      <p className="text-[11px] text-muted-foreground">{long ? "Long" : "Short"} — stop must sit {long ? "below" : "above"} the entry, target {long ? "above" : "below"} it. Prices snap to whole ticks.</p>
    </div>
    <SettingsRow label="QTY precision">
      <select
        aria-label="QTY precision"
        value={drawing.qtyPrecision == null ? "default" : String(drawing.qtyPrecision)}
        onChange={(e) => patch({ qtyPrecision: e.target.value === "default" ? undefined : Number(e.target.value) })}
        className="rounded border border-border bg-background px-2 py-1 text-xs"
      >
        <option value="default">Default</option>
        <option value="0">Integer</option>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </SettingsRow>
  </div>;
}

// D3: the profile Inputs tab — Rows / Value area move in from the
// legend-gear modal (which keeps working too), plus the display modes.
function ProfileInputs({ drawing, patch, tickSize }: DrawingEditorProps) {
  const ticksPerRow = drawing.profileRowLayout === "ticksPerRow";
  const tick = tickSize != null && Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  // TradingView's Inputs order (FRVP help page): Rows Layout / Row Size,
  // Volume, Value Area Volume, Extend Right. "Row size" is ONE field: the
  // row count in rows mode, ticks per row in ticks mode. Storage keeps the
  // price-based profileRowSize, so the dialog converts through the tick
  // size. The two layouts keep independent values (TV behaviour):
  // switching to Ticks per row keeps the last-used ticks-per-row value,
  // or 1 tick when none was set — it never carries the row count across
  // (24 rows used to become 24 ticks per row, a much sparser profile).
  const rowSizeValue = ticksPerRow
    ? (drawing.profileRowSize != null
        ? Math.max(1, Math.round(drawing.profileRowSize / tick))
        : 1)
    : (drawing.profileRows ?? 24);
  return <div className="space-y-3">
    <SettingsRow label="Rows layout"><select aria-label="Rows layout" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.profileRowLayout ?? "rows"} onChange={(e) => {
      const layout = e.target.value as "rows" | "ticksPerRow";
      if (layout === "ticksPerRow") patch({ profileRowLayout: layout, profileRowSize: drawing.profileRowSize ?? tick });
      else patch({ profileRowLayout: layout });
    }}><option value="rows">Number of rows</option><option value="ticksPerRow">Ticks per row</option></select></SettingsRow>
    <NumRow label={ticksPerRow ? "Row size (ticks)" : "Row size"} value={rowSizeValue} min={1} max={ticksPerRow ? 1000000 : 500} onChange={(v) => {
      if (ticksPerRow) patch({ profileRowSize: Math.max(1, Math.round(v)) * tick });
      else patch({ profileRows: Math.round(v) });
    }} />
    <SettingsRow label="Volume"><select aria-label="Volume" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.profileVolumeMode ?? "upDown"} onChange={(e) => patch({ profileVolumeMode: e.target.value as "upDown" | "total" | "delta" })}><option value="upDown">Up/Down</option><option value="total">Total</option><option value="delta">Delta</option></select></SettingsRow>
    {/* A-029 live capture: Value Area Volume is per-tool — FRVP 60,
        AVP 62. The dialog and the computation both resolve through
        profileValueAreaFor, so a drawing with no stored value shows and
        computes at its tool's default. */}
    <NumRow label="Value area volume" value={profileValueAreaFor(drawing)} min={1} max={100} onChange={(v) => patch({ profileValueArea: v })} />
    {/* TV's AVP help page lists no Extend Right input (an anchored profile
        always grows to the last bar) — the toggle is FRVP-only. */}
    {drawing.type !== "avp" && <ToggleRow label="Extend right" checked={drawing.profileExtendRight ?? false} onChange={(profileExtendRight) => patch({ profileExtendRight })} />}
    {/* "Labels on price scale" sits here on Inputs — the tab the dialog
        opens on — not buried at the bottom of Style (live check 1 Dec
        2026: the dialog showed only Rows + Value area and the toggle
        was never found). AVP-ONLY per the A-029 live capture: TV shows
        it (checked) in the AVP dialog and no such row in the FRVP
        dialog. Default on; it gates the POC/VAH/VAL axis labels. */}
    {drawing.type === "avp" && <ToggleRow label="Labels on price scale" checked={drawing.profileShowPriceScaleLabels !== false} onChange={(profileShowPriceScaleLabels) => patch({ profileShowPriceScaleLabels })} />}
  </div>;
}

const RANGE_TYPES = new Set(["daterange", "pricerange", "datepricerange"]);

function InspectorColor({label,color,opacity,onColor,onOpacity}:{label:string;color:string;opacity:number;onColor:(v:string)=>void;onOpacity:(v:number)=>void}) {
  return <FibPopup label={label} preview={<span className="position-color-checker"><span style={{background:baseHex(color),opacity}}/></span>}>{()=> <ColorPicker color={baseHex(color)} opacity={opacity} onColorChange={onColor} onOpacityChange={onOpacity} onClose={()=>{}}/>}</FibPopup>;
}
function RectangleStyle({drawing,patch}:DrawingEditorProps) {
  const midColor=drawing.middleLineColor??"#9c27b0";
  const midWidth=drawing.middleLineWidth??DEFAULT_DRAWING_STROKE;
  const midStyle=drawing.middleLineStyle??"dashed";
  return <div className="trendline-style-form rectangle-style-form">
    <div className="fib-form-row"><span>Extend</span><select aria-label="Extend" value={drawing.extendLeft?drawing.extendRight?"both":"left":drawing.extendRight?"right":"none"} onChange={e=>patch({extendLeft:e.target.value==="left"||e.target.value==="both",extendRight:e.target.value==="right"||e.target.value==="both"})}><option value="none">Don't extend</option><option value="left">Extend left</option><option value="right">Extend right</option><option value="both">Extend both ways</option></select></div>
    <div className="fib-form-row"><span>Border</span><div><PrecisionLinePicker drawing={drawing} patch={patch} label="Border appearance"/></div></div>
    <div className="fib-form-row"><ToggleRow label="Middle line" checked={drawing.showMiddleLine??false} onChange={showMiddleLine=>patch({showMiddleLine})}/><div><FibPopup label="Middle line appearance" preview={<><span className="position-color-checker"><span style={{background:baseHex(midColor),opacity:hexAlpha(midColor)}}/></span><FibLinePreview width={midWidth} style={midStyle}/></>}>{()=> <><ColorPicker color={baseHex(midColor)} opacity={hexAlpha(midColor)} onColorChange={color=>patch({middleLineColor:withOpacity(color,hexAlpha(midColor))})} onOpacityChange={opacity=>patch({middleLineColor:withOpacity(midColor,opacity)})} onClose={()=>{}}/><div className="fib-picker-extra"><span>Thickness</span><WidthButtons current={midWidth} onPick={middleLineWidth=>patch({middleLineWidth})}/><span>Line style</span><LineStyleButtons current={midStyle} onPick={middleLineStyle=>patch({middleLineStyle})}/></div></>}</FibPopup></div></div>
    <div className="fib-form-row"><ToggleRow label="Background" checked={drawing.showBackground!==false} onChange={showBackground=>patch({showBackground})}/><div><InspectorColor label="Fill color" color={drawing.fillColor??drawing.color} opacity={drawing.fillOpacity??DEFAULT_FILL_OPACITY} onColor={fillColor=>patch({fillColor})} onOpacity={fillOpacity=>patch({fillOpacity})}/></div></div>
  </div>;
}

function CombinedRangeStyle({drawing,patch}:DrawingEditorProps) {
  const fields=resolveRangeStatsFields(drawing);
  const options=[["price","Price range"],["pct","Percent change"],["pips","Change in pips"],["bars","Bars range"],["datetime","Date/time range"],["volume","Volume"]] as const;
  const summary=options.filter(([k])=>fields[k]!==false).map(([,label])=>label).join(", ")||"None";
  const border=drawing.rangeBorderColor??drawing.color;
  const bw=drawing.rangeBorderWidth??drawing.width??DEFAULT_DRAWING_STROKE;
  return <div className="trendline-style-form range-style-form">
    <div className="fib-form-row"><span>Line</span><div><PrecisionLinePicker drawing={drawing} patch={patch} showStyle={false}/></div></div>
    <div className="fib-form-row"><ToggleRow label="Border" checked={drawing.rangeShowBorder??false} onChange={rangeShowBorder=>patch({rangeShowBorder})}/><div><FibPopup label="Border appearance" preview={<><span className="fib-swatch" style={{background:border}}/><FibLinePreview width={bw}/></>}>{()=> <><ColorPicker color={baseHex(border)} opacity={hexAlpha(border)} onColorChange={color=>patch({rangeBorderColor:withOpacity(color,hexAlpha(border))})} onOpacityChange={opacity=>patch({rangeBorderColor:withOpacity(border,opacity)})} onClose={()=>{}}/><div className="fib-picker-extra"><span>Thickness</span><WidthButtons current={bw} onPick={rangeBorderWidth=>patch({rangeBorderWidth})}/></div></>}</FibPopup></div></div>
    <div className="fib-form-row"><ToggleRow label="Background" checked={drawing.rangeShowBackground!==false} onChange={rangeShowBackground=>patch({rangeShowBackground})}/><div><InspectorColor label="Background color" color={drawing.fillColor??drawing.color} opacity={drawing.fillOpacity??0.2} onColor={fillColor=>patch({fillColor})} onOpacity={fillOpacity=>patch({fillOpacity})}/></div></div>
    <span className="trendline-info">INFO</span>
    <div className="fib-form-row"><span>Stats</span><FibPopup label="Stats" preview={<span className="position-stats-summary" title={summary}>{summary} ▾</span>}>{()=> <div className="position-stats-options">{options.map(([key,label])=><ToggleRow key={key} label={label} checked={fields[key]!==false} onChange={v=>patch({statsFields:{...fields,[key]:v}})}/>)}</div>}</FibPopup></div>
    <div className="fib-form-row"><span>Label</span><div className="flex items-center gap-2"><InspectorColor label="Label" color={drawing.rangeTextColor??"#e4e7ed"} opacity={drawing.rangeTextOpacity??1} onColor={rangeTextColor=>patch({rangeTextColor})} onOpacity={rangeTextOpacity=>patch({rangeTextOpacity})}/><select aria-label="Label font size" value={drawing.rangeLabelFontSize??12} onChange={e=>patch({rangeLabelFontSize:Number(e.target.value)})}>{FONT_SIZES.map(n=><option key={n} value={n}>{n}</option>)}</select></div></div>
    <div className="fib-form-row"><ToggleRow label="Label background" checked={drawing.rangeShowLabelBackground!==false} onChange={rangeShowLabelBackground=>patch({rangeShowLabelBackground})}/><div><InspectorColor label="Label background color" color={drawing.rangeLabelColor??"#252a34"} opacity={drawing.rangeLabelBackgroundOpacity??1} onColor={rangeLabelColor=>patch({rangeLabelColor})} onOpacity={rangeLabelBackgroundOpacity=>patch({rangeLabelBackgroundOpacity})}/></div></div>
  </div>;
}
function CurveStyle({drawing,patch}:DrawingEditorProps) {
  const marker=(left:boolean) => {
    const arrow=left?!!drawing.arrowStart:!!drawing.arrowEnd;
    const label=left?"Left end":"Right end";
    return <FibPopup label={label} preview={<svg width="30" height="18" viewBox="0 0 30 18" aria-hidden="true"><path d="M4 9H26" stroke="currentColor" strokeWidth="1"/>{arrow?<path d={left?"M10 4L4 9L10 14":"M20 4L26 9L20 14"} fill="none" stroke="currentColor"/>:<circle cx={left?4:26} cy="9" r="2.5" fill="var(--settings-field,#151515)" stroke="currentColor"/>}</svg>}>{close=><div className="fib-menu-list">{[false,true].map(value=><button type="button" key={String(value)} aria-pressed={arrow===value} onClick={()=>{patch(left?{arrowStart:value}:{arrowEnd:value});close();}}>{value?"Arrow":"Normal"}</button>)}</div>}</FibPopup>;
  };

  return <div className="trendline-style-form curve-style-form">
    <div className="fib-form-row"><span>Line</span><div className="flex items-center gap-2"><PrecisionLinePicker drawing={drawing} patch={patch}/>{marker(true)}{marker(false)}</div></div>
    <div className="fib-form-row"><span>Extend</span><select aria-label="Extend" value={drawing.extendLeft?drawing.extendRight?"both":"left":drawing.extendRight?"right":"none"} onChange={e=>patch({extendLeft:e.target.value==="left"||e.target.value==="both",extendRight:e.target.value==="right"||e.target.value==="both"})}><option value="none">Don't extend</option><option value="left">Extend left</option><option value="right">Extend right</option><option value="both">Extend both ways</option></select></div>
    <div className="fib-form-row"><ToggleRow label="Background" checked={drawing.showBackground??false} onChange={showBackground=>patch({showBackground})}/><div><InspectorColor label="Fill color" color={drawing.fillColor??drawing.color} opacity={drawing.fillOpacity??DEFAULT_FILL_OPACITY} onColor={fillColor=>patch({fillColor})} onOpacity={fillOpacity=>patch({fillOpacity})}/></div></div>
    <button type="button" className="curve-reset-link" onClick={()=>patch({controlPoints:undefined})}>Reset control point</button>
  </div>;
}

function RangeSettings({ drawing, patch }: DrawingEditorProps) {
  // TV's 6-row Stats checklist (live-TV settings test, 29 Nov 2026):
  // the resolved fields honour the checklist, falling back to the two
  // legacy toggles for drawings saved before it existed.
  const fields = resolveRangeStatsFields(drawing);
  const setField = (key: "price" | "pct" | "pips" | "bars" | "datetime" | "volume", v: boolean) =>
    patch({ statsFields: { ...drawing.statsFields, [key]: v } });
  return <div className="space-y-3">
    <ColorRow label="Background" value={drawing.fillColor ?? drawing.color} onChange={(fillColor) => patch({ fillColor })} />
    <OpacityRow drawing={drawing} patch={patch} />
    <ToggleRow label="Border" checked={drawing.rangeShowBorder ?? false} onChange={(rangeShowBorder) => patch({ rangeShowBorder })} />
    {/* TV's "Extend — Date / Price range only": the Date range extends
        vertically, the Price range horizontally; the combined tool has
        no Extend row on TV. */}
    {drawing.type === "daterange" && <ToggleRow label="Extend vertically" checked={drawing.rangeExtendVertical ?? false} onChange={(rangeExtendVertical) => patch({ rangeExtendVertical })} />}
    {drawing.type === "pricerange" && <ToggleRow label="Extend horizontally" checked={drawing.rangeExtendHorizontal ?? false} onChange={(rangeExtendHorizontal) => patch({ rangeExtendHorizontal })} />}
    <div className="space-y-2 border-t border-border/60 pt-3">
      <div className="text-[11px] font-medium text-muted-foreground">INFO</div>
      <ToggleRow label="Price range" checked={fields.price !== false} onChange={(v) => setField("price", v)} />
      <ToggleRow label="Percent change" checked={fields.pct !== false} onChange={(v) => setField("pct", v)} />
      <ToggleRow label="Change in pips" checked={fields.pips !== false} onChange={(v) => setField("pips", v)} />
      <ToggleRow label="Bars range" checked={fields.bars !== false} onChange={(v) => setField("bars", v)} />
      <ToggleRow label="Date/time range" checked={fields.datetime !== false} onChange={(v) => setField("datetime", v)} />
      <ToggleRow label="Volume" checked={fields.volume !== false} onChange={(v) => setField("volume", v)} />
    </div>
    {/* TV's Label rows: "Label (text colour, opacity, font size)" and
        "Label background (toggle + colour/opacity)". */}
    <SettingsRow label="Label">
      <div className="flex items-center gap-2">
        <input type="color" aria-label="Label" value={baseHex(drawing.rangeTextColor ?? "#e4e7ed")} onChange={(e) => patch({ rangeTextColor: e.target.value })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" />
        <OpacitySlider label="Label opacity" value={drawing.rangeTextOpacity ?? 1} onChange={(rangeTextOpacity) => patch({ rangeTextOpacity })} />
      </div>
    </SettingsRow>
    <SettingsRow label="Label font size"><select aria-label="Label font size" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.rangeLabelFontSize ?? 12} onChange={(e) => patch({ rangeLabelFontSize: Number(e.target.value) })}>{FONT_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select></SettingsRow>
    <ToggleRow label="Label background" checked={drawing.rangeShowLabelBackground !== false} onChange={(rangeShowLabelBackground) => patch({ rangeShowLabelBackground })} />
    <SettingsRow label="Label background color">
      <div className="flex items-center gap-2">
        <input type="color" aria-label="Label background color" value={baseHex(drawing.rangeLabelColor ?? "#252a34")} disabled={drawing.rangeShowLabelBackground === false} onChange={(e) => patch({ rangeLabelColor: e.target.value })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0 disabled:opacity-40" />
        <span className={cn(drawing.rangeShowLabelBackground === false && "pointer-events-none opacity-40")}>
          <OpacitySlider label="Label background opacity" value={drawing.rangeLabelBackgroundOpacity ?? 1} onChange={(rangeLabelBackgroundOpacity) => patch({ rangeLabelBackgroundOpacity })} />
        </span>
      </div>
    </SettingsRow>
  </div>;
}

// Point-list tools must update their real geometry, not just legacy mirrors.
// Human date/time inputs sit next to the Unix-second fields (T11): the
// Unix value stays the stored one, the date/time is the human view of it.
function DateTimeInput({ label, time, onChange }: { label: string; time: number; onChange: (t: number) => void }) {
  const toLocal = (sec: number) => {
    const d = new Date(sec * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex flex-col items-end gap-0.5">
        <input
          type="datetime-local"
          aria-label={label}
          value={toLocal(time)}
          onChange={(e) => {
            const ms = new Date(e.target.value).getTime();
            if (Number.isFinite(ms)) onChange(Math.round(ms / 1000));
          }}
          className="bg-secondary text-xs rounded px-1.5 py-1 border border-border w-44"
        />
        <span className="text-[10px] text-muted-foreground">{formatAxisTime(time, true)}</span>
      </div>
    </div>
  );
}

// Keep a partially typed coordinate editable even when it temporarily
// lies outside the loaded bar window. Commit only a valid complete value.
function CoordinateBarInput({ value, label, onCommit }: { value: number | null | undefined; label: string; onCommit: (value: number) => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  return <input type="number" step="1" aria-label={label} value={editing ?? value ?? ""} onChange={e => setEditing(e.target.value)} onBlur={e => {
    if (e.target.value !== "" && Number.isFinite(e.target.valueAsNumber)) onCommit(Math.round(e.target.valueAsNumber));
    setEditing(null);
  }} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />;
}

function CoordinateInputs({ drawing, patch, barIndexOf, barTimeAt }: DrawingEditorProps) {
  const isPos = drawing.type === "position";
  const isFib = drawing.type === "fibonacci" || drawing.type === "fibextension";
  const isCurve = drawing.type === "curve" || drawing.type === "doublecurve";
  // Live-TV settings test (29 Nov 2026): TV's Coordinates tab for the
  // volume profiles shows ONLY "#1 (bar)" and "#2 (bar)" for FRVP and
  // only "#1 (bar)" for AVP — bar borders, no Price/Time/Date rows.
  const isProfile = drawing.type === "frvp" || drawing.type === "avp";
  if (isProfile) {
    const anchors = profilePoints(drawing);
    const updateTime = (index: number, time: number) => {
      const points = anchors.map((p, i) => i === index ? { ...p, time } : p);
      const first = points[0];
      if (!first) return;
      patch({ points, time: first.time, price: first.price, time2: points[1]?.time, price2: points[1]?.price });
    };
    return <div className="space-y-3">{anchors.map((point, index) => <div key={index} className="space-y-2 border-b border-border/50 pb-2">
      <SettingsRow label={`#${index + 1} (price reference)`}><input aria-label={`Price ${index + 1}`} type="number" readOnly value={point.price} className="bg-secondary text-xs rounded px-1.5 py-1 w-28 text-right tabular-nums" /></SettingsRow>
      {barIndexOf && barTimeAt && <NumRow label={`#${index + 1} (bar)`} value={barIndexOf(point.time) ?? undefined} onChange={bar => { const time = barTimeAt(Math.round(bar)); if (time != null) updateTime(index, time); }} />}
      <DateTimeInput label={`Date ${index + 1}`} time={point.time} onChange={time => updateTime(index, time)} />
    </div>)}<p className="text-[11px] text-muted-foreground">Price range is calculated from the candles in the selected time range.</p></div>;
  }
  const setPoint = (index: number, p: Partial<{ time: number; price: number }>) => {
    if (!drawing.points?.length) return;
    const points = drawing.points.map((point, i) => i === index ? { ...point, ...p } : point);
    const first = points[0]!;
    const last = isCurve && points.length >= 2 ? points[1]! : points[points.length - 1]!;
    patch({ points, time: first.time, price: first.price, time2: last.time, price2: last.price });
  };
  const setControlPoint = (index: number, p: Partial<{ time: number; price: number }>) => {
    const controls = [...(drawing.controlPoints ?? drawing.points?.slice(2) ?? [])];
    const current = controls[index] ?? drawing.points?.[2 + index];
    if (!current) return;
    controls[index] = { ...current, ...p };
    patch({ controlPoints: controls });
  };
  if (isFib || drawing.type === "horzray" || drawing.type === "datepricerange" || drawing.type === "rectangle" || drawing.type === "curve" || (drawing.type === "trendline" && barIndexOf && barTimeAt)) {
    const baseAnchors = drawing.type === "horzray" ? [drawing.points?.[0] ?? {price:drawing.price,time:drawing.time}] : drawing.points?.length ? drawing.points.slice(0,2) : [{price:drawing.price,time:drawing.time},{price:drawing.price2,time:drawing.time2}];
    const controls = drawing.controlPoints?.length ? drawing.controlPoints : drawing.points?.slice(2) ?? [];
    const anchors = drawing.type === "curve" ? [...baseAnchors,...controls] : baseAnchors;
    return <div className="fib-coordinates">{anchors.map((point,index) => {
      const update = (p:Partial<{price:number;time:number}>) => {
        if (drawing.type==="curve" && index>=2) { setControlPoint(index-2,p); return; }
        if (drawing.type==="horzray" && drawing.points?.[0]) {
          const anchor={...drawing.points[0],...p};
          patch({points:[anchor],price:anchor.price,time:anchor.time});
        } else if (drawing.points?.length) setPoint(index,p);
        else patch(index===0 ? {price:p.price??drawing.price,time:p.time??drawing.time} : {price2:p.price??drawing.price2,time2:p.time??drawing.time2});
      };
      const hasBar = !!barIndexOf && !!barTimeAt;
      return <div key={index} className="fib-coordinate-row"><span>#{index+1} (price, {hasBar?"bar":"time"})</span><input type="number" step="any" aria-label={`Price ${index+1}`} value={point.price??""} onChange={e=>{if(e.target.value!==""&&Number.isFinite(e.target.valueAsNumber))update({price:e.target.valueAsNumber});}}/><CoordinateBarInput label={hasBar?`Bar ${index+1}`:`Time ${index+1} (Unix seconds)`} value={point.time==null?null:hasBar?barIndexOf!(point.time):point.time} onCommit={v=>{const time=hasBar?barTimeAt!(v):v;if(time!=null)update({time});}}/></div>;
    })}</div>;
  }
  if (drawing.points?.length) return <div className="space-y-3">
    {drawing.points.map((point, index) => <div key={index} className="space-y-2 border-b border-border/50 pb-2">
      {isProfile ? (
        // TV shows only the bar border for profiles: "#1 (bar)" / "#2 (bar)".
        barIndexOf && barTimeAt && <NumRow label={`#${index + 1} (bar)`} value={barIndexOf(point.time) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) setPoint(index, { time: t }); }} />
      ) : (
        <>
          <div className="text-xs font-medium">{isCurve ? `Price ${index + 1}` : `Point ${index + 1}`}</div>
          <NumRow label={`Price ${index + 1}`} value={point.price} onChange={(price) => setPoint(index, { price })} />
          <NumRow label={`Time ${index + 1} (Unix seconds)`} value={point.time} onChange={(time) => setPoint(index, { time: Math.round(time) })} />
          <DateTimeInput label={`Date ${index + 1}`} time={point.time} onChange={(time) => setPoint(index, { time })} />
          {/* TradingView shows price + bar per anchor; the resolvers are the
            same ones the legacy branch uses, so the index is in the same
            domain as the stored (UTC) anchor time. */}
          {barIndexOf && barTimeAt && <NumRow label={`Bar ${index + 1}`} value={barIndexOf(point.time) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) setPoint(index, { time: t }); }} />}
        </>
      )}
    </div>)}
    {isCurve && (drawing.controlPoints ?? []).map((cp, index) => <div key={`cp-${index}`} className="space-y-2 border-b border-border/50 pb-2">
      {/* TradingView's Coordinates tab names the control points Price 3
        (Price 4 for the double curve's second one), each set by price and
        bar number like the anchors. */}
      <div className="text-xs font-medium">Price {index + 3}</div>
      <NumRow label={`Price ${index + 3}`} value={cp.price} onChange={(price) => setControlPoint(index, { price })} />
      <NumRow label={`Time ${index + 3} (Unix seconds)`} value={cp.time} onChange={(time) => setControlPoint(index, { time: Math.round(time) })} />
      <DateTimeInput label={`Date ${index + 3}`} time={cp.time} onChange={(time) => setControlPoint(index, { time })} />
      {barIndexOf && barTimeAt && <NumRow label={`Bar ${index + 3}`} value={barIndexOf(cp.time) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) setControlPoint(index, { time: t }); }} />}
    </div>)}
    {isCurve && !(drawing.controlPoints ?? []).length && (
      <p className="text-[11px] text-muted-foreground">Control point uses the default curvature — drag the square handle on the chart to bend the curve.</p>
    )}
  </div>;
  return <div className="space-y-3">
    {isProfile ? (
      // TV shows only the bar border(s) for profiles — no Price/Time/Date.
      <>
        {barIndexOf && barTimeAt && drawing.time != null && <NumRow label="#1 (bar)" value={barIndexOf(drawing.time) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) patch({ time: t }); }} />}
        {barIndexOf && barTimeAt && drawing.time2 != null && <NumRow label="#2 (bar)" value={barIndexOf(drawing.time2) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) patch({ time2: t }); }} />}
      </>
    ) : (
      <>
        <NumRow label={isPos ? "Entry" : "Price 1"} value={drawing.price} onChange={(price) => {
          if (isPos) {
            const delta = price - drawing.price;
            patch({ price, stopPrice: drawing.stopPrice === undefined ? undefined : drawing.stopPrice + delta, targetPrice: drawing.targetPrice === undefined ? undefined : drawing.targetPrice + delta });
          } else patch({ price });
        }} />
        {drawing.time != null && <NumRow label="Time 1 (Unix seconds)" value={drawing.time} onChange={(time) => patch({ time: Math.round(time) })} />}
        {drawing.time != null && <DateTimeInput label="Date 1" time={drawing.time} onChange={(time) => patch({ time })} />}
        {barIndexOf && barTimeAt && drawing.time != null && <NumRow label="Bar 1" value={barIndexOf(drawing.time) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) patch({ time: t }); }} />}
        {drawing.price2 != null && !isPos && <NumRow label="Price 2" value={drawing.price2} onChange={(price2) => patch({ price2 })} />}
        {drawing.time2 != null && <NumRow label="Time 2 (Unix seconds)" value={drawing.time2} onChange={(time2) => patch({ time2: Math.round(time2) })} />}
        {drawing.time2 != null && <DateTimeInput label="Date 2" time={drawing.time2} onChange={(time2) => patch({ time2 })} />}
        {barIndexOf && barTimeAt && drawing.time2 != null && <NumRow label="Bar 2" value={barIndexOf(drawing.time2) ?? undefined} onChange={(bar) => { const t = barTimeAt(Math.round(bar)); if (t != null) patch({ time2: t }); }} />}
        {drawing.price3 != null && <NumRow label="Price 3" value={drawing.price3} onChange={(price3) => patch({ price3 })} />}
        {drawing.time3 != null && <NumRow label="Time 3 (Unix seconds)" value={drawing.time3} onChange={(time3) => patch({ time3: Math.round(time3) })} />}
      </>
    )}
  </div>;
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
// Per-tool composition: trendline adds its INFO statistics section,
// curve adds its control-point reset; shared rows stay shared.
function LineStyleSection({
  drawing,
  patch,
}: {
  drawing: DrawingLine;
  patch: (p: Partial<DrawingLine>) => void;
}) {
  // D4: the generic Color / Width / Style controls are dead for profiles
  // (the renderer hardcodes its colours) — profiles get their real style
  // settings instead. Do not ship a control the renderer ignores.
  // TradingView's Style order ("Volume Profile Indicators: basic
  // concepts", help center): Volume Profile, Values, Width (% of the
  // box), Placement, Up volume, Down volume, Value area up, Value area
  // down, VAH, VAL, POC, Histogram Box. Width is stored as a fraction
  // and shown as % here. The old "Background opacity" row patched
  // fillOpacity, which the profile renderer never reads — removed.
  // Toggle + colour share a TV row; this layout uses distinct labels
  // ("VAH" toggle, "VAH color") so each control stays addressable.
  if (drawing.type === "frvp" || drawing.type === "avp") {
    // A-029 (live TV capture, 3 Dec 2026, EURUSD 1h): FRVP and AVP share
    // the dialog shape but NOT the defaults — colours are swapped between
    // the tools, VA is 60 (FRVP) vs 62 (AVP), width 70% vs 30%, placement
    // Left vs Right, Values unchecked vs checked, Developing POC checked
    // vs unchecked. Opacities live in the stored hex alpha (Up/Down 50%,
    // Value area 75%) or a separate key (Histogram box 5%, Values 100%);
    // the fallbacks below are the plain TV hexes.
    const isAvp = drawing.type === "avp";
    const upColor = isAvp ? "#0c3299" : "#000000";
    const downColor = isAvp ? "#000000" : "#0c3299";
    const vaUpColor = isAvp ? "#0c3299" : "#222222";
    const vaDownColor = isAvp ? "#222222" : "#0c3299";
    const vahValColor = isAvp ? "#000000" : "#0F0F0F";
    const devPocColor = isAvp ? "#000000" : "#0F0F0F";
    // Line widths (A-029: 1st of 4 ≈ 1px, 2nd of 4 ≈ 2px — inferred, the
    // TV pickers carry no numeric labels): FRVP VAH/VAL/DevPOC/DevVA 1px
    // and POC 2px; AVP all five 2px.
    const thinWidth = isAvp ? 2 : 1;
    const widthPct = Math.round((drawing.profileWidth ?? (isAvp ? 0.3 : 0.7)) * 100);
    return (
      <>
        <ToggleRow label="Volume profile" checked={drawing.profileShowHistogram !== false} onChange={(profileShowHistogram) => patch({ profileShowHistogram })} />
        <ToggleRow label="Values" checked={drawing.profileShowValues ?? isAvp} onChange={(profileShowValues) => patch({ profileShowValues })} />
        <ColorRow label="Values color" value={drawing.profileValuesColor ?? "#000000"} onChange={(profileValuesColor) => patch({ profileValuesColor })} />
        <NumRow label="Width (% of the box)" value={widthPct} min={1} max={100} onChange={(v) => patch({ profileWidth: v / 100 })} />
        <SettingsRow label="Placement"><select aria-label="Placement" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.profilePlacement ?? (drawing.type === "avp" ? "right" : "left")} onChange={(e) => patch({ profilePlacement: e.target.value as "left" | "right" })}><option value="left">Left</option><option value="right">Right</option></select></SettingsRow>
        <SettingsRow label="Up volume"><input aria-label="Up volume" type="color" value={baseHex(drawing.profileUpColor ?? upColor)} onChange={(e) => patch({ profileUpColor: withOpacity(e.target.value, (drawing.profileUpColor ?? upColor).length === 9 ? hexAlpha(drawing.profileUpColor ?? upColor) : 0.5) })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" /></SettingsRow>
        <OpacitySlider label="Up volume opacity" value={(drawing.profileUpColor ?? upColor).length === 9 ? hexAlpha(drawing.profileUpColor ?? upColor) : 0.5} onChange={(o) => patch({ profileUpColor: withOpacity(baseHex(drawing.profileUpColor ?? upColor), o) })} />
        <SettingsRow label="Down volume"><input aria-label="Down volume" type="color" value={baseHex(drawing.profileDownColor ?? downColor)} onChange={(e) => patch({ profileDownColor: withOpacity(e.target.value, (drawing.profileDownColor ?? downColor).length === 9 ? hexAlpha(drawing.profileDownColor ?? downColor) : 0.5) })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" /></SettingsRow>
        <OpacitySlider label="Down volume opacity" value={(drawing.profileDownColor ?? downColor).length === 9 ? hexAlpha(drawing.profileDownColor ?? downColor) : 0.5} onChange={(o) => patch({ profileDownColor: withOpacity(baseHex(drawing.profileDownColor ?? downColor), o) })} />
        <SettingsRow label="Value area up"><input aria-label="Value area up" type="color" value={baseHex(drawing.profileVaUpColor ?? vaUpColor)} onChange={(e) => patch({ profileVaUpColor: withOpacity(e.target.value, (drawing.profileVaUpColor ?? vaUpColor).length === 9 ? hexAlpha(drawing.profileVaUpColor ?? vaUpColor) : 0.75) })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" /></SettingsRow>
        <OpacitySlider label="Value area up opacity" value={(drawing.profileVaUpColor ?? vaUpColor).length === 9 ? hexAlpha(drawing.profileVaUpColor ?? vaUpColor) : 0.75} onChange={(o) => patch({ profileVaUpColor: withOpacity(baseHex(drawing.profileVaUpColor ?? vaUpColor), o) })} />
        <SettingsRow label="Value area down"><input aria-label="Value area down" type="color" value={baseHex(drawing.profileVaDownColor ?? vaDownColor)} onChange={(e) => patch({ profileVaDownColor: withOpacity(e.target.value, (drawing.profileVaDownColor ?? vaDownColor).length === 9 ? hexAlpha(drawing.profileVaDownColor ?? vaDownColor) : 0.75) })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" /></SettingsRow>
        <OpacitySlider label="Value area down opacity" value={(drawing.profileVaDownColor ?? vaDownColor).length === 9 ? hexAlpha(drawing.profileVaDownColor ?? vaDownColor) : 0.75} onChange={(o) => patch({ profileVaDownColor: withOpacity(baseHex(drawing.profileVaDownColor ?? vaDownColor), o) })} />
        <ToggleRow label="VAH" checked={drawing.profileShowVah !== false} onChange={(profileShowVah) => patch({ profileShowVah })} />
        <ColorRow label="VAH color" value={drawing.profileVahColor ?? vahValColor} onChange={(profileVahColor) => patch({ profileVahColor })} />
        <NumRow label="VAH width" value={drawing.profileVahWidth ?? thinWidth} min={0.5} max={MAX_DRAWING_STROKE} onChange={(profileVahWidth) => patch({ profileVahWidth })} />
        <SettingsRow label="VAH line style"><LineStyleButtons current={drawing.profileVahLineStyle ?? "solid"} onPick={(profileVahLineStyle) => patch({ profileVahLineStyle })} /></SettingsRow>
        <ToggleRow label="VAL" checked={drawing.profileShowVal !== false} onChange={(profileShowVal) => patch({ profileShowVal })} />
        <ColorRow label="VAL color" value={drawing.profileValColor ?? vahValColor} onChange={(profileValColor) => patch({ profileValColor })} />
        <NumRow label="VAL width" value={drawing.profileValWidth ?? thinWidth} min={0.5} max={MAX_DRAWING_STROKE} onChange={(profileValWidth) => patch({ profileValWidth })} />
        <SettingsRow label="VAL line style"><LineStyleButtons current={drawing.profileValLineStyle ?? "solid"} onPick={(profileValLineStyle) => patch({ profileValLineStyle })} /></SettingsRow>
        <ToggleRow label="POC" checked={drawing.profileShowPoc !== false} onChange={(profileShowPoc) => patch({ profileShowPoc })} />
        <ColorRow label="POC color" value={drawing.profilePocColor ?? "#801922"} onChange={(profilePocColor) => patch({ profilePocColor })} />
        <NumRow label="POC width" value={drawing.profilePocWidth ?? 2} min={0.5} max={MAX_DRAWING_STROKE} onChange={(profilePocWidth) => patch({ profilePocWidth })} />
        <SettingsRow label="POC line style"><LineStyleButtons current={drawing.profilePocLineStyle ?? "solid"} onPick={(profilePocLineStyle) => patch({ profilePocLineStyle })} /></SettingsRow>
        <ToggleRow label="Extend POC right" checked={drawing.profileExtendPocRight ?? false} onChange={(profileExtendPocRight) => patch({ profileExtendPocRight })} />
        <ToggleRow label="Developing POC" checked={drawing.profileShowDevelopingPoc ?? !isAvp} onChange={(profileShowDevelopingPoc) => patch({ profileShowDevelopingPoc })} />
        <ColorRow label="Developing POC color" value={drawing.profileDevelopingPocColor ?? devPocColor} onChange={(profileDevelopingPocColor) => patch({ profileDevelopingPocColor })} />
        <NumRow label="Developing POC width" value={drawing.profileDevelopingPocWidth ?? thinWidth} min={0.5} max={MAX_DRAWING_STROKE} onChange={(profileDevelopingPocWidth) => patch({ profileDevelopingPocWidth })} />
        <SettingsRow label="Developing POC line style"><LineStyleButtons current={drawing.profileDevelopingPocLineStyle ?? "solid"} onPick={(profileDevelopingPocLineStyle) => patch({ profileDevelopingPocLineStyle })} /></SettingsRow>
        <ToggleRow label="Developing VA" checked={drawing.profileShowDevelopingVa ?? false} onChange={(profileShowDevelopingVa) => patch({ profileShowDevelopingVa })} />
        <ColorRow label="Developing VA color" value={drawing.profileDevelopingVaColor ?? "#26c6da"} onChange={(profileDevelopingVaColor) => patch({ profileDevelopingVaColor })} />
        <NumRow label="Developing VA width" value={drawing.profileDevelopingVaWidth ?? thinWidth} min={0.5} max={MAX_DRAWING_STROKE} onChange={(profileDevelopingVaWidth) => patch({ profileDevelopingVaWidth })} />
        <SettingsRow label="Developing VA line style"><LineStyleButtons current={drawing.profileDevelopingVaLineStyle ?? "solid"} onPick={(profileDevelopingVaLineStyle) => patch({ profileDevelopingVaLineStyle })} /></SettingsRow>
        <ToggleRow label="Histogram box enabled" checked={drawing.profileShowBox !== false} onChange={(profileShowBox) => patch({ profileShowBox })} />
        <ColorRow label="Histogram box" value={drawing.profileBoxColor ?? "#26c6da"} onChange={(profileBoxColor) => patch({ profileBoxColor })} />
        <SettingsRow label="Histogram box opacity"><div className="flex items-center gap-2"><input aria-label="Histogram box opacity" type="range" min={0} max={1} step={0.01} value={drawing.profileBoxOpacity ?? 0.05} onChange={(e) => patch({ profileBoxOpacity: Number(e.target.value) })} /><span className="w-9 text-right text-xs tabular-nums">{Math.round((drawing.profileBoxOpacity ?? 0.05) * 100)}%</span></div></SettingsRow>
      </>
    );
  }
  return (
    <>
      {/* Live TV Style-tab order for the rectangle (28 Nov 2026): Extend
        first, then the Border colour/width/style, then Middle line, then
        Background. */}
      {drawing.type === "rectangle" && <ExtendToggles drawing={drawing} patch={patch} />}
      <SettingsRow label="Color">
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label="Line color"
            value={baseHex(drawing.color)}
            onChange={(e) => patch({ color: withOpacity(e.target.value, hexAlpha(drawing.color)) })}
            className="h-6 w-10 cursor-default bg-transparent border-0 p-0"
          />
          <OpacitySlider label="Line opacity" value={hexAlpha(drawing.color)} onChange={(o) => patch({ color: withOpacity(drawing.color, o) })} />
        </div>
      </SettingsRow>
      <SettingsRow label="Width">
        <WidthButtons tool={drawing.type} current={drawing.width ?? DEFAULT_DRAWING_STROKE} onPick={(width) => patch({ width })} />
      </SettingsRow>
      <SettingsRow label="Style">
        <LineStyleButtons
          current={drawing.lineStyle ?? "solid"}
          onPick={(lineStyle) => patch({ lineStyle })}
        />
      </SettingsRow>
      {drawing.type === "rectangle" && (
        <div className="space-y-2">
          <ToggleRow label="Middle line" checked={drawing.showMiddleLine ?? false} onChange={(showMiddleLine) => patch({ showMiddleLine })} />
          <SettingsRow label="">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Middle line color"
                value={baseHex(drawing.middleLineColor ?? "#9c27b0")}
                disabled={!drawing.showMiddleLine}
                onChange={(e) => patch({ middleLineColor: e.target.value })}
                className="h-6 w-10 cursor-default bg-transparent border-0 p-0 disabled:opacity-40"
              />
              <span className={cn(!drawing.showMiddleLine && "pointer-events-none opacity-40")}>
                <LineStyleButtons current={drawing.middleLineStyle ?? "dashed"} onPick={(middleLineStyle) => patch({ middleLineStyle })} />
              </span>
            </div>
          </SettingsRow>
        </div>
      )}
      {/* TradingView's Arrow is a trendline sibling (its own help page,
        read 28 Nov 2026): same Style rows — Line end markers, Extend,
        Middle point, Price labels, INFO Stats. The right end defaults to
        Arrow for arrows: a legacy arrow without the field renders the
        head, like the Path's. */}
      {(drawing.type === "trendline" || drawing.type === "arrow") && <EndMarkerRow label="Left end" arrow={drawing.arrowStart ?? false} onChange={(arrowStart) => patch({ arrowStart })} />}
      {(drawing.type === "trendline" || drawing.type === "arrow") && <EndMarkerRow label="Right end" arrow={drawing.arrowEnd ?? drawing.type === "arrow"} onChange={(arrowEnd) => patch({ arrowEnd })} />}
      {(drawing.type === "trendline" || drawing.type === "arrow") && <ExtendToggles drawing={drawing} patch={patch} />}
      {(drawing.type === "trendline" || drawing.type === "arrow") && <ToggleRow label="Middle point" checked={drawing.middlePoint ?? false} onChange={(middlePoint) => patch({ middlePoint })} />}
      {(drawing.type === "trendline" || drawing.type === "arrow") && <ToggleRow label="Price labels" checked={drawing.showPriceLabels ?? false} onChange={(showPriceLabels) => patch({ showPriceLabels })} />}
      {(drawing.type === "curve" || drawing.type === "doublecurve") && (
        <>
          {/* TradingView's Curve help page, Style-tab order: Line markers,
            Extend, Background. No Text tab on TV, so no text rows here. */}
          <EndMarkerRow label="Left end" arrow={drawing.arrowStart ?? false} onChange={(arrowStart) => patch({ arrowStart })} />
          <EndMarkerRow label="Right end" arrow={drawing.arrowEnd ?? false} onChange={(arrowEnd) => patch({ arrowEnd })} />
          <ExtendToggles drawing={drawing} patch={patch} />
          <ToggleRow label="Background" checked={drawing.showBackground ?? false} onChange={(showBackground) => patch({ showBackground })} />
          <SettingsRow label="Fill">
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Fill color"
                value={baseHex(drawing.fillColor ?? drawing.color)}
                disabled={!drawing.showBackground}
                onChange={(e) => patch({ fillColor: e.target.value })}
                className="h-6 w-10 cursor-default bg-transparent border-0 p-0 disabled:opacity-40"
              />
              <span className={cn(!drawing.showBackground && "pointer-events-none opacity-40")}>
                <OpacitySlider label="Fill opacity" value={drawing.fillOpacity ?? DEFAULT_FILL_OPACITY} onChange={(fillOpacity) => patch({ fillOpacity })} />
              </span>
            </div>
          </SettingsRow>
        </>
      )}
      {drawing.type === "path" && (
        <>
          {/* TradingView's Path: the arrow can mark the beginning as well as
            the end (TV blog, 2020). Right end defaults to Arrow — a path
            without the field (legacy drawings) renders the arrow, so the
            dialog must show Arrow, not Normal. */}
          <EndMarkerRow label="Left end" arrow={drawing.arrowStart ?? false} onChange={(arrowStart) => patch({ arrowStart })} />
          <EndMarkerRow label="Right end" arrow={drawing.arrowEnd ?? true} onChange={(arrowEnd) => patch({ arrowEnd })} />
        </>
      )}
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
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="text-[11px] font-medium text-muted-foreground">INFO</div>
          <ToggleRow label="Show statistics" checked={drawing.showStats ?? false} onChange={(showStats) => patch({ showStats })} />
          {drawing.showStats && (
            <>
              <div className="grid grid-cols-2 gap-2 pl-1">
                <ToggleRow label="Price range" checked={drawing.statsFields?.price !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, price: v } })} />
                <ToggleRow label="Percent change" checked={drawing.statsFields?.pct !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, pct: v } })} />
                <ToggleRow label="Change in pips" checked={drawing.statsFields?.pips !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, pips: v } })} />
                <ToggleRow label="Bars range" checked={drawing.statsFields?.bars !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, bars: v } })} />
                <ToggleRow label="Date/time range" checked={drawing.statsFields?.datetime !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, datetime: v } })} />
                <ToggleRow label="Distance" checked={drawing.statsFields?.distance !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, distance: v } })} />
                <ToggleRow label="Angle" checked={drawing.statsFields?.angle !== false} onChange={(v) => patch({ statsFields: { ...drawing.statsFields, angle: v } })} />
              </div>
              <SettingsRow label="Stats position">
                <select aria-label="Stats position" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.statsPosition ?? "end"} onChange={(e) => patch({ statsPosition: e.target.value as NonNullable<DrawingLine["statsPosition"]> })}>
                  <option value="start">Left</option>
                  <option value="middle">Center</option>
                  <option value="end">Right</option>
                  <option value="auto">Auto</option>
                </select>
              </SettingsRow>
            </>
          )}
          <ToggleRow label="Always show stats" checked={drawing.alwaysShowStats ?? false} onChange={(alwaysShowStats) => patch({ alwaysShowStats })} />
        </div>
      )}
      {(drawing.type === "curve" || drawing.type === "doublecurve") && (
        <div className="space-y-2 border-t border-border/60 pt-3">
          <SettingsRow label="Control point">
            <button
              type="button"
              className="px-2 py-1 rounded text-xs bg-secondary hover:bg-secondary/70"
              onClick={() => patch({ controlPoints: undefined })}
              title="Recompute the default curvature from the anchors"
            >
              Reset control point
            </button>
          </SettingsRow>
          <p className="text-[11px] text-muted-foreground">
            The square handle bends the curve; the circles are its anchors. Reset recomputes the default curvature from the anchors.
          </p>
        </div>
      )}
      {drawing.type === "rectangle" && <ToggleRow label="Background" checked={drawing.showBackground !== false} onChange={(showBackground) => patch({ showBackground })} />}
      {FILLABLE_TYPES.has(drawing.type) && <FillControls drawing={drawing} patch={patch} />}
      {drawing.type === "position" && <div className="space-y-3">
        {/* TradingView's Style-tab order (help pages, 28 Nov 2026): Lines
            (above, from LineStyleSection), Stop color, Target color, Text,
            Price labels, then the INFO Stats section. TV's Stop Color and
            Target Color rows each carry their own opacity (live-TV
            settings test, 29 Nov 2026) — the old single "Background
            opacity" row had no TV counterpart and is removed; a saved
            position carrying fillOpacity but no per-zone opacity keeps
            rendering identically (fillOpacity is the fallback for both
            zones). Position has NO text-alignment controls on TV: its
            labels are fixed-placement performance tags (target/stop
            lines + the entry-line summary), so no alignment dropdowns
            are offered here, per the owner's standing alignment rule. */}
        <SettingsRow label="Stop zone">
          <div className="flex items-center gap-2">
            <input type="color" aria-label="Stop zone" value={drawing.positionStopColor ?? "#f23645"} onChange={(e) => patch({ positionStopColor: e.target.value })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" />
            <OpacitySlider label="Stop zone opacity" value={drawing.positionStopOpacity ?? drawing.fillOpacity ?? 0.2} onChange={(positionStopOpacity) => patch({ positionStopOpacity })} />
          </div>
        </SettingsRow>
        <SettingsRow label="Profit zone">
          <div className="flex items-center gap-2">
            <input type="color" aria-label="Profit zone" value={drawing.positionProfitColor ?? "#089981"} onChange={(e) => patch({ positionProfitColor: e.target.value })} className="h-6 w-10 cursor-pointer bg-transparent border-0 p-0" />
            <OpacitySlider label="Profit zone opacity" value={drawing.positionProfitOpacity ?? drawing.fillOpacity ?? 0.2} onChange={(positionProfitOpacity) => patch({ positionProfitOpacity })} />
          </div>
        </SettingsRow>
        <ColorRow label="Text color" value={drawing.positionTextColor ?? "#ffffff"} onChange={(positionTextColor) => patch({ positionTextColor })} />
        <SettingsRow label="Text font size"><select aria-label="Text font size" className="rounded border border-border bg-background px-2 py-1 text-xs" value={drawing.positionFontSize ?? 12} onChange={(e) => patch({ positionFontSize: Number(e.target.value) })}>{FONT_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select></SettingsRow>
        <ToggleRow label="Price labels" checked={drawing.showPriceLabels ?? true} onChange={(showPriceLabels) => patch({ showPriceLabels })} />
        <div className="space-y-2 border-t border-border/60 pt-3">
          <div className="text-[11px] font-medium text-muted-foreground">INFO</div>
          <PositionStatsSection drawing={drawing} patch={patch} />
          <ToggleRow label="Compact stats mode" checked={drawing.compactStats ?? false} onChange={(compactStats) => patch({ compactStats })} />
          <ToggleRow label="Always show statistics" checked={drawing.alwaysShowStats ?? false} onChange={(alwaysShowStats) => patch({ alwaysShowStats })} />
        </div>
      </div>}
      {RANGE_TYPES.has(drawing.type) && <RangeSettings drawing={drawing} patch={patch} />}

    </>
  );
}

// Save the drawing's look as the per-type default (new drawings inherit it) or
// as a named template (applied from the dialog footer's Template dropdown).
// Staged, not persisted: the parent dialog writes them only when Ok is
// pressed, so Cancel discards them along with the draft (previously they
// persisted at click time even on Cancel).
function StyleTools({
  drawing,
  pendingDefault,
  pendingTemplateName,
  onStageDefault,
  onStageTemplate,
}: {
  drawing: DrawingLine;
  pendingDefault: boolean;
  pendingTemplateName: string | null;
  onStageDefault: (d: DrawingLine) => void;
  onStageTemplate: (name: string) => void;
}) {
  const btn = "px-2 py-1 rounded text-xs bg-secondary hover:bg-secondary/70";
  return (
    <div className="space-y-2 pt-1 border-t border-border/60">
      <div className="flex items-center gap-2">
        <button type="button" className={btn} onClick={() => onStageDefault(drawing)}>
          Set as default{pendingDefault ? " \u2713" : ""}
        </button>
        <button
          type="button"
          className={btn}
          onClick={() => {
            const name = window.prompt("Template name")?.trim();
            if (name) onStageTemplate(name);
          }}
        >
          Save template{pendingTemplateName ? ` \u2713 ${pendingTemplateName}` : ""}
        </button>
      </div>
      {(pendingDefault || pendingTemplateName) && (
        <p className="text-[11px] text-muted-foreground">Saved when you press Ok; Cancel discards them.</p>
      )}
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
  const compactLine = drawing.type === "trendline" || drawing.type === "horzray" || drawing.type === "datepricerange" || drawing.type === "rectangle";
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
    <div className={cn("space-y-3",compactLine&&"trendline-text-form")}>
      <div className="flex items-center gap-2">
        {compactLine?<FibPopup label="Text color" preview={<span className="fib-swatch" style={{background:drawing.textColor??drawing.color}}/>}>{()=> <ColorPicker color={baseHex(drawing.textColor??drawing.color)} opacity={hexAlpha(drawing.textColor??drawing.color)} onColorChange={color=>patch({textColor:withOpacity(color,hexAlpha(drawing.textColor??drawing.color))})} onOpacityChange={opacity=>patch({textColor:withOpacity(drawing.textColor??drawing.color,opacity)})} onClose={()=>{}}/>}</FibPopup>:<>        <input
          type="color"
          value={baseHex(drawing.textColor ?? drawing.color)}
          onChange={(e) => patch({ textColor: withOpacity(e.target.value, hexAlpha(drawing.textColor ?? drawing.color)) })}
          title="Text color"
          className="h-7 w-9 cursor-default rounded bg-transparent border border-border p-0.5"
        />
        <OpacitySlider label="Text opacity" value={hexAlpha(drawing.textColor ?? drawing.color)} onChange={(o) => patch({ textColor: withOpacity(drawing.textColor ?? drawing.color, o) })} />
</>}
        <select
          value={drawing.fontSize ?? 12}
          onChange={(e) => patch({ fontSize: Number.parseInt(e.target.value, 10) })}
          className="h-7 rounded border border-border bg-secondary px-1.5 text-xs"
          title="Font size"
          aria-label="Font size"
        >
          {FONT_SIZES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button
          type="button"
          title="Bold" aria-pressed={!!drawing.bold}
          onClick={() => patch({ bold: !drawing.bold })}
          className={cn(toggle, "font-bold", drawing.bold && on)}
        >
          B
        </button>
        <button
          type="button"
          title="Italic" aria-pressed={!!drawing.italic}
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
      {/* TradingView's trendline and arrow Text tabs have no Background /
        Border rows (trendline verified live 28 Nov 2026; arrow per its own
        help-page Text screenshot) — and neither does the Date / Price
        range Text tab (live-TV settings test, 29 Nov 2026). They stay
        for tools whose Text tab offers them. */}
      {!compactLine && drawing.type !== "arrow" && !RANGE_TYPES.has(drawing.type) && (
        <>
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
        </>
      )}
      {/* TV's Date / Price range Text tab has no alignment controls (the
        help screenshot shows none) — the alignment dropdowns stay for
        tools whose Text tab offers them. */}
      {!RANGE_TYPES.has(drawing.type) && (
      <div className={compactLine?"trendline-text-align":"space-y-1.5"}>
        <span className="text-xs text-muted-foreground">Text alignment</span>
        <div className="flex gap-2">
          <select
            value={drawing.textAlignV ?? (drawing.type === "arrow" ? "top" : "middle")}
            onChange={(e) => patch({ textAlignV: e.target.value as NonNullable<DrawingLine["textAlignV"]> })}
            className="h-7 rounded border border-border bg-secondary px-1.5 text-xs"
            title="Vertical alignment" aria-label="Vertical alignment"
          >
            <option value="top">Top</option>
            {/* Live TV calls the rectangle's middle position "Inside"
              (28 Nov 2026); every other tool calls it "Middle". The
              stored value stays "middle" either way. */}
            <option value="middle">{["rectangle", "horizontal"].includes(drawing.type) ? "Inside" : "Middle"}</option>
            <option value="bottom">Bottom</option>
          </select>
          <select
            value={drawing.textAlignH ?? defaultH}
            onChange={(e) => patch({ textAlignH: e.target.value as NonNullable<DrawingLine["textAlignH"]> })}
            className="h-7 rounded border border-border bg-secondary px-1.5 text-xs"
            title="Horizontal alignment" aria-label="Horizontal alignment"
          >
            <option value="left">Left</option>
            <option value="center">Center</option>
            <option value="right">Right</option>
          </select>
        </div>
      </div>
      )}
    </div>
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
  if (isProfile(drawing)||drawing.type==="fibonacci"||drawing.type==="fibextension"||drawing.type==="trendline"||drawing.type==="horzray"||drawing.type==="position"||drawing.type==="datepricerange"||drawing.type==="curve"||drawing.type==="rectangle") {
    const rows = [["Seconds","seconds","secondsOn",59],["Minutes","minutes","minutesOn",59],["Hours","hours","hoursOn",24],["Days","days","daysOn",366],["Weeks","weeks","weeksOn",52],["Months","months","monthsOn",12]] as const;
    return <div className="fib-visibility">
      {drawing.visibility==="tf"&&<ToggleRow label={`Only ${drawing.createdTf??currentTf}`} checked onChange={checked=>patch({visibility:checked?"tf":"all"})}/>}
      <ToggleRow label="Ticks" checked={ranges.ticks??false} onChange={checked=>setRange("ticks",checked)}/>
      {rows.map(([label,key,enabledKey,max])=>{
        const enabled=ranges[enabledKey]??(key!=="seconds");
        const [lo,hi]=ranges[key]??[1,max];
        const adjust=(end:"lo"|"hi",value:number)=>{if(!Number.isFinite(value))return;const n=Math.max(1,Math.min(max,Math.round(value)));setRange(key,end==="lo"?[Math.min(n,hi),hi]:[lo,Math.max(n,lo)]);};
        return <div className="fib-visibility-row" key={key}>
          <ToggleRow label={label} checked={enabled} onChange={checked=>setRange(enabledKey,checked)}/>
          <input type="number" aria-label={`${label} from`} min={1} max={max} disabled={!enabled} value={lo} onChange={e=>adjust("lo",e.target.valueAsNumber)}/>
          <div className="fib-range-track" data-disabled={!enabled}>
            <div className="fib-range-rail"/><div className="fib-range-fill" style={{left:`${(lo-1)/(max-1)*100}%`,right:`${(max-hi)/(max-1)*100}%`}}/>
            <input type="range" aria-label={`${label} minimum slider`} min={1} max={max} value={lo} disabled={!enabled} onChange={e=>adjust("lo",e.target.valueAsNumber)}/>
            <input type="range" aria-label={`${label} maximum slider`} min={1} max={max} value={hi} disabled={!enabled} onChange={e=>adjust("hi",e.target.valueAsNumber)}/>
          </div>
          <input type="number" aria-label={`${label} to`} min={1} max={max} disabled={!enabled} value={hi} onChange={e=>adjust("hi",e.target.valueAsNumber)}/>
        </div>;
      })}
      <ToggleRow label="Ranges" checked={ranges.ranges??true} onChange={checked=>setRange("ranges",checked)}/>
      {drawing.type!=="trendline"&&drawing.type!=="horzray"&&<p className="text-xs text-muted-foreground">Tick, second and range-chart preferences are saved; those chart types are not available here.</p>}
    </div>;
  }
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
          aria-label="Ticks"
          checked={ranges.ticks ?? false}
          onChange={(e) => setRange("ticks", e.target.checked)}
        />
      </SettingsRow>
      <RangeRow
        label="Seconds"
        value={ranges.seconds ?? [1, 59]}
        onChange={(v) => setRange("seconds", v)}
        disabled={!(ranges.secondsOn ?? false)}
        toggle={{ checked: ranges.secondsOn ?? false, onToggle: (v) => setRange("secondsOn", v) }}
      />
      <RangeRow label="Minutes" value={ranges.minutes ?? [1, 59]} onChange={(v) => setRange("minutes", v)} />
      <RangeRow label="Hours" value={ranges.hours ?? [1, 24]} onChange={(v) => setRange("hours", v)} />
      <RangeRow label="Days" value={ranges.days ?? [1, 366]} onChange={(v) => setRange("days", v)} />
      <RangeRow label="Weeks" value={ranges.weeks ?? [1, 52]} onChange={(v) => setRange("weeks", v)} />
      <RangeRow label="Months" value={ranges.months ?? [1, 12]} onChange={(v) => setRange("months", v)} />
      <SettingsRow label="Ranges">
        <input
          type="checkbox"
          aria-label="Ranges"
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

export function DrawingSettingsDialog({
  drawing,
  currentTf,
  tickSize,
  barIndexOf,
  barTimeAt,
  onUpdate,
  onRemove,
  onClose,
  onPreview,
  initialTab,
  onTabChange,
}: DrawingSettingsProps) {
  const drag = useDragOffset();
  const isText = drawing.type === "text";
  const isTrendline = drawing.type === "trendline";
  const isRay = drawing.type === "horzray";
  const isCombinedRange = drawing.type === "datepricerange";
  const isCurve = drawing.type === "curve";
  const isRectangle = drawing.type === "rectangle";
  const compactLine = isTrendline || isRay || drawing.type === "position" || isCombinedRange || isCurve || isRectangle;
  const isFib = drawing.type === "fibonacci" || drawing.type === "fibextension";
  // Tab set + default tab + title come from the per-tool schema (01 §6.3),
  // not from hand-written type branches.
  const schema = getToolSchema(drawing.type);
  const isPosition = drawing.type === "position";
  const isProfile = drawing.type === "frvp" || drawing.type === "avp";
  const TAB_LABELS: Record<SettingsTab, string> = {
    inputs: "Inputs",
    style: "Style",
    text: "Text",
    coordinates: "Coordinates",
    visibility: "Visibility",
  };
  const tabs: { id: SettingsTab; label: string }[] = schema.tabs.map((id) => ({ id, label: TAB_LABELS[id] }));
  // Edits are a draft until Ok — Cancel (or Escape, or the X) reverts, as on
  // TradingView. The chart live-previews the draft via onPreview while the
  // dialog is open; closing without Ok sends onPreview(null) to revert.
  const [draft, setDraft] = useState(() => normalizeDrawingStrokeWidths(drawing));
  const [tab, setTab] = useState<SettingsTab>(initialTab && schema.tabs.includes(initialTab) ? initialTab : schema.defaultTab);
  const [templates, setTemplates] = useState<DrawingTemplate[]>(() => getTemplatesFor(drawing.type, drawing.type === "position" ? (drawing.side === "short" ? "short" : "long") : undefined));
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const [pendingDefault, setPendingDefault] = useState(false);
  const [pendingTemplateName, setPendingTemplateName] = useState<string | null>(null);
  // M5: a template deletion is staged like the other staged items and
  // applied on Ok — Cancel must not leave it deleted.
  const [pendingTemplateDeletes, setPendingTemplateDeletes] = useState<DrawingTemplate[]>([]);
  // H5: fields the user actually touched. When the drawing changes
  // underneath the open dialog (undo, remote merge, object-tree toggle,
  // profile modal), the draft picks up the new values for every field
  // the user has NOT touched — their in-progress edits survive, and Ok
  // no longer overwrites the newer state wholesale.
  const touchedRef = useRef(new Set<string>());
  const patch = (p: Partial<DrawingLine>) => {
    for (const k of Object.keys(p)) touchedRef.current.add(k);
    setDraft((prev) => ({ ...prev, ...p }));
  };
  useEffect(() => {
    setDraft((prev) => {
      if (drawingsEqual(prev, drawing)) return prev;
      const next = normalizeDrawingStrokeWidths({ ...drawing });
      const rec = next as unknown as Record<string, unknown>;
      const prevRec = prev as unknown as Record<string, unknown>;
      for (const k of touchedRef.current) rec[k] = prevRec[k];
      return drawingsEqual(prev, next) ? prev : next;
    });
  }, [drawing]);
  const previewRef = useRef(onPreview);
  useEffect(() => {
    previewRef.current = onPreview;
  });
  useEffect(() => {
    previewRef.current?.(draft);
  }, [draft]);
  // M6: an abnormal unmount (parent drops the dialog without Ok/Cancel)
  // must still revert the live preview.
  useEffect(() => () => previewRef.current?.(null), []);
  const closeDialog = () => {
    previewRef.current?.(null);
    onClose();
  };
  const title = schema.title(drawing);
  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
      <div
        role="dialog"
        style={drag.style}
        aria-label={`${title} settings`}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            closeDialog();
          }
        }}
        className={cn("tv-plate nexus-drawing-settings pointer-events-auto flex max-h-[calc(100%-2rem)] max-w-[calc(100%-2rem)] flex-col rounded-xl p-4 shadow-2xl", isFib ? "fib-settings w-[540px]" : compactLine ? cn("trendline-settings",tab==="visibility"?"trendline-visibility-settings w-[540px]":"w-[480px]",isRay&&"horizontal-ray-settings",isPosition&&"position-settings",isCombinedRange&&"combined-range-settings",isCurve&&"curve-settings",isRectangle&&"rectangle-settings") : "w-[440px]")}
      >
        <div onPointerDown={drag.onPointerDown} onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) drag.reset(); }} title="Drag to move; double-click to center" className="nexus-dialog-grip flex items-center justify-between pb-2">
          <span className="text-sm font-semibold">{title}</span>
          <button
            type="button"
            onClick={closeDialog}
            aria-label="Close settings"
            className="p-1 rounded hover:bg-secondary text-muted-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mt-2 flex gap-1 overflow-x-auto border-b border-border" role="tablist" aria-label="Drawing settings sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => { setTab(t.id); onTabChange?.(t.id); }}
              className={cn(
                "shrink-0 px-3 py-2 text-xs border-b-2 -mb-px",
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
          {tab === "inputs" && isPosition && <PositionInputs drawing={draft} patch={patch} tickSize={tickSize} />}
          {tab === "inputs" && isProfile && <ProfileInputs drawing={draft} patch={patch} tickSize={tickSize} />}
          {tab === "style" && (
            <div className="space-y-3">
              {isFib ? <FibStyleSection drawing={draft} patch={patch}/> : isTrendline ? <TrendlineStyleSection drawing={draft} patch={patch}/> : isRay ? <HorizontalRayStyleSection drawing={draft} patch={patch}/> : isPosition ? <PositionStyleSection drawing={draft} patch={patch}/> : isCombinedRange ? <CombinedRangeStyle drawing={draft} patch={patch}/> : isCurve ? <CurveStyle drawing={draft} patch={patch}/> : isRectangle ? <RectangleStyle drawing={draft} patch={patch}/> : <LineStyleSection drawing={draft} patch={patch} />}
              {!compactLine&&<StyleTools
                drawing={draft}
                pendingDefault={pendingDefault}
                pendingTemplateName={pendingTemplateName}
                onStageDefault={() => setPendingDefault(true)}
                onStageTemplate={(name) => setPendingTemplateName(name)}
              />}
            </div>
          )}
          {tab === "text" &&
            (isText ? (
              <TextSettings drawing={draft} patch={patch} />
            ) : (
              <TextTab drawing={draft} patch={patch} />
            ))}
          {tab === "coordinates" && <CoordinateInputs drawing={draft} patch={patch} barIndexOf={barIndexOf} barTimeAt={barTimeAt} />}
          {tab === "visibility" && (
            <VisibilityTab drawing={draft} currentTf={currentTf} patch={patch} />
          )}
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-border">
          <div className="flex items-center gap-2">
            {/* A-032: a locked drawing cannot be deleted — the button is
                disabled while locked (unlock first); the store guard in
                useChartDrawings is the backstop. */}
            {!compactLine&&<button
              type="button"
              disabled={draft.locked}
              title={draft.locked ? "Unlock the drawing to delete it" : "Delete"}
              onClick={() => {
                onRemove();
                closeDialog();
              }}
              className="flex items-center gap-1.5 px-2 py-1 rounded text-xs text-[#f23645] hover:bg-[#f23645]/10 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </button>}
            {/* TradingView's Template menu: "Save as…" lives in the Style
              tab (StyleTools), "Apply defaults" and the saved templates
              live here. Applying defaults never wipes the text content. */}
            <select
              value={selectedTemplate}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "__save_default__") {setPendingDefault(true);setSelectedTemplate("");return;}
                if (v === "__save_template__") {const name=window.prompt("Template name")?.trim();if(name)setPendingTemplateName(name);setSelectedTemplate("");return;}
                if (v === "__defaults__") {
                  setSelectedTemplate("");
                  const { text: _text, ...defaults } = {
                    ...schemaDefaultsFor(drawing.type),
                    ...getStyleDefaults()[drawing.type],
                    ...(isPosition ? getStyleDefaults()[`position:${drawing.side==="short"?"short":"long"}`] : undefined),
                  };
                  patch(isFib ? { fibLevelOrder: undefined, ...defaults } as Partial<DrawingLine> : defaults as Partial<DrawingLine>);
                  return;
                }
                setSelectedTemplate(v);
                const t = templates.find((x) => x.name === v);
                if (t) patch(isFib ? { fibLevelOrder: undefined, ...t.style } : t.style);
              }}
              aria-label="Template"
              className="bg-secondary text-xs rounded px-1.5 py-1 border border-border max-w-28"
            >
              <option value="">{compactLine&&pendingDefault?"Default staged":compactLine&&pendingTemplateName?"Template staged":"Template…"}</option>
              <option value="__defaults__">Apply defaults</option>
              {(compactLine||isProfile)&&<><option value="__save_default__">Set as default</option><option value="__save_template__">Save As…</option></>}
              {templates.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name}
                </option>
              ))}
            </select>
            {selectedTemplate && (
              <button
                type="button"
                aria-label="Delete template"
                title={`Delete template ${selectedTemplate} (applies on Ok — Cancel keeps it)`}
                onClick={() => {
                  // M5: staged, not persisted — Cancel discards it along
                  // with the draft, like the other staged items.
                  const template = templates.find((t) => t.name === selectedTemplate);
                  if (template) setPendingTemplateDeletes((pending) => [...pending, template]);
                  setTemplates((ts) => ts.filter((t) => t.name !== selectedTemplate));
                  setSelectedTemplate("");
                }}
                className="px-1.5 py-1 rounded text-xs text-[#f23645] hover:bg-[#f23645]/10"
              >
                Delete
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closeDialog}
              className="px-3 py-1 rounded text-xs border border-border hover:bg-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                // Staged defaults/templates commit only on Ok.
                for (const template of pendingTemplateDeletes) deleteTemplate(template.name, template.tool, template.side ?? null);
                if (pendingDefault) setTypeDefault(drawing.type, draft);
                else rememberDrawingStyle(normalizeDrawingStrokeWidths(drawing), draft);
                if (pendingTemplateName) saveTemplate(pendingTemplateName, draft);
                previewRef.current?.(null);
                onUpdate({ ...draft, schemaVersion: SCHEMA_VERSION });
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

// ── Multi-select settings ("Selected Drawings", TradingView-style) ──────

export type MultiSettingsTab = "style" | "displacement" | "visibility";

export interface MultiDrawingSettingsProps {
  drawings: DrawingLine[];
  /** Current chart timeframe — stamps createdTf and sizes the bar fallback. */
  currentTf: string;
  /** Bar-index resolvers for Displacement — absent when candles are not available. */
  barIndexOf?: (time: number) => number | null;
  barTimeAt?: (index: number) => number | null;
  onUpdateMany: (ds: DrawingLine[]) => void;
  onClose: () => void;
  /**
   * Live preview: called with the effective drafts (style edits +
   * displacement) on every edit and with null when the dialog closes
   * without committing, so Cancel / Escape / X reverts the chart.
   * Ok commits via onUpdateMany instead.
   */
  onPreview?: (ds: DrawingLine[] | null) => void;
  initialTab?: MultiSettingsTab;
  onTabChange?: (tab: MultiSettingsTab) => void;
}

/**
 * The "Selected Drawings" dialog for a marquee multi-selection: Style,
 * Displacement and Visibility tabs, every change applied to ALL selected
 * drawings at once — the owner's swarm workflow (draw many with the same
 * settings, select them all, set black + width in one click).
 *
 * The Style tab is deliberately generic (line / price label / background
 * / text), as on TradingView: tool-specific sections stay in the
 * single-drawing dialog. A row shows when at least one selected drawing
 * supports it, and the patch skips the drawings that don't — so a
 * volume profile in the selection never receives a dead line colour,
 * and a Long/Short position still gets its line colour and width.
 */
export function MultiDrawingSettingsDialog({
  drawings,
  currentTf,
  barIndexOf,
  barTimeAt,
  onUpdateMany,
  onClose,
  onPreview,
  initialTab,
  onTabChange,
}: MultiDrawingSettingsProps) {
  const drag = useDragOffset();
  const [tab, setTab] = useState<MultiSettingsTab>(initialTab ?? "style");
  const [drafts, setDrafts] = useState<DrawingLine[]>(() => drawings.map((d) => normalizeDrawingStrokeWidths(d)));
  const [priceExpr, setPriceExpr] = useState("");
  const [barExpr, setBarExpr] = useState("");
  // Fields the user actually touched — see the single dialog's H5 note.
  const touchedRef = useRef(new Set<string>());
  const barMs = timeframeMs(currentTf) || 60_000;
  // Effective drafts: style edits + displacement, for preview and Ok.
  // Displacement is computed, never baked into `drafts`, so typing an
  // expression twice can't shift the drawings twice.
  const effective = useMemo(
    () =>
      displaceDrawings(
        drafts,
        parseDisplacementExpr(priceExpr, "price"),
        parseDisplacementExpr(barExpr, "bar"),
        { barIndexOf, barTimeAt, barMs },
      ),
    [drafts, priceExpr, barExpr, barIndexOf, barTimeAt, barMs],
  );
  const parsedPrice = parseDisplacementExpr(priceExpr, "price");
  const parsedBar = parseDisplacementExpr(barExpr, "bar");

  // Fan a patch out to the selection: the builder returns null for the
  // drawings a field doesn't apply to, so they are left untouched.
  const patch = (build: (d: DrawingLine) => Partial<DrawingLine> | null) => {
    const patches = drafts.map((d) => build(d));
    for (const p of patches) if (p) for (const k of Object.keys(p)) touchedRef.current.add(k);
    setDrafts((prev) => prev.map((d, i) => (patches[i] ? { ...d, ...patches[i] } : d)));
  };

  // Selection changed underneath the open dialog (undo, remote merge):
  // new values flow in for every field the user has NOT touched.
  useEffect(() => {
    setDrafts((prev) => {
      const prevIds = prev.map((d) => d.id).join(",");
      const nextIds = drawings.map((d) => d.id).join(",");
      if (prevIds !== nextIds) return drawings.map((d) => normalizeDrawingStrokeWidths(d));
      const freshById = new Map(drawings.map((d) => [d.id, normalizeDrawingStrokeWidths(d)]));
      return prev.map((draft) => {
        const fresh = freshById.get(draft.id);
        if (!fresh || drawingsEqual(draft, fresh)) return draft;
        const next = { ...fresh };
        const nextRec = next as unknown as Record<string, unknown>;
        const draftRec = draft as unknown as Record<string, unknown>;
        for (const k of touchedRef.current) nextRec[k] = draftRec[k];
        return drawingsEqual(draft, next) ? draft : next;
      });
    });
  }, [drawings]);

  const previewRef = useRef(onPreview);
  useEffect(() => {
    previewRef.current = onPreview;
  });
  useEffect(() => {
    previewRef.current?.(effective);
  }, [effective]);
  // An abnormal unmount (parent drops the dialog without Ok/Cancel)
  // must still revert the live preview.
  useEffect(() => () => previewRef.current?.(null), []);
  const closeDialog = () => {
    previewRef.current?.(null);
    onClose();
  };
  const commit = () => {
    // Remember the bulk style as each tool's default (as the single
    // dialog does): the next drawing the owner draws starts black at
    // the same width instead of resetting to default blue.
    for (let i = 0; i < drawings.length; i++) {
      rememberDrawingStyle(normalizeDrawingStrokeWidths(drawings[i]!), effective[i]!);
    }
    previewRef.current?.(null);
    onUpdateMany(effective.map((d) => ({ ...d, schemaVersion: SCHEMA_VERSION })));
    onClose();
  };

  const lineSource = drafts.find(isLineCapable);
  const fillSource = drafts.find((d) => isFillCapable(d) && !isProfile(d));
  const profileSource = drafts.find(isProfile);
  const textSource = drafts.find(isTextCapable);
  const labelDrawings = drafts.filter(isPriceLabelCapable);
  const hasLine = lineSource !== undefined;
  const hasFill = fillSource !== undefined || profileSource !== undefined;
  const hasText = textSource !== undefined;
  const hasLabel = labelDrawings.length > 0;
  const tabs: { id: MultiSettingsTab; label: string }[] = [
    { id: "style", label: "Style" },
    { id: "displacement", label: "Displacement" },
    { id: "visibility", label: "Visibility" },
  ];
  const switchTab = (t: MultiSettingsTab) => {
    setTab(t);
    onTabChange?.(t);
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center">
      <div
        role="dialog"
        style={drag.style}
        aria-label="Selected drawings settings"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            closeDialog();
          }
        }}
        className="tv-plate nexus-drawing-settings pointer-events-auto flex max-h-[calc(100%-2rem)] max-w-[calc(100%-2rem)] w-[480px] flex-col rounded-xl p-4 shadow-2xl"
      >
        <div onPointerDown={drag.onPointerDown} onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) drag.reset(); }} title="Drag to move; double-click to center" className="nexus-dialog-grip flex items-center justify-between pb-2">
          <span className="text-sm font-semibold">
            Selected Drawings <span className="font-normal text-muted-foreground">· {drawings.length}</span>
          </span>
          <button
            type="button"
            onClick={closeDialog}
            aria-label="Close settings"
            className="p-1 rounded hover:bg-secondary text-muted-foreground"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mt-2 flex gap-1 overflow-x-auto border-b border-border" role="tablist" aria-label="Selected drawings sections">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => switchTab(t.id)}
              className={cn(
                "shrink-0 px-3 py-2 text-xs border-b-2 -mb-px",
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
          {tab === "style" && (
            <div className="space-y-3">
              {hasLine && (
                <>
                  <SettingsRow label="Line">
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        aria-label="Line color"
                        value={baseHex(lineSource!.color)}
                        onChange={(e) => patch((d) => (isLineCapable(d) ? { color: withOpacity(e.target.value, hexAlpha(d.color)) } : null))}
                        className="h-6 w-10 cursor-default bg-transparent border-0 p-0"
                      />
                      <OpacitySlider label="Line opacity" value={hexAlpha(lineSource!.color)} onChange={(o) => patch((d) => (isLineCapable(d) ? { color: withOpacity(d.color, o) } : null))} />
                    </div>
                  </SettingsRow>
                  <SettingsRow label="Width">
                    <WidthButtons tool={lineSource!.type} current={lineSource!.width ?? DEFAULT_DRAWING_STROKE} onPick={(width) => patch((d) => (isLineCapable(d) ? { width } : null))} />
                  </SettingsRow>
                  <SettingsRow label="Style">
                    <LineStyleButtons current={lineSource!.lineStyle ?? "solid"} onPick={(lineStyle) => patch((d) => (isLineCapable(d) ? { lineStyle } : null))} />
                  </SettingsRow>
                </>
              )}
              {hasLabel && (
                <ToggleRow
                  label="Price label"
                  checked={labelDrawings.every((d) => d.showPriceLabels ?? d.type === "position")}
                  onChange={(v) => patch((d) => (isPriceLabelCapable(d) ? { showPriceLabels: v } : null))}
                />
              )}
              {hasFill && fillSource && (
                <>
                  <ToggleRow
                    label="Background"
                    checked={drafts.filter((d) => isFillCapable(d) && !isProfile(d)).every((d) => (d.type === "rectangle" ? (d.showBackground ?? true) : (d.showBackground ?? false)))}
                    onChange={(v) => patch((d) => (isFillCapable(d) && !isProfile(d) ? { showBackground: v } : null))}
                  />
                  <SettingsRow label="Fill">
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        aria-label="Fill color"
                        value={baseHex(fillSource.fillColor ?? fillSource.color)}
                        onChange={(e) => patch((d) => (isFillCapable(d) && !isProfile(d) ? { fillColor: e.target.value } : null))}
                        className="h-6 w-10 cursor-default bg-transparent border-0 p-0"
                      />
                      <OpacitySlider label="Fill opacity" value={fillSource.fillOpacity ?? DEFAULT_FILL_OPACITY} onChange={(o) => patch((d) => (isFillCapable(d) && !isProfile(d) ? { fillOpacity: o } : null))} />
                    </div>
                  </SettingsRow>
                </>
              )}
              {hasFill && profileSource && (
                <>
                  <ColorRow label="Histogram box" value={profileSource.profileBoxColor ?? "#26c6da"} onChange={(profileBoxColor) => patch((d) => (isProfile(d) ? { profileBoxColor } : null))} />
                  <SettingsRow label="Histogram box opacity">
                    <OpacitySlider label="Histogram box opacity" value={profileSource.profileBoxOpacity ?? 0.05} onChange={(profileBoxOpacity) => patch((d) => (isProfile(d) ? { profileBoxOpacity } : null))} />
                  </SettingsRow>
                </>
              )}
              {hasText && (
                <SettingsRow label="Text">
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      aria-label="Text color"
                      value={baseHex(textSource!.type === "text" ? textSource!.color : (textSource!.textColor ?? textSource!.color))}
                      onChange={(e) => patch((d) => {
                        if (!isTextCapable(d)) return null;
                        const a = hexAlpha(d.textColor ?? d.color);
                        return d.type === "text" ? { color: withOpacity(e.target.value, a) } : { textColor: withOpacity(e.target.value, a) };
                      })}
                      className="h-6 w-10 cursor-default bg-transparent border-0 p-0"
                    />
                  </div>
                </SettingsRow>
              )}
              {!hasLine && !hasFill && !hasText && !hasLabel && (
                <p className="text-xs text-muted-foreground">No shared style controls for this selection.</p>
              )}
            </div>
          )}
          {tab === "displacement" && (
            <div className="space-y-3">
              <SettingsRow label="Displacement (price, bar)">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    aria-label="Displacement price"
                    placeholder="e.g. /2"
                    value={priceExpr}
                    onChange={(e) => setPriceExpr(e.target.value)}
                    className="w-28 rounded border border-border bg-secondary px-2 py-1 text-xs"
                  />
                  <input
                    type="text"
                    aria-label="Displacement bar"
                    placeholder="e.g. +1"
                    value={barExpr}
                    onChange={(e) => setBarExpr(e.target.value)}
                    className="w-28 rounded border border-border bg-secondary px-2 py-1 text-xs"
                  />
                </div>
              </SettingsRow>
              <p className="text-xs text-muted-foreground">
                Use special math signs to displace selected drawings: +, -, /, * for price and +, - for bar index.
              </p>
              {priceExpr && !parsedPrice && (
                <p className="text-xs text-[#f23645]">Price displacement is not valid — use +, -, * or / followed by a number (e.g. /2).</p>
              )}
              {barExpr && !parsedBar && (
                <p className="text-xs text-[#f23645]">Bar displacement is not valid — use + or - followed by a whole number (e.g. +1).</p>
              )}
              {(parsedPrice || parsedBar) && (
                <p className="text-xs text-muted-foreground">
                  Applies to all {drafts.length} selected drawings on Ok — the chart previews the shift now.
                </p>
              )}
            </div>
          )}
          {tab === "visibility" && drafts[0] && (
            <VisibilityTab
              drawing={drafts[0]}
              currentTf={currentTf}
              patch={(p) => {
                // Only visibility fields flow through here; stamp each
                // drawing's own createdTf when scoping to one timeframe.
                for (const k of Object.keys(p)) touchedRef.current.add(k);
                setDrafts((prev) =>
                  prev.map((d) => ({
                    ...d,
                    ...p,
                    ...(p.visibility === "tf" ? { createdTf: d.createdTf ?? currentTf } : {}),
                  })),
                );
              }}
            />
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
          <button
            type="button"
            onClick={closeDialog}
            className="px-3 py-1 rounded text-xs border border-border hover:bg-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={commit}
            className="nexus-drawing-apply px-4 py-1.5 rounded-md text-xs font-medium"
          >
            Ok
          </button>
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
  onToggleAlert?: () => void;
  onAddPriceAlert?: () => void;
  onRemove: () => void;
}

function MenuItem({
  icon: Icon,
  label,
  danger,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 px-3 py-1.5 text-xs hover:bg-secondary text-left",
        danger ? "text-[#f23645]" : "text-foreground",
        disabled && "cursor-not-allowed opacity-40 hover:bg-transparent",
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
  onAddPriceAlert,
  onRemove,
}: DrawingContextMenuProps) {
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
        {onAddPriceAlert && <MenuItem icon={Bell} label="Add price alert" onClick={act(onAddPriceAlert)} />}
        {drawing.alertEnabled && onToggleAlert && <MenuItem icon={Bell} label="Remove legacy drawing alert" onClick={act(onToggleAlert)} />}
        <div className="my-1 border-t border-border/60" />
        {/* A-032: a locked drawing cannot be deleted from the context
            menu either — disabled while locked (unlock first); the store
            guard in useChartDrawings is the backstop. */}
        <MenuItem icon={Trash2} label="Delete" danger disabled={drawing.locked} onClick={act(onRemove)} />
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
