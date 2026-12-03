import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentType, ReactNode } from "react";
import { __clearAdapter, setAdapter } from "../adapter/registry.ts";
import { OpenChartsProvider } from "../adapter/provider.tsx";
import { wsClient } from "../services/ws.ts";
import { OwnerProfile } from "../owner/OwnerProfile.tsx";

vi.mock("../Workstation.tsx", () => ({
  Workstation: () => <div>Mocked workstation</div>,
}));

// A-019: the terminal opens straight to the chart — no loading page — and
// a hung startup stage fails into a retryable error instead of hanging
// the load for over a minute with no result.

// --- provider boot -------------------------------------------------------

type FakeSocketShape = {
  url: string;
  sent: string[];
  onopen: (() => void) | null;
  onmessage: ((e: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  readyState: number;
  close: () => void;
};

let sockets: FakeSocketShape[] = [];

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  constructor(public readonly url: string) {
    sockets.push(this as unknown as FakeSocketShape);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

const realWebSocket = globalThis.WebSocket;

function hangingAdapter(getSymbols: () => Promise<never>) {
  return {
    name: "test-hanging",
    // wsClient.connect() subscribes to the adapter on boot; the mock only
    // needs the subscription to exist, never to emit.
    marketData: { getSymbols, subscribe: () => () => {} },
  } as unknown as Parameters<typeof setAdapter>[0];
}

describe("adapter boot renders the terminal during loading (A-019)", () => {
  beforeEach(() => {
    sockets = [];
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
    localStorage.clear();
  });

  afterEach(() => {
    globalThis.WebSocket = realWebSocket;
    wsClient.disconnect();
    __clearAdapter();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders children immediately while the adapter is still loading", () => {
    const adapter = hangingAdapter(() => new Promise<never>(() => {}));
    render(
      <OpenChartsProvider adapter={adapter}>
        <div>Terminal content</div>
      </OpenChartsProvider>,
    );
    expect(screen.getByText("Terminal content")).toBeVisible();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it("fails a hung boot into an error with retry after 20 seconds", async () => {
    vi.useFakeTimers();
    const getSymbols = vi.fn(() => new Promise<never>(() => {}));
    const adapter = hangingAdapter(getSymbols);
    render(
      <OpenChartsProvider adapter={adapter}>
        <div>Terminal content</div>
      </OpenChartsProvider>,
    );
    expect(screen.getByText("Terminal content")).toBeVisible();
    expect(screen.queryByText(/failed to load/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(screen.getByText(/The market data adapter failed to load/)).toBeVisible();
    expect(screen.getByText(/timed out while loading/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(getSymbols).toHaveBeenCalledTimes(2);
  });

  it("shows the boot error with retry when the adapter load rejects", async () => {
    const adapter = hangingAdapter(() => Promise.reject(new Error("adapter exploded")));
    render(
      <OpenChartsProvider adapter={adapter}>
        <div>Terminal content</div>
      </OpenChartsProvider>,
    );
    expect(await screen.findByText(/The market data adapter failed to load/)).toBeVisible();
    expect(screen.getByText(/adapter exploded/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

// --- owner session restore ----------------------------------------------

const auth = vi.hoisted(() => {
  let notify: (event: string, session: unknown) => void = () => {};
  return {
    getSession: vi.fn(async () => ({ data: { session: null as unknown }, error: null })),
    getUser: vi.fn(async (_token?: string) => ({ data: { user: null as unknown }, error: null })),
    signInWithOAuth: vi.fn(async () => ({ error: null })),
    updateUser: vi.fn(async () => ({ error: null })),
    signOut: vi.fn(async () => { notify("SIGNED_OUT", null); return { error: null }; }),
    changeSession: (session: unknown) => { notify("SIGNED_IN", session); },
    onAuthStateChange: (handler: typeof notify) => {
      notify = handler;
      return { data: { subscription: { unsubscribe: () => { notify = () => {}; } } } };
    },
  };
});

vi.mock("@supabase/auth-js", () => ({
  GoTrueClient: class {
    getSession = auth.getSession;
    getUser = auth.getUser;
    onAuthStateChange = auth.onAuthStateChange;
    signInWithOAuth = auth.signInWithOAuth;
    signOut = auth.signOut;
    updateUser = auth.updateUser;
  },
}));

let OwnerAccess: ComponentType<{ children: ReactNode }>;

beforeAll(async () => {
  vi.stubEnv("VITE_SUPABASE_URL", "https://owner-project.supabase.co");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "sb_publishable_test");
  ({ OwnerAccess } = await import("../owner/OwnerAccess.tsx"));
  vi.unstubAllEnvs();
});

const ownerSession = { access_token: "owner-fixture-token", user: { id: "7d25ea41-6e15-4047-b12c-6aa4f4e17dd7", email: "cyberproggrame@gmail.com", app_metadata: { nexus_owner: true }, user_metadata: { workstation_avatar: "graphite" } } };

describe("owner session restore is bounded (A-019)", () => {
  beforeEach(() => {
    auth.getSession.mockReset();
    auth.getUser.mockReset();
    auth.getSession.mockResolvedValue({ data: { session: null as unknown }, error: null });
    auth.getUser.mockResolvedValue({ data: { user: null as unknown }, error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens the workspace immediately and offers retry in the header sign-in when session restore hangs", async () => {
    vi.useFakeTimers();
    auth.getSession.mockImplementation(() => new Promise(() => {}));
    render(<OwnerAccess><><div>Workspace</div><OwnerProfile onSettings={() => {}} /></></OwnerAccess>);
    // A-036 addendum: no login page blocks the chart — the workspace is
    // visible while the restore hangs, with no overlay and no
    // "Checking your session" text.
    expect(screen.getByText("Workspace")).toBeVisible();
    expect(document.querySelector(".axionex-boot")).toBeNull();
    expect(document.querySelector(".nexus-startup")).toBeNull();
    expect(document.querySelector(".nexus-login")).toBeNull();
    expect(screen.queryByText(/Checking your session/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    // After the bounded timeout the header sign-in offers the retry (and
    // the Google flow); the workspace stays open throughout.
    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));
    expect(screen.getByRole("button", { name: "Retry saved session" })).toBeVisible();
    expect(screen.getByRole("button", { name: /Sign in with Google/ })).toBeVisible();
    expect(screen.getByText("Workspace")).toBeVisible();
  });

  it("opens the workspace immediately and offers retry in the header sign-in when session verification hangs", async () => {
    vi.useFakeTimers();
    auth.getSession.mockResolvedValue({ data: { session: ownerSession }, error: null });
    auth.getUser.mockImplementation(() => new Promise(() => {}));
    render(<OwnerAccess><><div>Workspace</div><OwnerProfile onSettings={() => {}} /></></OwnerAccess>);
    // A-036: no loading page while the session is being verified either.
    expect(screen.getByText("Workspace")).toBeVisible();
    expect(document.querySelector(".axionex-boot")).toBeNull();
    expect(document.querySelector(".nexus-startup")).toBeNull();
    expect(document.querySelector(".nexus-login")).toBeNull();
    expect(screen.queryByText(/Checking your session/)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Sign in$/ }));
    expect(screen.getByRole("button", { name: "Retry saved session" })).toBeVisible();
    expect(screen.getByText("Workspace")).toBeVisible();
  });

  it("still opens the workspace when restore is fast", async () => {
    auth.getUser.mockResolvedValue({ data: { user: ownerSession.user }, error: null });
    auth.getSession.mockResolvedValue({ data: { session: ownerSession }, error: null });
    render(<OwnerAccess><div>Workspace</div></OwnerAccess>);
    expect(await screen.findByText("Workspace")).toBeVisible();
  });
});

// --- root: no loading page -----------------------------------------------

describe("root shows no loading page (A-019, A-036)", () => {
  it("mounts the workstation without any startup overlay", async () => {
    const { Root } = await import("../Root.tsx");
    render(<Root />);
    expect(screen.queryByText(/Preparing workspace/)).toBeNull();
    expect(screen.queryByText(/Checking workstation access/)).toBeNull();
    expect(screen.queryByText(/Initializing workspace/)).toBeNull();
    expect(document.querySelector(".axionex-boot")).toBeNull();
    expect(document.querySelector(".nexus-startup")).toBeNull();
    // A-036 addendum: no login page either — the chart opens straight away.
    expect(document.querySelector(".nexus-login")).toBeNull();
    expect(await screen.findByText("Mocked workstation")).toBeVisible();
    expect(document.querySelector(".axionex-boot")).toBeNull();
    expect(document.querySelector(".nexus-startup")).toBeNull();
    expect(document.querySelector(".nexus-login")).toBeNull();
  });
});
