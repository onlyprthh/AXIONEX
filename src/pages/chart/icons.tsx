import type { ReactNode, SVGProps } from "react";

/**
 * Drawing-tool glyphs.
 *
 * 98 of these are TradingView's EXACT original SVG path data, rendered as
 * filled originals via OrigGlyph:
 *
 * - TEN (v22, 26 Nov 2026) from the chart's JavaScript bundles — chunk 1617
 *   (`drawingToolsIcons` registry) and chunk 23629 (trash): CrossIcon,
 *   DotIcon, ArrowCursorIcon, DemonstrationIcon, EraserIcon, MagnetIcon,
 *   RulerIcon, ZoomInIcon, SmileIcon and TrashIcon. (EraserIcon keeps its
 *   original 29x31 viewBox; RulerIcon's original has no viewBox, so it
 *   uses 0 0 28 28.)
 *
 * - 88 (v23, 26 Nov 2026) read from the live chart's rendered DOM — every
 *   drawing-tool flyout row and the Cursors flyout — after a Playwright
 *   network capture found the `lineToolsIcons` registry (module 191508) in
 *   bundle `line-tools-icons.d6d6a5fa3ce277ba3d1e.js` (webpack chunk 49766).
 *   59 of the 88 match that chunk's SVG modules byte-for-byte (canonical
 *   comparison); the other 29 (the 28 line tools whose modules that chunk
 *   does not define, plus Magic) were read from the DOM because their SVG
 *   modules live in chunks that never load in this VM's capture. Each
 *   export's comment cites its registry module id where known. The DOM is
 *   the rendered truth: each SVG is the one TradingView itself shows for
 *   that tool's flyout row.
 *
 * The remaining three glyphs are v21 redraws from enlarged live TradingView
 * close-ups (26 Nov 2026): KeepDrawingIcon, LockIcon and EyeIcon — toolbar
 * toggles, not drawing tools in the flyouts. Those are our own redraws. Do
 * not present a redraw as TradingView's actual SVG code.
 *
 * Notes: `id` attributes (design-tool layer names like "Line"/"Path") are
 * stripped from the extracted SVGs — they are never referenced and would
 * duplicate across icons. A root `fill="none"` is preserved by wrapping
 * the content in `<g fill="none">` (Anchored VWAP, Fixed range volume
 * profile, Circle, Comment). Highlighter keeps its original 0 0 25 23
 * viewBox; Gann square fixed has no viewBox in the original, so it uses
 * 0 0 28 28. Magic is genuinely multi-colour (blue wand, orange sparkle)
 * and keeps its original fill colours.
 */

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Glyph({ size = 28, children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      stroke="currentColor"
      strokeWidth={1}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

// ── Extracted TradingView originals (v22) ──────────────────────────────────
// The following glyphs are TradingView's exact SVG path data, extracted from
// the chart's JavaScript bundles (chunk 1617, module `drawingToolsIcons`, and
// chunk 23629 for the trash icon). They are rendered as filled originals
// (fill=currentColor, no stroke), preserving each original's viewBox.

/** Renders an extracted TradingView original SVG (a filled glyph). */
function OrigGlyph({
  size = 28,
  viewBox = "0 0 28 28",
  children,
  ...rest
}: IconProps & { viewBox?: string; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox={viewBox} fill="currentColor" aria-hidden="true" {...rest}>
      {children}
    </svg>
  );
}

// Original TradingView glyph - bundle module 524567 (viewBox 0 0 28 28).
export const CrossIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor"><path d="M18 15h8v-1h-8z"/><path d="M14 18v8h1v-8zM14 3v8h1v-8zM3 15h8v-1h-8z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 307702 (viewBox 0 0 28 28).
export const DotIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <circle fill="currentColor" cx="14" cy="14" r="3"/>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 81052 (viewBox 0 0 28 28).
export const ArrowCursorIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M11.682 16.09l3.504 6.068 1.732-1-3.497-6.057 3.595-2.1L8 7.74v10.512l3.682-2.163zm-.362 1.372L7 20V6l12 7-4.216 2.462 3.5 6.062-3.464 2-3.5-6.062z"/>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 871545 (viewBox 0 0 28 28).
export const DemonstrationIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path d="m11.26 21 3.65-4.78 6.09-.66L10 8zm3.09-5.71-2.33 3.05-.8-8.3 7.02 4.82z"/><path fillRule="evenodd" d="M25 14a11 11 0 1 1-22 0 11 11 0 0 1 22 0m-1 0a10 10 0 1 1-20 0 10 10 0 0 1 20 0"/>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 103585 (viewBox 0 0 29 31).
export const EraserIcon = (p: IconProps) => (
  <OrigGlyph {...p} viewBox="0 0 29 31">
    <g fill="currentColor" fillRule="nonzero"><path d="M15.3 22l8.187-8.187c.394-.394.395-1.028.004-1.418l-4.243-4.243c-.394-.394-1.019-.395-1.407-.006l-11.325 11.325c-.383.383-.383 1.018.007 1.407l1.121 1.121h7.656zm-9.484-.414c-.781-.781-.779-2.049-.007-2.821l11.325-11.325c.777-.777 2.035-.78 2.821.006l4.243 4.243c.781.781.78 2.048-.004 2.832l-8.48 8.48h-8.484l-1.414-1.414z"/><path d="M13.011 22.999h7.999v-1h-7.999zM13.501 11.294l6.717 6.717.707-.707-6.717-6.717z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 264000 (viewBox 0 0 28 28).
export const MagnetIcon = ({ off, ...p }: IconProps & { off?: boolean } = {}) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="evenodd"><path fillRule="nonzero" d="M14 10a2 2 0 0 0-2 2v11H6V12c0-4.416 3.584-8 8-8s8 3.584 8 8v11h-6V12a2 2 0 0 0-2-2zm-3 2a3 3 0 0 1 6 0v10h4V12c0-3.864-3.136-7-7-7s-7 3.136-7 7v10h4V12z"/><path d="M6.5 18h5v1h-5zm10 0h5v1h-5z"/></g>
    {off ? <path d="M5 23 L23 5" stroke="currentColor" strokeWidth={1.5} fill="none" /> : null}
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 351783 (viewBox 0 0 28 28).
export const RulerIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M2 9.75a1.5 1.5 0 0 0-1.5 1.5v5.5a1.5 1.5 0 0 0 1.5 1.5h24a1.5 1.5 0 0 0 1.5-1.5v-5.5a1.5 1.5 0 0 0-1.5-1.5zm0 1h3v2.5h1v-2.5h3.25v3.9h1v-3.9h3.25v2.5h1v-2.5h3.25v3.9h1v-3.9H22v2.5h1v-2.5h3a.5.5 0 0 1 .5.5v5.5a.5.5 0 0 1-.5.5H2a.5.5 0 0 1-.5-.5v-5.5a.5.5 0 0 1 .5-.5z" transform="rotate(-45 14 14)"/>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 551612 (viewBox 0 0 28 28).
export const ZoomInIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path d="M17.646 18.354l4 4 .708-.708-4-4z"/><path d="M12.5 21a8.5 8.5 0 1 1 0-17 8.5 8.5 0 0 1 0 17zm0-1a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15z"/><path d="M9 13h7v-1H9z"/><path d="M13 16V9h-1v7z"/>
  </OrigGlyph>
);

// Original TradingView glyph - bundle module 380859 (viewBox 0 0 28 28).

// Original TradingView glyph - bundle module 558979 (viewBox 0 0 28 28).
export const TrashIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M18 7h5v1h-2.01l-1.33 14.64a1.5 1.5 0 0 1-1.5 1.36H9.84a1.5 1.5 0 0 1-1.49-1.36L7.01 8H5V7h5V6c0-1.1.9-2 2-2h4a2 2 0 0 1 2 2v1Zm-6-2a1 1 0 0 0-1 1v1h6V6a1 1 0 0 0-1-1h-4ZM8.02 8l1.32 14.54a.5.5 0 0 0 .5.46h8.33a.5.5 0 0 0 .5-.46L19.99 8H8.02Z"/>
  </OrigGlyph>
);

/** Small solid dot. */
const D = ({ cx, cy, r = 1.3 }: { cx: number; cy: number; r?: number }) => (
  <circle cx={cx} cy={cy} r={r} fill="currentColor" stroke="none" />
);

// ── Cursors ────────────────────────────────────────────────────────────────

// Original TradingView glyph — read from the live Cursors flyout DOM (v23, 26 Nov 2026). Genuinely multi-colour: blue wand, orange sparkle.
export const MagicIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="#BBD9FB" d="M19.18 8.06 5.24 21.76a2.38 2.38 0 1 0 3.63 3.05L19.95 8.7l-.77-.64Z"/><path fill="#FFB74D" d="M23.25 2.55a1 1 0 0 1 1.42 1.18l-.72 2.3a1 1 0 0 0 .25 1l1.7 1.69a1 1 0 0 1-.68 1.71l-2.4.03a1 1 0 0 0-.89.55l-1.07 2.15a1 1 0 0 1-1.84-.13l-.77-2.28a1 1 0 0 0-.8-.67l-2.37-.36a1 1 0 0 1-.45-1.79l1.93-1.43a1 1 0 0 0 .4-.96l-.4-2.37a1 1 0 0 1 1.56-.98l1.96 1.39a1 1 0 0 0 1.04.07l2.13-1.1Z"/><path fill="#131722" fillRule="evenodd" d="M23.71 3.43 23 5.73a2 2 0 0 0 .5 2.02l1.72 1.68-2.4.03a2 2 0 0 0-1.77 1.1l-1.08 2.15-.76-2.28a2 2 0 0 0-1.6-1.34l-2.37-.36 1.93-1.43a2 2 0 0 0 .78-1.93L17.54 3l1.96 1.4a2 2 0 0 0 2.08.14l2.13-1.1Zm-.46-.88a1 1 0 0 1 1.42 1.18l-.72 2.3a1 1 0 0 0 .25 1l1.7 1.69a1 1 0 0 1-.68 1.71l-2.4.03a1 1 0 0 0-.89.55l-1.07 2.15a1 1 0 0 1-1.84-.13l-.48-1.41-9.26 13.47A2.88 2.88 0 1 1 4.9 21.4L16.55 9.95l-1.47-.23a1 1 0 0 1-.45-1.79l1.93-1.43a1 1 0 0 0 .4-.96l-.4-2.37a1 1 0 0 1 1.56-.98l1.96 1.39a1 1 0 0 0 1.04.07l2.13-1.1Zm-5.5 7.62L5.58 22.12a1.88 1.88 0 1 0 2.87 2.4l9.65-14.04a1 1 0 0 0-.37-.3Z"/>
  </OrigGlyph>
);

