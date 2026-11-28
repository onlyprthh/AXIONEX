import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __clearAdapter, setAdapter } from "@/adapter/registry";
import { createCompositeMarketData } from "@/market/composite";
import type { MarketProvider } from "@/market/types";
import { makeSymbol } from "@/market/symbols";
import { profileTickCache } from "@/market/tickCache";
import type { TickProfileSnapshot } from "@/market/tickVolume";
import { useProfileTickBackfill } from "@/pages/trading/useProfileTickBackfill";
import type { Candle } from "@/services/schemas";
import type { DrawingLine } from "@/pages/trading/constants";
import type { DrawingToolsManager } from "@/lib/chart-plugins/drawing-tools/manager";

const T0 = 1_700_000_000; // 2023-11-14T22:13:20Z, an hourly bar open
const TF = 3600;

const candle = (time: number): Candle => ({
  time,
  open: 1.1,
  high: 1.101,
  low: 1.099,
  close: 1.1005,
  volume: undefined,
});
const bars = Array.from({ length: 6 }, (_, i) => candle(T0 + i * TF));

function frvp(id: string, start: number, end: number): DrawingLine {
  return {
    id,
    type: "frvp",
    price: 1.1,
    points: [
      { time: start, price: 1.1 },
      { time: end, price: 1.1 },
    ],
  } as unknown as DrawingLine;
}
function avp(id: string, anchor: number): DrawingLine {
  return {
    id,
    type: "avp",
    price: 1.1,
    points: [{ time: anchor, price: 1.1 }],
  } as unknown as DrawingLine;
}

/** Manager stub that records every snapshot the hook hands to the renderer. */
function managerStub() {
  const snaps = new Map<string, TickProfileSnapshot | null>();
  const manager = {
    setTickProfile: vi.fn((id: string, snap: TickProfileSnapshot | null) => {
      snaps.set(id, snap);
    }),
    clearTickProfiles: vi.fn(() => snaps.clear()),
  } as unknown as DrawingToolsManager;
  return { manager, snaps };
}

