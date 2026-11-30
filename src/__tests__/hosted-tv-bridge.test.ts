import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeGet, bridgeUrl, nativeTvHeaders } from "../market/providers/http.ts";
import { createTradingViewProvider } from "../market/legacy-providers/tradingview.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); localStorage.clear(); });

function configureNative() {
  vi.stubEnv("MODE", "cloud");
  vi.stubEnv("VITE_TV_NATIVE_BRIDGE", "1");
  vi.stubEnv("VITE_TV_BRIDGE_URL", "");
  vi.stubEnv("VITE_SUPABASE_URL", "https://test-project.supabase.co");
}
describe("hosted TradingView bridge", () => {
  it.each([null, "null", '{"access_token":123}', '{"access_token":"   "}', '{"access_token":"bad token"}'])("never fetches private REST without a usable token (%s)", async raw => {
    configureNative();
    if (raw !== null) localStorage.setItem("sb-test-project-auth-token",raw);
    const fetchImpl=vi.fn<typeof fetch>();
    await expect(bridgeGet("tradingview","tv/quotes",{symbols:"FX:EURUSD"},fetchImpl)).rejects.toMatchObject({status:401});
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("sends authenticated REST without following redirects", async () => {
    configureNative();
    localStorage.setItem("sb-test-project-auth-token",JSON.stringify({access_token:"test-token"}));
    const fetchImpl=vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    await bridgeGet("tradingview","tv/quotes",{symbols:"FX:EURUSD"},fetchImpl);
    expect(fetchImpl).toHaveBeenCalledWith("/api/market/tv/quotes?symbols=FX%3AEURUSD",expect.objectContaining({headers:{Authorization:"Bearer test-token"},redirect:"error"}));
  });
  it("holds native stream interest locally until a session exists and stops on dispose",async()=>{
    configureNative();
    vi.useFakeTimers();
    const fetchImpl=vi.fn<typeof fetch>().mockResolvedValue(new Response(null,{status:401}));
    const provider=createTradingViewProvider({fetchImpl});
    provider.setInterest?.(["FX:EURUSD"],vi.fn());
    await vi.advanceTimersByTimeAsync(250);
    expect(fetchImpl).not.toHaveBeenCalled();
    localStorage.setItem("sb-test-project-auth-token",JSON.stringify({access_token:"test-token"}));
    await vi.advanceTimersByTimeAsync(2000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({headers:{Authorization:"Bearer test-token",Accept:"text/event-stream"},redirect:"error"});
    provider.dispose?.();
    await vi.advanceTimersByTimeAsync(30000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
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
