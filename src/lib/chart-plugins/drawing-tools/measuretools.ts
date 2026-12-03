import { tvDash } from "./geometry";
import { sharpDrawingWidth } from "../../../pages/trading/constants";
import { tvVolume } from "./measure";
import { profileRowValues } from "./volume-profile";
import { firstPatternPrice, lastPatternPrice, modeValue } from "./barspattern";
import { optimalCandlestickWidth } from "./ghostfeed";
import { drawForecast, forecastStatus } from "./forecast";
import { rangeStats, resolveRangeStatsFields } from "./range-stats";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import type { DrawCtxInfo, ResolvedEntry } from "./types";

/**
 * TradingView's forecasting, volume-based and measuring tools, ported from
 * line-tool-prediction, -bars-pattern, -ghost-feed, -projection,
 * -anchored-vwap, -volume-profile and line-range-tools. Anchors live in the
 * point list; `points: 0` means "click until double-click or Esc".
 */

export type MeasureToolType =
  | "forecast"
  | "barspattern"
  | "ghostfeed"
  | "sector"
  | "anchoredvwap"
  | "frvp"
  | "avp"
  | "pricerange"
  | "daterange"
  | "datepricerange";

export const MEASURE_TOOLS: Record<MeasureToolType, { points: number; color: string; name: string }> = {
  forecast: { points: 2, color: "#2962ff", name: "Position forecast" },
  barspattern: { points: 2, color: "#2962ff", name: "Bars pattern" },
  ghostfeed: { points: 0, color: "#2962ff", name: "Ghost feed" },
  sector: { points: 3, color: "#808080", name: "Sector" },
  anchoredvwap: { points: 1, color: "#2962ff", name: "Anchored VWAP" },
  frvp: { points: 2, color: "#2962ff", name: "Fixed range volume profile" },
  avp: { points: 1, color: "#2962ff", name: "Anchored volume profile" },
  pricerange: { points: 2, color: "#2962ff", name: "Price range" },
  daterange: { points: 2, color: "#2962ff", name: "Date range" },
  datepricerange: { points: 2, color: "#2962ff", name: "Date and price range" },
};

/** Where each range tool's stats label was last drawn (for hit testing, D8). */
export const rangeLabelBoxes = new Map<string, { x: number; y: number; w: number; h: number }[]>();

const FONT = "-apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif";
type P = { x: number; y: number };

/** TradingView's TimeSpanFormatter: "3d 4h", "2h 15m", "45m". */

/** Small seeded generator so a ghost feed keeps its shape between frames. */

/** Line height of a statistics label, in px: the 16px slot fits the
 * default 12px font; larger fonts get room instead of overlapping. */
export function rangeLabelLineHeight(fontSize: number): number {
  return Math.max(16, fontSize + 4);
}

