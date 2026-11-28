import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "path";
import { marketBridge } from "./server/market-bridge.ts";

/** Same parsing and default as src/market/config.ts. */
function enabledProviders(raw: string | undefined): string[] {
  const list = (raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.length > 0 ? list : ["deriv", "biquote", "bybit", "binance", "coinbase", "kraken", "okx"];
}

export default defineConfig(({ mode }) => {
  // `""` prefix: also read the server-only TV_SESSIONID / TV_SESSIONID_SIGN,
  // which never reach the browser bundle (only VITE_* do).
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const buildId = env.VERCEL_GIT_COMMIT_SHA?.slice(0, 8) || `local-${Date.now().toString(36)}`;
  return {
    // GitHub Pages serves a project site from /<repo>/, so the demo workflow sets
    // BASE_PATH. Local builds and self-hosting stay at the domain root.
    base: process.env.BASE_PATH ?? "/",
    plugins: [
      react(),
      { name: "workstation-build-id", transformIndexHtml: () => [{ tag: "meta", attrs: { name: "workstation-build", content: buildId }, injectTo: "head" }] },
      // The legacy bridge is available for explicitly configured local providers.
      ...(mode === "cloud" ? [] : [marketBridge({
        providers: enabledProviders(env.VITE_DATA_PROVIDERS),
        tvSession: env.TV_SESSIONID || undefined,
        tvSignature: env.TV_SESSIONID_SIGN || undefined,
      })]),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
        "@propsim/types": path.resolve(__dirname, "./src/vendor/types.ts"),
      },
    },
    build: {
      rollupOptions: {
        // A circular manual chunk can compile and pass source tests, then
        // crash before React mounts in the production browser. Treat this
        // bundler diagnostic as a release failure, not a cosmetic warning.
        onwarn(warning, warn) {
          if (warning.code === "CIRCULAR_CHUNK" || /Circular chunk:/i.test(warning.message)) throw new Error(warning.message);
          warn(warning);
        },
        output: {
          manualChunks(id) {
            if (id.includes("/src/lib/chart-plugins/") && !id.endsWith("/icon-data.ts")) {
              return "chart-plugins";
            }
            if (id.includes("/src/market/providers/") || id.includes("/src/market/feeds/")) {
              return "market-feeds";
            }
            if (id.includes("node_modules")) {
              if (id.includes("/lightweight-charts/") || id.includes("/fancy-canvas/")) {
                return "vendor-chart";
              }
              if (
                id.includes("/react/") ||
                id.includes("/react-dom/") ||
                id.includes("/react-router") ||
                id.includes("/@radix-ui/") ||
                id.includes("/@tanstack/") ||
                id.includes("/zustand/") ||
                id.includes("/scheduler/")
              ) {
                return "vendor-react";
              }
              if (id.includes("/lucide-react/")) {
                return "vendor-icons";
              }
            }
          },
        },
      },
    },
    server: {
      port: 5173,
      // /api/market is served by the market bridge above; anything else under
      // /api still goes to an optional local backend.
      proxy: {
        "^/api/(?!market/)": {
          target: "http://localhost:3000",
          changeOrigin: true,
        },
        "/ws": {
          target: "ws://localhost:3000",
          ws: true,
        },
      },
    },
  };
});
