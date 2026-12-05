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

// Original TradingView glyph — lineToolsIcons LineToolRay (module 995421, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const RayIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M8.354 20.354l5-5-.707-.707-5 5z"/><path d="M16.354 12.354l8-8-.707-.707-8 8z"/><path d="M14.5 15c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM6.5 23c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolInfoLine (module 788805, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const InfoLineIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero" clipRule="evenodd"><path d="M22.4989 4C21.6705 4 20.9989 4.67157 20.9989 5.5C20.9989 5.91456 21.1664 6.28904 21.4387 6.56106C21.7106 6.83282 22.0848 7 22.4989 7C23.3274 7 23.9989 6.32843 23.9989 5.5C23.9989 4.67157 23.3274 4 22.4989 4ZM19.9989 5.5C19.9989 4.11929 21.1182 3 22.4989 3C23.8796 3 24.9989 4.11929 24.9989 5.5C24.9989 6.88071 23.8796 8 22.4989 8C21.9899 8 21.5159 7.8475 21.1209 7.58617L7.58575 21.1214C7.84733 21.5165 8 21.9907 8 22.5C8 23.8807 6.88071 25 5.5 25C4.11929 25 3 23.8807 3 22.5C3 21.1193 4.11929 20 5.5 20C6.00932 20 6.48351 20.1527 6.87864 20.4143L20.4136 6.87929C20.1518 6.48403 19.9989 6.0096 19.9989 5.5ZM5.5 21C4.67157 21 4 21.6716 4 22.5C4 23.3284 4.67157 24 5.5 24C6.32843 24 7 23.3284 7 22.5C7 22.0856 6.83265 21.7113 6.56066 21.4393C6.28867 21.1673 5.91435 21 5.5 21Z"/><path d="M16 19.5C16 18.1193 17.1193 17 18.5 17H23.5C24.8807 17 26 18.1193 26 19.5V22.5C26 23.8807 24.8807 25 23.5 25H18.5C17.1193 25 16 23.8807 16 22.5V19.5ZM18.5 18C17.6716 18 17 18.6716 17 19.5V22.5C17 23.3284 17.6716 24 18.5 24H23.5C24.3284 24 25 23.3284 25 22.5V19.5C25 18.6716 24.3284 18 23.5 18H18.5Z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolExtended (module 645872, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const ExtendedLineIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M4.354 25.354l5-5-.707-.707-5 5z"/><path d="M12.354 17.354l5-5-.707-.707-5 5z"/><path d="M20.354 9.354l5-5-.707-.707-5 5z"/><path d="M18.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM10.5 20c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolTrendAngle (module 602714, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const TrendAngleIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M15.5 22.5c0-2.697-1.073-5.225-2.947-7.089l-.705.709c1.687 1.679 2.652 3.952 2.652 6.38h1z"/><path d="M7.354 21.354l14-14-.707-.707-14 14z"/><path d="M7.5 23h16.5v-1h-16.5z"/><path d="M22.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolHorzLine (module 268570, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const HorizontalLineIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M4 15h8.5v-1h-8.5zM16.5 15h8.5v-1h-8.5z"/><path d="M14.5 16c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolHorzRay (module 462424); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const HorizontalRayIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M8.5 15h16.5v-1h-16.5z"/><path d="M6.5 16c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolVertLine (module 754144, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const VerticalLineIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M15 12.5v-8.5h-1v8.5zM14 16.5v8.5h1v-8.5z"/><path d="M14.5 16c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolCrossLine (module 668256, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const CrosslineIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M4 15h8.5v-1h-8.5zM16.5 15h8.5v-1h-8.5z"/><path d="M15 12v-8.5h-1v8.5zM14 16.5v8.5h1v-8.5z"/><path d="M14.5 16c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolParallelChannel (module 593068, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const ParallelChannelIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M8.354 18.354l10-10-.707-.707-10 10zM12.354 25.354l5-5-.707-.707-5 5z"/><path d="M20.354 17.354l5-5-.707-.707-5 5z"/><path d="M19.5 8c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM6.5 21c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM18.5 20c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolRegressionTrend (module 939419, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const RegressionTrendIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.551 17.98l13.284-7.033-.468-.884-13.284 7.033z"/><path d="M6 11.801l16-8.471v4.17h1v-5.83l-18 9.529v5.301h1z"/><path d="M6 24.67v-4.17h-1v5.83l18-9.529v-5.301h-1v4.699z"/><path d="M5.5 20c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 11c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFlatBottom (module 899212, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FlatTopBottomIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.5 23h13v-1h-13z"/><path d="M7.55 13.088l13.29-6.254-.426-.905-13.29 6.254z"/><path d="M5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 15c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolDisjointAngle (module 635605, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const DisjointChannelIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M20.534 4.664l-13.318 4.701.333.943 13.318-4.701zM20.802 22.371l-13.285-4.689-.333.943 13.285 4.689z"/><path d="M5.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 6c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 19c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolPitchfork (module 11287, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const PitchforkIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.275 21.432l12.579-12.579-.707-.707-12.579 12.579z"/><path d="M6.69 13.397l7.913 7.913.707-.707-7.913-7.913zM7.149 10.558l7.058-7.058-.707-.707-7.058 7.058z"/><path d="M18.149 21.558l7.058-7.058-.707-.707-7.058 7.058z"/><path d="M5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 13c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM16.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolSchiffPitchfork2 (module 578121, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const SchiffPitchforkIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M10.275 20.432l11.579-11.579-.707-.707-11.579 11.579z"/><path d="M8.336 13.043l8.621 8.621.707-.707-8.621-8.621zM9.149 10.558l7.058-7.058-.707-.707-7.058 7.058z"/><path d="M20.149 21.558l7.058-7.058-.707-.707-7.058 7.058z"/><path d="M6.5 23h10v-1h-10z"/><path d="M4.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM7.5 13c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM18.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolSchiffPitchfork (module 308065); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const ModifiedSchiffPitchforkIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.854 22.854l14-14-.707-.707-14 14z"/><path d="M8.336 13.043l8.621 8.621.707-.707-8.621-8.621zM9.149 10.558l7.058-7.058-.707-.707-7.058 7.058z"/><path d="M20.149 21.558l7.058-7.058-.707-.707-7.058 7.058z"/><path d="M5.5 23h11v-1h-11z"/><path d="M7.5 13c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM18.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM3.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolInsidePitchfork (module 29438); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const InsidePitchforkIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M6.5 23h12v-1h-12z"/><path d="M21.596 20.715l3.091-9.66-.952-.305-3.091 9.66z"/><path d="M8.413 22.664l1.95-6.094-.952-.305-1.95 6.094z"/><path d="M11.602 12.695l3.085-9.641-.952-.305-3.085 9.641z"/><path d="M11.783 16.167l6.817 5.454.625-.781-6.817-5.454z"/><path d="M15.976 18.652l3.711-11.598-.952-.305-3.711 11.598z"/><path d="M4.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM10.5 16c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM20.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// ── Gann and Fibonacci tools ───────────────────────────────────────────────

