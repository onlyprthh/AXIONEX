import { useState, type ReactNode } from "react";
import { reloadWorkspace } from "../lib/chunk-recovery.ts";

export function WorkspaceReloadButton({ children, className }: { children: ReactNode; className?: string }) {
  const [state, setState] = useState<"ready" | "checking" | "blocked">("ready");

  async function reload() {
    setState("checking");
    if (!(await reloadWorkspace())) setState("blocked");
  }

  return (
    <>
      <button type="button" className={className} disabled={state === "checking"} onClick={() => void reload()}>
        {state === "checking" ? "Checking workspace…" : children}
      </button>
      {state === "blocked" && <p role="alert">Workspace changes could not be secured. The current tab is still open.</p>}
    </>
  );
}
