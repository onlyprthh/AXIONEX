import { AlarmClock, CalendarDays, CandlestickChart, GripVertical, Layers3, List, Paintbrush, TrendingUp, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  CHART_NUMBER_LIMITS,
  DEFAULT_CHART_PREFS,
  TEMPLATE_PREF_KEYS,
  type ChartPreferences,
  updateChartPreferences,
} from "../../hooks/useChartPreferences.ts";
import { useDragOffset } from "../../hooks/useDragOffset.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import { cn } from "../../lib/utils.ts";
import { baseHex } from "../chart/colors.ts";
import { useDismiss } from "../chart/shared.ts";
import { CHART_COLORS } from "./constants.ts";

export interface ChartSettingsDialogProps {
  open: boolean;
  onClose: () => void;
  prefs: ChartPreferences;
  isDark: boolean;
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
  onOpenNewsConfig: () => void;
  hasAccount: boolean;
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
type BooleanPreference = { [K in keyof ChartPreferences]: ChartPreferences[K] extends boolean ? K : never }[keyof ChartPreferences];
type StringPreference = { [K in keyof ChartPreferences]: ChartPreferences[K] extends string ? K : never }[keyof ChartPreferences];
type Patch = Partial<ChartPreferences>;
type SettingsFields = { prefs: ChartPreferences; set: (patch: Patch) => void };

const RESET_KEYS = {
  symbol: [
    "showCandleBody", "colorByPreviousClose", "showCandleBorders", "showWicks", "candleUpColor", "candleDownColor",
    "candleBorderUpColor", "candleBorderDownColor", "candleWickUpColor", "candleWickDownColor", "pricePrecision",
  ],
  status: [
    "showSymbolLogo", "showSymbolTitle", "showMarketStatus", "showOhlcLegend", "showBarChange", "showLegendVolume", "showQuoteButtons",
  ],
  scales: ["alignPriceLabels", "showCountdown", "showBidLine", "showAskLine", "colorBidLine", "colorAskLine"],
  canvas: [
    "showGrid", "showVerticalGrid", "showHorizontalGrid", "showWatermark", "showAxisBorders", "showVolume",
    "colorBackground", "colorGrid", "colorCrosshair", "colorScaleText", "scaleFontSize", "topMargin", "bottomMargin", "rightMargin",
  ],
  trading: [
    "overlayPositionsOnChart", "colorPositionLong", "colorPositionShort", "colorOrderLine", "colorTpLine", "colorSlLine",
    "challengeOverlay", "challengeDailyLossLine", "challengeMaxDrawdownLine", "challengeProfitTargetLine",
  ],
  alerts: ["showAlertToasts", "playAlertSound"],
  events: [],
} satisfies Record<Section, readonly (keyof ChartPreferences)[]>;

const PRESET_KEY = "opencharts_chart_settings_preset";
const rowClass = "flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/60 px-2 py-2 last:border-b-0";

function readPreset(): Patch | null {
  try {
    const value: unknown = JSON.parse(safeStorage.getItem(PRESET_KEY) ?? "null");
    if (!value || typeof value !== "object") return null;
    const fields = value as Record<string, unknown>;
    return Object.fromEntries(
      TEMPLATE_PREF_KEYS.flatMap((key) => typeof fields[key] === typeof DEFAULT_CHART_PREFS[key] ? [[key, fields[key]]] : []),
    );
  } catch {
    return null;
  }
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="border-b border-border pb-2 text-xs font-semibold text-muted-foreground">{title}</h4>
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
    <label className={cn("inline-flex items-center gap-2 text-sm", disabled && "opacity-50")}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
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
      <Check label={label} checked={prefs[pref]} disabled={disabled} onChange={(checked) => set({ [pref]: checked })} />
    </div>
  );
}

