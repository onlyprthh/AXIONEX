import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { safeStorage } from "../../lib/safe-storage.ts";
import type { WatchlistSection } from "../../market/index.ts";
import { isTimeframe, parseTimeframe } from "../../market/timeframes.ts";
import type { Timeframe } from "../trading/constants.ts";
import {
  getChartPreferencesFromStorage,
  updateChartPreferences,
  CHART_PREFS_UPDATED_EVENT,
  FAVORITE_PREF_KEYS,
  storedFavorites,
  legacyFavorites,
  type FavoriteStorageKey,
} from "../../hooks/useChartPreferences.ts";
import {
  activeList,
  CATALOG_KEY,
  deleteCatalogList,
  reorderSections,
  reorderSymbols,
  loadCatalogFromCloud,
  nextCopyName,
  nextSectionName,
  readCatalog,
  renameCatalogList,
  renameCatalogSection,
  renameCloudWatchlist,
  syncCatalogToCloud,
  writeCatalog,
  type WatchlistCatalog,
  type WatchlistList,
} from "./watchlistCatalog.ts";
import { SYNC_REMOTE_EVENT, watchlistsCollection } from "../../services/persistence.ts";
import { isPersistenceActive, ownerId } from "../../services/persistence.ts";

/** Debounce for watchlist-catalog cloud writes (list edits come in bursts). */
const CATALOG_SYNC_DEBOUNCE_MS = 800;

/** Hooks and constants shared by the chart page's components. */

export function useDismiss<T extends HTMLElement>(open: boolean, onClose: () => void, ignoreOutsideSelector?: string): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ignoreOutsideSelector && e.target instanceof Element && e.target.closest(ignoreOutsideSelector)) return;
      if (ref.current && !ref.current.contains(e.target as Node)) close.current();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Escape closes the open popup only; it must not also reach the chart
      // (which would deselect the drawing), as on TradingView.
      e.stopPropagation();
      close.current();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, ignoreOutsideSelector]);
  return ref;
}

/** How TradingView labels an interval on its toolbar button: 45m, 2h, D, W, M, 3M. */
export function intervalShort(tf: Timeframe): string {
  const p = parseTimeframe(tf);
  if (!p) return tf;
  if (p.unit === "m" || p.unit === "h") return tf;
  const letter = p.unit.toUpperCase();
  return p.n === 1 ? letter : `${p.n}${letter}`;
}

/** TradingView's spelled-out interval: "1 minute", "45 minutes", "12 months". */
export function intervalLong(tf: Timeframe): string {
  const p = parseTimeframe(tf);
  if (!p) return tf;
  const word = { m: "minute", h: "hour", d: "day", w: "week", M: "month" }[p.unit];
  return `${p.n} ${word}${p.n === 1 ? "" : "s"}`;
}

/**
 * TradingView's date ranges and the interval each one switches to (measured on
 * tradingview.com: 1D→1m, 5D→5m, 1M→30m, 3M→1h, 6M→2h, YTD/1Y→D, 5Y→W,
 * All→M).
 */
export const DATE_RANGES: { label: string; title: string; timeframe: Timeframe; seconds: number | "ytd" | "all" }[] = [
  { label: "1D", title: "1 day in 1 minute intervals", timeframe: "1m", seconds: 86_400 },
  { label: "5D", title: "5 days in 5 minutes intervals", timeframe: "5m", seconds: 5 * 86_400 },
  { label: "1M", title: "1 month in 30 minutes intervals", timeframe: "30m", seconds: 30 * 86_400 },
  { label: "3M", title: "3 months in 1 hour intervals", timeframe: "1h", seconds: 91 * 86_400 },
  { label: "6M", title: "6 months in 2 hours intervals", timeframe: "2h", seconds: 182 * 86_400 },
  { label: "YTD", title: "Year to day in 1 day intervals", timeframe: "1d", seconds: "ytd" },
  { label: "1Y", title: "1 year in 1 day intervals", timeframe: "1d", seconds: 365 * 86_400 },
  { label: "5Y", title: "5 years in 1 week intervals", timeframe: "1w", seconds: 5 * 365 * 86_400 },
  { label: "All", title: "All data in 1 month intervals", timeframe: "1M", seconds: "all" },
];

export type DateRange = (typeof DATE_RANGES)[number];