// ── Trend tools ────────────────────────────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineToolTrendLine (module 176773, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const TrendLineIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.354 21.354l14-14-.707-.707-14 14z"/><path d="M22.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// ── Gann and Fibonacci tools ───────────────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineToolFibRetracement (module 652244, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M3 5h22v-1h-22z"/><path d="M3 17h22v-1h-22z"/><path d="M3 11h19.5v-1h-19.5z"/><path d="M5.5 23h19.5v-1h-19.5z"/><path d="M3.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM24.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// ── Patterns ───────────────────────────────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineTool5PointsPattern (module 323404, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolCypherPattern (module 945347); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolHeadAndShoulders (module 391725); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolABCD (module 35367); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolTrianglePattern (module 42206, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolThreeDrivers (module 566046, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolElliottImpulse (module 570371); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolElliottCorrection (module 92954); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolElliottTriangle (module 422351, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolElliottDoubleCombo (module 811250, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolElliottTripleCombo (module 485917); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolCircleLines (module 895220, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolTimeCycles (module 279680); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolSineLine (module 461399, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// ── Forecasting and measurement tools ──────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineToolRiskRewardLong (module 283087, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const LongPositionIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M5.5 20c1.2 0 2.22.86 2.45 2H25v1H7.95a2.5 2.5 0 1 1-2.45-3m0 1a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3M25 18H5v-1h20zm-11-4h3v1h-4V9h1zM5.5 4c1.2 0 2.22.86 2.45 2H25v1H7.95A2.5 2.5 0 1 1 5.5 4m0 1a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolRiskRewardShort (module 444137); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const ShortPositionIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M5.5 20c1.2 0 2.22.86 2.45 2H25v1H7.95a2.5 2.5 0 1 1-2.45-3m0 1a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3m9.52-7q.53 0 .93.2l.2.1q.27.17.46.43l.06.1q.2.3.25.73v.02h-.82v-.01a1 1 0 0 0-.36-.55 1.2 1.2 0 0 0-.73-.2q-.22 0-.4.06l-.12.04a1 1 0 0 0-.36.3 1 1 0 0 0-.13.43v.01q0 .2.09.34t.26.25q.19.1.48.2l.76.21q.71.2 1.06.57l.08.1q.27.36.27.9v.02q0 .45-.2.81l-.07.1a2 2 0 0 1-.72.62q-.45.22-1.02.22-.42 0-.77-.1l-.22-.1a2 2 0 0 1-.7-.55 2 2 0 0 1-.3-.84v-.02h.86v.01q.1.36.39.57t.76.22q.34 0 .59-.11a1 1 0 0 0 .4-.31l.06-.1q.09-.17.08-.36a1 1 0 0 0-.1-.38l-.1-.1a1.5 1.5 0 0 0-.65-.34l-.78-.21q-.46-.13-.77-.34-.3-.21-.45-.51-.14-.3-.14-.73 0-.5.24-.88l.06-.09q.24-.32.61-.5.43-.23.96-.23M25 12H5v-1h20zM5.5 4c1.2 0 2.22.86 2.45 2H25v1H7.95A2.5 2.5 0 1 1 5.5 4m0 1a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolPrediction (module 688192); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolBarsPattern (module 72744); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolGhostFeed (module 191073, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolProjection (module 360112, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolAnchoredVWAP (module 93906, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolVbPFixed (module 530910, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FixedRangeVolumeProfileIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="none"><path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M5 21.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM3.5 24a2.5 2.5 0 0 0 .5-4.95V3H3v16.05A2.5 2.5 0 0 0 3.5 24zM25 5.5a1.5 1.5 0 1 0-3 0 1.5 1.5 0 0 0 3 0zM23.5 3a2.5 2.5 0 0 1 .5 4.95V24h-1V7.95A2.5 2.5 0 0 1 23.5 3z"/><path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M9 7H4v2h5V7zM3 6v4h7V6H3z"/><path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M12 10H4v2h8v-2zM3 9v4h10V9H3z"/><path fill="currentColor" fillRule="evenodd" clipRule="evenodd" d="M7 13H4v2h3v-2zm-4-1v4h5v-4H3z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolAnchoredVolumeProfile (module 278442, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const AnchoredVolumeProfileIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" fillRule="evenodd" d="M24 3h-1v4h-6v3h-5v3H8.95a2.5 2.5 0 1 0 0 1H15v3h5v3h3v4h1V3Zm-6 7h5V8h-5v2Zm-1 1h-4v2h10v-2h-6Zm4 5h-5v-2h7v2h-2Zm0 3v-2h2v2h-2ZM6.5 15a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolPriceRange (module 699678); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const PriceRangeIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor"><path fillRule="nonzero" d="M4 5h16.5v-1h-16.5zM25 24h-16.5v1h16.5z"/><path fillRule="nonzero" d="M6.5 26c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 6c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/><path fillRule="nonzero" d="M14 9v14h1v-14z"/><path d="M14.5 6l2.5 3h-5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolDateRange (module 741003); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const DateRangeIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor"><path fillRule="nonzero" d="M20 14h-14v1h14z"/><path d="M20 17v-5l3 2.5z"/><path fillRule="nonzero" d="M24 8.5v16.5h1v-16.5zM4 4v16.5h1v-16.5z"/><path fillRule="nonzero" d="M4.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM24.5 8c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolDateAndPriceRange (module 939695, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const DateAndPriceRangeIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor"><path fillRule="nonzero" d="M6.5 23v1h17.5v-17.5h-1v16.5z"/><path fillRule="nonzero" d="M21.5 5v-1h-17.5v17.5h1v-16.5z"/><path fillRule="nonzero" d="M4.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM23.5 6c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/><path fillRule="nonzero" d="M13 9v13h1v-13z"/><path d="M13.5 6l2.5 3h-5z"/><path fillRule="nonzero" d="M19 14h-13v1h13z"/><path d="M19 17v-5l3 2.5z"/></g>
  </OrigGlyph>
);

