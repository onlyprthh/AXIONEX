import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeUrl } from "../market/providers/http.ts";
import { createTradingViewProvider } from "../market/providers/tradingview.ts";

afterEach(() => vi.unstubAllEnvs());

describe("hosted TradingView bridge", () => {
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
