import { GoTrueClient, type User } from "@supabase/auth-js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { OwnerProfileProvider, type OwnerAuthValue, type OwnerAccessState, type OwnerProfileValue } from "./profile-context.ts";
import { pendingSupabaseWritesChecked, registerSessionRefresher, retrySupabaseWrites } from "../services/supabase.ts";
import { workspaceScope } from "../services/workspace-scope.ts";
import { flushWorkspace } from "../lib/workspace-flush.ts";

import { OWNER_EMAIL, isApprovedOwner } from "./owner-contract.js";

import { createServerOwnerAuth, type OwnerAuthClient } from "./server-session.ts";
import { serverOwnerSession } from "./session-token.ts";

/** A-019: restoring the saved session must never hang startup — a hung auth
 * call used to leave the loading page up indefinitely (a hard refresh could
 * sit for over a minute with no result). After this bound the sign-in card
 * appears with a retry; the gate stays intact. */
const SESSION_RESTORE_TIMEOUT_MS = 12_000;

/** Race a promise against a timeout that rejects; the timer is cleared when
 * the promise settles, so a fast success leaves no lingering timer. */
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function createOwnerAuth(): OwnerAuthClient | null {
  if (serverOwnerSession) return createServerOwnerAuth();
  const url = import.meta.env.VITE_SUPABASE_URL?.replace(/\/$/, "");
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  try {
    const host = new URL(url);
    if (host.protocol !== "https:") return null;
    return new GoTrueClient({
      url: url + "/auth/v1",
      headers: { apikey: key },
      storageKey: "sb-" + host.hostname.split(".")[0] + "-auth-token",
      // Keep the refresh token in the same persistent, origin-scoped store
      // used by the database sync service. Never copy it into URL parameters.
      storage: window.localStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: true,
      flowType: "pkce",
    });
  } catch {
    return null;
  }
}

// Keep one refresh coordinator across StrictMode remounts.
const auth = createOwnerAuth();

// S1/S3 (5 Dec 2026): the drain's one session refresh goes through
// this singleton only — auth.getSession() revalidates (and refreshes
// an expired token) via the SDK / server session. Never a second
// client, never a raw /token fetch with a stored refresh token.
registerSessionRefresher(async () => {
  if (!auth) return false;
  try {
    const { data } = await auth.getSession();
    return !!data.session;
  } catch {
    return false;
  }
});

