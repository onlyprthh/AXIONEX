import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useCandles } from "../../services/queries.ts";
import { compareReturns } from "../../lib/comparison.ts";
import { useActiveProvider } from "../../market/index.ts";

const OPTIONS = ["FX:EURUSD", "FX:GBPUSD", "FX:USDJPY", "FX_IDC:XAUUSD", "BINANCE:BTCUSDT", "BINANCE:ETHUSDT"];
export function SymbolComparison({ symbol, timeframe, onClose }: { symbol: string; timeframe: string; onClose: () => void }) {
  const [other, setOther] = useState(() => OPTIONS.find((s) => s !== symbol) ?? "FX:EURUSD");
  const a = useCandles(symbol,timeframe,300);
  const b = useCandles(other,timeframe,300);
  const aSource = useActiveProvider(symbol);
  const bSource = useActiveProvider(other);
  const rows = useMemo(() => compareReturns(a.data ?? [], b.data ?? []), [a.data,b.data]);
  useEffect(() => { const key = (e: KeyboardEvent) => { if(e.key==="Escape") onClose(); }; window.addEventListener("keydown",key); return () => window.removeEventListener("keydown",key); },[onClose]);
  const values = rows.flatMap((p) => [p.a,p.b]);
  const lo = Math.min(0,...values), hi = Math.max(0,...values);
  const start = rows[0]?.time ?? 0, finish = rows.at(-1)?.time ?? 0;
  const x = (time: number) => 30 + (time-start)/Math.max(1,finish-start)*550;
  const y = (value: number) => 18 + (hi-value)/Math.max(0.00001,hi-lo)*200;
  const fmt = (value: number) => (value >= 0 ? "+" : "") + value.toFixed(2) + "%";
  const last = rows.at(-1);
  // The app scopes every Tailwind utility under `.opencharts`, so a portal
  // straight to document.body would lose all utilities — the dialog used
  // to render as an unstyled static block below the viewport (invisible).
  // The `.opencharts` scope div restores the fixed centring, like every
  // other portalled dialog.
  return createPortal(<div className="opencharts" data-theme={document.documentElement.classList.contains("light") ? "light" : "dark"}><div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
    <section role="dialog" aria-modal="true" aria-label="Compare symbols" onClick={(e)=>e.stopPropagation()} className="w-full max-w-3xl rounded-lg border border-border bg-card p-5 text-foreground shadow-2xl">
      <header className="mb-4 flex items-center justify-between"><h2 className="font-semibold">Compare symbols · {timeframe}</h2><button type="button" className="rounded border border-border px-3 py-1 text-xs" onClick={onClose}>Close</button></header>
      <div className="flex flex-wrap items-center gap-3 text-sm"><span className="text-[#2962ff]">{symbol} · {aSource ?? "awaiting source"}</span><select aria-label="Comparison instrument" value={other} onChange={(e)=>setOther(e.target.value)} className="rounded border border-border bg-card p-2">{OPTIONS.filter((s)=>s!==symbol).map((s)=><option key={s} value={s}>{s}</option>)}</select><span className="text-[#089981]">{bSource ?? "awaiting source"}</span></div>
      <p className="my-3 text-xs text-muted-foreground">Historical closing-price returns from the first common timestamp, using only matching candles. Different venue prices remain separate.</p>
      {a.isLoading||b.isLoading?<p>Loading history…</p>:a.isError||b.isError?<p>One of the feeds is unavailable.</p>:rows.length<2?<p>No overlapping history.</p>:<><svg viewBox="0 0 620 240" className="w-full" role="img" aria-label="Historical relative percentage returns"><line x1="30" x2="580" y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity=".25"/><text x="4" y="13" fill="currentColor" fontSize="10">{fmt(hi)}</text><text x="4" y="234" fill="currentColor" fontSize="10">{fmt(lo)}</text><polyline fill="none" stroke="#2962ff" strokeWidth="2" points={rows.map(p=>x(p.time)+","+y(p.a)).join(" ")}/><polyline fill="none" stroke="#089981" strokeWidth="2" points={rows.map(p=>x(p.time)+","+y(p.b)).join(" ")}/></svg><div className="flex justify-between text-sm"><span>{symbol}: {fmt(last!.a)}</span><span>{other}: {fmt(last!.b)}</span></div></>}
    </section></div></div>,document.body);
}
