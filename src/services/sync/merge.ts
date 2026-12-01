/**
 * Sync v2 merge rules — the TypeScript mirror of
 * `axionex_commit_mutations_v2` (supabase/migrations/*_sync_v2.sql).
 *
 * The RPC is authoritative; this module is the client-side mirror used
 * for (a) the pull-merge backstop after reconnect, (b) the cutover
 * reconciliation of the live chart_preferences conflict, and (c) tests.
 * The two implementations must stay in lockstep: same inputs, same
 * winner, same archived loser. "Newer" is always the higher
 * (hlc_ms, hlc_counter, hlc_node) lexicographically.
 *
 * Rules, per scope:
 *  - DRAWINGS / OTHER 13 TABLES (one row per key): different rows never
 *    conflict. Same row, only one side changed vs the base → take the
 *    changed side. Both changed to identical content → take it, no
 *    conflict. Both changed to different content → the newer-HLC version
 *    becomes the live row; the loser's full content is archived.
 *    Edit vs delete: the tombstone wins, the edited version is archived.
 *    Delete vs delete: idempotent, no conflict. A stale queued save must
 *    never resurrect a row deleted elsewhere.
 *  - CHART PREFERENCES (one row per symbol; symbol '' = global): per-key
 *    3-way merge against the base. Per key, only one side changed →
 *    take it; neither → keep base; both changed to the same value →
 *    take it; both changed to different values → the newer-HLC side
 *    wins the live key and the loser's key/value is archived.
 *    With no base (base_uncertain): per-key LWW by HLC for keys on both
 *    sides, union for one-sided keys; a key the local side would
 *    overwrite unseen is archived.
 *  - PAPER TABLES: a multi-row envelope is atomic — if ANY op in the
 *    envelope diverges from its base, the WHOLE envelope is archived
 *    (reason 'paper-diverged') and NOT applied.
 */

import { compareHlc, type HlcStamp } from "./hlc.ts";

/** JSONB does not preserve object-key order. Arrays still retain order. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((k) => Object.prototype.hasOwnProperty.call(right, k) && sameJson(left[k], right[k]))
  );
}

export type MergeOutcome =
  | { result: "applied"; content: unknown; archived?: ArchivedLoser[] }
  | { result: "merged"; content: unknown; archived: ArchivedLoser[] }
  | { result: "archived-loser"; content: unknown; archived: ArchivedLoser[] }
  | { result: "noop"; content: unknown };

export interface ArchivedLoser {
  /** Full content of the losing side (drawing JSON, prefs key/value, whole row). */
  content: unknown;
  /** The content it lost to, for the review UI. */
  winnerContent: unknown;
  /** The merge base, when known. */
  baseContent: unknown;
  reason: string;
  /** Prefs only: the key that diverged. */
  fieldKey?: string;
}

export interface RowVersion {
  content: unknown;
  hlc: HlcStamp;
  deleted: boolean;
}

/**
 * Merge one non-prefs row (drawings + the other 12 tables).
 *
 * @param base    The last-synced baseline content (null = row is new / base unknown).
 * @param local   The incoming op's new content (null when the op is a tombstone).
 * @param remote  The current server row content.
 * @param localHlc / remoteHlc  HLC stamps of the two versions.
 * @param localIsTombstone  The incoming op deletes the row.
 */
export function mergeRowContent(
  base: unknown,
  local: unknown,
  remote: unknown,
  localHlc: HlcStamp,
  remoteHlc: HlcStamp,
  localIsTombstone: boolean,
  remoteDeleted: boolean,
): MergeOutcome {
  // A stale queued save must never resurrect a row deleted elsewhere.
  if (remoteDeleted && !localIsTombstone) {
    return {
      result: "archived-loser",
      content: remote,
      archived: [
        {
          content: local,
          winnerContent: remote,
          baseContent: base,
          reason: "edit-vs-delete",
        },
      ],
    };
  }
  // Edit vs delete: the tombstone wins, the edited version is archived.
  if (localIsTombstone && !remoteDeleted) {
    return {
      result: "applied",
      content: null,
      archived: sameJson(remote, base)
        ? []
        : [
            {
              content: remote,
              winnerContent: null,
              baseContent: base,
              reason: "edit-vs-delete",
            },
          ],
    };
  }
  if (localIsTombstone && remoteDeleted) return { result: "noop", content: remote };
  // Only one side changed → take the changed side.
  if (sameJson(local, remote)) return { result: "noop", content: remote };
  if (sameJson(local, base)) return { result: "noop", content: remote };
  if (sameJson(remote, base)) return { result: "applied", content: local };
  // Both changed to different content → newer HLC wins live, loser archived.
  if (compareHlc(localHlc, remoteHlc) >= 0) {
    return {
      result: "merged",
      content: local,
      archived: [
        {
          content: remote,
          winnerContent: local,
          baseContent: base,
          reason: "same-row-both-edited",
        },
      ],
    };
  }
  return {
    result: "archived-loser",
    content: remote,
    archived: [
      {
        content: local,
        winnerContent: remote,
        baseContent: base,
        reason: "same-row-both-edited",
      },
    ],
  };
}

