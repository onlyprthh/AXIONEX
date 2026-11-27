import { defineConfig } from "@playwright/test";

const hosted = process.env.NEXUS_BROWSER_HOSTED === "1";
const port = hosted ? 4175 : 4173;
const baseURL = process.env.NEXUS_BROWSER_URL ?? `http://127.0.0.1:${port}`;
const executablePath = process.env.NEXUS_BROWSER_EXECUTABLE;

export default defineConfig({
  testDir: "./e2e",
  use: { baseURL, trace: hosted ? "retain-on-failure" : "off", viewport: { width: 1440, height: 900 }, launchOptions: { executablePath } },
  webServer: process.env.NEXUS_BROWSER_URL ? undefined : {
    command: `npm run preview -- --mode cloud --host 127.0.0.1 --port ${port} --strictPort${hosted ? " --outDir dist-hosted-fixture" : ""}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
  },
});
