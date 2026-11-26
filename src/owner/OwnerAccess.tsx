import { GoTrueClient } from "@supabase/auth-js";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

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
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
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

  async function requestLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!auth || sending) return;
    setSending(true);
    setMessage("");
    try {
      const link = new URL(window.location.href);
      // Retain the chart deep link while replacing any stale callbacks.
      link.searchParams.delete("code");
      link.searchParams.delete("error");
      link.searchParams.delete("error_description");
      link.hash = "";
      const { error } = await auth.signInWithOtp({
        email: email.trim(),
        options: { shouldCreateUser: false, emailRedirectTo: link.toString() },
      });
      setMessage(error?.status === 429
        ? "Please wait before requesting another link."
        : "If this address is authorized, you’ll receive a sign-in link. Open it in this browser.");
    } catch {
      setMessage("The sign-in service is unavailable. Try again shortly.");
    } finally {
      setSending(false);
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
          <form onSubmit={(event) => { void requestLink(event); }} className="mt-4 space-y-3">
            {access === "denied" && <p role="alert" className="text-sm">This account has no workstation access.</p>}
            <label htmlFor="owner-email" className="block text-sm">Owner email</label>
            <input id="owner-email" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="w-full rounded border border-border bg-background px-3 py-2 text-sm" />
            <button type="submit" disabled={sending} className="w-full rounded bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50">
              {sending ? "Requesting link…" : "Send sign-in link"}
            </button>
            {message && <p role="status" className="text-sm text-muted-foreground">{message}</p>}
          </form>
        )}
      </section>
    </main>
  );
}
