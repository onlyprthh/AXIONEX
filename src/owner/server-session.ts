import type { User } from "@supabase/auth-js";
import { getLockManager } from "../lib/web-locks.ts";
import { isApprovedOwner } from "./owner-contract.ts";
import { setOwnerAccessToken } from "./session-token.ts";

type OwnerSession = { access_token: string; user: User };
type VerifiedSession = OwnerSession & { expires_at: number };
type AuthError = { status?: number };
type SessionListener = (event: string, session: OwnerSession | null) => void;

export interface OwnerAuthClient {
  getSession(): Promise<{ data: { session: OwnerSession | null }; error: AuthError | null }>;
  getUser(token?: string): Promise<{ data: { user: User | null }; error: AuthError | null }>;
  onAuthStateChange(listener: SessionListener): { data: { subscription: { unsubscribe(): void } } };
  signInWithOAuth(options: { provider: "google"; options: { redirectTo: string; queryParams: Record<string, string> } }): Promise<{ error: AuthError | null }>;
  signOut(options: { scope: "local" }): Promise<{ error: AuthError | null }>;
  updateUser(attributes: { data: { workstation_avatar: string } }): Promise<{ error: AuthError | null }>;
}

const endpoint = "/api/owner-session";
const lockName = "axionex:owner-session";
const refreshLeadMs = 60_000;
const retryMs = 15_000;

function parseSession(value: unknown): VerifiedSession {
  const session = value as Partial<VerifiedSession> | null;
  if (!session || !isApprovedOwner(session.user) || typeof session.access_token !== "string" ||
      !/^[A-Za-z0-9._~-]+$/.test(session.access_token) || !Number.isSafeInteger(session.expires_at) ||
      session.expires_at! * 1000 <= Date.now()) throw new Error("Invalid owner session response");
  return session as VerifiedSession;
}

async function request(action: string, params: Record<string, string> = {}) {
  return fetch(`${endpoint}?${new URLSearchParams({ action, ...params })}`, {
    method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
}

export function createServerOwnerAuth(): OwnerAuthClient {
  let session: VerifiedSession | null = null;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve<unknown>(undefined);
  let refresh: ReturnType<OwnerAuthClient["getSession"]> | undefined;
  let channel: BroadcastChannel | undefined;
  const listeners = new Set<SessionListener>();

  function serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(() => {
      const locks = getLockManager();
      return locks ? locks.request(lockName, run) : run();
    });
    queue = next.catch(() => undefined);
    return next;
  }

  function publish(next: VerifiedSession | null) {
    session = next;
    setOwnerAccessToken(next?.access_token ?? null);
  }

  function notify(event: string, next: VerifiedSession | null) {
    for (const callback of listeners) callback(event, next);
  }

  function schedule(delay: number) {
    clearTimeout(timer);
    if (!listeners.size || !session) return;
    timer = setTimeout(revalidate, Math.max(1_000, delay));
  }

  function getSession(): ReturnType<OwnerAuthClient["getSession"]> {
    if (refresh) return refresh;
    refresh = serialize(async () => {
      const started = generation;
      try {
        const response = await request("session");
        if (started !== generation) return { data: { session: null }, error: null };
        if (response.status === 401 || response.status === 403) {
          publish(null);
          return { data: { session: null }, error: response.status === 403 ? { status: 403 } : null };
        }
        if (!response.ok) return { data: { session: null }, error: { status: response.status } };
        const next = parseSession(await response.json());
        if (started !== generation) return { data: { session: null }, error: null };
        publish(next);
        schedule(next.expires_at * 1000 - Date.now() - refreshLeadMs);
        return { data: { session: next }, error: null };
      } catch {
        return { data: { session: null }, error: { status: 503 } };
      }
    }).finally(() => { refresh = undefined; });
    return refresh;
  }

  function revalidate() {
    if (!session && document.visibilityState !== "visible") return;
    const started = generation;
    void getSession().then(({ data, error }) => {
      if (started !== generation) return;
      if (error && error.status !== 403) {
        schedule(retryMs);
        return;
      }
      notify(error?.status === 403 ? "ACCESS_DENIED" : data.session ? "TOKEN_REFRESHED" : "SIGNED_OUT", session);
    });
  }

  function onVisible() {
    if (document.visibilityState === "visible") revalidate();
  }

  return {
    getSession,
    async getUser(access) {
      if (access) return { data: { user: access === session?.access_token ? session.user : null }, error: null };
      const result = await getSession();
      return { data: { user: result.data.session?.user ?? null }, error: result.error };
    },
    onAuthStateChange(callback) {
      listeners.add(callback);
      if (listeners.size === 1) {
        window.addEventListener("online", revalidate);
        document.addEventListener("visibilitychange", onVisible);
        if (typeof BroadcastChannel !== "undefined") {
          channel = new BroadcastChannel(lockName);
          channel.onmessage = event => {
            if (event.data !== "signed-out") return;
            generation++;
            publish(null);
            clearTimeout(timer);
            notify("SIGNED_OUT", null);
          };
        }
      }
      return { data: { subscription: { unsubscribe() {
        listeners.delete(callback);
        if (listeners.size) return;
        window.removeEventListener("online", revalidate);
        document.removeEventListener("visibilitychange", onVisible);
        clearTimeout(timer);
        channel?.close();
        channel = undefined;
      } } } };
    },
    async signInWithOAuth({ options }) {
      const next = new URL(options.redirectTo);
      const result = await request("start", { next: next.pathname + next.search });
      if (!result.ok) return { error: { status: result.status } };
      const { url } = await result.json() as { url: string };
      const authorize = new URL(url);
      const supabase = new URL(import.meta.env.VITE_SUPABASE_URL);
      if (authorize.origin !== supabase.origin || authorize.protocol !== "https:" || authorize.pathname !== "/auth/v1/authorize") {
        return { error: { status: 503 } };
      }
      window.location.assign(authorize.href);
      return { error: null };
    },
    async signOut() {
      return serialize(async () => {
        const result = await request("logout");
        if (!result.ok) return { error: { status: result.status } };
        generation++;
        publish(null);
        clearTimeout(timer);
        channel?.postMessage("signed-out");
        notify("SIGNED_OUT", null);
        return { error: null };
      });
    },
    async updateUser({ data }) {
      return serialize(async () => {
        const started = generation;
        const result = await request("avatar", { style: data.workstation_avatar });
        if (!result.ok) return { error: { status: result.status } };
        const next = parseSession(await result.json());
        if (started !== generation) return { error: { status: 401 } };
        publish(next);
        schedule(next.expires_at * 1000 - Date.now() - refreshLeadMs);
        return { error: null };
      });
    },
  };
}
