import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Release guard for the hosted shell contract. The hosted Playwright suite
// additionally exercises navigation, geometry and focus with an owner fixture.
describe("hosted workstation layout integration", () => {
  const page = readFileSync(resolve(process.cwd(), "src/pages/TradingPage.tsx"), "utf8");
  it("keeps the single chart toolbar and right-side workspace rail", () => {
    expect(page).not.toContain('<header className="nexus-command">');
    expect(page.match(/nexus-chart-toolbar nexus-unified-toolbar/g)).toHaveLength(1);
    expect(page.match(/<nav className="nexus-utility-rail nexus-workspace-rail"/g)).toHaveLength(1);
    const toolbar = page.slice(page.indexOf('nexus-chart-toolbar nexus-unified-toolbar'), page.indexOf('<ChangeIntervalBox'));
    for (const control of ["<TopToolbar", "<WorkspaceHealth", "<FeedStatusStrip", "nexus-sync-chip", "<OwnerProfile"]) {
      expect(toolbar).toContain(control);
    }
    expect(page.indexOf('nexus-workspace-rail')).toBeGreaterThan(page.indexOf('nexus-inspector-panel'));
  });
  it("retains actual history diagnostics instead of masking partial data", () => {
    expect(page).toContain('engineState={{ inFlight: t.historyLoading, cooldownMs: t.historyCooldownMs }}');
  });
});
