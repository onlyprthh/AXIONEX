import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestAdapter } from "./test-adapter.ts";
import { __clearAdapter, setAdapter } from "@/adapter/registry";
import {
  LAST_KNOWN_MAX_AGE_MS,
  resetStatsPrimedForTests,
  useQuoteStats,
  useResolvedSymbol,
} from "../market/hooks.ts";
import {
  LAST_KNOWN_STATS_KEY,
  writeLastKnownStats,
} from "../market/lastKnownStats.ts";
import type { QuoteStats } from "../market/types.ts";
import { api } from "../services/api.ts";
import type { Symbol } from "../services/schemas.ts";
import { useAuthStore } from "../services/store.tsx";
import { pickAdoptedTemplate, type ChartTemplate } from "../services/api/chart-templates.ts";
import {
  getChartPreferencesFromStorage,
  previewChartPreferences,
  clearChartPreferencesPreview,
  updateChartPreferences,
  useChartPreferences,
} from "../hooks/useChartPreferences.ts";
import { readTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { syncedPrefsKey } from "../lib/syncedPrefs.ts";
import {
  isBackupEnabled,
  resetBackupStateForTests,
} from "../market/backupFailover.ts";
import { useWatchlist, WATCHLIST_UPDATED_EVENT } from "../pages/chart/shared.ts";
import { CATALOG_KEY } from "../pages/chart/watchlistCatalog.ts";

const EURUSD = "FX:EURUSD";
const GBPUSD = "FX:GBPUSD";
const USDJPY = "FX:USDJPY";

const base: QuoteStats = {
  symbol: EURUSD,
  last: 1.0871,
  change: -0.006,
  changePct: -0.55,
  prevClose: 1.0931,
  bid: 1.08713,
  ask: 1.08714,
  provider: "tvrelay",
  asOfMs: Date.now(),
};

const symbolInfo: Symbol = {
  id: EURUSD,
  name: "EURUSD",
  displayName: "Euro / U.S. Dollar",
  category: "forex",
  exchange: "FXCM",
  contractSize: 100000,
  tickSize: 0.00001,
  tickValue: 1,
  marginPercent: 0,
  maxLeverage: 0,
  commission: 0,
  swapLong: 0,
  swapShort: 0,
  tradingHoursStart: null,
  tradingHoursEnd: null,
  isActive: true,
};

function setupQueryClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper };
}

/** Dispatch a storage event the way another tab's write would arrive. */
function dispatchStorage(key: string) {
  let ev: Event;
  try {
    ev = new StorageEvent("storage", { key });
  } catch {
    ev = new Event("storage");
    Object.defineProperty(ev, "key", { value: key });
  }
  window.dispatchEvent(ev);
}

beforeEach(() => {
  localStorage.clear();
  setAdapter(createTestAdapter());
  resetStatsPrimedForTests();
});

