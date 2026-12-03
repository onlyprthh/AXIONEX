/**
 * Long / short position tool calculations, matching TradingView's position
 * tool (its documented formulas and defaults; see
 * tradingview.com/support/solutions/43000475660):
 *
 *   QtyRisk  = RiskSize / (|Entry − Stop| × PointValue) / LotSize
 *   QtyLvg   = (AccountSize × Leverage) / (Entry × PointValue) / LotSize
 *   Qty      = min(QtyRisk, QtyLvg)
 *   Amount   = AccountSize ± (Level − Entry) × Qty × PointValue × LotSize
 *   RR       = |Target − Entry| / |Entry − Stop|
 *
 * The leverage cap divides by PointValue: one unit at price P is worth
 * P × PointValue in account currency, so the affordable quantity is
 * (Account × Leverage) / (Entry × PointValue). TV's how-to article prints
 * this form in the body for both long and short; a search-snippet rendering
 * shows it multiplied instead — that form is dimensionally wrong (it would
 * let a $10k account at 10× leverage buy 1000 futures contracts worth
 * $250k each) and is NOT used here.
 *
 * Defaults are TradingView's: account 1000, lot 1, risk 25 % of the account,
 * leverage 10 000. On placement both levels sit 20 % of the visible price
 * range from the entry and the box spans max(3, 15 % of the visible bars).
 */

export const POSITION_DEFAULTS = {
  accountSize: 1000,
  lotSize: 1,
  riskPct: 25,
  leverage: 10_000,
} as const;

/** Fraction of the visible price range each default level sits from the entry. */
export const DEFAULT_LEVEL_FRACTION = 0.2;

/** Bars from entry to the box's right edge for a freshly placed tool. */
export function defaultWidthBars(visibleBars: number): number {
  return Math.max(3, Math.round(0.15 * visibleBars));
}

/** Default stop / profit distance in price, snapped to whole ticks. */
export function defaultLevelOffset(visibleRange: number, tickSize: number): number {
  const base = tickSize > 0 ? 1 / tickSize : 100;
  return Math.max(1, Math.round(DEFAULT_LEVEL_FRACTION * visibleRange * base)) / base;
}

export interface PositionInput {
  side: "long" | "short";
  entry: number;
  stop: number;
  target: number;
  accountSize?: number;
  lotSize?: number;
  riskPct?: number;
  /** Risk as an absolute currency amount (used when riskMode is "amount"). */
  riskAmount?: number;
  /** How Risk is entered: % of the account (TV default) or an absolute amount. */
  riskMode?: "percent" | "amount";
  leverage?: number;
  /**
   * Currency value of one price unit per lot (TradingView's Point Value).
   * Default 1: one price unit = one currency unit. For instruments where
   * it differs (e.g. forex lots) the sizing and Amount balances scale by
   * it — without it they are wrong by that factor. Set in the Inputs tab.
   */
  pointValue?: number;
}

export interface PositionSizing {
  qty: number;
  riskSize: number;
  rr: number;
  amountTarget: number;
  amountStop: number;
}

const round2 = (v: number) => parseFloat(v.toFixed(2));

export function positionSizing(p: PositionInput): PositionSizing {
  const account = p.accountSize ?? POSITION_DEFAULTS.accountSize;
  const lot = p.lotSize ?? POSITION_DEFAULTS.lotSize;
  const leverage = p.leverage ?? POSITION_DEFAULTS.leverage;
  const percent = p.riskPct ?? POSITION_DEFAULTS.riskPct;
  const mode = p.riskMode ?? "percent";
  const direction = p.side === "long" ? 1 : -1;
  const risk = (p.entry - p.stop) * direction;
  const reward = (p.target - p.entry) * direction;
  const openingBalance = Number.isFinite(account) && account > 0 ? account : 0;
  const empty = { qty: 0, riskSize: 0, rr: 0, amountTarget: openingBalance, amountStop: openingBalance };
  if (![p.entry, risk, reward, lot, leverage].every(Number.isFinite) ||
      openingBalance <= 0 || p.entry <= 0 || risk <= 0 || reward <= 0 ||
      lot <= 0 || leverage <= 0) return empty;

  // TradingView's RiskSize: the amount when Risk is entered in absolute
  // numbers, else Risk / 100 × AccountSize when it is a percentage.
  let riskSize: number;
  if (mode === "amount") {
    const amount = p.riskAmount;
    if (amount == null || !Number.isFinite(amount) || amount <= 0) return empty;
    riskSize = amount;
  } else {
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return empty;
    riskSize = openingBalance * (percent / 100);
  }
  const pointValue = p.pointValue ?? 1;
  if (!Number.isFinite(pointValue) || pointValue <= 0) return empty;
  const qtyRisk = riskSize / (risk * pointValue) / lot;
  const qtyLeverage = (openingBalance * leverage) / (p.entry * pointValue) / lot;
  const qty = Math.min(qtyRisk, qtyLeverage);
  const rr = reward / risk;
  const amountTarget = openingBalance + reward * qty * pointValue * lot;
  const amountStop = openingBalance - risk * qty * pointValue * lot;
  if (![qty, rr, amountTarget, amountStop].every(Number.isFinite)) return empty;
  return { qty, riskSize, rr, amountTarget: round2(amountTarget), amountStop: round2(amountStop) };
}

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type CloseKind = "target" | "stop" | "open";