export function renderMeasureTool(scope: BitmapCoordinatesRenderingScope, e: ResolvedEntry, info: DrawCtxInfo): void {
  const d = e.d;
  const pts = e.pts ?? [];
  if (pts.length === 0) return;
  const ctx = scope.context;
  ctx.save();
  ctx.scale(scope.horizontalPixelRatio, scope.verticalPixelRatio);
  const lw = d.width ?? 0.75;
  const type = d.type as MeasureToolType;
  const prices = (d.points ?? []).map((p) => p.price);
  const times = (d.points ?? []).map((p) => p.time);
  const bars = type === "avp" || type === "frvp" ? [] : info.bars();
  const yOf = (p: number) => info.priceToY?.(p) ?? null;
  const line = (a: P, b: P, color: string, w = lw, dash: number[] = []) => {
    ctx.beginPath();
    ctx.setLineDash(dash);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const arrowHead = (a: P, b: P, color: string) => {
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - 8 * Math.cos(ang - 0.5), b.y - 8 * Math.sin(ang - 0.5));
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - 8 * Math.cos(ang + 0.5), b.y - 8 * Math.sin(ang + 0.5));
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.stroke();
  };
  const box = (lines: string[], at: P, bg: string | null, fg: string, shadow = false, fontSize = 12) => {
    ctx.font = `${fontSize}px ${FONT}`;
    const lh = rangeLabelLineHeight(fontSize);
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16;
    const h = lines.length * lh + 10;
    const x = at.x - w / 2;
    const y = at.y - h / 2;
    ctx.save();
    if (shadow) {
      ctx.shadowColor = "rgba(0, 0, 0, 0.2)";
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 2;
    }
    // A null background draws the text with no box behind it (the range
    // tools' "Label background" toggle, off).
    if (bg !== null) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 4);
      ctx.fillStyle = bg;
      ctx.fill();
    }
    ctx.restore();
    ctx.fillStyle = fg;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach((l, i) => ctx.fillText(l, at.x, y + 5 + lh * i + lh / 2));
    return { w, h };
  };

  switch (type) {
    case "pricerange":
    case "daterange":
    case "datepricerange": {
      const [a, b] = pts;
      if (!a || !b) break;
      const left = Math.min(a.x, b.x), topEdge = Math.min(a.y, b.y);
      const width = Math.abs(b.x - a.x), height = Math.abs(b.y - a.y);
      if (d.rangeShowBackground !== false) {
        ctx.save();
        ctx.globalAlpha = d.fillOpacity ?? 0.2;
        ctx.fillStyle = d.fillColor ?? d.color;
        ctx.fillRect(left, topEdge, width, height);
        ctx.restore();
      }
      if (d.rangeShowBorder) {
        ctx.lineJoin = "miter";
        const borderWidth = sharpDrawingWidth(d.rangeBorderWidth ?? lw);
        ctx.strokeStyle = d.rangeBorderColor ?? d.color;
        ctx.lineWidth = borderWidth;
        ctx.setLineDash(tvDash(d.lineStyle, borderWidth));
        ctx.strokeRect(left, topEdge, width, height);
        ctx.setLineDash([]);
      }
      const midY = Math.round((a.y + b.y) / 2);
      const midX = Math.round((a.x + b.x) / 2);
      // The arrows across the middle, with heads once the span is 25 × the line width.
      if (type !== "pricerange") {
        line({ x: a.x, y: midY }, { x: b.x, y: midY }, d.color, lw, [...tvDash(d.lineStyle, lw)]);
        if (Math.abs(b.x - a.x) >= 25 * lw) arrowHead({ x: a.x, y: midY }, { x: b.x, y: midY }, d.color);
      }
      if (type !== "daterange") {
        line({ x: midX, y: a.y }, { x: midX, y: b.y }, d.color, lw, [...tvDash(d.lineStyle, lw)]);
        if (Math.abs(b.y - a.y) >= 25 * lw) arrowHead({ x: midX, y: a.y }, { x: midX, y: b.y }, d.color);
      }
      // One shared, tested helper (range-stats.ts): grouped U+2212 ticks,
      // "—" % on a zero first price, tvVolume, partial-volume / partial-
      // history honesty. The checklist (statsFields, or the legacy toggles
      // for older saved drawings) decides which rows the label shows.
      const fields = resolveRangeStatsFields(d);
      const stats = rangeStats({
        prices: [prices[0]!, prices[1]!],
        times: [times[0]!, times[1]!],
        bars,
        tickSize: info.tickSize,
        priceFormat: info.priceFormat,
        showPrice: type !== "daterange",
        showTime: type !== "pricerange",
        fields,
      });
      const lines = stats.lines;
      // TV's Label rows (live-TV settings test, 29 Nov 2026): text colour
      // + opacity + font size, and a Label background toggle + colour +
      // opacity. The background is on unless explicitly off, so older
      // saved drawings keep their label background.
      const labelFg = rgba(d.rangeTextColor ?? "#e4e7ed", d.rangeTextOpacity ?? 1);
      const labelBg = d.rangeShowLabelBackground === false
        ? null
        : rgba(d.rangeLabelColor ?? "#252a34", d.rangeLabelBackgroundOpacity ?? 1);
      // Above the box when the price rose, else below.
      const up = prices[1]! > prices[0]!;
      const top = Math.min(a.y, b.y);
      const bottom = Math.max(a.y, b.y);
      const fontSize = d.rangeLabelFontSize ?? 12;
      const h = lines.length * rangeLabelLineHeight(fontSize) + 10;
      // D8: the stats label is hit-testable (recorded like forecastBoxes).
      const labelBoxes: { x: number; y: number; w: number; h: number }[] = [];
      let labelTop = 0;
      let labelBottom = 0;
      if (lines.length) {
        const labelY = Math.max(h / 2 + 4, Math.min(scope.mediaSize.height - h / 2 - 4, up ? top - 8 - h / 2 : bottom + 8 + h / 2));
        const size = box(lines, { x: midX, y: labelY }, labelBg, labelFg, true, fontSize);
        labelBoxes.push({ x: midX - size.w / 2, y: labelY - size.h / 2, w: size.w, h: size.h });
        labelTop = labelY - size.h / 2;
        labelBottom = labelY + size.h / 2;
      }
      // Custom text from the Text tab: TV shows it on the chart alongside
      // the range box. TV's docs don't pin its exact placement, so it
      // renders as a line under the stats label — FLAG: placement
      // unverified (live-TV settings test, 29 Nov 2026). When every stats
      // row is unchecked the text takes the label position itself.
      const customText = d.text?.trim() ? d.text.trim() : "";
      if (customText) {
        const textFontSize = d.fontSize ?? 12;
        const textLh = rangeLabelLineHeight(textFontSize);
        ctx.font = `${d.bold ? "bold " : ""}${d.italic ? "italic " : ""}${textFontSize}px ${FONT}`;
        const textW = ctx.measureText(customText).width;
        let textY: number;
        if (lines.length) {
          textY = labelBottom + 4 + textLh / 2;
          if (textY + textLh / 2 > scope.mediaSize.height - 2) textY = labelTop - 4 - textLh / 2;
          textY = Math.max(textLh / 2 + 2, textY);
        } else {
          const th = textLh + 10;
          textY = Math.max(th / 2 + 4, Math.min(scope.mediaSize.height - th / 2 - 4, up ? top - 8 - th / 2 : bottom + 8 + th / 2));
        }
        ctx.save();
        ctx.fillStyle = rgba(d.textColor ?? d.color, 1);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(customText, midX, textY);
        ctx.restore();
        labelBoxes.push({ x: midX - textW / 2, y: textY - textLh / 2, w: textW, h: textLh });
      }
      if (labelBoxes.length) rangeLabelBoxes.set(d.id, labelBoxes);
      break;
    }
    case "forecast": {
      const [a, b] = pts;
      if (!a || !b) break;
      const step = bars.length > 1 ? bars[bars.length - 1]!.time - bars[bars.length - 2]!.time : 60;
      drawForecast(ctx, {
        id: d.id,
        source: a,
        target: b,
        sourcePrice: prices[0]!,
        targetPrice: prices[1]!,
        sourceTime: times[0]!,
        targetTime: times[1]!,
        intraday: step < 86400,
        priceFormat: info.priceFormat,
        status: e.state === "preview" ? "waiting" : forecastStatus(bars, prices[0]!, { time: times[1]!, price: prices[1]! }),
        lineWidth: d.width ?? 2,
        paneWidth: scope.mediaSize.width,
      });
      break;
    }
    case "barspattern": {
      const [a, b] = pts;
      if (!a || !b) break;
      const pattern = d.pattern;
      if (!pattern || pattern.length === 0) {
        // No bars copied yet: TradingView's two verticals and the line between.
        line({ x: a.x, y: 0 }, { x: a.x, y: scope.mediaSize.height }, "#808080", 1);
        line({ x: b.x, y: 0 }, { x: b.x, y: scope.mediaSize.height }, "#808080", 1);
        line(a, b, "#808080", 1);
        break;
      }
      const mode = d.barsMode ?? "bars";
      const flipped = d.flipped === true;
      const n = pattern.length;
      const step = n > 1 ? Math.abs(a.x - b.x) / (n - 1) : 0;
      const yF = yOf(firstPatternPrice(pattern, mode, flipped));
      const yL = yOf(lastPatternPrice(pattern, mode, flipped));
      if (yF === null || yL === null) break;
      const patternDiff = yL - yF;
      const scaleY = patternDiff ? +((b.y - a.y) / patternDiff).toFixed(8) : 1;
      const yAt = (price: number) => {
        const y = yOf(price);
        return y === null ? null : y * scaleY + (a.y - yF * scaleY);
      };
      const col = rgba(d.color, 0.9); // transparency 10
      if (mode === "bars" || mode === "openclose") {
        pattern.forEach((bar, i) => {
          const [v0, v1] = modeValue(bar, mode) as [number, number];
          const y0 = yAt(v0);
          const y1 = yAt(v1);
          if (y0 === null || y1 === null) return;
          const x = Math.round(a.x + i * step + 0.5);
          const top = Math.min(Math.round(y0), Math.round(y1));
          const h = Math.abs(Math.round(y1) - Math.round(y0));
          ctx.fillStyle = col;
          ctx.fillRect(x - 1, top, 2, h);
          ctx.strokeStyle = d.color;
          ctx.lineWidth = 1;
          ctx.strokeRect(x - 1 + 0.5, top + 0.5, 1, Math.max(0, h - 1));
        });
      } else {
        ctx.beginPath();
        pattern.forEach((bar, i) => {
          const y = yAt(modeValue(bar, mode) as number);
          if (y === null) return;
          const x = Math.round(a.x + i * step + 0.5);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      break;
    }
    case "ghostfeed": {
      // The legs in cold gray, then each leg's stored bars on the bar grid,
      // offset from the leg's line, at 50% opacity.
      for (let k = 1; k < pts.length; k++) line(pts[k - 1]!, pts[k]!, "#808080", 1);
      const segs = d.ghostBars;
      if (!segs) break;
      const index = barIndexer(info);
      const idx = times.map(index.of);
      const hpr = scope.horizontalPixelRatio;
      const vpr = scope.verticalPixelRatio;
      const spacing = Math.abs((index.x(1) ?? 0) - (index.x(0) ?? 0)) || 6;
      const body = optimalCandlestickWidth(spacing, hpr);
      const wick = Math.max(1, Math.floor(hpr));
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 0.5;
      segs.forEach((seg, k) => {
        const pa = pts[k];
        const pb = pts[k + 1];
        if (!pa || !pb || seg.length === 0) return;
        const [lp, rp] = pa.x > pb.x ? [prices[k + 1]!, prices[k]!] : [prices[k]!, prices[k + 1]!];
        const from = Math.min(idx[k]!, idx[k + 1]!);
        const y0 = yOf(lp);
        const y1 = yOf(rp);
        if (y0 === null || y1 === null) return;
        const stepY = seg.length > 1 ? (y1 - y0) / (seg.length - 1) : 0;
        seg.forEach(([o, h, l, c], e) => {
          const x = index.x(from + e);
          const base = info.yToPrice?.(y0 + e * stepY) ?? null;
          if (x === null || base === null) return;
          const Y = (v: number) => yOf(base + v);
          const [yo, yh, yl, yc] = [Y(o), Y(h), Y(l), Y(c)];
          if (yo === null || yh === null || yl === null || yc === null) return;
          const up = c >= o;
          const cx = Math.round(x * hpr);
          const top = Math.round(Math.min(yo, yc) * vpr);
          const bottom = Math.round(Math.max(yo, yc) * vpr);
          ctx.fillStyle = "#808080"; // wick: cold-gray-500
          ctx.fillRect(cx - Math.floor(wick / 2), Math.round(Math.min(yh, yl) * vpr), wick, Math.round(Math.abs(yl - yh) * vpr));
          const left = cx - Math.floor(body / 2);
          ctx.fillStyle = up ? "#089981" : "#f23645"; // borders: minty-green-500 / ripe-red-500
          ctx.fillRect(left, top, body, Math.max(1, bottom - top + 1));
          if (body > 2 && bottom - top > 1) {
            ctx.fillStyle = up ? "#ace5dc" : "#faa1a4"; // bodies: minty-green-100 / ripe-red-200
            ctx.fillRect(left + 1, top + 1, body - 2, bottom - top - 1);
          }
        });
      });
      ctx.restore();
      break;
    }
    case "sector": {
      // line-tool-projection ("Sector"): the third point sits on the circle
      // through the second (resolve puts it there); lines from the centre to
      // both, an arc between them, filled with a radial blue → purple gradient.
      const [a, b, c] = pts;
      if (!a || !b) break;
      const EDGE = "#9c9c9c"; // cold-gray-400
      line(a, b, EDGE, lw);
      if (!c) break;
      line(a, c, EDGE, lw);
      const r = Math.hypot(b.x - a.x, b.y - a.y);
      const [from, to] = wedgeAngles(a, b, c);
      ctx.beginPath();
      ctx.arc(a.x, a.y, r, from, to);
      ctx.strokeStyle = "#808080";
      ctx.lineWidth = lw;
      ctx.stroke();
      ctx.arc(a.x, a.y, 0, to, from, true);
      const g = ctx.createRadialGradient(a.x, a.y, 0, a.x, a.y, r);
      g.addColorStop(0, "rgba(41, 98, 255, 0.2)");
      g.addColorStop(1, "rgba(156, 39, 176, 0.2)");
      ctx.fillStyle = g;
      ctx.fill();
      break;
    }
    case "anchoredvwap": {
      // TradingView's Anchored VWAP defaults: hlc3 from the anchor bar, the
      // VWAP #1e88e5 1px, one band at ±1 standard deviation #4caf50 1px with
      // the area between filled #4caf50 at transparency 95.
      const from = bars.findIndex((x) => x.time >= times[0]!);
      if (from < 0) break;
      const mid: P[] = [];
      const upper: P[] = [];
      const lower: P[] = [];
      let pv = 0;
      let p2v = 0;
      let vv = 0;
      for (let i = from; i < bars.length; i++) {
        const bar = bars[i]!;
        const v = bar.volume ?? 0;
        const src = (bar.high + bar.low + bar.close) / 3;
        pv += src * v;
        p2v += src * src * v;
        vv += v;
        if (vv <= 0) continue;
        const vwap = pv / vv;
        const dev = Math.sqrt(Math.max(0, p2v / vv - vwap * vwap));
        const x = info.timeToX(bar.time);
        const [ym, yu, yl] = [yOf(vwap), yOf(vwap + dev), yOf(vwap - dev)];
        if (x === null || ym === null || yu === null || yl === null) continue;
        mid.push({ x, y: ym });
        upper.push({ x, y: yu });
        lower.push({ x, y: yl });
      }
      if (mid.length === 0) break;
      ctx.beginPath();
      upper.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
      for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i]!.x, lower[i]!.y);
      ctx.closePath();
      ctx.fillStyle = "rgba(76, 175, 80, 0.05)";
      ctx.fill();
      const stroke = (pts: P[], color: string) => {
        ctx.beginPath();
        pts.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
      };
      stroke(upper, "#4caf50");
      stroke(lower, "#4caf50");
      stroke(mid, "#1e88e5");
      break;
    }
    case "frvp":
    case "avp": {
      const geometry = e.volumeProfile;
      if (!geometry) break;
      // A-029: a profile renders no data-status notice at all — no
      // "Partial history", no "Partial volume", no LTF title /
      // completeness / capped / unavailable lines, no developing-levels
      // lines. The only annotation box left is the tick-volume identity
      // ("Tick volume · N ticks", kept) and the non-profile error boxes
      // below. The LTF computation itself is untouched (see
      // drawings-primitive resolveDrawing).
      const { left, right, top, bottom, result, label, tickLines } = geometry;
      const annotations: string[] = [];
      if (result.kind !== "profile") {
        if (tickLines) {
          box(tickLines, label, "#24302f", "#dfece8");
          break;
        }
        const reason = result.kind === "empty" ? "No loaded bars in range" : result.kind === "zero" ? "No volume recorded" : "Volume data unavailable";
        box([reason], label, "#24302f", "#dfece8");
        break;
      }

      const vp = result.profile;
      const isAvp = type === "avp";
      // Snap axis-aligned strokes in physical pixels, not CSS pixels.
      const snap = (v: number, width: number, ratio: number) => {
        const physical = width * ratio;
        if (!Number.isInteger(physical)) return v;
        return (physical % 2 ? Math.floor(v * ratio) + 0.5 : Math.round(v * ratio)) / ratio;
      };
      const profileLine = (a: P, b: P, color: string, w: number, dash: number[] = []) => {
        if (a.y === b.y) {
          const y = snap(a.y, w, scope.verticalPixelRatio);
          line({ ...a, y }, { ...b, y }, color, w, dash);
        } else if (a.x === b.x) {
          const x = snap(a.x, w, scope.horizontalPixelRatio);
          line({ ...a, x }, { ...b, x }, color, w, dash);
        } else line(a, b, color, w, dash);
      };
      // A-029 (live TradingView capture, EURUSD 1h, 3 Dec 2026): the
      // per-tool renderer fallbacks, used only when a drawing carries
      // no explicit value — saved settings are never rewritten.
      // Histogram box #26c6da at 5% for both tools; FRVP/AVP swap
      // their up/down colours. FRVP Developing POC #0F0F0F 1px and
      // Developing VA #26c6da 1px, AVP Developing POC #000000 2px and
      // Developing VA #26c6da 2px, are INFERRED defaults (the capture
      // could not read those swatches — both toggles were unchecked),
      // not verified TV values.
      if (d.profileShowBox !== false) {
        ctx.fillStyle = rgba(d.profileBoxColor ?? "#26c6da", d.profileBoxOpacity ?? 0.05);
        ctx.fillRect(left, top, right - left, bottom - top);
      }
      // Profile width / colours are real settings now (D4/D6); the
      // fallbacks are TV's per-tool defaults (FRVP 70%, AVP 30%).
      const width = (right - left) * (d.profileWidth ?? (isAvp ? 0.3 : 0.7));
      const upColor = d.profileUpColor ?? (isAvp ? "#0c3299" : "#000000");
      const downColor = d.profileDownColor ?? (isAvp ? "#000000" : "#0c3299");
      // Rows inside the value area use TradingView's "Value area up/down"
      // colours; rows outside use the up/down colours.
      const vaUpColor = d.profileVaUpColor ?? (isAvp ? "#0c3299" : "#222222");
      const vaDownColor = d.profileVaDownColor ?? (isAvp ? "#222222" : "#0c3299");
      const mode = d.profileVolumeMode === "delta" ? "delta" : d.profileVolumeMode === "total" ? "total" : "upDown";
      const { rows: rowValues, scale } = profileRowValues(vp, mode);
      const placeRight = (d.profilePlacement ?? (type === "avp" ? "right" : "left")) === "right";
      const histogramRight = type === "avp" && placeRight ? scope.mediaSize.width : right;
      const showValues = d.profileShowValues ?? isAvp;
      const valuesColor = d.profileValuesColor ?? "#d1d4dc";
      if (d.profileShowHistogram !== false) {
        for (const rv of rowValues) {
          const high = yOf(vp.lo + (rv.row + 1) * vp.rowH);
          const low = yOf(vp.lo + rv.row * vp.rowH);
          if (high === null || low === null) continue;
          const y = Math.min(high, low);
          // A dense grid must not paint overlapping 1px rows. Use its
          // actual projected height and reserve a small gap only when room exists.
          const span = Math.abs(high - low);
          const h = span > 2 ? span - 1 : span;
          if (h <= 0) continue;
          const alpha = rv.inValueArea ? 0.75 : 0.5;
          const upC = rv.inValueArea ? vaUpColor : upColor;
          const downC = rv.inValueArea ? vaDownColor : downColor;
          // Bar segments are measured from the anchor edge: the left
          // border for Placement left, the right border for Placement
          // right (mirrored — up stays on the outside edge). AVP rows
          // are full-height solid bars growing from the right; FRVP
          // rows are THIN 1px horizontal lines centred in the row band,
          // growing from the left (live TV capture, A-029) — drawn with
          // the line() helper so device-pixel-ratio handling matches
          // the level lines.
          const seg = (offset: number, len: number, color: string) => {
            if (len <= 0) return;
            const fill = /^#[0-9a-f]{8}$/i.test(color) ? color : rgba(color, alpha);
            if (!isAvp) {
              const x0 = placeRight ? histogramRight - offset - len : left + offset;
              profileLine({ x: x0, y: y + h / 2 }, { x: x0 + len, y: y + h / 2 }, fill, 1);
              return;
            }
            const x = placeRight ? histogramRight - offset - len : left + offset;
            ctx.fillStyle = fill;
            ctx.fillRect(x, y, len, h);
          };
          if (mode === "delta") {
            const barLen = scale > 0 ? (Math.abs(rv.delta) / scale) * width : 0;
            seg(0, barLen, rv.delta >= 0 ? upC : downC);
          } else if (mode === "total") {
            const barLen = scale > 0 ? (rv.total / scale) * width : 0;
            seg(0, barLen, upC);
          } else {
            const upLen = scale > 0 ? (rv.up / scale) * width : 0;
            const downLen = scale > 0 ? (rv.down / scale) * width : 0;
            seg(0, upLen, upC);
            seg(upLen, downLen, downC);
          }
          // TradingView's "Values": the per-row number on the histogram —
          // total for Total, "up, down" for Up/Down, delta for Delta.
          // On a tick-derived profile (tickLines present) a zero row
          // means "no ticks observed", not zero volume — printing
          // "0 × 0" on every uncovered row presents missing data as a
          // measured zero, which is exactly how a partial profile reads
          // as broken. Those rows stay blank; rows with ticks still
          // show their counts.
          if (showValues && h >= 10 && !(tickLines && rv.total === 0)) {
            const text =
              mode === "delta" ? tvVolume(rv.delta)
              : mode === "total" ? tvVolume(rv.total)
              : `${tvVolume(rv.up)} × ${tvVolume(rv.down)}`;
            ctx.save();
            ctx.font = `10px ${FONT}`;
            const tw = typeof ctx.measureText === "function" ? ctx.measureText(text).width : text.length * 6;
            const x = placeRight ? Math.max(2, histogramRight - tw - 3) : Math.max(2, Math.min(left + 3, scope.mediaSize.width - tw - 2));
            ctx.fillStyle = valuesColor;
            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            ctx.fillText(text, x, y + h / 2);
            ctx.restore();
          }
        }
      }
      // POC / VAH / VAL lines (D5), each with a price label at the right
      // end; extend-right stretches them to the pane edge when enabled.
      // The labels ride with their line's toggle, as on TradingView.
      // A-029: AVP level lines span the ENTIRE chart width (x = 0 to
      // pane width); FRVP lines stay confined to the box (left → right;
      // extendRight still stretches them to the pane edge).
      const lineEnd = isAvp ? scope.mediaSize.width : d.profileExtendRight ? scope.mediaSize.width : right;
      const lineStart = isAvp ? 0 : left;
      const dash = (style: string | undefined, width: number) => style === "dashed" ? [width * 5, width * 3] : style === "dotted" ? [width, width * 2] : [];
      const levelLine = (price: number, color: string, width: number, style?: string, extend?: boolean) => {
        const y = yOf(price);
        if (y === null) return;
        profileLine({ x: extend === false ? left : lineStart, y }, { x: extend === true ? scope.mediaSize.width : extend === false ? right : lineEnd, y }, color, width, dash(style, width));
      };
      // A-029 per-tool fallbacks (TV capture): POC #801922 2px both
      // tools; FRVP VAH/VAL #0F0F0F 1px, AVP VAH/VAL #000000 2px.
      if (d.profileShowPoc !== false) levelLine(vp.pocPrice, d.profilePocColor ?? "#801922", d.profilePocWidth ?? 2, d.profilePocLineStyle, d.profileExtendPocRight);
      if (d.profileShowVah !== false) levelLine(vp.vaHighPrice, d.profileVahColor ?? (isAvp ? "#000000" : "#0F0F0F"), d.profileVahWidth ?? (isAvp ? 2 : 1), d.profileVahLineStyle);
      if (d.profileShowVal !== false) levelLine(vp.vaLowPrice, d.profileValColor ?? (isAvp ? "#000000" : "#0F0F0F"), d.profileValWidth ?? (isAvp ? 2 : 1), d.profileValLineStyle);
      const developingLine = (key: "pocPrice" | "vaHighPrice" | "vaLowPrice", color: string, width: number, style?: string) => {
        let previous: P | null = null;
        for (const point of vp.developing ?? []) {
          const x = info.timeToX(point.time), y = yOf(point[key]);
          if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) { previous = null; continue; }
          if (previous) {
            profileLine(previous, { x, y: previous.y }, color, width, dash(style, width));
            if (previous.y !== y) profileLine({ x, y: previous.y }, { x, y }, color, width, dash(style, width));
          }
          previous = { x, y };
        }
      };
      // A-029: Developing POC / VA fallbacks are INFERRED (capture
      // could not read the unchecked swatches): FRVP Dev POC #0F0F0F
      // 1px, AVP Dev POC #000000 2px, Dev VA #26c6da both (FRVP 1px,
      // AVP 2px).
      if (d.profileShowDevelopingPoc) developingLine("pocPrice", d.profileDevelopingPocColor ?? (isAvp ? "#000000" : "#0F0F0F"), d.profileDevelopingPocWidth ?? (isAvp ? 2 : 1), d.profileDevelopingPocLineStyle);
      if (d.profileShowDevelopingVa) {
        developingLine("vaHighPrice", d.profileDevelopingVaColor ?? "#26c6da", d.profileDevelopingVaWidth ?? (isAvp ? 2 : 1), d.profileDevelopingVaLineStyle);
        developingLine("vaLowPrice", d.profileDevelopingVaColor ?? "#26c6da", d.profileDevelopingVaWidth ?? (isAvp ? 2 : 1), d.profileDevelopingVaLineStyle);
      }
      if (tickLines) {
        // Tick-derived: the exact "Tick volume · N ticks" lines are the
        // label — never "Volume", never the OHLCV-estimate note, and never
        // mixed with traded-volume coverage. This is the only annotation
        // a profile still renders (A-029 removed the rest).
        annotations.unshift(...tickLines);
      }
      if (annotations.length) box(annotations, label, "#24302f", "#dfece8");
      break;
    }
  }
  ctx.restore();
}

