#!/usr/bin/env node
/**
 * check-hardcoded-colours.mjs — Feel Pass colour audit.
 *
 * Greps src/ (TS/TSX/CSS, excluding tests) for hex / rgb() / rgba() / hsl()
 * colour literals OUTSIDE the documented exclusions below. A violation is a
 * colour literal in a live UI / chart path that should be a semantic token
 * (var(--…)) or a token-resolver read instead.
 *
 * Documented exclusions (colour literals are DATA here, not styling):
 * - src/styles/tokens.css — the central token file; it is the one place
 *   literals are allowed to live.
 * - src/lib/theme-tokens.ts — the resolver's fallback snapshot, which must
 *   equal the token values so tests / no-CSS environments keep working.
 * - src/pages/chart/ColorPicker.tsx + src/pages/chart/colors.ts — the colour
 *   picker's palette data and its parse/format helpers (user-chosen values).
 * - src/pages/trading/drawing-settings-schema.ts + src/hooks/useChartPreferences.ts
 *   — user-saved drawing / chart defaults (server-synced preset data).
 * - src/lib/chart-plugins/** — canvas plugin + drawing-tool factory
 *   defaults (per-tool saved-style data, like drawing-settings-schema).
 * - src/pages/trading/constants.ts (CHART_COLORS fallback snapshot),
 *   src/lib/indicators.ts (registry fallback colours),
 *   src/pages/trading/useIndicators.ts — canvas series defaults that the
 *   token resolver reads at runtime; their literals are the fallbacks.
 * - src/__tests__/**, *.test.* — fixtures, not shipped UI.
 * - src/vendor/**, src/styles/app.css — vendored / minified upstream CSS.
 *
 * Usage: node scripts/check-hardcoded-colours.mjs [--json]
 * Exit 0 when no live-path violations remain; exit 1 otherwise.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const SRC = join(ROOT, "src");

const EXCLUDED_FILES = new Set([
  "styles/tokens.css",
  "lib/theme-tokens.ts",
  "pages/chart/ColorPicker.tsx",
  "pages/chart/colors.ts",
  "pages/trading/drawing-settings-schema.ts",
  "hooks/useChartPreferences.ts",
  "pages/trading/constants.ts",
  "lib/indicators.ts",
  "pages/trading/useIndicators.ts",
]);

const EXCLUDED_DIRS = ["__tests__", "vendor", "chart-plugins"];
const EXCLUDED_SUFFIXES = [".test.ts", ".test.tsx"];

const PATTERN = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g;

function isExcluded(rel) {
  if (EXCLUDED_FILES.has(rel)) return true;
  if (EXCLUDED_DIRS.some((d) => rel.split("/").includes(d))) return true;
  if (EXCLUDED_SUFFIXES.some((s) => rel.endsWith(s))) return true;
  if (rel === "styles/app.css") return true;
  return false;
}

function walk(dir, out) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|css)$/.test(entry)) out.push(full);
  }
}

const violations = [];
const files = [];
walk(SRC, files);
for (const file of files) {
  const rel = relative(SRC, file).split("\\").join("/");
  if (isExcluded(rel)) continue;
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    // Comments that merely document a colour value are not styling.
    // getThemeToken("--token", "#fallback") fallback literals are the
    // documented fallback snapshot, not styling — strip the whole call.
    const code = line
      .replace(/\/\/.*$/, "")
      // One level of nested parens, so rgba() fallbacks inside the call
      // are stripped too.
      .replace(/getThemeToken\((?:[^()]|\([^()]*\))*\)/g, "");
    // hsl(var(--token)) / rgb(var(--token)) are token references, not literals.
    const matches = (code.match(PATTERN) ?? []).filter((m) => !m.includes("var(--"));
    if (matches.length > 0) {
      for (const m of matches) violations.push({ file: rel, line: i + 1, match: m, text: line.trim().slice(0, 120) });
    }
  });
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ violations: violations.length, items: violations }, null, 2));
} else {
  console.log(`live-path hardcoded-colour violations: ${violations.length}`);
  const byFile = new Map();
  for (const v of violations) byFile.set(v.file, (byFile.get(v.file) ?? 0) + 1);
  for (const [f, n] of [...byFile.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${n}  ${f}`);
  if (violations.length > 0) {
    console.log("\nfirst 40:");
    for (const v of violations.slice(0, 40)) console.log(`  ${v.file}:${v.line} ${v.match} :: ${v.text}`);
  }
}
process.exit(violations.length > 0 ? 1 : 0);
