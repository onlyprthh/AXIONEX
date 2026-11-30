import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCanonicalListingExchange } from "../market/hooks.ts";
import type { SymbolSearchResult } from "../market/types.ts";
import { api } from "../services/api.ts";

// Search rows recorded live 30 Nov 2026 from the relay's /symbols
// (TradingView's own search, in TradingView's ranking order).
const EURUSD_ROWS: SymbolSearchResult[] = [
  { id: "FX_IDC:EURUSD", symbol: "EURUSD", exchange: "ICE", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
  { id: "OANDA:EURUSD", symbol: "EURUSD", exchange: "OANDA", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
  { id: "FX:EURUSD", symbol: "EURUSD", exchange: "FXCM", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
  { id: "FOREXCOM:EURUSD", symbol: "EURUSD", exchange: "FOREXCOM", description: "Euro / U.S. Dollar", type: "forex", provider: "tvrelay" },
];

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const search = vi.spyOn(api, "searchSymbols");
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper, search };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useCanonicalListingExchange", () => {
  it("resolves a generic-bucket symbol from TradingView's search in relay mode", async () => {
    const { wrapper, search } = setup();
    search.mockResolvedValue({ results: EURUSD_ROWS, errors: [] });
    const { result } = renderHook(() => useCanonicalListingExchange("FX:EURUSD", "FX", "tvrelay"), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(search).toHaveBeenCalledWith("EURUSD");
    expect(result.current.exchange).toBe("OANDA");
  });

  it("resolves while the provider is still unknown (relay is the default feed)", async () => {
    const { wrapper, search } = setup();
    search.mockResolvedValue({ results: EURUSD_ROWS, errors: [] });
    const { result } = renderHook(() => useCanonicalListingExchange("FX:EURUSD", "FX", null), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.exchange).toBe("OANDA");
  });

  it("does not fire a search for a real listing exchange", () => {
    const { wrapper, search } = setup();
    const { result } = renderHook(() => useCanonicalListingExchange("NASDAQ:AAPL", "NASDAQ", "tvrelay"), { wrapper });
    expect(search).not.toHaveBeenCalled();
    expect(result.current.exchange).toBe("");
    expect(result.current.loading).toBe(false);
  });

  it("does not fire a search in backup mode", () => {
    const { wrapper, search } = setup();
    const { result } = renderHook(() => useCanonicalListingExchange("FX:EURUSD", "FX", "deriv"), { wrapper });
    expect(search).not.toHaveBeenCalled();
    expect(result.current.exchange).toBe("");
    expect(result.current.loading).toBe(false);
  });

  it("returns empty when the search finds no listing — never an invented name", async () => {
    const { wrapper, search } = setup();
    search.mockResolvedValue({ results: [], errors: [] });
    const { result } = renderHook(() => useCanonicalListingExchange("FX:EURUSD", "FX", "tvrelay"), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.exchange).toBe("");
  });
});
