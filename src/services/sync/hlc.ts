/**
 * Hybrid Logical Clock (HLC) for sync v2.
 *
 * The HLC is ordering METADATA only — it never decides alone what is
 * kept. The server is the ordering authority (server-assigned revision
 * under the advisory lock); the HLC only breaks ties deterministically
 * when two versions of the same row diverged, so every tab/device
 * converges on the same winner without a round trip.
 *
 * HLC (Kulkarni et al.): a timestamp is (ms, counter, node). `now()`
 * never goes backwards on a device; `update(remote)` advances the local
 * clock past any remote timestamp seen, so a causally-later write from
 * a slow-clock device still orders after the write it observed.
 * Comparison is lexicographic on (ms, counter, node).
 *
 * The node id is one persistent per-browser UUID
 * (`nexus:sync:node-id:v1`), generated once. Clock skew does not let a
 * fast-clock device permanently win: a device whose clock runs +5 min
 * stamps high `ms`, but the next write from any other device that has
 * SEEN that stamp advances past it (update), so ordering follows
 * causality, not wall-clock accuracy.
 */

import { safeStorage } from "../../lib/safe-storage.ts";
import { workspaceKey } from "../workspace-scope.ts";

export interface HlcStamp {
  ms: number;
  counter: number;
  node: string;
}

const NODE_ID_KEY = "nexus:sync:node-id:v1";
const HLC_KEY = "nexus:sync:hlc:v1";

/** One persistent node id per browser (generated once, never rotated). */
export function nodeId(): string {
  try {
    const existing = safeStorage.getItem(workspaceKey(NODE_ID_KEY));
    if (existing) return existing;
  } catch {
    // Fall through to generating a fresh id.
  }
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `node-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  try {
    safeStorage.setItem(workspaceKey(NODE_ID_KEY), id);
  } catch {
    // Best-effort; an unpersisted id still orders this session's writes.
  }
  return id;
}

interface HlcState {
  ms: number;
  counter: number;
}

function readState(): HlcState {
  try {
    const raw = safeStorage.getItem(workspaceKey(HLC_KEY));
    if (!raw) return { ms: 0, counter: 0 };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ms: 0, counter: 0 };
    const ms = (parsed as HlcState).ms;
    const counter = (parsed as HlcState).counter;
    return {
      ms: typeof ms === "number" && Number.isFinite(ms) ? Math.floor(ms) : 0,
      counter: typeof counter === "number" && Number.isFinite(counter) ? Math.floor(counter) : 0,
    };
  } catch {
    return { ms: 0, counter: 0 };
  }
}

function writeState(state: HlcState): void {
  try {
    safeStorage.setJSON(workspaceKey(HLC_KEY), state);
  } catch {
    // Best-effort; the in-memory stamp below still orders this session.
  }
}

let memoryState: HlcState | null = null;

function currentState(): HlcState {
  if (!memoryState) memoryState = readState();
  return memoryState;
}

/**
 * Stamp a new local write. ms = max(Date.now(), last ms); the counter
 * increments only when the millisecond is unchanged.
 */
export function hlcNow(): HlcStamp {
  const state = currentState();
  const now = Date.now();
  const ms = Math.max(now, state.ms);
  const counter = ms === state.ms ? state.counter + 1 : 0;
  memoryState = { ms, counter };
  writeState(memoryState);
  return { ms, counter, node: nodeId() };
}

/**
 * Read-path observation: advance the local clock past a remote stamp,
 * but only when the remote stamp is actually newer than the local state.
 * Unlike hlcUpdate (the full Kulkarni event step, which always moves
 * the clock and increments the counter), observing an already-seen
 * stamp is a no-op here so pulls do not inflate the counter. Called
 * from recordBaseline, so every pull and every ack that carries a row
 * HLC advances the clock — a causally-later write from a slow-clock
 * device still orders after the write it observed.
 */
export function hlcObserve(remote: { ms: number; counter: number }): void {
  const state = currentState();
  if (remote.ms < state.ms) return;
  if (remote.ms === state.ms && remote.counter <= state.counter) return;
  const ms = Math.max(state.ms, Date.now(), remote.ms);
  const counter = ms === remote.ms ? Math.max(state.counter, remote.counter) : 0;
  memoryState = { ms, counter };
  writeState(memoryState);
}

/**
 * Advance the local clock past a remote stamp (called on every pull /
 * ack that carries a row HLC). Returns the merged local state.
 */
export function hlcUpdate(remote: { ms: number; counter: number }): HlcStamp {
  const state = currentState();
  const now = Date.now();
  const ms = Math.max(state.ms, now, remote.ms);
  let counter: number;
  if (ms === state.ms && ms === remote.ms) {
    counter = Math.max(state.counter, remote.counter) + 1;
  } else if (ms === state.ms) {
    counter = state.counter + 1;
  } else if (ms === remote.ms) {
    counter = remote.counter + 1;
  } else {
    counter = 0;
  }
  memoryState = { ms, counter };
  writeState(memoryState);
  return { ms, counter, node: nodeId() };
}

/** Lexicographic comparison: negative when a < b, 0 when equal, positive when a > b. */
export function compareHlc(
  a: { ms: number; counter: number; node: string },
  b: { ms: number; counter: number; node: string },
): number {
  if (a.ms !== b.ms) return a.ms - b.ms;
  if (a.counter !== b.counter) return a.counter - b.counter;
  if (a.node === b.node) return 0;
  return a.node < b.node ? -1 : 1;
}

/** The zero stamp: sorts before every real stamp (used for backfilled rows). */
export const ZERO_HLC: HlcStamp = { ms: 0, counter: 0, node: "" };

export function isZeroHlc(stamp: { ms: number; counter: number; node: string }): boolean {
  return stamp.ms === 0 && stamp.counter === 0 && stamp.node === "";
}

/** Normalize a row's stored HLC columns into a stamp (defensive: missing/invalid → zero). */
export function hlcFromRow(row: {
  hlc_ms?: unknown;
  hlc_counter?: unknown;
  hlc_node?: unknown;
}): HlcStamp {
  const ms = typeof row.hlc_ms === "number" && Number.isFinite(row.hlc_ms) ? Math.floor(row.hlc_ms) : 0;
  const counter =
    typeof row.hlc_counter === "number" && Number.isFinite(row.hlc_counter) ? Math.floor(row.hlc_counter) : 0;
  const node = typeof row.hlc_node === "string" ? row.hlc_node : "";
  return { ms, counter, node };
}
