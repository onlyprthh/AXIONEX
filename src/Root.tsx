import { useCallback, useEffect, useState, type ReactNode } from "react";
import { StartupStage } from "./owner/StartupScreen.tsx";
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

/** A-019: there is no loading page. The terminal opens straight to the
 * chart — no overlay, no "taking longer" stall state. StartupStage renders
 * null while a report context exists, so the provider below carries a no-op
 * report: every stage in the tree reports into the void instead of raising
 * a screen. A stage that never resolves (a hung chunk fetch, a hung auth
 * call) now leaves a blank page instead of a loading page that never goes
 * away — and the stage itself is bounded where it lives (OwnerAccess
 * session restore, adapter boot), so the blank state is transient. */
export function Root() {
  // Download the public application code during session restoration. Only
  // OwnerAccess can mount it; this does not read private cloud data or bypass auth.
  useEffect(() => {
    if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1") void loadWorkstation().catch(() => undefined);
  }, []);
  const report = useCallback(() => {}, []);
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
    </StartupPhaseContext.Provider>
  );
}
