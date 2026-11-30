import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Regression guard (1 Dec 2026, Prtha's order): the "Offline — saved
// locally" autosave status chip is gone completely. It sat absolutely
// positioned over the chart pane and overlapped the watchlist Symbol
// header (the screenshot showed it colliding with the Symbol column and
// the price). The chip rendered in every sync state, so removing only the
// offline text would have left the same overlapping element behind in
// the other states — the whole chip goes, not one string.
describe("offline autosave badge removed", () => {
  const panel = readFileSync(resolve(process.cwd(), "src/pages/trading/ChartPanel.tsx"), "utf8");
  it("renders no autosave status chip text in any sync state", () => {
    for (const text of [
      "Offline — saved locally",
      "● Saving…",
      "● Saved to Supabase",
      "● Sync conflict — resolve",
      "● Sync stuck — retry",
      "● Saved locally",
      "Autosave and data migration status",
    ]) {
      expect(panel).not.toContain(text);
    }
  });
  it("keeps the underlying autosave and migration surfaces working", () => {
    // Offline autosave itself is untouched — only the visible chip goes.
    expect(panel).toContain("useSupabasePrefsSync(workspaceServices)");
    expect(panel).toContain("useDataMigration()");
    // The migration panel stays reachable from the owner menu event, and
    // the Sync diagnostics button stays in place.
    expect(panel).toContain('window.addEventListener("nexus-open-migration"');
    expect(panel).toContain('aria-label="Sync diagnostics"');
  });
});
