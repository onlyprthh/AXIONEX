import { useEffect, useState } from "react";
import { MIGRATION_EVENT, type MigrationSummary } from "../services/migration.ts";

/**
 * Data-migration panel (Phase 3).
 *
 * A small popover opened from the autosave status chip in the chart legend.
 * Shows the last migration summary in plain language, and lets the owner
 * re-run the migration (idempotent — a second run changes nothing) or
 * download the backup (a JSON file with every legacy key's raw value).
 *
 * The migration itself runs automatically once on first sign-in; this panel
 * is the manual re-run / inspection surface, not the trigger.
 *
 * The migration engine is loaded lazily (dynamic import) so the panel and
 * the engine do not count against the first-load payload budget — the panel
 * only appears when the owner opens it, and the engine only when a migration
 * actually runs. (MIGRATION_EVENT and the MigrationSummary type are the
 * only static imports; the event name is a string constant and the type is
 * erased at compile time.)
 */
export function MigrationPanel({ onClose }: { onClose: () => void }) {
  const [summary, setSummary] = useState<MigrationSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { getLastMigrationSummary } = await import("../services/migration.ts");
      if (!cancelled) setSummary(getLastMigrationSummary());
    })();
    const onStatus = async () => {
      const { getLastMigrationSummary } = await import("../services/migration.ts");
      if (!cancelled) setSummary(getLastMigrationSummary());
    };
    window.addEventListener(MIGRATION_EVENT, onStatus);
    return () => {
      cancelled = true;
      window.removeEventListener(MIGRATION_EVENT, onStatus);
    };
  }, []);

  const run = async () => {
    setRunning(true);
    try {
      const { runDataMigration } = await import("../services/migration.ts");
      const next = await runDataMigration();
      setSummary(next);
    } finally {
      setRunning(false);
    }
  };

  const download = async () => {
    const { downloadMigrationBackup } = await import("../services/migration.ts");
    if (downloadMigrationBackup()) setDownloaded(true);
  };

  const d = summary?.drawings;
  return (
    <div
      role="dialog"
      aria-label="Data migration"
      className="pointer-events-auto absolute top-7 right-2 z-20 w-80 rounded-md border border-border bg-card p-3 text-xs text-foreground shadow-lg"
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold">Data migration</span>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted">
          ✕
        </button>
      </div>
      {!summary ? (
        <p className="mt-2 text-muted-foreground">
          No migration has run yet in this browser. It runs automatically once when you sign in, moving your local drawings
          and settings to Supabase — with a backup kept first.
        </p>
      ) : (
        <div className="mt-2 space-y-1">
          <p>
            <span className="font-medium">Status: </span>
            {summary.status === "completed"
              ? "complete"
              : summary.status === "deferred"
                ? `deferred — ${summary.reason ?? "not signed in"}`
                : `partial — ${summary.errors.length} error${summary.errors.length === 1 ? "" : "s"}`}
          </p>
          {d && (
            <p>
              Drawings: {d.migrated} moved to Supabase
              {d.deduped ? `, ${d.deduped} already synced` : ""}
              {d.conflicts ? `, ${d.conflicts} conflict${d.conflicts === 1 ? "" : "s"} (cloud kept, local copy in backup)` : ""}
              {d.verified ? `, ${d.verified} verified` : ""}
              {d.found === 0 ? " — none found locally" : ""}
            </p>
          )}
          <p>
            Preferences: {summary.prefs.uploaded ? "uploaded to Supabase" : summary.prefs.reason || "unchanged"}
          </p>
          {summary.collections.length > 0 && (
            <p>
              Collections:{" "}
              {summary.collections.map((c) => `${c.name} (${c.imported} local, ${c.uploaded ? "synced" : "not synced"})`).join(", ")}
            </p>
          )}
          <p>
            Backup: {summary.backup.keys} keys snapshotted ({summary.backup.snapshots} snapshot{summary.backup.snapshots === 1 ? "" : "s"} kept)
          </p>
          {summary.errors.length > 0 && (
            <p className="text-muted-foreground">
              {summary.errors.slice(0, 3).join(" · ")}
              {summary.errors.length > 3 ? ` · +${summary.errors.length - 3} more` : ""}
            </p>
          )}
          <p className="text-muted-foreground">Last run: {summary.finishedAt.slice(0, 19).replace("T", " ")}</p>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => void run()}
          disabled={running}
          className="rounded bg-primary px-2.5 py-1.5 font-medium text-primary-foreground disabled:opacity-50"
        >
          {running ? "Migrating…" : "Run migration again"}
        </button>
        <button
          type="button"
          onClick={() => void download()}
          className="rounded border border-border px-2.5 py-1.5 font-medium"
        >
          {downloaded ? "Backup downloaded" : "Download backup"}
        </button>
      </div>
      <p className="mt-2 text-muted-foreground">
        Re-running is safe: already-migrated data is recognised and skipped, and the backup is never deleted.
      </p>
    </div>
  );
}