describe("useProfileTickBackfill (issue #20)", () => {
  let fetchTicks: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    profileTickCache.clear();
    __clearAdapter();
    // Deriv-shaped fetcher: one tick per minute inside the requested range.
    fetchTicks = vi.fn(async (req: { start: number; end: number }) => ({
      ticks: Array.from(
        { length: Math.max(0, Math.floor((req.end - req.start) / 60) + 1) },
        (_, i) => ({ time: req.start + i * 60, price: 1.1 }),
      ),
      pipSize: 0.00001,
    }));
    const deriv: MarketProvider = {
      id: "deriv",
      canHandle: (s) => s === "FX:EURUSD",
      search: async () => [],
      resolve: async (s) => makeSymbol({ id: s }),
      getCandles: async () => [],
      getStats: async () => null,
      setInterest: () => undefined,
      fetchTicks: fetchTicks as unknown as MarketProvider["fetchTicks"],
    };
    setAdapter({ marketData: createCompositeMarketData([deriv]) });
  });

  afterEach(() => {
    __clearAdapter();
    profileTickCache.clear();
  });

  const render = (props: {
    drawings: DrawingLine[];
    activeProvider?: string | null;
    replayEnd?: number | null;
  }) => {
    const { manager, snaps } = managerStub();
    const hook = renderHook(
      ({ activeProvider, replayEnd, drawings }: typeof props) =>
        useProfileTickBackfill({
          drawings,
          candles: bars,
          selectedSymbol: "FX:EURUSD",
          timeframe: "1h",
          tickSize: 0.00001,
          managerRef: { current: manager },
          activeProvider: activeProvider ?? "deriv",
          replayEnd: replayEnd ?? null,
        }),
      { initialProps: props },
    );
    return { ...hook, manager, snaps };
  };

  const settle = async () =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 450));
    });

  it("loads tick data for a legacy profile and discloses the clipped history range", async () => {
    const drawing = { id: "legacy", type: "frvp", color: "#2962ff", price: 1.1, time: T0 - TF, time2: T0 + TF, price2: 1.1 } as DrawingLine;
    const { snaps } = render({ drawings: [drawing] });
    await settle();
    expect(fetchTicks.mock.calls[0]![0].start).toBe(T0);
    expect(snaps.get("legacy")?.status).toBe("ready");
    expect(snaps.get("legacy")?.provenance?.drawnRangeTruncated).toBe(true);
  });

  it("provider switch clears the snapshot and refetches on switch back", async () => {
    const { rerender, snaps } = render({ drawings: [frvp("p1", T0, T0 + 3 * TF)] });
    await settle();
    expect(snaps.get("p1")?.status).toBe("ready");
    expect(fetchTicks).toHaveBeenCalledTimes(1);

    rerender({ drawings: [frvp("p1", T0, T0 + 3 * TF)], activeProvider: "biquote" });
    await settle();
    // Biquote serves no tick history for Deriv ranges: nothing shown, no fetch.
    expect(snaps.get("p1")).toBeNull();
    expect(fetchTicks).toHaveBeenCalledTimes(1);

    rerender({ drawings: [frvp("p1", T0, T0 + 3 * TF)], activeProvider: "deriv" });
    await settle();
    // The cache was cleared on the switch, so the return to Deriv refetches.
    expect(fetchTicks).toHaveBeenCalledTimes(2);
    expect(snaps.get("p1")?.status).toBe("ready");
  });

  it("an FRVP past the replay cursor fetches only up to the cursor", async () => {
    const cursorEnd = T0 + 2 * TF + TF - 1; // close of bar 2
    const { snaps } = render({
      drawings: [frvp("p1", T0, T0 + 3 * TF)],
      replayEnd: cursorEnd,
    });
    await settle();
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(3); // bars 0–2 only
    expect(snap?.provenance?.rangeEnd).toBe(cursorEnd);
    expect(fetchTicks).toHaveBeenCalledTimes(1);
    expect(fetchTicks.mock.calls[0]![0].end).toBe(cursorEnd);
  });

  it("an AVP past the replay cursor fetches only up to the cursor", async () => {
    const cursorEnd = T0 + 2 * TF + TF - 1;
    const { snaps } = render({
      drawings: [avp("a1", T0)],
      replayEnd: cursorEnd,
    });
    await settle();
    const snap = snaps.get("a1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(3);
    expect(snap?.provenance?.rangeEnd).toBe(cursorEnd);
  });

  it("does not extend an intrabar cutoff back to the aggregate candle close", async () => {
    const cutoff = T0 + TF + 20;
    const { snaps } = render({ drawings: [frvp("p1", T0, T0 + 3 * TF)], replayEnd: cutoff });
    await settle();
    expect(fetchTicks.mock.calls[0]![0].end).toBe(cutoff);
    expect(snaps.get("p1")?.provenance?.rangeEnd).toBe(cutoff);
  });

  it("profiles fully inside the cursor are unaffected by the clamp", async () => {
    const cursorEnd = T0 + 5 * TF + TF - 1; // close of the last bar
    const { snaps } = render({
      drawings: [frvp("p1", T0, T0 + 3 * TF)],
      replayEnd: cursorEnd,
    });
    await settle();
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(4);
    expect(fetchTicks.mock.calls[0]![0].end).toBe(T0 + 3 * TF + TF - 1);
  });

  it("rewinding the cursor drops the post-cursor profile and refetches short", async () => {
    const { rerender, snaps, manager } = render({ drawings: [frvp("p1", T0, T0 + 3 * TF)] });
    await settle();
    expect(snaps.get("p1")?.profile?.perBarTicks).toHaveLength(4);

    rerender({
      drawings: [frvp("p1", T0, T0 + 3 * TF)],
      replayEnd: T0 + TF + TF - 1, // close of bar 1
    });
    await settle();
    // The old 4-bar profile was dropped (a null snapshot was handed over)
    // before the short refetch landed.
    expect(manager.setTickProfile).toHaveBeenCalledWith("p1", null);
    const snap = snaps.get("p1");
    expect(snap?.status).toBe("ready");
    expect(snap?.profile?.perBarTicks).toHaveLength(2);
  });

  it("a profile entirely beyond the cursor shows nothing and fetches nothing", async () => {
    const { snaps } = render({
      drawings: [frvp("p1", T0 + 3 * TF, T0 + 5 * TF)],
      replayEnd: T0 + TF - 1, // close of bar 0
    });
    await settle();
    expect(snaps.get("p1")).toBeNull();
    expect(fetchTicks).not.toHaveBeenCalled();
  });
});
