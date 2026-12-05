import { useEffect, useState, useMemo, useRef } from "react";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { drawingScope,getDrawingWrittenSnapshot } from "../services/revisions.ts";
import { drawingsEqual,matchesWrittenContent } from "../lib/drawing-equals.ts";
import { verifyDrawingCopies, type DrawingVerification } from "../services/drawing-verification.ts";
import { workspaceDrawingKey, workspaceScope } from "../services/workspace-scope.ts";
import { SYNC_REMOTE_EVENT, getDiagnosticResetAt, resetDiagnosticHistory } from "../services/persistence.ts";
import { SUPABASE_SYNC_EVENT } from "../services/supabase.ts";
import { SYNC_PRESERVED_EVENT, type PreservedEntry } from "../services/sync/preserved.ts";
import type { SyncOp } from "../services/sync/journal.ts";
import type { SyncDiagnostics, TableDiagnostic } from "../services/syncDiagnostics.ts";
import { summarizeSync, HEALTH_TEXT, HEALTH_DOT } from "../lib/diagnostics-presentation.ts";
import { useOwnerProfile } from "../owner/profile-context.ts";
import { getBaselineRevision } from "../services/revisions.ts";

/** "Why isn't this syncing?" snapshot (step 4, 5 Dec 2026) — one plain-language answer per blocker. */
interface SyncWhy {
  email: string | null;
  access: string;
  tokenExpiresInMs: number | null;
  lastRefresh: { at: string; ok: boolean } | null;
  hydrated: boolean;
  uncertainOps: number;
  mismatch: { queued: number; liveUserId: string | null } | null;
  retryAttempts: number;
  retryLastError: string | null;
  retryNextAtMs: number;
}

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
 *
 * The main window stays small on purpose (A-045): sync status, the three
 * counts, the drawings match and the other-devices line. The preserved
 * list and the diagnostics sections live behind collapsed entries and
 * only render when the owner expands them — nothing is deleted and
 * restore still works exactly as before once expanded.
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
  retrying: "Retrying…",
  attention: "Needs attention",
  local: "Local only",
};

const STATE_DOT: Record<TableDiagnostic["state"], string> = {
  synced: "bg-success",
  saving: "bg-warning",
  offline: "bg-warning",
  retrying: "bg-warning",
  attention: "bg-destructive",
  local: "bg-muted-foreground",
};

