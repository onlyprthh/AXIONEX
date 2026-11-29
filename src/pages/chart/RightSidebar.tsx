import { displayTicker } from "../../market/symbols.ts";
import { AlarmClock, ChevronDown, CircleHelp, Copy, Ellipsis, Filter, Layers, LayoutGrid, Link2, List, ListPlus, Pencil, Plus, Share2, Trash2, Upload } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { priceDigits, type useWatchlist } from "./shared.ts";
import { cn } from "../../lib/utils.ts";
import { type QuoteStats, marketStatusAt, useMarketInterest, useQuoteStats, useSymbolSessions } from "../../market/index.ts";
import type { Symbol } from "../../services/schemas.ts";
import { toast } from "../../services/toast.ts";
import { notAvailable } from "./notAvailable.ts";
import { MenuDivider, MenuItem, MenuTitle, Modal, Popover, Switch, SymbolFlags } from "./ui.tsx";
import {
  GROUP_BY_OPTIONS,
  HOTLIST_NAMES,
  displayNameFor,
  groupSymbols,
  parseUpload,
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

/** The watchlist's columns, in header order. Volume / Extended Hours show "—" where the app has no data. */
const COLUMN_DEFS = [
  { key: "last", label: "Last", width: 68 },
  { key: "change", label: "Chg", width: 58 },
  { key: "changePct", label: "Chg%", width: 60 },
  { key: "volume", label: "Vol", width: 62 },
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
  const stats = useQuoteStats(all);
  const groups = useMemo(() => groupSymbols(watchlist.sections, display.groupBy), [watchlist.sections, display.groupBy]);
  const enabledColumns = COLUMN_DEFS.filter((c) => display.columns[c.key]);
  // One intrinsic grid sizes every numeric column to its widest visible quote.
  const tracks = ["minmax(92px, 1fr)", ...enabledColumns.map(() => "max-content"), "24px"].join(" ");
  const totalSymbols = groups.reduce((n, g) => n + g.symbols.length, 0);

  return (
    <div className="flex h-full min-h-0 flex-col">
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
          {watchlist.activeList.kind === "created" && <button type="button" title="Rename watchlist" aria-label="Rename watchlist" onClick={() => setListEdit({ id: watchlist.activeId, value: watchlist.activeList.name })} className="flex h-[28px] w-[28px] items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"><Pencil size={15}/></button>}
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
            <span className="min-w-0 pl-3">Symbol</span>
            {enabledColumns.map(c=><span key={c.key} className="h-full border-l border-border pr-2 text-right leading-[28px]">{c.label}</span>)}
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

      <div className="nexus-watchlist-separator h-[4px] shrink-0 bg-background" />
      <SymbolDetails symbol={selected} stat={stats[selected]} symbolInfo={symbolInfo} />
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
        className="h-4 w-4 shrink-0 accent-white"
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
            display.groupBy === o.id ? "bg-white font-medium text-black" : "hover:bg-secondary",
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
      <MenuDivider />
      <MenuTitle>Symbol display</MenuTitle>
      <label className="flex h-8 cursor-pointer items-center gap-3 px-3 text-[14px] hover:bg-secondary">
        <input
          type="checkbox"
          aria-label="Logo"
          checked={display.showLogo}
          onChange={(e) => set({ showLogo: e.target.checked })}
          className="h-4 w-4 shrink-0 accent-white"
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
          className="h-4 w-4 shrink-0 accent-white"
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
          className="h-4 w-4 shrink-0 accent-white"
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
  const listRow = (l: { id: string; name: string; sections: { symbols: string[] }[] }) => (
    <button
      key={l.id}
      type="button"
      onClick={() => pick(l.id)}
      className={cn(
        "flex h-[40px] w-full items-center justify-between rounded px-3 text-left text-[14px] hover:bg-secondary",
        l.id === active.id && "bg-secondary",
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium">{l.name}</span>
        {l.id === active.id && <span className="shrink-0 text-[12px] text-muted-foreground">Current</span>}
      </span>
      <span className="shrink-0 text-[13px] text-muted-foreground">{countLabel(l)}</span>
    </button>
  );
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
              onClick={() => setMenuOpen((v) => !v)}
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
          <button type="button" disabled={savingName} onClick={() => void saveEditing()} className="flex h-9 items-center rounded bg-white px-4 text-[14px] font-medium text-black">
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
  active,
  display,
  enabledColumns,
  onSelect,
  onPrefetch,
  onRemove,
}: {
  symbol: string;
  stat?: QuoteStats;
  active: boolean;
  display: WatchlistDisplayPrefs;
  enabledColumns: readonly { key: ColumnKey; label: string; width: number }[];
  onSelect: () => void;
  onPrefetch?: (symbol: string) => void;
  onRemove: () => void;
}) {
  const ticker = displayTicker(symbol);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPrefetch = () => { if (hover.current !== null) clearTimeout(hover.current); };
  useEffect(() => () => { if (hover.current !== null) clearTimeout(hover.current); }, []);
  const prefetch = () => {
    if (!active && ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD"].includes(ticker)) onPrefetch?.(symbol);
  };
  const tone = (value: number | undefined) => value == null || value === 0 ? "" : value > 0 ? "text-success" : "text-destructive";
  const d = stat ? priceDigits(stat.last) : 2;
  const label = display.symbolMode === "name" ? displayNameFor(symbol) : ticker;
  const cell = (key: ColumnKey) => {
    switch (key) {
      case "last":
        return stat ? <TickPrice value={stat.last} digits={d} /> : "—";
      case "change":
        return stat ? `${stat.change < 0 ? "−" : ""}${fmt(Math.abs(stat.change), d)}` : "—";
      case "changePct":
        return stat ? `${stat.changePct < 0 ? "−" : ""}${Math.abs(stat.changePct).toFixed(2)}%` : "—";
      case "volume":
        // Deriv/Yahoo return no volume for FX; the app never invents one.
        return stat?.volume != null ? compact(stat.volume) : "—";
    }
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onPointerEnter={(event) => {
        if (event.pointerType !== "mouse") return;
        stopPrefetch();
        hover.current = setTimeout(prefetch, 120);
      }}
      onPointerLeave={stopPrefetch}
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
      <span className="flex min-w-0 items-center gap-1.5 pl-3">
        {display.showLogo && <SymbolFlags symbol={symbol} size={18} />}
        <span className="nexus-watch-symbol truncate" title={label}>{label}</span>
        {stat?.delayed && <span className="-mt-2 text-[10px] font-bold text-warning">D</span>}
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

function SymbolDetails({ symbol, stat, symbolInfo }: { symbol: string; stat?: QuoteStats; symbolInfo?: Symbol }) {
  const colon = symbol.indexOf(":");
  const exchange = colon > 0 ? symbol.slice(0, colon) : "";
  const ticker = displayTicker(symbol);
  const d = stat ? priceDigits(stat.last) : 2;
  const tone = !stat || stat.change >= 0 ? "text-success" : "text-destructive";
  const sessions = useSymbolSessions(symbol);
  // The status is re-checked every 30s so "Market open" does not go stale
  // while the panel sits open (Date.now() in render is impure; keep it in state).
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const status = sessions ? marketStatusAt(sessions, nowMs) : null;
  const statusLabel = status === "open" ? "Market open" : status === "pre" ? "Pre-market" : status === "post" ? "Post-market" : status === "holiday" ? "Market holiday" : status === "overnight" ? "Overnight session" : status ? "Market closed" : null;
  const statusDot = status === "open" ? "bg-success" : status === "pre" || status === "post" || status === "overnight" ? "bg-warning" : "bg-destructive";
  return (
    <div className="nexus-symbol-details max-h-[48%] shrink-0 overflow-y-auto px-3 pb-3 pt-3">
      <div className="flex items-center gap-2">
        <SymbolFlags symbol={symbol} size={24} category={symbolInfo?.category} />
        <span className="nexus-detail-ticker text-[16px] font-semibold">{ticker}</span>
      </div>
      <div className="nexus-detail-description mt-1 text-[14px]">
        {symbolInfo?.displayName ?? ticker}
        {exchange && <span className="text-muted-foreground"> · {exchange}</span>}
      </div>
      {symbolInfo?.category && (
        <div className="mt-0.5 text-[13px] capitalize text-muted-foreground">{symbolInfo.category.toLowerCase()}</div>
      )}
      <div className="nexus-detail-price mt-3 flex flex-col items-start gap-1">
        <span className="nexus-detail-last text-[28px] font-semibold tabular-nums leading-none">{stat ? fmt(stat.last, d) : "—"}</span>
        {stat && (
          <span className={cn("nexus-detail-change text-[14px] tabular-nums", tone)}>
            {stat.change < 0 ? "−" : "+"}
            {fmt(Math.abs(stat.change), d)} {stat.changePct < 0 ? "−" : "+"}
            {Math.abs(stat.changePct).toFixed(2)}%
          </span>
        )}
      </div>
      {stat && (
        <div className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <span className={cn("h-2 w-2 rounded-full", stat.delayed ? "bg-warning" : "bg-muted-foreground")} />
          {stat.delayed ? "Delayed snapshot" : "Quote snapshot"} · via {stat.provider}
        </div>
      )}
      {statusLabel && (
        <div className="mt-1 flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <span className={cn("h-2 w-2 rounded-full", statusDot)} />
          {statusLabel}
        </div>
      )}
      {stat && (
        <details className="axionex-quote-facts" open>
          <summary>Session details</summary>
          <div className="nexus-detail-stats mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-[13px]">
            <DetailCell label="Open" value={stat.open != null ? fmt(stat.open, d) : "—"} />
            <DetailCell label="Prev. close" value={stat.prevClose != null ? fmt(stat.prevClose, d) : "—"} right />
            <DetailCell label="Volume" value={stat.volume != null && Number.isFinite(stat.volume) ? compact(stat.volume) : "N/A"} />
            <DetailCell label="Day's range" value={stat.low != null && stat.high != null ? `${fmt(stat.low, d)} – ${fmt(stat.high, d)}` : "—"} wide />
          </div>
        </details>
      )}
    </div>
  );
}

function DetailCell({ label, value, right, wide }: { label: string; value: ReactNode; right?: boolean; wide?: boolean }) {
  return (
    <div className={cn("flex min-w-0 flex-col", right && "items-end text-right", wide && "col-span-2")}>
      <span className="text-muted-foreground">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}


