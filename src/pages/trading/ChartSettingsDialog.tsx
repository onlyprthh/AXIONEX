import {
  AlarmClock,
  CalendarDays,
  CandlestickChart,
  ChevronDown,
  CircleHelp,
  Info,
  Layers3,
  List,
  Paintbrush,
  Plus,
  TrendingUp,
  VolumeX,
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
  type ReactNode,
  type RefObject,
} from "react";
import {
  CHART_NUMBER_LIMITS,
  DATE_FORMAT_OPTIONS,
  DEFAULT_CHART_PREFS,
  TEMPLATE_PREF_KEYS,
  isValidPrecision,
  type ChartPreferences,
  updateChartPreferences,
} from "../../hooks/useChartPreferences.ts";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import { cn } from "../../lib/utils.ts";
import { baseHex, hexAlpha, withOpacity } from "../chart/colors.ts";
import { CHART_COLORS } from "./constants.ts";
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
  /** Section to open on (the time-scale gear opens at "scales"). */
  initialSection?: ChartSettingsSection;
}

const SECTIONS = [
  { id: "symbol", label: "Symbol", Icon: CandlestickChart },
  { id: "status", label: "Status line", Icon: List },
  { id: "scales", label: "Scales and lines", Icon: Layers3 },
  { id: "canvas", label: "Canvas", Icon: Paintbrush },
  { id: "trading", label: "Trading", Icon: TrendingUp },
  { id: "alerts", label: "Alerts", Icon: AlarmClock },
  { id: "events", label: "Events", Icon: CalendarDays },
] as const;
type Section = (typeof SECTIONS)[number]["id"];
export type ChartSettingsSection = Section;
type BooleanPreference = { [K in keyof ChartPreferences]: ChartPreferences[K] extends boolean ? K : never }[keyof ChartPreferences];
type Patch = Partial<ChartPreferences>;
type SettingsFields = { prefs: ChartPreferences; set: (patch: Patch) => void; setLocal: (patch: Patch) => void };

const rowClass = "nexus-settings-row grid min-h-10 grid-cols-[minmax(120px,1fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-1 py-0.5";
const labelClass = "text-[14px] text-[var(--settings-ink)]";
const fieldClass = "h-9 w-[240px] max-w-full truncate rounded-lg border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2.5 text-[14px] text-white disabled:opacity-50";

// ── Option lists (TradingView's own lists, verified live) ──────────────────
type Option = { value: string; label: string };
const opt = (value: string, label = value): Option => ({ value, label });

