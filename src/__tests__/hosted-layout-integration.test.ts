import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Release guard for the hosted shell contract (layout v2,
// redesign/layout-structure-v2). The hosted Playwright suite additionally
// exercises navigation, geometry and focus with an owner fixture.
describe("hosted workstation layout integration", () => {
  const page = readFileSync(resolve(process.cwd(), "src/pages/TradingPage.tsx"), "utf8");
  it("keeps the single chart toolbar and the far-left app rail", () => {
    expect(page).not.toContain('<header className="nexus-command">');
    expect(page.match(/nexus-chart-toolbar nexus-unified-toolbar/g)).toHaveLength(1);
    expect(page.match(/<nav className="nexus-utility-rail nexus-workspace-rail ax-app-rail"/g)).toHaveLength(1);
    // The app rail is the shell's first child (far left); the inspector
    // drawer lives inside the body, after it.
    expect(page.indexOf("nexus-workspace-rail ax-app-rail")).toBeLessThan(page.indexOf("nexus-inspector-panel"));
    // The market bar keeps only the chart toolbar: the menu lives in
    // the app rail, the profile at the rail's foot. The quote-health dot
    // that used to sit here is removed (bughunt #1, 6 Dec 2026).
    const toolbar = page.slice(page.indexOf("nexus-chart-toolbar nexus-unified-toolbar"), page.indexOf("<ChangeIntervalBox"));
    expect(toolbar).toContain("<TopToolbar");
    expect(toolbar).not.toContain("<WorkspaceHealth");
    for (const moved of ["<FeedStatusStrip", "nexus-sync-chip", "<OwnerProfile", "nexus-command-end"]) {
      expect(toolbar).not.toContain(moved);
    }
    // The bottom status bar is REMOVED (owner order, 6 Dec 2026): the
    // chart gains its 28px, and everything it carried lives in the top
    // row's live cluster, after the Change interval box. The UTC clock
    // and the live latency are NOT in the top row — they live in the
    // small bottom-right corner pill over the chart.
    expect(page).not.toContain("<ShellStatusBar");
    expect(page).not.toContain("ax-statusbar");
    const topRow = page.slice(page.indexOf("<ChangeIntervalBox"));
    expect(topRow).toContain("<TopStatusCluster");
    // The cluster carries the feed lights + sync chip — no clock, no
    // latency (those are the corner pill's), and no theme toggle (owner
    // order, 6 Dec 2026: the Dark toggle was removed from the top row;
    // theme is switchable from Settings and Super Search).
    const cluster = readFileSync(resolve(process.cwd(), "src/pages/chart/TopStatusCluster.tsx"), "utf8");
    expect(cluster).toContain("<FeedStatusStrip compact");
    expect(cluster).toContain("nexus-sync-chip");
    expect(cluster).not.toContain('"Dark"');
    expect(cluster).not.toContain("Switch appearance");
    expect(cluster).not.toContain("useLocalClock()");
    expect(cluster).not.toContain("useFeedLatency");
    // The corner pill floats inside the chart surface, bottom-right.
    expect(page).toContain("<BottomRightCluster");
    expect(page.indexOf("<BottomRightCluster")).toBeGreaterThan(page.indexOf("ax-chart-surface"));
    const pill = readFileSync(resolve(process.cwd(), "src/pages/chart/BottomRightCluster.tsx"), "utf8");
    expect(pill).toContain("useUtcClock()");
    expect(pill).toContain("<Wifi");
    expect(pill).toContain("useFeedLatency");
    expect(pill).toContain("pointer-events-none");
    // The profile lives at the rail's foot, icon-only.
    expect(page).toContain("<OwnerProfile compact");
  });
  it("floats the drawing tools and overlays the panels as drawers", () => {
    // No fixed dock column reserves chart width any more.
    expect(page).not.toContain("nexus-drawing-dock");
    expect(page).toContain("ax-floating-tools");
    expect(page.indexOf("<LeftToolbar")).toBeGreaterThan(page.indexOf("ax-floating-tools"));
    expect(page).toContain('aria-label="Collapse drawing tools"');
    expect(page).toContain('aria-label="Open drawing tools"');
    // Inspector + order ticket are overlay drawers over the chart.
    expect(page).toContain("ax-drawer-inspector");
    expect(page).toContain("ax-drawer-order");
    expect(page).toContain('className={`nexus-inspector ax-drawer ax-drawer-inspector');
  });
  it("retains actual history diagnostics instead of masking partial data", () => {
    expect(page).toContain('engineState={{ inFlight: t.historyLoading, cooldownMs: t.historyCooldownMs }}');
  });
});
