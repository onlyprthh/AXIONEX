import { useEffect, useRef } from "react";
import { canSyncToSupabase, getSupabaseUserId } from "../services/supabase.ts";

// In-memory guard so the migration runs at most once per page load even
// when several chart panels mount this hook (the 4-chart overview mounts
// more than one ChartPanel).
const ranFor = new Set<string>();

/**
 * Run the Phase 3 browser-data migration once, on first sign-in.
 *
 * Mounted in ChartPanel next to useSupabasePrefsSync (same lifecycle: the
 * chart mounts only after OwnerAccess authorizes, so a session exists when
 * this runs). The migration itself is idempotent and guarded by a
 * per-user completion marker, so a second mount (or a later sign-in) is a
 * no-op. Re-running on demand is the MigrationPanel's job, not this hook's.
 *
 * The migration engine is loaded lazily (dynamic import) so it does not
 * count against the first-load payload budget — it is only needed after
 * the owner signs in, never on the anonymous first paint.
 */
export function useDataMigration(): void {
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    const owner = getSupabaseUserId();
    if (!owner || !canSyncToSupabase()) return;
    if (ranFor.has(owner)) return;
    ranFor.add(owner);
    let cancelled = false;
    (async () => {
      try {
        const { runDataMigration, hasCompletedMigration } = await import("../services/migration.ts");
        if (cancelled) return;
        if (hasCompletedMigration(owner)) return;
        const summary = await runDataMigration();
        if (cancelled) return;
        if (summary.status !== "completed") {
          // Not complete — allow a retry on the next sign-in / remount.
          ranFor.delete(owner);
        }
      } catch (err) {
        if (!cancelled) {
          console.warn("[nexus] data migration auto-run failed", err);
          ranFor.delete(owner);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
}
