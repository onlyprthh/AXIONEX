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
 *  - DRAWINGS (one row per key): per-FIELD 3-way merge against the
 *    base (the owner's decision — the more sufficient mechanism):
 *    fields changed on only one side union into one row, revision +1,
 *    no conflict, nothing archived. A field changed on both sides to
 *    different values goes to the newer-HLC side, and the loser's
 *    field value is archived (reason 'same-field-both-edited',
 *    fieldKey = the field; the archive carries the full losing
 *    drawing so Restore-as-copy can re-insert it). With no base
 *    (base_uncertain): per-field LWW by HLC, union for one-sided
 *    fields; a field the local side overwrote unseen is archived
 *    with 'dead-letter-replay' (same provenance as prefs).
 *    Edit vs delete: the tombstone wins, the edited version is
 *    archived — EXCEPT a pure restore (the op re-sends the
 *    tombstoned row's content) stamped strictly after the delete,
 *    which resurrects the row instead. Delete vs delete:
 *    idempotent, no conflict. A stale queued save must never
 *    resurrect a row deleted elsewhere.
 *  - THE OTHER 13 TABLES (one row per key): per-ROW HLC-LWW. Same
 *    row, only one side changed vs the base → take the changed side.
 *    Both changed to identical content → take it, no conflict. Both
 *    changed to different content → the newer-HLC version becomes
 *    the live row; the loser's full content is archived.
 *    Edit vs delete: the tombstone wins, the edited version is
 *    archived — EXCEPT a pure restore (the op re-sends the
 *    tombstoned row's content) stamped strictly after the delete,
 *    which resurrects the row instead. Delete vs delete:
 *    idempotent, no conflict.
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

export interface DrawingFieldsMergeOutcome {
  merged: Record<string, unknown>;
  /** One entry per field both sides changed to different values (the loser's full drawing, fieldKey names the field). */
  archived: ArchivedLoser[];
  /** True when any field differs on both sides and lost. */
  hadConflict: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Per-field 3-way merge of a drawing's JSONB content against the base
 * (the owner's decision — the more sufficient mechanism, modelled on
 * mergePrefsKeys). Drawing fields are top-level keys of the drawing
 * object; nested values (e.g. a path's points array) are atomic.
 *
 * The archive shape differs from prefs on purpose: a drawing loser is
 * archived as the FULL losing drawing with fieldKey naming the
 * diverged field (prefs archive the single key/value) because
 * Restore-as-copy needs a whole drawing to re-insert.
 *
 * `base` null = base_uncertain (the op never saw the server row):
 * per-field LWW by HLC, union for one-sided fields; a field the local
 * side overwrote unseen is archived with 'dead-letter-replay'.
 */
export function mergeDrawingFields(
  base: unknown,
  local: unknown,
  remote: unknown,
  localHlc: HlcStamp,
  remoteHlc: HlcStamp,
): DrawingFieldsMergeOutcome {
  const merged: Record<string, unknown> = {};
  const archived: ArchivedLoser[] = [];
  const localWins = compareHlc(localHlc, remoteHlc) >= 0;
  const baseRec = isRecord(base) ? base : null;
  const localRec = isRecord(local) ? local : {};
  const remoteRec = isRecord(remote) ? remote : {};
  for (const key of new Set([...Object.keys(baseRec ?? {}), ...Object.keys(localRec), ...Object.keys(remoteRec)])) {
    const b = baseRec?.[key];
    const l = localRec[key];
    const r = remoteRec[key];
    if (sameJson(l, r)) {
      if (l !== undefined) merged[key] = l;
      continue;
    }
    if (baseRec === null) {
      // base_uncertain: one-sided fields union; both-sided → newer HLC wins the field.
      if (l === undefined) {
        merged[key] = r;
        continue;
      }
      if (r === undefined) {
        merged[key] = l;
        continue;
      }
      if (localWins) {
        merged[key] = l;
        archived.push({ content: remote, winnerContent: local, baseContent: null, reason: "dead-letter-replay", fieldKey: key });
      } else {
        merged[key] = r;
        archived.push({ content: local, winnerContent: remote, baseContent: null, reason: "dead-letter-replay", fieldKey: key });
      }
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
    // Both changed to different values → newer HLC wins the live field,
    // the loser's whole version is archived (fieldKey names the field).
    if (localWins) {
      if (l !== undefined) merged[key] = l;
      archived.push({ content: remote, winnerContent: local, baseContent: base, reason: "same-field-both-edited", fieldKey: key });
    } else {
      if (r !== undefined) merged[key] = r;
      archived.push({ content: local, winnerContent: remote, baseContent: base, reason: "same-field-both-edited", fieldKey: key });
    }
  }
  return { merged, archived, hadConflict: archived.length > 0 };
}

/**
 * Merge one non-prefs row (drawings + the other 13 tables).
 *
 * @param base    The last-synced baseline content (null = row is new / base unknown).
 * @param local   The incoming op's new content (null when the op is a tombstone).
 * @param remote  The current server row content.
 * @param localHlc / remoteHlc  HLC stamps of the two versions.
 * @param localIsTombstone  The incoming op deletes the row.
 * @param perField  Drawings only: merge per field (3-way) instead of
 *   per-row LWW when both sides changed to different content.
 */
export function mergeRowContent(
  base: unknown,
  local: unknown,
  remote: unknown,
  localHlc: HlcStamp,
  remoteHlc: HlcStamp,
  localIsTombstone: boolean,
  remoteDeleted: boolean,
  perField = false,
): MergeOutcome {
  // A stale queued save must never resurrect a row deleted elsewhere —
  // but a PURE RESTORE does: an undo re-sends the row's prior content
  // with a fresh HLC stamped after the delete was acked. When the
  // op's HLC is strictly newer than the delete's AND its content is
  // identical to the tombstoned row's, it is causally newer than the
  // delete and resurrects the row. A divergent edit (different
  // content), or a restore stamped before the delete, still loses to
  // the tombstone and is archived below.
  if (remoteDeleted && !localIsTombstone) {
    if (compareHlc(localHlc, remoteHlc) > 0 && sameJson(local, remote)) {
      return { result: "applied", content: local };
    }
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
  // Both changed to different content.
  if (perField && isRecord(local) && isRecord(remote)) {
    // Drawings: per-field 3-way merge — fields changed on only one side
    // union, a field changed on both sides goes to the newer HLC and the
    // loser's field value is archived. (Non-object content falls through
    // to per-row LWW below; drawings are always objects.)
    const fields = mergeDrawingFields(base, local, remote, localHlc, remoteHlc);
    if (fields.archived.length === 0) {
      if (sameJson(fields.merged, remote)) return { result: "noop", content: remote };
      return { result: "applied", content: fields.merged };
    }
    if (sameJson(fields.merged, remote)) {
      // The op lost every field it changed: nothing to write, but the
      // losing field values are preserved for review.
      return { result: "archived-loser", content: remote, archived: fields.archived };
    }
    return { result: "merged", content: fields.merged, archived: fields.archived };
  }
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
    // A-021: an "unset" ("") from a client that never saw the server
    // row must never blank a stored value. "" means "not set / use the
    // theme default", and a client with no observed base cannot have
    // deliberately cleared the key — its "" is ignorance, not an edit
    // (proven 2 Dec 2026 ~23:05 IST: a fresh browser's first prefs op,
    // base NULL, blanked the stored preset #9092aa / #90bff926 via
    // per-key LWW). The stored value wins; the "" is archived as the
    // loser. A deliberate clear is only possible with a known base,
    // where the 3-way merge in mergePrefsKeys still lets "" win.
    if (l === "" && typeof r === "string" && r !== "") {
      merged[key] = r;
      archived.push({
        content: { [key]: l },
        winnerContent: { [key]: r },
        baseContent: null,
        reason: "dead-letter-replay",
        fieldKey: key,
      });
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
