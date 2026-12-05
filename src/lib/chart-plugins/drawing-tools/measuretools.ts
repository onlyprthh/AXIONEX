import { tvDash } from "./geometry";
import { sharpDrawingWidth } from "../../../pages/trading/constants";
import { tvVolume } from "./measure";
import { profileBarRows } from "./volume-profile";
import { rangeStats, resolveRangeStatsFields } from "./range-stats";
import type { BitmapCoordinatesRenderingScope } from "fancy-canvas";
import type { DrawCtxInfo, ResolvedEntry } from "./types";

/**
 * Painted row-bar rectangles per volume-profile drawing, recorded by
 * renderMeasureTool on every paint and read by hit-test. A-034/A-044:
 * a profile has no box hit area — single-click selects it only on a
 * row bar. Bar geometry now lives on the resolved entry itself
 * (profileBarRows in volume-profile.ts, computed at resolve time), so
 * hit-testing never depends on the last paint; this map is gone.
 */

/**
 * TradingView's volume-profile and measuring tools, ported from
 * -volume-profile and line-range-tools. Anchors live in the point list;
 * `points: 0` means "click until double-click or Esc".
 */

export type MeasureToolType =
  | "frvp"
  | "avp"
  | "pricerange"
  | "daterange"
  | "datepricerange";

