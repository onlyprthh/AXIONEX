import { beforeEach, describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { resolveInitialTimeframe, useChartTimeframe } from "../terminal/use-chart-timeframe.ts";

const EURUSD = "FX:EURUSD";
const GBPUSD = "FX:GBPUSD";
const XAUUSD = "FX_IDC:XAUUSD";

function setUrl(search: string) {
  window.history.replaceState(null, "", `/chart/${search}`);
}

beforeEach(() => {
  window.localStorage.clear();
  setUrl("?symbol=FX%3AEURUSD&interval=15m");
});

describe("resolveInitialTimeframe", () => {
  it("prefers the URL ?interval= over stored values", () => {
    window.localStorage.setItem("timeframe", "1h");
    window.localStorage.setItem(`tf_${EURUSD}`, "4h");
    setUrl("?symbol=FX%3AEURUSD&interval=240");
    expect(resolveInitialTimeframe(EURUSD)).toBe("4h");
  });

  it("falls back to the stored global timeframe when the URL has none", () => {
    window.localStorage.setItem("timeframe", "1h");
    window.localStorage.setItem(`tf_${EURUSD}`, "4h");
    setUrl("?symbol=FX%3AEURUSD");
    expect(resolveInitialTimeframe(EURUSD)).toBe("1h");
  });

  it("falls back to the legacy per-symbol value for the opening symbol", () => {
    window.localStorage.setItem(`tf_${EURUSD}`, "4h");
    setUrl("?symbol=FX%3AEURUSD");
    expect(resolveInitialTimeframe(EURUSD)).toBe("4h");
  });

  it("defaults to 15m with nothing stored", () => {
    setUrl("?symbol=FX%3AEURUSD");
    expect(resolveInitialTimeframe(EURUSD)).toBe("15m");
  });
});

describe("useChartTimeframe (chart-level timeframe)", () => {
  it("keeps the timeframe across symbol switches, both ways", () => {
    const { result, rerender } = renderHook(
      ({ symbol }: { symbol: string }) => useChartTimeframe(symbol),
      { initialProps: { symbol: EURUSD } },
    );
    expect(result.current.timeframe).toBe("15m");

    act(() => {
      result.current.setTimeframe("4h");
    });
    expect(result.current.timeframe).toBe("4h");
    // The global key and the URL follow the chart, not the symbol.
    expect(window.localStorage.getItem("timeframe")).toBe("4h");
    expect(new URLSearchParams(window.location.search).get("interval")).toBe("240");

    rerender({ symbol: GBPUSD });
    expect(result.current.timeframe).toBe("4h");

    rerender({ symbol: XAUUSD });
    expect(result.current.timeframe).toBe("4h");

    rerender({ symbol: EURUSD });
    expect(result.current.timeframe).toBe("4h");
  });

  it("keeps a later timeframe change across switches too", () => {
    const { result, rerender } = renderHook(
      ({ symbol }: { symbol: string }) => useChartTimeframe(symbol),
      { initialProps: { symbol: EURUSD } },
    );
    act(() => {
      result.current.setTimeframe("1h");
    });
    rerender({ symbol: GBPUSD });
    act(() => {
      result.current.setTimeframe("1d");
    });
    expect(result.current.timeframe).toBe("1d");
    rerender({ symbol: EURUSD });
    expect(result.current.timeframe).toBe("1d");
    expect(new URLSearchParams(window.location.search).get("interval")).toBe("D");
  });
});
