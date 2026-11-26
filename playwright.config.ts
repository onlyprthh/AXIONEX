import { defineConfig } from "@playwright/test";

const baseURL = process.env.NEXUS_BROWSER_URL ?? "http://127.0.0.1:4173";
const executablePath = process.env.NEXUS_BROWSER_EXECUTABLE;

export default defineConfig({
  testDir: "./e2e",
  use: { baseURL, viewport: { width: 1440, height: 900 }, launchOptions: { executablePath } },
  webServer: process.env.NEXUS_BROWSER_URL ? undefined : {
    command: "npm run preview -- --mode cloud --host 127.0.0.1 --port 4173 --strictPort",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