// Original TradingView glyph — lineToolsIcons LineToolFibRetracement (module 652244, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M3 5h22v-1h-22z"/><path d="M3 17h22v-1h-22z"/><path d="M3 11h19.5v-1h-19.5z"/><path d="M5.5 23h19.5v-1h-19.5z"/><path d="M3.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM24.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolTrendBasedFibExtension (module 496250, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibExtensionIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M4 25h22v-1h-22z"/><path d="M4 21h22v-1h-22z"/><path d="M6.5 17h19.5v-1h-19.5z"/><path d="M5 14.5v-3h-1v3zM6.617 9.275l10.158-3.628-.336-.942-10.158 3.628z"/><path d="M18.5 6c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM4.5 11c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM4.5 18c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibChannel (module 902392, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibChannelIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.463 12.026l13.537-7.167-.468-.884-13.537 7.167z"/><path d="M22.708 16.824l-17.884 9.468.468.884 17.884-9.468z"/><path d="M22.708 9.824l-15.839 8.386.468.884 15.839-8.386z"/><path d="M5.5 14c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 21c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM22.5 5c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibTimeZone (module 11668, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibTimeZoneIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" fillRule="evenodd" d="M19 4v21h1V4h-1Zm5 0v21h1V4h-1ZM6 12.95V25H5V12.95a2.5 2.5 0 0 1 0-4.9V4h1v4.05a2.5 2.5 0 0 1 1.67 3.7L8.7 12.8 8 13.5l-1-1c-.3.22-.63.38-1 .45ZM5.5 9a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3ZM13 19.5a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0Zm1 5.5v-3.05A2.5 2.5 0 0 1 12.5 18l-1-1 .7-.7 1.05 1.03c.23-.13.48-.23.75-.28V4h1v13.05a2.5 2.5 0 0 1 0 4.9V25h-1ZM8.97 14.47l1.56 1.56.7-.71-1.55-1.55-.7.7Z"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibSpeedResistanceFan (module 144726); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const FibSpeedFanIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M4 2v19.5h1v-19.5zM15.5 10h-11v1h11zM17 12.5v11h1v-11zM6.29 22.417l10.162-10.162-.707-.707-10.162 10.162z"/><path d="M19.264 9.443l6.589-6.589-.707-.707-6.589 6.589z"/><path d="M6.577 23.381l19.071-5.903-.296-.955-19.071 5.903z"/><path d="M5.573 21.724l5.905-19.076-.955-.296-5.905 19.076z"/><path d="M6.5 24h19.5v-1h-19.5z"/><path d="M4.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM17.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolTrendBasedFibTime (module 760200); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const FibTimeIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M20 2v22h1v-22z"/><path d="M24 2v22h1v-22z"/><path d="M4.673 11.471l3.69 10.333.942-.336-3.69-10.333z"/><path d="M17 21.535v-19.535h-1v19.535z"/><path d="M11.5 24h3v-1h-3z"/><path d="M4.5 11c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM9.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM16.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibCircles (module 27534); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const FibCirclesIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M23.868 7.825c2.791 3.916 2.918 9.33-.065 13.435-3.733 5.138-10.925 6.277-16.063 2.544l.721-.714c4.682 3.294 11.157 2.229 14.534-2.418 2.641-3.635 2.657-8.502.153-12.133l.721-.714z"/><path d="M8.477 5.899c3.584-2.509 8.298-2.514 11.865-.127l.718-.721c-3.845-2.669-9.099-2.813-13.157.028-5.203 3.643-6.467 10.814-2.824 16.016l.718-.721c-3.201-4.737-2.022-11.185 2.68-14.476z"/><path d="M14.5 22c4.142 0 7.5-3.358 7.5-7.5 0-4.142-3.358-7.5-7.5-7.5-4.142 0-7.5 3.358-7.5 7.5 0 4.142 3.358 7.5 7.5 7.5zm0 1c-4.694 0-8.5-3.806-8.5-8.5s3.806-8.5 8.5-8.5 8.5 3.806 8.5 8.5-3.806 8.5-8.5 8.5z"/><path d="M14.5 19c2.485 0 4.5-2.015 4.5-4.5s-2.015-4.5-4.5-4.5-4.5 2.015-4.5 4.5 2.015 4.5 4.5 4.5zm0 1c-3.038 0-5.5-2.462-5.5-5.5s2.462-5.5 5.5-5.5 5.5 2.462 5.5 5.5-2.462 5.5-5.5 5.5z"/><path d="M22.5 8c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM6.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibSpiral (module 936140, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibSpiralIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M4.395 10.18c3.432-4.412 10.065-4.998 13.675-.973l.745-.668c-4.044-4.509-11.409-3.858-15.209 1.027l.789.614z"/><path d="M19.991 12.494c.877 2.718.231 5.487-1.897 7.543-2.646 2.556-6.752 2.83-9.188.477-1.992-1.924-2.027-5.38-.059-7.281 1.582-1.528 3.78-1.587 5.305-.115 1.024.99 1.386 2.424.876 3.491l.902.431c.709-1.482.232-3.37-1.084-4.641-1.921-1.855-4.734-1.78-6.695.115-2.378 2.297-2.337 6.405.059 8.719 2.846 2.749 7.563 2.435 10.577-.477 2.407-2.325 3.147-5.493 2.154-8.569l-.952.307z"/><path d="M21.01 9.697l3.197-3.197-.707-.707-3.197 3.197z"/><path d="M14.989 15.719l3.674-3.674-.707-.707-3.674 3.674z"/><path d="M13.5 18c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM19.5 12c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibSpeedResistanceArcs (module 868448, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const FibArcsIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M8 9.5c0 3.038 2.462 5.5 5.5 5.5s5.5-2.462 5.5-5.5v-.5h-1v.5c0 2.485-2.015 4.5-4.5 4.5s-4.5-2.015-4.5-4.5v-.5h-1v.5z"/><path d="M0 9.5c0 7.456 6.044 13.5 13.5 13.5s13.5-6.044 13.5-13.5v-.5h-1v.5c0 6.904-5.596 12.5-12.5 12.5s-12.5-5.596-12.5-12.5v-.5h-1v.5z"/><path d="M4 9.5c0 4.259 2.828 7.964 6.86 9.128l.48.139.277-.961-.48-.139c-3.607-1.041-6.137-4.356-6.137-8.167v-.5h-1v.5z"/><path d="M16.141 18.628c4.032-1.165 6.859-4.869 6.859-9.128v-.5h-1v.5c0 3.811-2.53 7.125-6.136 8.167l-.48.139.278.961.48-.139z"/><path d="M13.5 20c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM13.5 11c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolFibWedge (module 29961); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const FibWedgeIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M21.5 23h-14v1h14zM5 7.5v14h1v-14z"/><path d="M12 23c0-3.314-2.686-6-6-6h-.5v1h.5c2.761 0 5 2.239 5 5v.5h1v-.5z"/><path d="M20 23c0-7.732-6.268-14-14-14h-.5v1h.5c7.18 0 13 5.82 13 13v.5h1v-.5z"/><path d="M16 23c0-5.523-4.477-10-10-10h-.5v1h.5c4.971 0 9 4.029 9 9v.5h1v-.5z"/><path d="M5.5 7c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM23.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM5.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolPitchfan (module 416802); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const PitchfanIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M20.349 20.654l4.489-.711-.156-.988-4.489.711z"/><path d="M7.254 22.728l9.627-1.525-.156-.988-9.627 1.525z"/><path d="M7.284 22.118l15.669-8.331-.469-.883-15.669 8.331z"/><path d="M6.732 21.248l8.364-15.731-.883-.469-8.364 15.731z"/><path d="M17.465 18.758l-8.188-8.188-.707.707 8.188 8.188z"/><path d="M6.273 20.818l1.499-9.467-.988-.156-1.499 9.467z"/><path d="M8.329 7.834l.715-4.516-.988-.156-.715 4.516z"/><path d="M7.354 21.354l17-17-.707-.707-17 17z"/><path d="M5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM7.5 11c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM18.5 22c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolGannSquare (module 966899, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const GannBoxIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M3.5 11h21v-1h-21z"/><path d="M3.5 18h21v-1h-21z"/><path d="M10 3.5v21h1v-21z"/><path d="M17 3.5v21h1v-21z"/><path d="M22.5 4v-1h-19.5v19.5h1v-18.5z"/><path d="M24 24h-18.507v1h19.507v-19.5h-1z"/><path d="M3.5 26c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM24.5 5c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolGannFixed (module 912198, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const GannSquareFixedIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="none" stroke="currentColor" transform="translate(1 3)"><path d="M4.5 21.5h19V.5h-21v19m0-5h5m4 0h12M3 7.5h20M16.5 1v20"/><path d="M9.5.5v12m0 4v5m-5.6-1.4l4.2-4.2M11 13L23 1M4.4 21l19.1-6M3.1 19.6L9 .5m14.5 21a21 21 0 0 0-21-21"/><circle cx="2.5" cy="21.5" r="2"/><circle cx="9.5" cy="14.5" r="2"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolGannComplex (module 846173); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const GannSquareIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M22.5 4v-1h-19.5v19.5h1v-18.5z"/><path d="M5.493 24v1h19.507v-19.5h-1v18.5z"/><path d="M5.275 23.432l18.213-18.213-.707-.707-18.213 18.213z"/><path d="M5.568 24.383l19.079-5.906-.296-.955-19.079 5.906z"/><path d="M4.587 22.68l5.891-19.032-.955-.296-5.891 19.032z"/><path d="M3.5 11h21v-1h-21z"/><path d="M3.5 18h21v-1h-21z"/><path d="M10 3.5v21h1v-21z"/><path d="M17 3.5v21h1v-21z"/><path d="M23.975 23.475l1.025 1.025c0-11.874-9.626-21.5-21.5-21.5l1.025 1.025c10.506.517 18.932 8.944 19.45 19.45z"/><path d="M3.5 26c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM24.5 5c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolGannFan (module 874799, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const GannFanIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M7.354 21.354l7.097-7.097-.707-.707-7.097 7.097z"/><path d="M17.249 11.458l7.105-7.105-.707-.707-7.105 7.105z"/><path d="M7.542 22.683l17.296-2.739-.156-.988-17.296 2.739z"/><path d="M7.538 22.062l15.708-7.661-.438-.899-15.708 7.661z"/><path d="M6.802 20.97l7.695-15.777-.899-.438-7.695 15.777z"/><path d="M6.285 20.741l2.76-17.423-.988-.156-2.76 17.423z"/><path d="M5.5 24c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM15.5 14c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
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

