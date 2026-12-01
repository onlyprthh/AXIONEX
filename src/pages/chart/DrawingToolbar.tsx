import { AlarmClockPlus, Ellipsis, LayoutTemplate, Lock, LockOpen, Settings } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { cn } from "../../lib/utils.ts";
import { DEFAULT_FILL_OPACITY, drawingWidthsFor, sharpDrawingWidth, type DrawingLine, type DrawingLineStyle } from "../trading/constants.ts";
import { ALERTABLE_TYPES, FILLABLE_TYPES, TEXT_COLORED_TYPES, capabilitiesFor, schemaDefaultsFor } from "../trading/drawing-settings-schema.ts";
import { getStyleDefaults, getTemplatesFor, saveTemplate } from "../trading/drawingStyles.ts";
import { TrashIcon } from "./icons.tsx";
import { notAvailable } from "./notAvailable.ts";
import { MenuItem, Popover } from "./ui.tsx";
import { ColorPicker } from "./ColorPicker.tsx";
import { baseHex, hexAlpha, withOpacity } from "./colors.ts";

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
 * grip · templates │ line colour · background colour · text colour · width ·
 * style │ settings · alert · lock · remove · more.
 *
 * Each property is one button that opens its own popup, as there.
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

export function DrawingToolbar({
  drawing,
  onUpdate,
  onClone,
  onRemove,
  onOpenSettings,
}: {
  drawing: DrawingLine;
  onUpdate: (d: DrawingLine) => void;
  onClone: () => void;
  onRemove: () => void;
  onOpenSettings: () => void;
}) {
  const [popup, setPopup] = useState<Popup>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const patch = (p: Partial<DrawingLine>) => onUpdate({ ...drawing, ...p });
  const toggle = (p: Exclude<Popup, null>) => setPopup((cur) => (cur === p ? null : p));
  const close = () => setPopup(null);
  const isText = drawing.type === "text";
  // Volume profiles have no line colour / width / style: the renderer
  // never reads color/width/lineStyle for them (dialog D4). Showing those
  // buttons would patch dead fields — hide them, as the dialog hides the
  // generic line controls. The background button stays: for profiles it
  // patches the histogram-box colour/opacity (TV's "Histogram Box").
  const isProfile = drawing.type === "frvp" || drawing.type === "avp";
  const width = sharpDrawingWidth(drawing.width,drawing.type);

  return (
    <div
      role="toolbar"
      aria-label="Drawing toolbar"
      // TradingView opens it at the chart's top-right, 11px down and 16px in.
      className="absolute z-20 flex h-[38px] items-center rounded-md border border-border bg-popover px-[3px] text-foreground shadow-[0_2px_8px_rgba(0,0,0,0.15)]"
      // Moved by right / top, not a transform: a transformed toolbar would be
      // the frame its fixed-position popups (the colour pickers) are placed in.
      style={{ right: 16 - offset.x, top: 11 + offset.y }}
    >
      <span
        title="Drag the toolbar; double-click to reset"
        className="flex h-[32px] w-[14px] cursor-grab items-center justify-center text-muted-foreground"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const raw = { x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y };
          // Clamp to the pane, like useDragOffset does for dialogs: the
          // toolbar is placed by right/top, so x in [16 - (paneW - barW),
          // 16] and y in [-11, paneH - barH - 11] keep it on screen.
          const bar = e.currentTarget.closest<HTMLElement>('[role="toolbar"]');
          const pane = bar?.offsetParent as HTMLElement | null;
          if (!bar || !pane) {
            setOffset(raw);
            return;
          }
          const minX = 16 - (pane.clientWidth - bar.offsetWidth);
          const maxX = 16;
          const minY = -11;
          const maxY = Math.max(minY, pane.clientHeight - bar.offsetHeight - 11);
          setOffset({
            x: minX <= maxX ? Math.max(minX, Math.min(maxX, raw.x)) : 0,
            y: Math.max(minY, Math.min(maxY, raw.y)),
          });
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => setOffset({ x: 0, y: 0 })}
      >
        <svg viewBox="0 0 6 16" className="h-4 w-1.5" fill="currentColor" aria-hidden="true">
          {[2, 6, 10, 14].flatMap((y) => [<circle key={`a${y}`} cx="1.5" cy={y} r="1" />, <circle key={`b${y}`} cx="4.5" cy={y} r="1" />])}
        </svg>
      </span>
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
      <Sep />

      {!isText && !isProfile && (
        <ColorButton
          title="Line tool colors"
          glyph={<PencilGlyph />}
          color={drawing.color}
          opacity={hexAlpha(drawing.color)}
          open={popup === "line"}
          onToggle={() => toggle("line")}
          onClose={close}
          onPick={(c) => patch({ color: withOpacity(c, hexAlpha(drawing.color)) })}
          onOpacity={(o) => patch({ color: withOpacity(drawing.color, o) })}
        />
      )}
      {TOOLBAR_FILL(drawing.type) && (
        <ColorButton
          title="Line tool background color"
          glyph={<BucketGlyph />}
          color={isProfile ? (drawing.profileBoxColor ?? "#37a6ef") : baseHex(drawing.fillColor ?? drawing.color)}
          opacity={isProfile ? (drawing.profileBoxOpacity ?? 0.06) : (drawing.fillOpacity ?? DEFAULT_FILL_OPACITY)}
          open={popup === "fill"}
          onToggle={() => toggle("fill")}
          onClose={close}
          onPick={(c) => patch(isProfile ? { profileBoxColor: c } : { fillColor: c })}
          onOpacity={(o) => patch(isProfile ? { profileBoxOpacity: o } : { fillOpacity: o })}
        />
      )}
      {(isText || TEXT_COLORED.has(drawing.type)) && (
        <ColorButton
          title="Text color"
          glyph={<span className="text-[15px] leading-none">T</span>}
          color={drawing.textColor ?? drawing.color}
          opacity={hexAlpha(drawing.textColor ?? drawing.color)}
          open={popup === "text"}
          onToggle={() => toggle("text")}
          onClose={close}
          onPick={(c) => {
            const a = hexAlpha(drawing.textColor ?? drawing.color);
            patch(isText ? { color: withOpacity(c, a) } : { textColor: withOpacity(c, a) });
          }}
          onOpacity={(o) => {
            const c = withOpacity(drawing.textColor ?? drawing.color, o);
            patch(isText ? { color: c } : { textColor: c });
          }}
        />
      )}
      {!isText && !isProfile && (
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
          {drawingWidthsFor(drawing.type).map((w) => (
            <MenuItem key={w} selected={w === width} onClick={() => { patch({ width: w }); close(); }}>
              <span className="flex items-center gap-3 pr-2">
                <span className="block w-[16px] rounded-full bg-current" style={{ height: w }} />
                {w}px
              </span>
            </MenuItem>
          ))}
        </Popover>
      )}
      {!isText && !isProfile && (
        <Popover
          open={popup === "style"}
          onClose={close}
          trigger={
            <Btn title="Style" active={popup === "style"} onClick={() => toggle("style")}>
              <StyleGlyph dash={STYLES.find((s) => s.style === (drawing.lineStyle ?? "solid"))?.dash} />
            </Btn>
          }
        >
          {STYLES.map((s) => (
            <MenuItem key={s.style} selected={(drawing.lineStyle ?? "solid") === s.style} onClick={() => { patch({ lineStyle: s.style }); close(); }}>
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
      <Btn
        title={ALERTABLE.has(drawing.type) ? (drawing.alertEnabled ? "Remove alert" : "Add alert") : "Add alert"}
        active={drawing.alertEnabled}
        onClick={() =>
          ALERTABLE.has(drawing.type) ? patch({ alertEnabled: !drawing.alertEnabled }) : notAvailable("Alerts on this drawing")
        }
      >
        <AlarmClockPlus className="h-[20px] w-[20px]" strokeWidth={1.25} />
      </Btn>
      <Btn title={drawing.locked ? "Unlock" : "Lock"} active={drawing.locked} onClick={() => patch({ locked: !drawing.locked })}>
        {drawing.locked ? <Lock className="h-[20px] w-[20px]" strokeWidth={1.25} /> : <LockOpen className="h-[20px] w-[20px]" strokeWidth={1.25} />}
      </Btn>
      <Btn title="Remove" onClick={onRemove}>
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
        <MenuItem hint={shortcutFor("Ctrl + D")} onClick={() => { onClone(); close(); }}>Clone</MenuItem>
        <MenuItem onClick={() => { close(); notAvailable("Copying drawings to other charts"); }}>Copy</MenuItem>
        <MenuItem onClick={() => { close(); notAvailable("Drawing visual order"); }}>Visual order</MenuItem>
        <MenuItem onClick={() => { close(); notAvailable("Drawing visibility on intervals"); }}>Visibility on intervals</MenuItem>
        <MenuItem onClick={() => { patch({ hidden: true }); close(); }}>Hide</MenuItem>
      </Popover>
    </div>
  );
}

function Btn({
  title,
  active,
  wide,
  onClick,
  children,
}: {
  title: string;
  active?: boolean;
  wide?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={cn(
        "flex h-[32px] items-center justify-center gap-1.5 rounded",
        wide ? "px-2" : "w-[32px]",
        active ? "bg-secondary" : "hover:bg-secondary",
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
