import { useEffect, useId, useRef, useState } from "react";
import { Search } from "lucide-react";
import { Modal } from "./ui.tsx";
import { useInstrumentSearch } from "../../market/index.ts";
import { pickIdForGroup, type InstrumentGroup } from "../../market/feeds/instrumentSearch.ts";
import { saveRecentSymbol } from "../../market/feeds/recentSymbols.ts";

export interface WorkspaceCommand {
  id: string;
  title: string;
  group: string;
  hint?: string;
  keywords?: string;
  disabled?: boolean;
  run: () => void;
}

/**
 * Super Search (Ctrl+K): one palette for symbols, commands and settings.
 * Symbols come from the SAME search the Symbol Search dialog uses
 * (`useInstrumentSearch` — one row per provider variant, TV and backup
 * mutually exclusive, never one forced provider); picking one calls the
 * dialog's own pick path (`pickIdForGroup` + the parent's onPickSymbol,
 * and the pick is saved to recents like a dialog pick). Commands are the
 * existing workspace list. Keyboard: ↑ ↓ navigate the unified list,
 * Enter runs, Esc closes. Opens instantly, no fade.
 *
 * Order is commands FIRST, symbols after: a command query must win on
 * Enter. Live proof (6 Dec 2026): typing "dark mode" matched Dark Horse
 * stocks above the theme switch, so Enter switched the chart to a stock
 * instead of flipping the theme. Commands are actions; symbols are
 * navigation — the action wins when it matches.
 */
type PaletteItem =
  | { kind: "symbol"; key: string; group: InstrumentGroup }
  | { kind: "command"; key: string; command: WorkspaceCommand };

const MAX_SYMBOL_ROWS = 6;

export function WorkspaceCommands({
  open,
  onClose,
  commands,
  currentSource,
  onPickSymbol,
}: {
  open: boolean;
  onClose: () => void;
  commands: WorkspaceCommand[];
  /** Provider id serving the current symbol — the row click prefers it, like the dialog. */
  currentSource?: string | null;
  /** Pick a symbol id (the parent assigns it, like the dialog's onPick). */
  onPickSymbol?: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const listId = useId();
  const resultList = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase();
  // The symbol search runs on the same query (debounced inside the hook);
  // its rows only show for a non-empty query, so an empty palette stays
  // commands-only like before.
  const { groups, loading } = useInstrumentSearch(query, undefined, "");
  const symbolItems: PaletteItem[] =
    search && onPickSymbol
      ? groups.slice(0, MAX_SYMBOL_ROWS).map((group) => ({
          kind: "symbol" as const,
          key: `sym:${group.id ?? group.key}`,
          group,
        }))
      : [];
  const commandItems: PaletteItem[] = commands
    .filter((command) => `${command.title} ${command.group} ${command.keywords ?? ""}`.toLowerCase().includes(search))
    .map((command) => ({ kind: "command" as const, key: `cmd:${command.id}`, command }));
  const items = [...commandItems, ...symbolItems];
  const enabled = items.filter((item) => item.kind === "symbol" || !item.command.disabled);
  const active = enabled.find((item) => item.key === selected) ?? enabled[0];

  useEffect(() => {
    resultList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [active?.key]);

  const execute = (item?: PaletteItem) => {
    if (!item) return;
    if (item.kind === "command") {
      if (item.command.disabled) return;
      onClose();
      item.command.run();
      return;
    }
    const id = pickIdForGroup(item.group, currentSource, query);
    if (!id) return;
    saveRecentSymbol(item.group.key, id);
    onClose();
    onPickSymbol?.(id);
  };

  return (
    <Modal open={open} title="Search" onClose={onClose} width={540} manageFocus>
      <div className="nexus-command-palette">
        <div className="nexus-palette-search">
          <Search size={18} aria-hidden="true" />
          <input
            data-autofocus
            role="combobox"
            aria-label="Search symbols, commands and settings"
            aria-controls={listId}
            aria-expanded="true"
            aria-activedescendant={active ? `${listId}-${active.key}` : undefined}
            autoComplete="off"
            placeholder="Search symbols, commands, settings…"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setSelected(undefined); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                const index = enabled.findIndex((item) => item.key === active?.key);
                setSelected(enabled[Math.max(0, Math.min(enabled.length - 1, index + step))]?.key);
              } else if (event.key === "Enter") {
                event.preventDefault();
                execute(active);
              }
            }}
          />
        </div>
        <div ref={resultList} id={listId} className="nexus-palette-results" role="listbox" aria-label="Search results">
          {commandItems.length > 0 && <p className="px-2 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Commands</p>}
          {commandItems.map((item) => (
            item.kind === "command" && (
              <button key={item.key} id={`${listId}-${item.key}`} type="button" role="option" tabIndex={-1}
                aria-selected={active?.key === item.key} aria-disabled={item.command.disabled || undefined}
                disabled={item.command.disabled} onPointerMove={() => { if (!item.command.disabled) setSelected(item.key); }}
                onMouseDown={(event) => event.preventDefault()} onClick={() => execute(item)}>
                <span><small>{item.command.group}</small><strong>{item.command.title}</strong></span>
                {item.command.hint && <kbd>{item.command.hint}</kbd>}
              </button>
            )
          ))}
          {search && loading && symbolItems.length === 0 && onPickSymbol && (
            <p className="px-2 py-1 text-[12px] text-muted-foreground" role="status">Searching symbols…</p>
          )}
          {symbolItems.length > 0 && <p className="px-2 pt-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Symbols</p>}
          {symbolItems.map((item) => (
            item.kind === "symbol" && (
              <button key={item.key} id={`${listId}-${item.key}`} type="button" role="option" tabIndex={-1}
                aria-selected={active?.key === item.key}
                onPointerMove={() => setSelected(item.key)}
                onMouseDown={(event) => event.preventDefault()} onClick={() => execute(item)}>
                <span><small>Symbol</small><strong>{item.group.key} — {item.group.name}</strong></span>
                <span className="flex shrink-0 gap-1">
                  {item.group.sources.slice(0, 4).map((s) => (
                    <kbd key={s.source}>{s.label ?? s.short}</kbd>
                  ))}
                </span>
              </button>
            )
          ))}
        </div>
        {items.length === 0 && <p className="nexus-palette-empty" role="status">No matching symbols or commands.</p>}
        <div className="nexus-palette-footer">↑ ↓ Navigate · Enter Run · Esc Close</div>
      </div>
    </Modal>
  );
}
