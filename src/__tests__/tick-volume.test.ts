import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCompositeMarketData } from "../market/composite.ts";
import { createDerivProvider, parseDerivTicksHistory } from "../market/feeds/deriv.ts";
import { TickCache } from "../market/tickCache.ts";
import {
  TICK_MAX_PAGES,
  TICK_MAX_TICKS,
  TICK_PAGE_COUNT,
  TICK_VOLUME_TOOLTIP,
  backfillTicks,
  decideProfileBackfill,
  effectiveTickRange,
  profileRange,
  rangeHasTradedVolume,
  tickCoverageLine,
  tickCoveredSpanLine,
  tickPartialLine,
  tickVolumeProfile,
  tickVolumeTitle,
  type BackfillResult,
  type DerivTick,
  type TickHistoryRequest,
} from "../market/tickVolume.ts";
import type { MarketProvider } from "../market/types.ts";
import { makeSymbol } from "../market/symbols.ts";
import { calculateVolumeProfile } from "../lib/chart-plugins/drawing-tools/volume-profile.ts";

// All prices/times below are synthetic fixtures for counting logic —
// never live prices, never real market data.

// ── Fixtures ────────────────────────────────────────────────────────

// Six 1h bars from a fixed past epoch, prices around a synthetic 1.10.
const T0 = 1_700_000_000;
const TF = 3600;
const bars = [0, 1, 2, 3, 4, 5].map((i) => ({
  time: T0 + i * TF,
  open: 1.1,
  high: 1.101,
  low: 1.099,
  close: 1.1005,
}));
const range = { start: T0, end: T0 + 5 * TF + TF - 1 };

function profileInput(ticks: DerivTick[], extra: Record<string, unknown> = {}) {
  return {
    ticks,
    bars,
    timeframe: "1h",
    provider: "deriv",
    rows: 4,
    valueArea: 70,
    tickSize: 0.00001,
    derivSymbol: "frxEURUSD",
    rangeStart: range.start,
    rangeEnd: range.end,
    requestsUsed: 1,
    truncated: false,
    fetchedAt: 1_700_010_000_000,
    ...extra,
  };
}

describe("tickVolumeProfile counting", () => {
  it("counts every tick per price bin with up/down by tick direction", () => {
    const ticks: DerivTick[] = [
      { time: T0 + 10, price: 1.1 }, // first tick: counts as up (convention)
      { time: T0 + 10, price: 1.10001 }, // same second: still counts, never deduped
      { time: T0 + 20, price: 1.10001 }, // unchanged: inherits previous (up)
      { time: T0 + 30, price: 1.09999 }, // down
      { time: T0 + TF + 5, price: 1.10005 }, // bar 1, up
      { time: T0 + TF + 6, price: 1.10003 }, // bar 1, down
    ];
    const { profile, provenance } = tickVolumeProfile(profileInput(ticks));
    expect(profile).not.toBeNull();
    expect(profile!.kind).toBe("tick");
    expect(provenance.tickCount).toBe(6);
    expect(provenance.source).toBe("deriv-ticks");
    expect(provenance.derivSymbol).toBe("frxEURUSD");
    expect(provenance.firstTickTime).toBe(T0 + 10);
    expect(provenance.lastTickTime).toBe(T0 + TF + 6);
    // Up: first, second, third (inherited), fifth = 4; down: fourth, sixth = 2.
    expect(profile!.up.reduce((a, b) => a + b, 0)).toBe(4);
    expect(profile!.down.reduce((a, b) => a + b, 0)).toBe(2);
    expect(profile!.perBarTicks).toEqual([4, 2, 0, 0, 0, 0]);
    expect(profile!.coveredBars).toBe(2);
    expect(profile!.rangeBars).toBe(6);
    expect(provenance.coveredBars).toBe(2);
    expect(provenance.rangeBars).toBe(6);
    // Two covered 1h bars of a six-bar range.
    expect(provenance.coveredSeconds).toBe(2 * TF);
    expect(provenance.rangeSeconds).toBe(range.end - range.start + 1);
    expect(provenance.truncated).toBe(false);
    expect(provenance.requestsUsed).toBe(1);
  });

  it("excludes ticks outside the range (replay cutoff) and reports gaps", () => {
    const ticks: DerivTick[] = [
      { time: T0 - 5, price: 1.1 }, // before the range: excluded
      { time: T0 + 10, price: 1.1 },
      { time: T0 + 6 * TF + 10, price: 1.1 }, // after the range: excluded
    ];
    const { profile, provenance } = tickVolumeProfile(profileInput(ticks));
    expect(provenance.tickCount).toBe(1);
    expect(profile!.perBarTicks).toEqual([1, 0, 0, 0, 0, 0]);
    expect(provenance.coveredBars).toBe(1);
    // Bars 1–5 form one uncovered run.
    expect(provenance.gaps).toHaveLength(1);
    expect(provenance.gaps[0]).toEqual({
      from: T0 + TF,
      to: T0 + 6 * TF,
      reason: "no ticks observed",
    });
    expect(tickPartialLine(provenance)).toBe("Partial — 1 ticks, 1 gaps");
  });

  it("returns a null profile with full provenance when no tick falls in range", () => {
    const { profile, provenance } = tickVolumeProfile(profileInput([]));
    expect(profile).toBeNull();
    expect(provenance.tickCount).toBe(0);
    expect(provenance.firstTickTime).toBeNull();
    expect(provenance.lastTickTime).toBeNull();
    expect(provenance.coveredBars).toBe(0);
    expect(provenance.gaps).toHaveLength(1);
    expect(provenance.gaps[0]!.from).toBe(T0);
    expect(provenance.gaps[0]!.to).toBe(T0 + 6 * TF);
  });

  it("keeps a flat range in one row and bounds malformed settings", () => {
    const flat = bars.map((b) => ({ ...b, high: 1.1, low: 1.1, open: 1.1, close: 1.1 }));
    const { profile } = tickVolumeProfile(
      profileInput([{ time: T0 + 5, price: 1.1 }], { bars: flat, rows: 1000000, valueArea: NaN }),
    );
    expect(profile).not.toBeNull();
    expect(profile!.up.length).toBe(1);
    expect(profile!.pocPrice).toBeCloseTo(1.1, 7);
  });
});

