import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { DrawingsPrimitive } from "../lib/chart-plugins/drawing-tools/drawings-primitive.ts";
import {
  calculateVolumeProfile,
  profileRange,
} from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import {
  getToolSchema,
  schemaDefaultsFor,
  validateStylePatch,
} from "../pages/trading/drawing-settings-schema.ts";
import { DrawingSettingsDialog } from "../pages/trading/DrawingToolsOverlay.tsx";
import type { DrawingLine, DrawingTool } from "../pages/trading/constants.ts";

// Anchored volume profile (avp recon 10): one anchor, the profile grows
// from it to the last bar. TV's AVP help page ("Anchored volume profile",
// read live 29 Nov 2026) lists Inputs Rows Layout / Row Size, Volume,
// Value Area Volume — NO Extend Right — and a single anchor "#1 (bar)".
// The mocks model the real chart-time boundary (see profile-drag-commit).

const T0 = 1_700_000_000;
const HOUR = 3600;

function avpBars(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    time: toChartTime(T0 + i * HOUR),
    open: 65000,
    high: 65100,
    low: 64900,
    close: 65050,
    volume: 100,
  }));
}

function buildManager(tool: DrawingTool = "avp") {
  const bars = avpBars(100);
  const container = document.createElement("div");
  document.body.appendChild(container);
  container.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  const timeScale = {
    coordinateToTime: (x: number) => toChartTime(T0 + x * 60),
    timeToCoordinate: (t: number) => (fromChartTime(t) - T0) / 60,
    coordinateToLogical: (x: number) => x / 10,
    logicalToCoordinate: (l: number) => l * 10,
    width: () => 800,
    height: () => 30,
    getVisibleLogicalRange: () => ({ from: 0, to: 100 }),
    subscribeVisibleLogicalRangeChange: () => undefined,
    unsubscribeVisibleLogicalRangeChange: () => undefined,
  };
  const chart = {
    timeScale: () => timeScale,
    paneSize: () => ({ width: 800, height: 600 }),
    options: () => ({ layout: { background: { type: "solid", color: "#101113" } }, crosshair: { mode: 0 } }),
  };
  const series = {
    data: () => bars,
    coordinateToPrice: (y: number) => 65000 - y * 10,
    priceToCoordinate: (p: number) => (65000 - p) / 10,
    priceFormatter: () => ({ format: (v: number) => String(v) }),
    options: () => ({ priceFormat: { minMove: 0.01 } }),
    attachPrimitive: (p: { attached: (a: unknown) => void }) =>
      p.attached({ chart, series, requestUpdate: () => undefined }),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  const onAdd = vi.fn((_d: DrawingLine) => undefined);
  const onUpdate = vi.fn((_d: DrawingLine) => undefined);
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: {
      onAdd,
      onUpdate,
      onRemove: () => undefined,
      onToolFinished: () => undefined,
    },
  });
  manager.setTool(tool);
  manager.setVolumeSeries({
    data: () => bars.map((b) => ({ time: b.time, value: 100 })),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  } as never);
  const primitive = (manager as unknown as { primitive: DrawingsPrimitive }).primitive;
  return { manager, container, onAdd, onUpdate, bars, primitive };
}

function mouse(type: string, target: EventTarget, x: number, y: number) {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
}

describe("avp schema (avp recon 10)", () => {
  it("has TV's Inputs order without Extend right, and the same 4 tabs as FRVP", () => {
    const s = getToolSchema("avp");
    expect(s.tabs).toEqual(["inputs", "style", "coordinates", "visibility"]);
    expect(s.title({} as DrawingLine)).toBe("Anchored volume profile");
    const byTab = (tab: string) => s.fields.filter((f) => f.tab === tab).map((f) => f.key);
    // TV's AVP help page: Inputs are only Rows Layout / Row Size, Volume,
    // Value Area Volume. An anchored profile always grows to the last bar,
    // so Extend Right was a dead control here (resolveDrawing ignores it
    // for anchored profiles); FRVP keeps it. "Labels on price scale" is
    // the one app addition on Inputs — it was buried at the bottom of
    // Style and never found (live check 1 Dec 2026).
    expect(byTab("inputs")).toEqual([
      "profileRowLayout", "profileRows", "profileRowSize", "profileVolumeMode", "profileValueArea", "profileShowPriceScaleLabels",
    ]);
    expect(byTab("inputs")).not.toContain("profileExtendRight");
    expect(getToolSchema("frvp").fields.map((f) => f.key)).toContain("profileExtendRight");
    expect(s.fields.map((f) => f.key)).not.toContain("text");
    expect(schemaDefaultsFor("avp")).toMatchObject({
      // A-029 live capture: AVP Value Area Volume is 62, FRVP's is 60.
      // A-034: Row Size is 100 rows (the A-029 "24" is superseded).
      profileRows: 100, profileValueArea: 62, profileVolumeMode: "upDown",
    });
    expect(schemaDefaultsFor("avp")).not.toHaveProperty("profileExtendRight");
    expect(schemaDefaultsFor("frvp")).toMatchObject({ profileExtendRight: false });
  });

  it("drops Extend right patches for AVP but keeps them for FRVP", () => {
    expect(validateStylePatch("avp", { profileExtendRight: true } as never)).toEqual({});
    expect(validateStylePatch("frvp", { profileExtendRight: true })).toEqual({ profileExtendRight: true });
  });
});

