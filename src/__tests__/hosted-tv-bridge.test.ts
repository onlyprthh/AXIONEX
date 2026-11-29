import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeUrl, nativeTvHeaders } from "../market/providers/http.ts";
import { createTradingViewProvider } from "../market/providers/tradingview.ts";

afterEach(() => { vi.unstubAllEnvs(); localStorage.clear(); });

describe("hosted TradingView bridge", () => {
  it("sends the owner token only to the bundled same-origin route", () => {
    vi.stubEnv("MODE", "cloud");
    vi.stubEnv("VITE_TV_NATIVE_BRIDGE", "1");
    vi.stubEnv("VITE_TV_BRIDGE_URL", "");
    vi.stubEnv("VITE_SUPABASE_URL", "https://test-project.supabase.co");
    localStorage.setItem("sb-test-project-auth-token", JSON.stringify({access_token:"test-token"}));
    expect(nativeTvHeaders()).toEqual({Authorization:"Bearer test-token"});
    vi.stubEnv("VITE_TV_BRIDGE_URL", "https://bridge.example/api/market");
    expect(nativeTvHeaders()).toEqual({});
  });
  it("uses the same HTTPS base for REST and SSE without redirecting Yahoo", () => {
    vi.stubEnv("VITE_TV_BRIDGE_URL", "https://bridge.example/api/market/");
    expect(bridgeUrl("tv/candles")).toBe("https://bridge.example/api/market/tv/candles");
    expect(bridgeUrl("tv/stream")).toBe("https://bridge.example/api/market/tv/stream");
    expect(bridgeUrl("yahoo/quote")).not.toContain("bridge.example");
  });
  it("checks the exact instrument rather than accepting another quote", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({"FX:GBPUSD": {lp: 1.25}})));
    const provider = createTradingViewProvider({fetchImpl});
    expect(await provider.getStats("FX:EURUSD")).toBeNull();
    expect((await provider.selftest!()).ok).toBe(false);
    fetchImpl.mockImplementation(async () => new Response(JSON.stringify({"FX:EURUSD": {lp: 1.17}})));
    expect((await provider.selftest!()).ok).toBe(true);
    provider.dispose?.();
  });
  it("rejects HTML returned by a missing API", async () => {
    const provider = createTradingViewProvider({fetchImpl: vi.fn(async () => new Response("<html>App</html>"))});
    expect((await provider.selftest!()).ok).toBe(false);
    provider.dispose?.();
  });
});