const PRECISION_OPTIONS: Option[] = [
  opt("", "Default"),
  opt("integer", "Integer"),
  ...Array.from({ length: 16 }, (_, i) => opt(String(i))),
  ...["1/2", "1/4", "1/8", "1/16", "1/32", "1/64", "1/128", "1/320"].map((f) => opt(f)),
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
const VISIBILITY_OPTIONS = ["Always visible", "Visible on mouse over", "Always invisible"];
const PRICE_LABEL_SCALE_OPTIONS = ["Price and percentage value", "Value according to scale"];
const BACKGROUND_STYLE_OPTIONS = ["Solid", "Gradient"];
const SCALES_PLACEMENT_OPTIONS = ["Auto", "Stack on the left", "Stack on the right"];
const SCALE_FONT_SIZE_OPTIONS = ["8", "10", "11", "12", "14", "16", "18", "20", "22", "24", "28", "32", "40"];
const TIME_HOURS_FORMAT_OPTIONS = ["24-hours", "12-hours"];
const TRADING_CONTROLS_OPTIONS = ["Visible on mouse over", "Always visible"];
const MONEY_OPTIONS = ["Money", "Ticks", "%"];
const ALIGNMENT_OPTIONS = ["Left", "Center", "Right"];
const SOUND_OPTIONS = ["3 Notes Reverb", "Alarm Clock", "Beep-beep", "Calling", "Chirpy", "Fault", "Hand Bell", "Thin"];
const IDEAS_OPTIONS = ["All ideas", "Ideas of followed users", "My ideas only"];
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

const CHECKER = "conic-gradient(#28282a 25%, #0a0a0c 0 50%, #28282a 0 75%, #0a0a0c 0)";
/** Darker checker for the grid-line button: real TradingView's swatch squares are ~#050607 / #121419, so the 20%-opacity dark line reads as a checkerboard rather than an empty box. */
const GRID_CHECKER = "conic-gradient(#050607 25%, #121419 0 50%, #050607 0 75%, #121419 0)";

const RECENT_COLORS_KEY = "opencharts_recent_colors";
function readRecentColors(): string[] {
  try {
    const raw: unknown = JSON.parse(safeStorage.getItem(RECENT_COLORS_KEY) ?? "null");
    return Array.isArray(raw) ? (raw as string[]).filter((c) => typeof c === "string").slice(0, 10) : [];
  } catch {
    return [];
  }
}
function addRecentColor(color: string): string[] {
  const next = [color, ...readRecentColors().filter((c) => c.toLowerCase() !== color.toLowerCase())].slice(0, 10);
  safeStorage.setItem(RECENT_COLORS_KEY, JSON.stringify(next));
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
function Popup({ id, anchorRef, onClose, width, preferAbove, children }: {
  id: string;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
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
    const r = anchorEl.getBoundingClientRect();
    const h = el.offsetHeight;
    let top = preferAbove ? r.top - h - 6 : r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = r.top - h - 6;
    if (top < 8) top = 8;
    let left = r.left;
    if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
    if (left < 8) left = 8;
    setPos({ top, left });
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
        onClose();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchorRef, onClose]);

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
          visibility: pos.top < -1000 ? "hidden" : "visible",
          background: "var(--settings-surface)",
          backdropFilter: "none",
          WebkitBackdropFilter: "none",
          borderRadius: 8,
          border: "1px solid var(--settings-edge)",
          boxShadow: "0 16px 48px rgba(0,0,0,0.55)",
          animation: "none",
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
    <section className="space-y-2">
      <h4 className="border-b border-[var(--settings-edge)] pb-1 text-[13px] font-semibold uppercase tracking-[0.08em] text-[var(--settings-muted)]">{title}</h4>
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

function HelpIcon({ title }: { title: string }) {
  return (
    <span title={title}>
      <CircleHelp aria-hidden="true" className="h-4 w-4 shrink-0 text-[#8a8f9a]" />
    </span>
  );
}

function InfoIcon({ title }: { title: string }) {
  return (
    <span title={title}>
      <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-[#8a8f9a]" />
    </span>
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
      style={blue ? { background: `linear-gradient(to right, #787b86 0%, #787b86 ${value}%, #2962ff ${value}%, #2962ff 100%)` } : undefined}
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
                  "flex h-9 w-full items-center rounded-md px-3 text-left text-[14px]",
                  o.value === value ? "bg-white font-medium text-black" : "text-[var(--settings-ink)] hover:bg-white/5",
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
                  "flex h-9 w-full items-center rounded-md px-3 text-left text-[14px]",
                  o.value === value ? "bg-white font-medium text-black" : "text-[var(--settings-ink)] hover:bg-white/5",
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
                className="flex h-8 cursor-pointer items-center gap-3 rounded-md px-2 text-[14px] text-[var(--settings-ink)] hover:bg-white/5"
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

function ColorPicker({ id, anchorRef, color, fallback, variant, line, onPick, onLineChange, onClose }: {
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
  const svRef = useRef<HTMLDivElement>(null);
  const hueRef = useRef<HTMLDivElement>(null);

  const apply = (nextHex: string, nextOpacity: number, remember = false) => {
    const value = withOpacity(nextHex, nextOpacity / 100);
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
  const updateSv = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const s = Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100));
    const v = Math.max(0, Math.min(100, 100 - ((e.clientY - r.top) / r.height) * 100));
    const next = { ...hsv, s, v };
    setHsv(next);
    const nextHex = hsvToHex(next.h, next.s, next.v);
    setHex(nextHex);
    apply(nextHex, opacity);
  };
  const updateHue = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const h = Math.max(0, Math.min(359, ((e.clientY - r.top) / r.height) * 360));
    const next = { ...hsv, h };
    setHsv(next);
    const nextHex = hsvToHex(next.h, next.s, next.v);
    setHex(nextHex);
    apply(nextHex, opacity);
  };
  const onHexInput = (raw: string) => {
    let v = raw.trim();
    if (!v.startsWith("#")) v = `#${v}`;
    if (/^#[0-9a-f]{3}$/i.test(v)) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
    setHex(v);
    if (/^#[0-9a-f]{6}$/i.test(v)) {
      const next = v.toLowerCase();
      setHsv(hexToHsv(next));
      apply(next, opacity);
    }
  };
  const onOpacityText = (raw: string) => {
    const digits = raw.replace(/[^0-9]/g, "");
    if (!digits) return;
    changeOpacity(Math.max(0, Math.min(100, Number(digits))));
  };

  const current = withOpacity(/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000", opacity / 100);
  const hueColor = hslToHex(hsv.h, 100, 50);

  return (
    <Popup id={id} anchorRef={anchorRef} onClose={onClose} width={224}>
      <div className="py-2">
        <div className="grid grid-cols-10 gap-[3px] px-2" role="group" aria-label="Colors">
          {PICKER_PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={`Pick color ${c}`}
              title={c}
              onClick={() => pickGrid(c)}
              className="h-[18px] w-[18px] rounded-[3px] border border-black/30"
              style={{
                backgroundColor: c,
                outline: baseHex(c) === hex ? "2px solid #fff" : "none",
                outlineOffset: 1,
              }}
            />
          ))}
        </div>
        <div className="mx-2 my-2 h-px bg-[#2b2f3a]" />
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
              className="h-[18px] w-[18px] rounded-[3px] border border-[var(--settings-edge)]"
              style={{ backgroundColor: c }}
            />
          ))}
          <button
            type="button"
            aria-label="Add custom color"
            title="Add custom color"
            onClick={() => setCustomOpen((o) => !o)}
            className="grid h-[18px] w-[18px] place-items-center rounded-[3px] border border-[var(--settings-edge)] text-[var(--settings-ink)] hover:bg-[var(--settings-field)]"
          >
            <Plus aria-hidden="true" className="h-3 w-3" />
          </button>
        </div>
        {variant !== "background" && (
          <div className="px-3 pb-2">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-[13px] text-[#8a8f9a]">Opacity</span>
              <input
                aria-label="Opacity percent"
                value={`${opacity}%`}
                onChange={(e) => onOpacityText(e.target.value)}
                className="h-7 w-16 rounded-md border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2 text-right text-[13px] text-white"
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
                backgroundImage: `linear-gradient(to right, transparent, ${/^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000"}), conic-gradient(#28282a 25%, #0a0a0c 0 50%, #28282a 0 75%, #0a0a0c 0)`,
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
        {(variant === "line" || variant === "linethick" || variant === "gridline") && line && onLineChange && (
          <div className="border-t border-[#2b2f3a] px-3 py-2">
            {(variant === "line" || variant === "linethick") && (
              <>
                <div className="mb-1 text-[13px] text-[#8a8f9a]">Thickness</div>
                <div className="mb-2 flex gap-1">
                  {LINE_WIDTH_OPTIONS.map((w) => (
                    <button
                      key={w}
                      type="button"
                      aria-label={`Line thickness ${w}px`}
                      aria-pressed={line.width === w}
                      onClick={() => onLineChange({ ...line, width: w })}
                      className={cn(
                        "flex h-8 w-[45px] items-center justify-center rounded-md border border-[var(--settings-edge)]",
                        line.width === w ? "bg-white" : "bg-[var(--settings-field)]",
                      )}
                    >
                      <span className="w-6 rounded" style={{ height: `${w}px`, backgroundColor: line.width === w ? "#000" : "#d1d4dc" }} />
                    </button>
                  ))}
                </div>
              </>
            )}
            {(variant === "line" || variant === "gridline") && (
              <>
                <div className="mb-1 text-[13px] text-[#8a8f9a]">Line style</div>
                <div className="flex gap-1">
                  {LINE_STYLE_OPTIONS.map((s) => (
                    <button
                      key={s.value}
                      type="button"
                      aria-label={`Line style ${s.label}`}
                      aria-pressed={line.style === s.value}
                      onClick={() => onLineChange({ ...line, style: s.value })}
                      className={cn(
                        "flex h-8 w-[45px] items-center justify-center rounded-md border border-[var(--settings-edge)]",
                        line.style === s.value ? "bg-white" : "bg-[var(--settings-field)]",
                      )}
                    >
                      <span className="w-6" style={{ borderTop: `2px ${s.value} ${line.style === s.value ? "#000" : "#d1d4dc"}` }} />
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {customOpen && (
          <div className="border-t border-[#2b2f3a] px-3 py-3">
            <div className="mb-2 flex items-center gap-2">
              <span
                className="h-8 w-8 shrink-0 rounded-md border border-[var(--settings-edge)]"
                style={{ backgroundImage: `linear-gradient(${current}, ${current}), ${CHECKER}`, backgroundSize: "auto, 8px 8px" }}
              />
              <input
                aria-label="Hex color"
                value={hex}
                onChange={(e) => onHexInput(e.target.value)}
                className="h-8 min-w-0 flex-1 rounded-md border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2 text-[13px] text-white"
              />
              <button
                type="button"
                onClick={() => {
                  apply(hex, opacity, true);
                  setCustomOpen(false);
                }}
                className="h-8 shrink-0 rounded-full bg-white px-4 text-[13px] font-medium text-black hover:bg-[#e6e6e6]"
              >
                Add
              </button>
            </div>
            <div className="flex gap-2">
              <div
                ref={svRef}
                role="slider"
                aria-label="Saturation and value"
                aria-valuenow={Math.round(hsv.s)}
                className="relative h-36 w-[160px] shrink-0 cursor-crosshair rounded-md"
                style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hueColor})` }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  updateSv(e);
                }}
                onPointerMove={(e) => {
                  if (e.buttons & 1) updateSv(e);
                }}
              >
                <span
                  className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
                  style={{ left: `${hsv.s}%`, top: `${100 - hsv.v}%` }}
                />
              </div>
              <div
                ref={hueRef}
                role="slider"
                aria-label="Hue"
                aria-valuenow={Math.round(hsv.h)}
                className="relative h-36 w-3 shrink-0 cursor-pointer rounded-md"
                style={{ background: "linear-gradient(to bottom, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)" }}
                onPointerDown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  updateHue(e);
                }}
                onPointerMove={(e) => {
                  if (e.buttons & 1) updateHue(e);
                }}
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

function Swatch({ label, color, fallback, variant, line, showLineSample, onPick, onLineChange, disabled, checkerWhenEmpty }: {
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
        /*
         * Real TradingView grid button: ~70px wide, dark #27282A, left ~28px
         * is the checkerboard swatch (the 20%-opacity dark line is invisible
         * on the dark dialog, so there is deliberately NO line sample).
         */
        <button
          ref={btnRef}
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          className="flex h-9 w-[70px] shrink-0 items-center rounded-lg border border-[var(--settings-edge)] bg-[var(--settings-field)] px-1 disabled:opacity-50"
        >
          <span
            className="relative h-7 w-7 shrink-0 overflow-hidden rounded-[4px] border border-[var(--settings-edge)]"
            style={{ backgroundImage: `linear-gradient(${shown}, ${shown}), ${GRID_CHECKER}`, backgroundSize: "auto, 8px 8px" }}
          />
        </button>
      ) : line && showLineSample ? (
        <button
          ref={btnRef}
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          className="flex h-9 shrink-0 items-center gap-2 rounded-lg border border-[var(--settings-edge)] px-2 disabled:opacity-50"
        >
          <span className="relative h-7 w-7 shrink-0 overflow-hidden rounded-[4px] border border-[var(--settings-edge)]" style={swatchBg} />
          <LineSample color={shown} width={line.width} style={line.style} />
        </button>
      ) : (
        <button
          ref={btnRef}
          type="button"
          aria-label={label}
          title={label}
          disabled={disabled}
          onClick={() => setOpen((o) => !o)}
          className="relative h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-[var(--settings-edge)] disabled:opacity-50"
        >
          <span
            className="absolute inset-0"
            style={swatchBg}
          />
        </button>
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

/** One 44px swatch split diagonally (high colour top-left, low colour bottom-right). */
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
    <span className="flex h-9 shrink-0 items-center gap-2 rounded-lg border border-[var(--settings-edge)] px-2">
      <span
        className="relative h-7 w-7 shrink-0 overflow-hidden rounded-[4px]"
        style={{ background: `linear-gradient(135deg, ${upShown} 0 50%, ${downShown} 50% 100%)` }}
      >
        <button
          ref={upRef}
          type="button"
          aria-label="High line color"
          title="High line color"
          onClick={() => setOpen((o) => (o === "up" ? null : "up"))}
          className="absolute inset-y-0 left-0 w-1/2 cursor-pointer"
        />
        <button
          ref={downRef}
          type="button"
          aria-label="Low line color"
          title="Low line color"
          onClick={() => setOpen((o) => (o === "down" ? null : "down"))}
          className="absolute inset-y-0 right-0 w-1/2 cursor-pointer"
        />
      </span>
      <LineSample color="#787b86" width={line?.width} style={line?.style} />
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
          className="h-9 w-24 rounded-lg border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2.5 text-[14px] text-white"
        />
        {unit && <span className="w-8 text-[13px] text-[#8a8f9a]">{unit}</span>}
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

function SettingsSection({ section, prefs, set, setLocal, isDark, activePlugins, onTogglePlugin }: SettingsFields & {
  section: Section;
  isDark: boolean;
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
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
                  <Check label={label} checked={prefs[pref]} onChange={(checked) => set({ [pref]: checked })} />
                  {description && <span className="text-[13px] text-[#8a8f9a]">{description}</span>}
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
            <Dropdown label="Currency and Unit" value={prefs.currencyUnitVisibility} options={VISIBILITY_OPTIONS} onChange={(value) => set({ currencyUnitVisibility: value })} />
            <Dropdown label="Scale modes (A and L)" value={prefs.scaleModesVisibility} options={VISIBILITY_OPTIONS} onChange={(value) => set({ scaleModesVisibility: value })} />
            <div className={rowClass}>
              <Check label="Lock price to bar ratio" checked={prefs.lockPriceToBarRatio} onChange={(checked) => set({ lockPriceToBarRatio: checked })} />
              <input
                type="text"
                inputMode="decimal"
                aria-label="Price to bar ratio"
                value={prefs.priceToBarRatio}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "" || /^\d*\.?\d*$/.test(value)) setLocal({ priceToBarRatio: value });
                }}
                className="h-9 w-24 rounded-lg border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2.5 text-[14px] text-white"
              />
            </div>
            <Dropdown label="Scales placement" value={prefs.scalesPlacement} options={SCALES_PLACEMENT_OPTIONS} onChange={(value) => set({ scalesPlacement: value })} />
          </Group>
          <Group title="Price labels & lines">
            <Toggle {...fields} pref="alignPriceLabels" label="No overlapping labels" />
            <div className={rowClass}>
              <span className="inline-flex items-center gap-1.5">
                <Check label="Plus button" checked={prefs.showPlusButton} onChange={(checked) => set({ showPlusButton: checked })} />
                <HelpIcon title="Adds a + button to the price scale" />
              </span>
            </div>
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
              <span aria-hidden="true" />
              <DropdownField label="Symbol price label scale" value={prefs.symbolPriceLabelScale} options={PRICE_LABEL_SCALE_OPTIONS} onChange={(value) => set({ symbolPriceLabelScale: value })} />
            </div>
            <div className={rowClass}>
              <span className={labelClass}>Previous day close</span>
              <span className="flex items-center gap-3">
                <CheckMenu label="Previous day close" value={prefs.prevDayCloseMode} options={VALUE_LINE_OPTIONS} onChange={(value) => set({ prevDayCloseMode: value })} />
                <Swatch
                  label="Previous day close color"
                  color={prefs.colorPrevDayClose}
                  fallback="#787b86"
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
                  fallbackUp="#089981"
                  fallbackDown="#f23645"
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
            <Toggle {...fields} pref="saveLeftEdgePosition" label="Save chart left edge position when changing interval" />
            <Toggle {...fields} pref="allowExtendedZoomOut" label="Allow extended zoom out" />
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
          <Group title="Buttons">
            <Dropdown label="Navigation" value={prefs.navigationButtons} options={VISIBILITY_OPTIONS} onChange={(value) => set({ navigationButtons: value })} />
            <Dropdown label="Pane" value={prefs.paneButtons} options={VISIBILITY_OPTIONS} onChange={(value) => set({ paneButtons: value })} />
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
            <div className={rowClass}>
              <div className="col-span-2 flex flex-col gap-1">
                <Check label="Buy/sell buttons" checked={prefs.tradingBuySellButtons} onChange={(checked) => set({ tradingBuySellButtons: checked })} />
                <span className="text-[13px] text-[#8a8f9a]">Displays buy and sell buttons directly on the chart</span>
              </div>
            </div>
            <div className={rowClass}>
              <div className="col-span-2 flex flex-col gap-1">
                <span className="inline-flex items-center gap-1.5">
                  <Check label="One-click trading" checked={prefs.oneClickTrading} onChange={(checked) => set({ oneClickTrading: checked })} />
                  <HelpIcon title="Instantly place, edit, cancel orders, or close positions without confirmation" />
                </span>
                <span className="text-[13px] text-[#8a8f9a]">Instantly place, edit, cancel orders, or close positions without confirmation</span>
              </div>
            </div>
            <div className={rowClass}>
              <Check label="Execution sound" checked={prefs.executionSound} onChange={(checked) => set({ executionSound: checked })} />
              <span className="flex items-center gap-3">
                <VolumeX aria-hidden="true" className="h-5 w-5 text-[#8a8f9a]" />
                <Slider label="Execution sound volume" value={Number(prefs.executionSoundVolume) || 0} disabled={!prefs.executionSound} onChange={(value) => set({ executionSoundVolume: String(value) })} />
              </span>
            </div>
            <div className={rowClass}>
              <span aria-hidden="true" />
              <DropdownField label="Execution sound" value={prefs.executionSoundName} options={SOUND_OPTIONS} disabled={!prefs.executionSound} onChange={(value) => set({ executionSoundName: value })} />
            </div>
            <Toggle {...fields} pref="showOnlyRejectionNotifications" label="Show only rejection notifications" />
          </Group>
          <Group title="Appearance">
            <div className={rowClass}>
              <span className="inline-flex items-center gap-1.5">
                <Check label="Positions and orders" checked={prefs.showPositionsAndOrders} onChange={(checked) => set({ showPositionsAndOrders: checked })} />
                <InfoIcon title="Show open positions and working orders on the chart" />
              </span>
            </div>
            <div className={rowClass}>
              <div className="col-span-2 flex flex-col gap-1 pl-14">
                <Check label="Reverse position button" checked={prefs.reversePositionButton} onChange={(checked) => set({ reversePositionButton: checked })} />
                <span className="text-[13px] text-[#8a8f9a]">Adds the reverse button next to the open position on the chart</span>
              </div>
            </div>
            <div className={rowClass}>
              <div className="flex flex-col gap-1">
                <span className={labelClass}>Trading controls</span>
                <span className="text-[13px] text-[#8a8f9a]">Sets visibility of elements for trade actions</span>
              </div>
              <DropdownField label="Trading controls" value={prefs.tradingControlsVisibility} options={TRADING_CONTROLS_OPTIONS} onChange={(value) => set({ tradingControlsVisibility: value })} />
            </div>
            <div className={rowClass}>
              <div className="col-span-2 flex flex-col gap-1">
                <Check label="Project order for market orders" checked={prefs.projectOrderForMarketOrders} onChange={(checked) => set({ projectOrderForMarketOrders: checked })} />
                <span className="text-[13px] text-[#8a8f9a]">Shows a project order on the chart before sending a market order</span>
              </div>
            </div>
            <div className={rowClass}>
              <span className="inline-flex items-center gap-1.5">
                <Check label="Profit and loss value" checked={prefs.profitLossValue} onChange={(checked) => set({ profitLossValue: checked })} />
                <HelpIcon title="Show the profit and loss value on positions and orders" />
              </span>
            </div>
            <div className={rowClass}>
              <div className="pl-10">
                <Check label="Positions" checked={prefs.showProfitLossPositions} disabled={!prefs.profitLossValue} onChange={(checked) => set({ showProfitLossPositions: checked })} />
              </div>
              <DropdownField label="Positions" value={prefs.positionsMode} options={MONEY_OPTIONS} disabled={!prefs.profitLossValue} onChange={(value) => set({ positionsMode: value })} />
            </div>
            <div className={rowClass}>
              <div className="pl-10">
                <Check label="Brackets" checked={prefs.showProfitLossBrackets} disabled={!prefs.profitLossValue} onChange={(checked) => set({ showProfitLossBrackets: checked })} />
              </div>
              <DropdownField label="Brackets" value={prefs.bracketsMode} options={MONEY_OPTIONS} disabled={!prefs.profitLossValue} onChange={(value) => set({ bracketsMode: value })} />
            </div>
            <div className={rowClass}>
              <span className="inline-flex items-center gap-1.5">
                <Check label="Execution marks" checked={prefs.executionMarks} onChange={(checked) => set({ executionMarks: checked })} />
                <InfoIcon title="Show execution marks on the chart" />
              </span>
            </div>
            <Toggle {...fields} pref="executionLabels" label="Execution labels" />
            <Toggle {...fields} pref="extendedPriceLines" label="Extended price lines across the entire chart width" />
          </Group>
          <div className={rowClass}>
            <span className={labelClass}>Order and position alignment</span>
            <DropdownField label="Order and position alignment" value={prefs.orderPositionAlignment} options={ALIGNMENT_OPTIONS} onChange={(value) => set({ orderPositionAlignment: value })} />
          </div>
          <div className={rowClass}>
            <div className="col-span-2 flex flex-col gap-1">
              <Check label="Orders, executions, and positions in chart snapshots" checked={prefs.snapshotTrades} onChange={(checked) => set({ snapshotTrades: checked })} />
              <span className="text-[13px] text-[#8a8f9a]">Shows your trades on the chart in snapshots</span>
            </div>
          </div>
        </>
      );
    case "alerts":
      return (
        <>
          <Group title="Chart line visibility">
            <div className={rowClass}>
              <Check label="Alert lines" checked={prefs.showAlertLines} onChange={(checked) => set({ showAlertLines: checked })} />
              <Swatch label="Alert line color" color={prefs.alertLineColor} fallback="#787b86" variant="fill" disabled={!prefs.showAlertLines} onPick={(color) => set({ alertLineColor: color })} />
            </div>
            <Toggle {...fields} pref="onlyActiveAlerts" label="Only active alerts" />
          </Group>
          <Group title="Notifications">
            <div className={rowClass}>
              <Check label="Alert volume" checked={prefs.alertVolumeEnabled} onChange={(checked) => set({ alertVolumeEnabled: checked })} />
              <span className="flex items-center gap-3">
                <VolumeX aria-hidden="true" className="h-5 w-5 text-[#8a8f9a]" />
                <Slider label="Alert volume" value={Number(prefs.alertVolume) || 0} disabled={!prefs.alertVolumeEnabled} onChange={(value) => set({ alertVolume: String(value) })} />
              </span>
            </div>
            <div className={rowClass}>
              <span className="inline-flex items-center gap-1.5">
                <Check label="Automatically hide toasts" checked={prefs.autoHideToasts} onChange={(checked) => set({ autoHideToasts: checked })} />
                <HelpIcon title="Hide alert notification toasts automatically" />
              </span>
            </div>
          </Group>
        </>
      );
    case "events": {
      const sessionBreaksOn = activePlugins.includes("session-breaks");
      return (
        <>
          <Group title="Events">
            <div className={rowClass}>
              <div className="flex flex-col gap-1">
                <Check label="Ideas" checked={prefs.showIdeas} onChange={(checked) => set({ showIdeas: checked })} />
              </div>
              <span className="flex items-center gap-3">
                <DropdownField label="Ideas" value={prefs.ideasMode} options={IDEAS_OPTIONS} disabled={!prefs.showIdeas} onChange={(value) => set({ ideasMode: value })} />
                {/*
                  Real TradingView has NO visible "learn more" text link here:
                  the control is a grey "?" in a circle next to the "All ideas"
                  dropdown; hovering shows "Click here to learn more".
                */}
                <a
                  href="https://www.tradingview.com/support/solutions/43000694285/"
                  target="_blank"
                  rel="noreferrer"
                  title="Click here to learn more"
                  aria-label="Learn more about events"
                  className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full text-[#8a8f9a] hover:text-white"
                >
                  <CircleHelp aria-hidden="true" className="h-[18px] w-[18px]" />
                </a>
              </span>
            </div>
            <div className={rowClass}>
              <Check
                label="Session breaks"
                checked={sessionBreaksOn}
                onChange={(checked) => {
                  onTogglePlugin?.("session-breaks");
                  set({ sessionBreaks: checked });
                }}
              />
              <span className="flex items-center gap-3">
                <Swatch
                  label="Session breaks color"
                  color={prefs.sessionBreaksColor}
                  fallback="#2962ff"
                  variant="line"
                  disabled={!sessionBreaksOn}
                  line={{ width: prefs.sessionBreaksLineWidth, style: prefs.sessionBreaksLineStyle }}
                  onPick={(color) => set({ sessionBreaksColor: color })}
                  onLineChange={(line) => set({ sessionBreaksLineWidth: line.width, sessionBreaksLineStyle: line.style })}
                  showLineSample
                />
              </span>
            </div>
            <Toggle {...fields} pref="showEconomicEvents" label="Economic events" />
            <div className="pl-10">
              <Toggle {...fields} pref="onlyFutureEvents" label="Only future events" disabled={!prefs.showEconomicEvents} />
            </div>
            <div className="pl-10">
              <div className={rowClass}>
                <Check label="Events breaks" checked={prefs.eventsBreaks} disabled={!prefs.showEconomicEvents} onChange={(checked) => set({ eventsBreaks: checked })} />
                <span className="flex items-center gap-3">
                  <Swatch
                    label="Events breaks color"
                    color={prefs.eventsBreaksColor}
                    fallback="#787b86"
                    variant="line"
                    disabled={!prefs.showEconomicEvents || !prefs.eventsBreaks}
                    line={{ width: prefs.eventsBreaksLineWidth, style: prefs.eventsBreaksLineStyle }}
                    onPick={(color) => set({ eventsBreaksColor: color })}
                    onLineChange={(line) => set({ eventsBreaksLineWidth: line.width, eventsBreaksLineStyle: line.style })}
                    showLineSample
                  />
                </span>
              </div>
            </div>
            <Toggle {...fields} pref="showLatestNews" label="Latest news" />
            <Toggle {...fields} pref="newsNotification" label="News notification" />
          </Group>
        </>
      );
    }
  }
}

// ── Template menu ───────────────────────────────────────────────────────────
const TEMPLATES_KEY = "opencharts_chart_templates";
const LEGACY_PRESET_KEY = "opencharts_chart_settings_preset";
type SavedTemplates = Record<string, Partial<ChartPreferences>>;

function readLegacyPreset(): Patch | null {
  try {
    const value: unknown = JSON.parse(safeStorage.getItem(LEGACY_PRESET_KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      TEMPLATE_PREF_KEYS.flatMap((key) => (typeof fields[key] === typeof DEFAULT_CHART_PREFS[key] ? [[key, fields[key]]] : [])),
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
    set(Object.fromEntries(TEMPLATE_PREF_KEYS.map((key) => [key, DEFAULT_CHART_PREFS[key]])) as Patch);
    setOpen(false);
  };
  const saveTemplate = () => {
    const n = name.trim();
    if (!n) return;
    const patch = Object.fromEntries(TEMPLATE_PREF_KEYS.map((key) => [key, settings[key]]));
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
          "flex h-9 w-[150px] items-center justify-between rounded-full border px-3 text-[14px] text-[var(--settings-ink)]",
          open ? "border-[#2962ff] shadow-[0_0_0_1px_#2962ff]" : "border-[var(--settings-edge)]",
        )}
        style={{ background: "var(--settings-field)" }}
      >
        Template
        <ChevronDown aria-hidden="true" className={cn("h-4 w-4 text-[var(--settings-muted)] transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <Popup id="template-menu" anchorRef={btnRef} onClose={() => { setOpen(false); setSaving(false); }} width={220} preferAbove>
          <div className="p-1.5">
            <button type="button" onClick={applyDefaults} className="flex h-9 w-full items-center rounded-md px-3 text-left text-[14px] text-[var(--settings-ink)] hover:bg-white/5">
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
                  className="h-9 min-w-0 flex-1 rounded-md border border-[var(--settings-edge)] bg-[var(--settings-field)] px-2 text-[14px] text-white"
                />
                <button type="button" onClick={saveTemplate} className="h-9 shrink-0 rounded-full bg-white px-3 text-[13px] font-medium text-black hover:bg-[#e6e6e6]">
                  Save
                </button>
              </div>
            ) : (
              <button type="button" onClick={() => setSaving(true)} className="flex h-9 w-full items-center rounded-md px-3 text-left text-[14px] text-[var(--settings-ink)] hover:bg-white/5">
                Save as…
              </button>
            )}
            <div className="mx-2 my-1 h-px bg-[#2b2f3a]" />
            {names.length === 0 && <p className="px-3 py-2 text-[13px] text-[#8a8f9a]">No saved templates</p>}
            {names.map((n) => (
              <div key={n} className="flex items-center rounded-md hover:bg-white/5">
                <button
                  type="button"
                  onClick={() => {
                    set(templates[n] as Patch);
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
                  className="mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-md text-[13px] text-[#8a8f9a] hover:bg-white/10 hover:text-white"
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

function SettingsEditor({ prefs, isDark, activePlugins, onTogglePlugin, onClose, initialSection }: ChartSettingsDialogProps) {
  const drag = useDragOffset();
  const [section, setSection] = useState<Section>(initialSection ?? "symbol");
  const [draft, setDraft] = useState<Patch>({});
  const [pluginChanges, setPluginChanges] = useState<string[]>([]);
  const [error, setError] = useState("");
  // The prefs as they were when the dialog opened — Cancel restores these.
  const originalRef = useRef(prefs);
  const dialogRef = useRef<HTMLDivElement>(null);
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
  const setLocal = (patch: Patch) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError("");
  };
  // Live-apply: every change reaches the chart immediately, like TradingView.
  const set = (patch: Patch) => {
    setLocal(patch);
    updateChartPreferences(patch);
  };
  const togglePlugin = (id: string) => {
    onTogglePlugin?.(id);
    setPluginChanges((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  };

  const cancel = useCallback(() => {
    // Revert every live-applied change, then close.
    updateChartPreferences({ ...originalRef.current });
    for (const id of pluginChanges) onTogglePlugin?.(id);
    onClose();
  }, [pluginChanges, onTogglePlugin, onClose]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (dialogRef.current?.contains(t)) return;
      if (t.closest("[data-tv-popup]")) return;
      cancel();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // A popup is open: its own capture-phase handler closes it first.
      if (popupsRef.current.size > 0) return;
      e.stopPropagation();
      cancel();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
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
        }[field];
        setError(`${label} must be a whole number from ${min} to ${max}.`);
        setSection(field === "indicatorBackgroundOpacity" ? "status" : "canvas");
        return;
      }
    }
    if (!isValidPrecision(settings.pricePrecision)) {
      setError("Precision must be Default, Integer, a whole number from 0 to 15, or a fraction.");
      setSection("symbol");
      return;
    }
    if (settings.lockPriceToBarRatio && !(Number(settings.priceToBarRatio) > 0)) {
      setError("Price to bar ratio must be a number greater than 0.");
      setSection("scales");
      return;
    }
    // Flush anything that was only in the draft (e.g. the ratio textbox).
    if (Object.keys(draft).length) updateChartPreferences(draft);
    onClose();
  }

  // Portal the dialog to document.body (same `.opencharts` pattern as the
  // picker popups): `fixed inset-0` must be viewport-relative, not relative
  // to a transformed ancestor inside the chart panel — otherwise the dialog
  // can land off-centre instead of in the middle of the screen.
  return createPortal(
    <div className="opencharts nexus-settings-portal" data-theme={isDark ? "dark" : "light"}>
      <PopupContext.Provider value={popupApi}>
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Settings"
          style={{ ...drag.style, background: "var(--settings-surface)", color: "var(--settings-ink)", borderColor: "var(--settings-edge)" }}
          className="tv-plate tv-settings-v4 nexus-chart-settings flex h-[min(640px,calc(100dvh-32px))] w-[min(850px,calc(100vw-32px))] flex-col overflow-hidden"
        >
          <header onPointerDown={drag.onPointerDown} onDoubleClick={(e) => { if (!(e.target as Element).closest("button")) drag.reset(); }} title="Drag to move; double-click to center" className="nexus-settings-header nexus-dialog-grip flex h-[64px] shrink-0 items-center justify-between px-5">
            <div><h2 className="text-[18px] font-semibold">Settings</h2><p className="text-[11px] text-[var(--settings-muted)]">Chart appearance and workspace preferences · Build {document.querySelector<HTMLMetaElement>('meta[name="workstation-build"]')?.content ?? "development"}</p></div>
            <button
              type="button"
              aria-label="Close settings"
              onClick={cancel}
              className="grid h-8 w-8 place-items-center rounded-lg text-[var(--settings-muted)] hover:bg-white/5 hover:text-white focus:outline-none"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          </header>
          <div className="flex min-h-0 flex-1">
            <nav aria-label="Settings sections" className="nexus-settings-nav flex w-[205px] shrink-0 flex-col gap-1 overflow-y-auto p-3">
              {SECTIONS.map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={section === id}
                  onClick={() => setSection(id)}
                  className={cn(
                    "nexus-settings-tab flex min-h-10 shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-3 text-left text-[13px]",
                    section === id ? "font-medium" : "",
                  )}
                >
                  <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                  {label}
                </button>
              ))}
            </nav>
            <div key={section} className="tv-scroll nexus-settings-content min-h-0 min-w-0 flex-1 space-y-3 overflow-y-auto px-6 py-4">
              <h3 className="text-[15px] font-semibold">{SECTIONS.find((item) => item.id === section)?.label}</h3>
              {error && (
                <p role="alert" className="text-[14px] text-[#f23645]">
                  {error}
                </p>
              )}
              {/* The section reads the LIVE plugin list: toggling applies
                  immediately via onTogglePlugin (Cancel re-toggles to
                  revert), so a symmetric-difference view of the pending
                  changes would cancel the live toggle out and the checkbox
                  would never appear checked while the dialog is open. */}
              <SettingsSection
                section={section}
                prefs={settings}
                set={set}
                setLocal={setLocal}
                isDark={isDark}
                activePlugins={activePlugins}
                onTogglePlugin={onTogglePlugin ? togglePlugin : undefined}
              />
            </div>
          </div>
          <footer className="nexus-settings-footer flex h-[62px] shrink-0 items-center justify-between px-5">
            <TemplateMenu settings={settings} set={set} />
            <div className="ml-auto flex items-center gap-3">
              <button
                type="button"
                onClick={cancel}
                className="nexus-settings-cancel rounded-md border px-4 py-2 text-[13px]"
              >
                Cancel
              </button>
              <button type="button" onClick={apply} className="nexus-settings-apply rounded-md px-5 py-2 text-[13px] font-semibold">
                Ok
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
