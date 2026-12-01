/**
 * Fake sync v2 server for tests.
 *
 * A tiny in-memory stand-in for `axionex_commit_mutations_v2` + the
 * PostgREST reads. It applies the SAME merge rules as the real RPC by
 * importing the TypeScript mirror (services/sync/merge.ts), so tests
 * exercise the client + merge integration end to end. The PL/pgSQL
 * implementation in supabase/migrations/*_sync_v2.sql is tested
 * separately against a real Postgres (supabase/tests/sync-v2.sql).
 *
 * - RPC POSTs to /rpc/axionex_commit_mutations_v2: idempotent on
 *   p_operation_id (a replay returns the stored receipt, result
 *   "duplicate"), per-op merge via mergeRowContent / mergePrefsKeys,
 *   whole-envelope archival ("paper-diverged") when ANY op in a
 *   multi-op envelope diverges from its base.
 * - GETs to /rest/v1/<table>?…: return the server's rows for that
 *   table, filtered by `key=eq.value` pairs in the query string.
 * - `fail(status)` makes every RPC call fail with that HTTP status
 *   (0 = offline / network error) until `heal()` is called.
 */

import { contentForTableRow, scopeForTableRow } from "../services/revisions.ts";
import { compareHlc, type HlcStamp } from "../services/sync/hlc.ts";
import { mergePrefsKeys, mergeRowContent, sameJson, type ArchivedLoser } from "../services/sync/merge.ts";
import type { PreservedEntry } from "../services/sync/preserved.ts";
import type { RpcV2Op, RpcV2OpResult } from "../services/sync/rpc-v2.ts";

export interface FakeServerRow {
  table: string;
  /** Full PostgREST row: content columns + user_id, revision, deleted_at, hlc_*, created_at, updated_at. */
  row: Record<string, unknown>;
  revision: number;
  hlc: HlcStamp;
}

type FetchResult = { ok: boolean; status: number; json: () => Promise<unknown> };

const PAPER_TABLES = new Set(["paper_accounts", "paper_positions", "paper_orders", "paper_history"]);

function nowIso(): string {
  return new Date().toISOString();
}

export class FakeSyncServer {
  private rows = new Map<string, FakeServerRow>();
  private receipts = new Map<string, RpcV2OpResult[]>();
  private failure: number | null = null;
  /** Server-side sync_conflicts rows (the authority for axionex_list_preserved). */
  private conflicts: PreservedEntry[] = [];
  private conflictSeq = 0;
  /** Every request the fake saw, in order (for ordering assertions). */
  calls: Array<{ url: string; init?: RequestInit }> = [];
  /** RPC bodies received, in order (parsed). */
  rpcBodies: Array<{ p_operation_id: string; p_operations: RpcV2Op[] }> = [];

  /** Fail every RPC call with this HTTP status (0 = network error) until heal(). */
  fail(status: number): void {
    this.failure = status;
  }

  heal(): void {
    this.failure = null;
  }

  key(table: string, row: Record<string, unknown>): string | null {
    const scope = scopeForTableRow(table, row);
    return scope === null ? null : `${table}|${scope}`;
  }

  /** Plant a server row as another device would have written it. */
  seed(table: string, row: Record<string, unknown>, revision: number, hlc: HlcStamp): void {
    const key = this.key(table, row);
    if (!key) throw new Error(`cannot seed ${table}: no scope for ${JSON.stringify(row)}`);
    const stamp = nowIso();
    this.rows.set(key, {
      table,
      row: {
        ...row,
        revision,
        hlc_ms: hlc.ms,
        hlc_counter: hlc.counter,
        hlc_node: hlc.node,
        created_at: row.created_at ?? stamp,
        updated_at: row.updated_at ?? stamp,
      },
      revision,
      hlc,
    });
  }

  /** The server's live row for a scope (null when no row). */
  getRow(table: string, scope: string): FakeServerRow | null {
    return this.rows.get(`${table}|${scope}`) ?? null;
  }