afterEach(() => {
  localStorage.clear();
  __clearAdapter();
  resetBackupStateForTests();
  useAuthStore.setState({ user: null });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("pickAdoptedTemplate", () => {
  const tpl = (name: string, isDefault: boolean, updatedAt: string): ChartTemplate => ({
    id: name,
    name,
    layoutType: "SINGLE",
    isDefault,
    panels: [],
    updatedAt,
  });

  it("adopts the default when the active name is empty", () => {
    const templates = [
      tpl("Old", false, "2026-01-01T00:00:00.000Z"),
      tpl("Main", true, "2026-01-02T00:00:00.000Z"),
    ];
    expect(pickAdoptedTemplate(templates, "")?.name).toBe("Main");
  });

  it("adopts the most recently updated template when there is no default", () => {
    const templates = [
      tpl("Older", false, "2026-01-01T00:00:00.000Z"),
      tpl("Newer", false, "2026-02-01T00:00:00.000Z"),
    ];
    expect(pickAdoptedTemplate(templates, "Deleted layout")?.name).toBe("Newer");
  });

  it("adopts nothing when the active name already names a template, or there are none", () => {
    const templates = [tpl("Main", true, "2026-01-02T00:00:00.000Z")];
    expect(pickAdoptedTemplate(templates, "Main")).toBeNull();
    expect(pickAdoptedTemplate([], "")).toBeNull();
  });
});

describe("useQuoteStats across a watchlist switch", () => {
  it("serves the last-known cache for the new symbols instead of the stale placeholder batch", async () => {
    const { wrapper } = setupQueryClient();
    writeLastKnownStats({ [GBPUSD]: { ...base, symbol: GBPUSD, last: 1.302 } }, "relay");
    let resolveGbp!: (v: QuoteStats) => void;
    const gbpPending = new Promise<QuoteStats>((r) => {
      resolveGbp = r;
    });
    vi.spyOn(api, "getQuoteStats").mockImplementation((s: string) =>
      s === EURUSD ? Promise.resolve(base) : gbpPending,
    );
    const { result, rerender, unmount } = renderHook(
      ({ symbols }: { symbols: string[] }) => useQuoteStats(symbols),
      { wrapper, initialProps: { symbols: [EURUSD] } },
    );
    await waitFor(() => expect(result.current.stats[EURUSD]?.last).toBe(1.0871));
    // Switch lists while the new list's batch is still pending: the rows
    // fall back to the last-known cache for the new symbols instead of
    // rendering empty from the carried-over batch.
    rerender({ symbols: [GBPUSD] });
    expect(result.current.stats[GBPUSD]?.last).toBe(1.302);
    expect(result.current.lastKnown).toBe(true);
    await act(async () => {
      resolveGbp({ ...base, symbol: GBPUSD, last: 1.31 });
    });
    await waitFor(() => expect(result.current.lastKnown).toBe(false));
    expect(result.current.stats[GBPUSD]?.last).toBe(1.31);
    unmount();
  });

  it("drops last-known stats older than the 10-minute bound", () => {
    const { wrapper } = setupQueryClient();
    localStorage.setItem(
      LAST_KNOWN_STATS_KEY,
      JSON.stringify({
        savedAt: Date.now() - LAST_KNOWN_MAX_AGE_MS - 60_000,
        feedMode: "relay",
        stats: { [GBPUSD]: { ...base, symbol: GBPUSD, last: 1.302 } },
      }),
    );
    vi.spyOn(api, "getQuoteStats").mockReturnValue(new Promise(() => {}));
    const { result, unmount } = renderHook(() => useQuoteStats([GBPUSD]), { wrapper });
    expect(result.current.stats[GBPUSD]).toBeUndefined();
    expect(result.current.lastKnown).toBe(false);
    unmount();
  });

  it("surfaces a per-symbol poll failure and falls back to cache for that symbol only", async () => {
    const { wrapper } = setupQueryClient();
    writeLastKnownStats({ [GBPUSD]: { ...base, symbol: GBPUSD, last: 1.302 } }, "relay");
    vi.spyOn(api, "getQuoteStats").mockImplementation((s: string) =>
      s === EURUSD ? Promise.resolve(base) : Promise.reject(new Error("relay 502")),
    );
    const { result, unmount } = renderHook(() => useQuoteStats([EURUSD, GBPUSD]), { wrapper });
    await waitFor(() => expect(result.current.stats[EURUSD]?.last).toBe(1.0871));
    expect(result.current.stats[GBPUSD]?.last).toBe(1.302);
    expect(result.current.lastKnown).toBe(true);
    expect(result.current.error).toContain("relay 502");
    unmount();
  });

  it("re-runs the first-load stagger for symbols no batch has covered yet", async () => {
    const { wrapper } = setupQueryClient();
    let resolveJpy!: (v: QuoteStats) => void;
    const jpyPending = new Promise<QuoteStats>((r) => {
      resolveJpy = r;
    });
    vi.spyOn(api, "getQuoteStats").mockImplementation((s: string) =>
      s === EURUSD ? Promise.resolve(base) : jpyPending,
    );
    const resolve = vi.spyOn(api, "resolveSymbol").mockResolvedValue(symbolInfo);
    const { result, rerender, unmount } = renderHook(
      ({ symbols, target }: { symbols: string[]; target: string }) => {
        const stats = useQuoteStats(symbols);
        const resolved = useResolvedSymbol(target);
        return { stats, resolved };
      },
      { wrapper, initialProps: { symbols: [EURUSD], target: EURUSD } },
    );
    // The first batch primes EURUSD's resolve.
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(EURUSD));
    // Switch to a list whose batch is still pending: the new symbol's
    // resolve stays gated until that batch lands.
    rerender({ symbols: [USDJPY], target: USDJPY });
    await act(async () => {});
    expect(resolve).not.toHaveBeenCalledWith(USDJPY);
    await act(async () => {
      resolveJpy({ ...base, symbol: USDJPY, last: 150.1 });
    });
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(USDJPY));
    expect(result.current.stats.stats[USDJPY]?.last).toBe(150.1);
    unmount();
  });
});

