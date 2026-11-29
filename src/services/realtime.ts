/**
 * Supabase Realtime client for multi-device sync (Phase 4), plus a
 * poll-based fallback with the same observable behaviour.
 *
 * Realtime is a plain WebSocket to the project's Realtime endpoint — no
 * @supabase/supabase-js dependency. One channel (`realtime:nexus-sync`)
 * subscribes to `postgres_changes` for all 15 workspace tables, filtered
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
 * Drawings and chart_preferences are subscribed alongside the 13 collections.
 * Their dedicated hooks reload the relevant scope on a remote notification.
 *
 * This module is lazy-loaded (the prefs-sync hook imports it only after
 * sign-in) so it adds nothing to the first-load payload.
 */

import { backoffDelayMs, getStoredSupabaseUserId, getSupabaseAccessToken, isSupabaseConfigured, syncUserId } from "./supabase.ts";
import { reloadCollection, SYNCED_TABLES, SYNC_REMOTE_EVENT } from "./persistence.ts";
import type { SyncTable } from "./supabase.ts";

// The per-symbol stores have dedicated hooks, not collection registry entries.
export const REALTIME_TABLES: SyncTable[] = [...SYNCED_TABLES, "drawings", "chart_preferences"];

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
const DRAWING_POLL_INTERVAL_MS = 4_000;
let drawingPollTimer: ReturnType<typeof setInterval> | null = null;
const HEARTBEAT_MS = 20_000;
const JOIN_TIMEOUT_MS = 10_000;
const MAX_SOCKET_ATTEMPTS_BEFORE_POLL = 3;
const SOCKET_RETRY_AFTER_POLL_MS = 300_000;

const DISABLED_STATE: RealtimeState = { status: "disabled", lastEventAt: null, lastError: null, subscribedTables: [], attempts: 0 };
let state = DISABLED_STATE;
let socket: WebSocket | null = null;
let refCounter = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let joinTimer: ReturnType<typeof setTimeout> | null = null;
let joinRef: string | null = null;
let heartbeatRef: string | null = null;
let socketToken: string | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let lifecycle: { owner: string; clients: number } | null = null;
const reloadTimers = new Map<SyncTable, ReturnType<typeof setTimeout>>();

function activeOwner(): string | null {
  const owner = lifecycle?.owner;
  return owner && getStoredSupabaseUserId() === owner ? owner : null;
}

function setState(patch: Partial<RealtimeState>): void {
  state = { ...state, ...patch };
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(REALTIME_STATUS_EVENT, { detail: { ...state } }));
  }
}

