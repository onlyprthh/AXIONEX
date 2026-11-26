import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SymbolFlags } from "../pages/chart/ui.tsx";

/**
 * Phase 6 issue 1: every instrument gets a logo — TradeX-style coins for
 * non-forex categories, never a blank grey disc. Forex pairs keep their
 * overlapping flag circles.
 */
describe("SymbolFlags (Phase 6 issue 1 — TradeX coin logos)", () => {
  const coinText = (symbol: string, category?: string) => {
    const { container } = render(<SymbolFlags symbol={symbol} size={32} category={category} />);
    // The coin is a single span whose text is the coin glyph.
    const coin = container.querySelector("span.flex");
    return coin ? coin.textContent : null;
  };

  it("gold shows the Au coin", () => {
    expect(coinText("XAUUSD", "commodity")).toBe("Au");
    expect(coinText("GOLD", "commodity")).toBe("Au");
    expect(coinText("frxXAUUSD", "commodity")).toBe("Au");
  });

  it("silver shows the Ag coin", () => {
    expect(coinText("XAGUSD", "commodity")).toBe("Ag");
    expect(coinText("SILVER", "commodity")).toBe("Ag");
  });

  it("crypto shows the right coin", () => {
    expect(coinText("BTCUSD", "crypto")).toBe("₿");
    expect(coinText("ETHUSD", "crypto")).toBe("Ξ");
    // Any other crypto gets its base's first letter.
    expect(coinText("SOLUSD", "crypto")).toBe("S");
  });

  it("an index shows its first two letters", () => {
    expect(coinText("SPX500", "index")).toBe("SP");
  });

  it("a stock shows its first letter", () => {
    expect(coinText("AAPL", "stock")).toBe("A");
  });

  it("a non-forex symbol never renders a blank disc", () => {
    for (const [symbol, category] of [
      ["XAUUSD", "commodity"],
      ["GOLD", "commodity"],
      ["BTCUSD", "crypto"],
      ["SPX500", "index"],
      ["AAPL", "stock"],
    ] as const) {
      expect(coinText(symbol, category)).not.toBe("");
      expect(coinText(symbol, category)).not.toBeNull();
    }
  });

  it("a forex pair still renders the overlapping flags, not a coin", () => {
    const { container } = render(<SymbolFlags symbol="EURUSD" size={32} category="forex" />);
    // Flags: a relative wrapper with two flag circles, no coin text.
    expect(container.querySelector("span.flex")).toBeNull();
    expect(container.querySelector("span.relative")).not.toBeNull();
  });

  it("the coin colour follows TradeX (gold is the metal colour)", () => {
    const { container } = render(<SymbolFlags symbol="XAUUSD" size={32} category="commodity" />);
    const coin = container.querySelector("span.flex") as HTMLElement;
    expect(coin.style.backgroundColor).toBe("rgb(184, 144, 44)"); // #b8902c
  });
});
