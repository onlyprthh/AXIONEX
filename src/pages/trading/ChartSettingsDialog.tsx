import {
  ArrowLeftRight,
  Bell,
  CalendarDays,
  CandlestickChart,
  ChevronDown,
  Layers3,
  List,
  Paintbrush,
  Plus,
  SeparatorVertical,
  X,
} from "lucide-react";
import { createPortal } from "react-dom";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  CHART_NUMBER_LIMITS,
  DATE_FORMAT_OPTIONS,
  DEFAULT_CHART_PREFS,
  isValidPrecision,
  type ChartPreferences,
  updateChartPreferences,
  previewChartPreferences,
  clearChartPreferencesPreview,
} from "../../hooks/useChartPreferences.ts";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefJson,
  writeSyncedPref,
} from "../../lib/syncedPrefs.ts";
import { cn } from "../../lib/utils.ts";
import { baseHex, hexAlpha, withOpacity } from "../chart/colors.ts";
import { CHART_COLORS } from "./constants.ts";
import { THEME_COLOR_PRESETS, resolveThemeColorPreset } from "../../lib/theme-tokens.ts";
import {
  isPersistenceActive,
  loadDialogPresets,
  removeDialogPreset,
  saveDialogPreset,
  type DialogPresetMap,
} from "../../services/persistence.ts";

/**
 * Settings — from-scratch rebuild as TradingView's Settings dialog.
 *
 * Built from the live TradingView site (checked 25 Nov 2026) and Prtha's
 * screenshots of all 7 tabs. One single flat colour, semi-transparent:
 * the chart shows faintly through the panel. White checkboxes with black
 * checks, custom dropdown lists (selected = white pill), a real colour
 * picker (10×8 grid, recent colours, opacity, custom-colour panel with
 * saturation square + hue strip, thickness/line-style for line pickers),
 * label/line checkbox menus, and a Template menu that opens upward.
 *
 * Behaviour, verified live: every change applies to the chart immediately
 * while the dialog is open; Cancel reverts everything; Ok keeps it. The
 * colour picker stays open after a pick; Escape closes the topmost popup.
 */
export interface ChartSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  prefs: ChartPreferences;
  isDark: boolean;
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
  onOpenNewsConfig: () => void;
  hasAccount: boolean;
  /** Record one Settings change (one dialog Ok) as an undo step. */
  onRecordPrefsChange?: (before: Partial<ChartPreferences>, after: Partial<ChartPreferences>) => void;
  /** Section to open on (the time-scale gear opens at "scales"). */
  initialSection?: ChartSettingsSection;
}

const SECTIONS = [
  { id: "symbol", label: "Symbol", Icon: CandlestickChart },
  { id: "status", label: "Status line", Icon: List },
  { id: "scales", label: "Scales and lines", Icon: Layers3 },
  { id: "canvas", label: "Canvas", Icon: Paintbrush },
  { id: "trading", label: "Trading", Icon: ArrowLeftRight },
  { id: "alerts", label: "Alerts", Icon: Bell },
  { id: "events", label: "Events", Icon: CalendarDays },
  { id: "session-breaks", label: "Session breaks", Icon: SeparatorVertical },
] as const;
type Section = (typeof SECTIONS)[number]["id"];
export type ChartSettingsSection = Section;
type BooleanPreference = { [K in keyof ChartPreferences]: ChartPreferences[K] extends boolean ? K : never }[keyof ChartPreferences];
type Patch = Partial<ChartPreferences>;
type SettingsFields = { prefs: ChartPreferences; set: (patch: Patch) => void; setLocal: (patch: Patch) => void };

const rowClass = "nexus-settings-row grid min-h-[var(--settings-row-height)] grid-cols-[minmax(150px,1fr)_minmax(0,1.1fr)] items-center gap-x-4 gap-y-2 px-2";
const labelClass = "text-[14px] text-[var(--settings-ink)]";
const fieldClass = "nexus-settings-field h-9 w-[240px] max-w-full truncate rounded-[var(--settings-radius)] border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2.5 text-[14px] text-[var(--settings-ink)] disabled:opacity-50";

// ── Option lists (TradingView's own lists, verified live) ──────────────────
type Option = { value: string; label: string };
const opt = (value: string, label = value): Option => ({ value, label });

const PRECISION_OPTIONS: Option[] = [
  opt("", "Default"),
  opt("integer", "Integer"),
  ...Array.from({ length: 16 }, (_, i) => opt(String(i))),
];

// Settings > Symbol, LINE section (live on real TradingView): which OHLC
// field the line follows, and Solid vs Gradient (a gradient fills the area
// under the line). The line itself has no dashed/dotted option.
const LINE_PRICE_SOURCE_OPTIONS: Option[] = ["Open", "High", "Low", "Close"].map((v) => opt(v));
const LINE_STYLE_DROPDOWN_OPTIONS: Option[] = [opt("Solid"), opt("Gradient")];

const TIMEZONE_OPTIONS: Option[] = [
  opt("UTC", "(UTC) UTC"),
  opt("exchange", "Exchange"),
  opt("Pacific/Midway", "(UTC-11:00) Midway"),
  opt("Pacific/Honolulu", "(UTC-10:00) Hawaii"),
  opt("Pacific/Marquesas", "(UTC-9:30) Marquesas"),
  opt("America/Anchorage", "(UTC-9:00) Alaska"),
  opt("America/Los_Angeles", "(UTC-8:00) Los Angeles"),
  opt("America/Denver", "(UTC-7:00) Denver"),
  opt("America/Chicago", "(UTC-6:00) Chicago"),
  opt("America/New_York", "(UTC-5:00) New York"),
  opt("America/Caracas", "(UTC-4:30) Caracas"),
  opt("America/Santiago", "(UTC-4:00) Santiago"),
  opt("America/St_Johns", "(UTC-3:30) Newfoundland"),
  opt("America/Sao_Paulo", "(UTC-3:00) São Paulo"),
  opt("Atlantic/South_Georgia", "(UTC-2:00) South Georgia"),
  opt("Atlantic/Azores", "(UTC-1:00) Azores"),
  opt("Europe/London", "(UTC) London"),
  opt("Europe/Berlin", "(UTC+1:00) Berlin"),
  opt("Europe/Athens", "(UTC+2:00) Athens"),
  opt("Europe/Moscow", "(UTC+3:00) Moscow"),
  opt("Asia/Tehran", "(UTC+3:30) Tehran"),
  opt("Asia/Dubai", "(UTC+4:00) Dubai"),
  opt("Asia/Kabul", "(UTC+4:30) Kabul"),
  opt("Asia/Karachi", "(UTC+5:00) Karachi"),
  opt("Asia/Kolkata", "(UTC+5:30) Kolkata"),
  opt("Asia/Kathmandu", "(UTC+5:45) Kathmandu"),
  opt("Asia/Almaty", "(UTC+6:00) Almaty"),
  opt("Asia/Yangon", "(UTC+6:30) Yangon"),
  opt("Asia/Bangkok", "(UTC+7:00) Bangkok"),
  opt("Asia/Singapore", "(UTC+8:00) Singapore"),
  opt("Australia/Eucla", "(UTC+8:45) Eucla"),
  opt("Asia/Tokyo", "(UTC+9:00) Tokyo"),
  opt("Australia/Adelaide", "(UTC+9:30) Adelaide"),
  opt("Australia/Sydney", "(UTC+10:00) Sydney"),
  opt("Australia/Lord_Howe", "(UTC+10:30) Lord Howe"),
  opt("Asia/Vladivostok", "(UTC+11:00) Vladivostok"),
  opt("Pacific/Auckland", "(UTC+12:00) Auckland"),
  opt("Pacific/Chatham", "(UTC+12:45) Chatham"),
  opt("Pacific/Apia", "(UTC+13:00) Apia"),
  opt("Pacific/Kiritimati", "(UTC+14:00) Kiritimati"),
];

const TITLE_MODE_OPTIONS = ["Name", "Symbol", "Symbol and name"];
const BACKGROUND_STYLE_OPTIONS = ["Solid", "Gradient"];
const SCALES_PLACEMENT_OPTIONS = ["Auto", "Stack on the left", "Stack on the right"];
const SCALE_FONT_SIZE_OPTIONS = ["8", "10", "11", "12", "14", "16", "18", "20", "22", "24", "28", "32", "40"];
const TIME_HOURS_FORMAT_OPTIONS = ["24-hours", "12-hours"];
const LINE_WIDTH_OPTIONS = ["1", "2", "3", "4"];
const LINE_STYLE_OPTIONS: { value: string; label: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
  { value: "dotted", label: "Dotted" },
];

// ── Colour helpers ──────────────────────────────────────────────────────────
function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number) => ln - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = (x: number) => Math.round(x * 255).toString(16).padStart(2, "0");
  return `#${to(f(0))}${to(f(8))}${to(f(4))}`;
}

/** TradingView's colour grid: 10 columns × 8 rows = 80 swatches. */
const PICKER_HUES = [0, 24, 43, 60, 80, 120, 160, 190, 220, 265];
const PICKER_PALETTE: string[] = [
  "#ffffff", "#e5e5e5", "#cccccc", "#b3b3b3", "#999999", "#787b86", "#595959", "#363a45", "#1e222d", "#000000",
  ...PICKER_HUES.map((h) => hslToHex(h, 100, 50)),
  ...PICKER_HUES.map((h) => hslToHex(h, 70, 85)),
  ...PICKER_HUES.map((h) => hslToHex(h, 70, 72)),
  ...PICKER_HUES.map((h) => hslToHex(h, 65, 60)),
  ...PICKER_HUES.map((h) => hslToHex(h, 60, 45)),
  ...PICKER_HUES.map((h) => hslToHex(h, 55, 30)),
  ...PICKER_HUES.map((h) => hslToHex(h, 50, 16)),
];

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = baseHex(hex).slice(1);
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

