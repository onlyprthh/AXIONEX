// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createDerivProvider } from "../market/feeds/deriv.ts";
import { candlesFromMeta } from "../market/composite.ts";
import { backfillTicks, effectiveTickRange, profileRange, tickVolumeProfile } from "../market/tickVolume.ts";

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
        if (symbol === "EURUSD") {
          const sample = rows.slice(-4,-1);
          const from = sample[0]!.time;
          const to = sample.at(-1)!.time;
          const bars = sample.map(b=>({time:b.time,open:b.open,high:b.high,low:b.low,close:b.close}));
          const frvp = profileRange({type:"frvp",time:from,time2:to},to)!;
          const avp = profileRange({type:"avp",time:from},to)!;
          expect(frvp).toEqual(avp);
          const range = effectiveTickRange(frvp,bars,"1m");
          const started = Date.now();
          const data = await backfillTicks((req,signal)=>p.fetchTicks!({...req,symbol:"FX:EURUSD"},signal),{symbol:"frxEURUSD",start:range.start,end:range.end});
          const result = tickVolumeProfile({ticks:data.ticks,bars:range.rangeBars,timeframe:"1m",rows:24,tickSize:0.00001,derivSymbol:"frxEURUSD",provider:"deriv",rangeStart:range.start,rangeEnd:range.end,requestsUsed:data.requestsUsed,truncated:data.truncated,fetchedAt:Date.now()});
          const vp = result.profile;
          expect(vp).not.toBeNull();
          expect(result.provenance.tickCount).toBeGreaterThan(0);
          expect(vp!.up.reduce((a,b)=>a+b,0)+vp!.down.reduce((a,b)=>a+b,0)).toBe(result.provenance.tickCount);
          expect(vp!.vaLowPrice).toBeLessThanOrEqual(vp!.pocPrice);
          expect(vp!.vaHighPrice).toBeGreaterThanOrEqual(vp!.pocPrice);
          report("Deriv actual profile", {symbol,ticks:result.provenance.tickCount,coveredBars:result.provenance.coveredBars,rangeBars:result.provenance.rangeBars,rows:vp!.up.length,elapsedMs:Date.now()-started,truncated:data.truncated});
        }
      }
    } finally { p.dispose?.(); }
  }, 120_000);
});
