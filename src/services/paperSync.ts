/**
 * Paper-trading persistence (Phase 2).
 *
 * The paper engine used to be memory-only: a refresh started a fresh
 * session. This module subscribes to the engine's structural changes and
 * snapshots the whole paper state (account + positions + orders + history)
 * into the central persistence layer, and restores it at startup.
 *
 * Only structural changes persist (orders placed/filled/cancelled,
 * positions opened/closed/modified). Per-tick mark-to-market values are
 * derived and are recomputed from the live feed after a restore, so they
 * are not written on every tick.
 *
 * The account is a singleton per user ("Demo Account"): its id is kept
 * stable across refreshes through the snapshot, and the paper_accounts
 * collection keys by label so a second device reuses the same row.
 */

import * as engine from "./paper/engine.ts";
import type { Account, ClosedPosition, Order, Position } from "./schemas.ts";
import {
  loadPaperSnapshot,
  loadPaperSnapshotAtomic,
  buildPaperMutations,
  ownerId,
  paperAccountsCollection,
  paperHistoryCollection,
  paperOrdersCollection,
  paperPositionsCollection,
  savePaperSnapshot,
  type PaperAccountRow,
  type PaperHistoryRow,
  type PaperOrderRow,
  type PaperPositionRow,
  type PaperSnapshot,
} from "./persistence.ts";
import { WORKSPACE_FLUSH_EVENT, workspaceScope } from "./workspace-scope.ts";
import { atomicPaperEnabled, dispatchSyncStatus, paperOutboxState, queueAtomicMutationsSync } from "./supabase.ts";
import { uid } from "../lib/uid.ts";
import { markWorkspaceDirty, registerWorkspaceFlush } from "../lib/workspace-flush.ts";

const SAVE_DEBOUNCE_MS = 800;

function nowIso(): string {
  return new Date().toISOString();
}

// ── Engine -> rows ────────────────────────────────────────────────────────

function toAccountRow(a: Account): PaperAccountRow {
  return {
    id: a.id,
    user_id: ownerId() ?? "",
    label: a.label ?? "Demo Account",
    balance: a.balance,
    equity: a.equity,
    margin: a.margin,
    free_margin: a.freeMargin,
    starting_balance: a.template?.startingBalance ?? a.balance,
    leverage: 100,
    status: a.status,
    phase: a.phase,
    revision: 1,
    deleted_at: null,
    created_at: a.createdAt,
    updated_at: a.updatedAt,
  };
}

function toPositionRow(p: Position): PaperPositionRow {
  return {
    id: p.id,
    user_id: ownerId() ?? "",
    account_id: p.accountId,
    symbol: p.symbolName,
    side: p.side,
    quantity: p.quantity,
    entry_price: p.entryPrice,
    current_price: p.currentPrice ?? null,
    unrealized_pnl: p.unrealizedPnl,
    margin: p.margin,
    take_profit: p.takeProfit,
    stop_loss: p.stopLoss,
    opened_at: p.openedAt,
    revision: 1,
    deleted_at: null,
    created_at: p.openedAt,
    updated_at: nowIso(),
    idempotency_key: p.id,
  };
}

function toOrderRow(o: Order): PaperOrderRow {
  return {
    id: o.id,
    user_id: ownerId() ?? "",
    account_id: o.accountId,
    symbol: o.symbolName,
    side: o.side,
    type: o.type,
    quantity: o.quantity,
    price: o.price,
    stop_price: o.stopPrice,
    take_profit: o.takeProfit,
    stop_loss: o.stopLoss,
    status: o.status,
    filled_quantity: o.filledQuantity,
    avg_fill_price: o.avgFillPrice,
    revision: 1,
    deleted_at: null,
    created_at: o.createdAt,
    updated_at: o.updatedAt,
    idempotency_key: o.id,
  };
}

function toHistoryRow(c: ClosedPosition): PaperHistoryRow {
  return {
    id: c.id,
    user_id: ownerId() ?? "",
    account_id: c.accountId ?? "",
    position_id: c.id,
    symbol: c.symbolName,
    side: c.side,
    quantity: c.quantity,
    entry_price: c.entryPrice,
    exit_price: c.exitPrice,
    realized_pnl: c.realizedPnl,
    commission: c.commission,
    opened_at: c.openedAt,
    closed_at: c.closedAt,
    revision: 1,
    deleted_at: null,
    created_at: c.closedAt ?? nowIso(),
    updated_at: c.closedAt ?? nowIso(),
    idempotency_key: c.id,
  };
}

function snapshotToRows(snap: engine.PaperEngineSnapshot): PaperSnapshot {
  return {
    account: toAccountRow(snap.account),
    positions: snap.positions.map(toPositionRow),
    orders: snap.orders.map(toOrderRow),
    history: snap.closed.map(toHistoryRow),
  };
}

// ── Rows -> engine ────────────────────────────────────────────────────────