function rgbToHex(r: number, g: number, b: number): string {
  const to = (x: number) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`;
}

function hexToHsv(hex: string): { h: number; s: number; v: number } {
  const { r, g, b } = hexToRgb(hex);
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
    else if (max === gn) h = ((bn - rn) / d + 2) * 60;
    else h = ((rn - gn) / d + 4) * 60;
  }
  return { h, s: s * 100, v: max * 100 };
}

function hsvToHex(h: number, s: number, v: number): string {
  const sn = s / 100;
  const vn = v / 100;
  const c = vn * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = vn - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

const CHECKER = "conic-gradient(var(--settings-checker-a) 25%, var(--settings-checker-b) 0 50%, var(--settings-checker-a) 0 75%, var(--settings-checker-b) 0)";
/** Darker checker pair (tokens) for the grid-line button: the 20%-opacity
 * dark line reads as a checkerboard rather than an empty box. */
const GRID_CHECKER = "conic-gradient(var(--settings-checker-c) 25%, var(--settings-checker-d) 0 50%, var(--settings-checker-c) 0 75%, var(--settings-checker-d) 0)";

const RECENT_COLORS_KEY = "opencharts_recent_colors";
function readRecentColors(): string[] {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const raw: unknown = readSyncedPrefJson("recentColors", RECENT_COLORS_KEY, null);
  return Array.isArray(raw) ? (raw as string[]).filter((c) => typeof c === "string").slice(0, 10) : [];
}
function addRecentColor(color: string): string[] {
  const next = [color, ...readRecentColors().filter((c) => c.toLowerCase() !== color.toLowerCase())].slice(0, 10);
  safeStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next));
  writeSyncedPref("recentColors", JSON.stringify(next));
  return next;
}
/** Right-click → "Remove color" on a recent swatch: drops it from the row only. */
function removeRecentColor(color: string): string[] {
  const next = readRecentColors().filter((c) => c.toLowerCase() !== color.toLowerCase());
  safeStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next));
  writeSyncedPref("recentColors", JSON.stringify(next));
  return next;
}

// ── Popup infrastructure ────────────────────────────────────────────────────
interface PopupApi {
  register: (id: string, close: () => void) => void;
  unregister: (id: string) => void;
  hasOpen: () => boolean;
}
const PopupContext = createContext<PopupApi | null>(null);

/**
 * A floating panel portaled to document.body, positioned from its anchor's
 * rect (below the anchor, flipped above when it would overflow). Owns its
 * outside-click and Escape handling; the dialog's dismiss logic ignores
 * clicks inside [data-tv-popup] and lets the topmost popup take Escape.
 */
function Popup({ id, anchorRef, onClose, onEscape, width, preferAbove, children }: {
  id: string;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  /**
   * When given, Escape is delegated to the content instead of closing the
   * popup — the colour picker uses it so Escape APPLIES a staged custom
   * edit (as on real TradingView) rather than discarding it.
   */
  onEscape?: () => void;
  width: number;
  preferAbove?: boolean;
  children: ReactNode;
}) {
  const host = useContext(PopupContext);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: -10000, left: 0 });

  useEffect(() => {
    host?.register(id, onClose);
    return () => host?.unregister(id);
  }, [host, id, onClose]);

  useLayoutEffect(() => {
    const el = ref.current;
    const anchorEl = anchorRef.current;
    if (!el || !anchorEl) return;
    const position = () => {
      const r = anchorEl.getBoundingClientRect();
      const h = el.offsetHeight;
      const actualWidth = Math.min(width, window.innerWidth - 16);
      let top = preferAbove ? r.top - h - 6 : r.bottom + 6;
      if (top + h > window.innerHeight - 8) top = r.top - h - 6;
      top = Math.max(8, Math.min(window.innerHeight - h - 8, top));
      const left = Math.max(8, Math.min(window.innerWidth - actualWidth - 8, r.left));
      setPos(previous => previous.top === top && previous.left === left ? previous : { top, left });
    };
    position();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
    observer?.observe(el);
    observer?.observe(anchorEl);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [anchorRef, width, preferAbove]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t)) return;
      if (anchorRef.current?.contains(t)) return;
      onClose();
    };
    // Capture phase: runs before the dialog's bubble-phase Escape handler,
    // and stopPropagation keeps the dialog from closing too.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        // A content Escape handler (the colour picker's staged editor) takes
        // over; otherwise Escape just closes the popup.
        if (onEscape) onEscape();
        else onClose();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchorRef, onClose, onEscape]);

  // The app scopes every Tailwind utility under `.opencharts` (Tailwind
  // `important: ".opencharts"`), so a portal straight to document.body would
  // lose all utilities. Wrap the popup in an `.opencharts` scope div so the
  // fixed positioning and the grid/flex classes inside all apply, while the
  // popup itself stays a direct body child (viewport-relative `fixed`).
  return createPortal(
    <div className="opencharts nexus-settings-portal" data-theme={document.documentElement.classList.contains("light") ? "light" : "dark"}>
      <div
        ref={ref}
        data-tv-popup
        className="tv-settings-v4 fixed z-[120]"
        style={{
          top: pos.top,
          left: pos.left,
          width,
          maxWidth: "calc(100vw - 16px)",
          maxHeight: "calc(100dvh - 16px)",
          overflowY: "auto",
          visibility: pos.top < -1000 ? "hidden" : "visible",
          background: "var(--settings-surface)",
          backdropFilter: "none",
          WebkitBackdropFilter: "none",
          borderRadius: "var(--settings-radius)",
          border: "1px solid var(--settings-edge)",
          boxShadow: "var(--shadow-popover)",
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ── Basic controls ──────────────────────────────────────────────────────────
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="nexus-settings-group space-y-2">
      <h4 className="nexus-settings-group-title text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--settings-muted)]">{title}</h4>
      <div>{children}</div>
    </section>
  );
}

function Check({ label, checked, disabled, onChange }: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className={cn("inline-flex items-center gap-2.5 text-[14px] text-[var(--settings-ink)]", disabled && "opacity-50")}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="tv-check"
      />
      {label}
    </label>
  );
}

function Toggle({ label, pref, prefs, set, disabled }: SettingsFields & {
  label: string;
  pref: BooleanPreference;
  disabled?: boolean;
}) {
  return (
    <div className={rowClass}>
      <div className="col-span-2">
        <Check label={label} checked={prefs[pref]} disabled={disabled} onChange={(checked) => set({ [pref]: checked })} />
      </div>
    </div>
  );
}

/** Thin TradingView slider: blue fill for the status-line Background slider, plain grey elsewhere. */
function Slider({ label, value, onChange, disabled, blue }: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  blue?: boolean;
}) {
  return (
    <input
      type="range"
      aria-label={label}
      min={0}
      max={100}
      step={1}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
      className="tv-slider"
      style={blue ? { background: `linear-gradient(to right, var(--settings-accent) 0%, var(--settings-accent) ${value}%, var(--settings-field) ${value}%, var(--settings-field) 100%)` } : undefined}
    />
  );
}

// ── Custom dropdown (combobox list) ─────────────────────────────────────────
function Dropdown({ label, value, options, onChange, disabled }: {
  label: string;
  value: string;
  options: readonly Option[] | readonly string[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const opts = useMemo(
    () => options.map((o) => (typeof o === "string" ? { value: o, label: o } : o)),
    [options],
  );
  const current = opts.find((o) => o.value === value);
  const display = current ? current.label : value;
  return (
    <div className={rowClass}>
      <span className={labelClass}>{label}</span>
      <button
        ref={btnRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={cn(fieldClass, "flex items-center justify-between gap-2")}
      >
        <span className="truncate">{display}</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-[var(--settings-muted)] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <Popup id={id} anchorRef={btnRef} onClose={() => setOpen(false)} width={290}>
          <div role="listbox" className="max-h-[300px] overflow-y-auto p-1">
            {opts.map((o) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={o.value === value}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex h-9 w-full items-center rounded-[var(--settings-radius)] px-3 text-left text-[14px]",
                  o.value === value ? "bg-[var(--settings-active)] font-medium text-[var(--settings-ink)]" : "text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]",
                )}
              >
                <span className="truncate">{o.label}</span>
              </button>
            ))}
          </div>
        </Popup>
      )}
    </div>
  );
}

/** A field whose button opens a listbox of options (same look as Dropdown). */
function DropdownField({ label, value, options, onChange, disabled, narrow }: {
  label: string;
  value: string;
  options: readonly Option[] | readonly string[];
  onChange: (value: string) => void;
  disabled?: boolean;
  narrow?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const opts = useMemo(
    () => options.map((o) => (typeof o === "string" ? { value: o, label: o } : o)),
    [options],
  );
  const current = opts.find((o) => o.value === value);
  const display = current ? current.label : value;
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={cn(fieldClass, "flex items-center justify-between gap-2", narrow && "w-32")}
      >
        <span className="truncate">{display}</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-[var(--settings-muted)] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <Popup id={id} anchorRef={btnRef} onClose={() => setOpen(false)} width={narrow ? 128 : 290}>
          <div role="listbox" className="max-h-[300px] overflow-y-auto p-1">
            {opts.map((o) => (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={o.value === value}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className={cn(
                  "flex h-9 w-full items-center rounded-[var(--settings-radius)] px-3 text-left text-[14px]",
                  o.value === value ? "bg-[var(--settings-active)] font-medium text-[var(--settings-ink)]" : "text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]",
                )}
              >
                <span className="truncate">{o.label}</span>
              </button>
            ))}
          </div>
        </Popup>
      )}
    </>
  );
}

// ── Label/line checkbox menu ────────────────────────────────────────────────
/**
 * TradingView's price-label field: the button shows a live summary of the
 * ticked boxes ("Value, line", "Ticker, Interval", "Hidden" when none).
 * The menu stays open until Escape or an outside click.
 */
function CheckMenu({ label, value, options, onChange, disabled }: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const byLower = useMemo(() => new Map(options.map((o) => [o.value.toLowerCase(), o.value])), [options]);
  const checked = useMemo(() => {
    if (value === "Hidden") return new Set<string>();
    return new Set(
      value
        .split(",")
        .map((s) => byLower.get(s.trim().toLowerCase()))
        .filter((v): v is string => !!v),
    );
  }, [value, byLower]);
  const summary = checked.size === 0 ? "Hidden" : options.filter((o) => checked.has(o.value)).map((o) => o.value).join(", ");
  const toggle = (optValue: string) => {
    const next = new Set(checked);
    if (next.has(optValue)) next.delete(optValue);
    else next.add(optValue);
    onChange(next.size === 0 ? "Hidden" : options.filter((o) => next.has(o.value)).map((o) => o.value).join(", "));
  };
  return (
    <>
      <button
        ref={btnRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={cn(fieldClass, "flex items-center justify-between gap-2")}
      >
        <span className="truncate">{summary}</span>
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-[var(--settings-muted)] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <Popup id={id} anchorRef={btnRef} onClose={() => setOpen(false)} width={220}>
          <div className="p-1.5" role="menu">
            {options.map((o) => (
              <label
                key={o.value}
                className="flex h-8 cursor-pointer items-center gap-3 rounded-[var(--settings-radius)] px-2 text-[14px] text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]"
              >
                <input type="checkbox" checked={checked.has(o.value)} onChange={() => toggle(o.value)} className="tv-check" />
                {o.label}
              </label>
            ))}
          </div>
        </Popup>
      )}
    </>
  );
}

// ── Colour picker ───────────────────────────────────────────────────────────
/**
 * Picker variants: "fill" (palette + opacity), "line" (palette + opacity +
 * thickness + line style), "linethick" (palette + opacity + thickness, NO
 * line style — the LINE section's colour/width button; its Solid/Gradient
 * choice is a separate combobox), "gridline" (palette + opacity + line
 * style, NO thickness — real TradingView's grid-line picker has none),
 * "background" (palette only, no opacity — the Canvas Background picker
 * has none).
 */
type PickerVariant = "fill" | "line" | "linethick" | "gridline" | "background";
interface LineSpec {
  width: string;
  style: string;
}

/** Exported for the A-043 regression tests (colour-picker-a043.test.tsx). */
export function ColorPicker({ id, anchorRef, color, fallback, variant, line, onPick, onLineChange, onClose }: {
  id: string;
  anchorRef: RefObject<HTMLElement | null>;
  color: string;
  fallback: string;
  variant: PickerVariant;
  line?: LineSpec;
  onPick: (color: string) => void;
  onLineChange?: (line: LineSpec) => void;
  onClose: () => void;
}) {
  const [hex, setHex] = useState(() => baseHex(color || fallback));
  const [opacity, setOpacity] = useState(() => Math.round(hexAlpha(color || fallback) * 100));
  const [customOpen, setCustomOpen] = useState(false);
  const [hsv, setHsv] = useState(() => hexToHsv(baseHex(color || fallback)));
  const [recent, setRecent] = useState<string[]>(readRecentColors);
  // Right-click "Remove color" menu over a recent swatch: { color, x, y }.
  const [removeMenu, setRemoveMenu] = useState<{ color: string; x: number; y: number } | null>(null);
  const hexInputRef = useRef<HTMLInputElement>(null);
  // The hex field takes focus when the editor opens, so a paste lands in it.
  useEffect(() => {
    if (customOpen) {
      hexInputRef.current?.focus();
      hexInputRef.current?.select();
    }
  }, [customOpen]);
  // The remove menu closes on an outside click or Escape (Escape closes
  // just the menu, not the picker — the handler stops propagation).
  useEffect(() => {
    if (!removeMenu) return;
    const onDown = (e: PointerEvent) => {
      const menu = document.querySelector("[data-recent-remove-menu]");
      if (menu && !menu.contains(e.target as Node)) setRemoveMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setRemoveMenu(null);
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [removeMenu]);
  // A cloud restore on a fresh browser lands after this picker first read
  // the recent colours — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const next = readRecentColors();
      setRecent((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);

  const apply = (nextHex: string, nextOpacity: number, remember = false) => {
    // A 3-digit hex ("#abc") expands here, at the commit point — not in
    // onHexInput, where typing a 6-digit hex passes through the 3-digit
    // state mid-keystroke and would be corrupted to "#aabbcc" too early.
    const expanded = /^#[0-9a-f]{3}$/i.test(nextHex)
      ? `#${nextHex[1]}${nextHex[1]}${nextHex[2]}${nextHex[2]}${nextHex[3]}${nextHex[3]}`
      : nextHex;
    const value = withOpacity(expanded, nextOpacity / 100);
    onPick(value);
    if (remember) setRecent(addRecentColor(value));
  };
  const pickGrid = (c: string) => {
    setHex(c);
    setHsv(hexToHsv(c));
    apply(c, opacity, true);
  };
  const changeOpacity = (v: number) => {
    setOpacity(v);
    apply(hex, v);
  };
  /**
   * The custom editor is STAGED, as on real TradingView: dragging the
   * gradient/hue or typing/pasting hex updates only the preview/gradient/
   * hue — the control's colour changes only on "Add" (which also adds the
   * colour to the recent row) or on Escape (which applies WITHOUT adding
   * it to recent; on TV Escape applies the edit, it does not discard it).
   */
  const updateSv = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const s = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
    const v = Math.max(0, Math.min(100, 100 - ((e.clientY - r.top) / r.height) * 100));
    const next = { ...hsv, s, v };
    setHsv(next);
    setHex(hsvToHex(next.h, next.s, next.v));
  };
  const updateHue = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const h = Math.max(0, Math.min(359, ((e.clientY - r.top) / r.height) * 360));
    const next = { ...hsv, h };
    setHsv(next);
    setHex(hsvToHex(next.h, next.s, next.v));
  };
  const onHexInput = (raw: string) => {
    let v = raw.trim();
    // Normalise to a single leading "#": clearing the field leaves "#"
    // (the empty case below), so typing another "#" would otherwise double
    // it to "##123456" and the 6-hex check would never pass. The 3-digit
    // expansion deliberately does NOT happen here — typing a 6-digit hex
    // passes through the 3-digit state ("#123") mid-keystroke, and expanding
    // there would corrupt it to "#112233"; it happens in `apply` instead.
    v = `#${v.replace(/^#+/, "")}`;
    setHex(v);
    if (/^#[0-9a-f]{6}$/i.test(v)) setHsv(hexToHsv(v.toLowerCase()));
  };
  // A paste replaces the whole field (TV strips a leading "#"); without
  // this, pasting into a non-empty field appends and the 6-hex check fails.
  const onHexPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    onHexInput(e.clipboardData.getData("text") || "");
  };
  /**
   * Arrow-key steps, calibrated against the live-TV capture (A-034): one
   * press each way returns to the same hex. Gradient: saturation ±1.25,
   * value ±0.8 (#0c3196 Right → #0a3096, Up → #0c3298). Hue: ±4°
   * (#0c2f96 Up → #0c3896).
   */
  const onSvKeyDown = (e: React.KeyboardEvent) => {
    const next = { ...hsv };
    if (e.key === "ArrowRight") next.s = Math.max(0, Math.min(100, hsv.s + 1.25));
    else if (e.key === "ArrowLeft") next.s = Math.max(0, Math.min(100, hsv.s - 1.25));
    else if (e.key === "ArrowUp") next.v = Math.max(0, Math.min(100, hsv.v + 0.8));
    else if (e.key === "ArrowDown") next.v = Math.max(0, Math.min(100, hsv.v - 0.8));
    else return;
    e.preventDefault();
    setHsv(next);
    setHex(hsvToHex(next.h, next.s, next.v));
  };
  const onHueKeyDown = (e: React.KeyboardEvent) => {
    let h = hsv.h;
    if (e.key === "ArrowUp") h = hsv.h - 4;
    else if (e.key === "ArrowDown") h = hsv.h + 4;
    else return;
    e.preventDefault();
    const next = { ...hsv, h: ((h % 360) + 360) % 360 };
    setHsv(next);
    setHex(hsvToHex(next.h, next.s, next.v));
  };
  const onOpacityText = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, "");
    if (!digits) return;
    changeOpacity(Math.max(0, Math.min(100, Number(digits))));
  };

  const current = withOpacity(/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000", opacity / 100);
  const hueColor = hslToHex(hsv.h, 100, 50);

  return (
    <Popup
      id={id}
      anchorRef={anchorRef}
      onClose={onClose}
      // Escape while the editor is open APPLIES the staged edit (TV
      // behaviour); Escape with the remove menu open closes just the menu.
      onEscape={
        customOpen || removeMenu
          ? () => {
              if (removeMenu) setRemoveMenu(null);
              else if (customOpen) {
                apply(hex, opacity);
                onClose();
              }
            }
          : undefined
      }
      width={264}
    >
      <div className="py-2">
        <div className="grid grid-cols-10 gap-[3px] px-2" role="group" aria-label="Colors">
          {PICKER_PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Pick color ${c}`}
              title={c}
              onClick={() => pickGrid(c)}
              className="ax-chip"
              style={{
                backgroundColor: c,
                outline: baseHex(c) === hex ? "2px solid var(--text-primary)" : "none",
                outlineOffset: 1,
              }}
            />
          ))}
        </div>
        <div className="mx-2 my-2 h-px bg-[var(--settings-edge)]" />
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-2">
          {recent.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Recent color ${c}`}
              title={c}
              onClick={() => {
                const h = baseHex(c);
                const o = Math.round(hexAlpha(c) * 100);
                setHex(h);
                setOpacity(o);
                setHsv(hexToHsv(h));
                apply(h, o);
              }}
              // Right-clicking a RECENT swatch offers "Remove color"; the
              // main grid above has no context menu (as on TradingView).
              onContextMenu={(e) => {
                e.preventDefault();
                setRemoveMenu({ color: c, x: e.clientX, y: e.clientY });
              }}
              className="ax-chip"
              style={{ backgroundColor: c }}
            />
          ))}
          <button
            type="button"
            // Distinct from the "Add custom color" text button below (same
            // action, opening the editor): two elements with one accessible
            // name broke getByRole("Add custom color") in
            // chart-settings.test.tsx.
            aria-label="Open custom color editor"
            title="Open custom color editor"
            onClick={() => setCustomOpen((o) => !o)}
            className="grid h-[22px] w-[22px] place-items-center rounded-full border border-[var(--settings-edge)] text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]"
          >
            <Plus aria-hidden="true" className="h-3 w-3" />
          </button>
        </div>
        {removeMenu && (
          <div
            data-recent-remove-menu
            className="fixed z-[130] rounded-[6px] bg-popover py-[6px] text-foreground shadow-[var(--shadow-popover)]"
            style={{ left: Math.min(removeMenu.x, window.innerWidth - 160), top: Math.min(removeMenu.y, window.innerHeight - 60) }}
          >
            <button
              type="button"
              onClick={() => {
                setRecent(removeRecentColor(removeMenu.color));
                setRemoveMenu(null);
              }}
              className="flex h-8 items-center gap-2 whitespace-nowrap px-3 text-[14px] hover:bg-secondary"
            >
              <svg viewBox="0 0 16 16" className="h-[14px] w-[14px]" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
                <path d="M2.5 4h11 M6.5 4V2.8a.8.8 0 0 1 .8-.8h1.4a.8.8 0 0 1 .8.8V4 M4 4l.7 9.2a1 1 0 0 0 1 .8h4.6a1 1 0 0 0 1-.8L12 4" />
              </svg>
              Remove color
            </button>
          </div>
        )}
        {variant !== "background" && (
          <div className="px-3 pb-2">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13px] text-[var(--settings-muted)]">Opacity</span>
              <input
                aria-label="Opacity percent"
                value={`${opacity}%`}
                onChange={(e) => onOpacityText(e.target.value)}
                className="h-7 w-16 rounded-[var(--settings-radius)] border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2 text-right text-[13px] text-[var(--settings-ink)]"
              />
            </div>
            {/*
              Real TradingView opacity track: a checkerboard-to-solid
              gradient — the checker shows through at the transparent (left)
              end and the solid colour at the right end — with the thumb, not
              a fill edge, marking the value. The range input itself is
              transparent and full-width (class tv-opacity-slider, NOT
              tv-slider: the dialog's .tv-slider rule forces width 120px,
              which used to leave the thumb at ~60% while reading 100%).
            */}
            <div
              className="h-[10px] rounded"
              style={{
                backgroundImage: `linear-gradient(to right, transparent, ${/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000"}), conic-gradient(var(--settings-checker-a) 25%, var(--settings-checker-b) 0 50%, var(--settings-checker-a) 0 75%, var(--settings-checker-b) 0)`,
                backgroundSize: "auto, 8px 8px",
              }}
            >
              <input
                type="range"
                aria-label="Opacity"
                min={0}
                max={100}
                value={opacity}
                onChange={(e) => changeOpacity(Number(e.target.value))}
                className="tv-opacity-slider block w-full"
              />
            </div>
          </div>
        )}
        <div className="px-3 pb-2">
          <button type="button" onClick={() => setCustomOpen(true)} className="text-[13px] text-[var(--accent-primary)] hover:underline">
            Add custom color
          </button>
        </div>
        {(variant === "line" || variant === "linethick" || variant === "gridline") && line && onLineChange && (
          <div className="border-t border-[var(--settings-edge)] px-3 py-2">
            {(variant === "line" || variant === "linethick") && (
              <>
                <div className="mb-1 text-[13px] text-[var(--settings-muted)]">Thickness</div>
                <div className="mb-2 flex gap-1">
                  {LINE_WIDTH_OPTIONS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      aria-label={`Line thickness ${w}px`}
                      aria-pressed={line.width === w}
                      onClick={() => onLineChange({ ...line, width: w })}
                      className={cn(
                        "flex h-8 w-[45px] items-center justify-center rounded-[var(--settings-radius)] border border-[var(--settings-edge)]",
                        line.width === w ? "bg-[var(--settings-active)] border-[var(--accent-primary)]" : "bg-[var(--settings-field)]",
                      )}
                    >
                      <span className="w-6 rounded" style={{ height: `${w}px`, backgroundColor: line.width === w ? "var(--settings-ink)" : "var(--settings-muted)" }} />
                    </button>
                  ))}
                </div>
              </>
            )}
            {(variant === "line" || variant === "gridline") && (
              <>
                <div className="mb-1 text-[13px] text-[var(--settings-muted)]">Line style</div>
                <div className="flex gap-1">
                  {LINE_STYLE_OPTIONS.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      aria-label={`Line style ${s.label}`}
                      aria-pressed={line.style === s.value}
                      onClick={() => onLineChange({ ...line, style: s.value })}
                      className={cn(
                        "flex h-8 w-[45px] items-center justify-center rounded-[var(--settings-radius)] border border-[var(--settings-edge)]",
                        line.style === s.value ? "bg-[var(--settings-active)] border-[var(--accent-primary)]" : "bg-[var(--settings-field)]",
                      )}
                    >
                      <span className="w-6" style={{ borderTop: `2px ${s.value} ${line.style === s.value ? "var(--settings-ink)" : "var(--settings-muted)"}` }} />
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {customOpen && (
          <div className="border-t border-[var(--settings-edge)] px-3 py-3">
            <div className="mb-2 flex items-center gap-2">
              <span
                className="h-8 w-8 shrink-0 rounded-full border border-[var(--settings-edge)]"
                style={{ backgroundImage: `linear-gradient(${current}, ${current}), ${CHECKER}`, backgroundSize: "auto, 8px 8px" }}
              />
              <input
                ref={hexInputRef}
                aria-label="Hex color"
                value={hex}
                onChange={(e) => onHexInput(e.target.value)}
                onPaste={onHexPaste}
                className="h-8 min-w-0 flex-1 rounded-[var(--settings-radius)] border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2 text-[13px] text-[var(--settings-ink)]"
              />
              <button
                type="button"
                onClick={() => {
                  apply(hex, opacity, true);
                  setCustomOpen(false);
                }}
                className="h-8 shrink-0 rounded-[var(--settings-radius)] bg-[var(--settings-action)] px-4 text-[13px] font-medium text-[var(--settings-action-ink)] hover:brightness-110"
              >
                Add
              </button>
            </div>
            <div className="flex gap-2">
              <div
                ref={svRef}
                tabIndex={0}
                role="slider"
                aria-label="Saturation and value"
                aria-valuenow={Math.round(hsv.s)}
                className="relative h-36 w-[160px] shrink-0 cursor-crosshair rounded-[var(--settings-radius)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]"
                style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hueColor})` }}
                onPointerDown={(e) => {
                  e.currentTarget.focus();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  updateSv(e);
                }}
                onPointerMove={(e) => {
                  if (e.buttons & 1) updateSv(e);
                }}
                onKeyDown={onSvKeyDown}
              >
                <span
                  className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
                  style={{ left: `${hsv.s}%`, top: `${100 - hsv.v}%` }}
                />
              </div>
              <div
                ref={hueRef}
                tabIndex={0}
                role="slider"
                aria-label="Hue"
                aria-valuenow={Math.round(hsv.h)}
                className="relative h-36 w-3 shrink-0 cursor-pointer rounded-[var(--settings-radius)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]"
                style={{ background: "linear-gradient(to bottom, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)" }}
                onPointerDown={(e) => {
                  e.currentTarget.focus();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  updateHue(e);
                }}
                onPointerMove={(e) => {
                  if (e.buttons & 1) updateHue(e);
                }}
                onKeyDown={onHueKeyDown}
              >
                <span
                  className="pointer-events-none absolute left-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
                  style={{ top: `${(hsv.h / 360) * 100}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </Popup>
  );
}

/** Exported for the A-043 regression tests (colour-picker-a043.test.tsx). */
export function Swatch({ label, color, fallback, variant, line, showLineSample, onPick, onLineChange, disabled, checkerWhenEmpty }: {
  label: string;
  color: string;
  fallback: string;
  variant: PickerVariant;
  line?: LineSpec;
  /** Line pickers render the swatch + line sample inside one bordered box, like TradingView. */
  showLineSample?: boolean;
  onPick: (color: string) => void;
  onLineChange?: (line: LineSpec) => void;
  disabled?: boolean;
  checkerWhenEmpty?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const shown = color || fallback;
  const empty = !color;
  const swatchBg = empty && checkerWhenEmpty
    ? { backgroundImage: CHECKER, backgroundSize: "10px 10px" }
    : { backgroundImage: `linear-gradient(${shown}, ${shown}), ${CHECKER}`, backgroundSize: "auto, 10px 10px" };
  return (
    <>
      {variant === "gridline" ? (
        // One chip for every colour control: the grid-line chip carries the
        // faint line colour on the grid checker — no pill box, no second
        // structure, exactly like the plain fill chip below.
        <button
          ref={btnRef}
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          className="ax-chip shrink-0 cursor-pointer disabled:opacity-50"
          style={{ backgroundImage: `linear-gradient(${shown}, ${shown}), ${GRID_CHECKER}`, backgroundSize: "auto, 8px 8px", ...(open ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
        />
      ) : line && showLineSample ? (
        <span className="flex shrink-0 items-center gap-2">
          <button
            ref={btnRef}
            type="button"
            aria-label={label}
            title={label}
            disabled={disabled}
            onClick={() => setOpen((o) => !o)}
            className="ax-chip shrink-0 cursor-pointer disabled:opacity-50"
            style={{ ...swatchBg, ...(open ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
          />
          <LineSample color={shown} width={line.width} style={line.style} />
        </span>
      ) : (
        // The plain colour control is the chip itself: one 22px pastel
        // circle, not a 36px square. Same size and style as every other
        // colour control in the dialog.
        <button
          ref={btnRef}
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          className="ax-chip shrink-0 cursor-pointer disabled:opacity-50"
          style={{ ...swatchBg, ...(open ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
        />
      )}
      {open && (
        <ColorPicker
          id={id}
          anchorRef={btnRef}
          color={color}
          fallback={fallback}
          variant={variant}
          line={line}
          onPick={onPick}
          onLineChange={onLineChange}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Two pastel chips side by side (high colour, low colour) — the old
 * diagonal-split 28px square is gone; every colour control is a chip. */
function SplitSwatch({ up, down, fallbackUp, fallbackDown, onPickUp, onPickDown, line, onLineChange }: {
  up: string;
  down: string;
  fallbackUp: string;
  fallbackDown: string;
  onPickUp: (color: string) => void;
  onPickDown: (color: string) => void;
  line?: LineSpec;
  onLineChange?: (line: LineSpec) => void;
}) {
  const upId = useId();
  const downId = useId();
  const [open, setOpen] = useState<"up" | "down" | null>(null);
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const upShown = up || fallbackUp;
  const downShown = down || fallbackDown;
  return (
    <span className="flex shrink-0 items-center gap-2">
      <button
        ref={upRef}
        type="button"
        aria-label="High line color"
        title="High line color"
        onClick={() => setOpen((o) => (o === "up" ? null : "up"))}
        className="ax-chip cursor-pointer"
        style={{ background: upShown, ...(open === "up" ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
      />
      <button
        ref={downRef}
        type="button"
        aria-label="Low line color"
        title="Low line color"
        onClick={() => setOpen((o) => (o === "down" ? null : "down"))}
        className="ax-chip cursor-pointer"
        style={{ background: downShown, ...(open === "down" ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
      />
      <LineSample color="var(--settings-muted)" width={line?.width} style={line?.style} />
      {open === "up" && (
        <ColorPicker id={upId} anchorRef={upRef} color={up} fallback={fallbackUp} variant="line" line={line} onPick={onPickUp} onLineChange={onLineChange} onClose={() => setOpen(null)} />
      )}
      {open === "down" && (
        <ColorPicker id={downId} anchorRef={downRef} color={down} fallback={fallbackDown} variant="line" line={line} onPick={onPickDown} onLineChange={onLineChange} onClose={() => setOpen(null)} />
      )}
    </span>
  );
}

/** Short horizontal line sample shown after a price-label swatch. */
function LineSample({ color, width = "1", style = "solid" }: { color: string; width?: string; style?: string }) {
  return <span aria-hidden="true" className="inline-block w-9 shrink-0" style={{ borderTop: `${width}px ${style} ${color}` }} />;
}

function Numeric({ label, pref, unit, placeholder, prefs, set, setLocal }: SettingsFields & {
  label: string;
  pref: keyof typeof CHART_NUMBER_LIMITS;
  unit?: string;
  placeholder?: string;
}) {
  const { min, max } = CHART_NUMBER_LIMITS[pref];
  return (
    <label className={rowClass}>
      <span className={labelClass}>{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="number"
          aria-label={label}
          value={prefs[pref]}
          min={min}
          max={max}
          step={1}
          placeholder={placeholder}
          onChange={(event) => {
            const value = event.target.value;
            // Live-apply only when the value is a valid whole number in range;
            // anything else stays in the draft until Ok validates it.
            if (value === "" && pref === "rightMargin") {
              set({ [pref]: value });
              return;
            }
            if (/^-?\d+$/.test(value) && Number(value) >= min && Number(value) <= max) set({ [pref]: value });
            else setLocal({ [pref]: value });
          }}
          className="h-9 w-24 rounded-[var(--settings-radius)] border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2.5 text-[14px] text-[var(--settings-ink)]"
        />
        {unit && <span className="w-8 text-[13px] text-[var(--settings-muted)]">{unit}</span>}
      </span>
    </label>
  );
}

// ── Tab sections ────────────────────────────────────────────────────────────
const CANDLE_ROWS = [
  { label: "Body", toggle: "showCandleBody", up: "candleUpColor", down: "candleDownColor", fallbackUp: "upColor", fallbackDown: "downColor" },
  { label: "Borders", toggle: "showCandleBorders", up: "candleBorderUpColor", down: "candleBorderDownColor", fallbackUp: "borderUpColor", fallbackDown: "borderDownColor" },
  { label: "Wick", toggle: "showWicks", up: "candleWickUpColor", down: "candleWickDownColor", fallbackUp: "wickUpColor", fallbackDown: "wickDownColor" },
] as const;

const STATUS_ROWS: { pref: BooleanPreference; label: string; description?: string }[] = [
  { pref: "showSymbolLogo", label: "Logo" },
  { pref: "showSymbolTitle", label: "Title" },
  { pref: "showMarketStatus", label: "Open market status" },
  { pref: "showOhlcLegend", label: "Chart values" },
  { pref: "showBarChange", label: "Bar change values" },
  { pref: "showLegendVolume", label: "Volume" },
  { pref: "showLastDayChange", label: "Last day change values" },
  { pref: "showQuoteButtons", label: "Buy/sell buttons", description: "Displays buy and sell buttons directly on the chart" },
];

const LABEL_MENU_OPTIONS = [
  { value: "Name", label: "Name" },
  { value: "Value", label: "Value" },
  { value: "line", label: "Line" },
];
const VALUE_LINE_OPTIONS = [
  { value: "Value", label: "Value" },
  { value: "line", label: "Line" },
];
const WATERMARK_MENU_OPTIONS = [
  { value: "Ticker", label: "Ticker" },
  { value: "Interval", label: "Interval" },
  { value: "Description", label: "Description" },
  { value: "Replay mode", label: "Replay mode" },
];

function SettingsSection({ section, prefs, set, setLocal, isDark, onOpenNewsConfig }: SettingsFields & {
  section: Section;
  isDark: boolean;
  /** Opens the news/economic-events overlay config (Events tab). */
  onOpenNewsConfig?: () => void;
}) {
  const fields: SettingsFields = { prefs, set, setLocal };
  const theme = isDark ? CHART_COLORS.dark : CHART_COLORS.light;
  switch (section) {
    case "symbol":
      return (
        <>
          {(prefs.chartType === "Line" || prefs.chartType === "Area") ? (
            <Group title={prefs.chartType === "Line" ? "Line" : "Area"}>
              <Dropdown label="Price source" value={prefs.linePriceSource} options={LINE_PRICE_SOURCE_OPTIONS} onChange={(value) => set({ linePriceSource: value })} />
              {prefs.chartType === "Line" && (
                <Dropdown label="Line" value={prefs.lineStyle} options={LINE_STYLE_DROPDOWN_OPTIONS} onChange={(value) => set({ lineStyle: value })} />
              )}
              <div className={rowClass}>
                <span className={labelClass}>{prefs.chartType === "Line" ? "Line" : "Area"}</span>
                <Swatch
                  label={`${prefs.chartType} line color`}
                  color={prefs.lineColor}
                  fallback="#000000"
                  variant="linethick"
                  line={{ width: prefs.lineWidth, style: "solid" }}
                  onPick={(color) => set({ lineColor: color })}
                  onLineChange={(line) => set({ lineWidth: line.width })}
                  showLineSample
                />
              </div>
            </Group>
          ) : (
            <Group title="Candles">
              <Toggle {...fields} pref="colorByPreviousClose" label="Color bars based on previous close" />
              {CANDLE_ROWS.map(({ label, toggle, up, down, fallbackUp, fallbackDown }) => (
                <div key={toggle} className={rowClass}>
                  <Check label={label} checked={prefs[toggle]} onChange={(checked) => set({ [toggle]: checked })} />
                  <div className="flex items-center gap-3">
                    <Swatch label={`Rising candle ${label.toLowerCase()}`} color={prefs[up]} fallback={theme.candles[fallbackUp]} variant="fill" onPick={(color) => set({ [up]: color })} />
                    <Swatch label={`Falling candle ${label.toLowerCase()}`} color={prefs[down]} fallback={theme.candles[fallbackDown]} variant="fill" onPick={(color) => set({ [down]: color })} />
                  </div>
                </div>
              ))}
            </Group>
          )}
          <Group title="Data modification">
            <Dropdown label="Precision" value={prefs.pricePrecision} options={PRECISION_OPTIONS} onChange={(value) => set({ pricePrecision: value })} />
            <Dropdown label="Timezone" value={prefs.chartTimezone} options={[{ value: "", label: "Local (auto-detect)" }, ...TIMEZONE_OPTIONS]} onChange={(value) => set({ chartTimezone: value })} />
          </Group>
        </>
      );
    case "status":
      return (
        <>
          <Group title="Instrument">
            {STATUS_ROWS.map(({ pref, label, description }) => (
              <div key={pref} className={rowClass}>
                <div className={cn("flex flex-col gap-1", pref !== "showSymbolTitle" && "col-span-2")}>
                  <Check label={label} checked={prefs[pref]} onChange={(checked) => set(pref === "showQuoteButtons" ? { showQuoteButtons: checked, tradingBuySellButtons: checked } : { [pref]: checked })} />
                  {description && <span className="text-[13px] text-[var(--settings-muted)]">{description}</span>}
                </div>
                {pref === "showSymbolTitle" && (
                  <DropdownField label="Title" value={prefs.titleMode} options={TITLE_MODE_OPTIONS} disabled={!prefs.showSymbolTitle} onChange={(value) => set({ titleMode: value })} />
                )}
              </div>
            ))}
          </Group>
          <Group title="Indicators">
            <Toggle {...fields} pref="showIndicatorTitles" label="Titles" />
            <div className="pl-10">
              <Toggle {...fields} pref="showIndicatorInputs" label="Inputs" />
            </div>
            <Toggle {...fields} pref="showIndicatorValues" label="Values" />
            <div className={rowClass}>
              <Check label="Background" checked={prefs.showIndicatorBackground} onChange={(checked) => set({ showIndicatorBackground: checked })} />
              <Slider label="Background opacity" value={Number(prefs.indicatorBackgroundOpacity) || 0} disabled={!prefs.showIndicatorBackground} blue onChange={(value) => set({ indicatorBackgroundOpacity: String(value) })} />
            </div>
          </Group>
        </>
      );
    case "scales":
      return (
        <>
          <Group title="Price scale">
            <Dropdown label="Scales placement" value={prefs.scalesPlacement} options={SCALES_PLACEMENT_OPTIONS} onChange={(value) => set({ scalesPlacement: value })} />
          </Group>
          <Group title="Price labels & lines">
            <Toggle {...fields} pref="alignPriceLabels" label="No overlapping labels" />
            <Toggle {...fields} pref="showCountdown" label="Countdown to bar close" />
            <div className={rowClass}>
              <span className={labelClass}>Symbol</span>
              <span className="flex items-center gap-3">
                <CheckMenu label="Symbol" value={prefs.symbolPriceLabelMode} options={LABEL_MENU_OPTIONS} onChange={(value) => set({ symbolPriceLabelMode: value })} />
                <Swatch
                  label="Symbol price label color"
                  color={prefs.colorSymbolLabel}
                  fallback={theme.text}
                  variant="line"
                  line={{ width: prefs.symbolLabelLineWidth, style: prefs.symbolLabelLineStyle }}
                  onPick={(color) => set({ colorSymbolLabel: color })}
                  onLineChange={(line) => set({ symbolLabelLineWidth: line.width, symbolLabelLineStyle: line.style })}
                  showLineSample
                />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Previous day close</span>
              <span className="flex items-center gap-3">
                <CheckMenu label="Previous day close" value={prefs.prevDayCloseMode} options={VALUE_LINE_OPTIONS} onChange={(value) => set({ prevDayCloseMode: value })} />
                <Swatch
                  label="Previous day close color"
                  color={prefs.colorPrevDayClose}
                  fallback="var(--text-muted)"
                  variant="line"
                  line={{ width: prefs.prevDayCloseLineWidth, style: prefs.prevDayCloseLineStyle }}
                  onPick={(color) => set({ colorPrevDayClose: color })}
                  onLineChange={(line) => set({ prevDayCloseLineWidth: line.width, prevDayCloseLineStyle: line.style })}
                  showLineSample
                />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Indicators and financials</span>
              <CheckMenu label="Indicators and financials" value={prefs.indicatorsPriceLabelMode} options={VALUE_LINE_OPTIONS} onChange={(value) => set({ indicatorsPriceLabelMode: value })} />
            </div>
            <div className={rowClass}>
              <span className={labelClass}>High and low</span>
              <span className="flex items-center gap-3">
                <CheckMenu label="High and low" value={prefs.highLowMode} options={VALUE_LINE_OPTIONS} onChange={(value) => set({ highLowMode: value })} />
                <SplitSwatch
                  up={prefs.colorHighLowUp}
                  down={prefs.colorHighLowDown}
                  fallbackUp="var(--market-bull)"
                  fallbackDown="var(--market-bear)"
                  onPickUp={(color) => set({ colorHighLowUp: color })}
                  onPickDown={(color) => set({ colorHighLowDown: color })}
                  line={{ width: prefs.highLowLineWidth, style: prefs.highLowLineStyle }}
                  onLineChange={(line) => set({ highLowLineWidth: line.width, highLowLineStyle: line.style })}
                />
              </span>
            </div>
            <div className={rowClass}>
              <Check label="Bid and ask" checked={prefs.showBidAsk} onChange={(checked) => set({ showBidAsk: checked })} />
              <span className="flex items-center gap-3">
                <Swatch
                  label="Bid line color"
                  color={prefs.colorBidLine}
                  fallback={theme.bidLine}
                  variant="line"
                  checkerWhenEmpty
                  disabled={!prefs.showBidAsk}
                  line={{ width: prefs.bidAskLineWidth, style: prefs.bidAskLineStyle }}
                  onPick={(color) => set({ colorBidLine: color })}
                  onLineChange={(line) => set({ bidAskLineWidth: line.width, bidAskLineStyle: line.style })}
                />
                <Swatch
                  label="Ask line color"
                  color={prefs.colorAskLine}
                  fallback={theme.askLine}
                  variant="line"
                  checkerWhenEmpty
                  disabled={!prefs.showBidAsk}
                  line={{ width: prefs.bidAskLineWidth, style: prefs.bidAskLineStyle }}
                  onPick={(color) => set({ colorAskLine: color })}
                  onLineChange={(line) => set({ bidAskLineWidth: line.width, bidAskLineStyle: line.style })}
                />
              </span>
            </div>
          </Group>
          <Group title="Time scale">
            <Toggle {...fields} pref="showDayOfWeek" label="Day of week on labels" />
            <Dropdown label="Date format" value={prefs.dateFormat} options={DATE_FORMAT_OPTIONS} onChange={(value) => set({ dateFormat: value })} />
            <Dropdown label="Time hours format" value={prefs.timeHoursFormat} options={TIME_HOURS_FORMAT_OPTIONS} onChange={(value) => set({ timeHoursFormat: value })} />
          </Group>
        </>
      );
    case "canvas":
      return (
        <>
          <Group title="Chart basic styles">
            <div className={rowClass}>
              <span className={labelClass}>Background</span>
              <span className="flex items-center gap-3">
                <DropdownField label="Background" value={prefs.backgroundStyle} options={BACKGROUND_STYLE_OPTIONS} onChange={(value) => set({ backgroundStyle: value })} />
                <Swatch label="Background color" color={prefs.colorBackground} fallback={theme.background} variant="background" onPick={(color) => set({ colorBackground: color })} />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Theme color</span>
              <span className="flex items-center gap-3">
                {/* Pre-made theme colours: one tap sets the theme colour for
                    the whole workstation (layered near-blacks, not one flat
                    colour). The pick is part of this dialog's draft, so Ok
                    applies it and Ctrl+Z reverts it. */}
                <button
                  type="button"
                  aria-label="Theme color: Default"
                  title="Default"
                  onClick={() => set({ themeColor: "" })}
                  className="ax-chip shrink-0 cursor-pointer"
                  style={{ background: "var(--surface-panel)", ...(prefs.themeColor === "" ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
                />
                {THEME_COLOR_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    aria-label={`Theme color: ${preset.label}`}
                    title={preset.label}
                    onClick={() => set({ themeColor: preset.id })}
                    className="ax-chip shrink-0 cursor-pointer"
                    style={{ background: preset.base, ...(prefs.themeColor === preset.id ? { outline: "2px solid var(--accent-primary)", outlineOffset: 1 } : undefined) }}
                  />
                ))}
              </span>
            </div>
            <div className={rowClass}>
              <Check label="Vertical grid lines" checked={prefs.showVerticalGrid} onChange={(checked) => set({ showVerticalGrid: checked })} />
              <span className="flex items-center gap-3">
                <Swatch
                  label="Vertical grid lines color"
                  color={prefs.colorGrid}
                  fallback={theme.grid}
                  variant="gridline"
                  disabled={!prefs.showVerticalGrid}
                  line={{ width: prefs.gridLineWidth, style: prefs.gridLineStyle }}
                  onPick={(color) => set({ colorGrid: color })}
                  onLineChange={(line) => set({ gridLineWidth: line.width, gridLineStyle: line.style })}
                />
              </span>
            </div>
            <div className={rowClass}>
              <Check label="Horizontal grid lines" checked={prefs.showHorizontalGrid} onChange={(checked) => set({ showHorizontalGrid: checked })} />
              <span className="flex items-center gap-3">
                <Swatch
                  label="Horizontal grid lines color"
                  color={prefs.colorGrid}
                  fallback={theme.grid}
                  variant="gridline"
                  disabled={!prefs.showHorizontalGrid}
                  line={{ width: prefs.gridLineWidth, style: prefs.gridLineStyle }}
                  onPick={(color) => set({ colorGrid: color })}
                  onLineChange={(line) => set({ gridLineWidth: line.width, gridLineStyle: line.style })}
                />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Crosshair</span>
              <span className="flex items-center gap-3">
                <Swatch
                  label="Crosshair color"
                  color={prefs.colorCrosshair}
                  fallback={theme.crosshair}
                  variant="line"
                  line={{ width: prefs.crosshairLineWidth, style: prefs.crosshairLineStyle }}
                  onPick={(color) => set({ colorCrosshair: color })}
                  onLineChange={(line) => set({ crosshairLineWidth: line.width, crosshairLineStyle: line.style })}
                  showLineSample
                />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Selected tool</span>
              <span className="flex items-center gap-3">
                <Swatch
                  label="Selected tool color"
                  color={prefs.colorToolActive}
                  fallback={theme.toolActive}
                  variant="fill"
                  onPick={(color) => set({ colorToolActive: color })}
                />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Watermark</span>
              <span className="flex items-center gap-3">
                <CheckMenu label="Watermark" value={prefs.watermarkMode} options={WATERMARK_MENU_OPTIONS} onChange={(value) => set({ watermarkMode: value, showWatermark: value !== "Hidden" })} />
                <Swatch label="Watermark color" color={prefs.colorWatermark} fallback={theme.text} variant="fill" onPick={(color) => set({ colorWatermark: color })} />
              </span>
            </div>
            <Numeric {...fields} label="Watermark size" pref="watermarkFontSize" unit="px" />
          </Group>
          <Group title="Scales">
            <div className={rowClass}>
              <span className={labelClass}>Text</span>
              <span className="flex items-center gap-3">
                <Swatch label="Scale text color" color={prefs.colorScaleText} fallback={theme.text} variant="fill" onPick={(color) => set({ colorScaleText: color })} />
                <DropdownField label="Scale text size" value={prefs.scaleFontSize} options={SCALE_FONT_SIZE_OPTIONS} narrow onChange={(value) => set({ scaleFontSize: value })} />
              </span>
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Lines</span>
              <Swatch label="Scale lines color" color={prefs.colorScaleLines} fallback={theme.text} variant="fill" onPick={(color) => set({ colorScaleLines: color })} />
            </div>
          </Group>
          <Group title="Margins">
            <Numeric {...fields} pref="topMargin" label="Top" unit="%" />
            <Numeric {...fields} pref="bottomMargin" label="Bottom" unit="%" />
            <Numeric {...fields} pref="rightMargin" label="Right" unit="bars" placeholder="Auto" />
          </Group>
        </>
      );
    case "trading":
      return (
        <>
          <Group title="General">
            <Toggle {...fields} pref="tradingBuySellButtons" label="Buy/sell buttons" />
            <Toggle {...fields} pref="terminalOneClick" label="One-click trading" />
          </Group>
          <Group title="Appearance">
            <div className={rowClass}>
              <div className="col-span-2">
                {/*
                  ChartPanel draws the overlay only when BOTH prefs are on
                  (see the "Positions and orders" comment there), so one
                  checkbox flips both together — like the Status-line
                  buy/sell row, which sets showQuoteButtons and
                  tradingBuySellButtons as a pair.
                */}
                <Check
                  label="Positions and orders"
                  checked={prefs.overlayPositionsOnChart && prefs.showPositionsAndOrders}
                  onChange={(checked) => set({ overlayPositionsOnChart: checked, showPositionsAndOrders: checked })}
                />
              </div>
            </div>
          </Group>
        </>
      );
    case "alerts":
      return (
        <>
          <Group title="Notifications">
            <Toggle {...fields} pref="showAlertToasts" label="Show alert notifications" />
            <Toggle {...fields} pref="playAlertSound" label="Play alert sound" />
          </Group>
        </>
      );
    case "events":
      return (
        <>
          <Group title="Economic events">
            <Toggle {...fields} pref="showEconomicEvents" label="Show economic events" />
            <Toggle {...fields} pref="onlyFutureEvents" label="Only future events" disabled={!prefs.showEconomicEvents} />
          </Group>
          <Group title="News">
            <Toggle {...fields} pref="showLatestNews" label="Show latest news" />
            {onOpenNewsConfig && (
              <div className={rowClass}>
                <span className={labelClass}>News overlay</span>
                <button
                  type="button"
                  onClick={onOpenNewsConfig}
                  className="h-9 w-[240px] max-w-full rounded-[var(--settings-radius)] border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2.5 text-left text-[14px] text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]"
                >
                  Configure…
                </button>
              </div>
            )}
          </Group>
          <Group title="Event breaks">
            <Toggle {...fields} pref="eventsBreaks" label="Event separators" />
            <div className={rowClass}>
              <span className={labelClass}>Line</span>
              <Swatch
                label="Event separator color"
                color={prefs.eventsBreaksColor}
                // Empty = per-event impact colour; high-impact events draw
                // #ef4444 (useNewsOverlay), so the picker shows that.
                fallback="var(--market-bear)"
                variant="line"
                disabled={!prefs.eventsBreaks}
                line={{ width: prefs.eventsBreaksLineWidth, style: prefs.eventsBreaksLineStyle }}
                onPick={(color) => set({ eventsBreaksColor: color })}
                onLineChange={(line) => set({ eventsBreaksLineWidth: line.width, eventsBreaksLineStyle: line.style })}
                showLineSample
              />
            </div>
          </Group>
        </>
      );
    case "session-breaks":
      return (
        <>
          <Group title="Separators">
            <Toggle {...fields} pref="sessionBreaks" label="Daily separators" />
            <Toggle {...fields} pref="sessionBreaksWeekly" label="Weekly separators" />
            <Toggle {...fields} pref="sessionBreaksFuture" label="Show future separators" />
          </Group>
          <Group title="Daily">
            <div className={rowClass}>
              <span className={labelClass}>Line</span>
              <Swatch
                label="Daily separator color"
                color={prefs.sessionBreaksColor}
                fallback="var(--text-muted)"
                variant="line"
                disabled={!prefs.sessionBreaks}
                line={{ width: prefs.sessionBreaksLineWidth, style: prefs.sessionBreaksLineStyle }}
                onPick={(color) => set({ sessionBreaksColor: color })}
                onLineChange={(line) => set({ sessionBreaksLineWidth: line.width, sessionBreaksLineStyle: line.style })}
                showLineSample
              />
            </div>
          </Group>
          <Group title="Weekly">
            <div className={rowClass}>
              <span className={labelClass}>Line</span>
              <Swatch
                label="Weekly separator color"
                color={prefs.sessionBreaksWeeklyColor}
                fallback="var(--text-muted)"
                variant="line"
                disabled={!prefs.sessionBreaksWeekly}
                line={{ width: prefs.sessionBreaksWeeklyLineWidth, style: prefs.sessionBreaksWeeklyLineStyle }}
                onPick={(color) => set({ sessionBreaksWeeklyColor: color })}
                onLineChange={(line) => set({ sessionBreaksWeeklyLineWidth: line.width, sessionBreaksWeeklyLineStyle: line.style })}
                showLineSample
              />
            </div>
          </Group>
          <Group title="Appearance">
            <div className={rowClass}>
              <span className={labelClass}>Opacity</span>
              <Slider label="Session breaks opacity" value={Number(prefs.sessionBreaksOpacity) || 0} onChange={(value) => set({ sessionBreaksOpacity: String(value) })} />
            </div>
          </Group>
        </>
      );

  }
}

// ── Template menu ───────────────────────────────────────────────────────────
const TEMPLATES_KEY = "opencharts_chart_templates";
const LEGACY_PRESET_KEY = "opencharts_chart_settings_preset";
type SavedTemplates = Record<string, Partial<ChartPreferences>>;
// Only chart settings visible in this dialog belong to its presets. The
// still-hidden alert, event and trading preferences (execution sounds,
// alert lines, ideas, …) must not be reset by a visual template — but the
// Trading/Alerts/Events prefs below ARE visible now, so they belong here.
const SETTINGS_TEMPLATE_KEYS = ["colorByPreviousClose","showCandleBody","showCandleBorders","showWicks","candleUpColor","candleDownColor","candleBorderUpColor","candleBorderDownColor","candleWickUpColor","candleWickDownColor","linePriceSource","lineStyle","lineColor","lineWidth","pricePrecision","chartTimezone","showSymbolLogo","showSymbolTitle","titleMode","showMarketStatus","showOhlcLegend","showBarChange","showLegendVolume","showLastDayChange","showQuoteButtons","tradingBuySellButtons","showIndicatorTitles","showIndicatorInputs","showIndicatorValues","showIndicatorBackground","indicatorBackgroundOpacity","scalesPlacement","alignPriceLabels","showCountdown","symbolPriceLabelMode","colorSymbolLabel","symbolLabelLineWidth","symbolLabelLineStyle","prevDayCloseMode","colorPrevDayClose","prevDayCloseLineWidth","prevDayCloseLineStyle","indicatorsPriceLabelMode","highLowMode","colorHighLowUp","colorHighLowDown","highLowLineWidth","highLowLineStyle","showBidAsk","colorBidLine","colorAskLine","bidAskLineWidth","bidAskLineStyle","showDayOfWeek","dateFormat","timeHoursFormat","backgroundStyle","colorBackground","showVerticalGrid","showHorizontalGrid","colorGrid","gridLineStyle","colorCrosshair","colorToolActive","themeColor","crosshairLineWidth","crosshairLineStyle","watermarkMode","showWatermark","colorWatermark","watermarkFontSize","colorScaleText","scaleFontSize","colorScaleLines","topMargin","bottomMargin","rightMargin","sessionBreaks","sessionBreaksWeekly","sessionBreaksFuture","sessionBreaksOpacity","sessionBreaksColor","sessionBreaksLineWidth","sessionBreaksLineStyle","sessionBreaksWeeklyColor","sessionBreaksWeeklyLineWidth","sessionBreaksWeeklyLineStyle","terminalOneClick","overlayPositionsOnChart","showPositionsAndOrders","showAlertToasts","playAlertSound","showEconomicEvents","onlyFutureEvents","showLatestNews","eventsBreaks","eventsBreaksColor","eventsBreaksLineWidth","eventsBreaksLineStyle"] as const satisfies readonly (keyof ChartPreferences)[];
function visibleTemplate(patch: Patch): Patch {
  return Object.fromEntries(SETTINGS_TEMPLATE_KEYS.flatMap(key => typeof patch[key] === typeof DEFAULT_CHART_PREFS[key] ? [[key, patch[key]]] : [])) as Patch;
}

function readLegacyPreset(): Patch | null {
  try {
    const value: unknown = JSON.parse(safeStorage.getItem(LEGACY_PRESET_KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      SETTINGS_TEMPLATE_KEYS.flatMap((key) => (typeof fields[key] === typeof DEFAULT_CHART_PREFS[key] ? [[key, fields[key]]] : [])),
    );
  } catch {
    return null;
  }
}

function readTemplates(): SavedTemplates {
  const map = safeStorage.getJSON<SavedTemplates>(TEMPLATES_KEY, {});
  if (Object.keys(map).length === 0) {
    const legacy = readLegacyPreset();
    if (legacy) return { "Local preset": legacy };
  }
  return map;
}

function TemplateMenu({ settings, set }: { settings: ChartPreferences; set: (patch: Patch) => void }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [templates, setTemplates] = useState<SavedTemplates>(readTemplates);
  const btnRef = useRef<HTMLButtonElement>(null);

  // Phase 4: dialog presets sync to the `chart_templates` table
  // (layout_type "SETTINGS") when signed in. The local key stays the
  // offline cache; the cloud wins for names in both places, and
  // local-only presets are preserved (and uploaded on the next save).
  useEffect(() => {
    if (!isPersistenceActive()) return;
    let cancelled = false;
    void loadDialogPresets().then((cloud) => {
      if (cancelled) return;
      const local = readTemplates();
      const merged: DialogPresetMap = { ...local };
      for (const [n, prefs] of Object.entries(cloud)) merged[n] = prefs as Partial<ChartPreferences>;
      if (JSON.stringify(merged) !== JSON.stringify(local)) {
        safeStorage.setJSON(TEMPLATES_KEY, merged);
        setTemplates(merged as SavedTemplates);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const applyDefaults = () => {
    set(Object.fromEntries(SETTINGS_TEMPLATE_KEYS.map((key) => [key, DEFAULT_CHART_PREFS[key]])) as Patch);
    setOpen(false);
  };
  const saveTemplate = () => {
    const n = name.trim();
    if (!n) return;
    const patch = Object.fromEntries(SETTINGS_TEMPLATE_KEYS.map((key) => [key, settings[key]]));
    const next = {
      ...templates,
      [n]: patch,
    };
    safeStorage.setJSON(TEMPLATES_KEY, next);
    setTemplates(next);
    if (isPersistenceActive()) void saveDialogPreset(n, patch);
    setSaving(false);
    setName("");
    setOpen(false);
  };
  const removeTemplate = (n: string) => {
    const next = { ...templates };
    delete next[n];
    safeStorage.setJSON(TEMPLATES_KEY, next);
    setTemplates(next);
    if (isPersistenceActive()) void removeDialogPreset(n);
  };
  const names = Object.keys(templates);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label="Template"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
          setSaving(false);
        }}
        className={cn(
          "flex h-9 w-[150px] items-center justify-between rounded-[var(--settings-radius)] border px-3 text-[14px] text-[var(--settings-ink)]",
          open ? "border-[var(--settings-accent)]" : "border-[var(--settings-edge)]",
        )}
        style={{ background: "var(--settings-field)" }}
      >
        Template
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 text-[var(--settings-muted)] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <Popup id="template-menu" anchorRef={btnRef} onClose={() => { setOpen(false); setSaving(false); }} width={220} preferAbove>
          <div className="p-1.5">
            <button type="button" onClick={applyDefaults} className="flex h-9 w-full items-center rounded-[var(--settings-radius)] px-3 text-left text-[14px] text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]">
              Apply defaults
            </button>
            {saving ? (
              <div className="flex items-center gap-2 p-1">
                <input
                  aria-label="Template name"
                  autoFocus
                  value={name}
                  placeholder="Template name"
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveTemplate();
                  }}
                  className="h-9 min-w-0 flex-1 rounded-[var(--settings-radius)] border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2 text-[14px] text-[var(--settings-ink)]"
                />
                <button type="button" onClick={saveTemplate} className="h-9 shrink-0 rounded-[var(--settings-radius)] bg-[var(--settings-action)] px-3 text-[13px] font-medium text-[var(--settings-action-ink)] hover:brightness-110">
                  Save
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setSaving(true)} className="flex h-9 w-full items-center rounded-[var(--settings-radius)] px-3 text-left text-[14px] text-[var(--settings-ink)] hover:bg-[var(--settings-row-hover)]">
                Save as…
              </button>
            )}
            <div className="mx-2 my-1 h-px bg-[var(--settings-edge)]" />
            {names.length === 0 && <p className="px-3 py-2 text-[13px] text-[var(--settings-muted)]">No saved templates</p>}
            {names.map((n) => (
              <div key={n} className="flex items-center rounded-[var(--settings-radius)] hover:bg-[var(--settings-row-hover)]">
                <button
                  type="button"
                  onClick={() => {
                    set(visibleTemplate(templates[n] ?? {}));
                    setOpen(false);
                  }}
                  className="h-9 min-w-0 flex-1 truncate px-3 text-left text-[14px] text-[var(--settings-ink)]"
                >
                  {n}
                </button>
                <button
                  type="button"
                  aria-label={`Remove template ${n}`}
                  onClick={() => removeTemplate(n)}
                  className="mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-[var(--settings-radius)] text-[13px] text-[var(--settings-muted)] hover:bg-[var(--settings-row-hover)] hover:text-[var(--settings-ink)]"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </Popup>
      )}
    </>
  );
}

// ── Dialog shell: live-apply, Cancel reverts ────────────────────────────────
export function ChartSettingsDialog(props: ChartSettingsDialogProps) {
  return props.open ? <SettingsEditor {...props} /> : null;
}

function SettingsEditor({ prefs, isDark, onClose, initialSection, onOpenNewsConfig, onRecordPrefsChange }: ChartSettingsDialogProps) {
  const drag = useDragOffset();
  const [section, setSection] = useState<Section>(SECTIONS.some(s => s.id === initialSection) ? initialSection! : "symbol");
  const [draft, setDraft] = useState<Patch>({});
  const [error, setError] = useState("");
  const [previewOwner] = useState(() => Symbol("chart-settings-preview"));
  // The values the changed keys held when the dialog opened — the undo
  // `before` for this session. Captured at mount (the dialog remounts on
  // every open), before any preview from this session exists.
  const openPrefsRef = useRef(prefs);
  useEffect(() => () => clearChartPreferencesPreview(previewOwner), [previewOwner]);
  const popupsRef = useRef(new Map<string, () => void>());
  const popupApi = useMemo<PopupApi>(
    () => ({
      register: (id, close) => {
        popupsRef.current.set(id, close);
      },
      unregister: (id) => {
        popupsRef.current.delete(id);
      },
      hasOpen: () => popupsRef.current.size > 0,
    }),
    [],
  );
  const settings = { ...prefs, ...draft };
  if (settings.pricePrecision.includes("/")) settings.pricePrecision = "";
  const setLocal = (patch: Patch) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError("");
  };
  // Preview immediately in all chart consumers. Apply is the only persistence
  // boundary; closing or canceling discards the preview, not unrelated edits.
  const set = (patch: Patch) => {
    setLocal(patch);
    previewChartPreferences(previewOwner, patch);
  };
  const cancel = useCallback(() => {
    clearChartPreferencesPreview(previewOwner);
    onClose();
  }, [previewOwner, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // A popup is open: its own capture-phase handler closes it first.
      if (popupsRef.current.size > 0) return;
      e.stopPropagation();
      cancel();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [cancel]);

  // A-046: clicking outside the dialog closes it, the same as Cancel
  // (the draft preview is discarded). Clicks inside the dialog, or
  // inside a portaled popup ([data-tv-popup]), do not close it; while a
  // popup is open the click belongs to the popup, mirroring Escape.
  // The backdrop intercepts the click (like every other modal), so the
  // chart behind does not also act on it — and no trigger behind the
  // dialog (the settings gear, the rail) stays clickable while open.
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (dialogRef.current?.contains(t)) return;
      if ((e.target as Element).closest?.("[data-tv-popup]")) return;
      if (popupsRef.current.size > 0) return;
      cancel();
    };
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("pointerdown", onDown);
    };
  }, [cancel]);

  function apply() {
    for (const [key, { min, max }] of Object.entries(CHART_NUMBER_LIMITS)) {
      const field = key as keyof typeof CHART_NUMBER_LIMITS;
      const value = settings[field];
      if (value === "" && field === "rightMargin") continue;
      if (value === "" || !Number.isInteger(Number(value)) || Number(value) < min || Number(value) > max) {
        const label = {
          scaleFontSize: "Scale text size",
          watermarkFontSize: "Watermark size",
          topMargin: "Top",
          bottomMargin: "Bottom",
          rightMargin: "Right",
          indicatorBackgroundOpacity: "Background opacity",
          sessionBreaksOpacity: "Session breaks opacity",
        }[field];
        setError(`${label} must be a whole number from ${min} to ${max}.`);
        setSection(field === "indicatorBackgroundOpacity" ? "status" : field === "sessionBreaksOpacity" ? "session-breaks" : "canvas");
        return;
      }
    }
    if (!isValidPrecision(settings.pricePrecision) || settings.pricePrecision.includes("/")) {
      setError("Precision must be Default, Integer, or a whole number from 0 to 15.");
      setSection("symbol");
      return;
    }
    // Persist the validated draft once, then release the preview.
    if (Object.keys(draft).length) {
      updateChartPreferences(draft);
      // One undo step for the whole dialog session: the values the changed
      // keys held when the dialog opened, and the values Ok just wrote.
      // Undo writes the old values back (including "" = theme default).
      if (onRecordPrefsChange) {
        const before: Patch = {};
        // Indexed assignment into a Partial keyed by a union key needs the
        // cast (see recordPrefsChange) — the value came from that same key.
        for (const key of Object.keys(draft) as (keyof ChartPreferences)[]) before[key] = openPrefsRef.current[key] as never;
        onRecordPrefsChange(before, draft);
      }
    }
    clearChartPreferencesPreview(previewOwner);
    onClose();
  }

  // The dialog is a portal (its own .opencharts element on document.body),
  // so the workstation root's preset variables never reach it — apply the
  // preset here too, from the live prefs (which include the preview while
  // a preset swatch is being tried), so the dialog follows the theme.
  const themePreset = resolveThemeColorPreset(prefs.themeColor);

  // Portal the dialog to document.body (same `.opencharts` pattern as the
  // picker popups): `fixed inset-0` must be viewport-relative, not relative
  // to a transformed ancestor inside the chart panel — otherwise the dialog
  // can land off-centre instead of in the middle of the screen.
  return createPortal(
    <div className="opencharts nexus-settings-portal nexus-modeless-settings" data-theme={isDark ? "dark" : "light"} style={themePreset ? (themePreset.vars as CSSProperties) : undefined}>
      <PopupContext.Provider value={popupApi}>
        <div className="nexus-modeless-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4">
        <div
          role="dialog"
          aria-modal="false"
          aria-label="Settings"
          ref={dialogRef}
          style={drag.style}
          className="tv-plate tv-settings-v4 nexus-chart-settings pointer-events-auto flex max-h-[min(840px,calc(100dvh-48px))] w-[min(760px,calc(100vw-32px))] flex-col overflow-hidden"
        >
          <header onPointerDown={drag.onPointerDown} onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) drag.reset(); }} title="Drag to move; double-click to center" className="nexus-settings-header nexus-dialog-grip flex h-[44px] shrink-0 items-center justify-between px-4">
            <h2 className="text-[18px] font-semibold">Settings</h2>
            <button
              type="button"
              aria-label="Close settings"
              onClick={cancel}
              className="grid h-8 w-8 place-items-center rounded-[var(--settings-radius)] text-[var(--settings-muted)] hover:bg-[var(--settings-row-hover)] hover:text-[var(--settings-ink)] focus:outline-none"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </header>
          <div className="flex min-h-0 flex-1">
            <nav aria-label="Settings sections" className="nexus-settings-nav flex w-[160px] shrink-0 flex-col gap-1 overflow-y-auto p-2.5">
              {SECTIONS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={section === id}
                  title={label}
                  onClick={() => setSection(id)}
                  className={cn(
                    "nexus-settings-tab flex min-h-10 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-[var(--settings-radius)] px-3 text-left text-[13px]",
                    section === id ? "font-medium" : "",
                  )}
                >
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  {label}
                </button>
              ))}
            </nav>
            <div key={section} className="tv-scroll nexus-settings-content min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-5 py-3">
              <h3 className="nexus-settings-section-heading text-[17px] font-semibold">{SECTIONS.find((item) => item.id === section)?.label}</h3>
              {error && (
                <p role="alert" className="text-[14px] text-[var(--market-bear)]">
                  {error}
                </p>
              )}
              <SettingsSection
                section={section}
                prefs={settings}
                set={set}
                setLocal={setLocal}
                isDark={isDark}
                onOpenNewsConfig={onOpenNewsConfig}
              />
            </div>
          </div>
          <footer className="nexus-settings-footer flex h-[48px] shrink-0 items-center justify-between px-4">
            <TemplateMenu settings={settings} set={set} />
            <div className="ml-auto flex items-center gap-3">
              <button
                type="button"
                onClick={cancel}
                className="nexus-settings-cancel rounded-[var(--settings-radius)] border px-5 py-2 text-[13px]"
              >
                Cancel
              </button>
              <button type="button" onClick={apply} className="nexus-settings-apply rounded-[var(--settings-radius)] px-5 py-2 text-[13px] font-semibold">
                Apply
              </button>
            </div>
          </footer>
        </div>
        </div>
      </PopupContext.Provider>
    </div>,
    document.body,
  );
}
