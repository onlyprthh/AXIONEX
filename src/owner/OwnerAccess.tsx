import { GoTrueClient, type User } from "@supabase/auth-js";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { NexusBrand, StartupStage } from "./StartupScreen.tsx";
import { OwnerProfileProvider, type OwnerProfileValue } from "./profile-context.ts";
import { pendingSupabaseWritesChecked, retrySupabaseWrites } from "../services/supabase.ts";
import { workspaceScope } from "../services/workspace-scope.ts";
import { flushWorkspace } from "../lib/workspace-flush.ts";

import { OWNER_EMAIL, isApprovedOwner } from "./owner-contract.js";

import { createServerOwnerAuth, type OwnerAuthClient } from "./server-session.ts";
import { serverOwnerSession } from "./session-token.ts";

type AccessState = "checking" | "authorized" | "required" | "denied" | "error";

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

export function OwnerAccess({ children }: { children: ReactNode }) {
  const [access, setAccess] = useState<AccessState>("checking");
  const [signingIn, setSigningIn] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [message, setMessage] = useState("");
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
    const clearAccess = (state: AccessState, detail = "") => {
      verifiedOwner = null;
      avatarAttempted.current = false;
      setOwnerId(null);
      setProfile(null);
      setAccess(state);
      setMessage(detail);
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
      setAccess("authorized");
      setMessage("");
    };
    const verifySession = (session: Awaited<ReturnType<OwnerAuthClient["getSession"]>>["data"]["session"], refreshQueue = false) => {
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
            if (refreshQueue && (pendingSupabaseWritesChecked() ?? 1) > 0) void retrySupabaseWrites();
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
      verifySession(session, event === "TOKEN_REFRESHED");
    });
    // A-019: bound the restore — a hung getSession() used to leave the
    // loading page up indefinitely. On timeout the sign-in card appears
    // with a retry; a late resolution is ignored.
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
  if (access === "authorized" && profile && ownerId) {
    return <OwnerProfileProvider key={ownerId} value={{ ...profile, signOut, saveAvatar }}>{children}</OwnerProfileProvider>;
  }
  if (auth && access === "checking") return <StartupStage phase="Checking your session…" />;

  return (
    <main className="nexus-login nexus-atmosphere">
      <StartupStage phase={null} />
      <header className="nexus-login-header"><NexusBrand /><span className="nexus-eyebrow">PRIVATE ACCESS</span></header>
      <div className="nexus-login-grid">
        <section className="nexus-login-hero">
          <p className="nexus-eyebrow">MARKET INTELLIGENCE / 01</p>
          <h1>Clarity<span>.</span><br />Without noise.</h1>
          <p>A focused environment for market analysis, precision charting and personal trading.</p>
          <svg className="nexus-market-art" viewBox="0 0 620 190" fill="none" role="img" aria-label="Decorative illustration, not market data">
            <defs><linearGradient id="nexus-line" x1="0" x2="620" gradientUnits="userSpaceOnUse"><stop stopColor="#53575c" /><stop offset="1" stopColor="#e2e5e9" /></linearGradient></defs>
            {[30, 70, 110, 150].map(y => <path key={y} d={`M0 ${y}H620`} stroke="#34373b" strokeDasharray="2 8" />)}
            <path d="M0 160 55 148 85 160 128 115 164 133 211 99 244 115 283 60 319 78 363 42 401 83 438 69 468 37 505 56 546 17 580 37 620 11" stroke="url(#nexus-line)" strokeWidth="2" strokeLinejoin="round" />
            <circle cx="620" cy="11" r="3" fill="#e2e5e9" />
          </svg>
          <div className="nexus-login-caption">WORKSPACE • ANALYSIS • PAPER TRADING</div>
        </section>
        <section className="nexus-login-card">
          <p className="nexus-eyebrow">OWNER AUTHENTICATION</p>
          <h2>Welcome back.</h2>
          <p>Sign in to restore your private workspace.</p>
          {!auth ? <p role="alert" className="nexus-login-error">Owner access is unavailable. Check the workstation authentication configuration.</p> : (
            <>
              {access === "error" && <button type="button" className="nexus-google" onClick={() => { setAccess("checking"); setMessage(""); setRestoreAttempt(n => n + 1); }}>Retry saved session</button>}
              {access === "denied" && <p role="alert" className="nexus-login-error">This Google account has no workstation access. Use the authorized owner account.</p>}
              <button type="button" onClick={() => { void signInWithGoogle(); }} disabled={signingIn} className="nexus-google">
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
                <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
                <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
              </svg>
                {signingIn ? "Opening Google…" : "Sign in with Google"}
              </button>
              {message && <p role="status" className="nexus-login-error">{message}</p>}
            </>
          )}
          <div className="nexus-login-security"><span />Authorized owner access only</div>
        </section>
      </div>
      <footer className="nexus-footer"><span>PRIVATE FINANCIAL TERMINAL</span><span>ENCRYPTED CONNECTION</span></footer>
    </main>
  );
}
