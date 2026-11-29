import { useContext, useLayoutEffect } from "react";
import { StartupPhaseContext } from "./startup-context.ts";

/** Report progress to the single hosted startup overlay instead of remounting it. */
export function StartupStage({ phase }: { phase: string | null }) {
  const report = useContext(StartupPhaseContext);
  useLayoutEffect(() => { report?.(phase); }, [report, phase]);
  return !report && phase ? <StartupScreen phase={phase} /> : null;
}

export function NexusBrand({ compact = false }: { compact?: boolean } = {}) {
  return (
    <div className={`nexus-brand${compact ? " nexus-brand-compact" : ""}`}>
      <svg width="35" height="35" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <path d="M5 15 20 6l15 9-15 9-15-9Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M5 24l15 9 15-9M5 19l15 9 15-9" stroke="#93979e" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span>AXIONEX<small>PRIVATE TERMINAL</small></span>
    </div>
  );
}

export function StartupScreen({ phase, leaving = false, stalled = false }: { phase: string; leaving?: boolean; stalled?: boolean }) {
  const section = /session|access/i.test(phase) ? "Session access" : /market data/i.test(phase) ? "Market data" : "Workspace";
  return (
    <div className={`nexus-startup axionex-boot${leaving ? " nexus-startup-exit" : ""}`} data-state={stalled ? "stalled" : "loading"}>
      <div className="axionex-boot-card">
        <div className="axionex-boot-brand"><img src="/workstation.svg" alt="" width="56" height="56" /><div><strong>Axionex</strong><small>Private financial workstation</small></div></div>
        <div className="axionex-boot-status" role="status" aria-live="polite" aria-atomic="true">
          <div className="axionex-boot-caption"><span>{section}</span><span className="axionex-boot-state"><i aria-hidden="true" />{stalled ? "Delayed" : "Initializing"}</span></div>
          <p className="nexus-startup-phase">{phase}</p>
          <div className="nexus-progress" aria-hidden="true"><span /></div>
          {stalled && <p className="axionex-boot-delay">This stage is taking longer than expected.</p>}
        </div>
        {stalled && <button type="button" className="nexus-startup-retry" onClick={() => window.location.reload()}>Reload workspace <span aria-hidden="true">↻</span></button>}
        <div className="axionex-boot-footer"><span>Market analysis</span><span>Paper trading</span></div>
      </div>
    </div>
  );
}
