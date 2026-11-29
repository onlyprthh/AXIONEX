import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __clearAdapter, setAdapter } from "@/adapter/registry";
import type { MarketEvent, MarketDataSource } from "@/adapter/types";
import { usePriceAlerts } from "@/hooks/usePriceAlerts";
import { alertsCollection } from "@/services/persistence";
import { getPriceAlarms, stopAllPriceAlarms } from "@/lib/alert-sound";
import type { AlertRow } from "@/services/persistence";

// Hook-level reconnect behaviour (Issue #19, GAP-REARM / D1): a crossing
// that happens *during* a feed disconnect stays silent on reconnect —
// the stale baseline is discarded and the alert re-arms on the new
// quote. This pins the current behaviour; if the product decision flips
// to "fire on reconnect when the crossing is provable", this is the test
// to flip.

const SYMBOL = "BYBIT:BTCUSDT";
const LEVEL = 60200;

function alertRow(): AlertRow {
  const at = new Date().toISOString();
  return {
    id: "alert-1",
    user_id: "",
    symbol: SYMBOL,
    drawing_id: null,
    condition: { kind: "above", price: LEVEL },
    message: null,
    enabled: true,
    trigger_count: 0,
    last_triggered_at: null,
    created_at: at,
    updated_at: at,
    revision: 1,
    deleted_at: null,
  };
}

describe("usePriceAlerts reconnect re-arm (Issue #19, D1)", () => {
  let handler: ((event: MarketEvent) => void) | null = null;

  const emitTick = (price: number, source = "a") => {
    const event = {
      type: "tick",
      symbol: SYMBOL,
      bid: price,
      ask: price,
      timestamp: Date.now(),
      source,
      priceBasis: "indicative",
    } as unknown as MarketEvent;
    act(() => {
      handler?.(event);
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
    stopAllPriceAlarms();
    __clearAdapter();
    handler = null;
    const marketData = {
      subscribe: (h: (event: MarketEvent) => void) => {
        handler = h;
        return () => {
          handler = null;
        };
      },
      setSymbolInterest: () => undefined,
    } as unknown as MarketDataSource;
    setAdapter({ marketData });
    // Seed one armed alert in the local cache (no Supabase session, so
    // owner is null and the row's empty user_id belongs to it).
    window.localStorage.setItem("nexus:alerts:v1", JSON.stringify({ rows: [alertRow()], tombstones: {} }));
  });

  afterEach(() => {
    stopAllPriceAlarms();
    __clearAdapter();
    window.localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const mount = async () => {
    const hook = renderHook(() => usePriceAlerts());
    // Let the mount effect load the cache and subscribe.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(handler).not.toBeNull();
    return hook;
  };

  it("a crossing during a feed disconnect does not fire on reconnect; the baseline re-arms", async () => {
    await mount();
    emitTick(60100);
    // 120 s pass with no ticks (the feed is down): the baseline goes stale.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    // Reconnect tick, already past the level: silent re-arm, no fire.
    emitTick(60220);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(getPriceAlarms()).toHaveLength(0);
    expect(alertsCollection.get("alert-1")?.enabled).toBe(true);
    expect(alertsCollection.get("alert-1")?.trigger_count).toBe(0);
    // A later genuine crossing from the new baseline fires: the price
    // must first come back below the level (it re-armed above it).
    emitTick(60190);
    emitTick(60230);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(getPriceAlarms()).toHaveLength(1);
    expect(alertsCollection.get("alert-1")?.enabled).toBe(false);
    expect(alertsCollection.get("alert-1")?.trigger_count).toBe(1);
  });

  it("does not re-arm after unrelated single quotes from two different providers",async()=>{
    await mount();
    emitTick(60100,"a");
    emitTick(60220,"b");
    emitTick(60230,"c");
    emitTick(60240,"a");
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    expect(getPriceAlarms()).toHaveLength(1);
    expect(alertsCollection.get("alert-1")?.trigger_count).toBe(1);
  });

  it("discards a stale pre-flap baseline on return after a long outage",async()=>{
    await mount();
    emitTick(60100,"a");
    emitTick(60220,"b");
    await act(async()=>{await vi.advanceTimersByTimeAsync(120_000);});
    emitTick(60230,"a");
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    expect(getPriceAlarms()).toHaveLength(0);
    expect(alertsCollection.get("alert-1")?.enabled).toBe(true);
    emitTick(60190,"a");
    emitTick(60230,"a");
    await act(async()=>{await vi.advanceTimersByTimeAsync(200);});
    expect(getPriceAlarms()).toHaveLength(1);
  });

  it("a feed flap (source change) followed by a flap back still judges the crossing against the old baseline (G7)", async () => {
    await mount();
    emitTick(60100, "a");
    // Flap to source B, past the level: no fire (cross-feed comparison
    // is rejected; the old baseline is kept for one more tick).
    emitTick(60220, "b");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(getPriceAlarms()).toHaveLength(0);
    // Flap back to source A, still past the level: judged against the
    // kept A baseline (60100 → 60230 crosses 60200) — it fires.
    emitTick(60230, "a");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(getPriceAlarms()).toHaveLength(1);
    expect(alertsCollection.get("alert-1")?.trigger_count).toBe(1);
  });
});
