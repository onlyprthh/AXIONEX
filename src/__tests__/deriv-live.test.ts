// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { candlesFromMeta } from "../market/composite.ts";

const report = (label: string, value: unknown) => process.stdout.write(label + " " + JSON.stringify(value) + "\n");

/** Opt-in only. Actual public provider, not fixtures; no credentials or trading.
 * Run one provider instance, serial instruments, bounded request pool.
 * Saturday/holiday validation relies on historical bars, not live ticks.
 *
 * THE 1d LEG (Part C): settles whether Deriv really stops at ~260 daily bars.
 * Run on Prtha's machine (`NEXUS_DERIV_LIVE=1`), Deriv is blocked from the VM.
 * The verdict branches on the reported counts — the test itself only asserts
 * the bars are genuine (sorted, valid OHLC, no duplicates), never the count:
 * - count 2000 → the upstream-limit theory is dead; the 260 was the (now
 *   fixed) internal short-page defect. Close the issue with the live log.
 * - count ≈260 with oldest ≈ newest − 259 trading days, repeatable across
 *   instruments → upstream Deriv daily-history retention/license limit
 *   confirmed; keep the HistoryShortfallBanner diagnostic permanently and
 *   record the confirmed depth in docs/market-data-limits.md.
 * - count varies / errors / timeouts → deadline or rate-limit cause; tune
 *   budgets from the measured per-page latency, do not guess.
 */
describe.skipIf(process.env.NEXUS_DERIV_LIVE !== "1")("Deriv live market-data verification", () => {
  it("checks core instrument availability and the 1d/2000 depth question", async () => {
    const p = createDerivProvider({ transport: "public" });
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
      for (const symbol of ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD"]) {
        const started = Date.now();
        const page = await candlesFromMeta(p, { symbol: "FX:" + symbol, timeframe: "1d", limit: 2000 });
        const rows = page.candles;
        report("Deriv 1d depth", {
          symbol,
          count: rows.length,
          shortfall: page.shortfall,
          elapsedMs: Date.now() - started,
          oldest: rows[0]?.time,
          newest: rows.at(-1)?.time,
          oldestDate: rows[0] ? new Date(rows[0].time * 1000).toISOString().slice(0, 10) : null,
          newestDate: rows.at(-1) ? new Date(rows.at(-1)!.time * 1000).toISOString().slice(0, 10) : null,
        });
        expect(new Set(rows.map((b) => b.time)).size).toBe(rows.length);
        expect(rows.every((b, i) => Number.isFinite(b.close) && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close) && (i === 0 || b.time > rows[i - 1]!.time))).toBe(true);
        // Diagnostic only: the count itself is the verdict, reported above.
        // Do not hard-fail on 260 — a repeatable 260 IS the finding.
        expect.soft(rows.length).toBeGreaterThan(0);
      }
    } finally { p.dispose?.(); }
  }, 180_000);
});
