import { displayTicker, parseId } from "../../market/symbols.ts";
import { detailExchangeLabel } from "../../market/exchangeLabel.ts";
import { backupFeedManifest, feedManifest } from "../../market/feeds/manifest.ts";
import { AlarmClock, ChevronDown, CircleHelp, Copy, Ellipsis, Filter, Layers, LayoutGrid, Link2, List, ListPlus, Pencil, Plus, Share2, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { priceDigitsFor } from "../../lib/price-digits.ts";
import { type useWatchlist } from "./shared.ts";
import { cn } from "../../lib/utils.ts";
import { useSymbols } from "../../services/queries.ts";
import { type QuoteStats, marketStatusAt, useActiveProvider, useCanonicalListingExchange, useMarketInterest, useQuoteStats, useSymbolDaily, useSymbolSessions } from "../../market/index.ts";
import type { Symbol } from "../../services/schemas.ts";
import { toast } from "../../services/toast.ts";
import { notAvailable } from "./notAvailable.ts";
import { parseSymbolNotes, updateChartPreferences, useChartPreferences } from "../../hooks/useChartPreferences.ts";
import { compactVolume, fmtPrice, fmtSigned, fmtSignedPct } from "./detailFormat.ts";
import { averageVolume30d, fiftyTwoWeekRange, performancePct, seasonalLines, technicalSummary, PERF_WINDOWS } from "./detailData.ts";
import { DETAIL_SECTIONS, isDetailSectionOn, type DetailSectionId } from "./detailSections.ts";
import { MenuDivider, MenuItem, MenuTitle, Modal, Popover, Switch, SymbolFlags } from "./ui.tsx";
import {
  GROUP_BY_OPTIONS,
  HOTLIST_NAMES,
  displayNameFor,
  groupSymbols,
  parseUpload,
  symbolTypeOf,
  useWatchlistDisplay,
  type WatchlistDisplayPrefs,
} from "./watchlistCatalog.ts";

export type SidePage = "watchlist" | "objtree";

const fmt = (v: number, d: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });

/** TradingView's right rail: its pages first, then its other tools. */
const RAIL: { id: SidePage | null; title: string; icon: typeof List }[] = [
  { id: "watchlist", title: "Watchlist, details, and news", icon: List },
  { id: null, title: "Alerts", icon: AlarmClock },
  { id: "objtree", title: "Object tree and data window", icon: Layers },
];

// Real TradingView right rail, lower half: Pine Screener, Products, Help
// (Help is rendered separately below, after the gap). The clone-only icons
// (AI Copilot, Pine Editor, Calendars, Community, Notifications, Chats)
// are gone.
const RAIL_LOWER: { title: string; icon: typeof List }[] = [
  { title: "Pine Screener", icon: Filter },
  { title: "Products", icon: LayoutGrid },
];

/** TradingView's right rail: 44px cells; clicking the open page's icon closes it. */
export function RightRail({
  page,
  onPage,
}: {
  page: SidePage | null;
  onPage: (p: SidePage | null) => void;
}) {
  const cell = (active: boolean) =>
    cn(
      "my-[1px] flex h-[44px] w-[44px] items-center justify-center rounded transition-colors",
      active ? "bg-secondary text-foreground" : "text-foreground hover:bg-secondary",
    );
  return (
    // TradingView's rail: 44px cells, 1px apart from the edges and each other.
    <div className="flex h-full w-[44px] flex-col items-center py-[1px]">
      {RAIL.map((r) => (
        <button
          key={r.title}
          type="button"
          title={r.title}
          aria-label={r.title}
          aria-pressed={r.id !== null && page === r.id}
          onClick={() => (r.id ? onPage(page === r.id ? null : r.id) : notAvailable(r.title))}
          className={cell(r.id !== null && page === r.id)}
        >
          <r.icon className="h-[24px] w-[24px]" strokeWidth={1.25} />
        </button>
      ))}
      <div className="flex-1" />
      {RAIL_LOWER.map((r) => (
        <button
          key={r.title}
          type="button"
          title={r.title}
          aria-label={r.title}
          onClick={() => notAvailable(r.title)}
          className={cell(false)}
        >
          <r.icon className="h-[24px] w-[24px]" strokeWidth={1.25} />
        </button>
      ))}
      <div className="h-[11px]" />
      <button type="button" title="Help Center" aria-label="Help Center" onClick={() => notAvailable("Help Center")} className={cell(false)}>
        <CircleHelp className="h-[24px] w-[24px]" strokeWidth={1.25} />
      </button>
    </div>
  );
}

/** The watchlist's columns, in header order. Volume / Extended Hours show "—" where the app has no data.
 * Widths are the measured fit for the widest live values at the 332px panel
 * minimum (DXY Last "104.91400" ≈ 73px, BTC Chg "−4,903.45" ≈ 69px,
 * SOL Chg% "−10.73%" ≈ 62px, each incl. the 5px cell padding both sides)
 * plus 1–3px headroom, so no default column truncates. The value cells'
 * effective padding comes from the `.axionex-watch-table` rule in
 * global.css (padding-inline 5px beats the Tailwind pr-* class), so the
 * track widths above already include it. `shortLabel` is the header text;
 * the full `label` stays as the hover tooltip and the columns-menu label. */
const COLUMN_DEFS = [
  { key: "last", label: "Last", shortLabel: "Last", width: 76 },
  // Chg keeps 74px: a 5-decimal negative change (SOLUSDT −11.65500) needs
  // 73px; 70px clipped it by 3px on production. Chg% is back at 63px:
  // a 2-decimal negative percent (−10.99%) needs 62px and clipped by 3px
  // in the 59px column the first rebalance gave it. Both are funded by
  // Extended Hours, 72→68px — that cell is always "—" (the relay serves
  // no extended-hours quote), so nothing real loses room, the symbol
  // cell keeps the 99px AUDUSD's flag pair + ticker needs, and the
  // fixed total is exactly the original 347px.
  { key: "change", label: "Chg", shortLabel: "Chg", width: 74 },
  { key: "changePct", label: "Chg%", shortLabel: "Chg%", width: 63 },
  { key: "volume", label: "Vol", shortLabel: "Vol", width: 66 },
  { key: "extendedHours", label: "Extended Hours", shortLabel: "Ext. Hours", width: 68 },
] as const;
type ColumnKey = (typeof COLUMN_DEFS)[number]["key"];