describe("tick volume labelling", () => {
  it("says Tick volume, never Volume, and never mixes in traded volume", () => {
    const { provenance } = tickVolumeProfile(
      profileInput([{ time: T0 + 10, price: 1.1 }]),
    );
    expect(tickVolumeTitle(provenance)).toBe("Tick volume · 1 ticks");
    expect(tickVolumeTitle(provenance)).not.toContain("Volume ·");
    expect(tickCoverageLine(provenance)).toBe("· 1/6 bars with ticks · history completeness unverified");
    expect(tickPartialLine(provenance)).toBe("Partial — 1 ticks, 1 gaps");
    expect(TICK_VOLUME_TOOLTIP).toBe("Tick count from Deriv quote ticks — not traded volume.");
    // A fully covered, untruncated range has no partial line.
    const full = tickVolumeProfile(
      profileInput(
        bars.map((b) => ({ time: b.time + 5, price: 1.1 })),
        { requestsUsed: 1 },
      ),
    );
    expect(tickPartialLine(full.provenance)).toBeNull();
    expect(tickCoverageLine(full.provenance)).toBe("· 6/6 bars with ticks · history completeness unverified");
    // Traded profiles keep the traded ("profile") kind and no tick wording.
    const traded = calculateVolumeProfile([{ low: 1, high: 2, open: 1, close: 2, volume: 5 }]);
    expect(traded.kind).toBe("profile");
  });

  it("reports truncation as partial", () => {
    const { provenance } = tickVolumeProfile(
      profileInput([{ time: T0 + 10, price: 1.1 }], { truncated: true, requestsUsed: 10 }),
    );
    expect(provenance.truncated).toBe(true);
    expect(tickPartialLine(provenance)).toBe("Partial — 1 ticks, 1 gaps");
  });

  it("names the covered slice so a partial profile never reads as whole-range", () => {
    const { provenance } = tickVolumeProfile(
      profileInput([{ time: T0 + 10, price: 1.1 }]),
    );
    // T0 is 2023-11-14 22:13:20 UTC; the single tick covers that minute.
    expect(tickCoveredSpanLine(provenance)).toBe("Covers 14 Nov 2023 22:13 → 14 Nov 2023 22:13 UTC");
    // A fully covered range has no span line to add.
    const full = tickVolumeProfile(
      profileInput(bars.map((b) => ({ time: b.time + 5, price: 1.1 }))),
    );
    expect(tickCoveredSpanLine(full.provenance)).toBeNull();
    // No ticks at all: no span either.
    const empty = tickVolumeProfile(profileInput([]));
    expect(tickCoveredSpanLine(empty.provenance)).toBeNull();
  });
});

