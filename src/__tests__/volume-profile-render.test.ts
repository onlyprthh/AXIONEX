import { describe, expect, it } from "vitest";
import {
  calculateVolumeProfile,
  profileRowValues,
} from "../lib/chart-plugins/drawing-tools/volume-profile.ts";
import { validateDrawing } from "../lib/chart-plugins/drawing-tools/validate.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

describe("volume profile validation (frvp recon 09)", () => {
  it("keeps Delta mode: the validator must allow every schema mode", () => {
    // Regression: validateDrawing dropped profileVolumeMode "delta" (it only
    // allowed upDown/total), so every manager sync + drag commit silently
    // reverted a Delta profile to Up/Down.
    const d = validateDrawing({
      id: "v1", type: "frvp", color: "#2962ff", time: 1000, price: 100,
      profileVolumeMode: "delta",
    } as DrawingLine);
    expect(d.profileVolumeMode).toBe("delta");
    const bad = validateDrawing({
      id: "v2", type: "frvp", color: "#2962ff", time: 1000, price: 100,
      profileVolumeMode: "bogus",
    } as unknown as DrawingLine);
    expect(bad.profileVolumeMode).toBeUndefined();
  });
});

const bar = (low: number, volume: number, up = true) => ({
  low,
  high: low + 1,
  // A genuine down bar: open at the high, close at the low. The old
  // helper set close = open for up=false (a doji), which the previous
  // doji-goes-down rule silently sent down; under TradingView's
  // stateful doji rule a doji inherits the previous bar's direction,
  // so a down bar must actually close below its open.
  open: up ? low : low + 1,
  close: up ? low + 1 : low,
  volume,
});

describe("volume profile row values (frvp recon 09)", () => {
  it("reports per-row up/down/total/delta and value-area membership", () => {
    // Totals [35, 45, 35, 25]; rows 0–2 are the value area under TV's
    // overshoot rule at the 60% default (target 84: 45 + 35 = 80 is
    // still below it, so row 0 joins and the total overshoots to 115).
    // Same reference bars as volume-profile-coverage: the 100-volume bar
    // spans all four rows (25 each, up), the 40-volume bar spans rows 0–2
    // (down 10/20/10).
    const result = calculateVolumeProfile(
      [{ low: 1, high: 5, open: 1, close: 5, volume: 100 }, { low: 1.5, high: 3.5, open: 3.5, close: 1.5, volume: 40 }],
      4,
    );
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    const { rows, scale } = profileRowValues(result.profile, "upDown");
    expect(scale).toBe(45);
    expect(rows.map((r) => r.total)).toEqual([35, 45, 35, 25]);
    expect(rows.map((r) => r.delta)).toEqual([15, 5, 15, 25]);
    expect(rows.map((r) => r.inValueArea)).toEqual([true, true, true, false]);
  });

  it("scales delta bars by the largest absolute delta", () => {
    const result = calculateVolumeProfile([bar(1, 100, true), bar(2, 90, false), bar(3, 10, true)], 3);
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    const upDown = profileRowValues(result.profile, "upDown");
    expect(upDown.scale).toBe(100);
    const delta = profileRowValues(result.profile, "delta");
    expect(delta.rows.map((r) => r.delta)).toEqual([100, -90, 10]);
    expect(delta.scale).toBe(100);
    const total = profileRowValues(result.profile, "total");
    expect(total.rows.map((r) => r.total)).toEqual([100, 90, 10]);
    expect(total.scale).toBe(100);
  });

  it("uses the largest absolute delta even when it is negative", () => {
    const result = calculateVolumeProfile([bar(1, 20, true), bar(2, 80, false)], 2);
    expect(result.kind).toBe("profile");
    if (result.kind !== "profile") return;
    const { rows, scale } = profileRowValues(result.profile, "delta");
    expect(rows.map((r) => r.delta)).toEqual([20, -80]);
    expect(scale).toBe(80);
  });
});

describe("developing profile levels", () => {
  it("uses only cumulative volume and ends at the final POC and value area", () => {
    const result = calculateVolumeProfile([
      { time: 60, low: 1, high: 2, open: 1, close: 2, volume: 10 },
      { time: 120, low: 2, high: 3, open: 2, close: 3, volume: 100 },
    ], 2, 70, 1);
    if (result.kind !== "profile") throw Error("expected profile");
    expect(result.profile.developing?.map(p => p.pocPrice)).toEqual([1.5, 2.5]);
    expect(result.profile.developing?.at(-1)).toMatchObject({ pocPrice: result.profile.pocPrice, vaHighPrice: result.profile.vaHighPrice, vaLowPrice: result.profile.vaLowPrice });
  });
});
