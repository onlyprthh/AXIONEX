/**
 * Supabase Realtime client for multi-device sync (Phase 4), plus a
 * poll-based fallback with the same observable behaviour.
 *
 * Realtime is a plain WebSocket to the project's Realtime endpoint — no
 * @supabase/supabase-js dependency. One channel (`realtime:nexus-sync`)
 * subscribes to `postgres_changes` for all 13 Phase 2 tables, filtered
 * to the signed-in owner (`user_id=eq.<userId>`). A remote INSERT /
 * UPDATE / DELETE debounces into a `reloadCollection(table)` for that
 * table, so a change on one device reaches this device's cache without
 * a reload.
 *
 * Honest status: the module reports whether the socket is connected,
 * connecting, polling, or failed — and the diagnostics panel shows it.
 * Delivery could NOT be verified from the test VM (outbound websockets
 * are blocked there — the same reason the Deriv feed shows
 * "SYNCHRONIZING"). When the socket cannot connect, the client falls
 * back to polling (45 s, visible tab only) automatically, so sync still
 * propagates; the panel says "Polling", never "Realtime".
 *
 * Drawings + chart_preferences are NOT subscribed here: they are loaded
 * per symbol by their hooks, which listen for the same remote event and
 * reload the current symbol. The 13 collections are the subscribed set.
 *
 * This module is lazy-loaded (the prefs-sync hook imports it only after
 * sign-in) so it adds nothing to the first-load payload.
 */

import { backoffDelayMs, getSupabaseAccessToken, isSupabaseConfigured, syncUserId } from "./supabase.ts";
import { reloadCollection, SYNCED_TABLES, SYNC_REMOTE_EVENT } from "./persistence.ts";
import type { SyncTable } from "./supabase.ts";

export type RealtimeStatus = "disabled" | "connecting" | "connected" | "polling" | "failed";

export interface RealtimeState {
  status: RealtimeStatus;
  /** ISO time of the last change event received (null when none yet). */
  lastEventAt: string | null;
  /** Last connection error (null when connected). */
  lastError: string | null;
  /** Tables subscribed on the live channel (empty while polling). */
  subscribedTables: SyncTable[];
  /** Consecutive failed connection attempts. */
  attempts: number;
}

export const REALTIME_STATUS_EVENT = "nexus-realtime-status";

const POLL_INTERVAL_MS = 45_000;
const HEARTBEAT_MS = 30_000;
const MAX_SOCKET_ATTEMPTS_BEFORE_POLL = 3;
const SOCKET_RETRY_AFTER_POLL_MS = 300_000;

let state: RealtimeState = { status: "disabled", lastEventAt: null, lastError: null, subscribedTables: [], attempts: 0 };
let socket: WebSocket | null = null;
let refCounter = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let started = false;
let stopped = false;
const reloadTimers = new Map<SyncTable, ReturnType<typeof setTimeout>>();

function setState(patch: Partial<RealtimeState>): void {
  state = { ...state, ...patch };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(REALTIME_STATUS_EVENT, { detail: { ...state } }));
  }
}

export function getRealtimeState(): RealtimeState {
  return { ...state };
}

function supabaseHost(): string {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function anonKey(): string {
  return (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) ?? "";
}

function scheduleReload(table: SyncTable): void {
  const existing = reloadTimers.get(table);
  if (existing) clearTimeout(existing);
  reloadTimers.set(
    table,
    setTimeout(() => {
      reloadTimers.delete(table);
      void reloadCollection(table).catch(() => undefined);
    }, 500),
  );
}

function handleMessage(raw: string): void {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;
  const { event, topic, payload } = msg as { event?: unknown; topic?: unknown; payload?: unknown };
  if (event === "postgres_changes" && payload && typeof payload === "object") {
    const data = (payload as { data?: { table?: unknown; type?: unknown } }).data;
    const table = typeof data?.table === "string" ? data.table : null;
    if (table && (SYNCED_TABLES as readonly string[]).includes(table)) {
      setState({ lastEventAt: new Date().toISOString() });
      scheduleReload(table as SyncTable);
    }
    return;
  }
  if (event === "phx_reply" && topic === "realtime:nexus-sync" && payload && typeof payload === "object") {
    const status = (payload as { status?: unknown }).status;
    if (status === "ok") {
      setState({ status: "connected", lastError: null, subscribedTables: [...SYNCED_TABLES], attempts: 0 });
      stopPolling();
    } else if (status === "error") {
      setState({ lastError: "Realtime subscription rejected" });
      closeSocket();
      scheduleReconnect();
    }
  }
}

function startHeartbeat(): void {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      refCounter += 1;
      socket.send(JSON.stringify({ topic: "phoenix", event: "heartbeat", payload: {}, ref: String(refCounter) }));
    }
  }, HEARTBEAT_MS);
}

