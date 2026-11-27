import { useState } from "react";
import { readWorkspaceFile, WORKSPACE_FILE_LIMIT, type WorkspaceFile } from "../../lib/workspace-transfer.ts";
import { Modal } from "./ui.tsx";

const modeName = { analysis: "Analysis", focus: "Focus", overview: "Four-market overview" };

export function WorkspaceImportDialog({ onApply, onClose }: { onApply: (file: WorkspaceFile) => void; onClose: () => void }) {
  const [pending, setPending] = useState<WorkspaceFile | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);

  async function load(file: File | undefined) {
    setPending(null);
    setError("");
    if (!file) return;
    if (file.size > WORKSPACE_FILE_LIMIT) {
      setError("Choose a NEXUS workspace file under 16 KB.");
      return;
    }
    setReading(true);
    try {
      const workspace = readWorkspaceFile(await file.text(), window.innerWidth, window.innerHeight);
      if (workspace) setPending(workspace);
      else setError("This file is not a supported NEXUS workspace.");
    } catch {
      setError("The workspace file could not be read.");
    } finally {
      setReading(false);
    }
  }

  return (
    <Modal open title="Import workspace" width={460} onClose={onClose} manageFocus>
      <div className="space-y-4 p-4 text-sm">
        <label className="block">
          <span className="mb-2 block">Workspace file</span>
          <input data-autofocus type="file" accept=".json,application/json" disabled={reading} onChange={event => { void load(event.target.files?.[0]); }} />
        </label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {pending && <dl className="grid grid-cols-2 gap-2">
          <dt>Workspace mode</dt><dd>{modeName[pending.layout.mode]}</dd>
          <dt>Theme</dt><dd className="capitalize">{pending.theme}</dd>
          <dt>Watchlist width</dt><dd>{pending.layout.sideWidth} px</dd>
          <dt>Trading panel height</dt><dd>{pending.layout.bottomHeight} px</dd>
        </dl>}
        <div className="flex justify-end gap-2">
          <button type="button" className="nexus-settings-cancel rounded-md border px-3 py-2" onClick={onClose}>Cancel</button>
          <button type="button" className="nexus-settings-apply rounded-md px-3 py-2 disabled:opacity-50" disabled={!pending || reading} onClick={() => { if (pending) onApply(pending); }}>Apply workspace</button>
        </div>
      </div>
    </Modal>
  );
}
