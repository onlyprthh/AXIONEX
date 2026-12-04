import { describe, expect, it } from "vitest";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";
import { DEFAULT_WATCHLIST } from "../market/config.ts";
import {
  DEFAULT_DISPLAY_PREFS,
  CATALOG_KEY,
  HOTLIST_NAMES,
  defaultCatalog,
  deleteCatalogList,
  displayNameFor,
  groupSymbols,
  mergeCatalogRows,
  normaliseUploadedSymbol,
  parseUpload,
  readCatalog,
  readDisplayPrefs,
  renameCatalogList,
  renameCatalogSection,
} from "../pages/chart/watchlistCatalog.ts";

describe("watchlist catalogues", () => {
  it("starts on the My watchlist list with the full default watchlist", () => {
    const catalog = defaultCatalog();
    expect(catalog.activeId).toBe("tradingview");
    const list = catalog.lists.find((l) => l.id === "tradingview");
    expect(list?.name).toBe("My watchlist");
    expect(list?.sections).toEqual(DEFAULT_WATCHLIST);
  });

  it("has the flagged Red list with 2 symbols", () => {
    const catalog = defaultCatalog();
    const red = catalog.lists.find((l) => l.name === "Red list");
    expect(red?.kind).toBe("flagged");
    expect(red?.sections[0]?.symbols).toHaveLength(2);
  });

  it("has the 9 US-Exchanges hotlists in TradingView's order", () => {
    expect(HOTLIST_NAMES).toEqual([
      "Volume Gainers",
      "Percent Change Gainers",
      "Percent Change Losers",
      "Percent Range Gainers",
      "Percent Range Losers",
      "Gap Gainers",
      "Gap Losers",
      "Percent Gap Gainers",
      "Percent Gap Losers",
    ]);
    const catalog = defaultCatalog();
    const hotlists = catalog.lists.filter((l) => l.kind === "hotlist").map((l) => l.name);
    expect(hotlists).toEqual([...HOTLIST_NAMES]);
    // Every hotlist seed is a symbol the app can quote (NASDAQ/NYSE, Yahoo-mappable).
    for (const l of catalog.lists.filter((x) => x.kind === "hotlist")) {
      expect(l.sections[0]?.symbols.length).toBeGreaterThan(0);
      for (const s of l.sections[0]?.symbols ?? []) {
        expect(s).toMatch(/^(NASDAQ|NYSE):[A-Z]+$/);
      }
    }
  });
});

describe("watchlist upload", () => {
  it("keeps symbols the app knows and skips the rest", () => {
    const { known, skipped } = parseUpload("NASDAQ:AAPL\nFX:EURUSD\nAAPL\nNOT A SYMBOL\n\nBTCUSD\nUNKNOWN:XYZ\n");
    expect(known).toEqual(["NASDAQ:AAPL", "FX:EURUSD", "BTCUSD"]);
    expect(skipped).toContain("NOT A SYMBOL");
    expect(skipped).toContain("UNKNOWN:XYZ");
  });

  it("normalises bare tickers to NASDAQ and rejects junk", () => {
    expect(normaliseUploadedSymbol("msft")).toBe("NASDAQ:MSFT");
    expect(normaliseUploadedSymbol("FX:EURUSD")).toBe("FX:EURUSD");
    expect(normaliseUploadedSymbol("")).toBeNull();
    expect(normaliseUploadedSymbol("!!!")).toBeNull();
  });
});

describe("watchlist group by", () => {
  const sections = [
    { section: "SECTION 1", symbols: ["FX:EURUSD", "NASDAQ:AAPL", "BINANCE:BTCUSDT"] },
    { section: "SECTION 2", symbols: ["FX:GBPUSD", "NYSE:BA"] },
  ];
  it("keeps custom sections by default", () => {
    expect(groupSymbols(sections, "custom")).toEqual([
      { group: "SECTION 1", symbols: ["FX:EURUSD", "NASDAQ:AAPL", "BINANCE:BTCUSDT"] },
      { group: "SECTION 2", symbols: ["FX:GBPUSD", "NYSE:BA"] },
    ]);
  });
  it("flattens with No group", () => {
    expect(groupSymbols(sections, "none")).toEqual([
      { group: "SYMBOLS", symbols: ["FX:EURUSD", "NASDAQ:AAPL", "BINANCE:BTCUSDT", "FX:GBPUSD", "NYSE:BA"] },
    ]);
  });
  it("regroups by exchange, currency and symbol type", () => {
    expect(groupSymbols(sections, "exchange").map((g) => g.group)).toEqual(["BINANCE", "FX", "NASDAQ", "NYSE"]);
    expect(groupSymbols(sections, "currency").map((g) => g.group)).toEqual(["USD"]);
    expect(groupSymbols(sections, "symbolType").map((g) => g.group)).toEqual(["Crypto", "Forex", "Stock"]);
  });
});

