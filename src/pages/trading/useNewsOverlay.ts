import {
  useState,
  useEffect,
  useMemo,
  useRef,
  type RefObject,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { IChartApi, CandlestickData, Time } from "lightweight-charts";
import { useEconomicCalendar, type EconomicCalendarEvent } from "../../services/queries.ts";
import { type NewsOverlayConfig } from "./constants.ts";
import { extractCurrencies } from "./utils.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefJson,
  writeSyncedPref,
} from "../../lib/syncedPrefs.ts";
import { chartClockFor } from "../../lib/chart-time.ts";

const NEWS_CONFIG_KEY = "newsOverlayConfig";

const DEFAULT_NEWS_CONFIG: NewsOverlayConfig = {
  enabled: true,
  lineColor: "#ef4444",
  showPast: true,
  showFuture: true,
  showHigh: true,
  showMedium: false,
  showLow: false,
};

function readNewsConfig(): NewsOverlayConfig {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const saved = readSyncedPrefJson<NewsOverlayConfig | null>("newsOverlay", NEWS_CONFIG_KEY, null);
  if (saved && typeof saved === "object") return { ...DEFAULT_NEWS_CONFIG, ...saved };
  return { ...DEFAULT_NEWS_CONFIG };
}

// ── Types ────────────────────────────────────────────────────

export interface NewsPopupState {
  event: EconomicCalendarEvent;
  x: number;
  y: number;
}

export interface UseNewsOverlayReturn {
  newsConfig: NewsOverlayConfig;
  setNewsConfig: Dispatch<SetStateAction<NewsOverlayConfig>>;
  showNewsConfigDialog: boolean;
  setShowNewsConfigDialog: Dispatch<SetStateAction<boolean>>;
  newsPopup: NewsPopupState | null;
  setNewsPopup: Dispatch<SetStateAction<NewsPopupState | null>>;
}

// ── Hook ─────────────────────────────────────────────────────

export interface NewsOverlayBreaks {
  /** Settings → Events → "Events breaks": draw the vertical lines. */
  enabled: boolean;
  /** Override colour for every event line ("" = per-impact colour). */
  color: string;
  width: number;
  /** "solid" | "dashed" | "dotted". */
  style: string;
}

// ── Hook ────────────────────────────────────────────────────

