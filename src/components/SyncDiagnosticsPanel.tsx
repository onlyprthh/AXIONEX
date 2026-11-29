import { useEffect, useState, useMemo, useRef } from "react";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { drawingScope,getDrawingWrittenSnapshot } from "../services/revisions.ts";
import { drawingsEqual,matchesWrittenContent } from "../lib/drawing-equals.ts";
import { verifyDrawingCopies, type DrawingVerification } from "../services/drawing-verification.ts";
import { workspaceDrawingKey, workspaceScope } from "../services/workspace-scope.ts";
import { SYNC_CONFLICT_EVENT, SYNC_REMOTE_EVENT } from "../services/persistence.ts";
import { SUPABASE_SYNC_EVENT, SYNC_DEAD_LETTER_EVENT } from "../services/supabase.ts";
import type { SyncDiagnostics, TableDiagnostic } from "../services/syncDiagnostics.ts";

/**
 * Persistence diagnostics (Phase 4, brief §13).
 *
 * A popover opened from the autosave status chip in the chart legend.
 * Shows, honestly and per table: the sync state, the last acknowledged
 * DB write, the outbox depth, the last error, the Realtime status, the
 * migration summary, and any conflicts with a way to resolve them.
 *
 * The honesty rule: a table is "Synced" only when the database
 * acknowledged a write at or after the last local change. A table that
 * was never written, or never acked, is "Local only" — never "Synced" —
 * even when everything else is green.
 *
 * The diagnostics module is loaded lazily (dynamic import) so the panel
 * adds nothing to the first-load payload; it only appears when the owner
 * opens it.
 */

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return iso;
  }
}

const STATE_LABEL: Record<TableDiagnostic["state"], string> = {
  synced: "Synced",
  saving: "Saving…",
  offline: "Offline",
  local: "Local only",
  conflict: "Conflict",
  stuck: "Stuck",
};

const STATE_DOT: Record<TableDiagnostic["state"], string> = {
  synced: "bg-emerald-500",
  saving: "bg-amber-400",
  offline: "bg-amber-400",
  local: "bg-zinc-400",
  conflict: "bg-red-500",
  stuck: "bg-red-500",
};

