import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Download, FolderOpen, PanelsTopLeft, Info, Pencil, Plus, Save, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type ChartPreferences,
  TEMPLATE_PREF_KEYS,
  updateChartPreferences,
  useChartPreferences,
} from "../../hooks/useChartPreferences.ts";
import type { IndicatorType } from "../../lib/indicators.ts";
import { cn } from "../../lib/utils.ts";
import {
  type ChartTemplate,
  type ChartTemplateContent,
  chartTemplatesApi,
  pickAdoptedTemplate,
} from "../../services/api/chart-templates.ts";
import { toast } from "../../services/toast.ts";
import { notAvailable } from "../chart/notAvailable.ts";
import { intervalShort } from "../chart/shared.ts";
import { Popover, Switch } from "../chart/ui.tsx";
import type { Timeframe } from "./constants.ts";

// ── Chart templates (TradingView's layout menu) ────────────────────────────
// Save/load named snapshots of chart appearance (colors, element visibility,
// challenge overlays), active indicators and plugins. Stored server-side via
// the trader-qol ChartLayout endpoints, so templates follow the user across
// devices. Optional autosave keeps the active template in sync with changes.

const AUTOSAVE_DEBOUNCE_MS = 1_500;
const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export interface ChartTemplatesMenuProps {
  compact?: boolean;
  activeIndicators: IndicatorType[];
  onSetIndicators: (indicators: IndicatorType[]) => void;
  activePlugins: string[];
  onSetPlugins: (ids: string[]) => void;
  symbol: string;
  timeframe: Timeframe;
  onDownloadChartData: () => void;
  /** Record a layout copy/load as an undo step (Ctrl+Z reverts it) — the
   * same recordPrefsChange the Settings dialog uses. Absent when the
   * terminal has no undo stack, and then loads are not recorded. */
  onRecordPrefsChange?: (before: Partial<ChartPreferences>, after: Partial<ChartPreferences>) => void;
}

function snapshotContent(
  prefs: ChartPreferences,
  indicators: IndicatorType[],
  plugins: string[],
): ChartTemplateContent {
  const snapshot: Record<string, string | boolean> = {};
  for (const key of TEMPLATE_PREF_KEYS) {
    snapshot[key] = prefs[key];
  }
  return { version: 1, prefs: snapshot, indicators, plugins };
}

function contentToPrefsPatch(content: ChartTemplateContent): Partial<ChartPreferences> {
  const patch: Record<string, string | boolean> = {};
  for (const key of TEMPLATE_PREF_KEYS) {
    const value = content.prefs[key];
    if (value !== undefined) patch[key] = value;
  }
  if (typeof content.prefs.showGrid === "boolean") {
    patch.showVerticalGrid ??= content.prefs.showGrid;
    patch.showHorizontalGrid ??= content.prefs.showGrid;
  }
  if (typeof content.prefs.showSymbolTitle === "boolean") {
    patch.showSymbolLogo ??= content.prefs.showSymbolTitle;
  }
  if (typeof content.prefs.candleUpColor === "string") {
    patch.candleBorderUpColor ??= content.prefs.candleUpColor;
    patch.candleWickUpColor ??= content.prefs.candleUpColor;
  }
  if (typeof content.prefs.candleDownColor === "string") {
    patch.candleBorderDownColor ??= content.prefs.candleDownColor;
    patch.candleWickDownColor ??= content.prefs.candleDownColor;
  }
  return patch as Partial<ChartPreferences>;
}

// Record one layout copy/load as a single undo step: the values for the
// keys the patch will change, before and after, so Ctrl+Z reverts the whole
// load (colours + active layout) and Redo re-applies it. Keys the patch does
// not touch are not in the step — a legacy layout with no colours recorded
// leaves the current colours alone, never a default palette. A re-save
// under the same name records nothing (before == after).
function recordLoadPatch(
  prefs: ChartPreferences,
  patch: Partial<ChartPreferences>,
  name: string,
  record: ((before: Partial<ChartPreferences>, after: Partial<ChartPreferences>) => void) | undefined,
) {
  if (!record) return;
  const before: Partial<ChartPreferences> = { activeChartTemplate: prefs.activeChartTemplate };
  const after: Partial<ChartPreferences> = { ...patch, activeChartTemplate: name };
  for (const k of Object.keys(patch) as (keyof ChartPreferences)[]) {
    before[k] = prefs[k] as never;
  }
  record(before, after);
}

