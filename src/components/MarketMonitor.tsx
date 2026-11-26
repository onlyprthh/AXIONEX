import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { diagnostics } from "../market/diagnostics.ts";
import { feedStatus } from "../market/feeds/status.ts";
import { FEED_MANIFESTS, FALLBACK_MANIFESTS } from "../market/feeds/manifest.ts";
import { getConfiguredProviders } from "../market/config.ts";

export function MarketMonitor({ onClose }: { onClose: () => void }) {
  const [snapshot, setSnapshot] = useState(() => diagnostics.snapshot());
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => { setSnapshot(diagnostics.snapshot()); setNow(Date.now()); }, 1000);
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", key);
    return () => { clearInterval(timer); window.removeEventListener("keydown", key); };
  }, [onClose]);
  const enabled = getConfiguredProviders();
  const statuses = feedStatus.snapshot();
  const entries = Object.values(snapshot.providers);
  const recent = entries.filter((m) => m.lastTickAt != null && now - m.lastTickAt < 30_000).length;
  const probes = entries.filter((m) => m.lastProbeOk && m.lastProbeMs != null).map((m) => m.lastProbeMs!);
  const age = (t?: number) => t == null ? "—" : Math.max(0, Math.round((now - t) / 1000)) + "s";
  const sum = (key: "received" | "rejected") => entries.reduce((n, m) => n + m[key], 0);
  return createPortal(<div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Market Infrastructure Monitor" className="max-h-[85vh] w-full max-w-3xl overflow-auto rounded-lg border border-border bg-card p-5 text-foreground shadow-2xl" onClick={(e) => e.stopPropagation()}>
      <header className="mb-4 flex items-center justify-between"><h2 className="text-base font-semibold">Market Infrastructure Monitor</h2><button type="button" onClick={onClose} className="rounded border border-border px-3 py-1 text-xs">Close</button></header>
      <p className="mb-3 text-xs text-muted-foreground">Observed in this browser session. Probe duration is not exchange-to-client latency. Quiet markets may have no recent ticks.</p>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        {[["Recent tick feeds", recent + " / " + enabled.length], ["Mean probe duration", probes.length ? Math.round(probes.reduce((a,b)=>a+b,0)/probes.length) + " ms" : "—"], ["Tick events", sum("received")], ["Rejected ticks", sum("rejected")]].map(([label,value]) => <div key={label} className="rounded bg-secondary p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-1 text-xl font-semibold tabular-nums">{value}</div></div>)}
      </div>
      <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>Provider</th><th>Status</th><th>Tick age</th><th>Probe</th><th>History ok / failed</th></tr></thead><tbody>
        {[...FEED_MANIFESTS,...FALLBACK_MANIFESTS].map((m) => { const d = snapshot.providers[m.id]; return <tr key={m.id} className="border-b border-border"><td className="py-2">{m.name}</td><td title={d?.lastError ?? statuses[m.id]?.msg}>{!enabled.includes(m.id) ? "Disabled" : d?.lastTickAt && now-d.lastTickAt<30_000 ? "Receiving ticks" : statuses[m.id]?.state === "online" ? "Reachable / idle" : statuses[m.id]?.state ?? "Not contacted"}</td><td>{age(d?.lastTickAt)}</td><td>{d?.lastProbeMs == null ? "—" : d.lastProbeMs + " ms"}</td><td>{d?.historyOk ?? 0} / {d?.historyFailed ?? 0}</td></tr>; })}
      </tbody></table></div>
      <h3 className="mt-5 text-sm font-medium">Instrument freshness</h3>
      <div className="mt-2 overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr className="text-muted-foreground"><th>Instrument</th><th>Source</th><th>Receipt age</th><th>Event age</th></tr></thead><tbody>{Object.entries(snapshot.instruments).map(([id,m]) => <tr key={id} className="border-b border-border"><td className="py-1.5">{id}</td><td>{m.provider}</td><td>{age(m.receivedAt)}</td><td>{age(m.eventAt)}</td></tr>)}</tbody></table></div>
      <h3 className="mt-5 text-sm font-medium">Recent successful health probes</h3>
      {Object.entries(snapshot.providers).filter(([,m]) => m.probeSamples.length).map(([id,m]) => <div key={id} className="mt-2 flex items-center gap-3 text-xs"><span className="w-16">{id}</span><svg viewBox="0 0 240 32" className="h-8 flex-1" preserveAspectRatio="none"><polyline fill="none" stroke="#089981" strokeWidth="1.5" points={m.probeSamples.map((v,i)=>[i*240/Math.max(1,m.probeSamples.length-1),30-28*v/Math.max(1,...m.probeSamples)].join(",")).join(" ")} /></svg><span>{m.probeSamples.at(-1)} ms</span></div>)}
    </section></div>, document.body);
}
