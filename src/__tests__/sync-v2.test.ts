/**
 * Sync v2 — the 13 brief scenarios, end to end through the real client
 * APIs against the FakeSyncServer (an in-memory stand-in for
 * `axionex_commit_mutations_v2` that applies the SAME merge rules as the
 * real RPC by importing the TS mirror, src/services/sync/merge.ts).
 * A second tab/device is simulated by posting raw v2 RPC envelopes
 * directly to `server.handle` with its own HLC node id.
 *
 * NOTE on scenario (1): the brief's test list says "two tabs, same
 * drawing, different fields → merged union, zero sync_conflicts", and
 * the per-field drawing merge implements exactly that (owner's
 * decision, 1 Dec 2026: merge is the more sufficient mechanism).
 * Same-field edits still archive the loser's field value
 * ('same-field-both-edited'); the other 13 tables keep per-row
 * HLC-LWW ('same-row-both-edited'). See docs/sync-architecture.md.
 *
 * Scenario (12) — the migration SQL against a real Postgres — lives in
 * supabase/tests/sync-v2.sql (run against a scratch Postgres 16, see
 * docs/sync-architecture.md); this file covers the client-side
 * scenarios (1)–(11) and (13).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backoffDelayMs,
  getRetryState,
  markPrefsHydrated,
  pendingSupabaseWrites,
  pullPreservedArchive,
  queueAtomicMutationsSync,
  resetPrefsHydratedForTests,
  resetRetryState,
  retrySupabaseWrites,
  supabaseDrawings,
  supabasePrefs,
} from "../services/supabase.ts";
import { getSyncDiagnostics, tableSyncState } from "../services/syncDiagnostics.ts";
import { getBaselineRevision, prefsScope, recordBaseline } from "../services/revisions.ts";
import { attentionOps, buildOp, deadLetterPrefix, listJournalOps, persistJournalOp, readDeadLetterEntries } from "../services/sync/journal.ts";
import { dismissPreserved, listPreserved, recordPreserved } from "../services/sync/preserved.ts";
import { compareHlc, hlcNow } from "../services/sync/hlc.ts";
import { isStaleBase, mergePrefsKeys, mergePrefsKeysUncertainBase, rebaseContent } from "../services/sync/merge.ts";
import { CUTOVER_QUARANTINE_PREFIX, reconcileLivePrefsConflict, runSyncV2Cutover } from "../services/sync/cutover.ts";
import { mergeRemoteDrawings } from "../hooks/useChartDrawings.ts";
import { mergePreferenceSnapshots } from "../hooks/useSupabasePrefsSync.ts";
import { restorePreservedEntry } from "../services/persistence.ts";
import { getChartPreferencesFromStorage, updateChartPreferences } from "../hooks/useChartPreferences.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { workspaceKey } from "../services/workspace-scope.ts";
import { installLocksMock } from "./locks-mock.ts";
import { FakeSyncServer } from "./sync-v2-fake-server.ts";
import type { HlcStamp } from "../services/sync/hlc.ts";

const REF = "sgnnvnvejarygpzydaqk";
const USER = "user-123";
const SYMBOL = "FX:EURUSD";

function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(user = USER): void {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  // These scenarios simulate a browser that has completed its first
  // cloud prefs load: the drain gate's hydration flag is set, so
  // base-uncertain prefs ops drain as they did before the gate (the
  // unhydrated case is covered by the A-021 tests in
  // settings-sync-fixes.test.ts).
  markPrefsHydrated();
  localStorage.setItem(
    `sb-${REF}-auth-token`,
    JSON.stringify({ access_token: fakeJwt(user), token_type: "Bearer", expires_in: 3600, user: { id: user, email: "owner@example.com" } }),
  );
}

afterEach(() => {
  resetPrefsHydratedForTests();
  vi.unstubAllEnvs();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** A second tab/device posting a raw v2 RPC envelope to the same server. */
async function deviceBOp(
  server: FakeSyncServer,
  ops: Array<Record<string, unknown>>,
): Promise<Array<Record<string, unknown>>> {
  const body = { p_operation_id: globalThis.crypto.randomUUID(), p_operations: ops };
  const res = await server.handle(`https://${REF}.supabase.co/rpc/axionex_commit_mutations_v2`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  return (await res.json()) as Array<Record<string, unknown>>;
}

function drawingRow(drawing: Record<string, unknown>, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { user_id: USER, symbol: SYMBOL, timeframe: "1h", drawing_id: drawing.id, drawing, deleted_at: null, ...overrides };
}

function mkDrawing(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, type: "trendline", price: 100, time: 1000, price2: 101, time2: 2000, color: "#2962ff", width: 1, ...overrides };
}

function laterHlc(msAhead = 5000): HlcStamp {
  return { ms: Date.now() + msAhead, counter: 0, node: "tab-b" };
}

