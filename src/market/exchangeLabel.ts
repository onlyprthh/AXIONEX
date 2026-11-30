/**
 * The exchange label for the symbol-detail card: the exchange of the
 * CONNECTION currently serving the symbol, resolved per symbol from that
 * connection's own data (Prtha, 30 Nov 2026 — corrected: it is NOT about
 * OANDA; it is TradingView connection vs backup connection).
 *
 * TradingView (relay) mode: the label is the exchange TradingView lists
 * the symbol under — the serving record's `listed_exchange` (NASDAQ for
 * AAPL, BINANCE for BTCUSDT, TVC for DXY, SP for SPX). It is NEVER the
 * record's data-source `exchange`: that says FXCM for FX:EURUSD and
 * "Cboe One" for AAPL, neither of which TradingView displays.
 *
 * The generic forex bucket (listed as "FX" / "FX_IDC") is an aggregate
 * feed, not an exchange: TradingView lists those pairs under individual
 * brokers. For a bucket symbol the display provider is resolved from
 * TradingView's own search — the first listing TV's search returns for
 * that exact ticker whose id is not an aggregate feed (verified live
 * 30 Nov 2026: OANDA for EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD,
 * EURJPY, EURGBP, USDCHF; TV's ranking puts Vantage first for XAUUSD).
 * See `selectCanonicalListingExchange`.
 *
 * Backup mode: the label comes from the backup provider actually serving
 * the symbol, per symbol — its record's listing exchange, else its
 * record's exchange, else the serving provider's own display name (the
 * venue itself, e.g. Deriv — Deriv's records carry no exchange at all).
 * Nothing is invented: a symbol with no exchange data anywhere shows "".
 */
import { TV_RELAY_PROVIDER_ID } from "./feeds/tvRelayAdapter.ts";
import { parseId } from "./symbols.ts";

/**
 * TradingView's generic forex aggregate feeds. Their ids are not real
 * exchanges — "FX" is the aggregate FXCM feed, "FX_IDC" the ICE
 * consolidated feed — so a symbol listed under one of them has no
 * displayable exchange until it is canonicalized (see below).
 */
export const AGGREGATE_LISTING_PREFIXES: readonly string[] = ["FX", "FX_IDC"];

/** Whether `listedExchange` names a generic aggregate feed rather than a real exchange. */
export function isAggregateListingExchange(listedExchange: string | null | undefined): boolean {
  const trimmed = (listedExchange ?? "").trim().toUpperCase();
  return trimmed !== "" && AGGREGATE_LISTING_PREFIXES.includes(trimmed);
}

export interface ListingSearchRow {
  id: string;
  symbol: string;
  exchange: string;
}

/**
 * TradingView's display provider for a generic-bucket ticker, from
 * TradingView's own search results in TradingView's ranking order:
 * the exchange of the first listing for that exact ticker whose id is
 * not an aggregate feed. Returns "" when no such listing exists — never
 * an invented name. The caller passes rows from the relay's /symbols
 * search (TradingView's own search), in the order the relay returned
 * them; the order is TradingView's ranking and is significant.
 */
export function selectCanonicalListingExchange(
  rows: readonly ListingSearchRow[] | null | undefined,
  ticker: string,
): string {
  const wanted = ticker.trim().toUpperCase();
  if (!wanted || !rows) return "";
  for (const row of rows) {
    if (!row || (row.symbol ?? "").trim().toUpperCase() !== wanted) continue;
    if (AGGREGATE_LISTING_PREFIXES.includes(parseId(row.id ?? "").exchange)) continue;
    const exchange = (row.exchange ?? "").trim();
    if (exchange !== "") return exchange;
  }
  return "";
}

export interface ExchangeLabelInput {
  /** The exchange TradingView lists the symbol under (serving record's `listed_exchange`). */
  listedExchange?: string | null;
  /** The exchange the data source attributes the symbol to (serving record's `exchange`). */
  recordExchange?: string | null;
  /**
   * The canonical display provider for a generic-bucket symbol, from
   * TradingView's search (see `selectCanonicalListingExchange`). Undefined
   * while it has not loaded; "" when the search found no listing.
   */
  canonicalExchange?: string | null;
  /** The serving provider's display name (e.g. "Deriv (backup)"), for backup mode. */
  providerDisplayName?: string | null;
}

/**
 * The exchange to show for a symbol given the provider actually serving
 * it (`providerId` from `useActiveProvider`, null until history loads —
 * null reads as the relay, the default feed). Returns "" when there is
 * nothing honest to show.
 */
export function detailExchangeLabel(
  providerId: string | null,
  input: ExchangeLabelInput = {},
): string {
  const listed = (input.listedExchange ?? "").trim();
  const isRelay = providerId == null || providerId === TV_RELAY_PROVIDER_ID;

  if (isRelay) {
    // TradingView mode: the listing exchange is the label. The record's
    // data-source exchange is NEVER the label here — it says FXCM for
    // FX:EURUSD and "Cboe One" for AAPL, neither of which TradingView
    // displays. A generic bucket has no displayable exchange until it is
    // canonicalized from TV's search; until then the label is empty.
    if (listed !== "" && !isAggregateListingExchange(listed)) return listed;
    if (listed !== "" && isAggregateListingExchange(listed)) {
      return (input.canonicalExchange ?? "").trim();
    }
    return "";
  }

  // Backup mode: the backup provider actually serving the symbol decides,
  // per symbol — its record's listing exchange, else its record's
  // exchange, else the venue itself (its display name). Deriv's records
  // carry no exchange at all, so a Deriv-served symbol shows the venue.
  if (listed !== "" && !isAggregateListingExchange(listed)) return listed;
  const record = (input.recordExchange ?? "").trim();
  if (record !== "") return record;
  return (input.providerDisplayName ?? "").trim();
}