export function SyncDiagnosticsPanel({ onClose,symbol,drawings=[] }: { onClose: () => void;symbol?:string;drawings?:DrawingLine[] }) {
  const [verification, setVerification] = useState<{
    symbol: string;
    scope: string | null;
    drawings: DrawingLine[];
    generation: number;
    result: DrawingVerification;
    at: string;
  } | null>(null);
  const drawingGeneration = useRef(0);
  const [readbackGeneration, setReadbackGeneration] = useState(0);
  const verificationScope = workspaceScope();
  const [verifying,setVerifying]=useState(false);
  const [verifyError,setVerifyError]=useState("");
  const [diag, setDiag] = useState<SyncDiagnostics | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [quarantined, setQuarantined] = useState<string | null>(null);
  const [resolving, setResolving] = useState<string | null>(null);
  const [deadLetterBusy, setDeadLetterBusy] = useState<string | null>(null);

  const ackTimestamp=diag?.tables.find(t=>t.table==="drawings")?.lastAckAt;
  const ackCount=diag?.tables.find(t=>t.table==="drawings")?.acks;
  const written=useMemo(()=>({snapshot:getDrawingWrittenSnapshot(),ackTimestamp,ackCount}),[ackTimestamp,ackCount]);
  const matched=useMemo(()=>drawings.filter(d=>matchesWrittenContent(d,written.snapshot[drawingScope(symbol??"",d.id)]?.hash)).length,[drawings,symbol,written]);
  const stillVerified = useMemo(() => {
    if (!verification || verification.symbol !== symbol || verification.scope !== verificationScope ||
      verification.generation !== readbackGeneration || verification.drawings.length !== drawings.length) return false;
    const chartById = new Map(drawings.map((drawing) => [drawing.id, drawing]));
    return verification.drawings.every((drawing) => {
      const current = chartById.get(drawing.id);
      return current !== undefined && drawingsEqual(current, drawing);
    });
  }, [verification, symbol, verificationScope, drawings, readbackGeneration]);

  useEffect(() => {
    if (!symbol) return;
    const key = workspaceDrawingKey(symbol, verificationScope);
    const invalidate = () => {
      drawingGeneration.current++;
      setReadbackGeneration(drawingGeneration.current);
    };
    const onRemote = (event: Event) => {
      const change = (event as CustomEvent<{ table?: string; poll?: boolean }>).detail;
      if (change?.table === "drawings" || change?.poll) invalidate();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) invalidate();
    };
    window.addEventListener(SYNC_REMOTE_EVENT, onRemote);
    window.addEventListener("nexus-sync-ledger", onRemote);
    window.addEventListener("nexus-drawings-migrated", invalidate);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SYNC_REMOTE_EVENT, onRemote);
      window.removeEventListener("nexus-sync-ledger", onRemote);
      window.removeEventListener("nexus-drawings-migrated", invalidate);
      window.removeEventListener("storage", onStorage);
    };
  }, [symbol, verificationScope]);

  const verify = async () => {
    if (!symbol) return;
    const generation = drawingGeneration.current;
    setVerifying(true);
    setVerifyError("");
    setVerification(null);
    try {
      const result = await verifyDrawingCopies(symbol, drawings);
      setVerification({ symbol, scope: verificationScope, drawings: [...drawings], generation, result, at: new Date().toISOString() });
    } catch (error) {
      setVerifyError(error instanceof Error ? error.message : "Drawing verification is unavailable");
    } finally {
      setVerifying(false);
    }
  };
  const refresh = async () => {
    try{const diagMod=await import("../services/syncDiagnostics.ts");
    const rtMod=await import("../services/realtime.ts").catch(()=>null);
    setDiag(diagMod.getSyncDiagnostics(rtMod?.getRealtimeState()));}catch{setVerifyError("Diagnostics could not be loaded. Your chart remains active.");}
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try{const mod = await import("../services/syncDiagnostics.ts");
      if (!cancelled) setDiag(mod.getSyncDiagnostics());}catch{if(!cancelled)setVerifyError("Diagnostics could not be loaded.");}
    })();
    let scheduled:ReturnType<typeof setTimeout>|undefined;
    const onChange = () => {
      if (!cancelled&&!scheduled)scheduled=setTimeout(()=>{scheduled=undefined;if(!cancelled)void refresh();},150);
    };
    window.addEventListener(SUPABASE_SYNC_EVENT, onChange);
    window.addEventListener(SYNC_CONFLICT_EVENT, onChange);
    window.addEventListener(SYNC_REMOTE_EVENT, onChange);
    window.addEventListener(SYNC_DEAD_LETTER_EVENT, onChange);
    window.addEventListener("nexus-sync-ledger",onChange);
    window.addEventListener("storage",onChange);
    // The realtime status is picked up by the 5 s refresh below (which
    // re-imports the realtime module dynamically). There is deliberately
    // no static import of realtime.ts here — a static import would let
    // Rollup tree-shake the live client out of the shared chunk.
    const timer = window.setInterval(onChange, 5_000);
    return () => {
      cancelled = true;
      window.removeEventListener(SUPABASE_SYNC_EVENT, onChange);
      window.removeEventListener(SYNC_CONFLICT_EVENT, onChange);
      window.removeEventListener(SYNC_REMOTE_EVENT, onChange);
      window.removeEventListener(SYNC_DEAD_LETTER_EVENT, onChange);
      window.removeEventListener("nexus-sync-ledger",onChange);
      window.removeEventListener("storage",onChange);
      if(scheduled)clearTimeout(scheduled);
      window.clearInterval(timer);
    };
  }, []);

  const retryNow = async () => {
    setRetrying(true);
    try {
      const { retrySupabaseWrites } = await import("../services/supabase.ts");
      await retrySupabaseWrites();
    } finally {
      setRetrying(false);
      void refresh();
    }
  };

  const quarantine = async () => {
    const { quarantineOutbox } = await import("../services/syncRecovery.ts");
    const result = quarantineOutbox();
    if (result.quarantined) setQuarantined(result.quarantineKey ?? "quarantined");
    void refresh();
  };

  const retryDeadLetter = async (id: string) => {
    setDeadLetterBusy(`retry:${id}`);
    try {
      const { retryDeadLetter: retry } = await import("../services/supabase.ts");
      await retry(id);
    } finally {
      setDeadLetterBusy(null);
      void refresh();
    }
  };

  const discardDeadLetter = async (id: string) => {
    setDeadLetterBusy(`discard:${id}`);
    try {
      const { discardDeadLetter: discard } = await import("../services/supabase.ts");
      discard(id);
    } finally {
      setDeadLetterBusy(null);
      void refresh();
    }
  };

  const resolve = async (table: string, key: string, choice: "mine" | "cloud") => {
    setResolving(`${table}:${key}:${choice}`);
    try {
      const { resolveConflict } = await import("../services/persistence.ts");
      await resolveConflict(table as never, key, choice);
    } finally {
      setResolving(null);
      void refresh();
    }
  };

  const realtimeLabel =
    diag?.realtime.status === "connected"
      ? "Realtime — live"
      : diag?.realtime.status === "polling"
        ? "Polling every 45 s (Realtime unreachable)"
        : diag?.realtime.status === "connecting"
          ? "Realtime — connecting…"
          : diag?.realtime.status === "failed"
            ? "Realtime — failed"
            : "Realtime — off";

  return (
    <div
      role="dialog"
      aria-label="Sync diagnostics"
      className="pointer-events-auto absolute top-7 right-2 z-20 max-h-[70vh] w-96 overflow-y-auto rounded-md border border-border bg-card p-3 text-xs text-foreground shadow-lg"
    >
      <div className="flex items-center justify-between">
        <span className="font-semibold">Sync diagnostics</span>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted">
          ✕
        </button>
      </div>
      {symbol && <section className="mt-3 rounded-md border border-border p-2 space-y-2" aria-label="Drawing verification">
        <p className="font-semibold">Drawing integrity · {symbol}</p>
        <p>{drawings.length} on this chart · {matched} match the last recorded cloud copy</p>
        <button type="button" onClick={() => void verify()} disabled={verifying} className="rounded border border-border px-2 py-1">
          {verifying ? "Verifying…" : "Verify drawings against database"}
        </button>
        {verification && stillVerified && <div role="status" className="space-y-1">
          <p>{verification.result.matched}/{verification.result.localCount} stored drawings match the database · {verification.result.cloudCount} active cloud rows · checked {formatTime(verification.at)}</p>
          <ul className="space-y-1">
            {([
              ["Missing from the cloud", verification.result.missing],
              ["Cloud-only", verification.result.cloudOnly],
              ["Content differs", verification.result.contentMismatches],
              ["Known revision differs", verification.result.revisionMismatches],
              ["Deleted in the cloud", verification.result.deletedRemotely],
              ["Chart differs from local storage", verification.result.chartMismatches],
            ] as const).filter(([, ids]) => ids.length).map(([label, ids]) =>
              <li key={label} title={ids.slice(0, 8).join(", ")}>{label} · {ids.length}</li>,
            )}
          </ul>
        </div>}
        {verification && !stillVerified && <p>Drawings changed since the check. Verify again.</p>}
      </section>}
      {verifyError&&<p role="alert" className="mt-2 text-red-400">{verifyError}</p>}
      {!diag ? (
        <p className="mt-2 text-muted-foreground">Loading…</p>
      ) : (
        <div className="mt-2 space-y-3">
          {/* Summary */}
          <p className="text-muted-foreground">
            {diag.deadLetters.length > 0
              ? `${diag.deadLetters.length} write${diag.deadLetters.length === 1 ? "" : "s"} could not be delivered and ${diag.deadLetters.length === 1 ? "was" : "were"} set aside — retry or discard ${diag.deadLetters.length === 1 ? "it" : "them"} below.`
              : diag.conflicts.length > 0
              ? `${diag.conflicts.length} conflict${diag.conflicts.length === 1 ? "" : "s"} need${diag.conflicts.length === 1 ? "s" : ""} a decision.`
              : diag.pendingTotal > 0
                ? `${diag.pendingTotal} write${diag.pendingTotal === 1 ? "" : "s"} waiting for the database.`
                : diag.retry.stuck
                  ? "Sync is stuck — the retry gave up after 10 failures. Retry below."
                  : !diag.tables.some((t) => t.lastAckAt)
                    ? "Nothing has been synced yet — every table is local-only. Sign in and make a change to start syncing."
                    : "No queued writes or recorded conflicts. Verify the drawings above to check actual cloud content."}
          </p>

          {/* Per-table state */}
          <div>
            <p className="font-semibold">Tables</p>
            <div className="mt-1 space-y-1">
              {diag.tables.map((t) => (
                <div key={t.table} className="rounded border border-border px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <span className={`inline-block h-2 w-2 rounded-full ${STATE_DOT[t.state]}`} aria-hidden="true" />
                      {t.label}
                    </span>
                    <span className="text-muted-foreground">
                      {STATE_LABEL[t.state]}
                      {t.pending > 0 ? ` · ${t.pending} queued` : ""}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">
                    Last acknowledged write: {formatTime(t.lastAckAt)}
                    {t.lastAckDurationMs != null ? ` · Ack took ${t.lastAckDurationMs} ms` : ""}
                    {t.lastError ? ` · Last error: ${t.lastError}` : ""}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Outbox */}
          <div>
            <p className="font-semibold">Outbox</p>
            <p className="mt-1 text-muted-foreground">
              {diag.outbox.status === "empty"
                ? "Empty — nothing waiting."
                : diag.outbox.status === "ok"
                  ? `${diag.outbox.count} queued write${diag.outbox.count === 1 ? "" : "s"} (${diag.outbox.bytes} bytes).`
                  : `${diag.outbox.status === "corrupt" ? "Corrupt" : "Oversized"}: ${diag.outbox.reason ?? ""} (${diag.outbox.count} entries, ${diag.outbox.bytes} bytes).`}
            </p>
            {diag.outbox.preview.length > 0 && (
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">{diag.outbox.preview.join(" · ")}</p>
            )}
            {diag.retry.stuck && (
              <p className="mt-1 text-muted-foreground">
                Retry gave up after {diag.retry.attempts} failures{diag.retry.lastError ? ` — ${diag.retry.lastError}` : ""}.
              </p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={retryNow}
                disabled={retrying}
                className="rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
              >
                {retrying ? "Retrying…" : "Retry now"}
              </button>
              {diag.outbox.status === "corrupt" && (
                <button
                  type="button"
                  onClick={quarantine}
                  className="rounded-full border border-red-500/50 px-2.5 py-1 text-[11px] text-red-400 hover:bg-red-500/10"
                >
                  Clear the stuck queue (keeps a backup)
                </button>
              )}
            </div>
            {quarantined && (
              <p className="mt-1 text-muted-foreground">
                Stuck queue quarantined and kept as a backup ({quarantined}). Sync can resume; the backup is downloadable from the
                browser&apos;s storage.
              </p>
            )}
            {diag.repairs.length > 0 && (
              <p className="mt-1 text-muted-foreground">
                Repaired {diag.repairs.length} queued write{diag.repairs.length === 1 ? "" : "s"} so {diag.repairs.length === 1 ? "it" : "they"}{" "}
                could send ({diag.repairs[0]!.reason}).
              </p>
            )}
          </div>

          {/* Dead letters — permanently rejected writes, kept (never silently dropped) */}
          {diag.deadLetters.length > 0 && (
            <div>
              <p className="font-semibold">Writes that could not be delivered</p>
              <p className="mt-1 text-muted-foreground">
                The database permanently rejected these — they were set aside so the queue could move on. Nothing here was deleted.
              </p>
              <div className="mt-1 space-y-1.5">
                {diag.deadLetters.map((d) => (
                  <div key={d.id} className="rounded border border-red-500/40 px-2 py-1.5">
                    <p className="font-mono text-[11px]">
                      {d.method} {d.path}
                    </p>
                    <p className="mt-0.5 text-muted-foreground">
                      {d.error} after {d.attempts} attempt{d.attempts === 1 ? "" : "s"} · set aside {formatTime(d.quarantinedAt)}
                    </p>
                    <div className="mt-1.5 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void retryDeadLetter(d.id)}
                        disabled={deadLetterBusy === `retry:${d.id}`}
                        className="rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                      >
                        Retry
                      </button>
                      <button
                        type="button"
                        onClick={() => void discardDeadLetter(d.id)}
                        disabled={deadLetterBusy === `discard:${d.id}`}
                        className="rounded-full border border-red-500/50 px-2.5 py-1 text-[11px] text-red-400 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Realtime */}
          <div>
            <p className="font-semibold">Multi-device sync</p>
            <p className="mt-1 text-muted-foreground">
              {realtimeLabel}
              {diag.realtime.lastEventAt ? ` · last change received ${formatTime(diag.realtime.lastEventAt)}` : " · no change received yet"}
              {diag.realtime.lastError ? ` · ${diag.realtime.lastError}` : ""}
            </p>
          </div>

          {/* Conflicts */}
          {diag.conflicts.length > 0 && (
            <div>
              <p className="font-semibold">Conflicts</p>
              <div className="mt-1 space-y-1.5">
                {diag.conflicts.map((c) => (
                  <div key={`${c.table}:${c.key}`} className="rounded border border-red-500/40 px-2 py-1.5">
                    <p>
                      {c.table} · {c.key} — changed on this device and in the cloud (local rev {c.localRevision}, cloud rev{" "}
                      {c.remoteRevision}).
                    </p>
                    <p className="mt-0.5 text-muted-foreground">The cloud version is shown; the local version is preserved here.</p>
                    <div className="mt-1.5 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void resolve(c.table, c.key, "mine")}
                        disabled={resolving === `${c.table}:${c.key}:mine`}
                        className="rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                      >
                        Keep mine
                      </button>
                      <button
                        type="button"
                        onClick={() => void resolve(c.table, c.key, "cloud")}
                        disabled={resolving === `${c.table}:${c.key}:cloud`}
                        className="rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                      >
                        Keep cloud
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Migration */}
          <div>
            <p className="font-semibold">Data migration</p>
            {!diag.migration ? (
              <p className="mt-1 text-muted-foreground">No migration has run yet in this browser.</p>
            ) : (
              <p className="mt-1 text-muted-foreground">
                {diag.migration.status === "completed"
                  ? `Completed ${formatTime(diag.migration.finishedAt)} — ${diag.migration.drawings.migrated} drawing(s) migrated, ${diag.migration.drawings.conflicts} conflict(s), backup kept (${diag.migration.backup.snapshots} snapshot(s)).`
                  : `Migration ${diag.migration.status} — ${diag.migration.prefs.reason || ""}`}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
