import { BarChart3, Check, Search, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { MEASURE_TOOLS } from "../../lib/chart-plugins/drawing-tools/measuretools.ts";
import { INDICATOR_REGISTRY, type IndicatorType } from "../../lib/indicators.ts";
import { safeStorage } from "../../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefJson,
  writeSyncedPref,
} from "../../lib/syncedPrefs.ts";
import { cn } from "../../lib/utils.ts";
import { Modal } from "./ui.tsx";

const FAVORITES_KEY = "opencharts_indicator_favorites";
const FILTERS = ["Indicators", "Favorites", "On chart", "Volume profiles"] as const;
const PROFILE_TOOLS = ["frvp", "avp"] as const;
type ProfileTool = (typeof PROFILE_TOOLS)[number];

function readFavorites(): IndicatorType[] {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const stored: unknown = readSyncedPrefJson("indicatorFavorites", FAVORITES_KEY, null);
  try {
    if (Array.isArray(stored)) return INDICATOR_REGISTRY.filter(({ type }) => stored.includes(type)).map(({ type }) => type);
  } catch {
    // The library starts with no favorites if saved data is invalid.
  }
  return [];
}

export function IndicatorsDialog({
  open,
  active,
  onToggle,
  onSelectProfile,
  onClose,
}: {
  open: boolean;
  active: IndicatorType[];
  onToggle: (type: IndicatorType) => void;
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
  const indicators = INDICATOR_REGISTRY.filter(({ label, type }) =>
    matches(label, type) &&
    (filter !== "Favorites" || favorites.includes(type)) &&
    (filter !== "On chart" || active.includes(type)),
  ).sort((a, b) => a.label.localeCompare(b.label));
  const showingProfiles = filter === "Volume profiles";
  const toggleFavorite = (type: IndicatorType) => {
    const next = favorites.includes(type) ? favorites.filter((item) => item !== type) : [...favorites, type];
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
        )) : indicators.map(({ type, label }) => {
          const onChart = active.includes(type);
          const favorite = favorites.includes(type);
          const favoriteLabel = favorite ? `Remove ${label} from favorites` : `Add ${label} to favorites`;
          return (
            <div key={type} className="flex min-h-10 items-center gap-1 rounded-lg border border-border">
              <button
                type="button"
                aria-pressed={onChart}
                onClick={() => onToggle(type)}
                className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-l-lg px-3 py-2 text-left text-sm hover:bg-secondary"
              >
                <span className="flex-1">{label}</span>
                {onChart && <Check aria-hidden="true" className="h-4 w-4 shrink-0 text-primary" />}
              </button>
              <button
                type="button"
                aria-label={favoriteLabel}
                title={favoriteLabel}
                aria-pressed={favorite}
                onClick={() => toggleFavorite(type)}
                className="mr-1 grid h-8 w-8 shrink-0 place-items-center rounded-md hover:bg-secondary"
              >
                <Star aria-hidden="true" className={cn("h-4 w-4", favorite ? "fill-warning text-warning" : "text-muted-foreground")} />
              </button>
            </div>
          );
        })}
        {(showingProfiles ? profiles.length : indicators.length) === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {q ? "No results" : filter === "Favorites" ? "No favorite indicators yet" : "No indicators on the chart"}
          </p>
        )}
      </div>
    </Modal>
  );
}