// ── Geometric shapes ───────────────────────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineToolBrush (module 320161, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolHighlighter (module 607308, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolArrowMarker (module 222593, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolArrow (module 575409, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const ArrowIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor"><path fillRule="nonzero" d="M7.354 21.354l14-14-.707-.707-14 14z"/><path d="M21 7l-8 3 5 5z"/><path fillRule="nonzero" d="M22.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolArrowMarkUp (module 645354, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolArrowMarkDown (module 355173, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolRectangle (module 435052, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const RectangleIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.5 6h13v-1h-13z"/><path d="M7.5 23h13v-1h-13z"/><path d="M5 7.5v13h1v-13z"/><path d="M22 7.5v13h1v-13z"/><path d="M5.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolPath (module 672898, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const PathIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M11 10.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm4 7a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0zm11-8.8V13h1V7h-6v1h4.3l-7.42 7.41a2.49 2.49 0 0 0-2.76 0l-3.53-3.53a2.5 2.5 0 1 0-4.17 0L1 18.29l.7.71 6.42-6.41a2.49 2.49 0 0 0 2.76 0l3.53 3.53a2.5 2.5 0 1 0 4.17 0z"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolEllipse (module 288721); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolPolyline (module 542239); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolTriangle (module 567695, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolArc (module 669993); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolBezierQuadro (module 246884); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const CurveIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M6.256 20.652c.548-3.024 1.607-5.962 3.329-8.312l-.807-.591c-1.825 2.493-2.933 5.565-3.506 8.725l.984.178z"/><path d="M12.243 9.657c2.365-1.764 5.345-2.846 8.416-3.402l-.178-.984c-3.21.581-6.326 1.712-8.836 3.584l.598.802z"/><path d="M10.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// ── Annotation tools ───────────────────────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineToolText (module 303338, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolTextNote (module 626059, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolPriceNote (module 238599, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolNote (module 622727, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolTable (module 836829); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.

