import { GoTrueClient } from "@supabase/auth-js";
import { useEffect, useState, type ReactNode } from "react";

type AccessState = "checking" | "authorized" | "required" | "denied";

function createOwnerAuth(): GoTrueClient | null {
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
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!auth) return;
    const { data: { subscription } } = auth.onAuthStateChange((_event, session) => {
      if (!session) {
        setAccess("required");
        return;
      }
      setAccess(session.user.app_metadata.nexus_owner === true ? "authorized" : "denied");
    });
    return () => subscription.unsubscribe();
  }, []);

  // Normal Google sign-in: pick the Google account, come back signed in.
  // The session is persisted, so returning later opens the workstation
  // directly instead of asking to sign in again.
  async function signInWithGoogle() {
    if (!auth || signingIn) return;
    setSigningIn(true);
    setMessage("");
    try {
      const link = new URL(window.location.href);
      // Retain the chart deep link while replacing any stale callbacks.
      link.searchParams.delete("code");
      link.searchParams.delete("error");
      link.searchParams.delete("error_description");
      link.hash = "";
      const { error } = await auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: link.toString() },
      });
      if (error) setMessage("Google sign-in is unavailable right now. Try again shortly.");
    } catch {
      setMessage("Google sign-in is unavailable right now. Try again shortly.");
    } finally {
      setSigningIn(false);
    }
  }

  if (access === "authorized") return <>{children}</>;

  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6 text-foreground">
      <section className="w-full max-w-sm rounded-lg border border-border bg-card p-6">
        <h1 className="text-lg font-semibold">Nexus workstation</h1>
        {!auth ? (
          <p role="alert" className="mt-3 text-sm text-muted-foreground">Owner access configuration is missing.</p>
        ) : access === "checking" ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">Checking your session…</p>
        ) : (
          <div className="mt-4 space-y-3">
            {access === "denied" && <p role="alert" className="text-sm">This Google account has no workstation access.</p>}
            <button
              type="button"
              onClick={() => { void signInWithGoogle(); }}
              disabled={signingIn}
              className="flex w-full items-center justify-center gap-2 rounded bg-white px-3 py-2 text-sm font-medium text-zinc-800 disabled:opacity-50"
            >
              <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
                <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z" />
                <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.5 6.1 29.5 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z" />
              </svg>
              {signingIn ? "Opening Google…" : "Sign in with Google"}
            </button>
            {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
          </div>
        )}
      </section>
    </main>
  );
}