// Original TradingView glyph — lineToolsIcons LineToolRotatedRectangle (module 134426); SVG read from the live flyout DOM (v23, 26 Nov 2026) — its module is not defined in chunk 49766.
export const RotatedRectangleIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M14.743 3.55l-4.208 4.208.707.707 4.208-4.208zM7.71 10.583l-4.187 4.187.707.707 4.187-4.187zM3.536 18.244l6.171 6.171.707-.707-6.171-6.171zM13.232 24.475l4.22-4.22-.707-.707-4.22 4.22zM20.214 17.494l4.217-4.217-.707-.707-4.217 4.217zM24.423 9.716l-6.218-6.218-.707.707 6.218 6.218z"/><path d="M2.5 18c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM9.5 11c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM16.5 4c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM11.5 27c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM18.5 20c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM25.5 13c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolPath (module 672898, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const PathIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <path fill="currentColor" d="M11 10.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zm4 7a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0zm11-8.8V13h1V7h-6v1h4.3l-7.42 7.41a2.49 2.49 0 0 0-2.76 0l-3.53-3.53a2.5 2.5 0 1 0-4.17 0L1 18.29l.7.71 6.42-6.41a2.49 2.49 0 0 0 2.76 0l3.53 3.53a2.5 2.5 0 1 0 4.17 0z"/>
  </OrigGlyph>
);

