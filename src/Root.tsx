import { lazy, Suspense } from "react";
import { StartupScreen } from "./owner/StartupScreen.tsx";

const OwnerAccess = lazy(() => import("./owner/OwnerAccess.tsx").then(m => ({ default: m.OwnerAccess })));
const Workstation = lazy(() => import("./Workstation.tsx").then(m => ({ default: m.Workstation })));

/** The private session is resolved before the chart runtime is requested. */
export function Root() {
  const workspace = <Suspense fallback={<StartupScreen phase="Preparing workspace…" />}><Workstation /></Suspense>;
  if (import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1") return workspace;
  return (
    <Suspense fallback={<StartupScreen phase="Checking workstation access…" />}>
      <OwnerAccess>{workspace}</OwnerAccess>
    </Suspense>
  );
}
