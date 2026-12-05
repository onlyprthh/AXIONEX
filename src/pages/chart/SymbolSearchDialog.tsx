import { displayTicker } from "../../market/symbols.ts";
import { Check, Search, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../lib/utils.ts";
import {
  useFeedMode,
  useInstrumentSearch,
} from "../../market/index.ts";
import { BACKUP_MANIFESTS, feedShort } from "../../market/feeds/manifest.ts";
import { loadRecentSymbols, saveRecentSymbol, type RecentSymbol } from "../../market/feeds/recentSymbols.ts";
import { pickIdForGroup, providerIdOfSymbolId } from "../../market/feeds/instrumentSearch.ts";
import { buildEmptyStatePool, emptyStateSample, orderEmptyStatePool } from "./searchEmptyState.ts";
import { useDismiss } from "./shared.ts";
import { SymbolFlags } from "./ui.tsx";

/**
 * Symbol Search, rebuilt on TradeX's retrieval and display model
 * (`hub/symbol_search.js`, AGPL-3.0-only; see `src/market/feeds/NOTICE.md`):
 * category tabs, a count line, an "All sources" filter, RECENT on top of an
 * empty search, ALL SYMBOLS with one row per instrument and a badge per
 * source that offers it (DER / BYB / BIN / CB / KRK / OKX) on the empty
 * browse list, 60 rows a page with paging on scroll, 70 ms debounce with
 * sequence numbers dropping stale answers, keyboard nav, and the footer
 * hints. In OUR dark theme — the Settings plate — not TradeX's yellow one.
 *
 * A typed query instead lists ONE ROW PER PROVIDER VARIANT (Prtha's rule,
 * 1 Dec 2026): searching XAUUSD shows OANDA:XAUUSD, VANTAGE:XAUUSD,
 * FXCM:XAUUSD, … each independent with its own provider label, exactly
 * like TradingView — never folded into one row, on either feed.
 *
 * An EMPTY query never sits blank (1 Dec 2026, Prtha's order): it shows
 * RECENT on top, then a random sample of other available symbols
 * ("Browse"), reshuffled every time the dialog opens, drawn from the real
 * pool in `./searchEmptyState.ts` (the seeded TradingView catalog plus
 * the user's own watchlists) — never invented symbols. The sample only
 * appears where the browse list is empty: Backup mode already fills the
 * area with its providers' catalogues, while the TV relay is search-only
 * and contributes no browse rows.
 *
 * A row click opens the instrument at the source serving the current chart
 * when it offers it, else at its first source; a badge click opens it at
 * that source. Typing a letter anywhere on the chart opens the box with
 * that letter (TradingPage already does that); a typed `EXCHANGE:TICKER`
 * opens directly.
 */

// Prtha's screenshot tabs: All, Stocks, Funds, Forex, Crypto, Indices, Commodities.
const CATEGORIES: { label: string; type?: string }[] = [
  { label: "All" },
  { label: "Stocks", type: "stock" },
  { label: "Funds", type: "fund" },
  { label: "Forex", type: "forex" },
  { label: "Crypto", type: "crypto" },
  { label: "Indices", type: "index" },
  { label: "Commodities", type: "commodity" },
];

const PAGE = 60;

const SOURCE_NAMES: Record<string, string> = {
  tvrelay: "TV Relay",
  deriv: "Deriv",
  biquote: "Biquote",
  binance: "Binance",
  bybit: "Bybit",
  coinbase: "Coinbase",
  kraken: "Kraken",
  okx: "OKX",
};

export function SymbolSearchDialog({
  open,
  initialQuery = "",
  initialSource = "",
  currentSource,
  title,
  onClose,
  onPick,
  multiAdd = false,
  addedSymbols = [],
}: {
  open: boolean;
  initialQuery?: string;
  initialSource?: string;
  /** Provider id serving the current chart symbol, for the row click. */
  currentSource?: string | null;
  title?: string;
  onClose: () => void;
  onPick: (symbol: string) => void;
  multiAdd?: boolean;
  addedSymbols?: readonly string[];
}) {
  return open ? (
    <SearchBody
      initialQuery={initialQuery}
      initialSource={initialSource}
      currentSource={currentSource}
      title={title}
      onClose={onClose}
      onPick={onPick}
      multiAdd={multiAdd}
      addedSymbols={addedSymbols}
    />
  ) : null;
}

function SearchBody({
  initialQuery,
  initialSource,
  currentSource,
  title,
  onClose,
  onPick,
  multiAdd = false,
  addedSymbols = [],
}: {
  initialQuery: string;
  initialSource: string;
  currentSource?: string | null;
  title?: string;
  onClose: () => void;
  onPick: (symbol: string) => void;
  multiAdd?: boolean;
  addedSymbols?: readonly string[];
}) {
  const [query, setQuery] = useState(initialQuery);
  const [category, setCategory] = useState(0);
  const [source, setSource] = useState(initialSource);
  const [cursor, setCursor] = useState(0);
  const [visible, setVisible] = useState(PAGE);
  const [recent, setRecent] = useState<RecentSymbol[]>(() => loadRecentSymbols());
  const cat = CATEGORIES[category];

  // The Price source filter offers the providers of the ACTIVE feed only:
  // "TV Relay" on TradingView, the seven backup servers on Backup. The
  // old list came from getConfiguredProviders(), which is ["tvrelay"] in
  // cloud mode — so on Backup the filter offered only TV Relay, a source
  // that can never match there, and picking it blanked the results.
  const feedMode = useFeedMode();
  const sources = useMemo(() => {
    if (feedMode === "backup") return BACKUP_MANIFESTS.map((m) => m.id);
    return ["tvrelay"];
  }, [feedMode]);

  // The filter is feed-specific: a source picked on one feed must not
  // linger after a flip to the other feed and blank the results. Derived,
  // not reset in an effect — the raw pick is kept, so flipping back
  // restores it.
  const activeSource = source && sources.includes(source) ? source : "";

  const { groups, total, loading, errors } = useInstrumentSearch(query, cat?.type, activeSource);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ref = useDismiss<HTMLDivElement>(!multiAdd, onClose);
  const [selectRequest, requestSelection] = useState(0);
  useLayoutEffect(() => {
    if (selectRequest > 0) { inputRef.current?.focus(); inputRef.current?.select(); }
  }, [selectRequest]);
  const typedId = /^[A-Z0-9_.]+:[A-Z0-9_.!&-]+$/i.test(query.trim()) ? query.trim().toUpperCase() : null;

  // Recent shows only on an empty search, All tab — like TradeX.
  const showRecent = !query.trim() && !cat?.type && recent.length > 0;
  const isEmptyQuery = !query.trim();
  // The empty-state sample (see the header comment in searchEmptyState):
  // the pool is built once per open and dealt once in category priority
  // (forex first, stocks last), so every open shows a fresh set that
  // still leads with the trader's markets; the tab filter applies to
  // the dealt pool, so switching tabs keeps the sample fresh. It only
  // renders where the browse list is empty — Backup mode already fills
  // the area with its catalogues.
  const poolRows = useMemo(() => buildEmptyStatePool(), []);
  const orderedPool = useMemo(() => orderEmptyStatePool(poolRows), [poolRows]);
  const recentKeys = useMemo(() => new Set(recent.map((r) => r.key)), [recent]);
  const sampleRows = useMemo(
    () => (isEmptyQuery ? emptyStateSample(orderedPool, cat?.type, recentKeys) : []),
    [isEmptyQuery, orderedPool, cat?.type, recentKeys],
  );
  const showSample =
    isEmptyQuery && !loading && groups.length === 0 && feedMode === "relay" && sampleRows.length > 0;
  const shownGroups = useMemo(() => groups.slice(0, visible), [groups, visible]);
  // Flattened rows for keyboard nav: recent first, then the sample, then groups.
  const rowCount = (showRecent ? recent.length : 0) + (showSample ? sampleRows.length : 0) + shownGroups.length;

  const resetList = () => {
    setCursor(0);
    setVisible(PAGE);
  };

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-row="${cursor}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  const pick = (id: string, key: string) => {
    saveRecentSymbol(key, id);
    setRecent(loadRecentSymbols());
    if (!multiAdd || !addedSymbols.includes(id)) onPick(id);
    if (multiAdd) {
      setQuery(query.trim() ? query : displayTicker(id));
      requestSelection(n => n + 1);
    } else onClose();
  };

  const pickRow = (index: number) => {
    if (showRecent && index < recent.length) {
      const r = recent[index]!;
      pick(r.id, r.key);
      return;
    }
    const afterRecent = showRecent ? index - recent.length : index;
    if (showSample && afterRecent < sampleRows.length) {
      const g = sampleRows[afterRecent]!;
      pick(pickIdForGroup(g, activeSource || currentSource, query), g.key);
      return;
    }
    const g = shownGroups[afterRecent - (showSample ? sampleRows.length : 0)];
    if (!g) return;
    pick(pickIdForGroup(g, activeSource || currentSource, query), g.key);
  };

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && visible < groups.length) {
      setVisible((v) => Math.min(v + PAGE, groups.length));
    }
  };

  const countLine = (() => {
    // The empty state counts what is actually on screen — recents plus
    // the sample — never "0 symbols" while the lists are populated.
    if (isEmptyQuery && groups.length === 0 && (showRecent || showSample)) {
      const shown = (showRecent ? recent.length : 0) + (showSample ? sampleRows.length : 0);
      return `${shown.toLocaleString()} symbols`;
    }
    const catName = cat?.type ? `${cat.label.toLowerCase()} ` : "";
    return `${total.toLocaleString()} ${catName}symbols${query.trim() ? ` matching "${query.trim()}"` : ""}`;
  })();

  // Portalled to document.body (same `.opencharts` pattern as the Settings
  // dialog): `fixed inset-0` must be viewport-relative, not relative to a
  // transformed ancestor. Centred; the panel is the Settings plate
  // (rgba(39,39,42,0.82)) — only the colour and transparency, never the
  // layout or content.
  return createPortal(
    <div className="opencharts">
      <div className="fixed inset-0 z-[100] flex items-center justify-center px-4">
        <div
          ref={ref}
          role="dialog"
          aria-label={multiAdd ? "Add symbols" : title ?? "Symbol Search"}
          aria-modal="true"
          onKeyDown={(e) => { if (multiAdd && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); } }}
          className="tv-plate flex h-[min(680px,calc(100vh-90px))] w-full max-w-[840px] flex-col overflow-hidden rounded-[20px] text-foreground shadow-[var(--shadow-popover)]"
        >
          <div className="flex h-[52px] shrink-0 items-center justify-between px-5 pb-0 pt-1">
            <span className="text-[17px] font-semibold">{multiAdd ? "Add symbols" : title ?? "Symbol Search"}</span>
            <button
              type="button"
              aria-label="Close"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded hover:bg-secondary"
            >
              <X className="h-[18px] w-[18px]" strokeWidth={1.5} />
            </button>
          </div>

          <div className="flex h-[56px] shrink-0 items-center gap-2 px-5">
            <Search className="h-[22px] w-[22px] shrink-0" strokeWidth={1.5} />
            <input
              ref={inputRef}
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                resetList();
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setCursor((c) => Math.min(c + 1, Math.max(rowCount - 1, 0)));
                  if (cursor >= rowCount - 3 && visible < groups.length) setVisible((v) => Math.min(v + PAGE, groups.length));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setCursor((c) => Math.max(c - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (rowCount > 0) pickRow(cursor);
                  else if (typedId) pick(typedId, typedId);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  onClose();
                }
              }}
              placeholder="Symbol, name, or keyword"
              spellCheck={false}
              className="symbol-search-input h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-[18px] uppercase outline-none ring-0 placeholder:normal-case placeholder:text-muted-foreground focus:border-0 focus:ring-0"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear"
                onClick={() => {
                  setQuery("");
                  resetList();
                }}
                className="flex h-[22px] w-[22px] items-center justify-center rounded-full bg-muted-foreground/70 text-popover hover:bg-muted-foreground"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2.5} />
              </button>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap gap-1.5 px-5 pb-3">
            {CATEGORIES.map((c, i) => (
              <button
                key={c.label}
                type="button"
                role="tab"
                aria-selected={i === category}
                onClick={() => {
                  setCategory(i);
                  resetList();
                }}
                className={cn(
                  "h-8 rounded-full px-3 text-[14px] transition-colors",
                  i === category ? "bg-tv-active text-tv-active-foreground" : "bg-pill hover:bg-secondary",
                )}
              >
                {c.label}
              </button>
            ))}
          </div>

          <div className="flex shrink-0 items-center justify-between px-5 pb-2">
            <span data-testid="symbol-search-count" className="text-[13px] text-muted-foreground">
              {countLine}
            </span>
            <select
              aria-label="Price source"
              value={activeSource}
              onChange={(e) => {
                setSource(e.target.value);
                resetList();
              }}
              className="h-8 rounded-md border border-border bg-secondary px-2 text-[13px] outline-none"
            >
              <option value="">All sources</option>
              {sources.map((id) => (
                <option key={id} value={id}>
                  {SOURCE_NAMES[id]}
                </option>
              ))}
            </select>
          </div>

          <div ref={listRef} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto px-5 pb-3" tabIndex={-1}>
            {typedId && !groups.some((g) => g.sources.some((s) => s.id === typedId)) && (
              <Row
                id={typedId}
                ticker={displayTicker(typedId)}
                description="Open this symbol"
                type=""
                query={query}
                active={false}
                index={-1}
                badges={[]}
                added={addedSymbols.includes(typedId)}
                onPick={(id) => pick(id, typedId)}
              />
            )}
            {showRecent && (
              <>
                <div className="pb-1 pt-2 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">Recent</div>
                {recent.map((r, i) => (
                  <Row
                    key={r.key}
                    id={r.id}
                    ticker={displayTicker(r.id)}
                    description={SOURCE_NAMES[providerIdOfSymbolId(r.id)] ?? "Market instrument"}
                    type=""
                    query={query}
                    active={i === cursor}
                    index={i}
                    badges={[{ source: providerIdOfSymbolId(r.id), id: r.id }]}
                    added={addedSymbols.includes(r.id)}
                    onPick={(id) => pick(id, r.key)}
                  />
                ))}
                {shownGroups.length > 0 && (
                  <div className="pb-1 pt-3 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">All symbols</div>
                )}
              </>
            )}
            {showSample && (
              <>
                <div className="pb-1 pt-2 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">Browse</div>
                {sampleRows.map((g, i) => {
                  const rowIndex = (showRecent ? recent.length : 0) + i;
                  return (
                    <Row
                      key={g.id ?? g.key}
                      id={pickIdForGroup(g, activeSource || currentSource, query)}
                      ticker={g.key}
                      description={g.name}
                      type={g.category}
                      query={query}
                      active={rowIndex === cursor}
                      index={rowIndex}
                      badges={g.sources.map((s) => ({ source: s.source, id: s.id, label: s.label }))}
                      added={g.sources.some(s => addedSymbols.includes(s.id))}
                      onPick={(id) => pick(id, g.key)}
                      onHover={() => setCursor(rowIndex)}
                    />
                  );
                })}
              </>
            )}
            {shownGroups.map((g, i) => {
              const rowIndex = showRecent ? recent.length + i : i;
              return (
                <Row
                  key={g.id ?? g.key}
                  id={pickIdForGroup(g, activeSource || currentSource, query)}
                  ticker={g.key}
                  description={g.name}
                  type={g.category}
                  query={query}
                  active={rowIndex === cursor}
                  index={rowIndex}
                  badges={g.sources.map((s) => ({ source: s.source, id: s.id, label: s.label }))}
                  added={g.sources.some(s => addedSymbols.includes(s.id))}
                  onPick={(id) => pick(id, g.key)}
                  onHover={() => setCursor(rowIndex)}
                />
              );
            })}
            {loading && groups.length === 0 && (
              <div className="py-16 text-center text-[14px] text-muted-foreground">Searching…</div>
            )}
            {!loading && groups.length === 0 && !typedId && !showRecent && !showSample && (
              <div className="py-16 text-center text-[14px] text-muted-foreground">
                {query.trim()
                  ? `No symbol matches "${query.trim()}"${cat?.type ? " in this tab" : ""}${source ? " at this source" : ""}. Try All, or All sources.`
                  : cat?.type
                    ? `No ${cat.label.toLowerCase()} in the browse index — type a name to search all providers.`
                    : "Start typing to search"}
                {errors.length > 0 && (
                  <div className="mt-2 text-[12px]">Some providers did not answer: {errors.join(" · ")}</div>
                )}
              </div>
            )}
            {!loading && groups.length === 0 && !typedId && (showRecent || showSample) && errors.length > 0 && (
              <div className="py-2 text-center text-[12px] text-muted-foreground">
                Some providers did not answer: {errors.join(" · ")}
              </div>
            )}
            {!loading && groups.length > 0 && visible < groups.length && (
              <div className="py-3 text-center text-[12px] text-muted-foreground">
                Scroll for more ({(groups.length - visible).toLocaleString()} left)
              </div>
            )}
            {!loading && errors.length > 0 && groups.length > 0 && (
              <div className="py-2 text-center text-[12px] text-muted-foreground">
                Some providers did not answer: {errors.join(" · ")}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-4 border-t border-border px-5 py-3 text-[12px] text-muted-foreground">
            <span>{multiAdd ? "Add multiple symbols. Type to replace the selected search." : "Simply start typing while on the chart to pull up this search box"}</span>
            <span className="shrink-0">
              <kbd>↑</kbd> <kbd>↓</kbd> move <kbd>Enter</kbd> {multiAdd ? "add" : "open"} <kbd>Esc</kbd> close
            </span>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Row({
  id,
  ticker,
  description,
  type,
  query,
  active,
  index,
  badges,
  onPick,
  onHover,
  added = false,
}: {
  id: string;
  ticker: string;
  description: string;
  type: string;
  query: string;
  active: boolean;
  index: number;
  badges: Array<{ source: string; id: string; label?: string }>;
  onPick: (id: string) => void;
  onHover?: () => void;
  added?: boolean;
}) {
  // The typed prefix of the ticker is shown in blue, as TradingView does.
  const q = query.trim().toUpperCase();
  const hit = q && ticker.toUpperCase().startsWith(q) ? q.length : 0;
  return (
    <div
      role="button"
      tabIndex={-1}
      data-row={index}
      data-symbol-key={ticker}
      onMouseEnter={onHover}
      onClick={() => onPick(id)}
      className={cn(
        "flex h-[56px] cursor-default items-center gap-3 rounded-lg px-2",
        active ? "bg-secondary" : "hover:bg-secondary",
      )}
    >
      <SymbolFlags symbol={id} size={32} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[16px] leading-[20px]">
          <span className="text-primary">{ticker.slice(0, hit)}</span>
          {ticker.slice(hit)}
        </div>
        <div className="flex items-center gap-1.5 truncate text-[13px] leading-[18px] text-muted-foreground">
          <span className="truncate">{description}</span>
          {type && (
            <span className="shrink-0 rounded-[3px] bg-pill px-1 text-[9px] font-semibold uppercase leading-[14px] tracking-[0.3px] text-foreground/70">
              {type}
            </span>
          )}
        </div>
      </div>
      {added && <Check size={15} className="shrink-0 text-success" aria-label="Already in watchlist" />}
      <span className="flex shrink-0 items-center gap-1">
        {badges.map((b) => (
          <button
            key={b.source + ":" + b.id}
            type="button"
            title={`Open at ${b.label ?? SOURCE_NAMES[b.source] ?? b.source}`}
            onClick={(e) => {
              e.stopPropagation();
              onPick(b.id);
            }}
            className="flex h-[22px] min-w-[34px] items-center justify-center rounded-[4px] bg-pill px-1.5 text-[11px] font-semibold hover:bg-secondary"
          >
            {b.label ?? feedShort(b.source)}
          </button>
        ))}
      </span>
    </div>
  );
}
