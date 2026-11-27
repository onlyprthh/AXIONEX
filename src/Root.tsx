import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { StartupScreen, StartupStage } from "./owner/StartupScreen.tsx";
import { StartupPhaseContext } from "./owner/startup-context.ts";

const OwnerAccess = lazy(() => import("./owner/OwnerAccess.tsx").then(m => ({ default: m.OwnerAccess })));
const Workstation = lazy(() => import("./Workstation.tsx").then(m => ({ default: m.Workstation })));

/** A single overlay stays mounted across auth, imports, adapter boot and chart history. */
export function Root() {
  const [startup, setStartup] = useState({ phase: "Initializing workspace…", leaving: false, visible: true, stalled: false });
  const report = useCallback((phase: string | null) => {
    setStartup(current => {
      if (phase === null) return current.leaving ? current : { ...current, leaving: true, stalled: false };
      if (phase === current.phase && !current.leaving) return current;
      return { phase, leaving: false, visible: true, stalled: false };
    });
  }, []);
  // Keep the overlay while a stage is still active and discard timers from earlier stages.
  useEffect(() => {
    if (!startup.visible || startup.stalled) return;
    const timer = window.setTimeout(() => {
      setStartup(current => current !== startup ? current : startup.leaving
        ? { ...current, visible: false }
        : { ...current, stalled: true });
    }, startup.leaving ? 400 : 25_000);
    return () => window.clearTimeout(timer);
  }, [startup]);
  const workspace = <Suspense fallback={<StartupStage phase="Preparing workspace…" />}><Workstation /></Suspense>;
  return (
    <StartupPhaseContext.Provider value={report}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1" ? workspace :
        <Suspense fallback={<StartupStage phase="Checking workstation access…" />}><OwnerAccess>{workspace}</OwnerAccess></Suspense>}
      {startup.visible && <StartupScreen phase={startup.phase} leaving={startup.leaving} stalled={startup.stalled} />}
    </StartupPhaseContext.Provider>
  );
}