// Original TradingView glyph — lineToolsIcons LineToolCallout (module 628401, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolComment (module 441322, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolPriceLabel (module 450887, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolSignpost (module 431162, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolFlagMark (module 656349, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Original TradingView glyph — lineToolsIcons LineToolImage (module 545446, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).

// Post and Idea exist in TradingView's Content section but have no tool in
// this app yet; the glyphs are here so the set is complete.
// Original TradingView glyph — lineToolsIcons LineToolTweet (module 477366); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const PostIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fillRule="evenodd" d="m22.3 22 .7 1h-5.35l-4.95-7.04L6.54 23H5.2l6.9-7.88L5.71 6 5 5h5.35l4.73 6.73L20.96 5h1.33l-6.62 7.57L22.3 22Zm-8.92-6.82-.6-.84L6.94 6h2.9l11.24 16h-2.9l-4.79-6.82Z"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolIdea (module 294182, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const IdeaIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M9.5 21H9h.5zm8 0H17h.5zm-6-10H11v1h.5v-1zm4 1h.5v-1h-.5v1zm-6 7.5h.5-.5zm8 0h.5-.5zm.29-1.59A7.97 7.97 0 0 0 21 11.5h-1a6.97 6.97 0 0 1-2.79 5.59l.58.82zM21 11.5A7.5 7.5 0 0 0 13.5 4v1a6.5 6.5 0 0 1 6.5 6.5h1zM13.5 4A7.5 7.5 0 0 0 6 11.5h1A6.5 6.5 0 0 1 13.5 5V4zM6 11.5a7.98 7.98 0 0 0 3.21 6.41l.57-.82A6.98 6.98 0 0 1 7 11.5H6zM9 21a1 1 0 0 0 1 1v-1H9zm8 1a1 1 0 0 0 1-1h-1v1zm-6-.5V23h1v-1.5h-1zm0 1.5a1 1 0 0 0 1 1v-1h-1zm1 1h3v-1h-3v1zm3 0a1 1 0 0 0 1-1h-1v1zm1-1v-1.5h-1V23h1zm-3-11.5v6h1v-6h-1zm-4 6v2h1v-2H9zm0 2V21h1v-1.5H9zm9 1.5v-1.5h-1V21h1zm0-1.5v-2h-1v2h1zM9.5 18h4v-1h-4v1zm4 0h4v-1h-4v1zm-2-6h2v-1h-2v1zm2 0h2v-1h-2v1zM10 22h1.5v-1H10v1zm1.5 0h4v-1h-4v1zm4 0H17v-1h-1.5v1z"/>
  </OrigGlyph>
);