export function SyncDiagnosticsPanel({ onClose,symbol,drawings=[] }: { onClose: () => void;symbol?:string;drawings?:DrawingLine[] }) {
  const [verification,setVerification]=useState<{symbol:string;scope:string|null;drawings:DrawingLine[];result:DrawingVerification;at:string}|null>(null);
  const verificationScope = workspaceScope();
  const [verifying,setVerifying]=useState(false);
  const verificationGeneration = useRef(0);
  const [verifyError,setVerifyError]=useState("");
  const [diag, setDiag] = useState<SyncDiagnostics | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [quarantined, setQuarantined] = useState<string | null>(null);
  const [resolutionError, setResolutionError] = useState("");
  const [resetMessage, setResetMessage] = useState("");
  const [rechecking, setRechecking] = useState(false);
  const [recheckResult, setRecheckResult] = useState("");
  const [preservedBusy, setPreservedBusy] = useState<string | null>(null);
  const [ops, setOps] = useState<SyncOp[] | null>(null);
  const [syncWhy, setSyncWhy] = useState<SyncWhy | null>(null);
  const [copied, setCopied] = useState(false);
  const ownerProfile = useOwnerProfile();

  const ackTimestamp=diag?.tables.find(t=>t.table==="drawings")?.lastAckAt;
  const ackCount=diag?.tables.find(t=>t.table==="drawings")?.acks;
  const written=useMemo(()=>({snapshot:getDrawingWrittenSnapshot(),ackTimestamp,ackCount}),[ackTimestamp,ackCount]);
  const matched=useMemo(()=>drawings.filter(d=>matchesWrittenContent(d,written.snapshot[drawingScope(symbol??"",d.id)]?.hash)).length,[drawings,symbol,written]);
  const stillVerified=useMemo(()=>{if(!verification||verification.symbol!==symbol||verification.scope!==verificationScope||verification.drawings.length!==drawings.length)return false;const byId=new Map(drawings.map(d=>[d.id,d]));return verification.drawings.every(d=>{const next=byId.get(d.id);return !!next&&drawingsEqual(next,d);});},[verification,symbol,verificationScope,drawings]);
  const verify=async()=>{
    if(!symbol)return;
    const generation = ++verificationGeneration.current;
    setVerifying(true);setVerifyError("");setVerification(null);
    try{
      const result=await verifyDrawingCopies(symbol,drawings);
      if (generation !== verificationGeneration.current) return;
      setVerification({symbol,scope:verificationScope,drawings:[...drawings],result,at:new Date().toISOString()});
    }catch{if(generation===verificationGeneration.current)setVerifyError("Could not verify cloud drawings. Local drawings were not changed.");}finally{if(generation===verificationGeneration.current)setVerifying(false);}
  };
  useEffect(() => {
    if (!symbol) return;
    const key = workspaceDrawingKey(symbol, verificationScope);
    const invalidate = () => {
      verificationGeneration.current++;
      setVerification(null);
      setVerifying(false);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) invalidate();
    };
    const onLedger = (event: Event) => {
      const detail = (event as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table === "drawings" || detail?.poll) invalidate();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("nexus-sync-ledger", onLedger);
    window.addEventListener("nexus-drawings-migrated", invalidate);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("nexus-sync-ledger", onLedger);
      window.removeEventListener("nexus-drawings-migrated", invalidate);
    };
  }, [symbol, verificationScope]);

  const refresh = async () => {
    try{const diagMod=await import("../services/syncDiagnostics.ts");
    const rtMod=await import("../services/realtime.ts").catch(()=>null);
    setDiag(diagMod.getSyncDiagnostics(rtMod?.getRealtimeState()));
    const sb=await import("../services/supabase.ts");
    const journal=await import("../services/sync/journal.ts");
    const owner=sb.getStoredSupabaseUserId();
    setOps(owner?journal.listJournalOps(owner):[]);
    // "Why isn't this syncing?" snapshot — session, gate, drain.
    const mismatch = sb.getMismatchedQueueOwner();
    const expiry = sb.getSessionExpiryMs();
    setSyncWhy({
      email: ownerProfile?.profile?.email ?? null,
      access: ownerProfile?.access ?? "unknown",
      tokenExpiresInMs: expiry === null ? null : expiry - Date.now(),
      lastRefresh: sb.getLastSessionRefresh(),
      hydrated: sb.isPrefsHydrated(),
      uncertainOps: sb.countBaseUncertainPrefsOps(),
      mismatch: mismatch ? { queued: mismatch.queued, liveUserId: mismatch.liveUserId } : null,
      retryAttempts: sb.getRetryState().attempts,
      retryLastError: sb.getRetryState().lastError,
      retryNextAtMs: sb.getRetryState().nextRetryAtMs,
    });
    // Pull the server's preserved archive into the local mirror (a tab
    // that never drained the winning op only learns about displaced
    // versions this way). Throttled inside; safe to call every refresh.
    void sb.pullPreservedArchive();}catch{setVerifyError("Diagnostics could not be loaded. Your chart remains active.");}
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try{const mod = await import("../services/syncDiagnostics.ts");
      const realtime = await import("../services/realtime.ts").catch(()=>null);
      if (!cancelled) setDiag(mod.getSyncDiagnostics(realtime?.getRealtimeState()));}catch{if(!cancelled)setVerifyError("Diagnostics could not be loaded.");}
    })();
    let scheduled:ReturnType<typeof setTimeout>|undefined;
    const onChange = () => {
      if (!cancelled&&!scheduled)scheduled=setTimeout(()=>{scheduled=undefined;if(!cancelled)void refresh();},150);
    };
    window.addEventListener(SUPABASE_SYNC_EVENT, onChange);
    window.addEventListener(SYNC_PRESERVED_EVENT, onChange);
    const onRemoteChange = (event: Event) => {
      const detail = (event as CustomEvent<{ table?: string | null; poll?: boolean }>).detail;
      if (detail?.table === "drawings" || detail?.poll) {
        verificationGeneration.current++;
        setVerification(null);
        setVerifying(false);
      }
      onChange();
    };
    window.addEventListener(SYNC_REMOTE_EVENT, onRemoteChange);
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
      window.removeEventListener(SYNC_PRESERVED_EVENT, onChange);
      window.removeEventListener(SYNC_REMOTE_EVENT, onRemoteChange);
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

  const copyDiagnostics = async () => {
    const blob = {
      at: new Date().toISOString(),
      why: syncWhy,
      pendingTotal: diag?.pendingTotal ?? null,
      attentionTotal: diag?.attentionTotal ?? null,
      nextRetryAtMs: diag?.nextRetryAtMs ?? null,
      ops: (ops ?? []).map((op) => ({
        id: op.id,
        table: op.table,
        row_key: op.row_key,
        kind: op.kind,
        base_revision: op.base_revision,
        server_revision: getBaselineRevision(op.row_key),
        attempts: op.attempts,
        attention: op.attention ?? null,
        last_error: op.last_error ?? null,
        next_retry_at_ms: op.next_retry_at_ms ?? null,
      })),
      tables: (diag?.tables ?? []).map((t) => ({ table: t.table, state: t.state, pending: t.pending, lastAckAt: t.lastAckAt, lastError: t.lastError })),
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(blob, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  // S5 (5 Dec 2026): while a stall is active, Discard is hidden —
  // discardJournalOp would succeed for the 291 (most have acked
  // copies at rev 1453) and drop the owner's latest edits.
  const stallActive = !!syncWhy && (!!syncWhy.mismatch || (!syncWhy.hydrated && syncWhy.uncertainOps > 0));
  const whyOpen = !!diag && diag.pendingTotal > 0 && (!!syncWhy?.mismatch || (!!syncWhy && !syncWhy.hydrated));

  const quarantine = async () => {
    const { quarantineOutbox } = await import("../services/syncRecovery.ts");
    const result = quarantineOutbox();
    if (result.quarantined) setQuarantined(result.quarantineKey ?? "quarantined");
    void refresh();
  };

  const restorePreserved = async (entry: PreservedEntry) => {
    setPreservedBusy(`restore:${entry.id}`);
    try {
      const { restorePreservedEntry } = await import("../services/persistence.ts");
      if (!await restorePreservedEntry(entry.id)) {
        setResolutionError("Restore was not confirmed. The preserved copy is still available for review.");
      }
    } catch {
      setResolutionError("Restore failed. Review the preserved copy and retry.");
    } finally {
      setPreservedBusy(null);
      void refresh();
    }
  };

  const dismissPreserved = async (entry: PreservedEntry) => {
    setPreservedBusy(`dismiss:${entry.id}`);
    try {
      const { dismissPreserved: dismiss } = await import("../services/sync/preserved.ts");
      if (!dismiss(entry.id)) setResolutionError("Dismiss was not confirmed.");
    } finally {
      setPreservedBusy(null);
      void refresh();
    }
  };

  const discardQueued = async (op: SyncOp) => {
    if (!window.confirm("Discard this queued write? Your local data stays local — only the cloud copy stops being updated. This cannot be undone.")) return;
    setPreservedBusy(`discard:${op.id}`);
    try {
      const { discardQueuedWrite } = await import("../services/supabase.ts");
      if (!await discardQueuedWrite(op.id)) {
        setResolutionError("Discard was refused — this row has no acked cloud copy yet, so discarding would lose the only upload.");
      }
    } finally {
      setPreservedBusy(null);
      void refresh();
    }
  };

  const recheck = async () => {
    if (rechecking) return;
    setRechecking(true); setRecheckResult("");
    try {
      const { recheckRecordedConflicts } = await import("../services/persistence.ts");
      const result = await recheckRecordedConflicts();
      setRecheckResult(`${result.confirmed} confirmed and cleared · ${result.remaining} still need review${result.unavailable ? ` · ${result.unavailable} readbacks unavailable` : ""}. No competing edit discarded.`);
    } catch { setRecheckResult("Cloud verification failed; all preserved copies retained."); }
    finally { setRechecking(false); void refresh(); }
  };

  const summary = diag ? summarizeSync(diag) : null;
  const preservedActive = diag ? diag.preserved.filter((e) => e.status === "preserved") : [];
  // Collapsed by default: the preserved list can run to 156 entries and
  // the diagnostics sections are long, and the owner wants a small window
  // with only the valuable info. Nothing is deleted — the list and the
  // sections only render once expanded, and restore/dismiss/retry keep
  // working exactly as before.
  const [showPreserved, setShowPreserved] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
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
      className="pointer-events-auto absolute top-7 right-2 z-20 max-h-[80vh] w-[min(440px,calc(100vw-24px))] overflow-y-auto rounded-xl border border-border bg-card p-4 text-xs text-foreground shadow-lg"
    >
      <div className="flex items-center justify-between">
        <div><span className="text-base font-semibold">Cloud sync</span><p className="mt-0.5 text-muted-foreground">Drawings, settings & devices</p></div>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted">
          ✕
        </button>
      </div>
      {diag && summary && <section className="mt-4 rounded-lg border border-border bg-secondary/30 p-3">
        <div className="flex items-center gap-2"><span className={`h-2 w-2 rounded-full ${HEALTH_DOT[summary.tone]}`} /><span className={`text-sm font-semibold ${HEALTH_TEXT[summary.tone]}`}>{summary.title}</span></div>
        <p className="mt-2 leading-relaxed text-muted-foreground">{summary.detail}</p>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {[["Waiting to save",diag.pendingTotal],["Preserved for review",preservedActive.length],["Need attention",diag.attentionTotal]].map(([label,value])=><div key={label} className="rounded-md border border-border bg-card p-2"><div className="text-lg font-semibold tabular-nums">{value}</div><div className="mt-0.5 text-[11px] text-muted-foreground">{label}</div></div>)}
        </div>
        <p className="mt-3 border-t border-border pt-2">Other devices: <span className={diag.realtime.status==="connected"?"text-success":"text-muted-foreground"}>{diag.realtime.status==="connected"?"Live sync connected":diag.realtime.status==="polling"?"Periodic updates":diag.realtime.status==="connecting"?"Connecting…":"Live sync not confirmed"}</span></p>
      </section>}
      {symbol&&<section className="mt-3 rounded-md border border-border p-2 space-y-2" aria-label="Drawing verification">
        <div className="flex items-center justify-between"><p className="text-sm font-semibold">Your drawings</p><span className="text-muted-foreground">{symbol}</span></div>
        <div className="flex items-baseline gap-2"><span className="text-2xl font-semibold tabular-nums">{matched}/{drawings.length}</span><span className="text-muted-foreground">match last confirmed save</span></div>
        <p className="leading-relaxed text-muted-foreground">{drawings.length-matched ? "Some drawings have not been confirmed against the last saved copy." : "No differences found against the last saved copy."} Check the database for a fresh result.</p>
        <button type="button" onClick={()=>void verify()} disabled={verifying} className="rounded border border-border px-2 py-1">{verifying?"Checking…":"Check drawings in database"}</button>
        {verification&&stillVerified&&<div role="status" className="space-y-1">
          <p>{verification.result.matched===verification.result.localCount && verification.result.cloudOnly.length===0 && verification.result.chartMismatches.length===0 ? "All drawings match the database." : `${verification.result.matched}/${verification.result.localCount} stored drawings match; ${verification.result.cloudOnly.length} only in database.`} Checked {formatTime(verification.at)}</p>
          <ul className="space-y-1">
            {([
              ["Missing from the cloud", verification.result.missing],
              ["Cloud-only", verification.result.cloudOnly],
              ["Content differs", verification.result.contentMismatches],
              ["Known revision differs", verification.result.revisionMismatches],
              ["Deleted in the cloud", verification.result.deletedRemotely],
              ["Chart differs from local storage", verification.result.chartMismatches],
            ] as const).filter(([, ids]) => ids.length).map(([label, ids]) =>
              <li key={label} title={ids.slice(0, 8).join(", ")}>{label} · {ids.length}</li>
            )}
          </ul>
        </div>}
        {verification&&!stillVerified&&<p>Chart changed since last check. Verify again.</p>}
      </section>}
      {verifyError&&<p role="alert" className="mt-2 text-destructive">{verifyError}</p>}
      {!diag ? (
        <p className="mt-2 text-muted-foreground">Loading…</p>
      ) : (
        <div className="mt-2 space-y-3">
          {/* Preserved for review — collapsed by default (see state above). */}
          {preservedActive.length > 0 && (
            <div className="rounded-lg border border-warning/40 p-3">
              <button
                type="button"
                aria-expanded={showPreserved}
                onClick={() => setShowPreserved((v) => !v)}
                className="flex w-full cursor-pointer items-center gap-1 text-left font-medium text-warning"
              >
                <span aria-hidden="true">{showPreserved ? "▾" : "▸"}</span>
                Preserved for review <span className="ml-1 font-normal text-muted-foreground">({preservedActive.length})</span>
              </button>
              {showPreserved && (
                <div>
                  <p className="mt-2 text-muted-foreground">Two edits diverged, so the merge kept one version live and preserved the other here. Restoring brings it back as a copy — nothing is overwritten, nothing is deleted by dismissing.</p>
                  <button type="button" disabled={rechecking || preservedBusy !== null} onClick={()=>void recheck()} className="mt-2 rounded border border-border px-2 py-1">{rechecking?"Checking database…":"Recheck preserved copies against database"}</button>
                  {recheckResult && <p role="status" className="mt-1 text-muted-foreground">{recheckResult}</p>}
                  {resolutionError && <p role="alert" className="mt-1 text-destructive">{resolutionError}</p>}
                  <div className="mt-1 space-y-1.5">
                    {preservedActive.map((e) => (
                  <div key={e.id} className="rounded border border-warning/40 px-2 py-1.5">
                    <p>
                      {e.table} · {e.row_key}{e.field_key ? ` · key “${e.field_key}”` : ""} — {e.reason} · {new Date(e.created_at).toLocaleString()}.
                    </p>
                    <p className="mt-0.5 text-muted-foreground">Preserved: {JSON.stringify(e.local_content)?.slice(0, 160) ?? "—"}</p>
                    <div className="mt-1.5 flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => void restorePreserved(e)}
                        disabled={preservedBusy !== null || rechecking}
                        className="rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                      >
                        Restore as copy
                      </button>
                      <button
                        type="button"
                        onClick={() => void dismissPreserved(e)}
                        disabled={preservedBusy !== null || rechecking}
                        className="rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted disabled:opacity-50"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* The diagnostics sections live behind one collapsed entry so the
              main window stays small; everything still works once expanded. */}
          <div className="rounded-lg border border-border p-3">
            <button
              type="button"
              aria-expanded={showDetails}
              onClick={() => setShowDetails((v) => !v)}
              className="flex w-full cursor-pointer items-center gap-1 text-left font-medium"
            >
              <span aria-hidden="true">{showDetails ? "▾" : "▸"}</span>
              More details
            </button>
            {showDetails && (
              <div className="mt-3 space-y-3">
          {/* Why isn't this syncing? (step 4, 5 Dec 2026) — one
              plain-language answer per blocker: session, gate, drain. */}
          <details className="rounded-lg border border-border p-3" open={whyOpen ? true : undefined}>
            <summary className="cursor-pointer font-medium">Why isn&apos;t this syncing?</summary>
            {syncWhy ? (
              <div className="mt-2 space-y-1.5">
                <p>
                  <span className="font-medium">Session: </span>
                  {syncWhy.email ? `${syncWhy.email} (${syncWhy.access})` : `signed out (${syncWhy.access})`}
                  {syncWhy.tokenExpiresInMs === null ? " · token expiry unknown" : syncWhy.tokenExpiresInMs <= 0 ? " · token expired" : ` · token expires in ${Math.round(syncWhy.tokenExpiresInMs / 1000)}s`}
                  {syncWhy.lastRefresh ? ` · last refresh ${formatTime(syncWhy.lastRefresh.at)} ${syncWhy.lastRefresh.ok ? "succeeded" : "failed"}` : " · no refresh attempted yet"}
                </p>
                <p>
                  <span className="font-medium">Preferences gate: </span>
                  {syncWhy.hydrated ? "open — the cloud row has been seen" : "closed — waiting for the cloud preferences to load"}
                  {!syncWhy.hydrated && syncWhy.uncertainOps > 0 ? ` · ${syncWhy.uncertainOps} queued write(s) have no observed base and are held` : ""}
                </p>
                <p>
                  <span className="font-medium">Last drain: </span>
                  {syncWhy.retryAttempts > 0
                    ? `${syncWhy.retryAttempts} failed attempt(s)${syncWhy.retryLastError ? ` — ${syncWhy.retryLastError}` : ""}${syncWhy.retryNextAtMs ? ` · next retry ${new Date(syncWhy.retryNextAtMs).toLocaleTimeString()}` : ""}`
                    : "no failed attempts recorded"}
                </p>
                {syncWhy.mismatch && (
                  <p>
                    <span className="font-medium">Queue owner: </span>
                    {syncWhy.mismatch.liveUserId
                      ? `${syncWhy.mismatch.queued} queued write(s) belong to a different session — sign in as the owner to drain them`
                      : `${syncWhy.mismatch.queued} queued write(s) are waiting for sign-in`}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => void copyDiagnostics()}
                  className="mt-1 rounded-full border border-border px-2.5 py-1 text-[11px] hover:bg-muted"
                >
                  {copied ? "Copied" : "Copy diagnostics"}
                </button>
              </div>
            ) : (
              <p className="mt-2 text-muted-foreground">Loading…</p>
            )}
          </details>

          {/* Per-table state */}
          <details className="rounded-lg border border-border p-3" open={diag.tables.some(t=>t.state==="attention"||t.state==="offline"||t.state==="retrying") ? true : undefined}>
            <summary className="cursor-pointer font-medium">Saved data by category <span className="ml-1 font-normal text-muted-foreground">({diag.tables.filter(t=>t.state==="synced").length} with recorded saves)</span></summary>
            <p className="mt-2 text-muted-foreground">No recent confirmation means no write was acknowledged since the reset; it does not mean cloud data was lost.</p>
            <div className="mt-1 space-y-1">
              {diag.tables.map((t) => (
                <div key={t.table} role="group" aria-label={t.label} className="rounded border border-border px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5">
                      <span className={`inline-block h-2 w-2 rounded-full ${STATE_DOT[t.state]}`} aria-hidden="true" />
                      {t.label}
                    </span>
                    <span className="text-muted-foreground">
                      {t.state === "local" && getDiagnosticResetAt() ? "No recent save" : t.state==="local" ? "Not confirmed" : STATE_LABEL[t.state]}
                      {t.pending > 0 ? ` · ${t.pending} queued` : ""}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">
                    Last confirmed save: {formatTime(t.lastAckAt)}
                    {t.lastAckDurationMs != null ? ` · Save took ${t.lastAckDurationMs} ms` : ""}
                    {t.lastError ? ` · Last error: ${t.lastError}` : ""}
                  </p>
                </div>
              ))}
            </div>
          </details>

          {/* Outbox */}
          <details className="rounded-lg border border-border p-3" open={diag.attentionTotal>0||diag.outbox.status==="corrupt" ? true : undefined}>
            <summary className="cursor-pointer font-medium">Save queue & recovery</summary>
            <p className="mt-1 text-muted-foreground">
              {diag.outbox.status === "empty"
                ? "Empty — nothing waiting."
                : diag.outbox.status === "ok"
                  ? `${diag.outbox.count} queued write${diag.outbox.count === 1 ? "" : "s"} (${diag.outbox.bytes} bytes).`
                  : `Corrupt: ${diag.outbox.reason ?? ""} (${diag.outbox.count} entries, ${diag.outbox.bytes} bytes).`}
            </p>
            {diag.outbox.preview.length > 0 && (
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">{diag.outbox.preview.join(" · ")}</p>
            )}
            {diag.retry.attempts > 0 && (
              <p className="mt-1 text-muted-foreground">
                Retrying after {diag.retry.attempts} failed attempt{diag.retry.attempts === 1 ? "" : "s"}{diag.retry.lastError ? ` — ${diag.retry.lastError}` : ""}. Writes keep retrying with backoff; nothing is ever dropped.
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
              {(diag.outbox.status === "corrupt") && (
                <button
                  type="button"
                  onClick={quarantine}
                  className="rounded-full border border-destructive/50 px-2.5 py-1 text-[11px] text-destructive hover:bg-destructive/10"
                >
                  Clear the corrupt queue (keeps a backup)
                </button>
              )}
            </div>
            {quarantined && (
              <p className="mt-1 text-muted-foreground">
                Corrupt queue quarantined and kept as a backup ({quarantined}). Sync can resume; the backup is downloadable from the
                browser&apos;s storage.
              </p>
            )}
            {diag.repairs.length > 0 && (
              <p className="mt-1 text-muted-foreground">
                Repaired {diag.repairs.length} queued write{diag.repairs.length === 1 ? "" : "s"} so {diag.repairs.length === 1 ? "it" : "they"}{" "}
                could send ({diag.repairs[0]!.reason}).
              </p>
            )}
          </details>

          {/* Pending writes + attention */}
          {(diag.pendingTotal > 0 || diag.attentionTotal > 0) && (
            <div>
              <p className="font-semibold">Pending writes ({diag.pendingTotal})</p>
              <p className="mt-1 text-muted-foreground">
                Queued writes waiting for the database. They retry forever with backoff — nothing is ever set aside or dropped.
                {diag.nextRetryAtMs ? ` Next retry ${new Date(diag.nextRetryAtMs).toLocaleTimeString()}.` : ""}
              </p>
              {ops && ops.length > 0 && (
                <div className="mt-1 space-y-1.5">
                  {ops.slice(0, 8).map((op) => (
                    <div key={op.id} className="rounded border border-border px-2 py-1.5">
                      <p className="font-mono text-[11px]">{op.table} · {op.row_key} · {op.kind}</p>
                      <p className="mt-0.5 text-muted-foreground">
                        Queued {new Date(op.enqueued_at).toLocaleString()} · {op.attempts} attempt{op.attempts === 1 ? "" : "s"}
                        {op.next_retry_at_ms ? ` · next retry ${new Date(op.next_retry_at_ms).toLocaleTimeString()}` : ""}
                        {op.attention ? ` · Attention: ${op.attention}` : ""}
                        {op.parked ? " · Parked — will not retry (failed as written too many times)" : ""}
                        {op.last_error ? ` · Last error: ${op.last_error}` : ""}
                        {op.base_revision != null && getBaselineRevision(op.row_key) != null && getBaselineRevision(op.row_key)! - op.base_revision > 0
                          ? ` · base rev ${op.base_revision} vs server rev ${getBaselineRevision(op.row_key)}${getBaselineRevision(op.row_key)! - op.base_revision > 50 ? " (stale)" : ""}`
                          : ""}
                      </p>
                      {/* Bughunt #2 (6 Dec 2026): a parked op is discardable
                          even while sync is stalled — it failed as written
                          too many times to ever apply, so keeping it queued
                          protects nothing. Discard only drops the sync
                          copy; local data stays. */}
                      {op.attention && (!stallActive || op.parked) && (
                        <div className="mt-1.5">
                          <button
                            type="button"
                            onClick={() => void discardQueued(op)}
                            disabled={preservedBusy === `discard:${op.id}`}
                            className="rounded-full border border-destructive/50 px-2.5 py-1 text-[11px] text-destructive hover:bg-destructive/10 disabled:opacity-50"
                          >
                            Discard this queued write
                          </button>
                        </div>
                      )}
                      {op.attention && stallActive && !op.parked && (
                        <p className="mt-1.5 text-muted-foreground">Discard is paused while sync is stalled — the queued write is the only copy of your latest edit.</p>
                      )}
                    </div>
                  ))}
                  {ops.length > 8 && <p className="text-muted-foreground">…and {ops.length - 8} more.</p>}
                </div>
              )}
            </div>
          )}

          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer font-medium">Advanced diagnostics & history</summary>
            <div className="mt-3 space-y-3">
          {/* Realtime */}
          <div>
            <p className="font-semibold">Multi-device sync</p>
            <p className="mt-1 text-muted-foreground">
              {realtimeLabel}
              {diag.realtime.lastEventAt ? ` · last change received ${formatTime(diag.realtime.lastEventAt)}` : " · no change received yet"}
              {diag.realtime.lastError ? ` · ${diag.realtime.lastError}` : ""}
            </p>
          </div>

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
      <div className="mt-2 space-y-1">
        {getDiagnosticResetAt() && <p className="text-muted-foreground">Diagnostic baseline: {new Date(getDiagnosticResetAt()!).toLocaleString()}</p>}
        <button type="button" disabled={preservedBusy !== null || rechecking} onClick={() => {
          if (!window.confirm("Clear historical sync logs? Actual drawings, preserved copies and pending writes will remain.")) return;
          const ok = resetDiagnosticHistory();
          setResetMessage(ok ? "History cleared. New merges will be recorded normally." : "Reset could not be completed; check browser storage.");
          setRecheckResult(""); setResolutionError(""); void refresh();
        }} className="rounded border border-border px-2 py-1">Reset diagnostic history</button>
        {resetMessage && <p role="status">{resetMessage}</p>}
      </div>
            </div>
          </details>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