export function getRealtimeState(): RealtimeState {
  return { ...(activeOwner() ? state : DISABLED_STATE) };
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
  // Fixed coalescing window: a continuous mutation stream must not
  // postpone refresh forever.
  if (reloadTimers.has(table)) return;
  reloadTimers.set(
    table,
    setTimeout(() => {
      reloadTimers.delete(table);
      if (activeOwner()) void reloadCollection(table).catch(() => undefined);
    }, table === "drawings" ? 70 : 500),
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
  const { event, topic, payload, ref } = msg as { event?: unknown; topic?: unknown; payload?: unknown; ref?: unknown };
  if (topic === "phoenix" && event === "phx_reply" && ref === heartbeatRef) {
    if (payload && typeof payload === "object" && (payload as {status?:unknown}).status === "ok") heartbeatRef = null;
    return;
  }
  if (topic !== "realtime:nexus-sync") return;
  if (event === "postgres_changes" && payload && typeof payload === "object") {
    const data = (payload as { data?: { table?: unknown; type?: unknown } }).data;
    const table = typeof data?.table === "string" ? data.table : null;
    if (table && (REALTIME_TABLES as readonly string[]).includes(table)) {
      setState({ lastEventAt: new Date().toISOString() });
      scheduleReload(table as SyncTable);
    }
    return;
  }
  if (event === "phx_error" || event === "phx_close") {
    setState({ status: "connecting", subscribedTables: [], lastError: "Realtime channel closed" });
    closeSocket();
    scheduleReconnect();
    return;
  }
  if (event === "phx_reply" && ref === joinRef && payload && typeof payload === "object") {
    const status = (payload as { status?: unknown }).status;
    if (status === "ok") {
      if (joinTimer) clearTimeout(joinTimer);
      joinTimer = null;
      setState({ status: "connected", lastError: null, subscribedTables: [...REALTIME_TABLES], attempts: 0 });
      stopPolling();
      // Catch changes committed before the subscription was acknowledged or while offline.
      for (const table of REALTIME_TABLES) scheduleReload(table);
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
    if (socket && socket.readyState === WebSocket.OPEN && activeOwner()) {
      const token = syncUserId() ? getSupabaseAccessToken() : null;
      if (!token || heartbeatRef !== null) {
        setState({status:"connecting",subscribedTables:[],lastError:!token?"Realtime session expired":"Realtime heartbeat not acknowledged"});
        closeSocket();
        scheduleReconnect();
        return;
      }
      if (joinRef && token !== socketToken) {
        socket.send(JSON.stringify({
          topic: "realtime:nexus-sync",
          event: "access_token",
          payload: { access_token: token },
          ref: String(++refCounter),
          join_ref: joinRef,
        }));
        socketToken = token;
      }
      heartbeatRef = String(++refCounter);
      socket.send(JSON.stringify({ topic: "phoenix", event: "heartbeat", payload: {}, ref: heartbeatRef }));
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
  if (joinTimer) { clearTimeout(joinTimer); joinTimer = null; }
  joinRef = null;
  heartbeatRef = null;
  socketToken = null;
  const previous = socket;
  socket = null;
  if (previous) {
    try {
      previous.close();
    } catch {
      // Already closed.
    }
  }
}

function joinChannel(): void {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const userId = activeOwner();
  const token = getSupabaseAccessToken();
  if (!userId || syncUserId() !== userId || !token) {
    closeSocket();
    scheduleReconnect();
    return;
  }
  socketToken = token;
  joinRef = String(++refCounter);
  socket.send(JSON.stringify({
    topic: "realtime:nexus-sync",
    event: "phx_join",
    payload: {
      config: {
        broadcast: { ack: false, self: false },
        presence: { key: "" },
        postgres_changes: REALTIME_TABLES.map((table) => ({
          event: "*",
          schema: "public",
          table,
          filter: `user_id=eq.${userId}`,
        })),
      },
      access_token: token,
    },
    ref: joinRef,
    join_ref: joinRef,
  }));
}

function connectSocket(): void {
  const host = supabaseHost();
  const key = anonKey();
  if (!host || !key || !activeOwner()) {
    setState({ status: "disabled", lastError: "Supabase is not configured or the owner is not signed in" });
    return;
  }
  if (!syncUserId()) {
    setState({ lastError: "Realtime is waiting for the session to renew" });
    scheduleReconnect();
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
  joinTimer = setTimeout(() => {
    if (socket !== ws || !activeOwner()) return;
    setState({ lastError: "Realtime subscription timed out" });
    closeSocket();
    scheduleReconnect();
  }, JOIN_TIMEOUT_MS);
  ws.addEventListener("open", () => {
    if (socket !== ws || !activeOwner()) return;
    startHeartbeat();
    joinChannel();
  });
  ws.addEventListener("message", (ev) => {
    if (socket === ws && activeOwner() && typeof ev.data === "string") handleMessage(ev.data);
  });
  ws.addEventListener("error", () => {
    if (socket === ws && activeOwner()) setState({ lastError: "Realtime websocket error (the connection was refused or blocked)" });
  });
  ws.addEventListener("close", () => {
    if (socket !== ws) return;
    closeSocket();
    if (!activeOwner()) return;
    setState({ status: state.status === "connected" ? "connecting" : state.status, subscribedTables: [] });
    scheduleReconnect();
  });
}

function scheduleReconnect(): void {
  if (!activeOwner()) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const attempts = state.attempts + 1;
  setState({ attempts });
  startPolling(); // Recover drawing updates even during connection backoff.
  if (attempts >= MAX_SOCKET_ATTEMPTS_BEFORE_POLL) {
    // The socket is not reachable from here (blocked network, offline,
    // or the endpoint is down). Fall back to polling so sync still
    // propagates, and retry the socket quietly every 5 minutes.
    setState({ status: "polling", lastError: state.lastError ?? "Realtime unreachable — polling every 45 s instead" });
    startPolling();
    reconnectTimer = setTimeout(() => {
      if (!activeOwner()) return;
      setState({ attempts: 0 });
      connectSocket();
    }, SOCKET_RETRY_AFTER_POLL_MS);
    return;
  }
  const delay = backoffDelayMs(attempts - 1);
  reconnectTimer = setTimeout(() => {
    if (!activeOwner()) return;
    connectSocket();
  }, delay);
}

function startPolling(): void {
  if (pollTimer) return;
  const tick = () => {
    if (!activeOwner() || !syncUserId()) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
    for (const table of SYNCED_TABLES) void reloadCollection(table).catch(() => undefined);
    // Drawings/prefs reload on the same tick via their hooks (they listen
    // for the remote event the reload dispatches).
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SYNC_REMOTE_EVENT, { detail: { table: null, poll: true } }));
    }
  };
  pollTimer = setInterval(tick, POLL_INTERVAL_MS);
  drawingPollTimer = setInterval(() => {
    if (activeOwner() && syncUserId() && document.visibilityState === "visible") void reloadCollection("drawings").catch(() => undefined);
  }, DRAWING_POLL_INTERVAL_MS);
}

function stopPolling(): void {
  if (drawingPollTimer) { clearInterval(drawingPollTimer); drawingPollTimer = null; }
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
  const owner = getStoredSupabaseUserId();
  if (!isSupabaseConfigured() || !owner) return () => {};
  if (lifecycle?.owner !== owner) {
    stopRealtime();
    lifecycle = { owner, clients: 0 };
    connectSocket();
  }
  const current = lifecycle;
  current.clients++;
  let released = false;
  return () => {
    if (released || lifecycle !== current) return;
    released = true;
    if (--current.clients === 0) stopRealtime();
  };
}

export function stopRealtime(): void {
  lifecycle = null;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  closeSocket();
  stopPolling();
  for (const timer of reloadTimers.values()) clearTimeout(timer);
  reloadTimers.clear();
  setState(DISABLED_STATE);
}