describe("avp dialog (avp recon 10)", () => {
  const avp: DrawingLine = { id: "a1", type: "avp", time: 1000, price: 100, color: "#2962ff" };
  const renderDialog = (drawing: DrawingLine) => {
    const onUpdate = vi.fn();
    render(
      <DrawingSettingsDialog
        drawing={drawing}
        currentTf="15m"
        onUpdate={onUpdate}
        onRemove={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    return { onUpdate };
  };

  it("shows Inputs without Extend right; FRVP still shows it", () => {
    renderDialog(avp);
    expect(screen.getByRole("dialog", { name: "Anchored volume profile settings" })).toBeInTheDocument();
    expect(screen.getByLabelText("Row size")).toBeInTheDocument();
    expect(screen.queryByText("Extend right")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Text" })).toBeNull();
  });

  it("keeps Extend right on the FRVP dialog", () => {
    renderDialog({ ...avp, type: "frvp", time2: 2000, price2: 50 });
    expect(screen.getByText("Extend right")).toBeInTheDocument();
  });
});

describe("avp placement (avp recon 10)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("commits on a single click — TV: click the chart to select the anchor", () => {
    built = buildManager("avp");
    mouse("mousedown", built.container, 400, 300);
    mouse("mouseup", window, 400, 300);
    expect(built.onAdd).toHaveBeenCalledTimes(1);
    const d = built.onAdd.mock.calls[0]![0];
    expect(d.type).toBe("avp");
    // x=400 → T0+24000s, price 65000−3000=62000. A single anchor in
    // `points`; time2/price2 mirror it, as for every point tool
    // (makePoints), and profilePoints() reads only the one anchor.
    expect(d.time).toBe(T0 + 24000);
    expect(d.price).toBe(62000);
    expect(d.points).toHaveLength(1);
    expect(d.time2).toBe(d.time);
    expect(d.price2).toBe(d.price);
  });
});

describe("avp anchor drag (avp recon 10)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("moves only the anchor and recomputes from it; never invents a second anchor", () => {
    built = buildManager("avp");
    built.manager.setTool("none");
    built.manager.setDrawings([
      {
        id: "a1", type: "avp", color: "#2962ff",
        time: T0 + 10 * HOUR, price: 64000,
        profileVolumeMode: "delta",
      },
    ]);
    // The visible anchor handle sits at the derived POC price, not the
    // stored anchor price — compute it from the same profile function the
    // app resolves with, so the test cannot drift from the renderer.
    const resolved = calculateVolumeProfile(
      built.bars.map((b) => ({ open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume })),
      24, 70, 0.01,
    );
    expect(resolved.kind).toBe("profile");
    if (resolved.kind !== "profile") return;
    const handleX = 600; // bar 10: (fromChartTime(T0+36000)-T0)/60
    const handleY = (65000 - resolved.profile.pocPrice) / 10;
    mouse("mousedown", built.container, handleX, handleY);
    mouse("mousemove", window, handleX + 30, handleY);
    mouse("mouseup", window, handleX + 30, handleY);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    // +30px → +1800s on the single anchor; the dragged price is the POC
    // price at the handle, and no second anchor appears.
    expect(d.time).toBe(T0 + 10 * HOUR + 1800);
    expect(d.price).toBe(resolved.profile.pocPrice);
    expect(d.time2).toBeUndefined();
    expect(d.price2).toBeUndefined();
    expect(d.profileVolumeMode).toBe("delta");
  });
});