function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function closeSocket(): void {
  stopHeartbeat();
  if (socket) {
    try {
      socket.close();
    } catch {
      // Already closed.
    }
    socket = null;
  }
}

function joinChannel(): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const userId = syncUserId();
  const token = getSupabaseAccessToken();
  if (!userId || !token) return;
  refCounter += 1;
  socket.send(JSON.stringify({
    topic: "realtime:nexus-sync",
    event: "phx_join",
    payload: {
      config: {
        broadcast: { ack: false, self: false },
        presence: { key: "" },
        postgres_changes: SYNCED_TABLES.map((table) => ({
          event: "*",
          schema: "public",
          table,
          filter: `user_id=eq.${userId}`,
        })),
      },
      access_token: token,
    },
    ref: String(refCounter),
  }));
}

function connectSocket(): void {
  const host = supabaseHost();
  const key = anonKey();
  const token = getSupabaseAccessToken();
  if (!host || !key || !token) {
    setState({ status: "disabled", lastError: "Supabase is not configured or the owner is not signed in" });
    return;
  }
  closeSocket();
  setState({ status: "connecting" });
  let ws: WebSocket;
  try {
    ws = new WebSocket(`wss://${host}/realtime/v1/websocket?apikey=${encodeURIComponent(key)}&vsn=1.0.0`);
  } catch (err) {
    setState({ lastError: err instanceof Error ? err.message : "WebSocket could not be created" });
    scheduleReconnect();
    return;
  }
  socket = ws;
  ws.addEventListener("open", () => {
    startHeartbeat();
    joinChannel();
  });
  ws.addEventListener("message", (ev) => {
    if (typeof ev.data === "string") handleMessage(ev.data);
  });
  ws.addEventListener("error", () => {
    setState({ lastError: "Realtime websocket error (the connection was refused or blocked)" });
  });
  ws.addEventListener("close", () => {
    if (socket === ws) socket = null;
    stopHeartbeat();
    if (stopped) return;
    setState({ status: state.status === "connected" ? "connecting" : state.status, subscribedTables: [] });
    scheduleReconnect();
  });
}

function scheduleReconnect(): void {
  if (stopped) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const attempts = state.attempts + 1;
  setState({ attempts });
  if (attempts >= MAX_SOCKET_ATTEMPTS_BEFORE_POLL) {
    // The socket is not reachable from here (blocked network, offline,
    // or the endpoint is down). Fall back to polling so sync still
    // propagates, and retry the socket quietly every 5 minutes.
    setState({ status: "polling", lastError: state.lastError ?? "Realtime unreachable — polling every 45 s instead" });
    startPolling();
    reconnectTimer = setTimeout(() => {
      if (stopped) return;
      setState({ attempts: 0 });
      connectSocket();
    }, SOCKET_RETRY_AFTER_POLL_MS);
    return;
  }
  const delay = backoffDelayMs(attempts - 1);
  reconnectTimer = setTimeout(() => {
    if (stopped) return;
    connectSocket();
  }, delay);
}

function startPolling(): void {
  if (pollTimer) return;
  const tick = () => {
    if (stopped) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    for (const table of SYNCED_TABLES) void reloadCollection(table).catch(() => undefined);
    // Drawings/prefs reload on the same tick via their hooks (they listen
    // for the remote event the reload dispatches).
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SYNC_REMOTE_EVENT, { detail: { table: null, poll: true } }));
    }
  };
  pollTimer = setInterval(tick, POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

/**
 * Start Realtime (and the poll fallback). Safe to call once per page
 * load; a second call is a no-op. Returns a stop function.
 * When Supabase is not configured or the owner is not signed in, the
 * state is "disabled" and nothing connects.
 */
export function startRealtime(): () => void {
  if (started) return stopRealtime;
  started = true;
  stopped = false;
  if (!isSupabaseConfigured() || !syncUserId()) {
    setState({ status: "disabled", lastError: "Supabase is not configured or the owner is not signed in" });
    return stopRealtime;
  }
  connectSocket();
  return stopRealtime;
}

export function stopRealtime(): void {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  closeSocket();
  stopPolling();
  for (const timer of reloadTimers.values()) clearTimeout(timer);
  reloadTimers.clear();
  setState({ status: "disabled", subscribedTables: [] });
}