describe("profile ranges and the no-fetch gate", () => {
  it("takes the drawn range for frvp and the last bar for avp", () => {
    expect(
      profileRange({ type: "frvp", points: [{ time: T0 + 100 }, { time: T0 + 50 }] }, T0 + 9 * TF),
    ).toEqual({ start: T0 + 50, end: T0 + 100 });
    expect(
      profileRange({ type: "avp", points: [{ time: T0 + 100 }] }, T0 + 9 * TF),
    ).toEqual({ start: T0 + 100, end: T0 + 9 * TF });
    expect(profileRange({ type: "frvp", points: [{ time: T0 }] }, T0)).toBeNull();
    expect(profileRange({ type: "avp", points: [] }, T0)).toBeNull();
  });

  it("extends the frvp tick range to the last bar when Extend right is on", () => {
    // TradingView's Extend Right keeps building the profile with every
    // candle to the right of the second coordinate — the tick fetch must
    // cover the same extended range as the traded profile.
    expect(
      profileRange(
        { type: "frvp", points: [{ time: T0 + 100 }, { time: T0 + 50 }], profileExtendRight: true },
        T0 + 9 * TF,
      ),
    ).toEqual({ start: T0 + 50, end: T0 + 9 * TF });
    expect(
      profileRange(
        { type: "frvp", points: [{ time: T0 + 100 }, { time: T0 + 50 }] },
        T0 + 9 * TF,
      ),
    ).toEqual({ start: T0 + 50, end: T0 + 100 });
  });

  it("extends the drawn end to the close of its bar and keeps the containing first bar", () => {
    // Drawn end at the last bar's open: the effective range runs to its close.
    const eff = effectiveTickRange({ start: T0, end: T0 + 5 * TF }, bars, "1h");
    expect(eff.end).toBe(T0 + 6 * TF - 1);
    expect(eff.rangeBars).toHaveLength(6);
    // A mid-bar start still keeps the bar that contains it.
    const mid = effectiveTickRange({ start: T0 + 1800, end: T0 + 2 * TF }, bars, "1h");
    expect(mid.rangeBars.map((b) => b.time)).toEqual([T0, T0 + TF, T0 + 2 * TF]);
    expect(mid.end).toBe(T0 + 3 * TF - 1);
  });

  it("never fetches when the range already carries traded volume", () => {
    expect(rangeHasTradedVolume([{ volume: 0 }])).toBe(true); // 0 is still supplied volume
    expect(rangeHasTradedVolume([{ volume: 12 }, {}])).toBe(true);
    expect(rangeHasTradedVolume([{}, { volume: undefined }])).toBe(false);
    expect(rangeHasTradedVolume([{ volume: NaN }, { volume: -1 }])).toBe(false);
    // The candle provider no longer gates the fetch: the tick source is
    // chosen per symbol (Deriv), so a profile on a failover chart whose
    // candles came from another provider still fetches its ticks.
    const base = { canFetchTicks: true, rangeBarsHaveVolume: false };
    expect(decideProfileBackfill(base).fetch).toBe(true);
    expect(decideProfileBackfill({ ...base, rangeBarsHaveVolume: true }).fetch).toBe(false);
    expect(decideProfileBackfill({ ...base, canFetchTicks: false }).fetch).toBe(false);
  });
});

