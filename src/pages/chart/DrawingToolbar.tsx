import { AlarmClockPlus, Ellipsis, GripVertical, LayoutTemplate, Lock, LockOpen, Settings } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { DEFAULT_FILL_OPACITY, drawingWidthsFor, sharpDrawingWidth, type DrawingLine, type DrawingLineStyle } from "../trading/constants.ts";
import { ALERTABLE_TYPES, FILLABLE_TYPES, TEXT_COLORED_TYPES, capabilitiesFor, schemaDefaultsFor } from "../trading/drawing-settings-schema.ts";
import { getStyleDefaults, getTemplatesFor, saveTemplate } from "../trading/drawingStyles.ts";
import { TrashIcon } from "./icons.tsx";
import { notAvailable } from "./notAvailable.ts";
import { MenuItem, Popover } from "./ui.tsx";
import { ColorPicker } from "./ColorPicker.tsx";
import { baseHex, hexAlpha, withOpacity } from "./colors.ts";
import { isFillCapable, isLineCapable, isProfile, isTextCapable } from "../trading/bulk-style.ts";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Converts a Windows-style shortcut ("Ctrl + D") to Mac glyphs ("⌘ D"). */
function macShortcut(shortcut: string): string {
  return shortcut
    .replace(/Alt/g, "⌥")
    .replace(/Ctrl/g, "⌘")
    .replace(/Shift/g, "⇧")
    .replace(/\s*\+\s*/g, " ");
}

function shortcutFor(shortcut: string): string {
  return IS_MAC ? macShortcut(shortcut) : shortcut;
}

/**
 * The floating toolbar over a selected drawing, in TradingView's order:
 * templates │ line colour · background colour · text colour · width ·
 * style │ settings · alert · lock · remove · more.
 *
 * Each property is one button that opens its own popup, as there.
 *
 * A-032: the toolbar is anchored above the selected drawing (see
 * anchorToolbarWithin) instead of jumping around with the cursor.
 * A-038: the owner can also drag it by the grip at its left end — a
 * dragged position is saved (onPositionChange) and wins over the anchor
 * from then on, across selection changes, remounts and reloads; only a
 * user who never dragged it gets the anchored default.
 */


const STYLES: { style: DrawingLineStyle; label: string; dash?: string }[] = [
  { style: "solid", label: "Line" },
  { style: "dashed", label: "Dashed line", dash: "5 4" },
  { style: "dotted", label: "Dotted line", dash: "1.5 3" },
];

// Capability sets come from the single TOOL_CAPABILITIES table
// (drawing-settings-schema.ts) — the dialog and toolbar no longer keep
// their own disagreeing FILLABLE / TEXT_COLORED lists. The toolbar's
// Templates button opens TradingView's template menu (Save as…,
// Apply defaults, saved templates for this tool).
const FILLABLE = FILLABLE_TYPES;
const ALERTABLE = ALERTABLE_TYPES;
/** Range tools expose their background in the toolbar too — their fill
 * lives in RangeSettings in the dialog, not FillControls, but the
 * toolbar button patches the same fillColor / fillOpacity. */
const TOOLBAR_FILL = (type: string): boolean => FILLABLE.has(type) || capabilitiesFor(type).toolbarFill;
/** Line tools that also carry a text label get a text-colour button, as on TradingView. */
const TEXT_COLORED = TEXT_COLORED_TYPES;

type Popup = "templates" | "line" | "fill" | "text" | "width" | "style" | "more" | null;

import { anchorToolbarWithin, clampToolbarPosition, TOOLBAR_HEIGHT_PX, type DrawingScreenBounds, type ToolbarPosition } from "./drawingToolbarAnchor.ts";

