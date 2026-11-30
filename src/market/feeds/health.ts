/**
 * Per-feed health, TradeX-style (hub/server.py `feed_status()` + the feed
 * plugins' `selftest()`).
 *
 * TradeX's hub answers /api/status by probing each feed independently of
 * the symbol on the chart — Deriv / Bybit / Binance by whether their
 * symbol/market list loaded, Coinbase / Kraken / OKX by a 3-candle
 * selftest — and the frontend polls it every 10 s, so every reachable
 * feed reads Online at the same time. That is the mechanism Prtha asked
 * for (Phase 4 issue 1, revised): the old strip only showed a feed Online
 * when it happened to be serving the current symbol, so on DOGEUSDT only
 * BYB was green while the other five — all reachable — read
 * Disconnected.
 *
 * This module is the browser-side equivalent: it calls every provider's
 * `selftest()` at once (never just the one serving the current symbol)
 * and reports the result to the feed-status hub. Online means a live
 * stream (a live-probe feed, or a feed with a fresh tick); a feed that
 * is merely reachable by a REST probe reads Cached, never Online.
 * A feed that does not answer reads Offline. Nothing is faked: a probe
 * that fails, times out, or has no selftest leaves the feed's state alone
 * or at Disconnected, never green. The runner never overwrites a
 * stream-owned state (online-with-fresh-tick, cached, reconnecting,
 * connecting) with a probe verdict.
 */
import type { MarketProvider } from "../types.ts";
import { feedStatus } from "./status.ts";
import { diagnostics } from "../diagnostics.ts";

/** One probe may not stall the whole cycle (Deriv's connect timeout is 8 s). */
export const HEALTH_PROBE_TIMEOUT_MS = 10_000;
/** TradeX polls /api/status every 10 s; our probes are real network calls, so 30 s. */
export const HEALTH_INTERVAL_MS = 30_000;

/** Race a probe against a timeout so a hung feed never stalls the cycle. */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health probe timed out")), ms);
  });
  return Promise.race([p, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * One health pass over every provider that has a selftest: each feed is
 * probed independently of the current symbol, in parallel, and the hub is
 * updated per feed. A failed probe reports Offline — except when the feed
 * is currently Online on a live stream, which the stream's own reporting
 * owns; a transient probe failure must not hide a live stream.
 */
const activeProbes = new WeakMap<MarketProvider,Promise<unknown>>();

export async function runFeedHealthCheck(providers: readonly MarketProvider[], lightweight = false): Promise<void> {
  await Promise.allSettled(
    providers.map(async (p) => {
      const check = lightweight && p.latencyProbe ? p.latencyProbe : p.selftest;
      if (!check || activeProbes.has(p)) return;
      const started = performance.now();
      diagnostics.beginProbe(p.id);
      let result: { ok: boolean; msg: string; live?: boolean };
      try {
        const request = Promise.resolve().then(() => check.call(p));
        activeProbes.set(p,request);
        void request.then(()=>activeProbes.delete(p),()=>activeProbes.delete(p));
        result = await withTimeout(request, HEALTH_PROBE_TIMEOUT_MS);
      } catch (err) {
        result = { ok: false, msg: (err as Error)?.message ?? "health probe failed" };
      }
      diagnostics.probe(p.id, Math.round(performance.now() - started), result.ok, result.ok ? undefined : result.msg);
      const current = feedStatus.get(p.id);
      const hasFreshTick = current.lastTickAt != null && Date.now() - current.lastTickAt < HEALTH_INTERVAL_MS;
      if (result.ok) {
        // A passing probe proves reachability, not a live stream. Only a
        // live-probe feed (Deriv) or a feed with a fresh tick may read
        // Online; a REST-probe feed reads Cached. Never overwrite a
        // stream-owned state (online-with-fresh-tick, cached,
        // reconnecting, connecting) with a probe verdict.
        if ((current.state === "online" && hasFreshTick) || (current.state === "cached" && /REST poll|via poll/i.test(current.msg)) || current.state === "reconnecting" || current.state === "connecting") return;
        feedStatus.report(p.id, result.live === true ? "online" : "cached", `Reachable: ${result.msg}`);
        return;
      }
      // A live stream owns the Online state, and an active retry owns
      // Reconnecting/Connecting; do not let a failed probe hide those.
      // A feed that is neither streaming nor retrying reports Offline
      // honestly — it was probed and did not answer.
      if ((current.state === "online" && hasFreshTick) || current.state === "reconnecting" || current.state === "connecting") return;
      feedStatus.report(p.id, "offline", result.msg);
    }),
  );
}

// One shared scheduler per provider set. The monitor temporarily requests
// quicker, independent probes; closing it returns to the toolbar cadence.
const timers = new Map<string,{ acquire: (interval: number)=>()=>void }>();
export const MONITOR_HEALTH_INTERVAL_MS=5_000;
/**
 * Health checks probe the ACTIVE feed only. `isActive` (when given)
 * decides per provider, per pass, whether it may be probed at all:
 * probing the inactive feed would open its connection — Deriv's
 * selftest is a live RPC over its socket — and report it Online while
 * the other feed serves, i.e. both feeds online at once, which the
 * feed switch forbids. A provider that is not active is never probed
 * and never reported by this runner.
 */
export function startFeedHealth(providers:readonly MarketProvider[],intervalMs=HEALTH_INTERVAL_MS,isActive?:(p:MarketProvider)=>boolean):()=>void {
  const key=providers.map(p=>p.id).sort().join(",");
  const existing=timers.get(key);
  if(existing)return existing.acquire(intervalMs);
  const subscriptions=new Map<symbol,number>();
  const completed=new Map<string,{at:number;failed:boolean}>();
  const running=new Set<string>();
  let stopped=false;
  const step=()=>{
    if(stopped||!subscriptions.size)return;
    const now=Date.now();
    const requested=Math.min(...subscriptions.values());
    const fast=requested<HEALTH_INTERVAL_MS && (typeof document==="undefined"||document.visibilityState!=="hidden");
    for(const p of providers){
      if(isActive && !isActive(p))continue;
      if(!p.selftest||running.has(p.id)||activeProbes.has(p))continue;
      const interval=fast?Math.max(requested,p.id==="tvrelay"?15000:p.id==="deriv"?10000:5000):HEALTH_INTERVAL_MS;
      const last=completed.get(p.id);
      if(last&&now-last.at<Math.max(interval,last.failed?30000:0))continue;
      running.add(p.id);
      void runFeedHealthCheck([p],true).finally(()=>{
        running.delete(p.id);
        completed.set(p.id,{at:Date.now(),failed:diagnostics.snapshot().providers[p.id]?.lastProbeOk===false});
      });
    }
  };
  const timer=setInterval(step,500);
  const acquire=(interval:number)=>{
    const id=Symbol();
    subscriptions.set(id,Number.isFinite(interval)?Math.max(5000,interval):HEALTH_INTERVAL_MS);
    step();
    return ()=>{
      if(!subscriptions.delete(id))return;
      if(subscriptions.size)return;
      stopped=true;clearInterval(timer);timers.delete(key);
    };
  };
  timers.set(key,{acquire});
  return acquire(intervalMs);
}
