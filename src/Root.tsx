import { lazy, Suspense, useEffect, useState } from "react";
import { StartupPhaseContext, StartupScreen, StartupStage } from "./owner/StartupScreen.tsx";

const OwnerAccess = lazy(() => import("./owner/OwnerAccess.tsx").then(m => ({ default: m.OwnerAccess })));
const Workstation = lazy(() => import("./Workstation.tsx").then(m => ({ default: m.Workstation })));

/** A single overlay stays mounted across auth, imports, adapter boot and chart history. */
export function Root() {
  const [phase, setPhase] = useState<string | null>("Initializing workspace…");
  const [visible, setVisible] = useState(true);
  const [lastPhase, setLastPhase] = useState("Initializing workspace…");
  useEffect(() => {
    if (phase !== null) {
      setLastPhase(phase);
      setVisible(true);
      return;
    }
    const timer = window.setTimeout(() => setVisible(false), 400);
    return () => window.clearTimeout(timer);
  }, [phase]);
  // A boot failure must not leave an opaque overlay trapping the retry UI.
  useEffect(() => {
    if (phase === null) return;
    const timer = window.setTimeout(() => setPhase(null), 25000);
    return () => window.clearTimeout(timer);
  }, [phase]);
  const workspace = <Suspense fallback={<StartupStage phase="Preparing workspace…" />}><Workstation /></Suspense>;
  return (
    <StartupPhaseContext.Provider value={setPhase}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1" ? workspace :
        <Suspense fallback={<StartupStage phase="Checking workstation access…" />}><OwnerAccess>{workspace}</OwnerAccess></Suspense>}
      {visible && <StartupScreen phase={phase ?? lastPhase} leaving={phase === null} />}
    </StartupPhaseContext.Provider>
  );
}
