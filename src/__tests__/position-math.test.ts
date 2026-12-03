import { describe, expect, it } from "vitest";
import {
  POSITION_STATS,
  clampPositionLevel,
  defaultLevelOffset,
  defaultWidthBars,
  formatQty,
  levelFromTicks,
  levelTicks,
  positionOutcome,
  positionSizing,
  positionStatEnabled,
  trimNumber,
  validatePosition,
} from "@/lib/chart-plugins/drawing-tools/position-math";

const bar = (time: number, open: number, high: number, low: number, close: number) => ({ time, open, high, low, close });

describe("position tool sizing (TradingView's documented example)", () => {
  // Help-center example: entry 268.06, stop 259.36, target 276.76, account
  // 1000, risk 25 %, leverage 10 000 → Qty 28, Amount 1250 / 750, RR 1.
  const s = positionSizing({ side: "long", entry: 268.06, stop: 259.36, target: 276.76, leverage: 10_000 });

  it("sizes the position by risk", () => {
    expect(formatQty(s.qty)).toBe("28");
    expect(s.riskSize).toBe(250);
  });

  it("computes the closing balances and the ratio", () => {
    expect(trimNumber(s.amountTarget)).toBe("1250");
    expect(trimNumber(s.amountStop)).toBe("750");
    expect(trimNumber(s.rr)).toBe("1");
  });

  it("caps the quantity by leverage", () => {
    const capped = positionSizing({ side: "long", entry: 100, stop: 99.99, target: 100.01, leverage: 1 });
    expect(capped.qty).toBe(10);
  });

  it("matches projected balances with independent whole-lot inputs", () => {
    const result = positionSizing({ side: "long", entry: 100, stop: 98, target: 106, accountSize: 5000, riskPct: 2, lotSize: 5, leverage: 3 });
    expect(result).toEqual({ qty: 10, riskSize: 100, rr: 3, amountTarget: 5300, amountStop: 4900 });
  });

  it("does not display leveraged sizing for zero-distance or invalid legacy levels", () => {
    const long = { side: "long" as const, entry: 100, stop: 99, target: 102 };
    for (const fields of [{ stop: 100 }, { stop: 101 }, { lotSize: 0 }, { target: 90 }, { riskPct: -1 }, { leverage: Infinity }]) {
      expect(positionSizing({ ...long, ...fields })).toEqual({ qty: 0, riskSize: 0, rr: 0, amountTarget: 1000, amountStop: 1000 });
    }
  });

  it("mirrors the amounts for a short", () => {
    const short = positionSizing({ side: "short", entry: 100, stop: 110, target: 80 });
    expect(short.amountTarget).toBe(1500);
    expect(short.amountStop).toBe(750);
    expect(short.rr).toBe(2);
  });
});

describe("position tool placement defaults", () => {
  it("puts each level 20% of the visible range away, on whole ticks", () => {
    expect(defaultLevelOffset(10, 0.01)).toBe(2);
    expect(defaultLevelOffset(3.333, 0.01)).toBe(0.67);
  });

  it("spans max(3, 15% of the visible bars)", () => {
    expect(defaultWidthBars(10)).toBe(3);
    expect(defaultWidthBars(200)).toBe(30);
  });
});