describe("useWatchlist cross-tab sync", () => {
  const SEED = {
    lists: [
      {
        id: "tradingview",
        name: "My watchlist",
        kind: "flagged",
        sections: [{ section: "MAJORS", symbols: [EURUSD, GBPUSD] }],
      },
    ],
    activeId: "tradingview",
  };

  it("picks up another tab's catalog write via the storage event", () => {
    localStorage.setItem(CATALOG_KEY, JSON.stringify(SEED));
    const hook = renderHook(() => useWatchlist());
    expect(hook.result.current.lists.map((l) => l.id)).toEqual(["tradingview"]);
    const next = {
      ...SEED,
      lists: [
        ...SEED.lists,
        { id: "other-tab", name: "Other", kind: "created", sections: [{ section: "SECTION 1", symbols: [EURUSD] }] },
      ],
    };
    act(() => {
      localStorage.setItem(CATALOG_KEY, JSON.stringify(next));
      dispatchStorage(CATALOG_KEY);
    });
    expect(hook.result.current.lists.map((l) => l.id)).toContain("other-tab");
    hook.unmount();
  });

  it("sees another hook's save in the same tab via WATCHLIST_UPDATED_EVENT", () => {
    localStorage.setItem(CATALOG_KEY, JSON.stringify(SEED));
    const one = renderHook(() => useWatchlist());
    const two = renderHook(() => useWatchlist());
    let id: string | null = null;
    act(() => {
      id = one.result.current.createList("From one");
    });
    expect(id).not.toBeNull();
    expect(two.result.current.lists.map((l) => l.id)).toContain(id);
    expect(WATCHLIST_UPDATED_EVENT).toBe("axionex:watchlist-updated");
    one.unmount();
    two.unmount();
  });
});

describe("chart preferences two-tab repair", () => {
  it("re-applies a key another tab's stale write clobbered back to its previous value", () => {
    expect(getChartPreferencesFromStorage().theme).toBe("");
    act(() => updateChartPreferences({ theme: "dark" }));
    expect(getChartPreferencesFromStorage().theme).toBe("dark");
    expect(readTraderPrefs().theme).toBe("dark");
    // Tab B writes from a stale blob that never saw the theme change.
    act(() => {
      localStorage.setItem("trader_prefs", JSON.stringify({ sidePage: "watchlist" }));
      dispatchStorage("trader_prefs");
    });
    expect(readTraderPrefs().theme).toBe("dark");
    expect(getChartPreferencesFromStorage().theme).toBe("dark");
  });

  it("drops a stale settings preview when a persisted write moves the revision", () => {
    const { result, unmount } = renderHook(() => useChartPreferences());
    const before = result.current.showWicks;
    const owner = Symbol("sweep-test");
    act(() => previewChartPreferences(owner, { showWicks: !before }));
    expect(result.current.showWicks).toBe(!before);
    act(() => updateChartPreferences({ showWicks: before }));
    expect(result.current.showWicks).toBe(before);
    act(() => clearChartPreferencesPreview(owner));
    unmount();
  });
});

describe("backup toggle follows sign-in", () => {
  const REF = "sgnnvnvejarygpzydaqk";

  function fakeJwt(sub: string): string {
    const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `header.${payload}.signature`;
  }

  it("re-reads the stored toggle when the auth session's user changes", async () => {
    localStorage.setItem("tvBackupServers", "0");
    resetBackupStateForTests();
    expect(isBackupEnabled()).toBe(false);
    // Sign in: the token makes workspaceScope() resolve, and the synced
    // blob (written directly, with no prefs event) says backup is on.
    vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
    vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
    localStorage.setItem(
      `sb-${REF}-auth-token`,
      JSON.stringify({ access_token: fakeJwt("user-123"), refresh_token: "refresh" }),
    );
    const key = syncedPrefsKey();
    expect(key).not.toBeNull();
    localStorage.setItem(key!, JSON.stringify({ backupServers: "true" }));
    // The auth subscription was registered on module import; flush it.
    await act(async () => {});
    act(() => {
      useAuthStore.setState({ user: { id: "user-123" } as never });
    });
    expect(isBackupEnabled()).toBe(true);
  });
});
