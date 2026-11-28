import { describe, expect, it } from "vitest";
import { DEFAULT_CHART_PREFS } from "../hooks/useChartPreferences.ts";
import {
  DEFAULT_DISPLAY_PREFS,
  HOTLIST_NAMES,
  defaultCatalog,
  displayNameFor,
  groupSymbols,
  mergeCatalogRows,
  normaliseUploadedSymbol,
  parseUpload,
  readDisplayPrefs,
  renameCatalogList,
  renameCatalogSection,
} from "../pages/chart/watchlistCatalog.ts";

describe("watchlist catalogues", () => {
  it("starts on the forex list with 1 symbol in SECTION 1", () => {
    const catalog = defaultCatalog();
    expect(catalog.activeId).toBe("forex");
    const forex = catalog.lists.find((l) => l.id === "forex");
    expect(forex?.name).toBe("forex");
    expect(forex?.sections).toEqual([{ section: "SECTION 1", symbols: ["FX:EURUSD"] }]);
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


describe("watchlist rename", () => {
  it("retains the local editor and selected list identity when the server supplies its UUID", () => {
    const local = defaultCatalog();
    const at = "2026-11-28T00:00:00Z";
    const rows = [{ id: "cloud-forex", user_id: "owner", name: "forex", symbols: ["FX:EURUSD"], groups: [{ name: "SECTION 1", symbols: ["FX:EURUSD"] }], is_default: true, created_at: at, updated_at: at, revision: 1, deleted_at: null }];
    const merged = mergeCatalogRows(local, rows, new Set());
    expect(merged.activeId).toBe("forex");
    expect(renameCatalogList(merged, "forex", "Majors")?.lists.find(l => l.id === "forex")?.name).toBe("Majors");
    expect(renameCatalogSection(merged, "forex", "SECTION 1", "Core")?.lists.find(l => l.id === "forex")?.sections[0]?.section).toBe("Core");
  });
  it("renames a created list without losing its sections or active selection", () => {
    const catalog = defaultCatalog();
    const next = renameCatalogList(catalog, "forex", " FX Majors ")!;
    expect(next.activeId).toBe("forex");
    expect(next.lists.find(l => l.id === "forex")).toMatchObject({ name: "FX Majors", sections: [{ section: "SECTION 1", symbols: ["FX:EURUSD"] }] });
    expect(catalog.lists.find(l => l.id === "forex")?.name).toBe("forex");
    expect(renameCatalogList(catalog, "forex", "red list")).toBeNull();
    expect(renameCatalogList(catalog, "forex", " ")).toBeNull();
    expect(renameCatalogList(catalog, "red", "Other")).toBeNull();
  });
  it("renames a section in place and preserves its symbols", () => {
    const catalog = defaultCatalog();
    const next = renameCatalogSection(catalog, "forex", "SECTION 1", "Majors")!;
    expect(next.lists.find(l => l.id === "forex")?.sections).toEqual([{ section: "Majors", symbols: ["FX:EURUSD"] }]);
    expect(renameCatalogSection(catalog, "forex", "missing", "Majors")).toBeNull();
    expect(renameCatalogSection(catalog, "forex", "SECTION 1", "")).toBeNull();
  });
});
