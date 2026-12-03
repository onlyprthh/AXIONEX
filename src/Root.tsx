import { Suspense, lazy, useEffect } from "react";

// A-036: there is no loading page anywhere in the app. A-019 made the
// React startup overlay render null, but the static boot splash in
// index.html ("Initializing workspace…") still showed on every initial
// load, and the overlay component was still reachable from the session
// restore path. Both are gone: the shell is empty, the overlay module
// is deleted, and lazy route chunks render nothing while they load
// (Suspense fallback null) — the chart appears the moment its code
// arrives, with no overlay, no stall state, no "taking longer" screen.
// A hung chunk or a hung auth call fails into the ErrorBoundary in
// main.tsx / the sign-in card with retry instead of a loading page
// that never goes away.
const OwnerAccess = lazy(() => import("./owner/OwnerAccess.tsx").then((m) => ({ default: m.OwnerAccess })));
const Workstation = lazy(() => import("./Workstation.tsx").then((m) => ({ default: m.Workstation })));

export function Root() {
  // Download the public application code during session restoration. Only
  // OwnerAccess can mount it; this does not read private cloud data or bypass auth.
  useEffect(() => {
    if (import.meta.env.VITE_NEXUS_OWNER_ACCESS === "1") void import("./Workstation.tsx").catch(() => undefined);
  }, []);
  const workspace = (
    <Suspense fallback={null}>
      <Workstation />
    </Suspense>
  );
  return import.meta.env.VITE_NEXUS_OWNER_ACCESS !== "1" ? workspace : (
    <Suspense fallback={null}>
      <OwnerAccess>{workspace}</OwnerAccess>
    </Suspense>
  );
}