export function OwnerAccess({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<OwnerAccessState>("checking");
  const [signingIn, setSigningIn] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [message, setMessage] = useState("");
  // True when the latest completed sign-in was rejected as non-owner. It
  // persists after the denied session is cleared (below) so the header
  // sign-in can explain why, and clears on a fresh sign-in or a
  // successful authorization.
  const [denied, setDenied] = useState(false);
  const avatarAttempted = useRef(false);
  const [profile, setProfile] = useState<Omit<OwnerProfileValue, "signOut"> | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(null);

  useEffect(() => {
    const client = auth;
    if (!client) return;
    let active = true;
    let restored = false;
    let generation = 0;
    let verifiedOwner: string | null = null;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const clearAccess = (state: OwnerAccessState, detail = "") => {
      verifiedOwner = null;
      avatarAttempted.current = false;
      setOwnerId(null);
      setProfile(null);
      setAccess(state);
      setMessage(detail);
      if (state === "denied") {
        setDenied(true);
        // A-036 addendum: the login page no longer blocks the chart, so a
        // denied session must not linger in storage — the data layer syncs
        // by stored user id and would otherwise keep serving the owner's
        // drawings to a revoked/non-owner session. Clear it locally; the
        // header sign-in offers a fresh Google sign-in.
        void client.signOut({ scope: "local" }).catch(() => undefined);
      }
    };
    const applyUser = (user: User) => {
      if (!isApprovedOwner(user)) { clearAccess("denied"); return; }
      verifiedOwner = user.id;
      setOwnerId(user.id);
      const metadata = user.user_metadata;
      const name = typeof metadata?.full_name === "string" ? metadata.full_name : typeof metadata?.name === "string" ? metadata.name : user.email || "Owner";
      const avatar = typeof metadata?.avatar_url === "string" && metadata.avatar_url.startsWith("https://") ? metadata.avatar_url : null;
      const avatarStyle = metadata?.workstation_avatar === "silver" || metadata?.workstation_avatar === "google" ? metadata.workstation_avatar : "graphite";
      setProfile({ name, email: user.email ?? "", avatar, avatarStyle, avatarStored: metadata?.workstation_avatar === avatarStyle });
      setDenied(false);
      setAccess("authorized");
      setMessage("");
    };
    const verifySession = (session: Awaited<ReturnType<OwnerAuthClient["getSession"]>>["data"]["session"]) => {
      if (!active) return;
      const seq = ++generation;
      if (scheduled !== undefined) { clearTimeout(scheduled); scheduled = undefined; }
      if (!session) {
        const current = new URL(window.location.href);
        const outcome = serverOwnerSession ? current.searchParams.get("auth") : null;
        if (outcome) {
          current.searchParams.delete("auth");
          window.history.replaceState(window.history.state, "", current);
        }
        if (outcome === "denied") clearAccess("denied");
        else clearAccess("required", outcome === "retry" ? "Google sign-in could not finish. Try again." : "");
        return;
      }
      // A locally stored session is an untrusted hint, not an authorization
      // decision. Reject obvious identity mismatches immediately.
      if (!isApprovedOwner(session.user)) { clearAccess("denied"); return; }
      if (verifiedOwner !== session.user.id) clearAccess("checking");
      // Defer outside onAuthStateChange: Auth callbacks run under the
      // SDK's session lock. Explicit JWT ties verification to this event.
      scheduled = setTimeout(() => {
        scheduled = undefined;
        void (async () => {
          try {
            const { data, error } = await withTimeout(
              client.getUser(session.access_token),
              SESSION_RESTORE_TIMEOUT_MS,
              "Session verification timed out.",
            );
            if (!active || seq !== generation) return;
            if (error) {
              clearAccess(error.status === 401 || error.status === 403 ? "denied" : "error",
                error.status === 401 || error.status === 403 ? "" : "Session verification is temporarily unavailable. Retry when connected.");
              return;
            }
            if (!data.user || data.user.id !== session.user.id || !isApprovedOwner(data.user)) { clearAccess("denied"); return; }
            applyUser(data.user);
            // S1 (5 Dec 2026): re-kick the drain after EVERY verified
            // session — TOKEN_REFRESHED, SIGNED_IN, and the initial
            // restore alike. A fresh sign-in used to leave the queue
            // sitting until the next write/focus event; the 291 queued
            // writes are exactly that case.
            if ((pendingSupabaseWritesChecked() ?? 1) > 0) void retrySupabaseWrites();
            const clean = new URL(window.location.href);
            if (clean.searchParams.has("code")) {
              clean.searchParams.delete("code");
              window.history.replaceState(window.history.state, "", clean);
            }
          } catch {
            if (active && seq === generation) clearAccess("error", "Session verification is temporarily unavailable. Retry when connected.");
          }
        })();
      }, 0);
    };
    const { data: { subscription } } = client.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION" || !restored) return;
      if (event === "ACCESS_DENIED") {
        generation++;
        if (scheduled !== undefined) { clearTimeout(scheduled); scheduled = undefined; }
        clearAccess("denied");
        return;
      }
      verifySession(session);
    });
    // A-019: bound the restore — a hung getSession() used to leave the
    // loading page up indefinitely. On timeout the header sign-in offers a
    // retry; the chart itself is already open (no login page blocks it)
    // and a late resolution is ignored.
    let restoreTimedOut = false;
    const restoreTimer = setTimeout(() => {
      restoreTimedOut = true;
      if (!active) return;
      restored = true;
      clearAccess("error", "Your saved session could not be restored. Retry before signing in again.");
    }, SESSION_RESTORE_TIMEOUT_MS);
    void client.getSession().then(({ data, error }) => {
      clearTimeout(restoreTimer);
      if (!active || restoreTimedOut) return;
      restored = true;
      if (error) {
        if (error.status === 403 && serverOwnerSession) clearAccess("denied");
        else clearAccess("error", "Your saved session could not be restored. Retry before signing in again.");
        return;
      }
      verifySession(data.session);
    }).catch(() => {
      clearTimeout(restoreTimer);
      if (!active || restoreTimedOut) return;
      restored = true;
      clearAccess("error", "Session verification is temporarily unavailable. Retry when connected.");
    });
    return () => {
      active = false;
      generation += 1;
      clearTimeout(restoreTimer);
      if (scheduled !== undefined) clearTimeout(scheduled);
      subscription.unsubscribe();
    };
  }, [restoreAttempt]);

  // Persist the default avatar once, outside the auth callback (which must
  // not await another auth request). Existing custom choices are preserved.
  // G9: a failed default write must be retried on the next authorized
  // load — avatarAttempted is only set on success, never on failure.
  useEffect(() => {
    if (serverOwnerSession || !auth || access !== "authorized" || !profile || profile.avatarStored || avatarAttempted.current) return;
    avatarAttempted.current = true;
    void auth.updateUser({ data: { workstation_avatar: "graphite" } }).then(({ error }) => {
      if (error) { avatarAttempted.current = false; return; }
      setProfile(p => p && p.avatarStyle === "graphite" ? { ...p, avatarStored: true } : p);
    }).catch(() => { avatarAttempted.current = false; });
  }, [access, profile]);

  // Normal Google sign-in: pick the Google account, come back signed in.
  // The session is persisted, so returning later opens the workstation
  // directly instead of asking to sign in again.
  async function signInWithGoogle() {
    if (!auth || signingIn) return;
    setSigningIn(true);
    setDenied(false);
    setMessage("");
    try {
      if (!serverOwnerSession) try {
        const probe = "nexus:session-storage-check";
        window.localStorage.setItem(probe, "1");
        if (window.localStorage.getItem(probe) !== "1") throw new Error("storage unavailable");
        window.localStorage.removeItem(probe);
      } catch {
        setMessage("Your browser blocks persistent site data. Allow site storage for this domain before signing in.");
        return;
      }
      const link = new URL(window.location.href);
      // Retain the chart deep link while replacing any stale callbacks.
      link.searchParams.delete("code");
      link.searchParams.delete("error");
      link.searchParams.delete("error_description");
      link.hash = "";
      // The hosted owner login must use one exact allowlisted callback.
      // Local development and fixture builds retain their own callback origin.
      if (!serverOwnerSession && link.hostname === "axionex-terminal.vercel.app") {
        link.pathname = "/chart";
        link.search = "";
      }
      const { error } = await auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: link.toString(), queryParams: { login_hint: OWNER_EMAIL, prompt: "select_account" } },
      });
      if (error) setMessage("Google sign-in is unavailable right now. Try again shortly.");
    } catch {
      setMessage("Google sign-in is unavailable right now. Try again shortly.");
    } finally {
      setSigningIn(false);
    }
  }

  async function signOut(keepPending = false) {
    if (!auth) throw new Error("Owner authentication is unavailable.");
    const scope = workspaceScope();
    if (!(await flushWorkspace()) || workspaceScope() !== scope) {
      throw new Error("Workspace changes could not be secured. The session remains open.");
    }
    const pending = pendingSupabaseWritesChecked();
    if (pending === null) throw new Error("Recovery queue is unreadable. The session remains open.");
    if (!keepPending && pending > 0) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([retrySupabaseWrites(), new Promise<boolean>((resolve) => { timeout = setTimeout(() => resolve(false), 3500); })]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      if (workspaceScope() !== scope) throw new Error("The open session changed. Retry sign out from the current session.");
      if (pendingSupabaseWritesChecked() !== 0) throw new Error("Pending changes remain. Retry when connected, or sign out and keep the local recovery queue.");
    }
    const { error } = await auth.signOut({ scope: "local" });
    if (error) throw new Error("Sign out failed. Your session has not been cleared.");
    setProfile(null);
    setDenied(false);
    setAccess("required");
  }

  async function saveAvatar(style: "graphite" | "silver" | "google") {
    if (!auth || access !== "authorized") throw new Error("Owner session required.");
    const { error } = await auth.updateUser({ data: { workstation_avatar: style } });
    if (error) throw new Error("Avatar could not be saved.");
    // G9: updateUser succeeding does not prove the metadata stuck — re-read
    // and only report the avatar as stored when the value matches.
    const { data, error: readError } = await auth.getUser();
    if (readError || data.user?.user_metadata?.workstation_avatar !== style) {
      throw new Error("Avatar could not be verified. Try again.");
    }
    setProfile(p => p ? { ...p, avatarStyle: style, avatarStored: true } : p);
  }
  // A-036 addendum (3 Dec ~21:32 IST): there is no login page. The chart
  // opens straight away in every state — checking, required, denied,
  // error — and the Google sign-in flow lives in the header (OwnerProfile)
  // for when the owner needs it. The session restore above keeps running
  // in the background; when it verifies, the profile appears and the
  // provider remounts (key={ownerId}) so per-user state resets with the
  // identity, exactly as before.
  const authValue: OwnerAuthValue = {
    profile: access === "authorized" && profile && ownerId ? { ...profile, signOut, saveAvatar } : null,
    signIn: signInWithGoogle,
    signingIn,
    message,
    access,
    denied,
    authAvailable: auth !== null,
    retryRestore: () => { setAccess("checking"); setMessage(""); setRestoreAttempt(n => n + 1); },
  };
  return <OwnerProfileProvider key={ownerId} value={authValue}>{children}</OwnerProfileProvider>;
}
