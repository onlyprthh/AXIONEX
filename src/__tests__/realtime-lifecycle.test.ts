import { afterEach, describe, expect, it, vi } from "vitest";
import { getRealtimeState, startRealtime, stopRealtime } from "../services/realtime.ts";

const project = "realtime-fixture";

function signIn(owner: string, revision = 1): string {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${project}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "public-fixture");
  const payload = btoa(JSON.stringify({ sub: owner, revision }));
  const token = `header.${payload}.signature`;
  localStorage.setItem(`sb-${project}-auth-token`, JSON.stringify({ access_token: token }));
  return token;
}

class FixtureSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly sockets: FixtureSocket[] = [];
  readyState = 0;
  readonly messages: Array<Record<string, unknown>> = [];

  constructor() {
    super();
    FixtureSocket.sockets.push(this);
  }

  open(): void {
    this.readyState = FixtureSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  close(): void {
    this.readyState = 3;
  }

  send(raw: string): void {
    this.messages.push(JSON.parse(raw) as Record<string, unknown>);
  }

  reply(ref: unknown, topic = "realtime:nexus-sync"): void {
    this.dispatchEvent(new MessageEvent("message", {
      data: JSON.stringify({ event: "phx_reply", topic, ref, payload: { status: "ok" } }),
    }));
  }
}

afterEach(() => {
  stopRealtime();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  FixtureSocket.sockets.length = 0;
});

describe("Supabase Realtime lifecycle", () => {
  it("restarts for the next account and ignores late callbacks from the replaced socket", () => {
    vi.stubGlobal("WebSocket", FixtureSocket);
    signIn("first");
    const releaseFirst = startRealtime();
    const first = FixtureSocket.sockets[0]!;
    first.open();
    first.reply(first.messages[0]!.ref);
    expect(getRealtimeState().status).toBe("connected");
    signIn("second");
    releaseFirst();
    expect(first.readyState).toBe(3);
    startRealtime();
    const second = FixtureSocket.sockets[1]!;
    second.open();
    first.reply(first.messages[0]!.ref);
    first.dispatchEvent(new Event("close"));
    expect(getRealtimeState().status).toBe("connecting");
    expect(getRealtimeState().attempts).toBe(0);
    const join = second.messages[0]!;
    expect(join.payload).toMatchObject({ config: { postgres_changes: expect.arrayContaining([expect.objectContaining({ filter: "user_id=eq.second" })]) } });
    second.reply(join.ref);
    expect(getRealtimeState().status).toBe("connected");
  });

  it("detects a half-open socket and never treats an unrelated reply as a heartbeat acknowledgement",async()=>{
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket",FixtureSocket);
    signIn("owner");
    startRealtime();
    const socket=FixtureSocket.sockets[0]!;
    socket.open();
    socket.reply(socket.messages[0]!.ref);
    await vi.advanceTimersByTimeAsync(20_000);
    const heartbeat=socket.messages.find(m=>m.event==="heartbeat")!;
    socket.reply(heartbeat.ref,"phoenix");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.readyState).toBe(FixtureSocket.OPEN);
    socket.reply(heartbeat.ref,"phoenix");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.readyState).toBe(3);
    expect(getRealtimeState().status).not.toBe("connected");
    expect(getRealtimeState().lastError).toContain("heartbeat");
  });

  it("shares a connection across panels, sends the renewed token, and closes after the last panel", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FixtureSocket);
    signIn("owner");
    const releaseFirst = startRealtime();
    const releaseLast = startRealtime();
    expect(FixtureSocket.sockets).toHaveLength(1);
    const socket = FixtureSocket.sockets[0]!;
    socket.open();
    socket.reply(socket.messages[0]!.ref);
    releaseFirst();
    expect(socket.readyState).toBe(FixtureSocket.OPEN);
    const token = signIn("owner", 2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.messages).toContainEqual(expect.objectContaining({ event: "access_token", payload: { access_token: token } }));
    releaseLast();
    expect(socket.readyState).toBe(3);
    expect(getRealtimeState().status).toBe("disabled");
  });
});