describe("watchlist columns-menu defaults", () => {
  it("matches the TradingView screenshot defaults", () => {
    expect(DEFAULT_DISPLAY_PREFS).toEqual({
      tableView: false,
      groupBy: "custom",
      columns: { last: true, change: true, changePct: true, volume: false, extendedHours: false },
      showLogo: true,
      symbolMode: "symbol",
    });
    expect(readDisplayPrefs()).toEqual(DEFAULT_DISPLAY_PREFS);
  });

  it("shows display names for known symbols and falls back to the ticker", () => {
    expect(displayNameFor("NASDAQ:AAPL")).toBe("Apple Inc.");
    expect(displayNameFor("FX:EURUSD")).toBe("Euro / U.S. Dollar");
    expect(displayNameFor("NASDAQ:ZZZZ")).toBe("ZZZZ");
  });
});

describe("Alerts settings defaults", () => {
  it("has all four Alerts checkboxes unchecked, volume at 0.5", () => {
    expect(DEFAULT_CHART_PREFS.showAlertLines).toBe(false);
    expect(DEFAULT_CHART_PREFS.onlyActiveAlerts).toBe(false);
    expect(DEFAULT_CHART_PREFS.alertVolumeEnabled).toBe(false);
    expect(DEFAULT_CHART_PREFS.alertVolume).toBe("50");
    expect(DEFAULT_CHART_PREFS.autoHideToasts).toBe(false);
  });
});


