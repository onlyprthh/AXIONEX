import { createContext, useContext, useLayoutEffect } from "react";

export const StartupPhaseContext = createContext<((phase: string | null) => void) | null>(null);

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
      <span>WORKSTATION<small>PRIVATE TERMINAL</small></span>
    </div>
  );
}

export function StartupScreen({ phase, leaving = false, stalled = false }: { phase: string; leaving?: boolean; stalled?: boolean }) {
  return (
    <div className={`nexus-startup nexus-atmosphere${leaving ? " nexus-startup-exit" : ""}`} role="status" aria-live="polite">
      <div className="nexus-startup-content">
        <NexusBrand />
        <p className="nexus-eyebrow">SESSION INITIALIZATION</p>
        <p className="nexus-startup-phase">{phase}</p>
        <div className="nexus-progress" aria-hidden="true"><span /></div>
        {stalled && <button type="button" className="nexus-startup-retry" onClick={() => window.location.reload()}>Connection is taking longer than expected · Reload</button>}
      </div>
      <footer className="nexus-footer"><span>SECURE WORKSPACE</span><span>FINANCIAL INFRASTRUCTURE</span></footer>
    </div>
  );
}
