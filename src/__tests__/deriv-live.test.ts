// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { candlesFromMeta } from "../market/composite.ts";

const report = (label: string, value: unknown) => process.stdout.write(label + " " + JSON.stringify(value) + "\n");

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
      report("Deriv catalogue", { size: catalog.length, health });
      expect(health.ok).toBe(true);
      for (const symbol of ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD"]) {
        const id = "FX:" + symbol;
        const start = Date.now();
        const rows = await p.getCandles({ symbol: id, timeframe: "15m", limit: 20 });
        report("Deriv native", { symbol, count: rows.length, elapsedMs: Date.now() - start, oldest: rows[0]?.time, newest: rows.at(-1)?.time });
        expect(rows).toHaveLength(20);
        expect(rows.every((b, i) => Number.isFinite(b.close) && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > rows[i - 1]!.time))).toBe(true);
      }
      const start = Date.now();
      const page = await candlesFromMeta(p, { symbol: "FX:EURUSD", timeframe: "45m", limit: 5000 });
      report("Deriv deep", { count: page.candles.length, shortfall: page.shortfall, elapsedMs: Date.now() - start, oldest: page.candles[0]?.time, newest: page.candles.at(-1)?.time });
      expect(new Set(page.candles.map(b => b.time)).size).toBe(page.candles.length);
      expect(page.candles.every((b, i) => Number.isFinite(b.close) && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > page.candles[i - 1]!.time))).toBe(true);
      expect(page.candles).toHaveLength(5000);
      expect(page.shortfall).toBeNull();
      for (const symbol of ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD"]) {
        const started = Date.now();
        const rows = await p.getCandles({ symbol: "FX:" + symbol, timeframe: "1m", limit: 5000 });
        report("Deriv deep native", { symbol, count: rows.length, elapsedMs: Date.now() - started, oldest: rows[0]?.time, newest: rows.at(-1)?.time });
        expect.soft(rows).toHaveLength(5000);
        expect.soft(new Set(rows.map(b => b.time)).size).toBe(rows.length);
        expect.soft(rows.every((b, i) => Number.isFinite(b.close) && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > rows[i - 1]!.time))).toBe(true);
        const complete = rows.at(-2);
        if (!complete) continue;
        const ticks = await p.fetchTicks!({ symbol: "FX:" + symbol, start: complete.time, end: complete.time + 59, count: 5000 });
        report("Deriv actual quote ticks", { symbol, count: ticks.ticks.length, start: complete.time });
        expect.soft(ticks.ticks.length).toBeGreaterThan(0);
        expect.soft(ticks.ticks.every(t => t.time >= complete.time && t.time <= complete.time + 59 && t.price > 0)).toBe(true);
      }
    } finally { p.dispose?.(); }
  }, 120_000);
});