describe("position tool outcome", () => {
  const long = { side: "long" as const, entry: 100, stop: 95, target: 110 };

  it("waits for price to reach the entry, then closes at the target", () => {
    const o = positionOutcome(long, 0, 1000, [bar(0, 102, 104, 101, 103), bar(60, 103, 103, 99, 100), bar(120, 100, 111, 100, 109)], null);
    expect(o.entryBar?.time).toBe(60);
    expect(o).toMatchObject({ kind: "target", closeTime: 120, closePrice: 110, pnl: 10 });
  });

  it("checks the stop before the target on the same bar", () => {
    const o = positionOutcome(long, 0, 1000, [bar(0, 100, 111, 94, 100)], null);
    expect(o).toMatchObject({ kind: "stop", pnl: -5 });
  });

  it("marks an open trade at the last bar inside the box", () => {
    const o = positionOutcome(long, 0, 60, [bar(0, 100, 101, 99, 100), bar(60, 100, 104, 100, 103), bar(120, 103, 120, 103, 119)], null);
    expect(o).toMatchObject({ kind: "open", closeTime: 60, pnl: 3 });
  });

  it("marks a box in the future at the last price, at the box end time", () => {
    const o = positionOutcome(long, 5000, 6000, [bar(0, 100, 101, 99, 100)], 104);
    expect(o).toMatchObject({ kind: "open", entryBar: null, closeTime: 6000, pnl: 4 });
  });

  it("a mid-bar entry opens in the bar containing the entry time (A-033)", () => {
    // The box starts at 30, inside the bar at time 0 (which spans [0, 60)):
    // the >= startTime filter alone would exclude that bar, so a trade
    // drawn mid-bar would never open and a stop blown through inside it
    // would never close it — the label would stay "Open" forever, which
    // is what the owner's AXIONEX video shows.
    const o = positionOutcome(long, 30, 1000, [bar(0, 100, 106, 94, 100), bar(60, 102, 105, 101, 103), bar(120, 103, 108, 102, 107)], null);
    expect(o.entryBar?.time).toBe(0);
    // The containing bar itself hits the stop (low 94 <= 95).
    expect(o).toMatchObject({ kind: "stop", closeTime: 0, closePrice: 95, pnl: -5 });
  });

  it("a mid-bar entry still opens when no later bar contains the entry (A-033)", () => {
    const o = positionOutcome(long, 30, 1000, [bar(0, 100, 106, 99, 105), bar(60, 105, 108, 104, 107), bar(120, 107, 109, 106, 108)], null);
    expect(o.entryBar?.time).toBe(0);
    expect(o).toMatchObject({ kind: "open", closeTime: 120, pnl: 8 });
  });

  it("a box in the future with several bars still finds no entry bar (A-033)", () => {
    // The containing-bar search must not reach back to a bar whose span
    // ended long before the box starts.
    const o = positionOutcome(long, 5000, 6000, [bar(0, 100, 101, 99, 100), bar(60, 100, 101, 99, 100)], 104);
    expect(o).toMatchObject({ kind: "open", entryBar: null, closeTime: 6000, pnl: 4 });
  });
});

describe("position tool outcome live mark (A-042)", () => {
  const long = { side: "long" as const, entry: 100, stop: 95, target: 110 };

  it("marks an opened long in profit at the live price, not the last bar inside the box", () => {
    // Same bars as "marks an open trade at the last bar inside the box":
    // the box ends at 60, the series' latest bar (120, close 119) sits
    // after it. Without a mark price the trade marks at 103 (pinned); with
    // the live price it marks at 119.
    const o = positionOutcome(long, 0, 60, [bar(0, 100, 101, 99, 100), bar(60, 100, 104, 100, 103), bar(120, 103, 120, 103, 119)], null, 119);
    expect(o).toMatchObject({ kind: "open", closeTime: 60, closePrice: 119, pnl: 19 });
  });

  it("marks an opened long in loss at the live price", () => {
    const o = positionOutcome(long, 0, 60, [bar(0, 100, 101, 99, 100), bar(60, 100, 104, 100, 103)], null, 97);
    expect(o).toMatchObject({ kind: "open", closePrice: 97, pnl: -3 });
  });

  it("marks an opened short at the live price, in profit and in loss", () => {
    const short = { side: "short" as const, entry: 100, stop: 110, target: 90 };
    const bars = [bar(0, 100, 101, 94, 95), bar(60, 95, 96, 92, 93)];
    expect(positionOutcome(short, 0, 60, bars, null, 92)).toMatchObject({ kind: "open", closePrice: 92, pnl: 8 });
    expect(positionOutcome(short, 0, 60, bars, null, 107)).toMatchObject({ kind: "open", closePrice: 107, pnl: -7 });
  });

  it("a closed trade ignores the live price and keeps the touch point", () => {
    const o = positionOutcome(long, 0, 1000, [bar(0, 102, 104, 101, 103), bar(60, 103, 103, 99, 100), bar(120, 100, 111, 100, 109)], null, 119);
    expect(o).toMatchObject({ kind: "target", closeTime: 120, closePrice: 110, pnl: 10 });
  });

  it("without a live price the old mark is unchanged", () => {
    const o = positionOutcome(long, 0, 60, [bar(0, 100, 101, 99, 100), bar(60, 100, 104, 100, 103), bar(120, 103, 120, 103, 119)], null);
    expect(o).toMatchObject({ kind: "open", closeTime: 60, closePrice: 103, pnl: 3 });
  });

  it("a trade that never opened keeps the old mark even with a live price", () => {
    // No bar inside the box reaches the entry: the mark stays the close of
    // the last bar at or before the right edge (103), never the series'
    // last close (500) — the no-future-data pin.
    const o = positionOutcome(long, 1000, 2000, [bar(500, 103, 104, 102, 103), bar(3000, 500, 510, 499, 500)], null, 500);
    expect(o).toMatchObject({ kind: "open", entryBar: null, closePrice: 103, pnl: 3 });
  });

  it("a box in the future still marks at the last price, not the live price", () => {
    const o = positionOutcome(long, 5000, 6000, [bar(0, 100, 101, 99, 100)], 104, 120);
    expect(o).toMatchObject({ kind: "open", entryBar: null, closeTime: 6000, closePrice: 104, pnl: 4 });
  });
});