/** FibWedgePaneView's arc angles: each direction in [0, 2π), the short way round. */
export function wedgeAngles(a: P, b: P, c: P): [number, number] {
  const ang = (q: P) => {
    const l = Math.hypot(q.x - a.x, q.y - a.y) || 1;
    const x = (q.x - a.x) / l;
    const y = (q.y - a.y) / l;
    let t = Math.acos(Math.max(-1, Math.min(1, x)));
    if (y < 0) t = 2 * Math.PI - t;
    return t;
  };
  let from = ang(b);
  let to = ang(c);
  if (to < from) [from, to] = [to, from];
  if (Math.abs(from - to) > Math.PI) {
    const lo = Math.min(from, to);
    from = Math.max(from, to);
    to = lo + 2 * Math.PI;
  }
  return [from, to];
}

/** The sector's hit test (ArcWedgeRenderer): on the arc, or inside the wedge. */
export function hitSector(a: P, b: P, c: P, p: P): boolean {
  const r = Math.hypot(b.x - a.x, b.y - a.y);
  const d = Math.hypot(p.x - a.x, p.y - a.y);
  if (Math.abs(d - r) <= 4) {
    const chord = Math.hypot(b.x - c.x, b.y - c.y);
    if (Math.max(Math.hypot(p.x - b.x, p.y - b.y), Math.hypot(p.x - c.x, p.y - c.y)) <= chord) return true;
  }
  if (d > r || d === 0) return false;
  const u = { x: (b.x - a.x) / r, y: (b.y - a.y) / r };
  const v = { x: (c.x - a.x) / r, y: (c.y - a.y) / r };
  const w = { x: (p.x - a.x) / d, y: (p.y - a.y) / d };
  const uv = u.x * v.x + u.y * v.y;
  return w.x * u.x + w.y * u.y >= uv && w.x * v.x + w.y * v.y >= uv;
}

function rgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i.exec(hex);
  return m ? `rgba(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)}, ${alpha})` : hex;
}

/** Bar index ↔ pane x for drawing tools, extrapolating past the loaded bars on the bar step. */
function barIndexer(info: DrawCtxInfo) {
  const bars = info.bars();
  const step = () => (bars.length > 1 ? bars[bars.length - 1]!.time - bars[bars.length - 2]!.time : 60);
  const of = (t: number) => {
    if (bars.length === 0) return 0;
    const hi = bars.length - 1;
    if (t >= bars[hi]!.time) return hi + Math.round((t - bars[hi]!.time) / step());
    if (t <= bars[0]!.time) return Math.round((t - bars[0]!.time) / step());
    let lo = 0;
    let h = hi;
    while (lo < h) {
      const m = (lo + h) >> 1;
      if (bars[m]!.time < t) lo = m + 1;
      else h = m;
    }
    return lo;
  };
  const x = (i: number) => {
    if (bars.length === 0) return null;
    const last = bars.length - 1;
    const t = i <= last && i >= 0 ? bars[i]!.time : i > last ? bars[last]!.time + (i - last) * step() : bars[0]!.time + i * step();
    return info.timeToX(t);
  };
  return { of, x };
}
