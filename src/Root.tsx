import { useCallback, useEffect, useState, type ReactNode } from "react";
import { StartupScreen, StartupStage } from "./owner/StartupScreen.tsx";
import { StartupPhaseContext } from "./owner/startup-context.ts";

const loadOwnerAccess = () => import("./owner/OwnerAccess.tsx").then(m => m.OwnerAccess);
type WorkstationComponent = typeof import("./Workstation.tsx").Workstation;
let workstationModule: Promise<WorkstationComponent> | undefined;
const loadWorkstation = () => workstationModule ??= import("./Workstation.tsx")
  .then(m => m.Workstation)
  .catch(error => { workstationModule = undefined; throw error; });

// The app already has a startup overlay. Loading these two route modules
// explicitly avoids waiting for a second Suspense fallback to reveal.
function StartupModule<T>({ load, phase, children }: {
  load: () => Promise<T>;
  phase: string;
  children: (component: T) => ReactNode;
}) {
  const [result, setResult] = useState<{ component: T } | { error: unknown } | null>(null);
  useEffect(() => {
    let active = true;
    void load().then(component => {
      if (active) setResult({ component });
    }, error => {
      if (active) setResult({ error });
    });
    return () => { active = false; };
  }, [load]);
  if (!result) return <StartupStage phase={phase} />;
  if ("error" in result) throw result.error;
  return children(result.component);
}

/** A single overlay stays mounted across auth, imports and adapter boot. */
export function Root() {
  // Download the public application code during session restoration. Only
  // OwnerAccess can mount it; this does not read private cloud data or bypass auth.
  useEffect(() => {
    if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1") void loadWorkstation().catch(() => undefined);
  }, []);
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
    }, startup.leaving ? 90 : 15_000);
    return () => window.clearTimeout(timer);
  }, [startup]);
  const workspace = (
    <StartupModule load={loadWorkstation} phase="Preparing workspace…">
      {Workstation => <Workstation />}
    </StartupModule>
  );
  return (
    <StartupPhaseContext.Provider value={report}>
      {import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1" ? workspace : (
        <StartupModule load={loadOwnerAccess} phase="Checking workstation access…">
          {OwnerAccess => <OwnerAccess>{workspace}</OwnerAccess>}
        </StartupModule>
      )}
      {startup.visible && <StartupScreen phase={startup.phase} leaving={startup.leaving} stalled={startup.stalled} />}
    </StartupPhaseContext.Provider>
  );
}
