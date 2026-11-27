import { useEffect } from "react";
import { canSyncToSupabase, getSupabaseUserId } from "../services/supabase.ts";
import { workspaceScope } from "../services/workspace-scope.ts";

// Shared by the chart panels. The durable completion marker lives in the
// migration service, while this guard covers the dynamic import and run.
const runningScopes = new Set<string>();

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
  useEffect(() => {
    const owner = getSupabaseUserId();
    if (!owner || !canSyncToSupabase()) return;
    const scope = workspaceScope(owner);
    if (!scope || runningScopes.has(scope)) return;
    runningScopes.add(scope);
    // StrictMode and chart layout changes can remount the panel before
    // the import resolves. The migration belongs to the owner, so check
    // that scope at startup and let the service guard each read/write.
    void import("../services/migration.ts").then(async ({ runDataMigration, hasCompletedMigration }) => {
      if (workspaceScope() !== scope || hasCompletedMigration(owner)) return;
      await runDataMigration();
    }).catch((error) => {
      console.warn("[nexus] data migration auto-run failed", error);
    }).finally(() => {
      runningScopes.delete(scope);
    });
  }, []);
}