describe("backfillTicks paging", () => {
  it("chains end = oldestTick − 1 and keeps paging past a short page until an empty page", async () => {
    // A short page is NOT exhaustion: Deriv caps responses at 2,000
    // ticks, so only an empty page proves nothing older exists.
    const seen: TickHistoryRequest[] = [];
    const fetchPage = async (req: TickHistoryRequest) => {
      seen.push(req);
      if (seen.length === 1) {
        // Latest 5000 ticks in [start, end]; oldest is end − 4999.
        return {
          ticks: Array.from({ length: TICK_PAGE_COUNT }, (_, i) => ({
            time: req.end - (TICK_PAGE_COUNT - 1) + i,
            price: 1.1,
          })),
        };
      }
      if (seen.length === 2) return { ticks: [{ time: req.end - 10, price: 1.1 }] };
      return { ticks: [] };
    };
    const out = await backfillTicks(fetchPage, {
      symbol: "frxEURUSD",
      start: T0,
      end: T0 + 10_000,
    });
    expect(seen).toHaveLength(3);
    expect(seen[0]).toEqual({ symbol: "frxEURUSD", start: T0, end: T0 + 10_000, count: TICK_PAGE_COUNT });
    expect(seen[0]).not.toHaveProperty("adjust_start_time");
    expect(seen[1]!.end).toBe(T0 + 10_000 - TICK_PAGE_COUNT);
    expect(seen[1]!.start).toBe(T0);
    expect(out.ticks).toHaveLength(TICK_PAGE_COUNT + 1);
    expect(out.truncated).toBe(false);
    expect(out.requestsUsed).toBe(3);
    // Ascending, and the page-2 tick (oldest) comes first.
    expect(out.ticks[0]!.time).toBeLessThan(out.ticks[1]!.time);
  });

  it("pages past Deriv's 2,000-tick response cap until start is reached (live check 29 Nov 2026)", async () => {
    // Deriv's new API silently caps a ticks_history response at 2,000
    // ticks and returns the latest ticks before `end` — count=5000 and
    // count=2000 over the same 31-day GBPUSD window both returned the
    // latest 2,000 ticks (last 33 minutes). The walker must keep paging
    // with end = oldest − 1 instead of stopping at the first short page.
    const derivLike = async (req: TickHistoryRequest) => {
      const count = Math.min(req.count ?? TICK_PAGE_COUNT, 2000);
      const latest = Math.min(req.end, T0 + 3000);
      const first = Math.max(req.start, latest - count + 1);
      const ticks: DerivTick[] = [];
      for (let t = latest; t >= first; t--) ticks.push({ time: t, price: 1.1 });
      return { ticks: ticks.reverse() };
    };
    const out = await backfillTicks(derivLike, {
      symbol: "frxGBPUSD",
      start: T0,
      end: T0 + 3000,
    });
    // 3,001 ticks in the window (one per second, inclusive): 2,000 on
    // page 1, the remaining 1,001 on page 2 (oldest reaches start).
    expect(out.ticks).toHaveLength(3001);
    expect(out.requestsUsed).toBe(2);
    expect(out.truncated).toBe(false);
    expect(out.ticks[0]!.time).toBe(T0);
    expect(out.ticks[out.ticks.length - 1]!.time).toBe(T0 + 3000);
  });

  it("reports truncation at the page and tick budgets, never narrowing the range silently", async () => {
    // Deriv-like pages (2,000 ticks each, never exhausted): 25 pages ×
    // 2,000 reaches the 50,000-tick budget exactly, and the walk reports
    // itself truncated instead of pretending the window was covered.
    const fetchPage = async (req: TickHistoryRequest) => ({
      ticks: Array.from({ length: 2000 }, (_, i) => ({
        time: req.end - 1999 + i,
        price: 1.1,
      })),
    });
    const out = await backfillTicks(fetchPage, {
      symbol: "frxEURUSD",
      start: T0,
      end: T0 + 1_000_000,
    });
    expect(out.requestsUsed).toBe(TICK_MAX_PAGES);
    expect(out.ticks).toHaveLength(TICK_MAX_TICKS);
    expect(out.truncated).toBe(true);
  });

  it("streams a partial result after each page", async () => {
    // Deriv-like: latest 2,000 ticks before `end`, one per second.
    const derivLike = async (req: TickHistoryRequest) => {
      const latest = Math.min(req.end, T0 + 3000);
      const first = Math.max(req.start, latest - 1999);
      const ticks: DerivTick[] = [];
      for (let t = latest; t >= first; t--) ticks.push({ time: t, price: 1.1 });
      return { ticks: ticks.reverse(), provider: "deriv" };
    };
    const seen: BackfillResult[] = [];
    const out = await backfillTicks(derivLike, {
      symbol: "frxGBPUSD",
      start: T0,
      end: T0 + 3000,
      onProgress: (p) => seen.push(p),
    });
    expect(out.ticks).toHaveLength(3001);
    // Page 1 (newest 2,000) streams before the walk finishes; page 2
    // completes the window.
    expect(seen).toHaveLength(2);
    expect(seen[0]!.ticks).toHaveLength(2000);
    expect(seen[0]!.truncated).toBe(false);
    expect(seen[0]!.tickProvider).toBe("deriv");
    expect(seen[1]!.ticks).toHaveLength(3001);
  });

  it("carries the tick provider from the first page into the result", async () => {
    const out = await backfillTicks(
      async () => ({ ticks: [{ time: T0, price: 1.1 }], provider: "deriv" }),
      { symbol: "frxEURUSD", start: T0, end: T0 + 60 },
    );
    expect(out.tickProvider).toBe("deriv");
    const unstamped = await backfillTicks(
      async () => ({ ticks: [{ time: T0, price: 1.1 }] }),
      { symbol: "frxEURUSD", start: T0, end: T0 + 60 },
    );
    expect(unstamped.tickProvider).toBeUndefined();
  });

  it("stops on an empty page and propagates an abort", async () => {
    const out = await backfillTicks(async () => ({ ticks: [] }), {
      symbol: "frxEURUSD",
      start: T0,
      end: T0 + 100,
    });
    expect(out).toEqual({ ticks: [], requestsUsed: 1, truncated: false });
    const controller = new AbortController();
    controller.abort();
    await expect(
      backfillTicks(async () => ({ ticks: [] }), {
        symbol: "frxEURUSD",
        start: T0,
        end: T0 + 100,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
});

describe("TickCache", () => {
  it("coalesces concurrent reads into one load", async () => {
    const cache = new TickCache();
    const load = vi.fn(async () => ({ ticks: [{ time: 1, price: 1.1 }], requestsUsed: 1, truncated: false }));
    const [a, b] = await Promise.all([
      cache.read(["deriv", "frxEURUSD", 0, 100], load),
      cache.read(["deriv", "frxEURUSD", 0, 100], load),
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });

  it("aborts the upstream only when the last reader leaves", async () => {
    const cache = new TickCache();
    let loadSignal: AbortSignal | undefined;
    const load = vi.fn(
      (signal: AbortSignal) =>
        new Promise<never>((_, reject) => {
          loadSignal = signal;
          signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        }),
    );
    const a = new AbortController();
    const b = new AbortController();
    const pa = cache.read(["deriv", "frxEURUSD", 0, 100], load, a.signal);
    const pb = cache.read(["deriv", "frxEURUSD", 0, 100], load, b.signal);
    const settled = Promise.allSettled([pa, pb]);
    a.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(loadSignal?.aborted).toBe(false); // b still reading
    b.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(loadSignal?.aborted).toBe(true);
    const results = await settled;
    expect(results.every((r) => r.status === "rejected")).toBe(true);
  });

  it("keeps historical ranges long and live-anchored ranges short", async () => {
    let now = 1_700_100_000_000;
    const cache = new TickCache({ now: () => now, latestTtlMs: 1_000, historicalTtlMs: 3_600_000 });
    const value = { ticks: [{ time: 1, price: 1.1 }], requestsUsed: 1, truncated: false };
    const load = vi.fn(async () => value);
    const historical: [string, string, number, number] = ["deriv", "frxEURUSD", 0, 100]; // end ≪ now − 24h
    const live: [string, string, number, number] = ["deriv", "frxEURUSD", 0, Math.floor(now / 1000)];
    await cache.read(historical, load);
    await cache.read(live, load);
    expect(load).toHaveBeenCalledTimes(2);
    now += 2_000; // past the 1 s live TTL, inside the 1 h historical TTL
    await cache.read(historical, load);
    expect(load).toHaveBeenCalledTimes(2); // historical still cached
    await cache.read(live, load);
    expect(load).toHaveBeenCalledTimes(3); // live refetched
    cache.invalidate(historical);
    await cache.read(historical, load);
    expect(load).toHaveBeenCalledTimes(4);
  });
});

describe("parseDerivTicksHistory", () => {
  it("pairs parallel arrays, drops bad pairs, never invents volume", () => {
    const ticks = parseDerivTicksHistory({
      prices: ["1.10001", 1.10002, "bad", 0, 1.10003],
      times: [1700000002, 1700000001, 1700000003, 1700000004, 1700000005, 1700000006],
      pip_size: 0.00001,
    });
    // "bad" and 0 drop out; the extra 6th time has no price and is ignored.
    expect(ticks).toEqual([
      { time: 1700000001, price: 1.10002 },
      { time: 1700000002, price: 1.10001 },
      { time: 1700000005, price: 1.10003 },
    ]);
    expect(parseDerivTicksHistory(null)).toEqual([]);
    expect(parseDerivTicksHistory({})).toEqual([]);
  });
});

// ── Deriv fetchTicks over a fake socket (same harness as tradex-feeds) ──

class FakeWS {
  static instances: FakeWS[] = [];
  url: string;
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: string[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWS.instances.push(this);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(data: unknown): void {
    this.onmessage?.({ data: JSON.stringify(data) } as MessageEvent);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
    this.onclose?.({});
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function lastSent(ws: FakeWS): Record<string, unknown> {
  return JSON.parse(ws.sent[ws.sent.length - 1]!) as Record<string, unknown>;
}

describe("deriv fetchTicks", () => {
  beforeEach(() => {
    FakeWS.instances = [];
  });

  it("asks ticks_history style ticks with explicit start/end and no adjust_start_time", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.fetchTicks!({ symbol: "FX:EURUSD", start: 1_700_000_000, end: 1_700_003_600 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req = lastSent(ws);
      expect(req.ticks_history).toBe("frxEURUSD");
      expect(req.style).toBe("ticks");
      expect(req.start).toBe(1_700_000_000);
      expect(req.end).toBe(1_700_003_600);
      expect(req.count).toBe(TICK_PAGE_COUNT);
      expect(req).not.toHaveProperty("adjust_start_time");
      ws.receive({
        req_id: req.req_id,
        history: { prices: ["1.10001", "1.10002"], times: [1_700_000_001, 1_700_000_002] },
        pip_size: 0.00001,
      });
      await expect(promise).resolves.toEqual({
        ticks: [
          { time: 1_700_000_001, price: 1.10001 },
          { time: 1_700_000_002, price: 1.10002 },
        ],
        pipSize: 0.00001,
        provider: "deriv",
      });
    } finally {
      p.dispose?.();
    }
  });

  it("accepts a raw Deriv underlying and surfaces Deriv errors", async () => {
    const p = createDerivProvider({ webSocketImpl: FakeWS as unknown as typeof WebSocket, appId: "1089" });
    try {
      const promise = p.fetchTicks!({ symbol: "frxEURUSD", start: 1, end: 2 });
      const ws = FakeWS.instances[FakeWS.instances.length - 1]!;
      ws.open();
      await flush();
      const req = lastSent(ws);
      expect(req.ticks_history).toBe("frxEURUSD");
      ws.receive({ req_id: req.req_id, error: { code: "InvalidSymbol", message: "no such symbol" } });
      await expect(promise).rejects.toThrow(/InvalidSymbol/);
    } finally {
      p.dispose?.();
    }
  });
});

describe("composite fetchTicks routing", () => {
  function fakeProvider(id: string, opts: Partial<MarketProvider> = {}): MarketProvider {
    return {
      id,
      canHandle: opts.canHandle ?? (() => true),
      search: async () => [],
      resolve: async (s) => makeSymbol({ id: s }),
      getCandles: async () => [],
      getStats: async () => null,
      setInterest: () => undefined,
      ...opts,
    };
  }

  it("asks the provider serving the symbol, and throws when it has no tick history", async () => {
    const fetchTicks = vi.fn(async () => ({
      ticks: [{ time: 1, price: 1.1 }],
      pipSize: 0.00001,
    }));
    const deriv = fakeProvider("deriv", {
      canHandle: (s) => s === "FX:EURUSD",
      fetchTicks,
    });
    const bybit = fakeProvider("bybit", { canHandle: (s) => s === "BYBIT:BTCUSD" });
    const md = createCompositeMarketData([deriv, bybit]);
    await expect(
      md.fetchTicks("FX:EURUSD", { symbol: "frxEURUSD", start: 0, end: 100 }),
    ).resolves.toEqual({ ticks: [{ time: 1, price: 1.1 }], pipSize: 0.00001, provider: "deriv" });
    expect(fetchTicks).toHaveBeenCalledTimes(1);
    // Bybit serves BYBIT:BTCUSD and has no tick history: no silent switch
    // to Deriv's ticks under Bybit's bars.
    await expect(
      md.fetchTicks("BYBIT:BTCUSD", { symbol: "cryBTCUSD", start: 0, end: 100 }),
    ).rejects.toThrow(/no tick history/);
    expect(fetchTicks).toHaveBeenCalledTimes(1);
  });
});

describe("monthly calendar boundaries (issue #20)", () => {
  const jan1 = Date.UTC(2024, 0, 1) / 1000;
  const feb1 = Date.UTC(2024, 1, 1) / 1000;
  const mar1 = Date.UTC(2024, 2, 1) / 1000;
  const monthBar = (time: number) => ({ time, open: 1.1, high: 1.101, low: 1.099, close: 1.1005 });
  const monthBars = [monthBar(jan1), monthBar(feb1), monthBar(mar1)];

  it("January bar keeps Jan 31 ticks and February bar excludes Mar 1 ticks", () => {
    const eff = effectiveTickRange({ start: jan1, end: Date.UTC(2024, 1, 15) / 1000 }, monthBars, "1M");
    expect(eff.end).toBe(Date.UTC(2024, 2, 1) / 1000 - 1); // Feb 29 23:59:59 (leap year), not Mar 1/2
    const { profile, provenance } = tickVolumeProfile(
      profileInput(
        [
          { time: Date.UTC(2024, 0, 31, 12) / 1000, price: 1.1 },
          { time: Date.UTC(2024, 2, 1, 0, 0, 30) / 1000, price: 1.1 },
        ],
        { bars: monthBars, timeframe: "1M", rangeStart: jan1, rangeEnd: Date.UTC(2024, 2, 1) / 1000 - 1 },
      ),
    );
    expect(profile!.perBarTicks[0]).toBe(1);
    expect(provenance.tickCount).toBe(1);
  });

  it("February 2023 (28 days) ends Feb 28, not Mar 2", () => {
    const bars23 = [monthBar(Date.UTC(2023, 1, 1) / 1000), monthBar(Date.UTC(2023, 2, 1) / 1000)];
    const eff = effectiveTickRange({ start: Date.UTC(2023, 1, 1) / 1000, end: Date.UTC(2023, 1, 15) / 1000 }, bars23, "1M");
    expect(eff.end).toBe(Date.UTC(2023, 2, 1) / 1000 - 1);
  });

  it("December rolls into January of the next year", () => {
    const dec1 = Date.UTC(2024, 11, 1) / 1000;
    const jan25 = Date.UTC(2025, 0, 1) / 1000;
    const barsDec = [monthBar(dec1), monthBar(jan25)];
    const eff = effectiveTickRange({ start: dec1, end: Date.UTC(2025, 0, 15) / 1000 }, barsDec, "1M");
    // The drawn range reaches Jan 15, so the last bar in range is January:
    // its calendar close is Jan 31 23:59:59, not Dec 31.
    expect(eff.end).toBe(Date.UTC(2025, 1, 1) / 1000 - 1);
    const { profile } = tickVolumeProfile(
      profileInput(
        [
          { time: Date.UTC(2024, 11, 31, 12) / 1000, price: 1.1 },
          { time: Date.UTC(2025, 0, 1, 0, 0, 30) / 1000, price: 1.1 },
        ],
        { bars: barsDec, timeframe: "1M", rangeStart: dec1, rangeEnd: Date.UTC(2025, 0, 1) / 1000 - 1 },
      ),
    );
    expect(profile!.perBarTicks).toEqual([1, 0]);
  });

  it("3M bars end at the calendar quarter end", () => {
    const apr1 = Date.UTC(2024, 3, 1) / 1000;
    const jul1 = Date.UTC(2024, 6, 1) / 1000;
    const barsQ = [monthBar(apr1), monthBar(jul1)];
    const eff = effectiveTickRange({ start: apr1, end: Date.UTC(2024, 5, 15) / 1000 }, barsQ, "3M");
    expect(eff.end).toBe(Date.UTC(2024, 6, 1) / 1000 - 1); // Jun 30, not Jun 29 (nominal 90d)
  });

  it("coverage is exactly 100% when fully covered, never 102%", () => {
    const { provenance } = tickVolumeProfile(
      profileInput([{ time: T0 + 10, price: 1.1 }], {
        bars: [bars[0]!],
        timeframe: "1m",
        rangeStart: T0,
        rangeEnd: T0 + 59,
      }),
    );
    expect(provenance.rangeSeconds).toBe(60);
    expect(provenance.coveredSeconds).toBe(60);
    expect(tickCoverageLine(provenance)).toBe("· 1/1 bars with ticks · history completeness unverified");
  });

  it("a range missing one bar rounds down, never up to 100%", () => {
    const ticks = [0, 1, 2, 3, 4].map((i) => ({ time: T0 + i * TF + 10, price: 1.1 }));
    const { provenance } = tickVolumeProfile(profileInput(ticks));
    // No percentage is claimed any more: a full page can silently lose
    // ticks sharing its oldest second, so the line reports the bar count
    // and says completeness is unverified.
    expect(tickCoverageLine(provenance)).toBe("· 5/6 bars with ticks · history completeness unverified");
    expect(tickCoverageLine(provenance)).not.toContain("%");
    expect(tickPartialLine(provenance)).not.toBeNull();
  });

  it("exactly 50,000 ticks that reach the range start are not truncated", async () => {
    const start = 50_001;
    const end = 100_000;
    const fetchPage = vi.fn(async (req: TickHistoryRequest) => ({
      ticks: Array.from({ length: 5000 }, (_, i) => ({ time: req.end - 4999 + i, price: 1.1 })),
      pipSize: 0.00001,
    }));
    const result = await backfillTicks(fetchPage, { symbol: "frxEURUSD", start, end });
    expect(result.ticks).toHaveLength(50_000);
    expect(result.truncated).toBe(false);
    expect(fetchPage).toHaveBeenCalledTimes(10);
  });

  it("a drawn range past the loaded bars is labelled Partial", () => {
    const ticks = [
      { time: jan1 + 100, price: 1.1 },
      { time: feb1 + 100, price: 1.1 },
    ];
    const { provenance } = tickVolumeProfile(
      profileInput(ticks, {
        bars: [monthBar(jan1), monthBar(feb1)],
        timeframe: "1M",
        rangeStart: jan1,
        rangeEnd: Date.UTC(2024, 2, 1) / 1000 - 1,
        drawnRange: { start: jan1, end: Date.UTC(2024, 3, 1) / 1000 },
      }),
    );
    expect(provenance.drawnRangeTruncated).toBe(true);
    expect(tickPartialLine(provenance)).toContain("drawn range extends beyond loaded bars");
    const inRange = tickVolumeProfile(
      profileInput(ticks, {
        bars: [monthBar(jan1), monthBar(feb1)],
        timeframe: "1M",
        rangeStart: jan1,
        rangeEnd: Date.UTC(2024, 2, 1) / 1000 - 1,
        drawnRange: { start: jan1, end: Date.UTC(2024, 2, 1) / 1000 - 1 },
      }),
    );
    expect(inRange.provenance.drawnRangeTruncated).toBe(false);
    expect(tickPartialLine(inRange.provenance)).toBeNull();
  });

  it("ticks after the replay cutoff are excluded even from a wider range", () => {
    const ticks = [
      { time: T0 + 10, price: 1.1 },
      { time: T0 + 3 * TF + 10, price: 1.1 },
    ];
    const { provenance } = tickVolumeProfile(profileInput(ticks, { cutoff: T0 + 2 * TF }));
    expect(provenance.tickCount).toBe(1);
    expect(provenance.lastTickTime).toBeLessThanOrEqual(T0 + 2 * TF);
  });
});

describe("TickCache provider identity (issue #20)", () => {
  it("same range, different provider → no reuse", async () => {
    const cache = new TickCache();
    const load = vi.fn(async () => ({ ticks: [{ time: 1, price: 1.1 }], requestsUsed: 1, truncated: false }));
    const a = await cache.read(["deriv", "frxEURUSD", 0, 100], load);
    const b = await cache.read(["biquote", "frxEURUSD", 0, 100], load);
    expect(load).toHaveBeenCalledTimes(2);
    expect(a).not.toBe(b);
  });
});

describe("D8 boundary honesty and tick-driven range (drawings-recon 04)", () => {
  it("records the oldest second of every full page as an uncertain boundary", async () => {
    const fetchPage = async (req: TickHistoryRequest) => ({
      ticks: Array.from({ length: TICK_PAGE_COUNT }, (_, i) => ({
        time: req.end - (TICK_PAGE_COUNT - 1) + i,
        price: 1.1,
      })),
    });
    // Two full pages, then the walk stops at the start.
    const out = await backfillTicks(fetchPage, { symbol: "frxEURUSD", start: T0 + 10_000 - 2 * TICK_PAGE_COUNT + 1, end: T0 + 10_000 });
    expect(out.requestsUsed).toBe(2);
    expect(out.uncertainBoundarySeconds).toEqual([T0 + 10_000 - TICK_PAGE_COUNT + 1, T0 + 10_000 - 2 * TICK_PAGE_COUNT + 1]);
    const { provenance } = tickVolumeProfile(profileInput(out.ticks, { uncertainBoundarySeconds: out.uncertainBoundarySeconds }));
    expect(tickPartialLine(provenance)).toBe("Partial — ticks may be missing at 2 page boundaries");
  });

  it("keeps an AVP anchor after the last bar as the range start (D8a)", () => {
    // A saved anchor after the replay's last bar is still the start:
    // reversing it would include observed data before the anchor and
    // defeat the replay cutoff.
    const anchor = T0 + 6 * TF;
    expect(profileRange({ type: "avp", points: [{ time: anchor }] }, T0 + 5 * TF)).toEqual({
      start: anchor,
      end: anchor,
    });
    expect(profileRange({ type: "avp", points: [{ time: T0 }] }, T0 + 5 * TF)).toEqual({
      start: T0,
      end: T0 + 5 * TF,
    });
  });

  it("extends hi/lo from the ticks themselves, not only the candles (D8c)", () => {
    const { profile } = tickVolumeProfile(
      profileInput([{ time: T0 + 10, price: 1.2 }, { time: T0 + 20, price: 1.05 }]),
    );
    expect(profile!.hi).toBeCloseTo(1.2, 9);
    expect(profile!.lo).toBeCloseTo(1.05, 9);
  });

  it("ticks-per-row with row size = range/rows matches the rows layout", () => {
    const ticks = [
      { time: T0 + 10, price: 1.0995 },
      { time: T0 + 20, price: 1.1005 },
      { time: T0 + 30, price: 1.1005 },
    ];
    const byRows = tickVolumeProfile(profileInput(ticks, { rows: 2 }));
    const byTicks = tickVolumeProfile(profileInput(ticks, { rowLayout: "ticksPerRow", rowSize: 0.001 }));
    expect(byTicks.profile!.up).toEqual(byRows.profile!.up);
    expect(byTicks.profile!.down).toEqual(byRows.profile!.down);
    expect(byTicks.profile!.pocPrice).toBeCloseTo(byRows.profile!.pocPrice!, 9);
  });
});


it("legacy profile anchors preserve extend-right and clamp to actual loaded candles", () => {
  expect(profileRange({ type: "frvp", time: T0, time2: T0 + TF, profileExtendRight: true }, T0 + 3 * TF)).toEqual({start:T0,end:T0+3*TF});
  const effective = effectiveTickRange({start:T0-TF,end:T0+TF}, [{time:T0,open:1,high:2,low:1,close:2},{time:T0+TF,open:1,high:2,low:1,close:2}], "1h");
  expect(effective.start).toBe(T0);
});
it("retains verified recent ticks when an older page fails", async () => {
  let calls = 0;
  const out = await backfillTicks(async (req) => {
    if (++calls > 1) throw new Error("upstream interrupted");
    return {ticks:Array.from({length:TICK_PAGE_COUNT},(_,i)=>({time:req.end-TICK_PAGE_COUNT+1+i,price:1}))};
  }, {symbol:"frxEURUSD", start:T0,end:T0+10000});
  expect(out.ticks).toHaveLength(TICK_PAGE_COUNT);
  expect(out.truncated).toBe(true);
  expect(out.requestsUsed).toBe(2);
});
