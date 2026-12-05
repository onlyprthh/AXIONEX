/**
 * Sync v2 RPC client — `axionex_commit_mutations_v2`.
 *
 * The RPC is the ONLY write path for synced tables. One op per call for
 * drawings/prefs; multi-op envelopes are preserved for paper
 * transactions (they share one operation id and commit atomically).
 *
 * Envelope op (extends the v1 AtomicMutation shape):
 *   { table, row, base_revision, base_content, hlc_ms, hlc_counter,
 *     hlc_node, kind }
 * `row` is the full new row (identity + content columns); `base_content`
 * is the merge base (drawing jsonb / prefs jsonb / row content) the op
 * was built against. The client never sends a revision to be stored —
 * the server assigns `revision = previous + 1` under the row lock.
 *
 * Per-op result (from the RPC):
 *   { table, revision, hlc_ms, hlc_counter, result, content, archived? }
 * result ∈ 'applied' | 'merged' | 'archived-loser' | 'duplicate' |
 * 'discarded-by-owner'. `content` is the live content after the op
 * (the MERGED content, not the locally-sent content) — the caller must
 * record the baseline from it.
 *
 * Rollout: `VITE_AXIONEX_SYNC_V2` gates the v2 engine. The v1 engine
 * (client-allocated revisions, 409s, dead letters) is deleted, so the
 * flag is a kill-switch, not a fallback: when explicitly "0", writes
 * are refused and the app stays local-only with a diagnostic.
 */

import { isUuid } from "../../lib/uid.ts";
import type { SyncTable } from "../supabase.ts";
import type { SyncOp } from "./journal.ts";

export const RPC_V2_PATH = "/rpc/axionex_commit_mutations_v2";

/** True unless explicitly disabled (`VITE_AXIONEX_SYNC_V2 === "0"`). */
export function syncV2Enabled(): boolean {
  return import.meta.env.VITE_AXIONEX_SYNC_V2 !== "0";
}

/** The v2 op as sent to the RPC (one element of `p_operations`). */
export interface RpcV2Op {
  table: SyncTable;
  row: Record<string, unknown>;
  base_revision: number;
  base_content: unknown;
  hlc_ms: number;
  hlc_counter: number;
  hlc_node: string;
  kind: "upsert" | "tombstone";
}

export function opToRpc(op: SyncOp): RpcV2Op {
  return {
    table: op.table,
    row: op.row,
    base_revision: op.base_revision,
    base_content: op.base_content,
    hlc_ms: op.hlc_ms,
    hlc_counter: op.hlc_counter,
    hlc_node: op.hlc_node,
    kind: op.kind,
  };
}

export type RpcV2ResultKind = "applied" | "merged" | "archived-loser" | "duplicate" | "discarded-by-owner";

export interface RpcV2OpResult {
  table: string;
  revision: number;
  hlc_ms: number;
  hlc_counter: number;
  result: RpcV2ResultKind;
  /** Live content after the op (merged content for drawings/prefs, row content otherwise). */
  content: unknown;
  /** True when the merge archived a losing version for review. */
  archived?: boolean;
  /** The archived loser's content (echoed by the server so the client can show both sides). */
  archived_content?: unknown;
  /** Why the loser was archived ('same-row-both-edited' | 'same-field-both-edited' | 'same-prefs-key-both-edited' | 'edit-vs-delete' | 'paper-diverged' | 'dead-letter-replay' | 'stale-base' | 'stale-delete'). */
  archived_reason?: string;
  /** Prefs only: the key that diverged. */
  archived_field_key?: string;
  /** The sync_conflicts row id for the archived loser. */
  archived_id?: string;
}

export function isRpcV2OpResult(value: unknown): value is RpcV2OpResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as RpcV2OpResult;
  return (
    typeof r.table === "string" &&
    typeof r.revision === "number" &&
    Number.isSafeInteger(r.revision) &&
    r.revision >= 0 &&
    typeof r.hlc_ms === "number" &&
    typeof r.hlc_counter === "number" &&
    (r.result === "applied" ||
      r.result === "merged" ||
      r.result === "archived-loser" ||
      r.result === "duplicate" ||
      r.result === "discarded-by-owner")
  );
}

/**
 * Validate a v2 receipt: one result per op, same table, and the
 * revision advanced exactly once for every op that was applied or
 * merged (a duplicate/archived-loser/noop returns the current revision).
 */
export function validRpcV2Receipt(ops: readonly RpcV2Op[], receipt: unknown): receipt is RpcV2OpResult[] {
  if (!Array.isArray(receipt) || receipt.length !== ops.length) return false;
  return ops.every((op, i) => {
    const ack: unknown = receipt[i];
    return isRpcV2OpResult(ack) && ack.table === op.table;
  });
}

export function isValidRpcV2Envelope(body: string | undefined): boolean {
  try {
    const value: unknown = JSON.parse(body ?? "");
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const env = value as { p_operation_id?: unknown; p_operations?: unknown };
    if (!isUuid(env.p_operation_id as string) || !Array.isArray(env.p_operations) || !env.p_operations.length) return false;
    for (const op of env.p_operations as Array<Record<string, unknown>>) {
      if (
        !op ||
        typeof op !== "object" ||
        typeof op.table !== "string" ||
        !op.row ||
        typeof op.row !== "object" ||
        Array.isArray(op.row) ||
        typeof op.base_revision !== "number" ||
        !Number.isSafeInteger(op.base_revision) ||
        op.base_revision < 0 ||
        typeof op.hlc_ms !== "number" ||
        typeof op.hlc_counter !== "number" ||
        typeof op.hlc_node !== "string" ||
        (op.kind !== "upsert" && op.kind !== "tombstone")
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/** Build the RPC request body for one operation id + ops (null when invalid). */
export function rpcV2Body(operationId: string, ops: readonly RpcV2Op[]): string | null {
  try {
    const body = JSON.stringify({ p_operation_id: operationId, p_operations: ops });
    return isValidRpcV2Envelope(body) ? body : null;
  } catch {
    return null;
  }
}