export interface PositionOutcome {
  /** Bar where price first traded through the entry, if any inside the box. */
  entryBar: Bar | null;
  /** Where the trade is closed (or marked, when still open). */
  closeTime: number;
  closePrice: number;
  kind: CloseKind;
  /** P&L in price units, as TradingView's "Open/Closed P&L" shows it. */
  pnl: number;
}

/**
 * Walk the bars inside the box [startTime, endTime]: the first bar whose range
 * contains the entry opens the trade; from there the first bar reaching the
 * stop (checked first) or the target closes it. Otherwise the trade is open
 * and marked at the live current price (`markPrice`, the series' latest bar
 * close — updated on every tick) when the trade has opened, or at the last
 * bar inside the box when it has not. A box with no bars inside at all marks
 * at `lastPrice` (the close of the last bar at or before the box's right
 * edge), never at a later bar's close.
 */
export function positionOutcome(
  p: PositionInput,
  startTime: number,
  endTime: number,
  bars: readonly Bar[],
  lastPrice: number | null,
  markPrice: number | null = null,
): PositionOutcome {
  const long = p.side === "long";
  const inside = bars.filter((b) => b.time >= startTime && b.time <= endTime);
  // The bar containing the entry time (A-033): a mid-bar entry (the entry
  // time falls between two bar starts) is excluded by the >= startTime filter
  // above, so the trade never opens and a stop blown through inside that bar
  // never closes it — the entry bar is the last bar starting at or before the
  // entry time whose span (estimated from the regular bar spacing) reaches
  // the entry time. A single bar cannot prove its own span, so a box drawn
  // entirely in the future still finds no entry bar (the lastPrice fallback).
  let containing: Bar | null = null;
  if (bars.length >= 2) {
    const gaps = bars
      .slice(1)
      .map((b, i) => b.time - bars[i]!.time)
      .filter((g) => g > 0)
      .sort((a, b) => a - b);
    const step = gaps.length ? gaps[Math.floor(gaps.length / 2)]! : null;
    if (step != null) {
      for (let i = bars.length - 1; i >= 0; i--) {
        const b = bars[i]!;
        if (b.time > startTime) continue;
        if (startTime < b.time + step) containing = b;
        break;
      }
    }
  }
  // A bar starting exactly at startTime is already in `inside`; only a
  // strictly-earlier containing bar is prepended.
  const candidates = containing && containing.time < startTime ? [containing, ...inside] : inside;
  let entryIdx = -1;
  for (let i = 0; i < candidates.length; i++) {
    const b = candidates[i]!;
    if (b.low <= p.entry && b.high >= p.entry) {
      entryIdx = i;
      break;
    }
  }
  const pnlAt = (price: number) => (long ? price - p.entry : p.entry - price);

  if (entryIdx >= 0) {
    for (let i = entryIdx; i < candidates.length; i++) {
      const b = candidates[i]!;
      const stopHit = long ? b.low <= p.stop : b.high >= p.stop;
      if (stopHit) return { entryBar: candidates[entryIdx]!, closeTime: b.time, closePrice: p.stop, kind: "stop", pnl: pnlAt(p.stop) };
      const targetHit = long ? b.high >= p.target : b.low <= p.target;
      if (targetHit) return { entryBar: candidates[entryIdx]!, closeTime: b.time, closePrice: p.target, kind: "target", pnl: pnlAt(p.target) };
    }
  }

  const last = candidates[candidates.length - 1];
  if (last) {
    // A-042: an OPENED trade marks at the live current price, not at the
    // last bar close inside the box — the box's right edge is fixed at draw
    // time, so the old mark froze at a historical close while the candles
    // moved (the owner's 3 Dec screenshot: the dashed diagonal sat detached
    // below the live-price line). A trade that never opened keeps the old
    // mark: it has no live trade to track, and the no-future-data pin (a box
    // with no bars inside marks at the last bar at or before the right edge)
    // is unchanged.
    const price = entryIdx >= 0 && markPrice != null ? markPrice : last.close;
    return { entryBar: entryIdx >= 0 ? candidates[entryIdx]! : null, closeTime: last.time, closePrice: price, kind: "open", pnl: pnlAt(price) };
  }
  const price = lastPrice ?? p.entry;
  return { entryBar: null, closeTime: endTime, closePrice: price, kind: "open", pnl: pnlAt(price) };
}

/**
 * One validation for every position write path (drag, Inputs tab,
 * Coordinates tab): stop and target must sit on the correct side of the
 * entry, at a non-zero distance. Returns the rejection reason, or null
 * when the trade is valid. Invalid levels must never silently zero the
 * sizing labels — callers clamp (drag) or refuse + explain (dialog).
 */
