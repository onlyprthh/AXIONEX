/** Public base URL for an authorized hosted market-data bridge. No credentials in client settings. */
export function hostedTvBridge(raw?: string): string | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    const path = url.pathname.replace(/\/+$/, "");
    if (!path.endsWith("/api/market")) return null;
    return url.origin + path;
  } catch {
    return null;
  }
}
