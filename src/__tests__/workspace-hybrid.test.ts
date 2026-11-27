import { describe, expect, it } from "vitest";
import { clampBottomHeight, clampSideWidth, normalizeWorkspaceLayout } from "../lib/workspace-layout.ts";
import { classifyQuote, quoteAgeMs } from "../lib/workspace-health.ts";
describe("hybrid workspace layout", () => {
  it("rejects corrupt or impossible stored layout values", () => {
    expect(normalizeWorkspaceLayout({ mode: "bad", sideWidth: Infinity, bottomHeight: -40 }, 1200, 800)).toEqual({ mode: "analysis", sideWidth: 260, bottomHeight: 120 });
    expect(normalizeWorkspaceLayout(null, 1200, 800).mode).toBe("analysis");
  });
  it("preserves chart space and bounds panels on viewport changes", () => {
    expect(clampSideWidth(1000, 1000)).toBe(400);
    expect(clampBottomHeight(1000, 600)).toBe(420);
    expect(normalizeWorkspaceLayout({ mode: "focus", sideWidth: 300, bottomHeight: 200 }, 1200, 800).mode).toBe("focus");
  });
});
describe("truthful quote health", () => {
  const now = 1_800_000_000_000;
  const base = { replay: false, networkOnline: true, now };
  it("handles seconds, milliseconds and invalid future timestamps", () => {
    expect(quoteAgeMs(now / 1000 - 5, now)).toBe(5000);
    expect(quoteAgeMs(now - 5000, now)).toBe(5000);
    expect(quoteAgeMs(now + 60_000, now)).toBeNull();
  });
  it("does not label cached, delayed, missing or old quotes as live", () => {
    expect(classifyQuote({ ...base, feedState: "cached", timestamp: now })).toBe("cached");
    expect(classifyQuote({ ...base, delayed: true, timestamp: now })).toBe("delayed");
    expect(classifyQuote(base)).toBe("waiting");
    expect(classifyQuote({ ...base, timestamp: now - 70_000 })).toBe("aging");
    expect(classifyQuote({ ...base, timestamp: now - 1000 })).toBe("recent");
  });
  it("distinguishes replay and network loss", () => {
    expect(classifyQuote({ ...base, replay: true, networkOnline: false })).toBe("replay");
    expect(classifyQuote({ ...base, networkOnline: false, timestamp: now })).toBe("offline");
  });
});
