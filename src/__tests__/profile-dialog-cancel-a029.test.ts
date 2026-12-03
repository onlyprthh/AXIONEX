import { afterEach, describe, expect, it } from "vitest";
import { DrawingToolsManager } from "../lib/chart-plugins/drawing-tools/manager.ts";
import { fromChartTime, toChartTime } from "../lib/chart-time.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import type { ResolvedEntry } from "../lib/chart-plugins/drawing-tools/types.ts";

// A-029 (view jump): the owner's video shows a NEW FRVP drawn, its
// settings dialog opened and closed with Cancel — and the OTHER profile
// on the chart (in the Dec 1–3 area) vanishing while the new one
// (Nov 24–30 area) appears, which reads as the view jumping up/left
// even though the time/price viewport never moves (verified
// frame-by-frame: the candles' x-shift between dialog-open and
// dialog-close is 0). The only drawing mutation in that window is the
// dialog's live-preview swap (onPreview(draft) -> manager.setDrawings)
// followed by Cancel's restore (onPreview(null) -> manager.setDrawings
// with the committed list). That round-trip must preserve EVERY
// drawing — in particular a profile that is not being edited must keep
// resolving with the same geometry.

const T0 = 1_700_000_000;
const bars = Array.from({ length: 100 }, (_, i) => ({
  time: toChartTime(T0 + i * 3600),
  open: 64000 + i * 10,
  high: 64100 + i * 10,
  low: 63900 + i * 10,
  close: 64050 + i * 10,
  volume: 100 + i,
}));

function buildManager() {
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
  const manager = new DrawingToolsManager({
    chart: chart as never,
    series: series as never,
    container,
    intervalSec: 3600,
    timeframe: "1h",
    callbacks: {
      onAdd: () => undefined,
      onUpdate: () => undefined,
      onRemove: () => undefined,
      onToolFinished: () => undefined,
    },
  });
  const volumeSeries = {
    data: () => bars.map((b) => ({ time: b.time, value: 100 })),
    subscribeDataChanged: () => undefined,
    unsubscribeDataChanged: () => undefined,
  };
  manager.setVolumeSeries(volumeSeries as never);
  return { manager, container };
}

function frvp(id: string, x1: number, x2: number): DrawingLine {
  const px = (x: number, y: number) => ({ time: T0 + x * 60, price: 65000 - y * 10 });
  return {
    id,
    type: "frvp",
    ...px(x1, 100),
    time2: px(x2, 100).time,
    price2: px(x2, 100).price,
    points: [px(x1, 100), px(x2, 100)],
    color: "#2962ff",
  } as DrawingLine;
}

function entriesOf(manager: DrawingToolsManager): ResolvedEntry[] {
  const prim = (manager as unknown as { primitive: { resolveEntries: () => ResolvedEntry[] } }).primitive;
  return prim.resolveEntries();
}

describe("A-029 settings-dialog Cancel must not move or drop any profile", () => {
  let built: ReturnType<typeof buildManager> | null = null;
  afterEach(() => {
    built?.manager.destroy();
    built?.container.remove();
    built = null;
  });

  it("an untouched profile keeps its geometry across the preview/restore round-trip", () => {
    built = buildManager();
    const { manager } = built;
    const a = frvp("fr-a", 120, 300);
    const b = frvp("fr-b", 480, 660);
    manager.setDrawings([a, b]);
    const before = entriesOf(manager);
    const aBefore = before.find((e) => e.d.id === "fr-a")!.volumeProfile;
    const bBefore = before.find((e) => e.d.id === "fr-b")!.volumeProfile;
    expect(aBefore).toBeDefined();
    expect(bBefore).toBeDefined();
    // Dialog opens for B: live-preview swaps the draft in (Row size 120,
    // as in the owner's video) — A is not being edited.
    const draft = { ...b, profileRows: 120 };
    manager.setDrawings([a, draft]);
    const during = entriesOf(manager);
    expect(during.find((e) => e.d.id === "fr-a")!.volumeProfile).toEqual(aBefore);
    expect(during.find((e) => e.d.id === "fr-b")!.volumeProfile).toBeDefined();
    // Cancel: preview reverts to the committed list.
    manager.setDrawings([a, b]);
    const after = entriesOf(manager);
    const aAfter = after.find((e) => e.d.id === "fr-a")!.volumeProfile;
    const bAfter = after.find((e) => e.d.id === "fr-b")!.volumeProfile;
    expect(bAfter).toBeDefined();
    // The untouched profile must render exactly where it was — a vanish
    // or shift here is the "view jump" the owner reported.
    expect(aAfter).toEqual(aBefore);
  });

  it("a new profile's own preview/restore keeps both profiles rendering", () => {
    built = buildManager();
    const { manager } = built;
    const a = frvp("fr-a", 120, 300);
    const b = frvp("fr-b", 480, 660);
    // B is drawn fresh, then its dialog opens (draft) and closes (Cancel).
    manager.setDrawings([a, b]);
    manager.setDrawings([a, { ...b, profileRows: 120 }]);
    manager.setDrawings([a, b]);
    const entries = entriesOf(manager);
    expect(entries.find((e) => e.d.id === "fr-a")!.volumeProfile).toBeDefined();
    expect(entries.find((e) => e.d.id === "fr-b")!.volumeProfile).toBeDefined();
  });

  it("an LTF snapshot landing re-renders the profile without any dialog or pan", () => {
    // A-029: setLtfProfile deleted the profile cache but NOT the resolved-
    // entry cache, whose key does not include the snapshot — so a profile
    // kept rendering its pre-fetch (thin chart-bar) rows until some
    // unrelated setDrawings flushed the cache. In the owner's video the
    // new profile thickened only at Cancel, i.e. only when the restore
    // flushed the cache; a snapshot arrival must re-render on its own.
    built = buildManager();
    const { manager } = built;
    const b = frvp("fr-b", 480, 660);
    manager.setDrawings([b]);
    const prim = (manager as unknown as { primitive: {
      resolveEntries: () => ResolvedEntry[];
      setLtfProfile: (id: string, s: unknown) => void;
    } }).primitive;
    const before = prim.resolveEntries().find((e) => e.d.id === "fr-b")!.volumeProfile;
    expect(before?.result.kind).toBe("profile");
    if (before?.result.kind !== "profile") throw new Error("expected a profile result");
    const beforePoc = before.result.profile.poc;
    // A snapshot whose POC row differs from the chart-bar computation.
    const snapshot = {
      status: "ready",
      result: {
        kind: "profile",
        profile: {
          ...before.result.profile,
          poc: beforePoc + 1,
        },
      },
      provenance: {
        source: "ltf-candles", provider: "test", symbol: "EURUSD",
        granularitySec: 300, timeframe: "5m", chartTimeframe: "1h",
        rangeStart: 0, rangeEnd: 0, barCount: 1248, estimatedBars: 1248,
        capped: false, fetchedAt: Date.now(), complete: true, missingBars: 0,
      },
    };
    prim.setLtfProfile("fr-b", snapshot);
    const after = prim.resolveEntries().find((e) => e.d.id === "fr-b")!.volumeProfile;
    expect(after).not.toBe(before);
    if (after?.result.kind !== "profile") throw new Error("expected a profile result");
    expect(after.result.profile.poc).toBe(beforePoc + 1);
  });
});