export function validatePosition(p: Pick<PositionInput, "side" | "entry" | "stop" | "target">): string | null {
  if (![p.entry, p.stop, p.target].every(Number.isFinite)) return "Entry, stop and target must be numbers.";
  if (p.entry <= 0) return "Entry price must be positive.";
  const long = p.side === "long";
  if (long ? p.stop >= p.entry : p.stop <= p.entry)
    return long ? "Stop must be below the entry for a long." : "Stop must be above the entry for a short.";
  if (long ? p.target <= p.entry : p.target >= p.entry)
    return long ? "Target must be above the entry for a long." : "Target must be below the entry for a short.";
  return null;
}

/**
 * Drag clamp: move a level to the nearest valid price, at least one tick
 * from the entry, instead of letting a drag invert the trade. Returns the
 * clamped price for `key` ("stopPrice" | "targetPrice" | "price").
 */
export function clampPositionLevel(
  p: Pick<PositionInput, "side" | "entry" | "stop" | "target">,
  key: "stopPrice" | "targetPrice" | "price",
  value: number,
  tickSize: number,
): number {
  const tick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const long = p.side === "long";
  if (key === "price") return value;
  if (key === "stopPrice") return long ? Math.min(value, p.entry - tick) : Math.max(value, p.entry + tick);
  return long ? Math.max(value, p.entry + tick) : Math.min(value, p.entry - tick);
}

/** TradingView prints numbers without trailing zeros: 1250, 1.5, 0.33. */
export function trimNumber(v: number, maxDecimals = 2): string {
  return parseFloat(v.toFixed(maxDecimals)).toString();
}

/** Quantity as TradingView shows it: the QTY precision setting (Default:
 * whole units floored, sub-unit to 4 decimals) or an explicit 0–10 decimals
 * (TV's QTY precision list: Default, Integer, 1–10). */
export function formatQty(qty: number, precision?: number): string {
  if (typeof precision === "number" && Number.isFinite(precision)) {
    const p = Math.min(10, Math.max(0, Math.round(precision)));
    return qty.toFixed(p);
  }
  if (qty >= 1) return Math.floor(qty).toString();
  return trimNumber(qty, 4);
}

/** Ticks from the entry to a level, at the instrument's tick size. */
export function levelTicks(level: number, entry: number, tickSize?: number): number {
  const tick = tickSize != null && Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  return Math.round(Math.abs(level - entry) / tick);
}

/**
 * Price of a level `ticks` away from the entry, on the correct side:
 * target above / stop below for a long, the mirror for a short.
 * TradingView's Inputs-tab Ticks rows work this way (changing ticks moves
 * the level; changing the price recomputes the ticks).
 */
export function levelFromTicks(
  entry: number,
  ticks: number,
  tickSize: number | undefined,
  side: "long" | "short",
  which: "target" | "stop",
): number {
  const tick = tickSize != null && Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.01;
  const n = Math.max(0, Math.round(ticks));
  const dir = side === "long" ? (which === "target" ? 1 : -1) : (which === "target" ? -1 : 1);
  return entry + dir * n * tick;
}

/**
 * The Stats dropdown of TradingView's Style tab (INFO), in its order, from
 * the Short Position help page's screenshot. `positionStats` on a drawing
 * holds the enabled subset (undefined = all thirteen on — the pre-A-029
 * behaviour, kept for stored drawings that never had an explicit list).
 * TradingView's own default is NOT all thirteen: TP PL and SL PL are OFF
 * (live-TV capture, 3 Dec 2026) — POSITION_STATS_TV_DEFAULT is what new
 * drawings carry.
 */
export const POSITION_STATS = [
  { key: "tpPrice", label: "TP price offset" },
  { key: "tpPct", label: "TP percent offset" },
  { key: "tpTicks", label: "TP tick offset" },
  { key: "tpAmount", label: "TP amount" },
  { key: "tpPl", label: "TP PL" },
  { key: "openClosedPl", label: "Open/closed PL" },
  { key: "qty", label: "Qty" },
  { key: "rr", label: "Risk/reward ratio" },
  { key: "slPrice", label: "SL price offset" },
  { key: "slPct", label: "SL percent offset" },
  { key: "slTicks", label: "SL tick offset" },
  { key: "slAmount", label: "SL amount" },
  { key: "slPl", label: "SL PL" },
] as const;

/** TradingView's Stats default: every stat on except TP PL and SL PL. */
export const POSITION_STATS_TV_DEFAULT: readonly string[] = POSITION_STATS.map((s) => s.key).filter(
  (k) => k !== "tpPl" && k !== "slPl",
);

export type PositionStatKey = (typeof POSITION_STATS)[number]["key"];

/** True when a stat is shown (undefined = all on, the pre-A-029 behaviour
 * for stored drawings without an explicit list; new drawings carry
 * POSITION_STATS_TV_DEFAULT). */
export function positionStatEnabled(stats: readonly string[] | undefined, key: PositionStatKey): boolean {
  return stats === undefined || stats.includes(key);
}
