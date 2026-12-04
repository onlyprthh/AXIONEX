import { describe, expect, it } from "vitest";
import { clampBottomHeight, clampSideWidth, nextSideWidthOnResize, normalizeWorkspaceLayout } from "../lib/workspace-layout.ts";
import { classifyQuote, quoteAgeMs, resolveMarketClosure, scheduledClosure } from "../lib/workspace-health.ts";
import { readWorkspaceFile } from "../lib/workspace-transfer.ts";
describe("hybrid workspace layout", () => {
  it("rejects corrupt or impossible stored layout values", () => {
    expect(normalizeWorkspaceLayout({ mode: "bad", sideWidth: Infinity, bottomHeight: -40 }, 1200, 800)).toEqual({ mode: "analysis", sideWidth: 332, bottomHeight: 120 });
    expect(normalizeWorkspaceLayout(null, 1200, 800).mode).toBe("analysis");
  });
  it("preserves chart space and bounds panels on viewport changes", () => {
    expect(clampSideWidth(1000, 1000)).toBe(400);
    expect(clampBottomHeight(1000, 600)).toBe(420);
    expect(normalizeWorkspaceLayout({ mode: "focus", sideWidth: 300, bottomHeight: 200 }, 1200, 800).mode).toBe("focus");
  });
  it("never clamps the side panel below its 332px content minimum", () => {
    // 332px is the measured watchlist fit minimum (F1): default value
    // tracks + row actions + the 99px symbol cell. Widths below it lift
    // to the floor; widths above it pass through unchanged.
    expect(clampSideWidth(100, 1600)).toBe(332);
    expect(clampSideWidth(260, 1600)).toBe(332);
    expect(clampSideWidth(320, 1600)).toBe(332);
    expect(clampSideWidth(400, 1600)).toBe(400);
    expect(clampSideWidth(1000, 900)).toBe(332);
  });
  it("restores the wide side width when the viewport widens again", () => {
    // Narrow viewport squeezes 500px out and remembers it…
    const narrowed = nextSideWidthOnResize(500, 500, 1600, 1000);
    expect(narrowed).toEqual({ width: 400, lastWide: 500 });
    // …a further shrink keeps the remembered width…
    expect(nextSideWidthOnResize(400, 500, 1000, 900)).toEqual({ width: 332, lastWide: 500 });
    // …and widening restores it instead of keeping the narrow value.
    expect(nextSideWidthOnResize(300, 500, 900, 1600)).toEqual({ width: 500, lastWide: 500 });
    // A height-only resize just re-clamps to the 332px floor; a wider
    // user width is never widened.
    expect(nextSideWidthOnResize(320, 320, 1600, 1600)).toEqual({ width: 332, lastWide: 320 });
    expect(nextSideWidthOnResize(400, 320, 1600, 1600)).toEqual({ width: 400, lastWide: 320 });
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

describe("portable workspace", () => {
  const layout = { mode: "focus", sideWidth: 320, bottomHeight: 240 } as const;
  it("only restores allowlisted appearance and clamps layout to the viewport", () => {
    const input = {
      format: "nexus-workspace", version: 1, layout: { ...layout, sideWidth: 900 }, theme: "dark",
      appearance: { colorBackground: "#171818", showWicks: false, alertSound: "another", userId: "private" },
      token: "fixture",
    };
    expect(readWorkspaceFile(JSON.stringify(input), 1000, 800)).toEqual({
      format: "nexus-workspace", version: 1, layout: { ...layout, sideWidth: 400 }, theme: "dark",
      appearance: { colorBackground: "#171818", showWicks: false },
    });
  });

  it("rejects invalid versions, layout and unsafe appearance", () => {
    const valid = { format: "nexus-workspace", version: 1, layout, theme: "dark", appearance: {} };
    expect(readWorkspaceFile("x".repeat(20_000), 1000, 800)).toBeNull();
    expect(readWorkspaceFile(JSON.stringify({ ...valid, version: 2 }), 1000, 800)).toBeNull();
    expect(readWorkspaceFile(JSON.stringify({ ...valid, appearance: { colorBackground: "url(https://example.test)" } }), 1000, 800)).toBeNull();
    expect(readWorkspaceFile(JSON.stringify({ ...valid, layout: { ...layout, sideWidth: "10" } }), 1000, 800)).toBeNull();
  });
});

describe("market closure", () => {
  it("distinguishes the FX weekend from outages across New York daylight saving time", () => {
    const fridaySummer = Date.parse("2026-07-10T21:00:00Z");
    const fridayWinter = Date.parse("2026-11-27T21:00:00Z");
    expect(scheduledClosure(null, "forex", fridaySummer)).toContain("FX weekend");
    expect(scheduledClosure(null, "forex", fridayWinter)).toBeNull();
    expect(scheduledClosure(null, "forex", fridayWinter + 3_600_000)).toContain("FX weekend");
    expect(scheduledClosure(null, "commodity", fridaySummer)).toBeNull();
    const base = { replay: false, networkOnline: true, now: fridaySummer };
    expect(classifyQuote({ ...base, feedState: "disconnected", closed: true })).toBe("closed");
    expect(classifyQuote({ ...base, feedState: "reconnecting", timestamp: fridaySummer })).toBe("reconnecting");
    expect(classifyQuote({ ...base, networkOnline: false, closed: true })).toBe("offline");
  });

  it("gives instrument sessions priority and identifies exchange holidays", () => {
    const sessions = { timezone: "America/New_York", session: "0930-1600", holidays: "20261126" };
    expect(scheduledClosure(sessions, "stock", Date.parse("2026-11-26T16:00:00Z"))).toBe("Exchange holiday");
    expect(scheduledClosure(sessions, "stock", Date.parse("2026-11-27T16:00:00Z"))).toBeNull();
  });

  it("resolveMarketClosure: a provider notice wins, a fresh quote outweighs the calendar", () => {
    // Part B: the one closure policy shared by health, banners and the
    // candle lifecycle (ported from main). Unknown is not confirmed open.
    const schedule = "Standard FX weekend hours (New York time)";
    const notice = "Market closed — last traded bars";
    expect(resolveMarketClosure(notice, schedule, 120_000)).toBe(notice);
    expect(resolveMarketClosure(notice, schedule, 1_000)).toBe(notice);
    expect(resolveMarketClosure(null, schedule, 1_000)).toBeNull();
    expect(resolveMarketClosure(null, schedule, 61_000)).toBe(schedule);
    expect(resolveMarketClosure(null, schedule, null)).toBe(schedule);
    expect(resolveMarketClosure(null, null, null)).toBeNull();
  });
});