describe("avp progressive extension (avp recon 10)", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("extends the profile as new bars arrive, without a second anchor", () => {
    built = buildManager("avp");
    built.manager.setTool("none");
    built.manager.setDrawings([
      { id: "a1", type: "avp", color: "#2962ff", time: T0 + 10 * HOUR, price: 64000 },
    ]);
    // The 100 identical bars span y −10..10 (hi 65100, lo 64900), so the
    // box hit region is y −14..14: (700, 20) is outside it.
    mouse("mousedown", built.container, 700, 20);
    mouse("mouseup", window, 700, 20);
    expect(built.onUpdate).not.toHaveBeenCalled();
    // Ten new bars arrive with a wider range (hi 65200, lo 64800): the
    // profile must recompute — in the real chart lightweight-charts calls
    // dataUpdated() on the primitive when series data changes.
    for (let i = 0; i < 10; i++) {
      built.bars.push({
        time: toChartTime(T0 + (100 + i) * HOUR),
        open: 65000, high: 65200, low: 64800, close: 65050, volume: 100,
      });
    }
    (built.primitive as unknown as { dataUpdated: () => void }).dataUpdated();
    // The box now spans y −20..20, so y=20 is inside the extended range —
    // but the body is the row bars, not the box, and the bottom row's bar
    // is short (only the 10 new bars reach it), ending near the pane's
    // right edge: (750, 20) is on it, while the old box-centre point
    // (700, 20) is empty space left of it. A body drag starts, slides
    // the single anchor, and invents no second anchor. The move stays
    // inside the pane (posFromClient drops out-of-pane moves).
    mouse("mousedown", built.container, 750, 20);
    mouse("mousemove", window, 780, 20);
    mouse("mouseup", window, 780, 20);
    expect(built.onUpdate).toHaveBeenCalledTimes(1);
    const d = built.onUpdate.mock.calls[0]![0];
    expect(d.time).toBe(T0 + 10 * HOUR + 1800);
    expect(d.price).toBe(64000);
    expect(d.time2).toBeUndefined();
    expect(d.price2).toBeUndefined();
  });
});

describe("avp range: replay clamp and progressive growth (avp recon 10)", () => {
  const mkBars = (count: number, dominantAt?: number) =>
    Array.from({ length: count }, (_, i) => ({
      time: T0 + i * HOUR,
      open: 100, high: 101, low: 100, close: 100.5, volume: 10,
      ...(i === dominantAt
        ? { low: 200, high: 201, open: 200, close: 200.5, volume: 10000 }
        : {}),
    }));

  it("never uses future data: a bar past the replay cursor cannot move the POC", () => {
    const full = mkBars(20, 15);
    const truncated = full.slice(0, 10); // replay cursor sits on bar 9
    const fullRange = profileRange(full, T0, undefined, HOUR);
    const cutRange = profileRange(truncated, T0, undefined, HOUR);
    expect(fullRange.bars).toHaveLength(20);
    expect(cutRange.bars).toHaveLength(10);
    const fullProfile = calculateVolumeProfile(fullRange.bars, 24, 70, 0.01);
    const cutProfile = calculateVolumeProfile(cutRange.bars, 24, 70, 0.01);
    expect(fullProfile.kind).toBe("profile");
    expect(cutProfile.kind).toBe("profile");
    if (fullProfile.kind !== "profile" || cutProfile.kind !== "profile") return;
    // The dominant bar (index 15, volume 10000 at 200–201) is past the
    // cursor: the truncated POC stays in the 100–101 band and hi stays 101.
    expect(fullProfile.profile.pocPrice).toBeGreaterThan(190);
    expect(cutProfile.profile.pocPrice).toBeLessThan(110);
    expect(cutProfile.profile.hi).toBe(101);
    expect(cutProfile.profile.coveredBars).toBe(10);
    expect(cutProfile.profile.rangeBars).toBe(10);
  });

  it("grows covered bars as the series extends from the anchor", () => {
    const shortRange = profileRange(mkBars(10), T0, undefined, HOUR);
    const longRange = profileRange(mkBars(20), T0, undefined, HOUR);
    expect(shortRange.bars).toHaveLength(10);
    expect(longRange.bars).toHaveLength(20);
    const shortProfile = calculateVolumeProfile(shortRange.bars, 24, 70, 0.01);
    const longProfile = calculateVolumeProfile(longRange.bars, 24, 70, 0.01);
    expect(shortProfile.kind).toBe("profile");
    expect(longProfile.kind).toBe("profile");
    if (shortProfile.kind !== "profile" || longProfile.kind !== "profile") return;
    expect(shortProfile.profile.coveredBars).toBe(10);
    expect(longProfile.profile.coveredBars).toBe(20);
  });
});