const WATCHLIST_KEY = "tv_watchlist_v1";

/** Dispatched by useWatchlist's save() so other hooks/tabs re-read the catalog. */
export const WATCHLIST_UPDATED_EVENT = "axionex:watchlist-updated";

/** The user's watchlist catalogues (TradingView's "Watchlists" dialog), kept in this browser. */
export function useWatchlist() {
  const [catalog, setCatalog] = useState<WatchlistCatalog>(readCatalog);
  const catalogRef = useRef(catalog);
  // Keep the ref in step after render (async callbacks read it); writing
  // it during render would break React's render guarantees.
  useEffect(() => {
    catalogRef.current = catalog;
  });
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncInFlight = useRef(0);
  const renamingRef = useRef(false);
  const save = (next: WatchlistCatalog, sync = true) => {
    catalogRef.current = next;
    setCatalog(next);
    writeCatalog(next);
    // The legacy single-list key stays in sync so an older build still sees the active list.
    safeStorage.setItem(WATCHLIST_KEY, JSON.stringify(activeList(next).sections));
    // Notify other tabs (via the storage event the write above fires)
    // and other hooks in this tab that the catalog changed, so a
    // cross-tab edit is never invisible.
    if (typeof window !== "undefined") window.dispatchEvent(new Event(WATCHLIST_UPDATED_EVENT));
    // Sync the user's own lists to the cloud (debounced; hotlists never upload).
    if (sync && isPersistenceActive()) {
      if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
      const owner = ownerId();
      syncTimerRef.current = setTimeout(() => {
        syncTimerRef.current = null;
        if (ownerId() !== owner || catalogRef.current !== next) return;
        syncInFlight.current++;
        void syncCatalogToCloud(next).finally(() => { syncInFlight.current--; });
      }, CATALOG_SYNC_DEBOUNCE_MS);
    }
  };
  // On mount, merge the cloud lists in (signed in only). Local-only lists
  // are preserved and uploaded, so nothing is lost by signing in.
  useEffect(() => {
    if (!isPersistenceActive()) return;
    let cancelled = false;
    void (async () => {
      const before = catalogRef.current;
      const owner = ownerId();
      const merged = await loadCatalogFromCloud(before);
      if (cancelled || ownerId() !== owner || renamingRef.current || catalogRef.current !== before || syncTimerRef.current || syncInFlight.current) return;
      if (JSON.stringify(merged) !== JSON.stringify(catalogRef.current)) {
        catalogRef.current = merged;
        setCatalog(merged);
        writeCatalog(merged);
        safeStorage.setItem(WATCHLIST_KEY, JSON.stringify(activeList(merged).sections));
      }
      syncInFlight.current++;
      void syncCatalogToCloud(merged).finally(() => { syncInFlight.current--; });
    })();
    return () => {
      cancelled = true;
    };
    // Once, on mount — the remote listener below handles later changes.
  }, []);
  // A change on another device re-merges the cloud lists in.
  useEffect(() => {
    const onRemote = (ev: Event) => {
      const detail = (ev as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table !== "watchlists" && !detail?.poll) return;
      if (!isPersistenceActive() || renamingRef.current || syncTimerRef.current || syncInFlight.current) return;
      const before = catalogRef.current;
      const owner = ownerId();
      void loadCatalogFromCloud(before).then((merged) => {
        if (ownerId() !== owner || renamingRef.current || catalogRef.current !== before || syncTimerRef.current || syncInFlight.current) return;
        if (JSON.stringify(merged) === JSON.stringify(catalogRef.current)) return;
        catalogRef.current = merged;
        setCatalog(merged);
        writeCatalog(merged);
        safeStorage.setItem(WATCHLIST_KEY, JSON.stringify(activeList(merged).sections));
      });
    };
    window.addEventListener(SYNC_REMOTE_EVENT, onRemote);
    return () => window.removeEventListener(SYNC_REMOTE_EVENT, onRemote);
  }, []);
  // A change in another tab (storage event) or another hook in this tab
  // (WATCHLIST_UPDATED_EVENT, dispatched by save()) re-reads the catalog
  // from disk and merges it in — the same shape as the remote handler
  // above, minus the cloud round-trip: the catalog on disk is already
  // the new truth. Without this listener a second tab's edits were
  // invisible until a reload, and this tab's own stale render closure
  // could overwrite them on its next save.
  useEffect(() => {
    const onLocal = (ev: Event) => {
      if (ev.type === "storage") {
        const key = (ev as StorageEvent).key;
        if (typeof key === "string" && key !== CATALOG_KEY && key !== WATCHLIST_KEY) return;
      }
      if (renamingRef.current || syncTimerRef.current || syncInFlight.current) return;
      const next = readCatalog();
      if (JSON.stringify(next) === JSON.stringify(catalogRef.current)) return;
      catalogRef.current = next;
      setCatalog(next);
    };
    window.addEventListener("storage", onLocal);
    window.addEventListener(WATCHLIST_UPDATED_EVENT, onLocal);
    return () => {
      window.removeEventListener("storage", onLocal);
      window.removeEventListener(WATCHLIST_UPDATED_EVENT, onLocal);
    };
  }, []);
  const list = activeList(catalog);
  const sections = list.sections;
  const symbols = useMemo(() => sections.flatMap((s) => s.symbols), [sections]);
  const saveSections = (nextSections: WatchlistSection[]) => {
    const latest = catalogRef.current;
    const active = activeList(latest);
    save({
      ...latest,
      lists: latest.lists.map((l) => (l.id === active.id ? { ...l, sections: nextSections } : l)),
    });
  };
  return {
    sections,
    symbols,
    /** All lists (flagged, created, hotlists) and the active one. */
    lists: catalog.lists,
    activeList: list,
    activeId: catalog.activeId,
    setActive: (id: string) => {
      const latest = catalogRef.current;
      if (latest.lists.some((l) => l.id === id)) save({ ...latest, activeId: id });
    },
    createList: (name: string): string | null => {
      const latest = catalogRef.current;
      const trimmed = name.trim();
      if (!trimmed || latest.lists.some((l) => l.name.toLowerCase() === trimmed.toLowerCase())) return null;
      const id = `list-${Date.now().toString(36)}`;
      const created: WatchlistList = { id, name: trimmed, kind: "created", sections: [{ section: "SECTION 1", symbols: [] }] };
      save({ lists: [...latest.lists, created], activeId: id });
      return id;
    },
    copyList: (id: string) => {
      const latest = catalogRef.current;
      const src = latest.lists.find((l) => l.id === id);
      if (!src) return;
      const copy: WatchlistList = {
        id: `list-${Date.now().toString(36)}`,
        name: nextCopyName(latest, src.name),
        kind: "created",
        sections: src.sections.map((s) => ({ ...s, symbols: [...s.symbols] })),
      };
      save({ lists: [...latest.lists, copy], activeId: copy.id });
    },
    renameList: async (id: string, name: string): Promise<boolean> => {
      if (renamingRef.current) return false;
      const before = catalogRef.current;
      const next = renameCatalogList(before, id, name);
      if (!next) return false;
      const previous = before.lists.find(l => l.id === id)!;
      const renamed = next.lists.find(l => l.id === id)!;
      if (previous.name === renamed.name) return true;
      const owner = ownerId();
      if (!owner) { save(next); return true; }
      if (!isPersistenceActive() || syncInFlight.current) return false;
      renamingRef.current = true;
      try {
        if (syncTimerRef.current) { clearTimeout(syncTimerRef.current); syncTimerRef.current = null; }
        // Flush pending section/symbol changes before changing the name key.
        const flushed = await syncCatalogToCloud(before);
        if (!flushed || ownerId() !== owner) return false;
        const ok = await renameCloudWatchlist(previous, renamed, before.activeId === id);
        if (!ok || ownerId() !== owner) {
          // An unacknowledged rename may already have a durable outbox
          // entry and local tombstone. Reconcile the actual collection
          // before another UI save can resurrect its previous name.
          if (ownerId() === owner) {
            const current = catalogRef.current;
            const reconciled = await loadCatalogFromCloud(current);
            if (ownerId() === owner && catalogRef.current === current) save(reconciled, false);
          }
          return false;
        }
        const current = catalogRef.current;
        const updated = renameCatalogList(current, id, name);
        if (!updated) return false;
        save(updated);
        return true;
      } finally { renamingRef.current = false; }
    },
    renameSection: (id: string, previous: string, name: string): boolean => {
      if (renamingRef.current) return false;
      const next = renameCatalogSection(catalogRef.current, id, previous, name);
      if (!next) return false;
      save(next);
      return true;
    },
    addSection: (id: string) => {
      const latest = catalogRef.current;
      save({
        ...latest,
        lists: latest.lists.map((l) =>
          l.id === id ? { ...l, sections: [...l.sections, { section: nextSectionName(l), symbols: [] }] } : l,
        ),
      });
    },
    clearList: (id: string) => {
      const latest = catalogRef.current;
      save({
        ...latest,
        lists: latest.lists.map((l) =>
          l.id === id ? { ...l, sections: [{ section: "SECTION 1", symbols: [] }] } : l,
        ),
      });
    },
    /** Append uploaded symbols the app knows to the active list's last section. Returns how many were added. */
    uploadSymbols: (known: string[]): number => {
      const latest = catalogRef.current;
      const active = activeList(latest);
      const existing = new Set(active.sections.flatMap((s) => s.symbols));
      const fresh = known.filter((s) => !existing.has(s));
      if (fresh.length === 0) return 0;
      const next = active.sections.map((s) => ({ ...s, symbols: [...s.symbols] }));
      if (next.length === 0) next.push({ section: "SECTION 1", symbols: [] });
      next[next.length - 1]!.symbols.push(...fresh);
      saveSections(next);
      return fresh.length;
    },
    add: (symbol: string) => {
      const latest = catalogRef.current;
      const current = activeList(latest);
      if (current.sections.some(s => s.symbols.includes(symbol))) return;
      const next = current.sections.map(s => ({ ...s, symbols: [...s.symbols] }));
      if (!next.length) next.push({ section: "SYMBOLS", symbols: [] });
      next[next.length - 1]!.symbols.push(symbol);
      save({ ...latest, lists: latest.lists.map(l => l.id === current.id ? { ...l, sections: next } : l) });
    },
    remove: (symbol: string) =>
      saveSections(
        sections.map((s) => ({ ...s, symbols: s.symbols.filter((x) => x !== symbol) })),
      ),
    /**
     * Delete a list, like on TradingView: the list disappears locally at
     * once, and the cloud row is tombstoned so it stays deleted on every
     * device (the same tombstone protocol as renames). Hotlists are
     * presets and never delete; the last user-owned list cannot be
     * deleted — the panel always has at least one list. Returns false
     * when the list cannot be deleted.
     */
    deleteList: (id: string): boolean => {
      const latest = catalogRef.current;
      const target = latest.lists.find((l) => l.id === id);
      if (!target || target.kind === "hotlist") return false;
      const next = deleteCatalogList(latest, id);
      if (!next) return false;
      save(next);
      // Tombstone the cloud row so a later load cannot resurrect it; the
      // local tombstone in the collection cache already suppresses it
      // here, and the outbox carries the delete when sync is available.
      if (isPersistenceActive()) void watchlistsCollection.deleteByKey(`name:${target.name}`);
      return true;
    },
    /**
     * Move a section one step up/down inside a list. Uses the pure
     * `reorderSections` helper and saves through the same path as every
     * other watchlist edit, so the order syncs like everything else.
     * Moving the first section up (or the last down) is a no-op.
     */
    moveSection: (listId: string, section: string, direction: -1 | 1) => {
      const latest = catalogRef.current;
      const target = latest.lists.find((l) => l.id === listId);
      if (!target) return;
      const from = target.sections.findIndex((s) => s.section === section);
      if (from < 0) return;
      const to = from + direction;
      if (to < 0 || to >= target.sections.length) return;
      const next = reorderSections(target.sections, from, to);
      save({
        ...latest,
        lists: latest.lists.map((l) => (l.id === listId ? { ...l, sections: next } : l)),
      });
    },
    /**
     * Move a symbol one step up/down inside its own section of the active
     * list. Same save path as every other edit, so the order syncs.
     * Moving the first symbol up (or the last down) is a no-op.
     */
    moveSymbol: (symbol: string, direction: -1 | 1) => {
      const latest = catalogRef.current;
      const current = activeList(latest).sections;
      const sectionIndex = current.findIndex((s) => s.symbols.includes(symbol));
      if (sectionIndex < 0) return;
      const section = current[sectionIndex]!;
      const from = section.symbols.indexOf(symbol);
      const to = from + direction;
      if (to < 0 || to >= section.symbols.length) return;
      const nextSymbols = reorderSymbols(section.symbols, from, to);
      saveSections(
        current.map((s, i) => (i === sectionIndex ? { ...s, symbols: nextSymbols } : s)),
      );
    },
  };
}

