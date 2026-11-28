// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { candlesFromMeta } from "../market/composite.ts";

/** Opt-in only. Actual public provider, not fixtures; no credentials or trading.
 * Run one provider instance, serial instruments, bounded request pool.
 * Saturday/holiday validation relies on historical bars, not live ticks.
 */
describe.skipIf(process.env.NEXUS_DERIV_LIVE !== "1")("Deriv live market-data verification", () => {
  it("checks core instrument availability and 5,000 genuine 45-minute bars", async () => {
    const p = createDerivProvider({ transport: "public", historyConnections: 3 });
    try {
      const catalog = await p.listSymbols!();
      const health = await p.selftest!();
      console.info("Deriv catalogue", { size: catalog.length, health });
      expect(health.ok).toBe(true);
      for (const symbol of ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD"]) {
        const id = "FX:" + symbol;
        const start = Date.now();
        const rows = await p.getCandles({ symbol: id, timeframe: "15m", limit: 20 });
        console.info("Deriv native", { symbol, count: rows.length, elapsedMs: Date.now() - start, oldest: rows[0]?.time, newest: rows.at(-1)?.time });
        expect(rows).toHaveLength(20);
        expect(rows.every((b, i) => Number.isFinite(b.close) && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > rows[i - 1]!.time))).toBe(true);
      }
      const start = Date.now();
      const page = await candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "45m", limit: 5000 });
      console.info("Deriv deep", { count: page.candles.length, shortfall: page.shortfall, elapsedMs: Date.now() - start, oldest: page.candles[0]?.time, newest: page.candles.at(-1)?.time });
      expect(new Set(page.candles.map(b => b.time)).size).toBe(page.candles.length);
      expect(page.candles.every((b, i) => Number.isFinite(b.close) && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > page.candles[i - 1]!.time))).toBe(true);
      expect(page.candles).toHaveLength(5000);
      expect(page.shortfall).toBeNull();
    } finally { p.dispose?.(); }
  }, 120_000);
});
