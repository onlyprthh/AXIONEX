/**
 * Bulk styling for a multi-selection (marquee select, TradingView-style).
 *
 * Shared by the floating toolbar's multi mode and the "Selected Drawings"
 * dialog: which style fields apply to which drawing, and the Displacement
 * tab's price/bar math. The fan-out itself lives in the callers (they own
 * the `updateDrawings` call); this module only decides applicability and
 * computes displaced anchors, so the rules can't drift between the two
 * surfaces.
 */
import {
  FILLABLE_TYPES,
  TEXT_COLORED_TYPES,
  capabilitiesFor,
} from "./drawing-settings-schema.ts";
import type { DrawingLine } from "./constants.ts";

/** Line colour / width / style: the renderer reads them for every tool
 *  except text drawings and volume profiles (same rule as the floating
 *  toolbar's `!isText && !isProfile`). */
export function isLineCapable(d: DrawingLine): boolean {
  return d.type !== "text" && d.type !== "frvp" && d.type !== "avp";
}

/** Background (fill) controls: fillable tools, plus the range/profile
 *  tools whose fill lives in a dedicated Style section but whose fill
 *  the toolbar patches (same rule as the toolbar's TOOLBAR_FILL). */
export function isFillCapable(d: DrawingLine): boolean {
  return FILLABLE_TYPES.has(d.type) || capabilitiesFor(d.type).toolbarFill;
}

/** Text colour: text drawings (their `color`) and the TEXT_COLORED tools
 *  (their `textColor`) — same rule as the floating toolbar. */
export function isTextCapable(d: DrawingLine): boolean {
  return d.type === "text" || TEXT_COLORED_TYPES.has(d.type);
}

/** Price-label toggle: only the tools whose renderer reads
 *  `showPriceLabels` (trendline / arrow / position). */
export function isPriceLabelCapable(d: DrawingLine): boolean {
  return d.type === "trendline" || d.type === "arrow" || d.type === "position";
}

/** Volume profiles have no line controls and no fill: the histogram box
 *  was removed by owner order (A-044), so their background is nothing —
 *  bars + level lines only. */
export function isProfile(d: DrawingLine): boolean {
  return d.type === "frvp" || d.type === "avp";
}

// ── Displacement (TradingView's Selected Drawings → Displacement tab) ──

export type DisplacementOp = "+" | "-" | "*" | "/";
export interface DisplacementExpr {
  op: DisplacementOp;
  value: number;
}

/**
 * Parse one Displacement input. Price accepts +, -, * and / ("e.g. /2");
 * bars accept only + and - with a whole number ("e.g. +1"). Anything
 * else (including an empty string) is not a displacement.
 */
export function parseDisplacementExpr(
  raw: string,
  kind: "price" | "bar",
): DisplacementExpr | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const m = /^([+\-*/])\s*(\d+(?:\.\d+)?)$/.exec(trimmed);
  if (!m) return null;
  const op = m[1] as DisplacementOp;
  const value = Number(m[2]);
  if (!Number.isFinite(value)) return null;
  if (kind === "bar") {
    if ((op !== "+" && op !== "-") || !Number.isInteger(value)) return null;
  }
  return { op, value };
}

function applyPriceOp(price: number, expr: DisplacementExpr): number {
  switch (expr.op) {
    case "+":
      return price + expr.value;
    case "-":
      return price - expr.value;
    case "*":
      return price * expr.value;
    case "/":
      return expr.value === 0 ? price : price / expr.value;
  }
}

export interface DisplacementResolvers {
  barIndexOf?: (time: number) => number | null;
  barTimeAt?: (index: number) => number | null;
  /** Fallback bar length in ms when the resolvers are absent (the current
   *  timeframe's length). */
  barMs: number;
}

function shiftTime(
  time: number | undefined,
  expr: DisplacementExpr,
  resolvers: DisplacementResolvers,
): number | undefined {
  if (time == null) return undefined;
  const delta = expr.op === "+" ? expr.value : -expr.value;
  const idx = resolvers.barIndexOf?.(time);
  if (idx != null) {
    const shifted = resolvers.barTimeAt?.(idx + delta);
    if (shifted != null) return shifted;
  }
  return time + delta * resolvers.barMs;
}

/**
 * Displace one drawing's anchors. Price math touches every price anchor
 * (price / price2 / price3, position stop/target prices, brush points);
 * bar math touches every time anchor. A drawing with no matching anchors
 * is returned unchanged, and an invalid expression is a no-op — so
 * applying displacement twice with the same inputs is only ever the
 * caller's doing (the dialog applies it once, on Ok / preview).
 */
export function displaceDrawing(
  d: DrawingLine,
  priceExpr: DisplacementExpr | null,
  barExpr: DisplacementExpr | null,
  resolvers: DisplacementResolvers,
): DrawingLine {
  if (!priceExpr && !barExpr) return d;
  const next: DrawingLine = { ...d };
  if (priceExpr) {
    if (next.price != null) next.price = applyPriceOp(next.price, priceExpr);
    if (next.price2 != null) next.price2 = applyPriceOp(next.price2, priceExpr);
    if (next.price3 != null) next.price3 = applyPriceOp(next.price3, priceExpr);
    if (next.stopPrice != null) next.stopPrice = applyPriceOp(next.stopPrice, priceExpr);
    if (next.targetPrice != null) next.targetPrice = applyPriceOp(next.targetPrice, priceExpr);
    if (next.points) {
      next.points = next.points.map((p) => ({ ...p, price: applyPriceOp(p.price, priceExpr) }));
    }
  }
  if (barExpr) {
    next.time = shiftTime(next.time, barExpr, resolvers);
    next.time2 = shiftTime(next.time2, barExpr, resolvers);
    next.time3 = shiftTime(next.time3, barExpr, resolvers);
    if (next.points) {
      next.points = next.points.map((p) => {
        const t = shiftTime(p.time, barExpr, resolvers);
        return t == null ? p : { ...p, time: t };
      });
    }
  }
  return next;
}

/** Displace every drawing in a selection with the same two expressions. */
export function displaceDrawings(
  drawings: readonly DrawingLine[],
  priceExpr: DisplacementExpr | null,
  barExpr: DisplacementExpr | null,
  resolvers: DisplacementResolvers,
): DrawingLine[] {
  if (!priceExpr && !barExpr) return [...drawings];
  return drawings.map((d) => displaceDrawing(d, priceExpr, barExpr, resolvers));
}
