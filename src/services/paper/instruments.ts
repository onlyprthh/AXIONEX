import type { Symbol } from "../schemas.ts";

/**
 * Paper instruments. The paper engine's built-in crypto pairs, quoted in
 * USD — the same six the engine has always known statically, so an order
 * can be placed on them without a live feed having registered the symbol
 * first. Any other symbol the trader opens is added at runtime by the live
 * market-data source (see `registerSymbol`).
 */
function crypto(name: string, displayName: string, tickSize: number): Symbol {
  return {
    id: name,
    name,
    displayName,
    category: "CRYPTO",
    contractSize: 1,
    tickSize,
    tickValue: tickSize,
    marginPercent: 1,
    maxLeverage: 100,
    commission: 0,
    swapLong: 0,
    swapShort: 0,
    tradingHoursStart: null,
    tradingHoursEnd: null,
    isActive: true,
  };
}

export const PAPER_SYMBOLS: Symbol[] = [
  crypto("BTCUSD", "Bitcoin", 0.01),
  crypto("ETHUSD", "Ethereum", 0.01),
  crypto("SOLUSD", "Solana", 0.01),
  crypto("BNBUSD", "BNB", 0.01),
  crypto("XRPUSD", "XRP", 0.0001),
  crypto("ADAUSD", "Cardano", 0.0001),
];

/**
 * Instruments added at runtime by a live market-data source (any symbol the
 * trader opens), so the paper engine can trade them like the built-in ones.
 */
const runtimeSymbols = new Map<string, Symbol>();

export function registerSymbol(symbol: Symbol): void {
  runtimeSymbols.set(symbol.name, symbol);
}

export function getPaperSymbol(name: string): Symbol | undefined {
  return PAPER_SYMBOLS.find((s) => s.name === name) ?? runtimeSymbols.get(name);
}
