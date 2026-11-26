#!/usr/bin/env node
/**
 * Verifies the npm package is shaped the way `package.json` promises.
 *
 * Checks every `exports` target exists after `npm run build:lib`, that the
 * stylesheet is present, that the core entry carries none of the bundled demo
 * data, and that dependencies stayed external instead of being bundled in. It
 * runs in CI so a packaging regression fails a pull request rather than an
 * integrator's install.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const failures = [];

for (const [subpath, target] of Object.entries(pkg.exports)) {
  const files = typeof target === "string" ? [target] : Object.values(target);
  for (const file of files) {
    if (!existsSync(join(ROOT, file))) failures.push(`export "${subpath}" points at missing ${file}`);
  }
}

// Rollup can emit a small entry facade that re-exports from shared chunks.
const modules = new Map();
const externals = new Set();
function inspectModule(file) {
  if (modules.has(file)) return;
  const code = readFileSync(file, "utf8");
  modules.set(file, code);
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    const path = specifier.text;
    if (path.startsWith(".")) inspectModule(resolve(dirname(file), path));
    else externals.add(path);
  }
}
inspectModule(join(ROOT, "dist-lib/index.js"));

const core = [...modules.values()].join("\n");
if (/USD_(1m|5m|15m|30m|1h|4h|1d|1w)/.test(core)) {
  failures.push("The core entry or a shared chunk references bundled demo candle data");
}

for (const dep of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]) {
  if (dep === "vitest") continue;
  const imported = [...externals].some((path) => path === dep || path.startsWith(dep + "/"));
  if (core.replaceAll("\\", "/").includes("node_modules/" + dep + "/")) {
    failures.push(`${dep} appears to be bundled into the core entry graph`);
  }
  if (!imported && ["react", "lightweight-charts", "@tanstack/react-query", "zustand"].includes(dep)) {
    failures.push(`${dep} is not imported externally from the core entry graph`);
  }
}

if (failures.length > 0) {
  console.error("Package check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`Package check passed: ${Object.keys(pkg.exports).length} exports, deps external, core free of demo data.`);
