/**
 * The exchange label for the symbol-detail card, following the ACTIVE
 * data source (Prtha, 30 Nov 2026 — keep both labels, switched by source).
 *
 * In TradingView (relay) mode everything comes from TradingView, so the
 * label is TradingView's own: OANDA for the forex pairs — that is what
 * real TradingView shows for EURUSD on its symbol page. When Backup
 * servers are serving, prices come from the backup feed, so the label is
 * the backup feed's: FXCM for the forex pairs. Never one hardcoded label
 * for both modes, and never the backup label while in TV mode.
 *
 * Other symbols use the resolved record's exchange (NASDAQ, BINANCE, …)
 * in either mode — that attribution is the same on both feeds.
 */
import { TV_RELAY_PROVIDER_ID } from "./feeds/tvRelayAdapter.ts";
import { parseId } from "./symbols.ts";

/** Forex id prefixes — the pairs TradingView lists under OANDA. */
const FOREX_EXCHANGES: readonly string[] = [
  "FX",
  "FX_IDC",
  "OANDA",
  "FOREXCOM",
  "FXCM",
  "SAXO",
  "PEPPERSTONE",
];

/**
 * The exchange to show for `symbol` given the provider actually serving
 * it (`providerId` from `useActiveProvider`, null until history loads —
 * null reads as the relay, the default feed). `relayExchange` is the
 * exchange the resolved symbol record carries, used for non-forex
 * symbols. Returns "" when there is nothing honest to show.
 */
export function detailExchangeLabel(
  symbol: string,
  providerId: string | null,
  relayExchange?: string | null,
): string {
  const { exchange } = parseId(symbol);
  if (FOREX_EXCHANGES.includes(exchange)) {
    return providerId != null && providerId !== TV_RELAY_PROVIDER_ID ? "FXCM" : "OANDA";
  }
  return relayExchange ?? "";
}