/** Decimals that suit a price, when the instrument's tick size is unknown.
 * Symbol-aware callers must use `priceDigitsFor` (`src/lib/price-digits.ts`)
 * instead — it applies this heuristic only when neither a tick size nor a
 * recognisable symbol name is known, so a known instrument never falls
 * back to it. Kept for the magnitude fallback itself (and its test). */
export function priceDigits(v: number, tickDigits?: number): number {
  // Only a real integer digit count is honoured. A tick SIZE (0.00001)
  // is not a digit count — passing one used to be returned verbatim, and
  // toLocaleString floored it to 0 decimals, so EURUSD rendered as "1".
  // Use digitsFromTickSize to convert a step to decimals first.
  if (tickDigits != null && Number.isInteger(tickDigits) && tickDigits >= 0 && tickDigits <= 20) {
    return tickDigits;
  }
  const a = Math.abs(v);
  if (a >= 1000) return 2;
  if (a >= 10) return 2;
  if (a >= 1) return 3;
  if (a >= 0.01) return 4;
  return 6;
}

/**
 * Decimals for a price step: a 0.00001 tick is 5 decimals, 0.01 is 2,
 * 1 is 0, 0.25 is 2. Returns undefined when the step is unknown, so the
 * caller falls back to the magnitude heuristic in priceDigits.
 */