function toAccount(row: PaperAccountRow): Account {
  return {
    id: row.id,
    userId: row.user_id,
    templateId: "paper",
    label: row.label,
    status: row.status,
    balance: row.balance,
    equity: row.equity,
    margin: row.margin,
    freeMargin: row.free_margin,
    phase: row.phase,
    startDate: row.created_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isHftMode: false,
    template: {
      name: row.label,
      startingBalance: row.starting_balance,
      instrumentType: "CRYPTO",
    },
  };
}

function toPosition(row: PaperPositionRow): Position {
  return {
    id: row.id,
    accountId: row.account_id,
    symbolName: row.symbol,
    side: row.side === "SHORT" ? "SHORT" : "LONG",
    quantity: row.quantity,
    entryPrice: row.entry_price,
    currentPrice: row.current_price ?? undefined,
    unrealizedPnl: row.unrealized_pnl,
    margin: row.margin,
    openedAt: row.opened_at,
    takeProfit: row.take_profit,
    stopLoss: row.stop_loss,
  };
}

function toOrder(row: PaperOrderRow): Order {
  return {
    id: row.id,
    accountId: row.account_id,
    symbolName: row.symbol,
    side: row.side === "SELL" ? "SELL" : "BUY",
    type: row.type === "LIMIT" || row.type === "STOP" ? row.type : "MARKET",
    quantity: row.quantity,
    price: row.price,
    stopPrice: row.stop_price,
    takeProfit: row.take_profit,
    stopLoss: row.stop_loss,
    status: row.status,
    filledQuantity: row.filled_quantity,
    avgFillPrice: row.avg_fill_price,
    comment: null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toClosed(row: PaperHistoryRow): ClosedPosition {
  return {
    id: row.id,
    accountId: row.account_id,
    symbolName: row.symbol,
    side: row.side,
    quantity: row.quantity,
    entryPrice: row.entry_price,
    exitPrice: row.exit_price,
    realizedPnl: row.realized_pnl,
    commission: row.commission,
    swap: 0,
    openedAt: row.opened_at ?? row.created_at,
    closedAt: row.closed_at,
  };
}

function rowsToSnapshot(snap: PaperSnapshot): engine.PaperEngineSnapshot | null {
  if (!snap.account) return null;
  return {
    account: toAccount(snap.account),
    positions: snap.positions.filter(row => !row.deleted_at).map(toPosition),
    orders: snap.orders.filter(row => !row.deleted_at).map(toOrder),
    closed: snap.history.filter(row => !row.deleted_at).map(toClosed),
  };
}

// ── Lifecycle ─────────────────────────────────────────────────────────────

function readCachedSnapshot(): PaperSnapshot {
  return {
    account: paperAccountsCollection.getAll()[0] ?? null,
    positions: paperPositionsCollection.getAll(),
    orders: paperOrdersCollection.getAll(),
    history: paperHistoryCollection.getAll(),
  };
}

async function persistNow(scope: string | null): Promise<boolean> {
  if (workspaceScope() !== scope) return false;
  const snap = snapshotToRows(engine.snapshotPaperState());
  const acknowledged = await savePaperSnapshot(snap);
  if (workspaceScope() !== scope) return false;
  if (scope) return acknowledged;
  return !!snap.account && paperAccountsCollection.matchesLocal([snap.account], true)
    && paperPositionsCollection.matchesLocal(snap.positions, true)
    && paperOrdersCollection.matchesLocal(snap.orders)
    && paperHistoryCollection.matchesLocal(snap.history);
}

let lifecycle: { scope: string | null; stop: () => void } | undefined;

export function stopPaperPersistence(): void {
  lifecycle?.stop();
  lifecycle = undefined;
}

/** The durable outbox is the checkpoint. Never infer a confirmed base from
 * local counters, or allow new trades before an unresolved write is settled. */
function startAtomicPaperPersistence(scope: string, owner: string): void {
  let stopped = false;
  let busy = false;
  let baseline: PaperSnapshot | null = null;
  let confirmedEngine: engine.PaperEngineSnapshot | null = null;
  let reason: string | null = "Paper account is synchronizing";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = 1000;
  const active = () => !stopped && workspaceScope() === scope && ownerId() === owner;
  const blocked = (): string | null => {
    if (!active()) return "Paper account session changed";
    // Keep per-tick work constant when ready; check queue state at the
    // commit boundary and on browser storage events instead.
    return reason;
  };
  const schedule = () => {
    if (!active() || timer !== null) return;
    timer = setTimeout(() => { timer = null; void refresh(); }, delay);
    delay = Math.min(delay * 2, 30_000);
  };
  const refresh = async () => {
    if (!active() || busy) return;
    const state = paperOutboxState();
    reason = state === "blocked" ? "Paper transaction requires recovery in the sync panel"
      : state === "pending" ? "Paper transaction is awaiting confirmation" : "Paper account is synchronizing";
    if (state !== "clear") { schedule(); return; }
    busy = true;
    try {
      const snapshot = await loadPaperSnapshotAtomic();
      if (!active()) return;
      if (!snapshot || paperOutboxState() !== "clear") { schedule(); return; }
      const restored = rowsToSnapshot(snapshot);
      if (restored) engine.restorePaperState(restored);
      else engine.resetPaperAccount();
      baseline = snapshot;
      confirmedEngine = engine.snapshotPaperState();
      reason = null;
      delay = 1000;
      if (timer !== null) { clearTimeout(timer); timer = null; }
      engine.reevaluateFreshPaperQuotes();
    } catch {
      if (active()) schedule();
    } finally { busy = false; }
  };
  const release = engine.installPaperCommitPolicy({
    blocked,
    checkpoint: () => {
      const before = confirmedEngine;
      const failure = (message: string) => {
        if (before) engine.restorePaperState(before);
        reason = message;
        dispatchSyncStatus("offline", message);
        schedule();
        throw new engine.EngineError("PAPER_SYNC_BLOCKED", message);
      };
      if (!active() || !baseline || !before || paperOutboxState() !== "clear") {
        failure("Paper change rolled back: account changed or requires recovery");
        return;
      }
      const operations = buildPaperMutations(owner, baseline, snapshotToRows(engine.snapshotPaperState()));
      if (!operations || !queueAtomicMutationsSync(uid(), operations)) {
        failure("Paper change rolled back: durable checkpoint could not be saved");
        return;
      }
      reason = "Paper transaction is awaiting confirmation";
      schedule();
    },
  });
  const onRemote = (event: Event) => {
    const detail = (event as CustomEvent<{table?:string;poll?:boolean}>).detail;
    if (detail?.poll || detail?.table?.startsWith("paper_")) void refresh();
  };
  const onStorage = () => { if (paperOutboxState() !== "clear" || reason !== null) void refresh(); };
  const onFocus = () => { void refresh(); };
  window.addEventListener("nexus-sync-remote", onRemote);
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", onFocus);
  window.addEventListener("online", onFocus);
  lifecycle = {scope, stop: () => {
    stopped = true;
    release();
    if (timer !== null) clearTimeout(timer);
    window.removeEventListener("nexus-sync-remote", onRemote);
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", onFocus);
    window.removeEventListener("online", onFocus);
  }};
  void refresh();
}

/**
 * Start paper persistence. Call once at app startup (before the first
 * render). Restores the saved state synchronously from the local cache
 * and merges the remote snapshot, preserving any newer engine changes.
 */
export function initPaperPersistence(): void {
  const scope = workspaceScope();
  if (lifecycle?.scope === scope) return;
  lifecycle?.stop();
  engine.resetPaperAccount();
  const owner = ownerId();
  if (scope && owner && atomicPaperEnabled()) {
    startAtomicPaperPersistence(scope, owner);
    return;
  }
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let changed = false;
  let writing: Promise<boolean> | undefined;
  let lastSaveFailed = false;
  const submit = (): Promise<boolean> => {
    const previous = writing;
    const promise = (previous ?? Promise.resolve(true)).then(() => persistNow(scope)).catch(() => false);
    writing = promise;
    void promise.then(ok => {
      if (writing === promise) { writing = undefined; lastSaveFailed = !ok; }
    });
    return promise;
  };
  const active = () => lifecycle === current && workspaceScope() === scope;
  const unsubscribe = engine.subscribePaperChanges(() => {
    if (!active()) return;
    changed = true;
    markWorkspaceDirty();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      if (active()) void submit();
    }, SAVE_DEBOUNCE_MS);
  });
  const flush = () => {
    if (!saveTimer || !active()) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    void submit();
  };
  const unregisterFlush = registerWorkspaceFlush(async () => {
    if (!active()) return false;
    if (saveTimer) flush();
    if (writing) return writing;
    return !lastSaveFailed;
  });
  const current = {
    scope,
    stop: () => {
      unregisterFlush();
      unsubscribe();
      if (saveTimer) clearTimeout(saveTimer);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener(WORKSPACE_FLUSH_EVENT, flush);
    },
  };
  lifecycle = current;
  window.addEventListener("pagehide", flush);
  window.addEventListener(WORKSPACE_FLUSH_EVENT, flush);

  // 1. Restore synchronously from the local cache (no await — before render).
  const cached = readCachedSnapshot();
  const cachedSnap = rowsToSnapshot(cached);
  if (cachedSnap) engine.restorePaperState(cachedSnap);

  // 2. Merge the remote snapshot. Only overwrite the engine when the
  //    local cache had nothing — a device-local account that has not
  //    synced yet must not be discarded for a stale remote row.
  void loadPaperSnapshot().then((remote) => {
    if (!active()) return;
    if (!cachedSnap && !changed && remote.account) {
      const remoteSnap = rowsToSnapshot(remote);
      if (remoteSnap) engine.restorePaperState(remoteSnap);
    }
    // Opening the hosted workspace is a read. A failed cloud load must
    // never turn a default balance and ID into an update to an existing
    // account. Paper trades and edits persist through the change listener.
    if (!scope && !cachedSnap && !changed) void submit();
  });
}