describe("position tool point value (P1)", () => {
  it("scales quantity by the point value while keeping the risk-sized amounts", () => {
    // TV example with PointValue 0.5: qty halves to 57.47, amounts stay 1250/750.
    const s = positionSizing({ side: "long", entry: 268.06, stop: 259.36, target: 276.76, leverage: 10_000, pointValue: 0.5 });
    expect(s.qty).toBeCloseTo(57.471, 3);
    expect(formatQty(s.qty)).toBe("57");
    expect(trimNumber(s.amountTarget)).toBe("1250");
    expect(trimNumber(s.amountStop)).toBe("750");
    expect(trimNumber(s.rr)).toBe("1");
  });

  it("divides the leverage cap by the point value (TV's QtyLvg)", () => {
    // TradingView's how-to article (Long §1 and Short §1): QtyLvg =
    // (AccountSize × Leverage) / (Entry × PointValue) / LotSize. One unit at
    // price P is worth P × PointValue, so the affordable quantity divides
    // by PointValue. The old code multiplied by it and this test asserted
    // the wrong value (20); the correct cap here is 5 (qtyRisk is 12500).
    const capped = positionSizing({ side: "long", entry: 100, stop: 99.99, target: 100.01, leverage: 1, pointValue: 2 });
    expect(capped.qty).toBe(5);
  });

  it("divides the leverage cap by the point value for a futures contract", () => {
    // $10,000 account, 10× leverage, entry 5000, point value $50: the
    // leverage cap is (10000 × 10) / (5000 × 50) = 0.4 contracts — the
    // multiply form would give an absurd 1000 contracts.
    const s = positionSizing({ side: "long", entry: 5000, stop: 4990, target: 5020, accountSize: 10000, leverage: 10, pointValue: 50, lotSize: 1, riskPct: 25 });
    expect(s).toEqual({ qty: 0.4, riskSize: 2500, rr: 2, amountTarget: 10400, amountStop: 9800 });
  });

  it("sizes from an absolute risk amount when Risk is entered in $", () => {
    const s = positionSizing({ side: "long", entry: 100, stop: 90, target: 110, accountSize: 1000, leverage: 10000, pointValue: 1, lotSize: 1, riskMode: "amount", riskAmount: 100 });
    expect(s).toEqual({ qty: 10, riskSize: 100, rr: 1, amountTarget: 1100, amountStop: 900 });
  });

  it("rejects a non-positive absolute risk amount", () => {
    const base = { side: "long" as const, entry: 100, stop: 90, target: 110, riskMode: "amount" as const };
    for (const riskAmount of [0, -5, NaN, Infinity]) {
      expect(positionSizing({ ...base, riskAmount })).toEqual({ qty: 0, riskSize: 0, rr: 0, amountTarget: 1000, amountStop: 1000 });
    }
  });

  it("rejects a non-positive or non-finite point value", () => {
    const long = { side: "long" as const, entry: 100, stop: 99, target: 102 };
    for (const pointValue of [0, -1, NaN, Infinity]) {
      expect(positionSizing({ ...long, pointValue })).toEqual({ qty: 0, riskSize: 0, rr: 0, amountTarget: 1000, amountStop: 1000 });
    }
  });

  it("matches the live numbers (BTCUSD 1h long)", () => {
    const s = positionSizing({ side: "long", entry: 64118.49, stop: 62471.31, target: 65765.67 });
    expect(s.qty).toBeCloseTo(0.15177, 4);
    expect(formatQty(s.qty)).toBe("0.1518");
    expect(trimNumber(s.rr)).toBe("1");
    expect(trimNumber(s.amountTarget)).toBe("1250");
    expect(trimNumber(s.amountStop)).toBe("750");
  });
});