export function DrawingToolbar({
  drawing,
  drawings,
  anchorBounds,
  savedPosition,
  onPositionChange,
  onUpdate,
  onUpdateMany,
  onClone,
  onCloneMany,
  onRemove,
  onRemoveMany,
  onOpenSettings,
  onOpenVisibilitySettings,
}: {
  drawing: DrawingLine;
  /**
   * Multi-select: when 2+ drawings are given, every control fans out to
   * ALL of them at once (TradingView's marquee-selection toolbar). The
   * single `drawing` is then only the representative for the displayed
   * values. Single-selection behaviour is unchanged.
   */
  drawings?: DrawingLine[];
  /** Screen bbox of the selected drawing(s) in pane pixels, or null. */
  anchorBounds?: DrawingScreenBounds | null;
  /**
   * A-038: the owner's dragged position (pane pixels), or null when he
   * never dragged it. A saved position wins over the anchor — the bar
   * stays where he put it even when the selection changes.
   */
  savedPosition?: ToolbarPosition | null;
  /** A-038: called once per drag (on release) with the final position. */
  onPositionChange?: (pos: ToolbarPosition) => void;
  onUpdate: (d: DrawingLine) => void;
  onUpdateMany?: (ds: DrawingLine[]) => void;
  onClone: () => void;
  onCloneMany?: () => void;
  onRemove: () => void;
  onRemoveMany?: (ids: string[]) => void;
  onOpenSettings: () => void;
  /** Multi-select "Visibility on intervals" opens the dialog on that tab. */
  onOpenVisibilitySettings?: () => void;
}) {
  const [popup, setPopup] = useState<Popup>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  // A-038: the in-flight drag (pointer id + grab point + bar position at
  // grab time). While it is set the layout effect below must not
  // re-anchor the bar under the owner's hand.
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; startLeft: number; startTop: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const multi = (drawings?.length ?? 0) > 1;
  const targets = multi ? drawings! : [drawing];
  // Measure the bar once it is laid out and place it: a saved (dragged)
  // position wins over the anchor and is never re-anchored when the
  // selection moves; with no saved position, anchor it to the drawing
  // (re-anchor whenever the drawing's screen bounds move — pan / zoom /
  // resize / edit). Without measurements (jsdom) the top-right fallback
  // below stays in place.
  useLayoutEffect(() => {
    if (dragRef.current) return;
    const bar = barRef.current;
    const pane = bar?.offsetParent as HTMLElement | null;
    if (!bar || !pane || pane.clientWidth <= 0) return;
    const barWidth = bar.offsetWidth;
    const barHeight = bar.offsetHeight || TOOLBAR_HEIGHT_PX;
    const next = savedPosition
      ? clampToolbarPosition(savedPosition, pane.clientWidth, pane.clientHeight, barWidth, barHeight)
      : anchorToolbarWithin(anchorBounds ?? null, pane.clientWidth, pane.clientHeight, barWidth, barHeight);
    setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  }, [anchorBounds, savedPosition]);
  // A-038: drag the bar by its grip. The position follows the pointer
  // live, clamped inside the pane; the final position is committed once,
  // on release, so one drag is one saved position.
  const measurePane = () => {
    const bar = barRef.current;
    const pane = bar?.offsetParent as HTMLElement | null;
    if (!bar || !pane || pane.clientWidth <= 0) return null;
    return { pane, barWidth: bar.offsetWidth, barHeight: bar.offsetHeight || TOOLBAR_HEIGHT_PX };
  };
  const dragPosition = (e: React.PointerEvent, drag: { startX: number; startY: number; startLeft: number; startTop: number }) => {
    const m = measurePane();
    if (!m) return null;
    return clampToolbarPosition(
      { left: drag.startLeft + (e.clientX - drag.startX), top: drag.startTop + (e.clientY - drag.startY) },
      m.pane.clientWidth,
      m.pane.clientHeight,
      m.barWidth,
      m.barHeight,
    );
  };
  const onGripPointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (!pos) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, startLeft: pos.left, startTop: pos.top };
    setDragging(true);
  };
  const onGripPointerMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const next = dragPosition(e, drag);
    if (next) setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  };
  const endGripDrag = (e: React.PointerEvent<HTMLSpanElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    const next = dragPosition(e, drag);
    if (!next) return;
    setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
    // A drag that ends where it started is not a move — no write.
    if (next.left !== drag.startLeft || next.top !== drag.startTop) onPositionChange?.(next);
  };
  // A control applies only to the drawings that support it (a volume
  // profile has no line colour; a trendline has no fill) — the builder
  // returns null for the rest, so they are left untouched.
  const applyPatch = (build: (d: DrawingLine) => Partial<DrawingLine> | null) => {
    if (multi) {
      const next: DrawingLine[] = [];
      for (const d of targets) {
        const p = build(d);
        if (p) next.push({ ...d, ...p });
      }
      if (next.length) onUpdateMany?.(next);
      return;
    }
    const p = build(drawing);
    if (p) onUpdate({ ...drawing, ...p });
  };
  const patch = (p: Partial<DrawingLine>) => applyPatch(() => p);
  const toggle = (p: Exclude<Popup, null>) => setPopup((cur) => (cur === p ? null : p));
  const close = () => setPopup(null);
  const isText = drawing.type === "text";
  // Volume profiles have no line colour / width / style: the renderer
  // never reads color/width/lineStyle for them (dialog D4). Showing those
  // buttons would patch dead fields — hide them, as the dialog hides the
  // generic line controls. The background button stays: for profiles it
  // patches the histogram-box colour/opacity (TV's "Histogram Box").
  const isProfileDrawing = drawing.type === "frvp" || drawing.type === "avp";
  // Multi-select: a button shows when ANY selected drawing supports it,
  // and its preview value comes from the first one that does.
  const lineSource = targets.find(isLineCapable);
  const fillSource = targets.find(isFillCapable);
  const textSource = targets.find(isTextCapable);
  const showLine = !multi ? !isText && !isProfileDrawing : lineSource !== undefined;
  const showFill = !multi ? TOOLBAR_FILL(drawing.type) : fillSource !== undefined;
  const showText = !multi ? isText || TEXT_COLORED.has(drawing.type) : textSource !== undefined;
  const width = sharpDrawingWidth(
    (multi ? lineSource?.width : drawing.width) ?? drawing.width,
    (multi ? lineSource?.type : drawing.type) ?? drawing.type,
  );
  const allLocked = multi && targets.every((d) => d.locked);

  return (
    <div
      ref={barRef}
      role="toolbar"
      aria-label="Drawing toolbar"
      // A-032: anchored above the selected drawing (pos, measured in the
      // layout effect above); before the first measurement, TradingView's
      // top-right spot (11px down, 16px in). A-038: a saved dragged
      // position wins over the anchor. Positioned by left / top,
      // not a transform: a transformed toolbar would be the frame its
      // fixed-position popups (the colour pickers) are placed in.
      className="absolute z-20 flex h-[38px] select-none items-center rounded-md border border-border bg-popover px-[3px] text-foreground shadow-[0_2px_8px_rgba(0,0,0,0.15)]"
      style={pos ? { left: pos.left, top: pos.top } : { right: 16, top: 11 }}
    >
      {/* A-038: drag grip — grab here to move the bar anywhere in the
        pane; the position is saved on release and wins over the anchor. */}
      <span
        title="Drag to move toolbar"
        aria-label="Drag to move toolbar"
        className={cn(
          "flex h-[32px] w-[18px] shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground/70 hover:text-foreground",
          dragging && "cursor-grabbing text-foreground",
        )}
        onPointerDown={onGripPointerDown}
        onPointerMove={onGripPointerMove}
        onPointerUp={endGripDrag}
        onPointerCancel={endGripDrag}
      >
        <GripVertical className="h-4 w-4" aria-hidden="true" />
      </span>
      {/* Multi-select has no per-tool template (TradingView's selection
        toolbar shows none either) — templates stay single-selection. */}
      {!multi && (
      <Popover
        open={popup === "templates"}
        onClose={close}
        trigger={
          <Btn title="Templates" active={popup === "templates"} onClick={() => toggle("templates")}>
            <LayoutTemplate className="h-[20px] w-[20px]" strokeWidth={1.25} />
          </Btn>
        }
      >
        <MenuItem
          onClick={() => {
            const name = window.prompt("Template name")?.trim();
            if (name) saveTemplate(name, drawing);
            close();
          }}
        >
          Save as…
        </MenuItem>
        <MenuItem
          onClick={() => {
            // Defaults never wipe the text content.
            const { text: _text, ...defaults } = {
              ...schemaDefaultsFor(drawing.type),
              ...getStyleDefaults()[drawing.type],
            };
            patch(defaults as Partial<DrawingLine>);
            close();
          }}
        >
          Apply defaults
        </MenuItem>
        {getTemplatesFor(drawing.type, drawing.side).map((t) => (
          <MenuItem key={t.name} onClick={() => { patch(t.style); close(); }}>
            {t.name}
          </MenuItem>
        ))}
      </Popover>
      )}
      <Sep />

      {showLine && (
        <ColorButton
          title="Line tool colors"
          glyph={<PencilGlyph />}
          color={lineSource?.color ?? drawing.color}
          opacity={hexAlpha(lineSource?.color ?? drawing.color)}
          open={popup === "line"}
          onToggle={() => toggle("line")}
          onClose={close}
          onPick={(c) => applyPatch((d) => (isLineCapable(d) ? { color: withOpacity(c, hexAlpha(d.color)) } : null))}
          onOpacity={(o) => applyPatch((d) => (isLineCapable(d) ? { color: withOpacity(d.color, o) } : null))}
        />
      )}
      {showFill && (
        <ColorButton
          title="Line tool background color"
          glyph={<BucketGlyph />}
          color={fillSource ? (isProfile(fillSource) ? (fillSource.profileBoxColor ?? "#37a6ef") : baseHex(fillSource.fillColor ?? fillSource.color)) : baseHex(drawing.fillColor ?? drawing.color)}
          opacity={fillSource ? (isProfile(fillSource) ? (fillSource.profileBoxOpacity ?? 0.06) : (fillSource.fillOpacity ?? DEFAULT_FILL_OPACITY)) : (drawing.fillOpacity ?? DEFAULT_FILL_OPACITY)}
          open={popup === "fill"}
          onToggle={() => toggle("fill")}
          onClose={close}
          onPick={(c) => applyPatch((d) => {
            if (!isFillCapable(d)) return null;
            return isProfile(d) ? { profileBoxColor: c } : { fillColor: c };
          })}
          onOpacity={(o) => applyPatch((d) => {
            if (!isFillCapable(d)) return null;
            return isProfile(d) ? { profileBoxOpacity: o } : { fillOpacity: o };
          })}
        />
      )}
      {showText && (
        <ColorButton
          title="Text color"
          glyph={<span className="text-[15px] leading-none">T</span>}
          color={textSource?.textColor ?? textSource?.color ?? drawing.textColor ?? drawing.color}
          opacity={hexAlpha(textSource?.textColor ?? textSource?.color ?? drawing.textColor ?? drawing.color)}
          open={popup === "text"}
          onToggle={() => toggle("text")}
          onClose={close}
          onPick={(c) => applyPatch((d) => {
            if (!isTextCapable(d)) return null;
            const a = hexAlpha(d.textColor ?? d.color);
            return d.type === "text" ? { color: withOpacity(c, a) } : { textColor: withOpacity(c, a) };
          })}
          onOpacity={(o) => applyPatch((d) => {
            if (!isTextCapable(d)) return null;
            const c = withOpacity(d.textColor ?? d.color, o);
            return d.type === "text" ? { color: c } : { textColor: c };
          })}
        />
      )}
      {showLine && (
        <Popover
          open={popup === "width"}
          className="min-w-0"
          onClose={close}
          trigger={
            <Btn title="Line tool width" active={popup === "width"} onClick={() => toggle("width")} wide>
              <span className="block w-[14px] rounded-full bg-current" style={{ height: width }} />
              <span className="text-[13px]">{width}px</span>
            </Btn>
          }
        >
          {drawingWidthsFor(lineSource?.type ?? drawing.type).map((w) => (
            <MenuItem key={w} selected={w === width} onClick={() => { applyPatch((d) => (isLineCapable(d) ? { width: w } : null)); close(); }}>
              <span className="flex items-center gap-3 pr-2">
                <span className="block w-[16px] rounded-full bg-current" style={{ height: w }} />
                {w}px
              </span>
            </MenuItem>
          ))}
        </Popover>
      )}
      {showLine && (
        <Popover
          open={popup === "style"}
          onClose={close}
          trigger={
            <Btn title="Style" active={popup === "style"} onClick={() => toggle("style")}>
              <StyleGlyph dash={STYLES.find((s) => s.style === ((lineSource?.lineStyle ?? drawing.lineStyle) ?? "solid"))?.dash} />
            </Btn>
          }
        >
          {STYLES.map((s) => (
            <MenuItem key={s.style} selected={((lineSource?.lineStyle ?? drawing.lineStyle) ?? "solid") === s.style} onClick={() => { applyPatch((d) => (isLineCapable(d) ? { lineStyle: s.style } : null)); close(); }}>
              <span className="flex items-center gap-3">
                <StyleGlyph dash={s.dash} />
                {s.label}
              </span>
            </MenuItem>
          ))}
        </Popover>
      )}
      <Sep />

      <Btn title="Settings" onClick={onOpenSettings}>
        <Settings className="h-[20px] w-[20px]" strokeWidth={1.25} />
      </Btn>
      {/* Alerts are per-drawing; the multi-selection toolbar has none. */}
      {!multi && (
      <Btn
        title={ALERTABLE.has(drawing.type) ? (drawing.alertEnabled ? "Remove alert" : "Add alert") : "Add alert"}
        active={drawing.alertEnabled}
        onClick={() =>
          ALERTABLE.has(drawing.type) ? patch({ alertEnabled: !drawing.alertEnabled }) : notAvailable("Alerts on this drawing")
        }
      >
        <AlarmClockPlus className="h-[20px] w-[20px]" strokeWidth={1.25} />
      </Btn>
      )}
      <Btn
        title={multi ? (allLocked ? "Unlock all" : "Lock all") : (drawing.locked ? "Unlock" : "Lock")}
        active={multi ? allLocked : drawing.locked}
        onClick={() => applyPatch(() => ({ locked: multi ? !allLocked : !drawing.locked }))}
      >
        {(multi ? allLocked : drawing.locked) ? <Lock className="h-[20px] w-[20px]" strokeWidth={1.25} /> : <LockOpen className="h-[20px] w-[20px]" strokeWidth={1.25} />}
      </Btn>
      {/* A-032: a locked drawing cannot be deleted — the button is
          disabled when every target is locked, and a mixed multi-select
          removes only its unlocked drawings (the store guard in
          useChartDrawings is the backstop for any other caller). The lock
          toggle itself keeps working, so the drawing stays unlockable. */}
      <Btn
        title={multi ? "Remove selected" : "Remove"}
        disabled={multi ? allLocked : drawing.locked}
        onClick={() => {
          if (multi) onRemoveMany?.(targets.filter((d) => !d.locked).map((d) => d.id));
          else onRemove();
        }}
      >
        <TrashIcon className="h-[24px] w-[24px]" />
      </Btn>
      <Popover
        open={popup === "more"}
        onClose={close}
        align="right"
        trigger={
          <Btn title="More" active={popup === "more"} onClick={() => toggle("more")}>
            <Ellipsis className="h-[20px] w-[20px]" strokeWidth={1.25} />
          </Btn>
        }
      >
        <MenuItem hint={shortcutFor("Ctrl + D")} onClick={() => { if (multi) onCloneMany?.(); else onClone(); close(); }}>{multi ? "Clone selected" : "Clone"}</MenuItem>
        <MenuItem onClick={() => { close(); notAvailable("Copying drawings to other charts"); }}>Copy</MenuItem>
        <MenuItem onClick={() => { close(); notAvailable("Drawing visual order"); }}>Visual order</MenuItem>
        <MenuItem onClick={() => {
          close();
          if (multi) {
            // Multi-select: open the Selected Drawings dialog on Visibility.
            if (onOpenVisibilitySettings) onOpenVisibilitySettings();
            else onOpenSettings();
          } else {
            notAvailable("Drawing visibility on intervals");
          }
        }}>Visibility on intervals</MenuItem>
        <MenuItem onClick={() => { applyPatch(() => ({ hidden: true })); close(); }}>{multi ? "Hide selected" : "Hide"}</MenuItem>
      </Popover>
    </div>
  );
}