describe("watchlist rename", () => {  it("retains the local editor and selected list identity when the server supplies its UUID", () => {
    const local = defaultCatalog();
    const at = "2026-11-28T00:00:00Z";
    const rows = [{ id: "cloud-tv", user_id: "owner", name: "TradingView", symbols: ["FX:EURUSD"], groups: [{ name: "FOREX", symbols: ["FX:EURUSD"] }], is_default: true, created_at: at, updated_at: at, revision: 1, deleted_at: null }];
    const merged = mergeCatalogRows(local, rows, new Set());
    expect(merged.activeId).toBe("tradingview");
    expect(renameCatalogList(merged, "tradingview", "Majors")?.lists.find(l => l.id === "tradingview")?.name).toBe("Majors");
    expect(renameCatalogSection(merged, "tradingview", "FOREX", "Core")?.lists.find(l => l.id === "tradingview")?.sections[0]?.section).toBe("Core");
  });
  it("renames a created list without losing its sections or active selection", () => {
    const catalog = defaultCatalog();
    const next = renameCatalogList(catalog, "tradingview", " FX Majors ")!;
    expect(next.activeId).toBe("tradingview");
    expect(next.lists.find(l => l.id === "tradingview")).toMatchObject({ name: "FX Majors", sections: DEFAULT_WATCHLIST });
    expect(catalog.lists.find(l => l.id === "tradingview")?.name).toBe("My watchlist");
    expect(renameCatalogList(catalog, "tradingview", "red list")).toBeNull();
    expect(renameCatalogList(catalog, "tradingview", " ")).toBeNull();
    // Flagged lists rename like on TradingView (the Red list keeps its
    // flagged kind); hotlists are presets and never rename.
    expect(renameCatalogList(catalog, "red", "Other")?.lists.find(l => l.id === "red")).toMatchObject({ name: "Other", kind: "flagged" });
    expect(renameCatalogList(catalog, "hotlist-1", "Other")).toBeNull();
  });
  it("renames a section in place and preserves its symbols", () => {
    const catalog = defaultCatalog();
    const next = renameCatalogSection(catalog, "tradingview", "SECTION 1", "Majors")!;
    expect(next.lists.find(l => l.id === "tradingview")?.sections[0]).toEqual({ section: "Majors", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:XAUUSD", "FX:AUDUSD", "FX:USDCAD", "BINANCE:BTCUSDT", "BINANCE:ETHUSDT", "BINANCE:SOLUSDT", "NASDAQ:AAPL", "NASDAQ:MSFT", "NASDAQ:NVDA", "SP:SPX", "NASDAQ:NDX", "FX_IDC:XAGUSD", "TVC:DXY"] });
    expect(renameCatalogSection(catalog, "tradingview", "missing", "Majors")).toBeNull();
    expect(renameCatalogSection(catalog, "tradingview", "SECTION 1", "")).toBeNull();
  });
});

describe("watchlist delete", () => {
  it("deletes a created list and moves the active list to the next owned list", () => {
    const catalog = defaultCatalog();
    const withExtra = { ...catalog, lists: [...catalog.lists, { id: "forex", name: "forex", kind: "created" as const, sections: [] }], activeId: "forex" };
    const next = deleteCatalogList(withExtra, "forex")!;
    expect(next.lists.map((l) => l.id)).not.toContain("forex");
    expect(next.activeId).toBe("tradingview");
    expect(next.lists.filter((l) => l.kind === "hotlist")).toHaveLength(9);
  });

  it("deletes the flagged Red list, but never a hotlist or the last owned list", () => {
    const catalog = defaultCatalog();
    expect(deleteCatalogList(catalog, "red")?.lists.map((l) => l.id)).not.toContain("red");
    expect(deleteCatalogList(catalog, "hotlist-1")).toBeNull();
    // After the Red list is gone, the default list is the last owned
    // list and is kept; the panel always has at least one list.
    const onlyDefault = deleteCatalogList(catalog, "red")!;
    expect(deleteCatalogList(onlyDefault, "tradingview")).toBeNull();
    expect(deleteCatalogList(catalog, "no-such-list")).toBeNull();
  });

  it("merges a cloud row still named TradingView into the renamed default list, without duplicating it", () => {
    const local = defaultCatalog();
    const at = "2026-11-28T00:00:00Z";
    const rows = [{ id: "cloud-tv", user_id: "owner", name: "TradingView", symbols: ["FX:EURUSD"], groups: [], is_default: true, created_at: at, updated_at: at, revision: 1, deleted_at: null }];
    const merged = mergeCatalogRows(local, rows, new Set());
    // One list, keeping the local editor id and the saved cloud name.
    expect(merged.lists.filter((l) => l.name === "TradingView")).toHaveLength(1);
    expect(merged.lists.filter((l) => l.name === "My watchlist")).toHaveLength(0);
    expect(merged.lists.find((l) => l.name === "TradingView")?.id).toBe("tradingview");
    expect(merged.activeId).toBe("tradingview");
  });
});

describe("saved lists migrate old provider ids to TradingView ids", () => {
  it("rewrites DERIV:frx rows to FX: rows on load and keeps Deriv-only symbols", () => {
    const saved = defaultCatalog();
    saved.lists = saved.lists.map((l) =>
      l.id === "tradingview"
        ? { ...l, sections: [{ section: "SECTION 1", symbols: ["DERIV:frxEURUSD", "DERIV:frxGBPUSD", "DERIV:frxUSDJPY", "DERIV:R_100"] }] }
        : l,
    );
    localStorage.setItem(CATALOG_KEY, JSON.stringify(saved));
    try {
      const catalog = readCatalog();
      const list = catalog.lists.find((l) => l.id === "tradingview");
      expect(list?.sections).toEqual([
        { section: "SECTION 1", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "DERIV:R_100"] },
      ]);
      // The migration persists: the stored catalog is rewritten too.
      expect(JSON.parse(localStorage.getItem(CATALOG_KEY)!).lists.find((l: { id: string }) => l.id === "tradingview").sections).toEqual([
        { section: "SECTION 1", symbols: ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "DERIV:R_100"] },
      ]);
    } finally {
      localStorage.removeItem(CATALOG_KEY);
    }
  });

  it("rewrites DERIV:frx rows in cloud rows on merge", () => {
    const at = "2026-11-28T00:00:00Z";
    const rows = [{ id: "cloud-1", user_id: "owner", name: "forex", symbols: ["DERIV:frxEURUSD", "DERIV:frxUSDJPY"], groups: [{ name: "SECTION 1", symbols: ["DERIV:frxEURUSD", "DERIV:frxUSDJPY"] }], is_default: true, created_at: at, updated_at: at, revision: 1, deleted_at: null }];
    const merged = mergeCatalogRows(defaultCatalog(), rows, new Set());
    const list = merged.lists.find((l) => l.name === "forex");
    expect(list?.sections).toEqual([{ section: "SECTION 1", symbols: ["FX:EURUSD", "FX:USDJPY"] }]);
  });
});
