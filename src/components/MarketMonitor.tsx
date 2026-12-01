import { getSyncDiagnostics } from "../services/syncDiagnostics.ts";
import { getRealtimeState } from "../services/realtime.ts";
import { displayTicker } from "../market/symbols.ts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getAdapter, hasAdapter } from "../adapter/registry.ts";
import { MONITOR_HEALTH_INTERVAL_MS } from "../market/feeds/health.ts";
import { diagnostics } from "../market/diagnostics.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { FEED_MANIFESTS, FALLBACK_MANIFESTS, BACKUP_MANIFESTS } from "../market/feeds/manifest.ts";
import { isBackupEnabled, setBackupEnabled } from "../market/backupFailover.ts";
import { getBackupActivation } from "../market/backupActivation.ts";
import { getRelayActivation } from "../market/relayActivation.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { countFeedProviders, describeProvider, summarizeSync, HEALTH_DOT, HEALTH_TEXT } from "../lib/diagnostics-presentation.ts";

export function MarketMonitor({ onClose, currentSource }: { onClose: () => void; currentSource?:string|null }) {
  const [snapshot, setSnapshot] = useState(() => diagnostics.snapshot());
  const [now, setNow] = useState(Date.now);
  const [cloud, setCloud] = useState(() => getSyncDiagnostics(getRealtimeState()));
  const [rates, setRates] = useState<Record<string,number>>({});
  const [probeClock,setProbeClock]=useState(Date.now);
  const marketData = hasAdapter() ? getAdapter().marketData : null;
  const canRefresh = typeof marketData?.refreshActiveFeed === "function";
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
  useEffect(()=>{
    const stop=hasAdapter()?getAdapter().marketData.startFeedHealth?.(MONITOR_HEALTH_INTERVAL_MS):undefined;
    const timer=window.setInterval(()=>{setProbeClock(Date.now());setSnapshot(diagnostics.snapshot());},200);
    return ()=>{window.clearInterval(timer);stop?.();};
  },[]);
  useEffect(() => {
    let prev = diagnostics.snapshot(), last = Date.now();
    const timer = setInterval(() => { const next=diagnostics.snapshot(), at=Date.now(); const elapsed=Math.max(.1,(at-last)/1000);setRates(Object.fromEntries(Object.entries(next.providers).map(([id,m])=>[id,Math.max(0,(m.received-(prev.providers[id]?.received??0))/elapsed)])));prev=next;last=at;setSnapshot(next);setNow(at);setCloud(getSyncDiagnostics(getRealtimeState())); }, 1000);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => { clearInterval(timer); window.removeEventListener("keydown", key); };
  }, [onClose]);
  const enabled = getConfiguredProviders();
  const relayMissing = import.meta.env.MODE === "cloud" && !import.meta.env.VITE_TV_RELAY_URL;
  const statuses = feedStatus.snapshot();
  const manifests = [...FEED_MANIFESTS,...FALLBACK_MANIFESTS];
  const providers = manifests.map(m=>({...m,metrics:snapshot.providers[m.id],view:describeProvider(enabled.includes(m.id),statuses[m.id],snapshot.providers[m.id],now,m.id==="tvrelay"&&relayMissing)}));
  // Backup servers: the old feeds, shown only here — never in the live
  // list above. The switch below chooses the feed outright —
  // TradingView or backup, never both — and persists (localStorage);
  // there is no automatic failover. This dialog only flips the switch
  // and reports the mode.
  // Restored 1 Dec 2026: Deriv, Biquote and the crypto venues (Binance,
  // Bybit, Coinbase, Kraken, OKX). Flipping on starts a staged switch-on
  // ("Turning on the backup servers…", one provider checked at a time);
  // the activation state below is read fresh on every 200 ms refresh.
  const backupOn = isBackupEnabled();
  const feedMode = hasAdapter() ? getAdapter().marketData.getFeedMode?.() ?? "relay" : "relay";
  const backupProviders = BACKUP_MANIFESTS.map(m=>({...m,metrics:snapshot.providers[m.id],view:describeProvider(backupOn,statuses[m.id],snapshot.providers[m.id],now)}));
  const activation = getBackupActivation();
  const activationById = new Map(activation.providers.map((c) => [c.id, c]));
  const failedChecks = activation.providers.filter((c) => c.state === "failed");
  const checkedCount = activation.providers.filter((c) => c.state === "ok" || c.state === "failed").length;
  // The TV Relay switch-on, read fresh on every 200 ms refresh like the
  // backup one above: flipping back to TradingView runs the same staged
  // ceremony (/health, a quote for the current symbol, the live stream).
  const relayActivation = getRelayActivation();
  const relayFailedChecks = relayActivation.checks.filter((c) => c.state === "failed");
  const relayCheckedCount = relayActivation.checks.filter((c) => c.state === "ok" || c.state === "failed").length;
  const relayFeedText =
    relayActivation.phase === "activating"
      ? "Turning on the TV Relay… each connection is checked in turn — relay reachable, a quote for the current symbol, then the live stream. Prices start flowing as the relay connects."
      : relayActivation.phase === "partial"
        ? `The TV Relay is the active feed, but ${relayFailedChecks.length} check${relayFailedChecks.length === 1 ? "" : "s"} failed: ${relayFailedChecks.map((c) => c.label).join(", ")}. The feed stays selected — switch to Backup servers if prices stop flowing.`
        : relayActivation.phase === "active"
          ? "TV Relay live — the relay answered, a quote arrived for the current symbol, and the live stream is delivering ticks. The backup servers are disconnected — only one feed is live at a time. Switch to Backup servers to use them instead."
          : "Prices come from the TV Relay (TradingView). The backup servers are disconnected — only one feed is live at a time. Switch to Backup servers to use them instead.";
  const active = providers.find(p=>p.id===currentSource);
  const enabledProviders=providers.filter(p=>enabled.includes(p.id));
  // The summary counts the ACTIVE feed only: in relay mode that is the
  // live list; in backup mode it is the backup providers. Counting only
  // the live list made backup mode read "0 / 1" while Deriv was ticking.
  const activeFeedProviders = feedMode === "backup" ? backupProviders : enabledProviders;
  const { total: activeTotal, receiving: recent, reachable } = countFeedProviders(activeFeedProviders);
  const issues=activeFeedProviders.filter(p=>p.view.tone==="bad"||p.view.tone==="warn");
  const entries=Object.values(snapshot.providers);
  const probes=entries.filter(m=>m.lastProbeOk&&m.lastProbeMs!=null).map(m=>m.lastProbeMs!);
  const mean=probes.length?Math.round(probes.reduce((a,b)=>a+b,0)/probes.length)+" ms":"—";
  const age=(t?:number)=>t==null?"—":Math.max(0,Math.round((now-t)/1000))+"s";
  const cloudSummary=summarizeSync(cloud);
  const accepted=entries.reduce((n,m)=>n+m.accepted,0);
  const rejected=entries.reduce((n,m)=>n+m.rejected,0);
  /** Manual connection refresh: one at a time, and a tap inside the
   * 3 s cooldown after a refresh is ignored so the relay is not
   * hammered. Failures are already reported into diagnostics and
   * shown in this dialog, so the button itself never throws. */
  const REFRESH_COOLDOWN_MS = 3000;
  const refreshCoolingDown = lastRefreshedAt != null && probeClock - lastRefreshedAt < REFRESH_COOLDOWN_MS;
  const onRefreshConnection = () => {
    if (!canRefresh || refreshing || refreshCoolingDown) return;
    setRefreshing(true);
    void Promise.resolve()
      .then(() => marketData!.refreshActiveFeed!())
      .catch(() => undefined)
      .finally(() => {
        setLastRefreshedAt(Date.now());
        setRefreshing(false);
        setSnapshot(diagnostics.snapshot());
      });
  };
  return createPortal(<div className="opencharts"><div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Market Infrastructure Monitor" className="max-h-[88vh] w-full max-w-3xl overflow-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-2xl" onClick={e=>e.stopPropagation()}>
      <header className="mb-4 flex items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">Market connections</h2><p className="mt-1 text-xs text-muted-foreground">Price delivery, provider availability and cloud sync</p></div><button type="button" onClick={onClose} className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-secondary">Close</button></header>
      <section className="rounded-lg border border-border bg-secondary/30 p-4">
        <div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${HEALTH_DOT[issues.length?"warn":recent?"good":"neutral"]}`}/><h3 className="text-sm font-semibold">{issues.length?"Some connections need attention":recent?"Receiving market prices":"No recent price updates"}</h3></div>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{issues.length?"Review the affected providers below.":recent?"At least one enabled provider delivered a valid price in the last 30 seconds.":"Services may be reachable without streaming. Closed markets and unused feeds can be idle; select a traded instrument to check price delivery."}</p>
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[["Available services",reachable+" / "+activeTotal],["Receiving prices",recent+" / "+activeTotal],["Need attention",issues.length]].map(([label,value])=><div key={label} className="rounded-md border border-border bg-card p-3"><div className="text-xl font-semibold tabular-nums">{value}</div><div className="mt-1 text-[11px] text-muted-foreground">{label}</div></div>)}
        </div>
      </section>
      {active&&<section className="mt-3 rounded-lg border border-border p-3"><p className="text-xs text-muted-foreground">Current chart source</p><div className="mt-1 flex flex-wrap items-center justify-between gap-2"><span className="font-semibold">{active.name}</span><span className={`text-xs font-medium ${HEALTH_TEXT[active.view.tone]}`}>{active.view.label}</span></div><p className="mt-1 text-xs text-muted-foreground">{active.view.detail} Provider status is not a guarantee of this instrument's freshness.</p></section>}
      {issues.length>0&&<section className="mt-3 rounded-lg border border-border p-3"><h3 className="text-sm font-semibold text-amber-400">Needs attention</h3>{issues.map(p=><p key={p.id} className="mt-2 break-words text-xs"><strong>{p.name}:</strong> {p.view.detail}</p>)}</section>}
      <section className="mt-4"><div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Data providers</h3><div className="flex flex-wrap items-center justify-end gap-2">{lastRefreshedAt != null && <span className="text-[11px] text-muted-foreground">Last refresh {new Date(lastRefreshedAt).toLocaleTimeString()}</span>}<span className="text-[11px] text-muted-foreground">Auto-checking · 5–15 s after response</span>{canRefresh && <button type="button" onClick={onRefreshConnection} disabled={refreshing || refreshCoolingDown} data-testid="refresh-connection" title="Reconnect the current feed and re-run the health checks now" className="rounded-md border border-border px-2.5 py-1 text-[11px] font-medium hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50">{refreshing ? "Refreshing…" : "Refresh connection"}</button>}</div></div><p className="mb-2 text-[11px] text-muted-foreground">Measured request time. While checking, elapsed time counts up; completed values stay until the next real result.</p><div className="divide-y divide-border rounded-lg border border-border">{providers.map(p=><div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"><div className="flex items-center gap-2"><span className={`h-2 w-2 shrink-0 rounded-full ${HEALTH_DOT[p.view.tone]}`}/><span className="text-sm font-medium">{p.name}</span>{p.id===currentSource&&<span className="rounded border border-border px-1.5 text-[10px] text-muted-foreground">In use</span>}</div><div className="text-right"><div className={`text-xs ${HEALTH_TEXT[p.view.tone]}`} title={p.view.detail}>{p.view.label}</div>{enabled.includes(p.id)&&<div className="mt-1 tabular-nums"><span className={`text-sm font-semibold ${p.metrics?.probeStartedAt!=null?"text-amber-400":p.metrics?.lastProbeOk===false?"text-red-400":"text-foreground"}`}>{p.metrics?.probeStartedAt!=null?`${Math.max(0,probeClock-p.metrics.probeStartedAt)} ms`:p.metrics?.lastProbeMs!=null?`${p.metrics.lastProbeMs} ms`:"—"}</span><span className="ml-2 text-[10px] text-muted-foreground">{p.metrics?.probeStartedAt!=null?"Checking…":p.metrics?.lastProbeAt!=null?`${p.metrics.lastProbeOk===false?"Failed · ":""}${Math.max(0,Math.floor((probeClock-p.metrics.lastProbeAt)/1000))}s ago`:"Awaiting check"}</span></div>}</div></div>)}</div></section>
      <section className="mt-4 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Feed</h3>
          <div role="group" aria-label="Active feed" className="flex overflow-hidden rounded-md border border-border text-xs">
            <button type="button" aria-pressed={feedMode === "relay"} onClick={() => setBackupEnabled(false)} className={`px-3 py-1.5 font-medium ${feedMode === "relay" ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary/50"}`}>TradingView</button>
            <button type="button" aria-pressed={feedMode === "backup"} onClick={() => setBackupEnabled(true)} className={`px-3 py-1.5 font-medium ${feedMode === "backup" ? "bg-amber-400/20 text-amber-400" : "text-muted-foreground hover:bg-secondary/50"}`}>Backup servers</button>
          </div>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {feedMode === "backup"
            ? activation.phase === "activating"
              ? "Turning on the backup servers… providers are coming online one by one, each connection checked before the next starts. Prices start flowing as each provider connects."
              : activation.phase === "partial"
                ? `Backup servers are live, but ${failedChecks.length} provider${failedChecks.length === 1 ? "" : "s"} failed to connect: ${failedChecks.map((c) => c.id).join(", ")}. Their symbols stay blank in backup mode; the rest are serving.`
                : "Prices are coming from the backup servers (Deriv, Biquote and the crypto venues). The TV relay is disconnected — only one feed is live at a time. Switch back to TradingView to return to it."
            : relayFeedText}
        </p>
        <p className="mt-2 text-xs">Active feed: <strong>{feedMode === "backup" ? (activation.phase === "activating" ? "Turning on the backup servers…" : "Backup servers") : relayActivation.phase === "activating" ? "Turning on the TV Relay…" : relayActivation.phase === "partial" ? "TV Relay — check failed" : relayActivation.phase === "active" ? "TV Relay live" : "TV Relay"}</strong>{feedMode === "backup" ? " — TV Relay disconnected" : " — backup servers disconnected"}</p>
        {feedMode === "backup" && activation.phase === "activating" && <p className="mt-1 text-xs text-amber-400">Turning on the backup servers… {checkedCount} of {activation.providers.length} providers checked</p>}
        {feedMode === "backup" && activation.phase === "partial" && <p className="mt-1 text-xs text-amber-400">Backup live — {activation.providers.length - failedChecks.length} of {activation.providers.length} providers connected</p>}
        {feedMode === "backup" && activation.phase === "active" && <p className="mt-1 text-xs text-emerald-400">Backup servers live — all {activation.providers.length} providers connected</p>}
        {feedMode === "relay" && relayActivation.phase === "activating" && <p className="mt-1 text-xs text-amber-400">Turning on the TV Relay… {relayCheckedCount} of {relayActivation.checks.length} checks done</p>}
        {feedMode === "relay" && relayActivation.phase === "partial" && <p className="mt-1 text-xs text-amber-400">TV Relay check failed — {relayActivation.checks.length - relayFailedChecks.length} of {relayActivation.checks.length} checks passed</p>}
        {feedMode === "relay" && relayActivation.phase === "active" && <p className="mt-1 text-xs text-emerald-400">TV Relay live — relay reachable, quote received, stream delivering ticks</p>}
        {feedMode === "relay" && (relayActivation.phase === "activating" || relayActivation.phase === "partial") && <div className="mt-2 divide-y divide-border rounded-lg border border-border">{relayActivation.checks.map((c) => <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"><span className="text-sm font-medium">{c.label}</span><span className={`text-[10px] ${c.state === "failed" ? "text-red-400" : c.state === "ok" ? "text-emerald-400" : c.state === "checking" ? "text-amber-400" : "text-muted-foreground"}`}>Check: {c.state === "checking" ? "Checking…" : c.state === "ok" ? "Connected" : c.state === "failed" ? `Failed — ${c.msg ?? "check failed"}` : "Waiting…"}</span></div>)}</div>}
        <div className="mt-2 divide-y divide-border rounded-lg border border-border">{backupProviders.map(p=>{const check=activationById.get(p.id);const showCheck=feedMode==="backup"&&(activation.phase==="activating"||activation.phase==="partial")&&check;return <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"><div className="flex items-center gap-2"><span className={`h-2 w-2 shrink-0 rounded-full ${HEALTH_DOT[p.view.tone]}`}/><span className="text-sm font-medium">{p.name}</span>{feedMode==="backup"&&p.id===currentSource&&<span className="rounded border border-border px-1.5 text-[10px] text-muted-foreground">In use</span>}</div><div className="text-right"><div className={`text-xs ${HEALTH_TEXT[p.view.tone]}`} title={p.view.detail}>{p.view.label}</div><div className="mt-1 text-[10px] text-muted-foreground">{p.markets}</div>{showCheck&&<div className={`mt-1 text-[10px] ${check.state==="failed"?"text-red-400":check.state==="ok"?"text-emerald-400":check.state==="checking"?"text-amber-400":"text-muted-foreground"}`}>Check: {check.state==="checking"?"Checking…":check.state==="ok"?"Connected":check.state==="failed"?`Failed — ${check.msg??"check failed"}`:"Waiting…"}</div>}</div></div>;})}</div>
      </section>
      <section className="mt-4 rounded-lg border border-border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">Cloud sync</h3><span className={`text-xs ${HEALTH_TEXT[cloudSummary.tone]}`}>{cloudSummary.title}</span></div><p className="mt-1 text-xs text-muted-foreground">{cloud.pendingTotal} waiting · {cloud.preserved.filter((p) => p.status === "preserved").length} preserved for review · {cloud.attentionTotal} need attention</p><p className="mt-1 text-xs text-muted-foreground">{cloudSummary.detail}</p></section>
      <details className="mt-3 rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">Advanced metrics & diagnostics</summary>
        <p className="mt-2 text-xs text-muted-foreground">Browser-session totals. Health-check time is request duration, not exchange-to-client latency. A rejected tick is a filtered price event, not a failed save.</p>
        <div className="mt-3 grid grid-cols-3 gap-2 text-xs"><div>Mean check: {mean}</div><div>Accepted ticks: {accepted}</div><div>Rejected ticks: {rejected}</div></div>
        <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>Provider</th><th>Events/s</th><th>Accepted / rejected</th><th>Last tick</th><th>History ok / failed</th></tr></thead><tbody>{providers.map(p=><tr key={p.id} className="border-b border-border"><td className="py-2" title={p.metrics?.lastError??statuses[p.id]?.msg}>{p.name}</td><td>{(rates[p.id]??0).toFixed(1)}</td><td>{p.metrics?.accepted??0} / {p.metrics?.rejected??0}</td><td>{age(p.metrics?.lastTickAt)}</td><td>{p.metrics?.historyOk??0} / {p.metrics?.historyFailed??0}</td></tr>)}</tbody></table></div>
        <h3 className="mt-4 text-sm font-medium">Instrument freshness</h3>
        {Object.keys(snapshot.instruments).length===0?<p className="mt-2 text-xs text-muted-foreground">No accepted instrument ticks in this browser session yet.</p>:<div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>Instrument</th><th>Source</th><th>Receipt age</th><th>Event age</th></tr></thead><tbody>{Object.entries(snapshot.instruments).map(([id,m])=><tr key={id} className="border-b border-border"><td className="py-1.5">{displayTicker(id)}</td><td>{m.provider}</td><td>{age(m.receivedAt)}</td><td>{age(m.eventAt)}</td></tr>)}</tbody></table></div>}
        <h3 className="mt-4 text-sm font-medium">Recent health-check samples</h3>
        {Object.entries(snapshot.providers).filter(([,m])=>m.probeSamples.length).map(([id,m])=><div key={id} className="mt-2 flex items-center gap-3 text-xs"><span className="w-20">{id}</span><svg viewBox="0 0 240 32" className="h-8 flex-1" preserveAspectRatio="none"><polyline fill="none" stroke="currentColor" className="text-muted-foreground" strokeWidth="1.5" points={m.probeSamples.map((v,i)=>[i*240/Math.max(1,m.probeSamples.length-1),30-28*v/Math.max(1,...m.probeSamples)].join(",")).join(" ")}/></svg><span>{m.probeSamples.at(-1)} ms</span></div>)}
      </details>
    </section></div></div>,document.body);
}