// ── Toolbar-only glyphs ────────────────────────────────────────────────────

export const MeasureIcon = RulerIcon;

export const KeepDrawingIcon = (p: IconProps) => (
  <Glyph {...p}>
    <path d="M6 22 L15 13 L18 16 L9 24 Z" />
    <path d="M15 13 L20 8 L22 10 L18 16 Z" fill="currentColor" stroke="none" />
    <path d="M21 19 V24 M18.5 21.5 H23.5" />
  </Glyph>
);

export const LockIcon = ({ open, ...p }: IconProps & { open?: boolean }) => (
  <Glyph {...p}>
    <rect x="8" y="12" width="12" height="10" rx="1" />
    {open ? <path d="M10 12 V9 A4 4 0 0 1 18 9" /> : <path d="M10 12 V9 A4 4 0 0 1 18 9 V12" />}
    <D cx={14} cy={17} r={1.3} />
  </Glyph>
);

export const EyeIcon = ({ off, ...p }: IconProps & { off?: boolean }) => (
  <Glyph {...p}>
    <path d="M3 14 C7 8, 21 8, 25 14 C21 20, 7 20, 3 14 Z" />
    <circle cx="14" cy="14" r="2.5" />
    {off ? <path d="M5 23 L23 5" /> : null}
  </Glyph>
);

