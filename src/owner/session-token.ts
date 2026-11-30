export const serverOwnerSession = import.meta.env.VITE_AXIONEX_SERVER_SESSION === "1";

let accessToken: string | null = null;

export function setOwnerAccessToken(token: string | null) {
  accessToken = token;
}

export function getOwnerAccessToken(): string | null {
  if (serverOwnerSession) return accessToken;
  if (typeof window === "undefined") return null;
  try {
    const ref = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split(".")[0];
    const raw = window.localStorage.getItem(`sb-${ref}-auth-token`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { access_token?: string };
    return typeof parsed?.access_token === "string" ? parsed.access_token : null;
  } catch {
    return null;
  }
}
