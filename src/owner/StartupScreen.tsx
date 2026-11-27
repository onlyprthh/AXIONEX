export function NexusBrand() {
  return (
    <div className="nexus-brand">
      <svg width="35" height="35" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <path d="M6 32V8l28 24V8" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M13 32V20M27 20V8" stroke="#759bea" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span>NEXUS<small>PRIVATE WORKSTATION</small></span>
    </div>
  );
}

export function StartupScreen({ phase, leaving = false }: { phase: string; leaving?: boolean }) {
  return (
    <div className={`nexus-startup nexus-atmosphere${leaving ? " nexus-startup-exit" : ""}`} role="status" aria-live="polite">
      <div className="nexus-startup-content">
        <div className="nexus-orbit" aria-hidden="true"><i /><i /><i /></div>
        <NexusBrand />
        <p className="nexus-eyebrow">SESSION INITIALIZATION</p>
        <p className="nexus-startup-phase">{phase}</p>
        <div className="nexus-progress" aria-hidden="true"><span /></div>
      </div>
      <footer className="nexus-footer"><span>SECURE WORKSPACE</span><span>FINANCIAL INFRASTRUCTURE</span></footer>
    </div>
  );
}