describe("position validation and drag clamping (P3)", () => {
  it("rejects inverted levels per side", () => {
    expect(validatePosition({ side: "long", entry: 100, stop: 101, target: 110 })).toMatch(/below the entry/);
    expect(validatePosition({ side: "long", entry: 100, stop: 99, target: 90 })).toMatch(/above the entry/);
    expect(validatePosition({ side: "short", entry: 100, stop: 99, target: 80 })).toMatch(/above the entry/);
    expect(validatePosition({ side: "short", entry: 100, stop: 110, target: 120 })).toMatch(/below the entry/);
    expect(validatePosition({ side: "long", entry: 100, stop: 100, target: 110 })).not.toBeNull();
    expect(validatePosition({ side: "long", entry: 100, stop: 99, target: 110 })).toBeNull();
    expect(validatePosition({ side: "short", entry: 100, stop: 110, target: 80 })).toBeNull();
  });

  it("clamps a dragged level to one tick from the entry", () => {
    const long = { side: "long" as const, entry: 100, stop: 99, target: 110 };
    expect(clampPositionLevel(long, "stopPrice", 105, 0.01)).toBeCloseTo(99.99, 9);
    expect(clampPositionLevel(long, "targetPrice", 90, 0.01)).toBeCloseTo(100.01, 9);
    expect(clampPositionLevel(long, "stopPrice", 95, 0.01)).toBe(95);
    const short = { side: "short" as const, entry: 100, stop: 110, target: 80 };
    expect(clampPositionLevel(short, "stopPrice", 95, 0.01)).toBeCloseTo(100.01, 9);
    expect(clampPositionLevel(short, "targetPrice", 105, 0.01)).toBeCloseTo(99.99, 9);
  });
});

describe("position ticks and quantity precision (long position, drawings-recon 04)", () => {
  it("converts level distances to ticks and back, on the correct side", () => {
    expect(levelTicks(110, 100, 0.01)).toBe(1000);
    expect(levelTicks(90, 100, 0.01)).toBe(1000);
    expect(levelTicks(100, 100, 0.01)).toBe(0);
    expect(levelFromTicks(100, 1000, 0.01, "long", "target")).toBeCloseTo(110, 9);
    expect(levelFromTicks(100, 1000, 0.01, "long", "stop")).toBeCloseTo(90, 9);
    expect(levelFromTicks(100, 664, 0.01, "short", "target")).toBeCloseTo(93.36, 9);
    expect(levelFromTicks(100, 664, 0.01, "short", "stop")).toBeCloseTo(106.64, 9);
    // Round trip: the Ticks row and the Price row agree.
    expect(levelTicks(levelFromTicks(100, 664, 0.01, "short", "target"), 100, 0.01)).toBe(664);
    expect(levelFromTicks(100, -5, 0.01, "long", "target")).toBeCloseTo(100, 9);
  });

  it("formats the quantity at the QTY precision, defaulting to whole units", () => {
    expect(formatQty(37.65)).toBe("37");
    expect(formatQty(37.65, 2)).toBe("37.65");
    expect(formatQty(37.65, 0)).toBe("38");
    expect(formatQty(0.15177)).toBe("0.1518");
    expect(formatQty(0.15177, 4)).toBe("0.1518");
    expect(formatQty(0.4, 2)).toBe("0.40");
  });

  it("lists TradingView's thirteen stats, all on by default", () => {
    expect(POSITION_STATS).toHaveLength(13);
    expect(POSITION_STATS.map((s) => s.key)).toEqual([
      "tpPrice", "tpPct", "tpTicks", "tpAmount", "tpPl",
      "openClosedPl", "qty", "rr",
      "slPrice", "slPct", "slTicks", "slAmount", "slPl",
    ]);
    expect(positionStatEnabled(undefined, "qty")).toBe(true);
    expect(positionStatEnabled(["qty"], "qty")).toBe(true);
    expect(positionStatEnabled(["qty"], "rr")).toBe(false);
    expect(positionStatEnabled([], "tpPl")).toBe(false);
  });
});
