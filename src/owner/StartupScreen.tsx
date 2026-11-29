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
      <img className="axionex-brand-mark" src="/workstation.svg" alt="" width="35" height="35" />
      <span>AXIONEX<small>PRIVATE TERMINAL</small></span>
    </div>
  );
}

export function StartupScreen({ phase, leaving = false, stalled = false }: { phase: string; leaving?: boolean; stalled?: boolean }) {
  return (
    <div className={`nexus-startup nexus-atmosphere axionex-startup${leaving ? " nexus-startup-exit" : ""}`} role="status" aria-live="polite">
      <div className="axionex-grid" aria-hidden="true" />
      <div className="axionex-orbit" aria-hidden="true"><i /><i /><i /></div>
      <div className="nexus-startup-content axionex-core">
        <img src="/workstation.svg" className="axionex-core-mark" alt="" width="88" height="88" />
        <div className="axionex-wordmark">AXIONEX</div>
        <p className="axionex-subtitle">PRIVATE MARKET WORKSPACE</p>
        <div className="axionex-stage"><p className="nexus-startup-phase">{phase}</p>
        <div className="nexus-progress" aria-hidden="true"><span /></div></div>
        {stalled && <button type="button" className="nexus-startup-retry" onClick={() => window.location.reload()}>Connection is taking longer than expected · Reload</button>}
      </div>
      <footer className="nexus-footer"><span>AXIONEX / PRIVATE TERMINAL</span><span>MARKET ANALYSIS · PAPER TRADING</span></footer>
    </div>
  );
}
