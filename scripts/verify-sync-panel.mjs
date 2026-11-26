/* Phase 4 verification: the Sync diagnostics panel.
 * 1. Chart renders (demo BTCUSD).
 * 2. The "Sync" button is present in the legend area.
 * 3. Clicking it opens the diagnostics panel with the per-table list.
 * 4. The panel shows "Local only" (never "Synced") for tables with no ack.
 * Run: node scripts/verify-sync-panel.mjs  (demo dev server must be on :5173)
 */
import { chromium } from "playwright-core";

const BASE = "http://localhost:5173/chart/?symbol=BTCUSD&interval=5m";
const SHOTS = "/home/hatch/workspace/ws-shots";
const errors = [];

const browser = await chromium.launch({
  executablePath: "/home/hatch/.cache/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-linux64/chrome-headless-shell",
  args: ["--no-sandbox"],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
});
page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));

await page.goto(BASE, { waitUntil: "networkidle", timeout: 60000 });
await page.waitForTimeout(9000);

const canvas = await page.locator("canvas").first().isVisible().catch(() => false);
console.log("canvas visible:", canvas);

// The Sync button in the legend area.
const syncBtn = page.getByRole("button", { name: "Sync diagnostics", exact: true });
console.log("Sync button visible:", await syncBtn.isVisible().catch(() => false));
await syncBtn.click();
await page.waitForTimeout(1500);

const panel = page.getByRole("dialog", { name: "Sync diagnostics" });
console.log("diagnostics panel visible:", await panel.isVisible().catch(() => false));
const text = await panel.innerText().catch(() => "");
console.log("panel mentions Tables:", text.includes("Tables"));
console.log("panel mentions Drawings:", text.includes("Drawings"));
console.log("panel mentions Outbox:", text.includes("Outbox"));
console.log("panel mentions Multi-device sync:", text.includes("Multi-device sync"));
console.log("panel mentions Data migration:", text.includes("Data migration"));
console.log("panel shows Local only (honest, no ack):", text.includes("Local only"));
console.log("panel shows Synced (must be false with no ack):", /\bSynced\b/.test(text));
console.log("panel shows Realtime status:", /Realtime/.test(text));
await page.screenshot({ path: `${SHOTS}/phase4-sync-panel.png` });

// The autosave chip still renders.
const chip = await page.locator("text=Saved locally").first().isVisible().catch(() => false);
console.log("autosave chip visible:", chip);

console.log("errors:", JSON.stringify(errors, null, 2));
await browser.close();
process.exit(errors.length ? 1 : 0);
