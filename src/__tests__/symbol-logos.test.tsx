import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SymbolFlags } from "../pages/chart/ui.tsx";

/**
 * Real TradingView logos only: every instrument shows the logo from
 * TradingView's own logo CDN (https://s3-symbol-logo.tradingview.com/),
 * hotlinked — nothing is drawn locally. Forex pairs show TradingView's two
 * overlapping country flags; anything else shows its single TradingView
 * logo. A symbol with no verified TradingView logo renders no icon at all
 * (never a letter coin, a hand-drawn flag, or a blank disc), and a logo
 * image that fails to load disappears instead of showing a broken image.
 */
describe("SymbolFlags (real TradingView logos)", () => {
  const imgs = (symbol: string) => {
    const { container } = render(<SymbolFlags symbol={symbol} size={32} />);
    return [...container.querySelectorAll("img")].map((img) => img.getAttribute("src"));
  };

  it("a forex pair renders TradingView's two country flags", () => {
    // DOM order is quote first (right circle, behind), base second (left
    // circle, in front) — the same overlapping layout as TradingView.
    expect(imgs("FX:EURUSD")).toEqual([
      "https://s3-symbol-logo.tradingview.com/country/US.svg",
      "https://s3-symbol-logo.tradingview.com/country/EU.svg",
    ]);
    expect(imgs("FX:GBPUSD")).toEqual([
      "https://s3-symbol-logo.tradingview.com/country/US.svg",
      "https://s3-symbol-logo.tradingview.com/country/GB.svg",
    ]);
    // Old Deriv spelling of the same pair resolves to the same real flags.
    expect(imgs("frxEURUSD")).toEqual([
      "https://s3-symbol-logo.tradingview.com/country/US.svg",
      "https://s3-symbol-logo.tradingview.com/country/EU.svg",
    ]);
  });

  it("gold and silver use TradingView's metal logos, not Au/Ag coins", () => {
    expect(imgs("FX:XAUUSD")).toEqual(["https://s3-symbol-logo.tradingview.com/metal/gold.svg"]);
    expect(imgs("FX:XAGUSD")).toEqual(["https://s3-symbol-logo.tradingview.com/metal/silver.svg"]);
    expect(imgs("GOLD")).toEqual(["https://s3-symbol-logo.tradingview.com/metal/gold.svg"]);
  });

  it("crypto, stocks and indices use their TradingView logos", () => {
    expect(imgs("BINANCE:BTCUSDT")).toEqual(["https://s3-symbol-logo.tradingview.com/crypto/XTVCBTC.svg"]);
    expect(imgs("BINANCE:SOLUSDT")).toEqual(["https://s3-symbol-logo.tradingview.com/crypto/XTVCSOL.svg"]);
    expect(imgs("NASDAQ:AAPL")).toEqual(["https://s3-symbol-logo.tradingview.com/apple.svg"]);
    expect(imgs("NASDAQ:NVDA")).toEqual(["https://s3-symbol-logo.tradingview.com/nvidia.svg"]);
    expect(imgs("SP:SPX")).toEqual(["https://s3-symbol-logo.tradingview.com/indices/s-and-p-500.svg"]);
    expect(imgs("NASDAQ:NDX")).toEqual(["https://s3-symbol-logo.tradingview.com/indices/nasdaq-100.svg"]);
    expect(imgs("COMEX:GC1!")).toEqual(["https://s3-symbol-logo.tradingview.com/metal/gold.svg"]);
    expect(imgs("TVC:USOIL")).toEqual(["https://s3-symbol-logo.tradingview.com/crude-oil.svg"]);
  });

  it("a symbol with no verified TradingView logo renders no icon at all", () => {
    for (const symbol of ["DERIV:R_100", "VOLATILITY75", "XPTUSD", "ZZZQQQ"]) {
      const { container } = render(<SymbolFlags symbol={symbol} size={32} />);
      expect(container.querySelector("img")).toBeNull();
      // No letter coin, no hand-drawn flag, no blank disc — nothing.
      expect(container.textContent).toBe("");
      expect(container.querySelector("span")).toBeNull();
    }
  });

  it("a logo image that fails to load disappears instead of breaking", () => {
    const { container } = render(<SymbolFlags symbol="FX:EURUSD" size={32} />);
    const first = container.querySelector("img") as HTMLImageElement;
    expect(first).not.toBeNull();
    fireEvent.error(first);
    expect(container.querySelector("img")).toBeNull();
  });
});
