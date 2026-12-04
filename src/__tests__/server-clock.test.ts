import { describe, expect, it } from "vitest";
import { countdownText } from "../lib/chart-plugins/countdown-label.ts";
import { activeCandleRemainingSeconds, isFreshServerStamp, serverNowMs } from "../lib/workspace-health.ts";

/**
 * The bar countdown must run on TradingView's clock, not the laptop's.
 *
 * A laptop clock 1–2 s fast reads the countdown 1–2 s short vs
 * tradingview.com (4 Dec 2026: Axionex showed 05:31 while TV showed
 * 05:33 on the same XAGUSD 15m bar). The relay now carries the quote
 * session's `lp_time` on each bar message as `serverTime`; the countdown
 * extrapolates "now" from that stamp plus the local time elapsed since
 * the tick arrived. These tests pin that behaviour against a skewed
 * local clock — with the old bare-`Date.now()` behaviour they fail.
 */
describe("server clock for the bar countdown", () => {
  // True now 09:10:00Z, inside the 09:00–09:15Z 15m bar (300 s left).
  const TRUE_NOW = Date.UTC(2026, 11, 4, 9, 10, 0);
  const BAR_START = Date.UTC(2026, 11, 4, 9, 0, 0) / 1000;
  // The laptop clock runs 2 s fast, as Prtha's did.
  const LOCAL_NOW = TRUE_NOW + 2000;
  // Latest tick: last price 1 s ago in true time, arrived on the fast clock.
  const SERVER_MS = TRUE_NOW - 1000;
  const RECEIVED_LOCAL_MS = SERVER_MS + 2000;

  it("recovers true now from a server stamp despite a fast laptop clock", () => {
    expect(serverNowMs(SERVER_MS, RECEIVED_LOCAL_MS, LOCAL_NOW)).toBe(TRUE_NOW);
    // The old behaviour — bare local now — is 2 s ahead of TV.
    expect(LOCAL_NOW - TRUE_NOW).toBe(2000);
  });

  it("counts the same remaining seconds as TradingView, not 2 s short", () => {
    const base = { barStart: BAR_START, timeframe: "15m", closure: null, online: true };
    const serverNow = serverNowMs(SERVER_MS, RECEIVED_LOCAL_MS, LOCAL_NOW);
    expect(activeCandleRemainingSeconds({ ...base, timestamp: SERVER_MS, now: serverNow })).toBe(300);
    // Same tick, same bar, local clock: the bug — 2 s short.
    expect(activeCandleRemainingSeconds({ ...base, timestamp: RECEIVED_LOCAL_MS, now: LOCAL_NOW })).toBe(298);
  });

  it("falls back to the local clock when the stamp is missing or stale", () => {
    expect(serverNowMs(undefined, RECEIVED_LOCAL_MS, LOCAL_NOW)).toBe(LOCAL_NOW);
    expect(serverNowMs(SERVER_MS, undefined, LOCAL_NOW)).toBe(LOCAL_NOW);
    // A quote whose last price is 30 s old cannot anchor "now".
    expect(serverNowMs(SERVER_MS - 30_000, RECEIVED_LOCAL_MS, LOCAL_NOW)).toBe(LOCAL_NOW);
    // But a stamp a tick-interval old is fine.
    expect(serverNowMs(SERVER_MS, RECEIVED_LOCAL_MS, LOCAL_NOW)).toBe(TRUE_NOW);
  });

  /**
   * Prtha's second video (4 Dec 2026 ~09:40 IST, XAGUSD 15m, 40 s):
   * at t=0 Axionex read 06:57 while TV read 06:59; at t=20 Axionex
   * 06:37 vs TV 06:39; at t=35 Axionex 06:22 (TV 06:24 implied). The
   * countdown was consistently ~2 s ahead — the laptop clock runs 2 s
   * fast. After the fix, both sides must read the same second at the
   * same moment. (The price being behind — Axionex higher on a falling
   * market — is the separate ~1 s data lag, not this fix's scope.)
   */
  it("reads the same second as TradingView at every moment of the second video", () => {
    const barStart = Date.UTC(2026, 11, 4, 9, 0, 0) / 1000;
    const cases = [
      { trueNow: Date.UTC(2026, 11, 4, 9, 8, 1), tv: "06:59", axionexBefore: "06:57" },
      { trueNow: Date.UTC(2026, 11, 4, 9, 8, 21), tv: "06:39", axionexBefore: "06:37" },
      { trueNow: Date.UTC(2026, 11, 4, 9, 8, 36), tv: "06:24", axionexBefore: "06:22" },
    ];
    for (const { trueNow, tv, axionexBefore } of cases) {
      const localNow = trueNow + 2000; // laptop clock 2 s fast
      const serverMs = trueNow - 1000; // last price 1 s ago, TV time
      const receivedLocalMs = serverMs + 2000;
      const base = { barStart, timeframe: "15m", closure: null, online: true };
      const serverNow = serverNowMs(serverMs, receivedLocalMs, localNow);
      const fixed = activeCandleRemainingSeconds({ ...base, timestamp: serverMs, now: serverNow });
      const before = activeCandleRemainingSeconds({ ...base, timestamp: receivedLocalMs, now: localNow });
      expect(countdownText(fixed!)).toBe(tv);
      expect(countdownText(before!)).toBe(axionexBefore);
    }
  });

  it("treats a stamp more than 10 s from its arrival as stale", () => {
    expect(isFreshServerStamp(SERVER_MS, RECEIVED_LOCAL_MS)).toBe(true);
    expect(isFreshServerStamp(SERVER_MS, SERVER_MS + 10_000)).toBe(true);
    expect(isFreshServerStamp(SERVER_MS, SERVER_MS + 10_001)).toBe(false);
    expect(isFreshServerStamp(SERVER_MS - 60_000, RECEIVED_LOCAL_MS)).toBe(false);
    expect(isFreshServerStamp(undefined, RECEIVED_LOCAL_MS)).toBe(false);
    expect(isFreshServerStamp(SERVER_MS, undefined)).toBe(false);
  });
});