describe("sync v2 — brief scenarios", () => {
  it("(1) two tabs, same drawing, different fields → merged union, zero sync_conflicts", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // Tab A writes the drawing (rev 1).
    const d1 = mkDrawing("d1");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(1);

    // Tab B edits a DIFFERENT field from the same base (rev 1), later HLC.
    const bDrawing = mkDrawing("d1", { width: 2 });
    const bHlc = laterHlc();
    const bReceipt = await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing), kind: "upsert", base_revision: 1, base_content: d1, hlc_ms: bHlc.ms, hlc_counter: bHlc.counter, hlc_node: bHlc.node },
    ]);
    expect(bReceipt[0]!.revision).toBe(2);
    expect(bReceipt[0]!.result).toBe("applied"); // only B changed vs the base

    // Tab A pulls: its local copy is the base, the cloud moved → adopt.
    const remote = await supabaseDrawings.list(SYMBOL);
    const pull = mergeRemoteDrawings([d1] as never, remote as never, SYMBOL, "1h");
    expect(pull.conflicts).toBe(0);
    expect(pull.merged).toEqual([bDrawing]);
    expect(pull.needsUpload).toEqual([]);
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(2);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(2);
    expect(listPreserved()).toHaveLength(0);

    // Genuine both-changed case: A edits colour (red) from base rev 2,
    // B edits width from the same base with a later HLC. Different
    // fields → the union is the live row (revision +1), no conflict,
    // nothing archived.
    const aDrawing = mkDrawing("d1", { width: 2, color: "#ff0000" });
    const aOp = buildOp("drawings", drawingRow(aDrawing), aDrawing, "upsert");
    expect(aOp).not.toBeNull();
    expect(persistJournalOp(USER, aOp!)).toBe(true);
    const bDrawing2 = mkDrawing("d1", { width: 3 });
    const bHlc2 = laterHlc();
    const bReceipt2 = await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing2), kind: "upsert", base_revision: 2, base_content: bDrawing, hlc_ms: bHlc2.ms, hlc_counter: bHlc2.counter, hlc_node: bHlc2.node },
    ]);
    expect(bReceipt2[0]!.revision).toBe(3);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // Both edits survived: B's width 3 + A's red.
    const union = mkDrawing("d1", { width: 3, color: "#ff0000" });
    const serverRow = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(serverRow.revision).toBe(4);
    expect(serverRow.row.drawing).toEqual(union);
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(4);
    expect(listPreserved()).toHaveLength(0);
    // A fresh tab reading the cloud converges to the same row.
    const fresh = mergeRemoteDrawings([], [serverRow.row] as never, SYMBOL, "1h");
    expect(fresh.merged).toEqual([union]);
    expect(fresh.needsUpload).toEqual([]);
  });

  it("(1b) pull-merge unions different-field edits against the baseline and reports the union for upload", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // Tab A writes the drawing (rev 1); tab B edits width (rev 2).
    const d1 = mkDrawing("d1");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    const bDrawing = mkDrawing("d1", { width: 2 });
    const bHlc = laterHlc();
    await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing), kind: "upsert", base_revision: 1, base_content: d1, hlc_ms: bHlc.ms, hlc_counter: bHlc.counter, hlc_node: bHlc.node },
    ]);
    // A pulls: baseline rev 2, local adopts B's width.
    const remote1 = await supabaseDrawings.list(SYMBOL);
    expect(mergeRemoteDrawings([d1] as never, remote1 as never, SYMBOL, "1h").merged).toEqual([bDrawing]);
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(2);

    // A edits colour locally (red) WITHOUT queueing an op (the signed-out
    // edit case); B edits width to 3 from the same base (rev 3).
    const localA = mkDrawing("d1", { width: 2, color: "#ff0000" });
    const bDrawing2 = mkDrawing("d1", { width: 3 });
    const bHlc2 = laterHlc();
    await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing2), kind: "upsert", base_revision: 2, base_content: bDrawing, hlc_ms: bHlc2.ms, hlc_counter: bHlc2.counter, hlc_node: bHlc2.node },
    ]);
    const remote2 = await supabaseDrawings.list(SYMBOL);
    const pull = mergeRemoteDrawings([localA] as never, remote2 as never, SYMBOL, "1h");
    const union = mkDrawing("d1", { width: 3, color: "#ff0000" });
    expect(pull.conflicts).toBe(0);
    expect(pull.merged).toEqual([union]);
    expect(listPreserved()).toHaveLength(0);
    // The union is ahead of the server row and no journal op will carry
    // it, so the caller must upload it.
    expect(pull.needsUpload).toEqual([union]);
    // The baseline stays the server row (rev 3), not the union.
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(3);
  });

  it("(1c) stale pull-merge: a baseline 99 revisions behind takes the live row wholesale, local archived 'stale-base'", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // Tab A writes the drawing (rev 1, baseline 1).
    const d1 = mkDrawing("d1");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    // Another device advances the row to rev 100 (width changed).
    const remoteDrawing = mkDrawing("d1", { width: 5 });
    server.seed("drawings", drawingRow(remoteDrawing), 100, { ms: 100000, counter: 0, node: "seed" });
    // A edits colour locally WITHOUT queueing an op (the signed-out edit
    // case) — a different field, so an ordinary merge would union it.
    const localA = mkDrawing("d1", { color: "#ff0000" });
    const remote = await supabaseDrawings.list(SYMBOL);
    const pull = mergeRemoteDrawings([localA] as never, remote as never, SYMBOL, "1h");
    // The stale backstop (server guard 5 Dec 2026): the baseline is too
    // far behind to trust a merge — the live row wins wholesale, the
    // local colour edit is archived, nothing is queued for upload.
    expect(pull.merged).toEqual([remoteDrawing]);
    expect(pull.conflicts).toBe(1);
    expect(pull.needsUpload).toEqual([]);
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(100);
    expect(listPreserved()).toHaveLength(1);
    expect(listPreserved()[0]).toMatchObject({
      table: "drawings",
      row_key: `drawing:${SYMBOL}:d1`,
      reason: "stale-base",
      local_content: localA,
      remote_content: remoteDrawing,
    });
  });

  it("(2) two tabs, same drawing, same field → newer HLC live, loser archived, Restore-as-copy + Dismiss", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    const d1 = mkDrawing("d1", { color: "#ff0000" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    // A edits the same field (colour → green) and queues it.
    const aDrawing = mkDrawing("d1", { color: "#00ff00" });
    const aOp = buildOp("drawings", drawingRow(aDrawing), aDrawing, "upsert");
    expect(aOp).not.toBeNull();
    expect(persistJournalOp(USER, aOp!)).toBe(true);
    // B edits the same field (colour → blue) from the same base, later HLC.
    const bDrawing = mkDrawing("d1", { color: "#0000ff" });
    const bHlc = laterHlc();
    const bReceipt = await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing), kind: "upsert", base_revision: 1, base_content: d1, hlc_ms: bHlc.ms, hlc_counter: bHlc.counter, hlc_node: bHlc.node },
    ]);
    expect(bReceipt[0]!.revision).toBe(2);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.row.drawing).toEqual(bDrawing);
    expect(listPreserved()).toHaveLength(1);
    const entry = listPreserved()[0]!;
    // Same field (colour): B's newer HLC wins the field; A's green is
    // archived as the full losing drawing with field_key 'color', so
    // Restore-as-copy can re-insert it.
    expect(entry).toMatchObject({ table: "drawings", reason: "same-field-both-edited", field_key: "color", local_content: aDrawing });

    // Restore-as-copy hands the loser to the drawings hook as a new drawing.
    const restored = new Promise<unknown>((resolve) => {
      window.addEventListener("nexus-sync-restore-drawing", (e) => resolve((e as CustomEvent).detail), { once: true });
    });
    expect(await restorePreservedEntry(entry.id)).toBe(true);
    const detail = (await restored) as { entry: { local_content: unknown } };
    expect(detail.entry.local_content).toEqual(aDrawing);
    expect(listPreserved()[0]!.status).toBe("restored");

    // Dismiss keeps the archive (never deletes it).
    recordPreserved({
      id: "dismiss-me",
      table: "drawings",
      row_key: `drawing:${SYMBOL}:d1`,
      field_key: "color",
      local_content: bDrawing,
      remote_content: aDrawing,
      base_content: d1,
      local_revision: 2,
      remote_revision: 1,
      reason: "same-field-both-edited",
      created_at: new Date().toISOString(),
    });
    expect(dismissPreserved("dismiss-me")).toBe(true);
    expect(listPreserved()).toHaveLength(2);
    expect(listPreserved().find((e) => e.id === "dismiss-me")!.status).toBe("dismissed");
  });

  it("(2b) a queued op that WINS with newer HLC → displaced server version archived, not silently dropped", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    const d1 = mkDrawing("d1", { color: "#ff0000" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    // A edits the same field (colour → green) and queues it.
    const aDrawing = mkDrawing("d1", { color: "#00ff00" });
    const aOp = buildOp("drawings", drawingRow(aDrawing), aDrawing, "upsert");
    expect(aOp).not.toBeNull();
    expect(persistJournalOp(USER, aOp!)).toBe(true);
    // B edits the same field (colour → blue) from the same base, but
    // with an EARLIER HLC — so A's queued op WINS on drain.
    const bDrawing = mkDrawing("d1", { color: "#0000ff" });
    const bReceipt = await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing), kind: "upsert", base_revision: 1, base_content: d1, hlc_ms: Date.now() - 60000, hlc_counter: 0, hlc_node: "tab-b" },
    ]);
    expect(bReceipt[0]!.revision).toBe(2);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // A's newer-HLC version is live at rev 3 …
    const serverRow = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(serverRow.revision).toBe(3);
    expect(serverRow.row.drawing).toEqual(aDrawing);
    expect(getBaselineRevision(`drawing:${SYMBOL}:d1`)).toBe(3);
    // … and B's displaced version is preserved for review, not dropped.
    // (The real RPC used to lose it here: the win path overwrote the
    // live row with result 'merged' and neither archived the displaced
    // version nor echoed it in the receipt. The fake server always
    // echoed it, so this pins the client half; supabase/tests/sync-v2.sql
    // pins the server half.)
    expect(listPreserved()).toHaveLength(1);
    expect(listPreserved()[0]).toMatchObject({ table: "drawings", reason: "same-field-both-edited", field_key: "color", local_content: bDrawing });
  });

  it("(2c) a stale-base tombstone archives the displaced live version, not silently deletes it", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // A writes the drawing (rev 1); B edits width from the same base (rev 2).
    const d1 = mkDrawing("d1");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    const bDrawing = mkDrawing("d1", { width: 2 });
    const bHlc = laterHlc();
    await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing), kind: "upsert", base_revision: 1, base_content: d1, hlc_ms: bHlc.ms, hlc_counter: bHlc.counter, hlc_node: bHlc.node },
    ]);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(2);

    // A deletes from the STALE base (rev 1): the tombstone wins and the
    // row is deleted at rev 3 — but B's displaced live version is
    // archived for review (edit-vs-delete), like the TS mirror has
    // always done and the SQL side now does too.
    expect(await supabaseDrawings.remove(SYMBOL, "d1", d1 as never, "1h")).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    const serverRow = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(serverRow.revision).toBe(3);
    expect(serverRow.row.deleted_at).not.toBeNull();
    expect(listPreserved()).toHaveLength(1);
    expect(listPreserved()[0]).toMatchObject({ table: "drawings", reason: "edit-vs-delete", local_content: bDrawing });
    expect(server.listConflicts()).toHaveLength(1);
    expect(server.listConflicts()[0]).toMatchObject({ table: "drawings", reason: "edit-vs-delete", local_content: bDrawing });
  });

  it("(2d) a tab that never drained the winning op pulls the server archive on refresh", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // Tab A writes the drawing (rev 1), queues a colour→green edit,
    // and tab B posts colour→blue with an EARLIER HLC (rev 2). A's op
    // drains and WINS; B's displaced blue is archived server-side.
    const d1 = mkDrawing("d1", { color: "#ff0000" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    const aDrawing = mkDrawing("d1", { color: "#00ff00" });
    const aOp = buildOp("drawings", drawingRow(aDrawing), aDrawing, "upsert");
    expect(aOp).not.toBeNull();
    expect(persistJournalOp(USER, aOp!)).toBe(true);
    const bDrawing = mkDrawing("d1", { color: "#0000ff" });
    await deviceBOp(server, [
      { table: "drawings", row: drawingRow(bDrawing), kind: "upsert", base_revision: 1, base_content: d1, hlc_ms: Date.now() - 60000, hlc_counter: 0, hlc_node: "tab-b" },
    ]);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.row.drawing).toEqual(aDrawing);
    // Tab A saw the archive via its drain receipt.
    expect(listPreserved()).toHaveLength(1);
    const serverArchiveId = listPreserved()[0]!.id;

    // A FRESH tab (no local mirror, no baselines) pulls the drawings
    // and the archive: it converges to A's green row AND sees B's
    // displaced blue in its own diagnostics — without ever draining
    // the winning op. (Before the archive-pull RPC, this tab saw
    // nothing: sync_conflicts is not PostgREST-exposed.)
    localStorage.clear();
    signIn();
    vi.stubGlobal("fetch", server.handle);
    const remote = await supabaseDrawings.list(SYMBOL);
    expect(remote).not.toBeNull();
    const pull = mergeRemoteDrawings([], remote as never, SYMBOL, "1h");
    expect(pull.merged).toEqual([aDrawing]);
    expect(listPreserved()).toHaveLength(0);
    expect(await pullPreservedArchive({ force: true })).toBe(true);
    expect(listPreserved()).toHaveLength(1);
    expect(listPreserved()[0]).toMatchObject({ id: serverArchiveId, table: "drawings", reason: "same-field-both-edited", field_key: "color", local_content: bDrawing });
    // A second pull does not duplicate the entry.
    expect(await pullPreservedArchive({ force: true })).toBe(true);
    expect(listPreserved()).toHaveLength(1);
  });

  it("(3) two tabs, prefs, disjoint keys → merged, no archive, no prompt", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // saveSync queues synchronously (not acked); drain to record the baseline.
    expect(supabasePrefs.saveSync("", { cursorMode: "cross" })).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(getBaselineRevision(prefsScope(""))).toBe(1);
    // B adds a disjoint key from the same base.
    const bHlc = laterHlc();
    const bReceipt = await deviceBOp(server, [
      {
        table: "chart_preferences",
        row: { user_id: USER, symbol: "", prefs: { cursorMode: "cross", showGrid: false }, deleted_at: null },
        kind: "upsert",
        base_revision: 1,
        base_content: { cursorMode: "cross" },
        hlc_ms: bHlc.ms,
        hlc_counter: bHlc.counter,
        hlc_node: bHlc.node,
      },
    ]);
    expect(bReceipt[0]!.revision).toBe(2);
    expect(bReceipt[0]!.result).toBe("applied");
    expect(bReceipt[0]!.archived).toBeFalsy();
    const cloud = await supabasePrefs.lookup("");
    expect(cloud!.prefs).toEqual({ cursorMode: "cross", showGrid: false });
    // Client-side mirror agrees: disjoint keys merge, no conflict.
    const { merged, conflicts } = mergePreferenceSnapshots(
      { cursorMode: "cross" },
      { cursorMode: "cross" },
      { cursorMode: "cross", showGrid: false },
    );
    expect(merged).toEqual({ cursorMode: "cross", showGrid: false });
    expect(conflicts).toEqual([]);
    expect(listPreserved()).toHaveLength(0);
  });

  it("(4) two tabs, prefs, same key → newer HLC live, loser archived per-key, restorable", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // A writes the key twice: the server now holds "dot" (rev 2).
    expect(supabasePrefs.saveSync("", { cursorMode: "cross" })).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(supabasePrefs.saveSync("", { cursorMode: "dot" })).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(getBaselineRevision(prefsScope(""))).toBe(2);
    // B changes the same key from the OLD base (rev 1, "cross") to a
    // third value, with a later HLC. Both sides diverged from the base.
    const bHlc = laterHlc();
    const bReceipt = await deviceBOp(server, [
      {
        table: "chart_preferences",
        row: { user_id: USER, symbol: "", prefs: { cursorMode: "arrow" }, deleted_at: null },
        kind: "upsert",
        base_revision: 1,
        base_content: { cursorMode: "cross" },
        hlc_ms: bHlc.ms,
        hlc_counter: bHlc.counter,
        hlc_node: bHlc.node,
      },
    ]);
    expect(bReceipt[0]!.revision).toBe(3);
    expect(bReceipt[0]!.result).toBe("merged");
    expect(bReceipt[0]!.archived_reason).toBe("same-prefs-key-both-edited");
    expect(bReceipt[0]!.archived_field_key).toBe("cursorMode");
    expect(bReceipt[0]!.archived_content).toEqual({ cursorMode: "dot" });
    expect((await supabasePrefs.lookup(""))!.prefs).toEqual({ cursorMode: "arrow" });

    // The losing tab's receipt mirrors the archive; restoring re-applies
    // the archived key as a new op (the live row is NOT overwritten whole).
    recordPreserved({
      id: String(bReceipt[0]!.archived_id),
      table: "chart_preferences",
      row_key: prefsScope(""),
      field_key: "cursorMode",
      local_content: { cursorMode: "dot" },
      remote_content: { cursorMode: "arrow" },
      base_content: { cursorMode: "cross" },
      local_revision: 2,
      remote_revision: 3,
      reason: "same-prefs-key-both-edited",
      created_at: new Date().toISOString(),
    });
    const entry = listPreserved()[0]!;
    expect(await restorePreservedEntry(entry.id)).toBe(true);
    expect((await supabasePrefs.lookup(""))!.prefs).toEqual({ cursorMode: "dot" });
    expect(listPreserved()[0]!.status).toBe("restored");
  });

  it("(5) failed writes retry forever, never dead-letter; same op_id, revision +1 on reconnect", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // The delay schedule: 1s → 2s → 4s … capped at 5 min (±25% jitter).
    // backoffDelayMs takes an injectable random, so this is deterministic.
    expect(backoffDelayMs(0, () => 0.5)).toBe(1000);
    expect(backoffDelayMs(1, () => 0.5)).toBe(2000);
    expect(backoffDelayMs(2, () => 0.5)).toBe(4000);
    expect(backoffDelayMs(10, () => 0.5)).toBe(300000);
    expect(backoffDelayMs(0, () => 0)).toBe(750);
    expect(backoffDelayMs(0, () => 1)).toBe(1250);
    // Offline (network error), then 500, then 429: the op stays queued,
    // the automatic backoff timer re-drains and fails again (attempts
    // grow — a manual retry resets the counter, so growth is observed
    // via the automatic timer), and NOTHING is ever dead-lettered.
    server.fail(0);
    const d1 = mkDrawing("d1");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    const opId = listJournalOps(USER)![0]!.id;
    expect(getRetryState().attempts).toBe(1);
    expect(getRetryState().nextRetryAtMs).toBeGreaterThan(Date.now());
    await vi.waitFor(() => expect(getRetryState().attempts).toBeGreaterThanOrEqual(2), { timeout: 5000 });
    server.fail(500);
    await retrySupabaseWrites();
    expect(pendingSupabaseWrites()).toBe(1);
    server.fail(429);
    await retrySupabaseWrites();
    expect(pendingSupabaseWrites()).toBe(1);
    expect(listJournalOps(USER)![0]!.id).toBe(opId);
    expect(readDeadLetterEntries(USER)).toEqual([]);
    for (let i = 0; i < localStorage.length; i++) {
      expect(localStorage.key(i)).not.toContain("dead-letter");
    }
    // Reconnect: the SAME op_id acks, no duplicate write, revision +1.
    server.heal();
    resetRetryState();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(server.rpcBodies.every((b) => b.p_operation_id === opId)).toBe(true);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(1);
  });

  it("(5b) kill/reload between server commit and client ack → duplicate receipt, exactly one application", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    let rejectHeld!: (e: unknown) => void;
    const held = new Promise<never>((_, reject) => {
      rejectHeld = reject;
    });
    let heldOnce = true;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const res = await server.handle(url, init);
      if (heldOnce && url.includes("/rpc/axionex_commit_mutations_v2")) {
        heldOnce = false;
        await held; // the response never arrives (tab killed)
      }
      return res;
    });
    const d1 = mkDrawing("d1");
    const write = supabaseDrawings.upsert(SYMBOL, "1h", d1 as never);
    // The server committed (rev 1) but the response is still in flight.
    await vi.waitFor(() => expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)).not.toBeNull());
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(1);
    // The tab is killed: the in-flight response never arrives.
    rejectHeld(new Error("AbortError: tab killed"));
    expect(await write).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    const opId = listJournalOps(USER)![0]!.id;
    // Reload: fresh module state, same localStorage, same server.
    vi.resetModules();
    const fresh = await import("../services/supabase.ts");
    expect(await fresh.retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // The re-send carried the same op_id and got a duplicate receipt:
    // exactly one application, revision +1 exactly.
    expect(server.rpcBodies).toHaveLength(2);
    expect(server.rpcBodies[1]!.p_operation_id).toBe(opId);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(1);
  });

  it("(6) offline-then-online catch-up: 10 edits offline → all acked in per-row order, tombstone wins, pull converges", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const d9 = mkDrawing("d9");
    server.seed("drawings", drawingRow(d9), 1, { ms: 1000, counter: 0, node: "seed" });
    server.fail(0);
    const d1 = mkDrawing("d1");
    const d2 = mkDrawing("d2");
    const d3 = mkDrawing("d3");
    const d4 = mkDrawing("d4");
    const d5 = mkDrawing("d5");
    const d6 = mkDrawing("d6");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(false);
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d2 as never)).toBe(false);
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d3 as never)).toBe(false);
    // saveSync queues (returns true) even while offline — the op stays in the journal.
    expect(supabasePrefs.saveSync("", { cursorMode: "cross" })).toBe(true);
    expect(await supabaseDrawings.remove(SYMBOL, "d2", d2 as never, "1h")).toBe(false);
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d4 as never)).toBe(false);
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d5 as never)).toBe(false);
    expect(supabasePrefs.saveSync("", { cursorMode: "cross", showGrid: false })).toBe(true);
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d6 as never)).toBe(false);
    const d9edit = mkDrawing("d9", { color: "#00ff00" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d9edit as never)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(10);
    // While A is offline, the other device deletes d9. B's device has
    // its own connection, so the server is reachable for it: heal first
    // (A's backoff timer will not fire before the immediate RPC below),
    // then drain A's journal.
    server.heal();
    const bHlc = laterHlc();
    await deviceBOp(server, [
      {
        table: "drawings",
        row: { ...drawingRow(d9), deleted_at: new Date().toISOString() },
        kind: "tombstone",
        base_revision: 1,
        base_content: d9,
        hlc_ms: bHlc.ms,
        hlc_counter: bHlc.counter,
        hlc_node: bHlc.node,
      },
    ]);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d9`)!.row.deleted_at).toBeTruthy();
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // Per-row order: d2's upsert was sent before its tombstone.
    const d2Bodies = server.rpcBodies.filter(
      (b) => b.p_operations[0]!.table === "drawings" && (b.p_operations[0]!.row as Record<string, unknown>).drawing_id === "d2",
    );
    expect(d2Bodies.map((b) => b.p_operations[0]!.kind)).toEqual(["upsert", "tombstone"]);
    // Tombstone wins over the stale save; the stale edit is preserved once.
    const d9Server = server.getRow("drawings", `drawing:${SYMBOL}:d9`)!;
    expect(d9Server.row.deleted_at).toBeTruthy();
    expect(d9Server.revision).toBe(2);
    const d9Preserved = listPreserved().filter((e) => e.row_key === `drawing:${SYMBOL}:d9`);
    expect(d9Preserved).toHaveLength(1);
    expect(d9Preserved[0]).toMatchObject({ reason: "edit-vs-delete", local_content: d9edit });
    // Pull converges byte-identically with the cloud (live rows only).
    const live = (await supabaseDrawings.list(SYMBOL))!.filter((r) => !r.deleted_at);
    const serverLive = server.liveRows("drawings");
    expect(live.map((r) => r.drawing_id).sort()).toEqual(serverLive.map((r) => String(r.drawing_id)).sort());
    for (const row of live) {
      const serverRow = serverLive.find((r) => r.drawing_id === row.drawing_id)!;
      expect(row.drawing).toEqual(serverRow.drawing);
    }
    expect((await supabasePrefs.lookup(""))!.prefs).toEqual({ cursorMode: "cross", showGrid: false });
    // The merge of the local state against the cloud drops both deleted drawings,
    // and does NOT archive d9 a second time (receipt archive + pull archive dedupe).
    const merged = mergeRemoteDrawings([d1, d3, d4, d5, d6, d9edit] as never, (await supabaseDrawings.list(SYMBOL)) as never, SYMBOL, "1h");
    expect(merged.merged.map((d) => d.id).sort()).toEqual(["d1", "d3", "d4", "d5", "d6"]);
    expect(listPreserved().filter((e) => e.row_key === `drawing:${SYMBOL}:d9`)).toHaveLength(1);
  });

  it("(7) existing-conflict cutover: rev123-vs-rev228 + 5 dead letters → merged rev229, store drained, registry cleared", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    // The live conflict: cloud chart_preferences '' at rev228, this
    // browser's last-written baseline at rev123 with divergent keys.
    const defaults = getChartPreferencesFromStorage();
    const cBase = { ...defaults, cursorMode: "cross", showGrid: true, theme: "light" };
    const cCloud = { ...defaults, showGrid: false, theme: "system" };
    recordBaseline(prefsScope(""), { server_revision: 123, hlc_ms: 500, hlc_counter: 0, hlc_node: "tab-a", content: cBase });
    server.seed("chart_preferences", { user_id: USER, symbol: "", prefs: cCloud, deleted_at: null }, 228, { ms: 1000, counter: 0, node: "seed" });
    updateChartPreferences({ cursorMode: "dot", stayInDrawingMode: true, theme: "dark" });
    const cLocal = getChartPreferencesFromStorage();
    expect(cLocal.cursorMode).toBe("dot");
    safeStorage.setJSON(workspaceKey("nexus:sync:conflicts:v1"), [
      {
        table: "chart_preferences",
        key: "global",
        local: cLocal,
        remote: cCloud,
        localRevision: 123,
        remoteRevision: 228,
        detectedAt: new Date().toISOString(),
      },
    ]);

    // The 5 dead letters (1 Dec 15:02–15:48 IST): one already-applied,
    // one superseded, one clean, one corrupt, one prefs-global (subsumed).
    const dApplied = mkDrawing("d-applied");
    server.seed("drawings", drawingRow(dApplied), 5, { ms: 1000, counter: 0, node: "seed" });
    const dSupOld = mkDrawing("d-sup", { color: "#111111" });
    const dSupNew = mkDrawing("d-sup", { color: "#222222" });
    const dClean = mkDrawing("d-clean");
    // The superseded letter's live op must exist BEFORE the cutover.
    server.fail(0);
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", dSupNew as never)).toBe(false);
    server.heal();
    expect(pendingSupabaseWrites()).toBe(1);
    const [idApplied, idSup, idClean, idCorrupt, idPrefs] = [0, 1, 2, 3, 4].map(() => globalThis.crypto.randomUUID());
    const dl = (id: string, table: string, path: string, body: string) => ({
      id,
      table,
      path,
      method: "POST" as const,
      body,
      status: 409,
      error: "PT409",
      attempts: 5,
      quarantinedAt: new Date().toISOString(),
    });
    safeStorage.setJSON(deadLetterPrefix(USER) + idApplied, dl(idApplied!, "drawings", "/drawings?on_conflict=user_id,symbol,drawing_id", JSON.stringify([{ ...drawingRow(dApplied), revision: 5 }])));
    safeStorage.setJSON(deadLetterPrefix(USER) + idSup, dl(idSup!, "drawings", "/drawings?on_conflict=user_id,symbol,drawing_id", JSON.stringify([drawingRow(dSupOld)])));
    safeStorage.setJSON(deadLetterPrefix(USER) + idClean, dl(idClean!, "drawings", "/drawings?on_conflict=user_id,symbol,drawing_id", JSON.stringify([drawingRow(dClean)])));
    safeStorage.setJSON(deadLetterPrefix(USER) + idCorrupt, dl(idCorrupt!, "drawings", "/drawings?on_conflict=user_id,symbol,drawing_id", "not-json{{{"));
    safeStorage.setJSON(
      deadLetterPrefix(USER) + idPrefs,
      dl(idPrefs!, "chart_preferences", "/chart_preferences?on_conflict=user_id,symbol", JSON.stringify([{ user_id: USER, symbol: "", prefs: cLocal, revision: 123 }])),
    );
    expect(readDeadLetterEntries(USER)).toHaveLength(5);

    const report = await runSyncV2Cutover();
    expect(report).toMatchObject({ migratedDeadLetters: 1, alreadyApplied: 1, supersededArchived: 2, quarantined: 1, registryMigrated: 0 });
    // The dead-letter store drained to empty exactly once.
    expect(readDeadLetterEntries(USER)).toEqual([]);
    // The corrupt letter's raw JSON is preserved in a quarantine key.
    const quarantined = safeStorage.getItem(workspaceKey(CUTOVER_QUARANTINE_PREFIX + idCorrupt));
    expect(quarantined).toContain("not-json{{{");
    // The live registry entry is LEFT for the reconciliation (not migrated away).
    const registryRaw = safeStorage.getItem(workspaceKey("nexus:sync:conflicts:v1"));
    expect(registryRaw).toContain("chart_preferences");

    // Reconcile: per-key 3-way merge vs the rev123 baseline, clean path.
    const result = await reconcileLivePrefsConflict(
      getChartPreferencesFromStorage() as unknown as Record<string, unknown>,
    );
    expect(result).not.toBeNull();
    expect(result!.path).toBe("clean-3way");
    expect(result!.mergedRevision).toBe(229);
    const cloudPrefs = (await supabasePrefs.lookup(""))!;
    expect(cloudPrefs.revision).toBe(229);
    expect(cloudPrefs.prefs.cursorMode).toBe("dot"); // local-only change
    expect(cloudPrefs.prefs.showGrid).toBe(false); // cloud-only change
    expect(cloudPrefs.prefs.stayInDrawingMode).toBe(true); // local-only change
    expect(cloudPrefs.prefs.theme).toBe("dark"); // same-key divergent: local HLC newer
    // Same-key loser archived per key; registry cleared only after the re-read confirmed rev229.
    const themeLoser = listPreserved().find((e) => e.table === "chart_preferences" && e.field_key === "theme");
    expect(themeLoser).toBeDefined();
    expect(themeLoser!.local_content).toEqual({ theme: "system" });
    expect(safeStorage.getItem(workspaceKey("nexus:sync:conflicts:v1"))).toBeNull();

    // Drain the replayed clean letter (op_id = the dead letter's id) and the live op.
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d-clean`)!.revision).toBe(1);
    expect(server.rpcBodies.some((b) => b.p_operation_id === idClean)).toBe(true);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d-sup`)!.row.drawing).toEqual(dSupNew);
  });

  it("(8) delete-vs-edit: tombstone wins, edited version archived, Restore-as-copy brings it back", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    const d1 = mkDrawing("d1", { color: "#ff0000" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    expect(await supabaseDrawings.remove(SYMBOL, "d1", d1 as never, "1h")).toBe(true);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(2);
    // Device B was offline: it edits d1 from the rev-1 base it last saw.
    const bDrawing = mkDrawing("d1", { color: "#00ff00" });
    const bOp = buildOp("drawings", drawingRow(bDrawing), bDrawing, "upsert", {
      base: { server_revision: 1, hlc_ms: 500, hlc_counter: 0, hlc_node: "tab-b", content: d1, updated_at: "" },
    });
    expect(bOp).not.toBeNull();
    expect(persistJournalOp(USER, bOp!)).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // The tombstone stands; B's edit is archived, not lost.
    const serverRow = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(serverRow.revision).toBe(2);
    expect(serverRow.row.deleted_at).toBeTruthy();
    expect(listPreserved()).toHaveLength(1);
    const entry = listPreserved()[0]!;
    expect(entry).toMatchObject({ reason: "edit-vs-delete", local_content: bDrawing });
    // Restore-as-copy hands the archived edit back as a new drawing.
    const restored = new Promise<unknown>((resolve) => {
      window.addEventListener("nexus-sync-restore-drawing", (e) => resolve((e as CustomEvent).detail), { once: true });
    });
    expect(await restorePreservedEntry(entry.id)).toBe(true);
    const detail = (await restored) as { entry: { local_content: unknown } };
    expect(detail.entry.local_content).toEqual(bDrawing);
    expect(listPreserved()[0]!.status).toBe("restored");
  });

  it("(8b) undo-restore: a pure restore stamped after the delete resurrects the row; a stale restore still loses", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);

    const d1 = mkDrawing("d1", { color: "#ff0000" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(true);
    expect(await supabaseDrawings.remove(SYMBOL, "d1", d1 as never, "1h")).toBe(true);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(2);
    // The undo re-sends the exact pre-delete drawing (same content)
    // with the tombstone as its base and a fresh stamp (hlcNow is
    // monotonic, so it orders after the delete): the row comes back.
    const restoreOp = buildOp("drawings", drawingRow(d1), d1, "upsert", {
      base: { server_revision: 2, hlc_ms: 0, hlc_counter: 0, hlc_node: "", content: d1, updated_at: "" },
    });
    expect(restoreOp).not.toBeNull();
    expect(persistJournalOp(USER, restoreOp!)).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    const resurrected = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(resurrected.revision).toBe(3);
    expect(resurrected.row.deleted_at).toBeNull();
    expect(listPreserved()).toHaveLength(0);
    // Delete it again, then replay the same restore content with a
    // stamp OLDER than the delete: a stale save must never resurrect.
    expect(await supabaseDrawings.remove(SYMBOL, "d1", d1 as never, "1h")).toBe(true);
    expect(server.getRow("drawings", `drawing:${SYMBOL}:d1`)!.revision).toBe(4);
    const staleOp = buildOp("drawings", drawingRow(d1), d1, "upsert", {
      base: { server_revision: 4, hlc_ms: 0, hlc_counter: 0, hlc_node: "", content: d1, updated_at: "" },
    });
    expect(staleOp).not.toBeNull();
    staleOp!.hlc_ms = 1;
    staleOp!.hlc_counter = 0;
    staleOp!.hlc_node = "tab-b";
    expect(persistJournalOp(USER, staleOp!)).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    const stillDeleted = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(stillDeleted.revision).toBe(4);
    expect(stillDeleted.row.deleted_at).toBeTruthy();
    expect(listPreserved()).toHaveLength(1);
    expect(listPreserved()[0]).toMatchObject({ reason: "edit-vs-delete", local_content: d1 });
  });

  it("(9) paper atomicity: an envelope with a stale account base is archived whole — nothing applied, balances unchanged", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    server.seed(
      "paper_accounts",
      { user_id: USER, id: "acct-1", label: "Demo Account", balance: 100000, currency: "USD", deleted_at: null },
      5,
      { ms: 1000, counter: 0, node: "seed" },
    );
    // A paper transaction: account debit + new position, led by the account mutation.
    // The account base is STALE (rev 4; the server is at rev 5).
    const operationId = globalThis.crypto.randomUUID();
    expect(
      queueAtomicMutationsSync(operationId, [
        { table: "paper_accounts", row: { user_id: USER, id: "acct-1", label: "Demo Account", balance: 99000, currency: "USD", deleted_at: null }, expected_revision: 4, kind: "upsert" },
        { table: "paper_positions", row: { user_id: USER, id: "pos-1", account_id: "acct-1", symbol: SYMBOL, qty: 1, deleted_at: null }, expected_revision: 0, kind: "upsert" },
      ] as never),
    ).toBe(true);
    expect(await retrySupabaseWrites()).toBe(true);
    expect(pendingSupabaseWrites()).toBe(0);
    // Nothing was applied: the balance is unchanged and no position exists.
    const account = server.getRow("paper_accounts", "paper_accounts:Demo Account")!;
    expect(account.revision).toBe(5);
    expect((account.row as Record<string, unknown>).balance).toBe(100000);
    expect(server.liveRows("paper_positions")).toHaveLength(0);
    // The whole envelope is preserved for review (paper-diverged): one
    // archive entry per op in the envelope, each carrying the full
    // envelope payload so the transaction can be reviewed as a whole.
    expect(listPreserved()).toHaveLength(2);
    expect(listPreserved().every((e) => e.reason === "paper-diverged")).toBe(true);
    expect((listPreserved()[0]!.local_content as Array<unknown>)).toHaveLength(2);
    const body = server.rpcBodies.find((b) => b.p_operation_id === operationId);
    expect(body).toBeDefined();
    expect(body!.p_operations).toHaveLength(2);
  });

  it("(10) HLC skew: a fast-clock device does not permanently win; a causally-later write from a slow-clock device still orders after", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    const realNow = Date.now();
    // Device F's clock runs +5 minutes. It writes first.
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow + 5 * 60 * 1000);
    const fDrawing = mkDrawing("d1", { color: "#ff0000" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", fDrawing as never)).toBe(true);
    const fRow = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(fRow.revision).toBe(1);
    expect(fRow.hlc.ms).toBeGreaterThanOrEqual(realNow + 5 * 60 * 1000);
    // Device S's clock is correct (5 min behind F). It PULLS F's row
    // first — the pull advances its HLC past F's stamp — then writes.
    nowSpy.mockImplementation(() => realNow);
    const remote = await supabaseDrawings.list(SYMBOL);
    const pull = mergeRemoteDrawings([], remote as never, SYMBOL, "1h");
    expect(pull.merged).toEqual([fDrawing]);
    expect(compareHlc(hlcNow(), { ms: fRow.hlc.ms, counter: fRow.hlc.counter, node: fRow.hlc.node })).toBeGreaterThan(0);
    const sDrawing = mkDrawing("d1", { color: "#0000ff" });
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", sDrawing as never)).toBe(true);
    const sRow = server.getRow("drawings", `drawing:${SYMBOL}:d1`)!;
    expect(sRow.revision).toBe(2);
    expect(sRow.row.drawing).toEqual(sDrawing);
    // S's causally-later stamp orders AFTER F's fast-clock stamp.
    expect(compareHlc({ ms: sRow.hlc.ms, counter: sRow.hlc.counter, node: sRow.hlc.node }, { ms: fRow.hlc.ms, counter: fRow.hlc.counter, node: fRow.hlc.node })).toBeGreaterThan(0);
    nowSpy.mockRestore();
  });

  it("(11) revision-drift regression: two profiles alternating writes to the same prefs row 50 times → zero 409s, zero dead letters, revision strictly +1", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    for (let i = 0; i < 50; i++) {
      const cloud = await supabasePrefs.lookup("");
      const current = (cloud?.prefs ?? {}) as Record<string, unknown>;
      if (i % 2 === 0) {
        // Profile A (this client): its baseline is stale after B's write;
        // the server MERGES the stale base instead of 409ing.
        expect(supabasePrefs.saveSync("", { ...current, aCounter: i })).toBe(true);
        expect(await retrySupabaseWrites()).toBe(true);
      } else {
        // Profile B (second device): posts from the latest revision.
        const hlc = laterHlc();
        const receipt = await deviceBOp(server, [
          {
            table: "chart_preferences",
            row: { user_id: USER, symbol: "", prefs: { ...current, bCounter: i }, deleted_at: null },
            kind: "upsert",
            base_revision: cloud!.revision,
            base_content: current,
            hlc_ms: hlc.ms,
            hlc_counter: hlc.counter,
            hlc_node: hlc.node,
          },
        ]);
        expect(receipt[0]!.revision).toBe(i + 1);
        expect(receipt[0]!.result).toBe("applied");
      }
      const after = await supabasePrefs.lookup("");
      expect(after!.revision).toBe(i + 1);
      expect(after!.prefs.aCounter).toBe(i % 2 === 0 ? i : i - 1);
      // bCounter is untouched until the first odd iteration.
      expect(after!.prefs.bCounter).toBe(i === 0 ? undefined : i % 2 === 1 ? i : i - 1);
    }
    expect(server.getRow("chart_preferences", "prefs:")!.revision).toBe(50);
    expect(server.rpcBodies).toHaveLength(50);
    expect(pendingSupabaseWrites()).toBe(0);
    expect(readDeadLetterEntries(USER)).toEqual([]);
    for (let i = 0; i < localStorage.length; i++) {
      expect(localStorage.key(i)).not.toContain("dead-letter");
    }
    // Both writers converge on the same row.
    const finalPrefs = (await supabasePrefs.lookup(""))!.prefs as Record<string, unknown>;
    expect(finalPrefs).toEqual({ aCounter: 48, bCounter: 49 });
  });

  it("(13) diagnostics honesty: pending ops → retrying with attempt count and next-retry time, never synced; attention names the op", async () => {
    installLocksMock();
    signIn();
    const server = new FakeSyncServer();
    vi.stubGlobal("fetch", server.handle);
    // Never written: the drawings table is "local", never "synced".
    expect(getSyncDiagnostics().tables.find((t) => t.table === "drawings")!.state).toBe("local");
    // A pending op with a failed drain → retrying, with attempt count + next-retry time.
    server.fail(0);
    const d1 = mkDrawing("d1");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d1 as never)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    const diag = getSyncDiagnostics();
    expect(diag.tables.find((t) => t.table === "drawings")!.state).toBe("retrying");
    expect(diag.retry.attempts).toBeGreaterThan(0);
    expect(diag.retry.nextRetryAtMs).toBeGreaterThan(Date.now());
    expect(diag.pendingTotal).toBe(1);
    expect(tableSyncState("drawings", { pending: 1, attention: 0, retryAttempts: diag.retry.attempts })).toBe("retrying");
    // With no backoff running, the state is offline when the browser
    // reports offline (jsdom does) and saving when it reports online.
    expect(tableSyncState("drawings", { pending: 1, attention: 0, retryAttempts: 0 })).toBe("offline");
    Object.defineProperty(window.navigator, "onLine", { value: true, configurable: true });
    expect(tableSyncState("drawings", { pending: 1, attention: 0, retryAttempts: 0 })).toBe("saving");
    // After the ack, zero pending + ack at/after the last local change → synced.
    server.heal();
    expect(await retrySupabaseWrites()).toBe(true);
    const after = getSyncDiagnostics();
    expect(after.pendingTotal).toBe(0);
    expect(after.tables.find((t) => t.table === "drawings")!.state).toBe("synced");
    // Attention: an op the server refuses as written (409) is named,
    // stays queued, and the local edit is still safe in the journal.
    server.fail(409);
    const d2 = mkDrawing("d2");
    expect(await supabaseDrawings.upsert(SYMBOL, "1h", d2 as never)).toBe(false);
    expect(pendingSupabaseWrites()).toBe(1);
    const diag2 = getSyncDiagnostics();
    expect(diag2.attentionTotal).toBe(1);
    expect(diag2.tables.find((t) => t.table === "drawings")!.state).toBe("attention");
    const attention = attentionOps(USER);
    expect(attention).toHaveLength(1);
    expect(attention[0]).toMatchObject({ table: "drawings", row_key: `drawing:${SYMBOL}:d2`, new_content: d2 });
    expect(attention[0]!.last_error).toBeTruthy();
  });
});

// Scenario (12) — the migration SQL against a real Postgres 16 — is
// covered by supabase/tests/sync-v2.sql (idempotency, pre-existing rows
// byte-identical, backfilled HLC populated, guard trigger gone); see
// docs/sync-architecture.md for what was verified against real Postgres
// vs the TypeScript mirror only.

// A-021: an "unset" ("") from a client that never saw the server row
// must never blank a stored value. Proven 2 Dec 2026 ~23:05 IST: a
// fresh browser's first prefs op (base NULL, all-defaults snapshot)
// blanked the stored preset (colorBackground #9092aa, candleUpColor
// #90bff926) via per-key LWW because its HLC was newer.
describe("uncertain-base prefs merge never blanks stored values (A-021)", () => {
  const stored = { colorBackground: "#9092aa", candleUpColor: "#90bff926", topMargin: "10" };
  const newer: HlcStamp = { ms: 200, counter: 0, node: "fresh-browser" };
  const older: HlcStamp = { ms: 100, counter: 0, node: "server" };

  it("an empty-string local loses to a stored non-empty string even with a newer HLC", () => {
    const local = { colorBackground: "", candleUpColor: "", topMargin: "10" };
    const outcome = mergePrefsKeysUncertainBase(local, stored, newer, older);
    expect(outcome.merged).toEqual(stored);
    expect(outcome.archived.map((a) => a.fieldKey).sort()).toEqual(["candleUpColor", "colorBackground"]);
    expect(outcome.archived.every((a) => a.reason === "dead-letter-replay")).toBe(true);
    expect(outcome.archived.every((a) => (a.content as Record<string, unknown>)[a.fieldKey!] === "")).toBe(true);
  });

  it("a non-empty local value does NOT beat a stored empty one (A-025: the stored value wins unseen keys)", () => {
    const outcome = mergePrefsKeysUncertainBase(
      { colorBackground: "#000000" },
      { colorBackground: "" },
      newer,
      older,
    );
    // A-025: with no observed base the client cannot have observed ANY
    // stored value — including "" — so the stored value wins and the
    // local value is archived, exactly like the A-021 ""-vs-string
    // case in reverse. (A deliberate set with a known base still wins
    // via the 3-way merge; see the test below.)
    expect(outcome.merged).toEqual({ colorBackground: "" });
    expect(outcome.archived).toHaveLength(1);
    expect(outcome.archived[0]).toMatchObject({
      fieldKey: "colorBackground",
      content: { colorBackground: "#000000" },
      reason: "dead-letter-replay",
    });
  });

  it("a deliberate clear with a known base still wins (the guard only covers unseen values)", () => {
    // The sender observed #9092aa and cleared it: base == remote, local
    // changed the key to "" — the 3-way merge lets the clear win.
    const outcome = mergePrefsKeys(
      { colorBackground: "#9092aa" },
      { colorBackground: "" },
      { colorBackground: "#9092aa" },
      newer,
      older,
    );
    expect(outcome.merged).toEqual({ colorBackground: "" });
  });
});

// A-025: the A-021 guard only covered ""-vs-string, so plain LWW in
// the base-NULL branch flipped the non-string keys (sessionBreaks,
// showVolume, sessionBreaksLineStyle, margins) when a fresh browser's
// newer HLC beat the stored row (proven live 3 Dec 2026 ~01:39 IST).
// Now the stored value wins every key both sides hold with different
// values; only keys the stored row lacks are genuinely new information.
describe("uncertain-base prefs merge never overwrites an unseen stored value (A-025)", () => {
  const stored = {
    sessionBreaks: true,
    showVolume: true,
    sessionBreaksLineStyle: "solid",
    colorBackground: "#9092aa",
    topMargin: "10",
  };
  const newer: HlcStamp = { ms: 200, counter: 0, node: "fresh-browser" };
  const older: HlcStamp = { ms: 100, counter: 0, node: "server" };

  it("archives a local boolean / non-empty-string loser and keeps the remote value, even with a newer local HLC", () => {
    const local = {
      sessionBreaks: false,
      showVolume: false,
      sessionBreaksLineStyle: "dashed",
      colorBackground: "",
      topMargin: "10",
    };
    const outcome = mergePrefsKeysUncertainBase(local, stored, newer, older);
    expect(outcome.merged).toEqual(stored);
    expect(outcome.archived.map((a) => a.fieldKey).sort()).toEqual([
      "colorBackground",
      "sessionBreaks",
      "sessionBreaksLineStyle",
      "showVolume",
    ]);
    expect(outcome.archived.every((a) => a.reason === "dead-letter-replay")).toBe(true);
    expect(outcome.archived.find((a) => a.fieldKey === "sessionBreaks")).toMatchObject({
      content: { sessionBreaks: false },
      winnerContent: { sessionBreaks: true },
    });
    expect(outcome.archived.find((a) => a.fieldKey === "sessionBreaksLineStyle")).toMatchObject({
      content: { sessionBreaksLineStyle: "dashed" },
      winnerContent: { sessionBreaksLineStyle: "solid" },
    });
  });

  it("a key the stored row lacks is genuinely new information and still wins from the local side", () => {
    const outcome = mergePrefsKeysUncertainBase(
      { cursorMode: "arrow", colorBackground: "" },
      { colorBackground: "#9092aa" },
      newer,
      older,
    );
    expect(outcome.merged).toEqual({ cursorMode: "arrow", colorBackground: "#9092aa" });
    expect(outcome.archived.map((a) => a.fieldKey)).toEqual(["colorBackground"]);
  });
});

describe("stale-base predicate + rebase (server guard 5 Dec 2026)", () => {
  it("isStaleBase uses window 25 for prefs, 50 for other tables; the boundary itself is not stale", () => {
    // Prefs: gap 25 is inside the window, 26 is stale.
    expect(isStaleBase("chart_preferences", 1428, 1453)).toBe(false);
    expect(isStaleBase("chart_preferences", 1427, 1453)).toBe(true);
    // Drawings: gap 50 is inside the window, 51 is stale.
    expect(isStaleBase("drawings", 950, 1000)).toBe(false);
    expect(isStaleBase("drawings", 949, 1000)).toBe(true);
    // The A-030 zombie shape: base 916 vs live 1453.
    expect(isStaleBase("chart_preferences", 916, 1453)).toBe(true);
    expect(isStaleBase("drawings", 916, 1453)).toBe(true);
    // A base-uncertain op is never stale by this rule (A-021/A-025 govern it).
    expect(isStaleBase("chart_preferences", null, 1453)).toBe(false);
    expect(isStaleBase("drawings", undefined, 1453)).toBe(false);
    // A current base is never stale.
    expect(isStaleBase("drawings", 1000, 1000)).toBe(false);
  });

  it("rebaseContent keeps keys the user changed vs the base and takes live for the rest", () => {
    // User changed b; the server changed a. Both survive.
    expect(
      rebaseContent({ a: 1, b: 2, c: 3 }, { a: 1, b: 99, c: 3 }, { a: 7, b: 2, c: 3 }),
    ).toEqual({ a: 7, b: 99, c: 3 });
    // A key the user changed survives even when the server deleted it.
    expect(rebaseContent({ a: 1, b: 2 }, { a: 9, b: 2 }, { b: 2 })).toEqual({ a: 9, b: 2 });
    // A key the user never touched takes the live value — including a live deletion.
    expect(rebaseContent({ a: 1, b: 2 }, { a: 1, b: 2 }, { b: 2 })).toEqual({ b: 2 });
    // A null base treats every local key as changed.
    expect(rebaseContent(null, { a: 1 }, { a: 2, b: 3 })).toEqual({ a: 1, b: 3 });
    // Non-object content rebases wholesale to the local value.
    expect(rebaseContent({ a: 1 }, "local", "remote")).toBe("local");
  });
});