function Btn({
  title,
  active,
  wide,
  disabled,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  wide?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-[32px] items-center justify-center gap-1.5 rounded",
        wide ? "px-2" : "w-[32px]",
        active ? "bg-secondary" : "hover:bg-secondary",
        disabled && "cursor-not-allowed opacity-40 hover:bg-transparent",
      )}
    >
      {children}
    </button>
  );
}

function Sep() {
  return <span aria-hidden="true" className="mx-[3px] h-[22px] w-px bg-border" />;
}

function ColorButton({
  title,
  glyph,
  color,
  opacity,
  open,
  onToggle,
  onClose,
  onPick,
  onOpacity,
}: {
  title: string;
  glyph: ReactNode;
  color: string;
  opacity: number;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onPick: (c: string) => void;
  onOpacity: (o: number) => void;
}) {
  return (
    <Popover
      open={open}
      onClose={onClose}
      className="min-w-0 py-0"
      trigger={
        <Btn title={title} active={open} onClick={onToggle}>
          <span className="flex flex-col items-center">
            {glyph}
            <span className="mt-[2px] h-[3px] w-[18px] rounded-sm" style={{ background: withOpacity(color, opacity) }} />
          </span>
        </Btn>
      }
    >
      <ColorPicker color={baseHex(color)} opacity={opacity} onColorChange={onPick} onOpacityChange={onOpacity} onClose={onClose} />
    </Popover>
  );
}

function PencilGlyph() {
  return (
    <svg viewBox="0 0 20 16" className="h-[15px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      <path d="M4 14l1-4 8.5-8.5 3 3L8 13z M11.8 3.2l3 3" />
    </svg>
  );
}

function BucketGlyph() {
  return (
    <svg viewBox="0 0 20 16" className="h-[15px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.1" aria-hidden="true">
      <path d="M3 8l6-6 6 6-6 6z M9 2V0.5 M16.5 10.5c0 1.2-.7 2-1.5 2s-1.5-.8-1.5-2 1.5-3 1.5-3 1.5 1.8 1.5 3z" />
    </svg>
  );
}

function StyleGlyph({ dash }: { dash?: string }) {
  return (
    <svg viewBox="0 0 22 4" className="h-[4px] w-[22px]" aria-hidden="true">
      <line x1="1" y1="2" x2="21" y2="2" stroke="currentColor" strokeWidth="1.5" strokeDasharray={dash} strokeLinecap="round" />
    </svg>
  );
}
