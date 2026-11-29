import { useContext, useLayoutEffect } from "react";
import { StartupPhaseContext } from "./startup-context.ts";
import { WorkspaceReloadButton } from "../components/WorkspaceReloadButton.tsx";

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
  return (
    <div className={`nexus-startup axionex-boot${leaving ? " nexus-startup-exit" : ""}`} data-state={stalled ? "stalled" : "loading"}>
      <div className="axionex-boot-glass" aria-hidden="true" />
      <div className="axionex-boot-content">
        <div className="axionex-boot-signature">
          <img src="/axionex-mark.svg" alt="" width="64" height="64" />
          <strong>Axionex</strong>
        </div>
        <div className="axionex-boot-status" role="status" aria-live="polite" aria-atomic="true">
          <span className="axionex-boot-light" aria-hidden="true" />
          <p className="axionex-boot-phase">{phase}</p>
        </div>
        <div className="axionex-boot-recovery" hidden={!stalled}>
          <p className="axionex-boot-delay" role="status">This stage is taking longer than expected.</p>
          <WorkspaceReloadButton className="axionex-boot-retry">Reload workspace</WorkspaceReloadButton>
        </div>
      </div>
    </div>
  );
}
