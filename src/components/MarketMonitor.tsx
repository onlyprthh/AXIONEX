import { getSyncDiagnostics } from "../services/syncDiagnostics.ts";
import { getRealtimeState } from "../services/realtime.ts";
import { displayTicker } from "../market/symbols.ts";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { diagnostics } from "../market/diagnostics.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { FEED_MANIFESTS, FALLBACK_MANIFESTS } from "../market/feeds/manifest.ts";
import { getConfiguredProviders } from "../market/config.ts";
import { hostedTvBridge } from "../market/bridge-config.ts";

export function MarketMonitor({ onClose }: { onClose: () => void }) {
  const [snapshot, setSnapshot] = useState(() => diagnostics.snapshot());
  const [now, setNow] = useState(Date.now);
  const [cloud, setCloud] = useState(() => getSyncDiagnostics(getRealtimeState()));
  const [rates, setRates] = useState<Record<string,number>>({});
  useEffect(() => {
    let prev = diagnostics.snapshot(), last = Date.now();
    const timer = setInterval(() => { const next=diagnostics.snapshot(), at=Date.now(); const elapsed=Math.max(.1,(at-last)/1000);setRates(Object.fromEntries(Object.entries(next.providers).map(([id,m])=>[id,Math.max(0,(m.received-(prev.providers[id]?.received??0))/elapsed)])));prev=next;last=at;setSnapshot(next);setNow(at);setCloud(getSyncDiagnostics(getRealtimeState())); }, 1000);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => { clearInterval(timer); window.removeEventListener("keydown", key); };
  }, [onClose]);
  const enabled = getConfiguredProviders();
  const tvBridgeMissing = import.meta.env.MODE === "cloud" && import.meta.env.VITE_TV_NATIVE_BRIDGE !== "1" && !hostedTvBridge(import.meta.env.VITE_TV_BRIDGE_URL as string | undefined);
  const statuses = feedStatus.snapshot();
  const entries = Object.values(snapshot.providers);
  const recent = entries.filter((m) => m.lastTickAt != null && now - m.lastTickAt < 30_000).length;
  const probes = entries.filter((m) => m.lastProbeOk && m.lastProbeMs != null).map((m) => m.lastProbeMs!);
  const age = (t?: number) => t == null ? "—" : Math.max(0, Math.round((now - t) / 1000)) + "s";
  const sum = (key: "received" | "rejected") => entries.reduce((n, m) => n + m[key], 0);
  const problems = enabled.flatMap(id=>{const d=snapshot.providers[id],s=statuses[id];return s?.state==="offline"||s?.state==="reconnecting"||d?.lastProbeOk===false?[`${id}: ${s?.msg || d?.lastError || "Connection needs attention"}`]:[];});
  if (cloud.retry.stuck) problems.push("Cloud writes paused: inspect outbox and retry status");
  if (cloud.deadLetters.length) problems.push(`${cloud.deadLetters.length} rejected cloud writes`);
  if (cloud.conflicts.length) problems.push(`${cloud.conflicts.length} synchronization conflicts`);
  if (cloud.realtime.status==="failed") problems.push("Cloud realtime failed; inspect recovery status");
  return createPortal(<div className="opencharts"><div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Market Infrastructure Monitor" className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-lg border border-border bg-card p-5 text-foreground shadow-2xl" onClick={(e) => e.stopPropagation()}>
      <header className="mb-4 flex items-center justify-between"><h2 className="text-base font-semibold">Infrastructure / live diagnostics</h2><button type="button" onClick={onClose} className="rounded border border-border px-3 py-1 text-xs">Close</button></header>
      <p className="mb-3 text-xs text-muted-foreground">Observed in this browser session. Probe duration is not exchange-to-client latency. Quiet markets may have no recent ticks.</p>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {[["Recent tick feeds", recent + " / " + enabled.length], ["Mean probe duration", probes.length ? Math.round(probes.reduce((a,b)=>a+b,0)/probes.length) + " ms" : "—"], ["Tick events", sum("received")], ["Rejected ticks", sum("rejected")]].map(([label,value]) => <div key={label} className="rounded bg-secondary p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 text-xl font-semibold tabular-nums">{value}</div></div>)}
      </div>
      <div className="mt-4 rounded border border-border p-3 text-xs"><div className="font-semibold">Pipeline health</div><div className="mt-2 grid grid-cols-2 gap-2"><span>Realtime: {cloud.realtime.status}</span><span>Pending writes: {cloud.pendingTotal}</span><span>Conflicts: {cloud.conflicts.length}</span><span>Rejected writes: {cloud.deadLetters.length}</span></div><div className="mt-3 font-semibold">Detected problems</div>{problems.length?problems.map(p=><p key={p} className="mt-1 break-words text-warning">{p}</p>):<p className="mt-1 text-muted-foreground">No active problems detected by available checks. Idle feeds are not proof of live traffic.</p>}</div>
      <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>Provider</th><th>Status</th><th>Events/s</th><th>Accepted / rejected</th><th>Tick age</th><th>Probe</th><th>History ok / failed</th></tr></thead><tbody>
        {[...FEED_MANIFESTS,...FALLBACK_MANIFESTS].map((m) => { const d = snapshot.providers[m.id]; return <tr key={m.id} className="border-b border-border"><td className="py-2">{m.name}</td><td title={d?.lastError ?? statuses[m.id]?.msg}>{!enabled.includes(m.id) ? (m.id === "tradingview" && tvBridgeMissing ? "No hosted bridge" : "Disabled") : d?.lastTickAt && now-d.lastTickAt<30_000 ? "Receiving ticks" : statuses[m.id]?.state === "online" ? "Reachable / idle" : statuses[m.id]?.state ?? "Not contacted"}</td><td>{(rates[m.id]??0).toFixed(1)}</td><td>{d?.accepted??0} / {d?.rejected??0}</td><td>{age(d?.lastTickAt)}</td><td>{d?.lastProbeMs == null ? "—" : d.lastProbeMs + " ms"}</td><td>{d?.historyOk ?? 0} / {d?.historyFailed ?? 0}</td></tr>; })}
      </tbody></table></div>
      <h3 className="mt-5 text-sm font-medium">Instrument freshness</h3>
      <div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>Instrument</th><th>Source</th><th>Receipt age</th><th>Event age</th></tr></thead><tbody>{Object.entries(snapshot.instruments).map(([id,m]) => <tr key={id} className="border-b border-border"><td className="py-1.5">{displayTicker(id)}</td><td>{m.provider}</td><td>{age(m.receivedAt)}</td><td>{age(m.eventAt)}</td></tr>)}</tbody></table></div>
      <h3 className="mt-5 text-sm font-medium">Recent successful health probes</h3>
      {Object.entries(snapshot.providers).filter(([,m]) => m.probeSamples.length).map(([id,m]) => <div key={id} className="mt-2 flex items-center gap-3 text-xs"><span className="w-16">{id}</span><svg viewBox="0 0 240 32" className="h-8 flex-1" preserveAspectRatio="none"><polyline fill="none" stroke="#089981" strokeWidth="1.5" points={m.probeSamples.map((v,i)=>[i*240/Math.max(1,m.probeSamples.length-1),30-28*v/Math.max(1,...m.probeSamples)].join(",")).join(" ")} /></svg><span>{m.probeSamples.at(-1)} ms</span></div>)}
    </section></div></div>, document.body);
}
