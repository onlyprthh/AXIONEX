import { BarChart3, Check, Search, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { MEASURE_TOOLS } from "../../lib/chart-plugins/drawing-tools/measuretools.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefJson,
  writeSyncedPref,
} from "../../lib/syncedPrefs.ts";
import { cn } from "../../lib/utils.ts";
import { Modal } from "./ui.tsx";

const FAVORITES_KEY = "opencharts_indicator_favorites";
const FILTERS = ["Indicators", "Favorites", "Volume profiles"] as const;
const PROFILE_TOOLS = ["frvp", "avp"] as const;
type ProfileTool = (typeof PROFILE_TOOLS)[number];

// The Indicators section holds exactly two indicators: Volume and Session
// Breaks. The other library indicators were removed at the owner's order
// (A-015): the dialog — the only place indicators can be added — no longer
// lists them. Their compute modules stay for the rendering engine
// (useIndicators / indicator worker); Technicals has its own implementations
// and is unaffected. A stored favorite of a removed indicator simply drops
// out. Volume stays in the section (A-031): it is the volume indicator,
// listed with its TradingView name "Volume · Ticks".
const SESSION_BREAKS_ID = "SESSION_BREAKS";
const SESSION_BREAKS_LABEL = "Session Breaks";
const VOLUME_ID = "VOLUME";
const VOLUME_LABEL = "Volume";
const VOLUME_SUB = "Volume · Ticks";
const INDICATOR_IDS = [VOLUME_ID, SESSION_BREAKS_ID] as const;

function readFavorites(): string[] {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const stored: unknown = readSyncedPrefJson("indicatorFavorites", FAVORITES_KEY, null);
  try {
    if (Array.isArray(stored))
      return stored.filter((item): item is string => typeof item === "string" && (INDICATOR_IDS as readonly string[]).includes(item));
  } catch {
    // The library starts with no favorites if saved data is invalid.
  }
  return [];
}

export function IndicatorsDialog({
  open,
  sessionBreaksActive,
  onToggleSessionBreaks,
  volumeActive,
  onToggleVolume,
  onSelectProfile,
  onClose,
}: {
  open: boolean;
  sessionBreaksActive: boolean;
  onToggleSessionBreaks: () => void;
  volumeActive: boolean;
  onToggleVolume: () => void;
  onSelectProfile: (type: ProfileTool) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("Indicators");
  const [favorites, setFavorites] = useState(readFavorites);
  // A cloud restore on a fresh browser lands after this dialog first read
  // the favorites — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const next = readFavorites();
      setFavorites((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);
  const q = query.trim().toLowerCase();
  const matches = (...terms: string[]) => terms.some((term) => term.toLowerCase().includes(q));
  const profiles = PROFILE_TOOLS.filter((type) => matches(MEASURE_TOOLS[type].name));
  // Volume and Session Breaks are the only indicators in the library. Each
  // behaves like any other indicator row (click to toggle, check when on,
  // star to favorite) — the on/off state itself lives in the showVolume /
  // sessionBreaks prefs, exactly as the legend rows already toggle them.
  const indicatorRows = [
    { id: VOLUME_ID, label: VOLUME_LABEL, sub: VOLUME_SUB, active: volumeActive, onToggle: onToggleVolume },
    { id: SESSION_BREAKS_ID, label: SESSION_BREAKS_LABEL, sub: null, active: sessionBreaksActive, onToggle: onToggleSessionBreaks },
  ].filter(
    (row) =>
      matches(row.label, row.sub ?? "") &&
      (filter !== "Favorites" || favorites.includes(row.id)),
  );
  const showingProfiles = filter === "Volume profiles";
  const toggleFavorite = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter((f) => f !== id) : [...favorites, id];
    setFavorites(next);
    safeStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
    writeSyncedPref("indicatorFavorites", JSON.stringify(next));
  };

  return (
    <Modal open={open} title="Indicator library" onClose={onClose} width={640} height="min(490px, calc(100vh - 110px))">
      <div className="shrink-0 space-y-3 px-5 pb-3">
        <label className="flex h-10 items-center gap-2 rounded-lg border border-border px-3 focus-within:border-primary">
          <Search aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
          <input
            autoFocus
            aria-label="Search indicators"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name"
            className="min-w-0 flex-1 border-0 bg-transparent px-0 text-sm outline-none ring-0 focus:ring-0"
          />
        </label>
        <div role="group" aria-label="Library filter" className="flex flex-wrap items-center gap-1.5">
          {FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={filter === option}
              onClick={() => setFilter(option)}
              className={cn("rounded-md px-2.5 py-1.5 text-xs", filter === option ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-secondary hover:text-foreground")}
            >
              {option}
            </button>
          ))}
        </div>
      </div>
      <div className="tv-scroll min-h-0 flex-1 space-y-1.5 overflow-y-auto border-t border-border px-5 py-3">
        {showingProfiles ? profiles.map((type) => (
          <button
            key={type}
            type="button"
            onClick={() => onSelectProfile(type)}
            className="flex min-h-10 w-full items-center gap-3 rounded-lg border border-border px-3 text-left text-sm hover:bg-secondary"
          >
            <BarChart3 aria-hidden="true" className="h-4 w-4 shrink-0" />
            <span className="flex-1">{MEASURE_TOOLS[type].name}</span>
            <span className="text-xs text-muted-foreground">Draw on chart</span>
          </button>
        )) : indicatorRows.map((row) => {
          const favorite = favorites.includes(row.id);
          const favoriteLabel = favorite ? `Remove ${row.label} from favorites` : `Add ${row.label} to favorites`;
          return (
            <div key={row.id} className="flex min-h-10 items-center gap-1 rounded-lg border border-border">
              <button
                type="button"
                aria-pressed={row.active}
                onClick={() => row.onToggle()}
                className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-l-lg px-3 py-2 text-left text-sm hover:bg-secondary"
              >
                <span className="flex-1">
                  {row.label}
                  {row.sub && <span className="ml-2 text-xs text-muted-foreground">{row.sub}</span>}
                </span>
                {row.active && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />}
              </button>
              <button
                type="button"
                aria-label={favoriteLabel}
                title={favoriteLabel}
                aria-pressed={favorite}
                onClick={() => toggleFavorite(row.id)}
                className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-md hover:bg-secondary"
              >
                <Star aria-hidden="true" className={cn("h-4 w-4", favorite ? "fill-warning text-warning" : "text-muted-foreground")} />
              </button>
            </div>
          );
        })}
        {(showingProfiles ? profiles.length : indicatorRows.length) === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {q ? "No results" : "No favorite indicators yet"}
          </p>
        )}
      </div>
    </Modal>
  );
}