export function digitsFromTickSize(tickSize?: number | null): number | undefined {
  if (tickSize == null || !Number.isFinite(tickSize) || tickSize <= 0) return undefined;
  for (let d = 0; d <= 10; d++) {
    const scaled = tickSize * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
  }
  return 10;
}

/** Both toolbar and keyboard interval controls read the same owner-scoped
 * preference snapshot. No second device-local interval store is written. */
function useSyncedIntervals(key: "customIntervals" | "pinnedIntervals"): Timeframe[] {
  const read = () => getChartPreferencesFromStorage()[key].filter(isTimeframe);
  const [intervals, setIntervals] = useState<Timeframe[]>(read);
  useEffect(() => {
    const refresh = () => setIntervals(getChartPreferencesFromStorage()[key].filter(isTimeframe));
    refresh();
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [key]);
  return intervals;
}

export function useCustomIntervals(): [Timeframe[], (next: Timeframe[]) => void] {
  const list = useSyncedIntervals("customIntervals");
  const update = (next: Timeframe[]) => {
    updateChartPreferences({ customIntervals: [...new Set(next.filter(isTimeframe))] });
  };
  return [list, update];
}

export function usePinnedIntervals() {
  const intervals = useSyncedIntervals("pinnedIntervals");
  const toggle = (tf: Timeframe) => {
    const latest = getChartPreferencesFromStorage().pinnedIntervals.filter(isTimeframe);
    const next = latest.includes(tf) ? latest.filter(item => item !== tf) : [...latest, tf];
    updateChartPreferences({ pinnedIntervals: next });
  };
  return { intervals, toggle };
}

export function useFavorites(key: FavoriteStorageKey) {
  const pref = FAVORITE_PREF_KEYS[key];
  const [favorites, setFavorites] = useState<string[]>(() => storedFavorites(pref) ?? legacyFavorites(key));
  useEffect(() => {
    const refresh = () => setFavorites(storedFavorites(pref) ?? legacyFavorites(key));
    refresh();
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [key, pref]);
  const save = (next: string[]) => updateChartPreferences({ [pref]: next });
  const toggle = (item: string) => {
    const latest = storedFavorites(pref) ?? legacyFavorites(key);
    save(latest.includes(item) ? latest.filter(f => f !== item) : [...latest, item]);
  };
  const move = (item: string, target: string) => {
    const latest = storedFavorites(pref) ?? legacyFavorites(key);
    const from = latest.indexOf(item), to = latest.indexOf(target);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...latest];
    next.splice(from, 1);
    next.splice(to, 0, item);
    save(next);
  };
  return { favorites, toggle, move };
}