// Original TradingView glyph — lineToolsIcons LineToolCircle (module 111603, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const CircleIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="none"><path stroke="currentColor" d="M16 14a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z"/><path fill="currentColor" fillRule="evenodd" d="M4.5 14a9.5 9.5 0 0 1 18.7-2.37 2.5 2.5 0 0 0 0 4.74A9.5 9.5 0 0 1 4.5 14Zm19.7 2.5a10.5 10.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5ZM22.5 14a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0Z"/></g>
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

// Original TradingView glyph — lineToolsIcons LineToolBezierCubic (module 264890, chunk 49766), confirmed identical in the live DOM (v23, 26 Nov 2026).
export const DoubleCurveIcon = (p: IconProps) => (
  <OrigGlyph {...p}>
    <g fill="currentColor" fillRule="nonzero"><path d="M17.605 19.584c.295-2.304-.584-3.586-3.274-5.959-2.462-2.172-3.191-3.241-2.94-5.111l-.991-.133c-.312 2.322.567 3.61 3.269 5.994 2.452 2.163 3.181 3.227 2.943 5.083l.992.127z"/><path d="M6.053 24.868c3.772 1.644 7.307 1.643 9.712-1.249l-.769-.64c-2.045 2.458-5.133 2.459-8.544.972l-.4.917z"/><path d="M12.949 5.087c2.044-2.525 5.157-2.54 8.602-1.036l.4-.917c-3.81-1.663-7.376-1.646-9.779 1.324l.777.629z"/><path d="M4.5 25c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM16.5 23c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM11.5 8c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5zM23.5 6c.828 0 1.5-.672 1.5-1.5s-.672-1.5-1.5-1.5-1.5.672-1.5 1.5.672 1.5 1.5 1.5zm0 1c-1.381 0-2.5-1.119-2.5-2.5s1.119-2.5 2.5-2.5 2.5 1.119 2.5 2.5-1.119 2.5-2.5 2.5z"/></g>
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