function useChartTemplates() {
  const queryClient = useQueryClient();
  const { data: templates = [] } = useQuery({
    queryKey: ["chart-templates"] as const,
    queryFn: () => chartTemplatesApi.list(),
    staleTime: 60_000,
    retry: 1,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["chart-templates"] });
  const save = useMutation({
    mutationFn: (vars: { name: string; content: ChartTemplateContent; isDefault?: boolean }) =>
      chartTemplatesApi.save(vars.name, vars.content, vars.isDefault ?? false),
    onSuccess: invalidate,
    onError: () => toast.error("Layouts", "Failed to save layout"),
  });
  const remove = useMutation({
    mutationFn: (id: string) => chartTemplatesApi.remove(id),
    onSuccess: invalidate,
    onError: () => toast.error("Layouts", "Failed to delete layout"),
  });
  return { templates, save, remove };
}

/** Debounced autosave of the current settings into the active template. */
function useTemplateAutosave(
  enabled: boolean,
  activeName: string,
  content: ChartTemplateContent,
  saveFn: (vars: { name: string; content: ChartTemplateContent }) => void,
): void {
  const timerRef = useRef<number | null>(null);
  // Serialise so the effect only fires on real changes, not object identity.
  const serialized = JSON.stringify(content);
  const skipFirstRef = useRef(true);

  useEffect(() => {
    if (!enabled || !activeName) return;
    if (skipFirstRef.current) {
      // Don't save the snapshot we just loaded.
      skipFirstRef.current = false;
      return;
    }
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      saveFn({ name: activeName, content: JSON.parse(serialized) as ChartTemplateContent });
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [enabled, activeName, serialized, saveFn]);

  // Re-arm the "skip first" guard whenever the active template changes.
  useEffect(() => {
    skipFirstRef.current = true;
  }, [activeName]);
}

function isTextInput(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

function MenuRow({
  icon,
  label,
  hint,
  disabled = false,
  onClick,
}: {
  icon?: React.ReactNode;
  label: string;
  hint?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-foreground hover:bg-secondary disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {icon && (
        <span className="flex h-4 w-4 items-center justify-center text-muted-foreground">
          {icon}
        </span>
      )}
      <span className="truncate">{label}</span>
      {hint && <span className="ml-auto shrink-0 text-xs text-muted-foreground">{hint}</span>}
    </button>
  );
}

function ToggleRow({
  label,
  info,
  checked,
  onToggle,
}: {
  label: string;
  info?: string;
  checked: boolean;
  onToggle: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between px-3 py-2">
      <span className="flex items-center gap-1.5 text-sm text-foreground">
        {label}
        {info && (
          <span title={info}>
            <Info aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
          </span>
        )}
      </span>
      <Switch checked={checked} onChange={onToggle} />
    </div>
  );
}

function NameRow({
  initial,
  placeholder,
  onCommit,
  onCancel,
}: {
  initial: string;
  placeholder: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const commit = () => {
    const trimmed = name.trim();
    if (trimmed) onCommit(trimmed);
    onCancel();
  };
  return (
    <div className="px-3 py-1.5">
      <input
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          if (e.key === "Escape") onCancel();
        }}
        onBlur={commit}
        placeholder={placeholder}
        className="w-full rounded border border-border bg-transparent px-2 py-1.5 text-sm text-foreground outline-none"
      />
    </div>
  );
}

export function ChartTemplatesMenu(props: ChartTemplatesMenuProps) {
  const { activeIndicators, onSetIndicators, activePlugins, onSetPlugins, symbol, timeframe, onDownloadChartData, onRecordPrefsChange } = props;
  const prefs = useChartPreferences();
  const { templates, save, remove } = useChartTemplates();
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState(false);

  const activeName = prefs.activeChartTemplate;
  const autosave = prefs.chartTemplateAutosave;
  const content = snapshotContent(prefs, activeIndicators, activePlugins);
  const activeTemplate = templates.find((t) => t.name === activeName);
  // Restore the active layout when the stored name is empty (or names a
  // template that no longer exists): adopt the default, else the most
  // recently updated template — otherwise the toolbar reads "Unnamed"
  // and autosave has no layout to write back to. Runs once, when the
  // list first loads; applying the adopted layout's snapshot is the
  // restore, not just its name.
  //
  // The decision is made exactly once, on first load — whether or not an
  // adoption happens. (Before, the flag was only set when an adoption
  // happened, so a later "dangling" active name re-adopted the default:
  // "Make a copy…" sets the active name to the copy before its save has
  // landed in the list, and the effect then adopted the default template
  // and overwrote the chart colours with its saved snapshot. Deleting the
  // active layout did the same. A copy must never change the chart the
  // owner is looking at, and a delete must not adopt another layout's
  // colours mid-session; the restore runs again on the next refresh.)
  const adoptedRef = useRef(false);
  useEffect(() => {
    if (adoptedRef.current || templates.length === 0) return;
    adoptedRef.current = true;
    const adopted = pickAdoptedTemplate(templates, activeName);
    if (!adopted) return;
    const c = adopted.panels[0];
    if (c) {
      const patch = contentToPrefsPatch(c);
      recordLoadPatch(prefs, patch, adopted.name, onRecordPrefsChange);
      updateChartPreferences({ ...patch, activeChartTemplate: adopted.name });
      onSetIndicators((c.indicators ?? []) as IndicatorType[]);
      onSetPlugins(c.plugins ?? []);
    } else {
      recordLoadPatch(prefs, {}, adopted.name, onRecordPrefsChange);
      updateChartPreferences({ activeChartTemplate: adopted.name });
    }
  }, [templates, activeName, onSetIndicators, onSetPlugins, prefs, onRecordPrefsChange]);
  const ticker = symbol.includes(":") ? symbol.slice(symbol.indexOf(":") + 1) : symbol;
  // TradingView's layout card reads "EURUSD, 5" for a 5-minute chart.
  const intervalLabel = timeframe.endsWith("m") ? timeframe.slice(0, -1) : intervalShort(timeframe);

  // react-query guarantees `mutate` identity is stable across renders.
  const { mutate: saveMutate } = save;
  const saveFn = useCallback(
    (vars: { name: string; content: ChartTemplateContent }) => saveMutate(vars),
    [saveMutate],
  );
  useTemplateAutosave(autosave, activeName, content, saveFn);

  const saveLayout = (name: string) => {
    // An explicit save becomes the default when there is none yet, so
    // there is always something for the next load to restore. Later
    // saves do not steal the default (and a re-save never clears it —
    // see chartTemplatesApi.save).
    //
    // A copy / a new layout is itself an undoable action: Ctrl+Z reverts
    // the active layout to the one it replaced (and any colour change the
    // save caused). A re-save under the same name records nothing.
    recordLoadPatch(prefs, {}, name, onRecordPrefsChange);
    const isDefault = !templates.some((t) => t.isDefault);
    save.mutate({ name, content, isDefault });
    updateChartPreferences({ activeChartTemplate: name });
    toast.success("Layouts", `Saved "${name}"`);
  };

  // TradingView's Ctrl+S: save the active layout (or ask for a name when
  // there is none yet). Kept in a ref so the listener never goes stale.
  const saveLayoutRef = useRef(() => {});
  useEffect(() => {
    saveLayoutRef.current = () => {
      if (activeName) saveLayout(activeName);
      else setCreating(true);
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey || e.shiftKey || e.code !== "KeyS" || isTextInput(e.target)) return;
      e.preventDefault();
      saveLayoutRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const applyTemplate = (t: ChartTemplate) => {
    const c = t.panels[0];
    if (!c) return;
    const patch = contentToPrefsPatch(c);
    recordLoadPatch(prefs, patch, t.name, onRecordPrefsChange);
    updateChartPreferences({ ...patch, activeChartTemplate: t.name });
    onSetIndicators((c.indicators ?? []) as IndicatorType[]);
    onSetPlugins(c.plugins ?? []);
    setOpen(false);
    toast.info("Layouts", `Loaded "${t.name}"`);
  };

  const makeCopy = () => {
    if (!activeName) return;
    const taken = new Set(templates.map((t) => t.name));
    let name = `Copy of ${activeName}`;
    for (let n = 2; taken.has(name); n++) name = `Copy of ${activeName} ${n}`;
    saveLayout(name);
  };

  const renameLayout = (name: string) => {
    if (!activeName || name === activeName) return;
    const wasDefault = activeTemplate?.isDefault ?? false;
    // The active name moves only once the save AND the removal of the
    // old row have both succeeded: a failed mutation leaves the active
    // layout (and its name) exactly where it was instead of pointing at
    // a layout that was never saved.
    save.mutate(
      { name, content, isDefault: wasDefault },
      {
        onSuccess: () => {
          if (!activeTemplate) {
            updateChartPreferences({ activeChartTemplate: name });
            toast.success("Layouts", `Renamed to "${name}"`);
            return;
          }
          remove.mutate(activeTemplate.id, {
            onSuccess: () => {
              updateChartPreferences({ activeChartTemplate: name });
              toast.success("Layouts", `Renamed to "${name}"`);
            },
            onError: () => {
              // The renamed copy saved but the old row survives: the
              // active name was never moved, so the toolbar still points
              // at the previous layout instead of a half-renamed one.
            },
          });
        },
      },
    );
  };

  const deleteTemplate = (t: ChartTemplate) => {
    remove.mutate(t.id);
    if (t.name === activeName) updateChartPreferences({ activeChartTemplate: "" });
  };

  return (
    <Popover
      open={open}
      onClose={() => setOpen(false)}
      align="right"
      className="w-[300px] rounded-md border border-border py-1.5 shadow-[0_2px_12px_rgba(0,0,0,0.2)]"
      trigger={props.compact ? (
        <button type="button" title={activeName ? `Manage layouts · ${activeName}` : "Manage layouts"} aria-label="Manage layouts"
          aria-expanded={open} onClick={() => setOpen(value => !value)}
          className="flex h-8 w-8 items-center justify-center rounded hover:bg-secondary">
          <PanelsTopLeft size={18} />
        </button>
      ) : (
        <div className="hidden h-[38px] items-center md:flex">
          {/* TradingView's layout name (72px) and its 24px "Manage layouts" chevron. */}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            title="All changes saved"
            className="flex h-[38px] w-[71px] items-center px-[3px] text-[14px] text-foreground"
          >
            <span className={cn("flex h-[32px] w-full items-center justify-center rounded px-[3px]", open ? "bg-secondary" : "hover:bg-secondary")}>
              <span className="truncate">{activeName || "Unnamed"}</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            title="Manage layouts"
            aria-label="Manage layouts"
            className="flex h-[38px] w-[24px] items-center justify-center text-foreground"
          >
            <span className={cn("flex h-[32px] w-full items-center justify-center rounded", open ? "bg-secondary" : "hover:bg-secondary")}>
              <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
            </span>
          </button>
        </div>
      )}
    >
            <MenuRow
              icon={<Save className="h-4 w-4" />}
              label="Save layout"
              hint={IS_MAC ? "⌘ + S" : "Ctrl + S"}
              onClick={() => {
                saveLayoutRef.current();
                setOpen(false);
              }}
            />
            <ToggleRow
              label="Autosave"
              checked={autosave}
              onToggle={() => updateChartPreferences({ chartTemplateAutosave: !autosave })}
            />
            <ToggleRow
              label="Share layout"
              info="Share this layout with a link"
              checked={false}
              onToggle={() => notAvailable("Sharing layouts")}
            />
            <MenuRow
              icon={<Copy className="h-4 w-4" />}
              label="Make a copy…"
              disabled={!activeName}
              onClick={() => {
                makeCopy();
                setOpen(false);
              }}
            />
            {renaming ? (
              <NameRow initial={activeName} placeholder="Layout name…" onCommit={renameLayout} onCancel={() => setRenaming(false)} />
            ) : (
              <MenuRow
                icon={<Pencil className="h-4 w-4" />}
                label="Rename…"
                disabled={!activeName}
                onClick={() => setRenaming(true)}
              />
            )}
            <MenuRow
              icon={<Download className="h-4 w-4" />}
              label="Download chart data…"
              onClick={() => {
                onDownloadChartData();
                setOpen(false);
              }}
            />
            <div className="my-1 border-t border-border" />
            {creating ? (
              <NameRow initial="" placeholder="Layout name…" onCommit={(name) => saveLayout(name)} onCancel={() => setCreating(false)} />
            ) : (
              <MenuRow
                icon={<Plus className="h-4 w-4" />}
                label="Create new layout…"
                onClick={() => setCreating(true)}
              />
            )}
            <div className="my-1 border-t border-border" />
            <div className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Recently used
            </div>
            {activeTemplate ? (
              <button
                onClick={() => setOpen(false)}
                className="mx-2 mb-1 block w-[calc(100%-16px)] rounded-md bg-[var(--settings-active,var(--surface-active))] px-3 py-2 text-left text-[var(--settings-ink,var(--text-primary))]"
              >
                <span className="block truncate text-sm">{activeTemplate.name}</span>
                <span className="block text-[13px] text-[var(--settings-muted,var(--text-muted))]">
                  {ticker}, {intervalLabel}
                </span>
              </button>
            ) : (
              <div className="px-3 py-2 text-xs text-muted-foreground">No layouts yet</div>
            )}
            <div className="my-1 border-t border-border" />
            <MenuRow
              icon={<FolderOpen className="h-4 w-4" />}
              label="Open layout…"
              onClick={() => setShowAll((v) => !v)}
            />
            {showAll && (
              <div className="max-h-48 overflow-y-auto">
                {templates.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-muted-foreground">No layouts yet</div>
                ) : (
                  templates.map((t) => (
                    <div key={t.id} className="group flex items-center">
                      <button
                        onClick={() => applyTemplate(t)}
                        className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm text-foreground hover:bg-secondary"
                      >
                        <span className="flex h-4 w-4 items-center justify-center text-foreground">
                          {t.name === activeName && <Check className="h-4 w-4" />}
                        </span>
                        <span className="truncate">{t.name}</span>
                      </button>
                      <button
                        onClick={() => deleteTemplate(t)}
                        title={`Delete "${t.name}"`}
                        aria-label={`Delete "${t.name}"`}
                        className="px-2 text-red-400/70 opacity-0 hover:text-red-400 group-hover:opacity-100"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}
    </Popover>
  );
}