/** Watchlist on top, the selected symbol's details below, as on TradingView. */
export function WatchlistPage({
  selected,
  symbolInfo,
  onSelect,
  onPrefetch,
  onAdd,
  watchlist,
}: {
  selected: string;
  symbolInfo?: Symbol;
  onSelect: (s: string) => void;
  onPrefetch?: (symbol: string) => void;
  onAdd: () => void;
  watchlist: ReturnType<typeof useWatchlist>;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [watchlistsOpen, setWatchlistsOpen] = useState(false);
  // Bumped on every open so the dialog remounts fresh on "My watchlists"
  // (reopening always lands there, like TradingView) with no reset effect.
  const [wlSession, setWlSession] = useState(0);
  const openWatchlists = () => {
    setWlSession((n) => n + 1);
    setWatchlistsOpen(true);
  };
  const [columnsOpen, setColumnsOpen] = useState(false);
  // Details-panel height share of this sidebar column (TradingView's
  // watchlist/details divider is draggable). Live while dragging,
  // persisted to chart preferences on release so it follows the owner.
  const prefs = useChartPreferences();
  const [detailsSplit, setDetailsSplit] = useState(() => {
    const n = Number(prefs.detailSplit);
    return Number.isFinite(n) && n >= 0.12 && n <= 0.85 ? n : 0.48;
  });
  // The split is a snapshot above: re-apply it when the persisted value
  // changes elsewhere (another tab, a reset), so settings apply instead
  // of reverting. Drags write prefs only on release, so a drag in
  // progress never fights this effect.
  const appliedSplitRef = useRef(detailsSplit);
  const sidebarRef = useRef<HTMLDivElement>(null);
  // The split clamps in pixels too, not only as a fraction: the details
  // panel may take at most the sidebar height less ~110px, so the
  // watchlist always keeps at least one row visible.
  const clampSplitPx = (v: number): number => {
    const h = sidebarRef.current?.getBoundingClientRect().height ?? 0;
    const pxMax = h > 0 ? Math.max(0.12, (h - 110) / h) : 0.85;
    return Math.min(0.85, pxMax, Math.max(0.12, v));
  };
  useEffect(() => {
    const n = Number(prefs.detailSplit);
    if (!Number.isFinite(n) || n < 0.12 || n > 0.85) return;
    if (appliedSplitRef.current === n) return;
    appliedSplitRef.current = n;
    setDetailsSplit(clampSplitPx(n));
    // clampSplitPx reads layout at call time; listing it would re-run this on every render and fight drags.
  }, [prefs.detailSplit]);
  // Narrow-sidebar flag: below ~300px the flag icon is hidden so it
  // cannot overlap the price — the symbol truncates instead.
  const [sidebarWidth, setSidebarWidth] = useState(0);
  useEffect(() => {
    const el = sidebarRef.current;
    // jsdom (tests) has no ResizeObserver: the width stays unknown and
    // the flag stays visible, exactly as before this change.
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => setSidebarWidth(el.getBoundingClientRect().width);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
    // Re-observe when the panel (re)mounts — the early return below can
    // leave sidebarRef unattached on the first pass.
  }, [watchlist.activeList]);
  const compactSidebar = sidebarWidth > 0 && sidebarWidth < 300;
  const beginSplitDrag = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const col = sidebarRef.current;
    if (!col) return;
    const pointerId = e.pointerId;
    const rect = col.getBoundingClientRect();
    // Delta-based: the split moves with the pointer from where it was
    // grabbed, never jumps to the pointer on press. An absolute set here
    // would shift the divider out from under the pointer whenever the
    // grab point is a few px from the current split — and then the
    // pointerup/click/dblclick of that same press land on the details
    // panel instead, which silently broke double-click reset.
    const startY = e.clientY;
    const startSplit = detailsSplit;
    let current = startSplit;
    const splitAt = (clientY: number) =>
      clampSplitPx(startSplit + (startY - clientY) / rect.height);
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      current = splitAt(ev.clientY);
      setDetailsSplit(current);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      updateChartPreferences({ detailSplit: String(Math.round(current * 100) / 100) });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const resetSplit = () => {
    setDetailsSplit(clampSplitPx(0.48));
    updateChartPreferences({ detailSplit: "0.48" });
  };
  const nudgeSplit = (delta: number) => {
    const next = clampSplitPx(detailsSplit + delta);
    setDetailsSplit(next);
    updateChartPreferences({ detailSplit: String(Math.round(next * 100) / 100) });
  };
  const [sectionEdit, setSectionEdit] = useState<{ listId: string; previous: string; value: string } | null>(null);
  const [listEdit, setListEdit] = useState<{ id: string; value: string } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const saveListName = async () => {
    if (!listEdit || renaming) return;
    setRenaming(true);
    try {
      if (await watchlist.renameList(listEdit.id, listEdit.value)) setListEdit(null);
      else toast.warning("Rename not confirmed", "Use a unique non-empty name and check cloud connectivity.");
    } finally { setRenaming(false); }
  };
  const saveSectionName = () => {
    if (!sectionEdit) return;
    if (watchlist.renameSection(sectionEdit.listId, sectionEdit.previous, sectionEdit.value)) {
      setCollapsed(c => ({ ...c, [sectionEdit.value.trim()]: c[sectionEdit.previous] ?? false }));
      setSectionEdit(null);
    } else toast.warning("Could not rename section", "Use a unique non-empty section name.");
  };
  const [display, setDisplay] = useWatchlistDisplay();
  const all = useMemo(() => [...new Set([...watchlist.symbols, selected])], [watchlist.symbols, selected]);
  useMarketInterest(all);
  const { stats, lastKnown: statsLastKnown, error: statsError } = useQuoteStats(all);
  const groups = useMemo(() => groupSymbols(watchlist.sections, display.groupBy), [watchlist.sections, display.groupBy]);
  const enabledColumns = COLUMN_DEFS.filter((c) => display.columns[c.key]);
  // The grid uses the declared COLUMN_DEFS widths (fixed px tracks), not
  // max-content tracks: max-content let the widest quote (or the
  // "Extended Hours" header) inflate its track past the 332px panel
  // minimum and clip the price column off the edge. The symbol track keeps
  // a 52px floor so the ticker never collapses when extra columns are on.
  // The symbol cell keeps pl-2, not pl-3: forex rows carry a 28px
  // dual-flag pair, and AUDUSD's ticker needs 54px in the 98px cell
  // (12px padding left it 2px short, truncated in hosted mode).
  const tracks = ["minmax(52px, 1fr)", ...enabledColumns.map((c) => `${c.width}px`), "24px"].join(" ");
  const totalSymbols = groups.reduce((n, g) => n + g.symbols.length, 0);
  // Tick sizes for the rows come from the already-resolved symbol list
  // (one cached query, no network) plus the selected symbol's own record
  // — never one /symbol resolve per row, which fired 16 concurrent relay
  // sessions on every watchlist switch. Unknown tick sizes fall back to
  // the magnitude heuristic in the row, never a wrong digit count.
  const { data: knownSymbols = [] } = useSymbols();
  const tickSizeByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of knownSymbols) {
      if (s.id) map.set(s.id, s.tickSize);
      if (s.name) map.set(s.name, s.tickSize);
    }
    return map;
  }, [knownSymbols]);
  const tickSizeFor = (s: string): number | undefined =>
    (s === selected ? symbolInfo?.tickSize : undefined) ??
    tickSizeByKey.get(s) ??
    tickSizeByKey.get(displayTicker(s));

  // Defensive: the catalogue always holds at least one list (delete
  // refuses the last user-owned list), but an empty catalogue must show
  // an honest empty state, never a fake name or a crash.
  if (!watchlist.activeList) {
    return (
      <div className="flex h-full min-h-0 flex-col items-start justify-center gap-2 px-4">
        <p className="text-[14px] font-semibold">No watchlists yet</p>
        <p className="text-[13px] text-muted-foreground">Create a watchlist to start tracking symbols.</p>
        <button
          type="button"
          onClick={() => setWatchlistsOpen(true)}
          className="mt-1 flex h-8 items-center rounded-[4px] bg-[var(--accent-primary)] px-3 text-[13px] font-medium text-[var(--text-on-accent)]"
        >
          Create watchlist
        </button>
      </div>
    );
  }

  return (
    <div ref={sidebarRef} className="flex h-full min-h-0 flex-col">
      <div className="nexus-watchlist-heading flex h-[50px] shrink-0 items-center justify-between pl-3 pr-1.5">
        <button
          type="button"
          title="Watchlists"
          aria-label="Watchlists"
          onClick={openWatchlists}
          className="flex min-w-0 items-center gap-1 rounded px-1 py-0.5 text-[14px] font-semibold hover:bg-secondary"
        >
          <span className="truncate">{watchlist.activeList.name}</span> <ChevronDown className="h-4 w-4 shrink-0" />
        </button>
        <div className="flex shrink-0 items-center">
          {/* The header shows the ACTIVE list's real name — never a hardcoded
              title. Created and flagged lists rename like on TradingView;
              hotlists are presets and never rename. */}
          {watchlist.activeList.kind !== "hotlist" && <button type="button" title="Rename watchlist" aria-label="Rename watchlist" onClick={() => setListEdit({ id: watchlist.activeId, value: watchlist.activeList.name })} className="flex h-[28px] w-[28px] items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><Pencil size={15}/></button>}
          <button
            type="button"
            title="Add symbols"
            aria-label="Add symbols to watchlist"
            onClick={(e) => { e.stopPropagation(); onAdd(); }}
            className="flex h-[34px] w-[34px] items-center justify-center rounded hover:bg-secondary"
          >
            <Plus className="h-[22px] w-[22px]" strokeWidth={1.25} />
          </button>
          <Popover
            open={columnsOpen}
            onClose={() => setColumnsOpen(false)}
            className="w-[300px]"
            trigger={
              <button
                type="button"
                title="More"
                aria-label="Watchlist options"
                onClick={() => setColumnsOpen((v) => !v)}
                className="flex h-[34px] w-[34px] items-center justify-center rounded hover:bg-secondary"
              >
                <Ellipsis className="h-[22px] w-[22px]" strokeWidth={1.25} />
              </button>
            }
          >
            <WatchlistColumnsMenu display={display} onChange={setDisplay} />
          </Popover>
        </div>
      </div>

      {/* While the first poll is pending, the rows show last-known prices
          cached from the previous successful poll — clearly labelled, and
          cleared the moment fresh stats arrive. Never presented as live. */}
      {statsLastKnown && (
        <div role="status" className="flex shrink-0 items-center gap-1.5 border-b border-border px-3 py-1 text-[11px] text-warning">
          last known — updating…
        </div>
      )}
      {/* A failed stats poll is surfaced, never silently served as empty
          rows: when nothing at all came back, the reason shows here. */}
      {statsError && Object.keys(stats).length === 0 && !statsLastKnown && (
        <div role="status" title={statsError} className="flex shrink-0 items-start gap-1.5 border-b border-border px-3 py-1 text-[11px] leading-[15px] text-muted-foreground">
          <span className="min-w-0 line-clamp-2">Quote stats unavailable — {statsError}</span>
        </div>
      )}

      {listEdit && listEdit.id === watchlist.activeId && (
        <div className="flex shrink-0 items-center gap-1 border-b border-border p-2">
          <input autoFocus aria-label="Watchlist name" value={listEdit.value} disabled={renaming} onFocus={e => e.currentTarget.select()} onChange={e => setListEdit({ ...listEdit, value: e.target.value })} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void saveListName(); } if (e.key === "Escape" && !renaming) { e.stopPropagation(); setListEdit(null); } }} className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 text-xs" />
          <button type="button" disabled={renaming} onClick={() => void saveListName()} className="rounded bg-secondary px-2 py-1 text-xs">{renaming ? "Saving…" : "Save"}</button>
          <button type="button" disabled={renaming} onClick={() => setListEdit(null)} className="rounded px-1 py-1 text-xs hover:bg-secondary">Cancel</button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="axionex-watch-table" style={{ gridTemplateColumns: tracks }}>
          <div data-testid="watchlist-header" className="sticky top-0 z-10 grid h-[30px] items-center border-y border-border bg-card text-xs text-muted-foreground">
            <span className="min-w-0 pl-1">Symbol</span>
            {enabledColumns.map(c=><span key={c.key} className="h-full truncate border-l border-border pr-2 text-right leading-[28px]" title={c.label}>{c.shortLabel}</span>)}
            <span className="h-full border-l border-border" aria-label="Row actions" />
          </div>
        {totalSymbols === 0 && (
          <div className="col-span-full px-4 py-6 text-[13px] text-muted-foreground">
            This watchlist is empty — use + to add symbols.
          </div>
        )}
        {groups.map((group) => (
          <div className="axionex-watch-group" key={`${display.groupBy}:${group.group}`}>
            {display.groupBy !== "none" && (
              <div className="nexus-watch-section group/section flex h-[32px] items-center pr-2 text-muted-foreground">
                {sectionEdit?.listId === watchlist.activeId && sectionEdit.previous === group.group && display.groupBy === "custom" ? (
                  <div className="flex min-w-0 flex-1 items-center gap-1 pl-3">
                    <input autoFocus aria-label="Section name" value={sectionEdit.value} onFocus={e => e.currentTarget.select()} onChange={e => setSectionEdit({ ...sectionEdit, value: e.target.value })} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); saveSectionName(); } if (e.key === "Escape") { e.stopPropagation(); setSectionEdit(null); } }} className="h-7 min-w-0 flex-1 rounded border border-border bg-background px-2 text-xs" />
                    <button type="button" onClick={saveSectionName} className="rounded bg-secondary px-2 py-1 text-xs">Save</button>
                    <button type="button" onClick={() => setSectionEdit(null)} className="rounded px-1 py-1 text-xs hover:bg-secondary">Cancel</button>
                  </div>
                ) : (
                  <>
                    <button type="button" aria-expanded={!collapsed[group.group]} onClick={() => setCollapsed(c => ({ ...c, [group.group]: !c[group.group] }))} className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-4 text-left text-[11px] tracking-[0.4px] hover:bg-secondary">
                      <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform", collapsed[group.group] && "-rotate-90")} />
                      <span className="truncate">{group.group}</span>
                      <span className="axionex-section-count" aria-hidden="true">{group.symbols.length}</span>
                    </button>
                    {display.groupBy === "custom" && watchlist.activeList.kind === "created" && <button type="button" title="Rename section" aria-label={`Rename section ${group.group}`} onClick={() => setSectionEdit({ listId: watchlist.activeId, previous: group.group, value: group.group })} className="flex h-7 w-7 shrink-0 items-center justify-center rounded opacity-0 hover:bg-secondary focus-visible:opacity-100 group-hover/section:opacity-100"><Pencil size={13}/></button>}
                  </>
                )}
              </div>
            )}
            {!collapsed[group.group] &&
              group.symbols.map((s) => (
                <WatchRow
                  key={s}
                  symbol={s}
                  stat={stats[s]}
                  tickSize={tickSizeFor(s)}
                  narrow={compactSidebar}
                  active={s === selected}
                  display={display}
                  enabledColumns={enabledColumns}
                  onSelect={() => onSelect(s)}
                  onPrefetch={onPrefetch}
                  onRemove={() => watchlist.remove(s)}
                />
              ))}
          </div>
        ))}
        </div>
      </div>

      {/* TradingView's watchlist/details divider: a 5px ns-resize handle.
          Drag it to give the details panel more or less of the sidebar;
          dragging it to the bottom collapses the panel to its header,
          dragging it back up restores it. Double-click resets. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize details panel"
        aria-valuenow={Math.round(detailsSplit * 100)}
        aria-valuemin={12}
        aria-valuemax={85}
        tabIndex={0}
        title="Drag to resize the details panel (double-click to reset)"
        onPointerDown={beginSplitDrag}
        onDoubleClick={resetSplit}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            nudgeSplit(e.key === "ArrowUp" ? 0.04 : -0.04);
          }
        }}
        className="group relative h-[5px] shrink-0 cursor-ns-resize touch-none bg-background"
      >
        <span className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
      </div>
      <SymbolDetails
        symbol={selected}
        stat={stats[selected]}
        lastKnown={statsLastKnown}
        symbolInfo={symbolInfo}
        collapsed={detailsSplit <= 0.14}
        className="nexus-symbol-details shrink-0 overflow-y-auto"
        style={{ height: `${detailsSplit * 100}%` }}
      />
      <WatchlistsDialog key={wlSession} open={watchlistsOpen} onClose={() => setWatchlistsOpen(false)} watchlist={watchlist} />
    </div>
  );
}

/** TradingView's watchlist "…" menu: Table view, GROUP BY, CUSTOMIZE COLUMNS, SYMBOL DISPLAY. */
function WatchlistColumnsMenu({
  display,
  onChange,
}: {
  display: WatchlistDisplayPrefs;
  onChange: (next: WatchlistDisplayPrefs) => void;
}) {
  const set = (patch: Partial<WatchlistDisplayPrefs>) => onChange({ ...display, ...patch });
  const setColumn = (key: ColumnKey, value: boolean) => set({ columns: { ...display.columns, [key]: value } });
  const columnRow = (key: ColumnKey, label: string) => (
    <label className="flex h-8 cursor-pointer items-center gap-3 px-3 text-[14px] hover:bg-secondary">
      <input
        type="checkbox"
        aria-label={label}
        checked={display.columns[key]}
        onChange={(e) => setColumn(key, e.target.checked)}
        className="h-4 w-4 shrink-0 accent-primary"
      />
      {label}
    </label>
  );
  return (
    <div role="menu" aria-label="Watchlist options" className="py-1">
      <div className="flex h-[44px] items-center justify-between px-3">
        <span className="text-[14px]">Table view</span>
        <Switch checked={display.tableView} onChange={(v) => set({ tableView: v })} />
      </div>
      <MenuDivider />
      <MenuTitle>Group by</MenuTitle>
      {GROUP_BY_OPTIONS.map((o) => (
        <button
          key={o.id}
          type="button"
          role="menuitemradio"
          aria-checked={display.groupBy === o.id}
          onClick={() => set({ groupBy: o.id })}
          className={cn(
            "mx-2 flex h-8 w-[calc(100%-16px)] items-center rounded-[4px] px-2 text-left text-[14px]",
            display.groupBy === o.id ? "bg-[var(--settings-active,var(--surface-active))] font-medium text-[var(--settings-ink,var(--text-primary))]" : "hover:bg-secondary",
          )}
        >
          {o.label}
        </button>
      ))}
      <MenuDivider />
      <MenuTitle>Customize columns</MenuTitle>
      {columnRow("last", "Last")}
      {columnRow("change", "Change")}
      {columnRow("changePct", "Change %")}
      {columnRow("volume", "Volume")}
      {columnRow("extendedHours", "Extended Hours")}
      <MenuDivider />
      <MenuTitle>Symbol display</MenuTitle>
      <label className="flex h-8 cursor-pointer items-center gap-3 px-3 text-[14px] hover:bg-secondary">
        <input
          type="checkbox"
          aria-label="Logo"
          checked={display.showLogo}
          onChange={(e) => set({ showLogo: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-primary"
        />
        Logo
      </label>
      <label className="flex h-8 cursor-pointer items-center gap-3 px-3 text-[14px] hover:bg-secondary">
        <input
          type="radio"
          name="watchlist-symbol-display"
          aria-label="Symbol"
          checked={display.symbolMode === "symbol"}
          onChange={() => set({ symbolMode: "symbol" })}
          className="h-4 w-4 shrink-0 accent-primary"
        />
        Symbol
      </label>
      <label className="flex h-8 cursor-pointer items-center gap-3 px-3 text-[14px] hover:bg-secondary">
        <input
          type="radio"
          name="watchlist-symbol-display"
          aria-label="Name"
          checked={display.symbolMode === "name"}
          onChange={() => set({ symbolMode: "name" })}
          className="h-4 w-4 shrink-0 accent-primary"
        />
        Name
      </label>
    </div>
  );
}

/** Copy text to the clipboard, with a fallback for contexts without the Clipboard API. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

/** TradingView's "Watchlists" dialog: My watchlists (flagged + created) and Hotlists (US Exchanges). */
function WatchlistsDialog({
  open,
  onClose,
  watchlist,
}: {
  open: boolean;
  onClose: () => void;
  watchlist: ReturnType<typeof useWatchlist>;
}) {
  const [tab, setTab] = useState<"mine" | "hotlists">("mine");
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState<{ mode: "create" | "rename"; value: string } | null>(null);
  // Two-step delete confirm (a list id, or null): first click arms it,
  // second click deletes. No list is ever deleted on a single stray click.
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const active = watchlist.activeList;
  const flagged = watchlist.lists.filter((l) => l.kind === "flagged");
  const created = watchlist.lists.filter((l) => l.kind === "created");
  const hotlists = watchlist.lists.filter((l) => l.kind === "hotlist");
  const editable = active.kind !== "hotlist";
  const [savingName, setSavingName] = useState(false);
  const countLabel = (l: { sections: { symbols: string[] }[] }) => {
    const n = l.sections.reduce((a, s) => a + s.symbols.length, 0);
    return `${n} symbol${n === 1 ? "" : "s"}`;
  };
  const pick = (id: string) => {
    watchlist.setActive(id);
    onClose();
  };
  const doDelete = (id: string, name: string) => {
    if (watchlist.deleteList(id)) {
      toast.success("Watchlist deleted", `${name} was deleted`);
    } else {
      toast.warning("Could not delete list", "Hotlists never delete, and the last watchlist is kept.");
    }
    setConfirmDelete(null);
  };
  const listRow = (l: { id: string; name: string; kind: string; sections: { symbols: string[] }[] }) => {
    const deletable = l.kind !== "hotlist";
    const confirming = confirmDelete === l.id;
    return (
      <div
        key={l.id}
        className={cn(
          "group flex h-[40px] w-full items-center justify-between rounded px-1 text-left text-[14px] hover:bg-secondary",
          l.id === active.id && "bg-secondary",
        )}
      >
        <button
          type="button"
          onClick={() => pick(l.id)}
          className="flex h-full min-w-0 flex-1 items-center justify-between gap-2 rounded px-2"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium">{l.name}</span>
            {l.id === active.id && <span className="shrink-0 text-[12px] text-muted-foreground">Current</span>}
          </span>
          <span className="shrink-0 text-[13px] text-muted-foreground">{countLabel(l)}</span>
        </button>
        {deletable && (
          <button
            type="button"
            title={confirming ? "Click again to delete" : `Delete ${l.name}`}
            aria-label={confirming ? `Confirm delete ${l.name}` : `Delete ${l.name}`}
            onClick={() => (confirming ? doDelete(l.id, l.name) : setConfirmDelete(l.id))}
            onBlur={() => {
              if (confirming) setConfirmDelete(null);
            }}
            className={cn(
              "flex h-[28px] shrink-0 items-center justify-center rounded px-2 text-[12px]",
              confirming ? "bg-destructive font-medium text-destructive-foreground" : "text-muted-foreground opacity-0 hover:bg-secondary hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100",
            )}
          >
            {confirming ? "Delete?" : <Trash2 className="h-4 w-4" />}
          </button>
        )}
      </div>
    );
  };
  const listText = (l: typeof active) =>
    [l.name, ...l.sections.flatMap((s) => (s.symbols.length > 0 ? [`[${s.section}]`, ...s.symbols] : []))].join("\n");
  const shareLink = (l: typeof active) => {
    const symbols = l.sections.flatMap((s) => s.symbols).join(",");
    const first = l.sections.flatMap((s) => s.symbols)[0];
    const url = new URL(`${window.location.origin}/chart/`);
    if (first) url.searchParams.set("symbol", first);
    if (symbols) url.searchParams.set("watchlist", symbols);
    return url.toString();
  };
  const doUpload = async (file: File) => {
    const text = await file.text();
    const { known, skipped } = parseUpload(text);
    const added = watchlist.uploadSymbols(known);
    if (added > 0) toast.success("List uploaded", `${added} symbol${added === 1 ? "" : "s"} added to ${active.name}`);
    else toast.warning("Nothing added", known.length === 0 ? "No symbols in the file are known to the app." : "Those symbols are already in the list.");
    if (skipped.length > 0) toast.warning("Some lines skipped", `${skipped.length} line${skipped.length === 1 ? "" : "s"} are not symbols the app knows.`);
  };
  const saveEditing = async () => {
    if (!editing || savingName) return;
    if (editing.mode === "create") {
      const id = watchlist.createList(editing.value);
      if (id) toast.success("Watchlist created", editing.value.trim());
      else { toast.warning("Could not create list", "Enter a name that is not already used."); return; }
    } else {
      setSavingName(true);
      try {
        if (!await watchlist.renameList(active.id, editing.value)) { toast.warning("Rename not confirmed", "Use a unique name and check cloud connectivity."); return; }
      } finally { setSavingName(false); }
    }
    setEditing(null);
  };
  return (
    <Modal open={open} title="Watchlists" onClose={onClose} width={560}>
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3">
        {(["mine", "hotlists"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={cn(
              "h-[40px] px-3 text-[14px]",
              tab === t ? "border-b-2 border-foreground font-semibold" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t === "mine" ? "My watchlists" : "Hotlists"}
          </button>
        ))}
        <div className="flex-1" />
        <Popover
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          align="right"
          className="min-w-[220px]"
          trigger={
            <button
              type="button"
              title="List menu"
              aria-label="List menu"
              onClick={() => {
                // An armed delete inside the menu must not survive the menu
                // closing (or reopening): toggling the menu disarms it.
                setConfirmDelete(null);
                setMenuOpen((v) => !v);
              }}
              className="flex h-[34px] w-[34px] items-center justify-center rounded hover:bg-secondary"
            >
              <Ellipsis className="h-[20px] w-[20px]" strokeWidth={1.25} />
            </button>
          }
        >
          <MenuItem icon={<Plus className="h-4 w-4" />} onClick={() => { setEditing({ mode: "create", value: "" }); setMenuOpen(false); }}>
            Create new list
          </MenuItem>
          <MenuItem icon={<Copy className="h-4 w-4" />} onClick={() => { watchlist.copyList(active.id); toast.success("List copied", `${active.name} copy created`); setMenuOpen(false); }}>
            Make a copy
          </MenuItem>
          <MenuItem
            icon={<Upload className="h-4 w-4" />}
            disabled={!editable}
            onClick={() => { fileRef.current?.click(); setMenuOpen(false); }}
          >
            Upload list
          </MenuItem>
          <MenuItem
            icon={<Pencil className="h-4 w-4" />}
            disabled={active.kind !== "created"}
            onClick={() => { setEditing({ mode: "rename", value: active.name }); setMenuOpen(false); }}
          >
            Rename
          </MenuItem>
          <MenuItem
            icon={<ListPlus className="h-4 w-4" />}
            disabled={!editable}
            onClick={() => { watchlist.addSection(active.id); toast.success("Section added", `${active.name} has a new section`); setMenuOpen(false); }}
          >
            Add section
          </MenuItem>
          <MenuItem
            icon={<Trash2 className="h-4 w-4" />}
            disabled={!editable}
            onClick={() => { watchlist.clearList(active.id); toast.warning("List cleared", `${active.name} is now empty`); setMenuOpen(false); }}
          >
            Clear list
          </MenuItem>
          <MenuItem
            icon={<Trash2 className="h-4 w-4" />}
            disabled={!editable}
            onClick={() => {
              if (confirmDelete === active.id) {
                doDelete(active.id, active.name);
                setMenuOpen(false);
              } else {
                setConfirmDelete(active.id);
              }
            }}
          >
            {confirmDelete === active.id ? "Click again to delete" : "Delete list"}
          </MenuItem>
          <MenuDivider />
          <MenuItem
            icon={<Share2 className="h-4 w-4" />}
            onClick={() => { void copyText(listText(active)).then((ok) => toast[ok ? "success" : "error"](ok ? "List copied" : "Could not copy", ok ? `${active.name} is on the clipboard` : "Clipboard access was denied")); setMenuOpen(false); }}
          >
            Share list
          </MenuItem>
          <MenuItem
            icon={<Link2 className="h-4 w-4" />}
            onClick={() => { void copyText(shareLink(active)).then((ok) => toast[ok ? "success" : "error"](ok ? "Link copied" : "Could not copy", ok ? "A link to this list is on the clipboard" : "Clipboard access was denied")); setMenuOpen(false); }}
          >
            Copy link
          </MenuItem>
        </Popover>
        <input
          ref={fileRef}
          type="file"
          accept=".txt,.csv"
          aria-label="Upload watchlist file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void doUpload(f);
            e.target.value = "";
          }}
        />
      </div>
      {editing && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-3">
          <input
            autoFocus
            aria-label={editing.mode === "create" ? "New list name" : "List name"}
            value={editing.value}
            disabled={savingName}
            onFocus={e => e.currentTarget.select()}
            placeholder="List name"
            onChange={(e) => setEditing({ ...editing, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); void saveEditing(); }
              if (e.key === "Escape" && !savingName) { e.stopPropagation(); setEditing(null); }
            }}
            className="h-9 min-w-0 flex-1 rounded border border-border bg-background px-3 text-[14px] outline-none focus:border-foreground"
          />
          <button type="button" disabled={savingName} onClick={() => void saveEditing()} className="flex h-9 items-center rounded bg-[var(--accent-primary)] px-4 text-[14px] font-medium text-[var(--text-on-accent)]">
            Save
          </button>
          <button type="button" disabled={savingName} onClick={() => setEditing(null)} className="flex h-9 items-center rounded px-3 text-[14px] hover:bg-secondary">
            Cancel
          </button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {tab === "mine" ? (
          <>
            <MenuTitle>Flagged lists</MenuTitle>
            {flagged.map(listRow)}
            <MenuTitle>Created lists</MenuTitle>
            {created.map(listRow)}
            {created.length === 0 && <div className="px-3 py-2 text-[13px] text-muted-foreground">No created lists yet.</div>}
            {!editable && (
              <div className="px-3 pt-2 text-[12px] text-muted-foreground">
                The current list is a hotlist: Rename, Upload, Add section and Clear list are disabled — make a copy first.
              </div>
            )}
          </>
        ) : (
          <>
            <MenuTitle>US Exchanges</MenuTitle>
            {HOTLIST_NAMES.map((name) => {
              const l = hotlists.find((h) => h.name === name);
              return l ? listRow(l) : null;
            })}
            <div className="px-3 pt-3 text-[12px] leading-relaxed text-muted-foreground">
              Hotlists are static presets — the app has no live screener, so membership does not mean a symbol is
              gaining or losing today. Quotes update live where the app can fetch them; rows without a quote show "—".
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** The price with its changed trailing digits coloured, as TradingView's watchlist does on a tick. */
function TickPrice({ value, digits }: { value: number; digits: number }) {
  const text = fmt(value, digits);
  const [prev, setPrev] = useState({ value, text, dir: 0, split: text.length });
  if (prev.value !== value) {
    // Compare with the previous rendering: colour from the first digit that changed.
    let i = 0;
    while (i < text.length && text[i] === prev.text[i]) i++;
    setPrev({ value, text, dir: value > prev.value ? 1 : -1, split: i });
  }
  const tone = prev.dir > 0 ? "text-success" : prev.dir < 0 ? "text-destructive" : "";
  return (
    <>
      {text.slice(0, prev.split)}
      <span className={tone}>{text.slice(prev.split)}</span>
    </>
  );
}

function WatchRow({
  symbol,
  stat,
  tickSize,
  narrow = false,
  active,
  display,
  enabledColumns,
  onSelect,
  onPrefetch,
  onRemove,
}: {
  symbol: string;
  stat?: QuoteStats;
  /** Tick size from the already-resolved symbol list (never a per-row resolve). */
  tickSize?: number;
  /** Narrow sidebar: the flag is hidden so it cannot overlap the price. */
  narrow?: boolean;
  active: boolean;
  display: WatchlistDisplayPrefs;
  enabledColumns: readonly { key: ColumnKey; label: string; width: number }[];
  onSelect: () => void;
  onPrefetch?: (symbol: string) => void;
  onRemove: () => void;
}) {
  const ticker = displayTicker(symbol);
  const prefetch = () => {
    if (!active) onPrefetch?.(symbol);
  };
  const tone = (value: number | undefined) => value == null || value === 0 ? "" : value > 0 ? "text-success" : "text-destructive";
  // Full ticking precision per row: the single shared digit rule
  // (`priceDigitsFor`) — the symbol's tick size and name give the
  // decimals, so EURUSD shows "1.08723" and XAUUSD shows 3 decimals
  // like the chart, never the magnitude heuristic's 3 / 2.
  const d = stat ? priceDigitsFor({ tickSize, symbol }, stat.last) : 2;
  const label = display.symbolMode === "name" ? displayNameFor(symbol) : ticker;
  const cell = (key: ColumnKey) => {
    switch (key) {
      case "last":
        return stat ? <TickPrice value={stat.last} digits={d} /> : "—";
      case "change":
        // A missing change is unknown, never 0.00 or NaN.
        return stat?.change != null ? `${stat.change < 0 ? "−" : ""}${fmt(Math.abs(stat.change), d)}` : "—";
      case "changePct":
        return stat?.changePct != null ? `${stat.changePct < 0 ? "−" : ""}${Math.abs(stat.changePct).toFixed(2)}%` : "—";
      case "volume":
        // Deriv/Yahoo return no volume for FX; the app never invents one.
        return stat?.volume != null ? compact(stat.volume) : "—";
      case "extendedHours":
        // The relay serves no extended-hours quote — honest "—", never a guess.
        return "—";
    }
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") prefetch();
      }}
      onPointerDown={prefetch}
      onFocus={(event) => { if (event.currentTarget === event.target && event.currentTarget.matches(":focus-visible")) prefetch(); }}
      onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onSelect(); } }}
      title={symbol}
      aria-current={active ? "true" : undefined}
      data-nexus-watch-row=""

      className={cn(
        "group relative grid cursor-default items-center rounded-[4px] text-[13px] tabular-nums",
        display.tableView ? "h-[26px]" : "h-[30px]",
        active ? "bg-secondary ring-1 ring-inset ring-border" : "hover:bg-secondary",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5 overflow-hidden pl-1">
        {display.showLogo && !narrow && <SymbolFlags symbol={symbol} size={18} />}
        <span className="nexus-watch-symbol truncate" title={label}>{label}</span>
      </span>
      {enabledColumns.map((c) => (
        <span
          key={c.key}
          className={cn("nexus-watch-value min-w-0 truncate pr-2 text-right", c.key === "change" ? tone(stat?.change) : c.key === "changePct" ? tone(stat?.changePct) : "")}
          title={c.key === "last" && stat ? fmt(stat.last, d) : typeof cell(c.key) === "string" ? String(cell(c.key)) : undefined}
        >
          {cell(c.key)}
        </span>
      ))}
      <button
        type="button"
        title="Remove from watchlist"
        aria-label={`Remove ${ticker} from watchlist`}
        onClick={(e) => { e.stopPropagation(); onRemove(); }}
        className="mx-auto flex h-6 w-6 items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground focus-visible:opacity-100"
      >
        <Trash2 className="h-4 w-4" strokeWidth={1.25} />
      </button>
    </div>
  );
}

function compact(v: number): string {
  if (v >= 1e12) return `${(v / 1e12).toFixed(2)} T`;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)} B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)} M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(2)} K`;
  return v.toFixed(0);
}

/**
 * The symbol detail card, rebuilt to look and work like real TradingView's
 * detail card.
 *
 * Order (TradingView's): header (logo + symbol, description, exchange,
 * category), big price + change, "Market open", then the sections in
 * TradingView's "..." menu order — Bid & Ask, Volume, Price ranges,
 * Valuation history, Market breadth, Performance, Seasonals, Community,
 * Latest news, Notes, Key stats, Pricing model, Earnings, Dividends,
 * Financials, Technicals, Analysts, Bonds, Profile. The "..." menu
 * toggles each section with a checkbox; the toggles persist in the
 * existing chart-preferences store, defaulting to TradingView's own
 * defaults (see `detailSections.ts`).
 *
 * DATA RULES: every number comes from the live relay. Bid/ask, volume,
 * open/high/low/prev-close come from the live quote (`QuoteStats`);
 * the 52-week range, performance % and seasonals are computed from real
 * daily history bars (`useSymbolDaily`, /history 1d, 1200 bars); the
 * 30-day average volume is the mean of the last 30 daily volumes. A
 * section whose data is genuinely unavailable shows an honest empty
 * state — never an invented, estimated or hardcoded number. The exchange
 * is the exchange of the CONNECTION currently serving the symbol,
 * resolved per symbol from that connection's own data (Prtha, 30 Nov
 * 2026 — corrected: NOT about OANDA; TradingView connection vs backup
 * connection): TradingView's listing exchange in relay mode, the backup
 * provider's own record or venue name in backup mode — see
 * `detailExchangeLabel` in `src/market/exchangeLabel.ts`.
 */

/** TradingView renders the last (pip) digit of a forex price superscript — 1.0875⁰, 1.0874². */
function PipPrice({ value, digits }: { value: number; digits: number }) {
  const text = fmtPrice(value, digits);
  if (digits < 3) return <>{text}</>;
  return (
    <>
      {text.slice(0, -1)}
      <sup className="text-[0.62em] leading-none">{text.slice(-1)}</sup>
    </>
  );
}

/** A horizontal range bar with min/max labels and a marker at the current price. */
function RangeBar({
  label,
  low,
  high,
  value,
  digits,
}: {
  label: string;
  low: number;
  high: number;
  value: number;
  digits: number;
}) {
  const span = high - low;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((value - low) / span) * 100)) : 50;
  return (
    <div>
      <div className="flex items-baseline justify-between text-[13px]">
        <span className="text-muted-foreground">{label}</span>
        <span className="font-medium tabular-nums">
          <PipPrice value={low} digits={digits} /> – <PipPrice value={high} digits={digits} />
        </span>
      </div>
      <div className="relative mt-1.5 h-[6px] rounded-full bg-secondary">
        <div className="absolute inset-y-0 left-0 rounded-full bg-primary/40" style={{ width: `${pct}%` }} />
        <div
          className="absolute top-1/2 h-[10px] w-[2px] -translate-x-1/2 -translate-y-1/2 rounded bg-foreground"
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
}

const SEASONAL_COLORS = ["var(--accent-primary)", "var(--market-warn)", "var(--market-bull)"];

/** TradingView's Technicals gauge: a semicircular dial whose needle points
    at the summary rating (Strong sell → Strong buy). */
function TechnicalsGauge({ rating }: { rating: "Strong buy" | "Buy" | "Neutral" | "Sell" | "Strong sell" }) {
  const order = ["Strong sell", "Sell", "Neutral", "Buy", "Strong buy"] as const;
  const idx = order.indexOf(rating);
  // Needle angle: -90° (Strong sell) → +90° (Strong buy).
  const angle = -90 + idx * 45;
  const rad = (angle * Math.PI) / 180;
  const cx = 100;
  const cy = 80;
  const r = 55;
  const nx = cx + r * Math.sin(rad);
  const ny = cy - r * Math.cos(rad);
  const color = idx <= 1 ? "var(--market-bear)" : idx === 2 ? "var(--text-muted)" : "var(--market-bull)";
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 200 92" className="w-[200px]" role="img" aria-label={`Technicals summary: ${rating}`}>
        <path d="M 30 80 A 70 70 0 0 1 100 10" fill="none" stroke="var(--market-bear)" strokeWidth="10" strokeLinecap="round" opacity="0.85" />
        <path d="M 100 10 A 70 70 0 0 1 170 80" fill="none" stroke="var(--market-bull)" strokeWidth="10" strokeLinecap="round" opacity="0.85" />
        <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx={cx} cy={cy} r="5" fill="currentColor" />
      </svg>
      <div className="text-[17px] font-semibold" style={{ color }}>
        {rating}
      </div>
    </div>
  );
}

/**
 * Daily-history empty state, shared by the four sections that need daily
 * bars (52-week range, Performance, Seasonals, Technicals). While the
 * load is in flight it says Loading; once it has failed it says so
 * honestly — the query auto-retries every 5s until bars arrive, and the
 * Retry button forces one now. The "not enough yet" line is only for
 * the case where the load succeeded but returned too few bars.
 */
function DailyHistoryEmpty({
  loading,
  error,
  onRetry,
  loadingText,
  emptyText,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  loadingText: string;
  emptyText: string;
}) {
  if (loading) return <p className="text-[13px] text-muted-foreground">{loadingText}</p>;
  if (error) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-[13px] text-muted-foreground">Daily history couldn&apos;t load — retrying…</p>
        <button
          type="button"
          onClick={onRetry}
          className="flex h-[26px] items-center rounded-full bg-secondary px-3 text-[12px] text-muted-foreground hover:text-foreground"
        >
          Retry
        </button>
      </div>
    );
  }
  return <p className="text-[13px] text-muted-foreground">{emptyText}</p>;
}

/** Seasonals: one close-per-day line per calendar year (last 3 years with enough history). */
function SeasonalsChart({
  bars,
  large = false,
  loading = false,
  error = null,
  onRetry,
}: {
  bars: Parameters<typeof seasonalLines>[0];
  large?: boolean;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}) {
  const years = useMemo(() => seasonalLines(bars), [bars]);
  if (!years) {
    return (
      <DailyHistoryEmpty
        loading={loading}
        error={error}
        onRetry={onRetry ?? (() => undefined)}
        loadingText="Loading seasonals…"
        emptyText="Seasonals need at least two years of daily history — the live feed has not returned enough yet."
      />
    );
  }
  const all = years.flatMap((y) => y.points.map((p) => p.y));
  const min = Math.min(...all);
  const max = Math.max(...all);
  const span = max - min || 1;
  const W = 320;
  const H = large ? 220 : 120;
  const padX = 6;
  const padTop = 8;
  const padBottom = 18;
  const toX = (x: number) => padX + x * (W - padX * 2);
  const toY = (y: number) => padTop + (1 - (y - min) / span) * (H - padTop - padBottom);
  const pathFor = (points: { x: number; y: number }[]) =>
    points.map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.x).toFixed(1)},${toY(p.y).toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Seasonal price lines by year">
        {[0, 1, 2, 3].map((i) => (
          <line
            key={i}
            x1={padX}
            x2={W - padX}
            y1={padTop + ((H - padTop - padBottom) * i) / 3}
            y2={padTop + ((H - padTop - padBottom) * i) / 3}
            stroke="currentColor"
            strokeOpacity={0.12}
            strokeWidth={1}
          />
        ))}
        {years.map((y, i) => (
          <path
            key={y.year}
            d={pathFor(y.points)}
            fill="none"
            stroke={SEASONAL_COLORS[i % SEASONAL_COLORS.length]}
            strokeWidth={1.5}
          />
        ))}
        <text x={padX} y={H - 4} fontSize={9} fill="currentColor" opacity={0.55}>
          Jan
        </text>
        <text x={W / 2 - 8} y={H - 4} fontSize={9} fill="currentColor" opacity={0.55}>
          Jul
        </text>
        <text x={W - padX - 16} y={H - 4} fontSize={9} fill="currentColor" opacity={0.55}>
          Dec
        </text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-3">
        {years.map((y, i) => (
          <span key={y.year} className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <span
              className="inline-block h-[8px] w-[8px] rounded-full"
              style={{ backgroundColor: SEASONAL_COLORS[i % SEASONAL_COLORS.length] }}
            />
            {y.year}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Sections the relay cannot feed at all — the honest empty state, never invented data. */
const UNAVAILABLE_SECTION_NOTE: Partial<Record<DetailSectionId, string>> = {
  notes: "Notes are not available yet.",
  latestNews: "Latest news is not available yet.",
};

function SectionShell({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-border/60 px-3 py-3">
      <h3 className="mb-2 text-[13px] font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

export function SymbolDetails({
  symbol,
  stat: statProp,
  lastKnown: lastKnownProp,
  symbolInfo,
  className,
  style,
  collapsed = false,
}: {
  symbol: string;
  stat?: QuoteStats;
  /** True when `stat` is a last-known (cached) value, from the watchlist's own poll. */
  lastKnown?: boolean;
  symbolInfo?: Symbol;
  className?: string;
  style?: React.CSSProperties;
  /** Dragged to the bottom: header only, like TradingView's collapsed panel. */
  collapsed?: boolean;
}) {
  const prefs = useChartPreferences();
  // The caller may pass the watchlist's already-fetched stats; otherwise
  // this component polls useQuoteStats itself — either way the numbers
  // come from the relay adapter's getStats, never a second data path.
  const { stats: fetchedStats, lastKnown: fetchedLastKnown } = useQuoteStats([symbol]);
  const stat = statProp ?? fetchedStats[symbol];
  // The label follows whichever stats are actually displayed: the
  // watchlist's staleness when its stat is shown, this component's own
  // poll when it falls back to that.
  const lastKnown = statProp ? (lastKnownProp ?? false) : fetchedLastKnown;
  const { bars, loading: dailyLoading, error: dailyError, refetch: refetchDaily } = useSymbolDaily(symbol);
  const [menuOpen, setMenuOpen] = useState(false);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [seasonalsExpanded, setSeasonalsExpanded] = useState(false);
  const [technicalsExpanded, setTechnicalsExpanded] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const parsed = parseId(symbol);
  const ticker = parsed.ticker;
  // The quote currency, only when the ticker itself carries it
  // (EURUSD → USD, USDJPY → JPY, BTCUSDT → USDT); never guessed for
  // symbols whose quote currency the id does not state.
  const quoteCurrency = /^[A-Z]{6}$/.test(ticker)
    ? ticker.slice(3)
    : /USDT$/.test(ticker)
      ? "USDT"
      : /USDC$/.test(ticker)
        ? "USDC"
        : "";
  // TradingView-style display name where the app has one, else the
  // feed's description, else the bare ticker — never invented.
  const description = displayNameFor(symbol) || symbolInfo?.displayName || ticker;
  const category = symbolInfo?.category
    ? symbolInfo.category.charAt(0).toUpperCase() + symbolInfo.category.slice(1).toLowerCase()
    : symbolTypeOf(symbol);
  // The exchange is the exchange of the CONNECTION currently serving the
  // symbol, resolved per symbol from that connection's own data (see
  // detailExchangeLabel): TradingView's listing exchange in relay mode
  // (NASDAQ for AAPL; the FX bucket canonicalized from TV's search),
  // the backup provider's own record or venue name in backup mode.
  const provider = useActiveProvider(symbol);
  const canonical = useCanonicalListingExchange(symbol, symbolInfo?.listedExchange ?? null, provider);
  const providerDisplayName =
    provider != null
      ? (feedManifest(provider)?.name ?? backupFeedManifest(provider)?.name ?? null)
      : null;
  const exchange = detailExchangeLabel(provider, {
    listedExchange: symbolInfo?.listedExchange ?? null,
    recordExchange: symbolInfo?.exchange ?? null,
    canonicalExchange: canonical.exchange,
    providerDisplayName,
  });

  const digits = stat ? priceDigitsFor({ tickSize: symbolInfo?.tickSize, symbol }, stat.last) : 5;
  // A missing change is unknown, never a fabricated 0.00%.
  const change = stat?.change;
  const changePct = stat?.changePct;
  const hasChange = change != null && changePct != null;
  const isNegative = change != null && change < 0;
  const isPositive = change != null && change > 0;
  const changeText =
    stat != null && change != null && changePct != null
      ? `${change > 0 ? "+" : ""}${fmtSigned(change, digits)} (${changePct > 0 ? "+" : ""}${fmtSignedPct(changePct)})`
      : null;
  const changeClass = isNegative
    ? "text-[var(--market-bear)]"
    : isPositive
      ? "text-[var(--market-bull)]"
      : "text-muted-foreground";

  const perf = useMemo(() => performancePct(bars), [bars]);
  const range52 = useMemo(() => fiftyTwoWeekRange(bars), [bars]);
  const avgVol30 = useMemo(() => averageVolume30d(bars), [bars]);

  const toggleSection = (id: DetailSectionId) => {
    const next = { ...(prefs.detailSections ?? {}), [id]: !isDetailSectionOn(prefs.detailSections, id) };
    updateChartPreferences({ detailSections: next });
  };

  const on = (id: DetailSectionId) => isDetailSectionOn(prefs.detailSections, id);
  const hasDaily = bars.length > 0;
  const technicals = useMemo(() => technicalSummary(bars), [bars]);

  // Per-symbol notes, stored in chart preferences (synced like every
  // other setting) and shown in the Notes section.
  const notes = useMemo(() => parseSymbolNotes(prefs.symbolNotes), [prefs.symbolNotes]);
  const savedNote = notes[symbol] ?? "";
  const saveNote = () => {
    const text = noteDraft.trim();
    const next = { ...notes };
    if (text) next[symbol] = text.slice(0, 1000);
    else delete next[symbol];
    updateChartPreferences({ symbolNotes: JSON.stringify(next) });
    if (text && !on("notes")) toggleSection("notes");
    setNoteOpen(false);
  };
  const deleteNote = () => {
    const next = { ...notes };
    delete next[symbol];
    updateChartPreferences({ symbolNotes: JSON.stringify(next) });
  };

  // TradingView's community page for this symbol, from the canonical
  // listing exchange — the "Browse community posts" button links there.
  // FX/FX_IDC are buckets, not exchanges, so they never build a link.
  const communityUrl =
    canonical.exchange && /^[A-Z]{2,}$/.test(canonical.exchange) && canonical.exchange !== "FX" && canonical.exchange !== "FX_IDC"
      ? `https://www.tradingview.com/symbols/${canonical.exchange}-${ticker}/community/`
      : null;

  // The Metrics (ANALYSIS) dock jumps to a section: turn it on if it is
  // off, then scroll it into view inside this panel.
  const scrollToSection = (id: DetailSectionId) => {
    setMetricsOpen(false);
    if (!on(id)) toggleSection(id);
    requestAnimationFrame(() => {
      try {
        panelRef.current
          ?.querySelector(`[data-detail-section="${id}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch {
        // Scrolling is best-effort; the section is already turned on.
      }
    });
  };
  const metricsItems: { id: DetailSectionId; label: string }[] = [
    { id: "technicals", label: "Technicals" },
    { id: "seasonals", label: "Seasonals" },
    { id: "latestNews", label: "News" },
    { id: "community", label: "Community" },
  ];

  // One section's body, by id. Data sections render their real numbers;
  // the rest say so honestly — never an invented number.
  const renderDetailSection = (id: DetailSectionId): React.ReactNode => {
    switch (id) {
      case "bidAsk":
        return (
          <SectionShell title="Bid & Ask">
            {stat?.bid != null && stat?.ask != null ? (
              <div className="flex gap-2">
                <span className="flex-1 rounded-[4px] bg-secondary px-2 py-1.5 text-[13px]">
                  <span className="mr-1.5 text-muted-foreground">Bid</span>
                  <span className="font-medium tabular-nums">
                    <PipPrice value={stat.bid} digits={digits} />
                  </span>
                </span>
                <span className="flex-1 rounded-[4px] bg-secondary px-2 py-1.5 text-[13px]">
                  <span className="mr-1.5 text-muted-foreground">Ask</span>
                  <span className="font-medium tabular-nums">
                    <PipPrice value={stat.ask} digits={digits} />
                  </span>
                </span>
              </div>
            ) : (
              <p className="text-[13px] text-muted-foreground">Bid/Ask is not available for this symbol.</p>
            )}
          </SectionShell>
        );
      case "volume":
        return (
          <SectionShell title="Volume">
            <div className="flex items-baseline justify-between text-[13px]">
              <span className="text-muted-foreground">Volume</span>
              <span className="font-medium tabular-nums">
                {stat?.volume != null ? compactVolume(stat.volume) : "N/A"}
              </span>
            </div>
            <div className="mt-1 flex items-baseline justify-between text-[13px]">
              <span className="text-muted-foreground">Avg. volume (30D)</span>
              <span className="font-medium tabular-nums">
                {avgVol30 != null ? compactVolume(avgVol30) : "N/A"}
              </span>
            </div>
            {stat?.volume != null && avgVol30 != null && avgVol30 > 0 && (
              <div className="mt-2 h-[6px] overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary/60"
                  style={{ width: `${Math.min(100, (stat.volume / avgVol30) * 100)}%` }}
                />
              </div>
            )}
          </SectionShell>
        );
      case "priceRanges":
        return (
          <SectionShell title="Price ranges">
            <div className="flex flex-col gap-3">
              {stat?.low != null && stat?.high != null ? (
                <RangeBar label="Day's range" low={stat.low} high={stat.high} value={stat.last} digits={digits} />
              ) : (
                <p className="text-[13px] text-muted-foreground">Day&apos;s range is not available for this symbol.</p>
              )}
              {range52 ? (
                <RangeBar label="52wk range" low={range52.low} high={range52.high} value={stat?.last ?? range52.high} digits={digits} />
              ) : (
                <DailyHistoryEmpty
                  loading={dailyLoading}
                  error={dailyError}
                  onRetry={refetchDaily}
                  loadingText="Loading 52-week range…"
                  emptyText="52-week range needs a year of daily history — the live feed has not returned enough yet."
                />
              )}
            </div>
          </SectionShell>
        );
      case "performance":
        return (
          <SectionShell title="Performance">
            {hasDaily ? (
              <div className="grid grid-cols-3 gap-1.5">
                {PERF_WINDOWS.map(({ key, label }) => {
                  const value: number | null = perf[key];
                  return (
                    <div key={key} className="rounded-[4px] bg-secondary px-2 py-1.5 text-center">
                      <div className="text-[11px] text-muted-foreground">{label}</div>
                      <div
                        className={`text-[13px] font-medium tabular-nums ${
                          value == null ? "text-muted-foreground" : value < 0 ? "text-[var(--market-bear)]" : "text-[var(--market-bull)]"
                        }`}
                      >
                        {value == null ? "—" : fmtSignedPct(value)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <DailyHistoryEmpty
                loading={dailyLoading}
                error={dailyError}
                onRetry={refetchDaily}
                loadingText="Loading performance…"
                emptyText="Performance needs daily history — the live feed has not returned any yet."
              />
            )}
          </SectionShell>
        );
      case "seasonals":
        return (
          <SectionShell title="Seasonals">
            <SeasonalsChart bars={bars} large={seasonalsExpanded} loading={dailyLoading} error={dailyError} onRetry={refetchDaily} />
            <button
              type="button"
              onClick={() => setSeasonalsExpanded((v) => !v)}
              className="mx-auto mt-2 flex h-[26px] items-center rounded-full bg-secondary px-3 text-[12px] text-muted-foreground hover:text-foreground"
            >
              {seasonalsExpanded ? "Less seasonals" : "More seasonals"}
            </button>
          </SectionShell>
        );
      case "technicals":
        return (
          <SectionShell title="Technicals">
            {technicals ? (
              <div>
                <TechnicalsGauge rating={technicals.rating} />
                <div className="mt-2 text-center text-[13px] text-muted-foreground">
                  Oscillators {technicals.oscillators.buy} buy · {technicals.oscillators.sell} sell ·{" "}
                  {technicals.oscillators.neutral} neutral — Moving averages {technicals.movingAverages.buy} buy ·{" "}
                  {technicals.movingAverages.sell} sell · {technicals.movingAverages.neutral} neutral
                </div>
                {technicalsExpanded && (
                  <div className="mt-3 flex flex-col gap-1">
                    {technicals.signals.map((sig) => (
                      <div key={sig.name} className="flex items-baseline justify-between text-[13px]">
                        <span className="text-muted-foreground">{sig.name}</span>
                        <span className="tabular-nums">
                          <span className="mr-2 font-medium">{sig.display}</span>
                          <span
                            className={
                              sig.signal === "buy"
                                ? "text-[var(--market-bull)]"
                                : sig.signal === "sell"
                                  ? "text-[var(--market-bear)]"
                                  : "text-muted-foreground"
                            }
                          >
                            {sig.signal === "buy" ? "Buy" : sig.signal === "sell" ? "Sell" : "Neutral"}
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setTechnicalsExpanded((v) => !v)}
                  className="mx-auto mt-2 flex h-[26px] items-center rounded-full bg-secondary px-3 text-[12px] text-muted-foreground hover:text-foreground"
                >
                  {technicalsExpanded ? "Less technicals" : "More technicals"}
                </button>
              </div>
            ) : (
              <DailyHistoryEmpty
                loading={dailyLoading}
                error={dailyError}
                onRetry={refetchDaily}
                loadingText="Loading technicals…"
                emptyText="Technicals need daily history — the live feed has not returned enough yet."
              />
            )}
          </SectionShell>
        );
      case "notes":
        return (
          <SectionShell title="Notes">
            {savedNote ? (
              <div>
                <p className="whitespace-pre-wrap text-[13px]">{savedNote}</p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setNoteDraft(savedNote);
                      setNoteOpen(true);
                    }}
                    className="rounded px-2 py-1 text-[12px] text-muted-foreground hover:bg-secondary"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={deleteNote}
                    className="rounded px-2 py-1 text-[12px] text-muted-foreground hover:bg-secondary"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                No notes yet — use Add note to write one for this symbol.
              </p>
            )}
          </SectionShell>
        );
      case "community":
        return (
          <SectionShell title="Community">
            {communityUrl ? (
              <a
                href={communityUrl}
                target="_blank"
                rel="noreferrer"
                className="flex h-[34px] items-center justify-center gap-1.5 rounded-[4px] bg-secondary text-[13px] font-medium hover:bg-secondary/70"
              >
                Browse community posts ›
              </a>
            ) : (
              <p className="text-[13px] text-muted-foreground">Community posts are not available for this symbol.</p>
            )}
          </SectionShell>
        );
      default: {
        const def = DETAIL_SECTIONS.find((s) => s.id === id);
        return (
          <SectionShell title={def?.label ?? id}>
            <p className="text-[13px] text-muted-foreground">
              {UNAVAILABLE_SECTION_NOTE[id] ?? "Not available from the live feed."}
            </p>
          </SectionShell>
        );
      }
    }
  };

  // Collapsed (divider dragged to the bottom): header only, like
  // TradingView's collapsed panel. The header controls stay usable so
  // the panel can be opened again from here.
  const header = (
    <div className="flex items-start justify-between gap-2 px-3 pt-3">
      <div className="flex min-w-0 items-center gap-2">
        <SymbolFlags symbol={symbol} size={32} />
        <div className="min-w-0">
          <div className="truncate text-[16px] font-semibold leading-tight">{ticker}</div>
          <div className="line-clamp-2 text-[13px] leading-snug text-muted-foreground">
            {description}
            {exchange ? ` · ${exchange}` : ""}
          </div>
          <div className="truncate text-[13px] text-muted-foreground">{category}</div>
        </div>
      </div>
      <div className="flex shrink-0 items-center">
        <Popover
          open={metricsOpen}
          onClose={() => setMetricsOpen(false)}
          align="right"
          className="w-[200px]"
          trigger={
            <button
              type="button"
              title="Metrics"
              aria-label="Metrics"
              aria-expanded={metricsOpen}
              onClick={() => setMetricsOpen((v) => !v)}
              className="flex h-[28px] w-[28px] items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <LayoutGrid size={18} />
            </button>
          }
        >
          <div className="p-1">
            <div className="px-2 pb-1 pt-1 text-[11px] font-semibold tracking-wide text-muted-foreground">ANALYSIS</div>
            {metricsItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => scrollToSection(item.id)}
                className="flex h-[32px] w-full items-center rounded-[4px] px-2 text-left text-[13px] hover:bg-secondary"
              >
                {item.label}
              </button>
            ))}
          </div>
        </Popover>
        <button
          type="button"
          title="Add note"
          aria-label="Add note"
          onClick={() => {
            setNoteDraft(savedNote);
            setNoteOpen((v) => !v);
          }}
          className="flex h-[28px] w-[28px] items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
        >
          <Pencil size={16} />
        </button>
        <Popover
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          align="right"
          className="w-[220px]"
          trigger={
            <button
              type="button"
              title="Detail sections"
              aria-label="Detail sections"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className="flex h-[28px] w-[28px] items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <Ellipsis size={18} />
            </button>
          }
        >
          <div className="max-h-[320px] overflow-y-auto p-1">
            {DETAIL_SECTIONS.map((s) => (
              <label
                key={s.id}
                className="flex h-[32px] cursor-pointer items-center gap-2 rounded-[4px] px-2 text-[13px] hover:bg-secondary"
              >
                <input
                  type="checkbox"
                  checked={on(s.id)}
                  onChange={() => toggleSection(s.id)}
                  className="h-[14px] w-[14px] shrink-0 accent-[var(--accent-primary)]"
                />
                <span className="truncate">{s.label}</span>
              </label>
            ))}
          </div>
        </Popover>
      </div>
    </div>
  );

  if (collapsed) {
    return (
      <div ref={panelRef} className={className} style={{ ...style, minHeight: 68 }}>
        {header}
      </div>
    );
  }

  return (
    <div ref={panelRef} className={className} style={style}>
      {/* Header: logo + symbol, description, exchange, category — and the Metrics / Add note / Settings controls, like TradingView. */}
      {header}

      {/* Add-note composer, like TradingView's notes panel. */}
      {noteOpen && (
        <div className="mx-3 mb-2 rounded-[4px] border border-border bg-secondary/40 p-2">
          <div className="text-[13px] font-semibold">{savedNote ? "Edit note" : "Write your first note"}</div>
          <textarea
            autoFocus
            aria-label={`Note for ${ticker}`}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="Type something"
            rows={3}
            maxLength={1000}
            className="mt-1 w-full resize-y rounded border border-border bg-background p-2 text-[13px] outline-none focus:border-primary"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              className="rounded px-2 py-1 text-[13px] text-muted-foreground hover:bg-secondary"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={saveNote}
              className="rounded bg-[var(--accent-primary)] px-3 py-1 text-[13px] font-medium text-[var(--text-on-accent)]"
            >
              {savedNote ? "Save" : "Add"}
            </button>
          </div>
        </div>
      )}

      {/* Big price + change, market status. */}
      <div className="px-3 pb-3 pt-2">
        <div className="text-[24px] font-semibold leading-tight tabular-nums">
          {stat ? (
            <>
              <PipPrice value={stat.last} digits={digits} />{" "}
              {quoteCurrency ? (
                <span className="text-[14px] font-normal text-muted-foreground">{quoteCurrency}</span>
              ) : null}
            </>
          ) : (
            "—"
          )}
        </div>
        <div className={`text-[13px] tabular-nums ${changeClass}`}>
          {hasChange ? changeText : "—"}
        </div>
        {/* Last-known prices are labelled, never presented as live. */}
        {lastKnown && stat && (
          <div role="status" className="pt-1 text-[11px] text-warning">
            last known — updating…
          </div>
        )}
        <MarketStatus symbol={symbol} stat={stat} />
      </div>

      {/* Sections in TradingView's own order (DETAIL_SECTIONS), each
          anchored so the Metrics dock can scroll to it. Data sections
          render their real numbers; the rest say so honestly. */}
      {DETAIL_SECTIONS.map((s) => {
        if (!on(s.id)) return null;
        return (
          <div key={s.id} data-detail-section={s.id}>
            {renderDetailSection(s.id)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Market status, from the symbol's TradingView session (re-checked
 * every 30s so "Market open" does not go stale while the panel sits
 * open). "Market open" / "Market closed" / "Pre-market" /
 * "Post-market" / "Overnight session" / "Market holiday" — the
 * exchange's own session, never a guess.
 */
function MarketStatus({ symbol, stat }: { symbol: string; stat?: QuoteStats }) {
  const sessions = useSymbolSessions(symbol);
  // Re-checked every 30 s so "Market open" does not go stale while the
  // panel sits open.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const status = sessions ? marketStatusAt(sessions, nowMs) : null;
  const statusLabel =
    status === "open"
      ? "Market open"
      : status === "pre"
        ? "Pre-market"
        : status === "post"
          ? "Post-market"
          : status === "holiday"
            ? "Market holiday"
            : status === "overnight"
              ? "Overnight session"
              : status
                ? "Market closed"
                : null;
  const open = status === "open" || status === "pre" || status === "post" || status === "overnight";
  return (
    <div className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
      {statusLabel && (
        <>
          <span className={`h-[7px] w-[7px] rounded-full ${open ? "bg-[var(--market-bull)]" : "bg-[var(--market-bear)]"}`} />
          <span>{statusLabel}</span>
        </>
      )}
      {stat?.delayed && <span>· Delayed quote snapshot</span>}
      {stat && <span>· via {stat.provider}</span>}
    </div>
  );
}