export const MEASURE_TOOLS: Record<MeasureToolType, { points: number; color: string; name: string }> = {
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
      const { left, right, result, label, tickLines } = geometry;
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
      // A-034 (live TradingView capture, EURUSD 15m, 3 Dec 2026):
      // per-tool fallbacks, used only when a drawing carries no explicit
      // value — saved settings are never rewritten. A-044 (owner order):
      // the histogram box is REMOVED — no background fill, no box
      // outline, no box hit area; the profile is bars + lines only.
      // Up/Down colours are swapped between the tools; FRVP Values
      // colour is #0f0f0f, AVP #000000; VAH/VAL are grey 1px and POC
      // #801922 2px on both tools; Developing POC grey 1px and
      // Developing VA teal #26c6da 1px on both tools.
      // Profile width / colours are real settings now (D4/D6); the
      // fallbacks are TV's per-tool defaults (FRVP 70%, AVP 30%).
      const upColor = d.profileUpColor ?? (isAvp ? "#0c3299" : "#000000");
      const downColor = d.profileDownColor ?? (isAvp ? "#000000" : "#0c3299");
      // Rows inside the value area use TradingView's "Value area up/down"
      // colours; rows outside use the up/down colours.
      const vaUpColor = d.profileVaUpColor ?? (isAvp ? "#0c3299" : "#222222");
      const vaDownColor = d.profileVaDownColor ?? (isAvp ? "#222222" : "#0c3299");
      const mode = d.profileVolumeMode === "delta" ? "delta" : d.profileVolumeMode === "total" ? "total" : "upDown";
      const placeRight = (d.profilePlacement ?? (type === "avp" ? "right" : "left")) === "right";
      // Bars grow from the Placement edge: the left border for Placement
      // left, the right border for Placement right. The edge is the
      // range's edge for an FRVP; an AVP's edges are the chart's edges
      // (A-034 capture: flipping an AVP to Left moves the whole
      // histogram to the left side of the chart, growing rightward from
      // the chart's left edge, disconnected from the anchor).
      const originLeft = isAvp ? 0 : left;
      const originRight = isAvp ? scope.mediaSize.width : right;
      // A-034: Values default per tool — FRVP off, AVP on (a drawing
      // with no stored value follows its tool). Values colour is
      // #0f0f0f (FRVP) / #000000 (AVP) at 100%.
      const showValues = d.profileShowValues ?? isAvp;
      const valuesColor = d.profileValuesColor ?? (isAvp ? "#000000" : "#0f0f0f");
      if (d.profileShowHistogram !== false) {
        // Bar geometry comes from the shared helper (volume-profile.ts):
        // the same rows the resolver records for hit-testing, so paint
        // and hit-test can never drift apart.
        for (const { y, h, segments, rv } of profileBarRows(vp, d, left, right, scope.mediaSize.width, yOf)) {
          const alpha = rv.inValueArea ? 0.75 : 0.5;
          const upC = rv.inValueArea ? vaUpColor : upColor;
          const downC = rv.inValueArea ? vaDownColor : downColor;
          // A-034: rows are solid bars on both tools, densely stacked
          // with no gaps — the A-029 "FRVP thin 1px lines" reading was
          // 1–2px-tall bars at Row Size 100. The up segment touches the
          // Placement edge; the down segment sits outside it (capture:
          // AVP Right = down left / up right; FRVP Left = the reverse).
          for (const seg of segments) {
            const color = seg.kind === "up" ? upC : downC;
            ctx.fillStyle = /^#[0-9a-f]{8}$/i.test(color) ? color : rgba(color, alpha);
            ctx.fillRect(seg.x, y, seg.w, h);
          }
          // TradingView's "Values": a single number per row — the row
          // total for Up/Down and Total, the delta for Delta (A-034:
          // TV's POC row reads one "12.7K", not "up × down").
          // On a tick-derived profile (tickLines present) a zero row
          // means "no ticks observed", not zero volume — printing
          // "0" on every uncovered row presents missing data as a
          // measured zero, which is exactly how a partial profile reads
          // as broken. Those rows stay blank; rows with ticks still
          // show their counts.
          if (showValues && h >= 10 && !(tickLines && rv.total === 0)) {
            const text = mode === "delta" ? tvVolume(rv.delta) : tvVolume(rv.total);
            ctx.save();
            ctx.font = `10px ${FONT}`;
            const tw = typeof ctx.measureText === "function" ? ctx.measureText(text).width : text.length * 6;
            const x = placeRight ? Math.max(2, originRight - tw - 3) : Math.max(2, Math.min(originLeft + 3, scope.mediaSize.width - tw - 2));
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
      const levelLine = (price: number, color: string, width: number, style?: string) => {
        const y = yOf(price);
        if (y === null) return;
        line({ x: lineStart, y }, { x: lineEnd, y }, color, width, dash(style, width));
      };
      // A-034 per-tool fallbacks (TV capture): POC #801922 2px both
      // tools; VAH/VAL grey 1px on both (FRVP #0F0F0F, AVP #000000).
      if (d.profileShowPoc !== false) levelLine(vp.pocPrice, d.profilePocColor ?? "#801922", d.profilePocWidth ?? 2, d.profilePocLineStyle);
      if (d.profileShowVah !== false) levelLine(vp.vaHighPrice, d.profileVahColor ?? (isAvp ? "#000000" : "#0F0F0F"), d.profileVahWidth ?? 1, d.profileVahLineStyle);
      if (d.profileShowVal !== false) levelLine(vp.vaLowPrice, d.profileValColor ?? (isAvp ? "#000000" : "#0F0F0F"), d.profileValWidth ?? 1, d.profileValLineStyle);
      const developingLine = (key: "pocPrice" | "vaHighPrice" | "vaLowPrice", color: string, width: number, style?: string) => {
        let previous: P | null = null;
        for (const point of vp.developing ?? []) {
          const x = info.timeToX(point.time), y = yOf(point[key]);
          if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) { previous = null; continue; }
          if (previous) {
            line(previous, { x, y: previous.y }, color, width, dash(style, width));
            if (previous.y !== y) line({ x, y: previous.y }, { x, y }, color, width, dash(style, width));
          }
          previous = { x, y };
        }
      };
      // A-034: Developing POC / VA fallbacks are now read from the
      // capture (grey/teal 1px on both tools): FRVP Dev POC #0F0F0F
      // 1px, AVP Dev POC #000000 1px, Dev VA #26c6da 1px both.
      if (d.profileShowDevelopingPoc) developingLine("pocPrice", d.profileDevelopingPocColor ?? (isAvp ? "#000000" : "#0F0F0F"), d.profileDevelopingPocWidth ?? 1, d.profileDevelopingPocLineStyle);
      if (d.profileShowDevelopingVa) {
        developingLine("vaHighPrice", d.profileDevelopingVaColor ?? "#26c6da", d.profileDevelopingVaWidth ?? 1, d.profileDevelopingVaLineStyle);
        developingLine("vaLowPrice", d.profileDevelopingVaColor ?? "#26c6da", d.profileDevelopingVaWidth ?? 1, d.profileDevelopingVaLineStyle);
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

function rgba(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i.exec(hex);
  return m ? `rgba(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)}, ${alpha})` : hex;
}