export interface PrefsMergeOutcome {
  merged: Record<string, unknown>;
  /** Keys whose loser value was archived (one archive row per key). */
  archived: ArchivedLoser[];
  /** True when any key differs from the base on both sides and lost. */
  hadConflict: boolean;
}

/**
 * Per-key 3-way merge of chart_preferences against the base.
 * `local` is the incoming op's prefs, `remote` the current server row.
 */
export function mergePrefsKeys(
  base: Record<string, unknown>,
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  localHlc: HlcStamp,
  remoteHlc: HlcStamp,
): PrefsMergeOutcome {
  const merged: Record<string, unknown> = {};
  const archived: ArchivedLoser[] = [];
  const localWins = compareHlc(localHlc, remoteHlc) >= 0;
  for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const b = base[key];
    const l = local[key];
    const r = remote[key];
    if (sameJson(l, r)) {
      if (l !== undefined) merged[key] = l;
      continue;
    }
    if (sameJson(l, b)) {
      if (r !== undefined) merged[key] = r;
      continue;
    }
    if (sameJson(r, b)) {
      if (l !== undefined) merged[key] = l;
      continue;
    }
    // Both changed to different values → newer HLC wins the live key,
    // the loser's key/value is archived.
    if (localWins) {
      if (l !== undefined) merged[key] = l;
      archived.push({
        content: { [key]: r },
        winnerContent: { [key]: l },
        baseContent: { [key]: b },
        reason: "same-prefs-key-both-edited",
        fieldKey: key,
      });
    } else {
      if (r !== undefined) merged[key] = r;
      archived.push({
        content: { [key]: l },
        winnerContent: { [key]: r },
        baseContent: { [key]: b },
        reason: "same-prefs-key-both-edited",
        fieldKey: key,
      });
    }
  }
  return { merged, archived, hadConflict: archived.length > 0 };
}

/**
 * Base-uncertain prefs merge (no baseline: the client never saw the
 * server row). Per-key LWW by HLC for keys on both sides, union for
 * one-sided keys; a key the local side would overwrite unseen is
 * archived with dead-letter-replay provenance.
 */
export function mergePrefsKeysUncertainBase(
  local: Record<string, unknown>,
  remote: Record<string, unknown>,
  localHlc: HlcStamp,
  remoteHlc: HlcStamp,
): PrefsMergeOutcome {
  const merged: Record<string, unknown> = {};
  const archived: ArchivedLoser[] = [];
  const localWins = compareHlc(localHlc, remoteHlc) >= 0;
  for (const key of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    const l = local[key];
    const r = remote[key];
    if (l === undefined) {
      merged[key] = r;
      continue;
    }
    if (r === undefined) {
      merged[key] = l;
      continue;
    }
    if (sameJson(l, r)) {
      merged[key] = l;
      continue;
    }
    if (localWins) {
      merged[key] = l;
      archived.push({
        content: { [key]: r },
        winnerContent: { [key]: l },
        baseContent: null,
        reason: "dead-letter-replay",
        fieldKey: key,
      });
    } else {
      merged[key] = r;
      archived.push({
        content: { [key]: l },
        winnerContent: { [key]: r },
        baseContent: null,
        reason: "dead-letter-replay",
        fieldKey: key,
      });
    }
  }
  return { merged, archived, hadConflict: archived.length > 0 };
}

/** Paper envelope divergence check: true when ANY op's base no longer matches the server row. */
export function paperEnvelopeDiverged(
  ops: ReadonlyArray<{ base_revision: number }>,
  currentRevisions: ReadonlyArray<number | null>,
): boolean {
  if (ops.length !== currentRevisions.length) return true;
  return ops.some((op, i) => {
    const current = currentRevisions[i];
    // A new row (current null) diverges unless its base is 0.
    if (current === null) return op.base_revision !== 0;
    return current !== op.base_revision;
  });
}