  /** All live (non-tombstoned) rows of a table. */
  liveRows(table: string): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const [key, entry] of this.rows) {
      if (entry.table !== table || entry.row.deleted_at) continue;
      void key;
      out.push(entry.row);
    }
    return out;
  }

  /** All rows of a table, tombstones included. */
  allRows(table: string): Array<Record<string, unknown>> {
    return [...this.rows.values()].filter((e) => e.table === table).map((e) => e.row);
  }

  /** Record one archived loser in the server-side conflicts store and return its id. */
  private recordConflict(
    op: RpcV2Op,
    loser: ArchivedLoser,
    liveContent: unknown,
    liveRevision: number,
  ): string {
    this.conflictSeq += 1;
    const entry: PreservedEntry = {
      id: `fake-conflict-${op.table}-${this.conflictSeq}`,
      table: op.table,
      row_key: scopeForTableRow(op.table, op.row) ?? `${op.table}|unknown`,
      field_key: loser.fieldKey ?? null,
      local_content: loser.content,
      remote_content: liveContent,
      base_content: loser.baseContent,
      local_revision: op.base_revision,
      remote_revision: liveRevision,
      reason: loser.reason,
      status: "preserved",
      created_at: nowIso(),
      resolved_at: null,
    };
    this.conflicts.push(entry);
    return entry.id;
  }

  /** All server-side preserved rows (what axionex_list_preserved returns). */
  listConflicts(): PreservedEntry[] {
    return [...this.conflicts];
  }

  /** The fetch implementation to stub in place of the global fetch. */
  handle = async (url: string, init?: RequestInit): Promise<FetchResult> => {
    this.calls.push({ url, init });
    const method = init?.method ?? "GET";
    if (url.includes("/rpc/axionex_list_preserved") && method === "POST") {
      if (this.failure !== null) {
        return this.failure === 0
          ? Promise.reject(new Error("Network error (fake offline)"))
          : { ok: false, status: this.failure, json: async () => ({ message: `fake HTTP ${this.failure}` }) };
      }
      // The real axionex_list_preserved() RPC returns the sync_conflicts
      // columns, whose table column is named `table_name` — the stored
      // entries keep the client-side `table` field (see listConflicts),
      // so rename it here exactly like the SQL RPC's jsonb does.
      const rows = this.conflicts
        .filter((c) => c.status === "preserved")
        .map(({ table, ...rest }) => ({ ...rest, table_name: table }));
      return { ok: true, status: 200, json: async () => rows };
    }
    if (url.includes("/rpc/axionex_commit_mutations_v2") && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { p_operation_id: string; p_operations: RpcV2Op[] };
      this.rpcBodies.push(body);
      if (this.failure !== null) {
        return this.failure === 0
          ? Promise.reject(new Error("Network error (fake offline)"))
          : { ok: false, status: this.failure, json: async () => ({ message: `fake HTTP ${this.failure}` }) };
      }
      const stored = this.receipts.get(body.p_operation_id);
      if (stored) {
        // Idempotent replay: the stored receipt, marked duplicate.
        const dup = stored.map((r) => ({ ...r, result: "duplicate" as const }));
        return { ok: true, status: 200, json: async () => dup };
      }
      const results = this.applyEnvelope(body.p_operations);
      this.receipts.set(body.p_operation_id, results);
      return { ok: true, status: 200, json: async () => results };
    }
    const match = /\/rest\/v1\/([^?]+)\?/.exec(url);
    if (match && method === "GET") {
      const table = match[1]!;
      let rows = this.allRows(table);
      // The real watchlist_favorites table has no `id` column (PK is
      // user_id + symbol); the client row carries id = symbol, so the
      // PostgREST shape must not include it or merge comparisons see a
      // phantom difference.
      if (table === "watchlist_favorites") {
        rows = rows.map(({ id: _id, ...rest }) => rest);
      }
      const query = url.split("?")[1] ?? "";
      for (const pair of query.split("&")) {
        const m = /^([^=]+)=eq\.(.+)$/.exec(decodeURIComponent(pair));
        if (!m) continue;
        rows = rows.filter((r) => String(r[m[1]!] ?? "") === decodeURIComponent(m[2]!));
      }
      return { ok: true, status: 200, json: async () => rows };
    }
    return { ok: true, status: 200, json: async () => [] };
  };

  private applyEnvelope(ops: RpcV2Op[]): RpcV2OpResult[] {
    // Paper envelopes are atomic: ANY divergent op archives the WHOLE
    // envelope and nothing is applied.
    const isPaperEnvelope = ops.length > 1 && ops.every((op) => PAPER_TABLES.has(op.table));
    if (isPaperEnvelope) {
      const diverged = ops.some((op) => {
        const current = this.rows.get(this.key(op.table, op.row) ?? "");
        return current ? current.revision !== op.base_revision : op.base_revision !== 0;
      });
      if (diverged) {
        return ops.map((op) => {
          const current = this.rows.get(this.key(op.table, op.row) ?? "");
          const currentContent = current ? contentForTableRow(op.table, current.row) : null;
          const loser: ArchivedLoser = {
            content: ops.map((o) => ({ table: o.table, row: o.row })),
            winnerContent: currentContent,
            baseContent: null,
            reason: "paper-diverged",
          };
          const id = this.recordConflict(op, loser, currentContent, current?.revision ?? 0);
          return {
            table: op.table,
            revision: current?.revision ?? 0,
            hlc_ms: current?.hlc.ms ?? 0,
            hlc_counter: current?.hlc.counter ?? 0,
            result: "archived-loser" as const,
            content: currentContent,
            archived: true,
            archived_content: loser.content,
            archived_reason: "paper-diverged",
            archived_id: id,
          };
        });
      }
    }
    return ops.map((op) => this.applyOp(op));
  }

  private applyOp(op: RpcV2Op): RpcV2OpResult {
    const key = this.key(op.table, op.row) ?? `${op.table}|unknown`;
    const current = this.rows.get(key);
    const opHlc: HlcStamp = { ms: op.hlc_ms, counter: op.hlc_counter, node: op.hlc_node };
    const stamp = nowIso();

    if (!current) {
      // No row yet: insert at revision 1 (a tombstone op for a missing
      // row is a no-op ack — the row is already gone).
      if (op.kind === "tombstone") {
        return { table: op.table, revision: 0, hlc_ms: 0, hlc_counter: 0, result: "applied", content: null };
      }
      const row = {
        ...op.row,
        revision: 1,
        deleted_at: null,
        hlc_ms: opHlc.ms,
        hlc_counter: opHlc.counter,
        hlc_node: opHlc.node,
        created_at: stamp,
        updated_at: stamp,
      };
      this.rows.set(key, { table: op.table, row, revision: 1, hlc: opHlc });
      return {
        table: op.table,
        revision: 1,
        hlc_ms: opHlc.ms,
        hlc_counter: opHlc.counter,
        result: "applied",
        content: contentForTableRow(op.table, op.row),
      };
    }

    const remoteContent = contentForTableRow(op.table, current.row);
    const remoteDeleted = Boolean(current.row.deleted_at);

    if (op.table === "chart_preferences") {
      const local = (op.kind === "tombstone" ? {} : (op.row.prefs as Record<string, unknown> | undefined)) ?? {};
      const remote = (remoteContent as Record<string, unknown> | null) ?? {};
      const base = (op.base_content as Record<string, unknown> | null) ?? {};
      const outcome = mergePrefsKeys(base, local, remote, opHlc, current.hlc);
      if (sameJson(outcome.merged, remote) && outcome.archived.length === 0) {
        return {
          table: op.table,
          revision: current.revision,
          hlc_ms: current.hlc.ms,
          hlc_counter: current.hlc.counter,
          result: "applied",
          content: remote,
        };
      }
      const newRevision = current.revision + 1;
      const winnerHlc = compareHlc(opHlc, current.hlc) >= 0 ? opHlc : current.hlc;
      const row = { ...current.row, prefs: outcome.merged, revision: newRevision, deleted_at: null, hlc_ms: winnerHlc.ms, hlc_counter: winnerHlc.counter, hlc_node: winnerHlc.node, updated_at: stamp };
      this.rows.set(key, { table: op.table, row, revision: newRevision, hlc: winnerHlc });
      const conflictIds = outcome.archived.map((loser) => this.recordConflict(op, loser, outcome.merged, newRevision));
      const loser = outcome.archived[0];
      return {
        table: op.table,
        revision: newRevision,
        hlc_ms: winnerHlc.ms,
        hlc_counter: winnerHlc.counter,
        result: outcome.archived.length ? "merged" : "applied",
        content: outcome.merged,
        ...(loser
          ? {
              archived: true,
              archived_content: loser.content,
              archived_reason: loser.reason,
              archived_field_key: loser.fieldKey,
              archived_id: conflictIds[0],
            }
          : {}),
      };
    }

    const localContent = op.kind === "tombstone" ? null : contentForTableRow(op.table, op.row);
    const outcome = mergeRowContent(
      op.base_content,
      localContent,
      remoteContent,
      opHlc,
      current.hlc,
      op.kind === "tombstone",
      remoteDeleted,
      op.table === "drawings",
    );
    const losers = "archived" in outcome ? outcome.archived ?? [] : [];
    // The server is the only party that sees both versions at displacement
    // time: every archived loser lands in the conflicts store, so a tab
    // that never drained the winning op can pull it via axionex_list_preserved.
    const liveRevision = outcome.result === "applied" || outcome.result === "merged" ? current.revision + 1 : current.revision;
    const conflictIds = losers.map((loser) => this.recordConflict(op, loser, outcome.content, liveRevision));
    const loser = losers[0];
    const archivedEcho = loser
      ? {
          archived: true,
          archived_content: loser.content,
          archived_reason: loser.reason,
          ...(loser.fieldKey ? { archived_field_key: loser.fieldKey } : {}),
          archived_id: conflictIds[0],
        }
      : {};
    switch (outcome.result) {
      case "noop":
        return {
          table: op.table,
          revision: current.revision,
          hlc_ms: current.hlc.ms,
          hlc_counter: current.hlc.counter,
          result: "applied",
          content: remoteContent,
        };
      case "applied": {
        const newRevision = current.revision + 1;
        // Per-field drawing merge: the live content is the merged union,
        // not the op's row — and the row HLC is the winner's (max), not
        // the op's, when the union carries remote fields.
        const isUnion = op.table === "drawings" && !sameJson(outcome.content, localContent);
        const winnerHlc = isUnion ? (compareHlc(opHlc, current.hlc) >= 0 ? opHlc : current.hlc) : opHlc;
        const row = {
          ...current.row,
          ...op.row,
          revision: newRevision,
          deleted_at: op.kind === "tombstone" ? stamp : null,
          hlc_ms: winnerHlc.ms,
          hlc_counter: winnerHlc.counter,
          hlc_node: winnerHlc.node,
          updated_at: stamp,
        };
        if (isUnion) (row as Record<string, unknown>).drawing = outcome.content;
        this.rows.set(key, { table: op.table, row, revision: newRevision, hlc: winnerHlc });
        return {
          table: op.table,
          revision: newRevision,
          hlc_ms: winnerHlc.ms,
          hlc_counter: winnerHlc.counter,
          result: "applied",
          content: op.kind === "tombstone" ? null : isUnion ? outcome.content : contentForTableRow(op.table, op.row),
          ...archivedEcho,
        };
      }
      case "merged": {
        const newRevision = current.revision + 1;
        const winnerHlc = compareHlc(opHlc, current.hlc) >= 0 ? opHlc : current.hlc;
        const row = {
          ...current.row,
          ...op.row,
          revision: newRevision,
          deleted_at: null,
          hlc_ms: winnerHlc.ms,
          hlc_counter: winnerHlc.counter,
          hlc_node: winnerHlc.node,
          updated_at: stamp,
        };
        // Per-field drawing merge: the live content is the merged union, not the op's row.
        if (op.table === "drawings") (row as Record<string, unknown>).drawing = outcome.content;
        this.rows.set(key, { table: op.table, row, revision: newRevision, hlc: winnerHlc });
        return {
          table: op.table,
          revision: newRevision,
          hlc_ms: winnerHlc.ms,
          hlc_counter: winnerHlc.counter,
          result: "merged",
          content: op.table === "drawings" ? outcome.content : contentForTableRow(op.table, op.row),
          ...archivedEcho,
        };
      }
      case "archived-loser":
        return {
          table: op.table,
          revision: current.revision,
          hlc_ms: current.hlc.ms,
          hlc_counter: current.hlc.counter,
          result: "archived-loser",
          content: remoteContent,
          ...archivedEcho,
        };
    }
  }
}
