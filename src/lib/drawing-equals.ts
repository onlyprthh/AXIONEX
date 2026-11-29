import type { DrawingLine } from "../pages/trading/constants.ts";

/**
 * Deep equality for drawings (key order independent).
 *
 * Kept in its own tiny module (not in services/migration.ts) so the
 * chart-drawings hook can use it without pulling the whole migration
 * engine — 679 lines — into the first-load bundle. migration.ts
 * re-exports it for its own merge and its tests.
 */

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

/** Deep equality for drawings (key order independent). */
export function drawingsEqual(a: DrawingLine, b: DrawingLine): boolean {
  return stableStringify(a) === stableStringify(b);
}

/** Compare JSON content as stored by Postgres JSONB, not property insertion order. */
export function jsonContentEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}
export function matchesWrittenContent(value: unknown, hash: string | undefined): boolean {
  if (hash === undefined) return false;
  try { return jsonContentEqual(value, JSON.parse(hash)); } catch { return false; }
}