export function useNewsOverlay(
  containerRef: RefObject<HTMLDivElement | null>,
  chartRef: RefObject<IChartApi | null>,
  selectedSymbol: string,
  isDark: boolean,
  chartData: CandlestickData<Time>[],
  breaks?: NewsOverlayBreaks,
): UseNewsOverlayReturn {
  const [newsConfig, setNewsConfig] = useState<NewsOverlayConfig>(readNewsConfig);
  const [showNewsConfigDialog, setShowNewsConfigDialog] = useState(false);
  const [newsPopup, setNewsPopup] = useState<NewsPopupState | null>(null);
  const newsMarkersRef = useRef<HTMLDivElement[]>([]);

  // Persist news config (cloud row + per-device fallback). The first run
  // is skipped: it would echo the just-read value into the prefs blob and
  // look like a local edit to the cloud merge.
  const persistedRef = useRef(false);
  useEffect(() => {
    if (!persistedRef.current) {
      persistedRef.current = true;
      return;
    }
    safeStorage.setItem(NEWS_CONFIG_KEY, JSON.stringify(newsConfig));
    writeSyncedPref("newsOverlay", JSON.stringify(newsConfig));
  }, [newsConfig]);

  // A cloud restore on a fresh browser lands after this hook first read
  // the config — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const next = readNewsConfig();
      setNewsConfig((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  // Past/future filtering needs a clock. Keep it in state on a one-minute
  // cadence rather than reading Date.now() inside the memo: render stays pure
  // and the split between past and future events actually refreshes over time.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

  // Extract currency pair from symbol
  const symbolCurrencies = useMemo(() => extractCurrencies(selectedSymbol), [selectedSymbol]);
  const { data: rawCalendarData } = useEconomicCalendar(symbolCurrencies);

  // Filter events based on config
  const calendarEvents = useMemo(() => {
    if (!newsConfig.enabled) return [];
    const now = nowMs;
    return (rawCalendarData || []).filter((e: EconomicCalendarEvent) => {
      if (e.impact === "high" && !newsConfig.showHigh) return false;
      if (e.impact === "medium" && !newsConfig.showMedium) return false;
      if (e.impact === "low" && !newsConfig.showLow) return false;
      const eventTime = new Date(e.time).getTime();
      if (eventTime < now && !newsConfig.showPast) return false;
      if (eventTime > now && !newsConfig.showFuture) return false;
      return true;
    });
  }, [rawCalendarData, newsConfig, nowMs]);

  // Render news markers on chart (vertical lines + flag icons)
  useEffect(() => {
    const container = containerRef.current;
    const chart = chartRef.current;
    if (!container || !chart || !newsConfig.enabled || calendarEvents.length === 0) {
      newsMarkersRef.current.forEach((el) => el.remove());
      newsMarkersRef.current = [];
      return;
    }

    newsMarkersRef.current.forEach((el) => el.remove());
    newsMarkersRef.current = [];

    const timeScale = chart.timeScale();
    const lineColor = newsConfig.lineColor || "#ef4444";

    const hexToRgba = (hex: string, alpha: number) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return `rgba(${r},${g},${b},${alpha})`;
    };

    const impactColor = (impact: string) => {
      if (impact === "high") return lineColor;
      if (impact === "medium") return "#f59e0b";
      return "#6b7280";
    };

    const renderMarkers = () => {
      newsMarkersRef.current.forEach((el) => el.remove());
      newsMarkersRef.current = [];

      const containerRect = container.getBoundingClientRect();

      for (const ev of calendarEvents) {
        // This pane's own clock, not the last-active pane's global shift.
        const eventTimeSec = chartClockFor(chart).to(Math.floor(new Date(ev.time).getTime() / 1000));
        const x = timeScale.timeToCoordinate(
          eventTimeSec as Parameters<typeof timeScale.timeToCoordinate>[0],
        );
        if (x === null || x < 0 || x > containerRect.width) continue;

        const color = breaks?.color || impactColor(ev.impact);

        // Settings → Events → "Events breaks": the vertical line. When the
        // breaks are off the flag still shows, only the line is hidden.
        if (breaks === undefined || breaks.enabled) {
          const line = document.createElement("div");
          line.style.position = "absolute";
          line.style.left = `${x}px`;
          line.style.top = "0";
          line.style.bottom = "28px";
          const lineWidth = breaks ? Math.max(1, Math.min(4, breaks.width || 1)) : 1;
          line.style.width = `${lineWidth}px`;
          const lineStyle = breaks?.style ?? "dashed";
          if (lineStyle === "solid") {
            line.style.backgroundColor = hexToRgba(color, 0.5);
          } else if (lineStyle === "dotted") {
            line.style.backgroundImage = `repeating-linear-gradient(to bottom, ${hexToRgba(color, 0.5)} 0px, ${hexToRgba(color, 0.5)} 1px, transparent 1px, transparent 5px)`;
          } else {
            line.style.backgroundImage = `repeating-linear-gradient(to bottom, ${hexToRgba(color, 0.5)} 0px, ${hexToRgba(color, 0.5)} 4px, transparent 4px, transparent 8px)`;
          }
          line.style.pointerEvents = "none";
          line.style.zIndex = "5";
          container.appendChild(line);
          newsMarkersRef.current.push(line);
        }

        const flag = document.createElement("div");
        flag.style.position = "absolute";
        flag.style.left = `${x - 10}px`;
        flag.style.bottom = "30px";
        flag.style.width = "20px";
        flag.style.height = "20px";
        flag.style.borderRadius = "50%";
        flag.style.display = "flex";
        flag.style.alignItems = "center";
        flag.style.justifyContent = "center";
        flag.style.fontSize = "11px";
        flag.style.fontWeight = "700";
        flag.style.cursor = "pointer";
        flag.style.zIndex = "6";
        flag.style.transition = "transform 0.15s ease, box-shadow 0.15s ease";
        flag.style.border = "2px solid";
        flag.style.backgroundColor = hexToRgba(color, 0.2);
        flag.style.borderColor = hexToRgba(color, 0.7);
        flag.style.color = color;
        flag.textContent = ev.currency.slice(0, 2);
        flag.title = `${ev.event} (${ev.currency})`;

        flag.addEventListener("mouseenter", () => {
          flag.style.transform = "scale(1.2)";
          flag.style.boxShadow = `0 0 8px ${hexToRgba(color, 0.4)}`;
        });
        flag.addEventListener("mouseleave", () => {
          flag.style.transform = "scale(1)";
          flag.style.boxShadow = "none";
        });

        flag.addEventListener("click", (e) => {
          e.stopPropagation();
          const rect = flag.getBoundingClientRect();
          const containerPos = container.getBoundingClientRect();
          setNewsPopup({
            event: ev,
            x: rect.left - containerPos.left + rect.width / 2,
            y: rect.top - containerPos.top - 8,
          });
        });

        container.appendChild(flag);
        newsMarkersRef.current.push(flag);
      }
    };

    renderMarkers();

    const onVisibleRangeChange = () => renderMarkers();
    timeScale.subscribeVisibleLogicalRangeChange(onVisibleRangeChange);

    const resizeObserver = new ResizeObserver(() => renderMarkers());
    resizeObserver.observe(container);

    return () => {
      timeScale.unsubscribeVisibleLogicalRangeChange(onVisibleRangeChange);
      resizeObserver.disconnect();
      newsMarkersRef.current.forEach((el) => el.remove());
      newsMarkersRef.current = [];
    };
    // chartRef/containerRef are stable refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendarEvents, newsConfig, isDark, chartData, breaks?.enabled, breaks?.color, breaks?.width, breaks?.style]);

  // Close news popup when clicking elsewhere
  useEffect(() => {
    if (!newsPopup) return;
    const handleClick = () => setNewsPopup(null);
    window.addEventListener("click", handleClick);
    return () => window.removeEventListener("click", handleClick);
  }, [newsPopup]);

  return {
    newsConfig,
    setNewsConfig,
    showNewsConfigDialog,
    setShowNewsConfigDialog,
    newsPopup,
    setNewsPopup,
  };
}
