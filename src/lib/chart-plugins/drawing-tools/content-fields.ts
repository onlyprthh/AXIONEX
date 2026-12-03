/**
 * Per-drawing CONTENT keys — the literal label strings a user types on a
 * drawing. Content is not style: it must never be carried into a new
 * drawing by a saved default, a template, or "Apply defaults". `text`
 * is the label on lines / shapes / range tools; `fibLevelTexts` are the
 * per-level labels on fib tools (the level SET — ratios, order, colours,
 * styles — stays style and still inherits). Everything else in the
 * schema is style (colours, widths, toggles, font size, alignment, …)
 * and keeps inheriting as before. The "Apply defaults" paths already
 * destructured `text` out ("Defaults never wipe the text content");
 * this makes the same rule hold at the source — the saved-defaults merge
 * in `makeNew` — so a legacy stored default that still carries text
 * (e.g. re-asserted from another browser's localStorage) is harmless.
 *
 * A-039: this lives in its own import-free leaf module on purpose.
 * `drawing-settings-schema.ts` has its own Vite manual chunk, and it
 * imports from chart-plugins (`position-math.ts`); the drawing manager
 * (chart-plugins chunk) needs these helpers too, so defining them in
 * the schema file made the two chunks import each other
 * (CIRCULAR_CHUNK — `build:cloud` failed). Both sides now import this
 * leaf instead, so the edge runs one way only.
 */
export const CONTENT_FIELD_KEYS: ReadonlySet<string> = new Set(["text", "fibLevelTexts"]);

/** A saved style patch with its content keys removed (never mutates). */
export function stripContentFields<T extends Record<string, unknown>>(patch: T): T {
  if (!Object.keys(patch).some((k) => CONTENT_FIELD_KEYS.has(k))) return patch;
  const out = { ...patch };
  for (const k of CONTENT_FIELD_KEYS) delete out[k];
  return out;
}