function Swatch({ label, pref, fallback, prefs, set }: SettingsFields & {
  label: string;
  pref: StringPreference;
  fallback: string;
}) {
  const color = prefs[pref] || fallback;
  const pickerColor = baseHex(color);
  return (
    <label className="relative h-8 w-10 overflow-hidden rounded-md border border-border bg-background focus-within:ring-2 focus-within:ring-primary" style={{ backgroundColor: color }}>
      <input
        type="color"
        aria-label={label}
        title={label}
        value={/^#[0-9a-f]{6}$/i.test(pickerColor) ? pickerColor : "#000000"}
        onChange={(event) => set({ [pref]: event.target.value })}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  );
}

function Color({ label, ...props }: Parameters<typeof Swatch>[0]) {
  return (
    <div className={rowClass}>
      <span className="text-sm">{label}</span>
      <Swatch {...props} label={label} />
    </div>
  );
}

function Numeric({ label, pref, unit, placeholder, prefs, set }: SettingsFields & {
  label: string;
  pref: keyof typeof CHART_NUMBER_LIMITS;
  unit?: string;
  placeholder?: string;
}) {
  const { min, max } = CHART_NUMBER_LIMITS[pref];
  return (
    <label className={rowClass}>
      <span className="text-sm">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="number"
          aria-label={label}
          value={prefs[pref]}
          min={min}
          max={max}
          step={1}
          placeholder={placeholder}
          onChange={(event) => set({ [pref]: event.target.value })}
          className="w-24 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
        />
        {unit && <span className="w-7 text-xs text-muted-foreground">{unit}</span>}
      </span>
    </label>
  );
}

const CANDLE_ROWS = [
  { label: "Body", toggle: "showCandleBody", up: "candleUpColor", down: "candleDownColor", fallbackUp: "upColor", fallbackDown: "downColor" },
  { label: "Borders", toggle: "showCandleBorders", up: "candleBorderUpColor", down: "candleBorderDownColor", fallbackUp: "borderUpColor", fallbackDown: "borderDownColor" },
  { label: "Wicks", toggle: "showWicks", up: "candleWickUpColor", down: "candleWickDownColor", fallbackUp: "wickUpColor", fallbackDown: "wickDownColor" },
] as const;

const STATUS_ROWS = [
  ["showSymbolLogo", "Symbol logo"],
  ["showSymbolTitle", "Symbol title"],
  ["showMarketStatus", "Market status"],
  ["showOhlcLegend", "Chart values (OHLC)"],
  ["showBarChange", "Bar change"],
  ["showLegendVolume", "Volume value"],
  ["showQuoteButtons", "Buy and sell buttons"],
] as const;

function SettingsSection({ section, prefs, set, isDark, hasAccount, activePlugins, onTogglePlugin, onOpenNewsConfig }: SettingsFields & {
  section: Section;
  isDark: boolean;
  hasAccount: boolean;
  activePlugins: string[];
  onTogglePlugin?: (id: string) => void;
  onOpenNewsConfig: () => void;
}) {
  const fields = { prefs, set };
  const theme = isDark ? CHART_COLORS.dark : CHART_COLORS.light;
  switch (section) {
    case "symbol":
      return (
        <>
          <Group title="Candles">
            <Toggle {...fields} pref="colorByPreviousClose" label="Color bars by previous close" />
            <div className="flex justify-end gap-3 px-2 pt-2 text-[11px] text-muted-foreground">
              <span className="w-10 text-center">Rising</span>
              <span className="w-10 text-center">Falling</span>
            </div>
            {CANDLE_ROWS.map(({ label, toggle, up, down, fallbackUp, fallbackDown }) => (
              <div key={toggle} className={rowClass}>
                <Check label={label} checked={prefs[toggle]} onChange={(checked) => set({ [toggle]: checked })} />
                <div className="flex items-center gap-3">
                  <Swatch {...fields} label={`Rising candle ${label.toLowerCase()}`} pref={up} fallback={theme.candles[fallbackUp]} />
                  <Swatch {...fields} label={`Falling candle ${label.toLowerCase()}`} pref={down} fallback={theme.candles[fallbackDown]} />
                </div>
              </div>
            ))}
          </Group>
          <Group title="Price display">
            <Numeric {...fields} label="Precision" pref="pricePrecision" placeholder="Default" />
          </Group>
        </>
      );
    case "status":
      return <Group title="Instrument">{STATUS_ROWS.map(([pref, label]) => <Toggle key={pref} {...fields} pref={pref} label={label} />)}</Group>;
    case "scales":
      return (
        <Group title="Price labels and lines">
          <Toggle {...fields} pref="alignPriceLabels" label="No overlapping labels" />
          <Toggle {...fields} pref="showCountdown" label="Countdown to bar close" />
          <Toggle {...fields} pref="showBidLine" label="Bid line" />
          <Color {...fields} pref="colorBidLine" label="Bid line color" fallback={theme.bidLine} />
          <Toggle {...fields} pref="showAskLine" label="Ask line" />
          <Color {...fields} pref="colorAskLine" label="Ask line color" fallback={theme.askLine} />
        </Group>
      );
    case "canvas":
      return (
        <>
          <Group title="Chart appearance">
            <Color {...fields} pref="colorBackground" label="Background" fallback={theme.background} />
            <Toggle {...fields} pref="showVerticalGrid" label="Vertical grid lines" />
            <Toggle {...fields} pref="showHorizontalGrid" label="Horizontal grid lines" />
            <Color {...fields} pref="colorGrid" label="Grid color" fallback={theme.grid} />
            <Color {...fields} pref="colorCrosshair" label="Crosshair" fallback={theme.crosshair} />
            <Toggle {...fields} pref="showWatermark" label="Symbol watermark" />
            <Toggle {...fields} pref="showVolume" label="Volume bars" />
          </Group>
          <Group title="Axes">
            <Color {...fields} pref="colorScaleText" label="Axis text color" fallback={theme.text} />
            <Numeric {...fields} pref="scaleFontSize" label="Axis text size" unit="px" />
            <Toggle {...fields} pref="showAxisBorders" label="Axis borders" />
          </Group>
          <Group title="Margins">
            <Numeric {...fields} pref="topMargin" label="Top margin" unit="%" />
            <Numeric {...fields} pref="bottomMargin" label="Bottom margin" unit="%" />
            <Numeric {...fields} pref="rightMargin" label="Right margin" unit="bars" placeholder="Auto" />
          </Group>
        </>
      );
    case "trading":
      return (
        <>
          <Group title="Positions and orders">
            <Toggle {...fields} pref="overlayPositionsOnChart" label="Show positions and orders" />
            <Color {...fields} pref="colorPositionLong" label="Long position" fallback={theme.positionLong} />
            <Color {...fields} pref="colorPositionShort" label="Short position" fallback={theme.positionShort} />
            <Color {...fields} pref="colorOrderLine" label="Pending order" fallback={theme.orderLine} />
            <Color {...fields} pref="colorTpLine" label="Take profit" fallback={theme.tpLine} />
            <Color {...fields} pref="colorSlLine" label="Stop loss" fallback={theme.slLine} />
          </Group>
          <Group title="Account challenge levels">
            <Toggle {...fields} pref="challengeOverlay" label="Show challenge levels" />
            <Toggle {...fields} pref="challengeDailyLossLine" label="Daily loss limit" disabled={!prefs.challengeOverlay} />
            <Toggle {...fields} pref="challengeMaxDrawdownLine" label="Max drawdown" disabled={!prefs.challengeOverlay} />
            <Toggle {...fields} pref="challengeProfitTargetLine" label="Profit target" disabled={!prefs.challengeOverlay} />
          </Group>
          {!hasAccount && <p className="text-xs text-muted-foreground">Select an account to display its challenge levels.</p>}
        </>
      );
    case "alerts":
      return (
        <Group title="Chart price alerts">
          <Toggle {...fields} pref="showAlertToasts" label="Show alert notifications" />
          <Toggle {...fields} pref="playAlertSound" label="Play alert sound" />
        </Group>
      );
    case "events":
      return (
        <>
          <Group title="Sessions">
            {([["session-breaks", "Session breaks"], ["session", "Session highlighting"]] as const).map(([id, label]) => (
              <div key={id} className={rowClass}>
                <Check label={label} checked={activePlugins.includes(id)} disabled={!onTogglePlugin} onChange={() => onTogglePlugin?.(id)} />
              </div>
            ))}
          </Group>
          <Group title="News">
            <div className={rowClass}>
              <button type="button" onClick={onOpenNewsConfig} className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-secondary">Configure news overlay</button>
            </div>
          </Group>
        </>
      );
  }
}

export function ChartSettingsDialog(props: ChartSettingsDialogProps) {
  return props.open ? <SettingsEditor {...props} /> : null;
}

function SettingsEditor({ prefs, isDark, activePlugins, onTogglePlugin, onOpenNewsConfig, hasAccount, onClose }: ChartSettingsDialogProps) {
  const [section, setSection] = useState<Section>("symbol");
  const [draft, setDraft] = useState<Patch>({});
  const [pluginChanges, setPluginChanges] = useState<string[]>([]);
  const [preset, setPreset] = useState(readPreset);
  const [error, setError] = useState("");
  const drag = useDragOffset();
  const dialogRef = useDismiss<HTMLDivElement>(true, onClose);
  const settings = { ...prefs, ...draft };
  const set = (patch: Patch) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError("");
  };
  const changedPlugins = activePlugins.filter((id) => !pluginChanges.includes(id))
    .concat(pluginChanges.filter((id) => !activePlugins.includes(id)));
  const resetKeys = RESET_KEYS[section];
  const sectionLabel = SECTIONS.find(({ id }) => id === section)!.label;

  function apply() {
    for (const [key, { min, max }] of Object.entries(CHART_NUMBER_LIMITS)) {
      const field = key as keyof typeof CHART_NUMBER_LIMITS;
      const value = settings[field];
      if (value === "" && (field === "rightMargin" || field === "pricePrecision")) continue;
      if (value === "" || !Number.isInteger(Number(value)) || Number(value) < min || Number(value) > max) {
        const label = { scaleFontSize: "Axis text size", topMargin: "Top margin", bottomMargin: "Bottom margin", rightMargin: "Right margin", pricePrecision: "Precision" }[field];
        setError(`${label} must be a whole number from ${min} to ${max}.`);
        setSection(field === "pricePrecision" ? "symbol" : "canvas");
        return;
      }
    }
    if (Object.keys(draft).length) updateChartPreferences(draft);
    for (const id of pluginChanges) onTogglePlugin?.(id);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-[90] grid place-items-center bg-black/30 p-3 sm:p-6">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Chart settings"
        className="flex h-[min(690px,calc(100dvh-24px))] w-full max-w-[800px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl sm:max-h-[calc(100dvh-48px)]"
        style={drag.style}
      >
        <header onPointerDown={drag.onPointerDown} className="flex shrink-0 cursor-grab items-center justify-between border-b border-border px-4 py-3.5 active:cursor-grabbing sm:px-6">
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <GripVertical aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
            Chart settings
          </h2>
          <button type="button" aria-label="Close chart settings" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav aria-label="Chart settings sections" className="flex shrink-0 gap-1 overflow-auto border-b border-border bg-secondary/25 p-2 sm:w-48 sm:flex-col sm:border-b-0 sm:border-r sm:p-3">
            {SECTIONS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                aria-pressed={section === id}
                onClick={() => setSection(id)}
                className={cn(
                  "flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-md border px-2.5 py-2 text-left text-xs sm:text-sm",
                  section === id ? "border-primary/30 bg-primary/10 text-foreground" : "border-transparent text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
                {label}
              </button>
            ))}
          </nav>
          <div key={section} className="tv-scroll min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4 sm:px-6 sm:py-5">
            <h3 className="text-lg font-semibold">{sectionLabel}</h3>
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <SettingsSection
              section={section}
              prefs={settings}
              set={set}
              isDark={isDark}
              hasAccount={hasAccount}
              activePlugins={changedPlugins}
              onTogglePlugin={onTogglePlugin && ((id) => setPluginChanges((ids) => ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]))}
              onOpenNewsConfig={() => {
                onClose();
                onOpenNewsConfig();
              }}
            />
          </div>
        </div>
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-3 sm:px-6">
          <select
            aria-label="Template"
            value=""
            onChange={(event) => {
              switch (event.target.value) {
                case "save": {
                  const next = Object.fromEntries(TEMPLATE_PREF_KEYS.map((key) => [key, settings[key]]));
                  safeStorage.setItem(PRESET_KEY, JSON.stringify(next));
                  setPreset(next);
                  break;
                }
                case "load":
                  if (preset) set(preset);
                  break;
                case "reset":
                  set(Object.fromEntries(resetKeys.map((key) => [key, DEFAULT_CHART_PREFS[key]])));
                  break;
              }
            }}
            className="max-w-44 rounded-md border border-border bg-background px-2 py-1.5 text-sm"
          >
            <option value="">Template</option>
            <option value="load" disabled={!preset}>Load local preset</option>
            <option value="save">Save local preset</option>
            <option value="reset" disabled={!resetKeys.length}>Reset this section</option>
          </select>
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-sm hover:bg-secondary">Cancel</button>
            <button type="button" onClick={apply} className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90">Apply</button>
          </div>
        </footer>
      </div>
    </div>
  );
}
