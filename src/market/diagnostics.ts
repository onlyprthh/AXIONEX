/** Browser-session measurements; no synthetic latency or price data. */
export interface ProviderMetrics {
  received: number; accepted: number; rejected: number; historyOk: number;
  historyFailed: number; lastTickAt?: number; lastProbeMs?: number;
  lastProbeOk?: boolean; lastError?: string; probeSamples: number[];
  probeStartedAt?: number; lastProbeAt?: number;
  /** Failed symbol-metadata resolves (session-spec source of truth). */
  resolveFailed?: number;
}
export interface InstrumentMetrics { provider: string; receivedAt: number; eventAt: number }
const providers = new Map<string, ProviderMetrics>();
const instruments = new Map<string, InstrumentMetrics>();
const closedMarkets = new Map<string, { provider: string; detail: string; reportedAt: number }>();
function metric(id: string): ProviderMetrics {
  let m = providers.get(id);
  if (!m) {
    m = { received: 0, accepted: 0, rejected: 0, historyOk: 0, historyFailed: 0, resolveFailed: 0, probeSamples: [] };
    providers.set(id, m);
  }
  return m;
}
export const diagnostics = {
  marketClosed(id: string, symbol: string, detail: string) {
    closedMarkets.delete(symbol);
    closedMarkets.set(symbol, { provider: id, detail, reportedAt: Date.now() });
    if (closedMarkets.size > 512) {
      const oldest = closedMarkets.keys().next().value;
      if (oldest !== undefined) closedMarkets.delete(oldest);
    }
  },
  clearMarketClosed(id: string, symbol: string) {
    if (closedMarkets.get(symbol)?.provider === id) closedMarkets.delete(symbol);
  },
  getMarketClosed(symbol: string, source: string | null, now = Date.now()) {
    const notice = closedMarkets.get(symbol);
    return notice?.provider === source && now - notice.reportedAt <= 3_600_000 ? notice.detail : null;
  },
  tick(id: string, symbol: string, eventAt: number, accepted: boolean, reason?: string) {
    const m = metric(id);
    m.received++;
    if (!accepted) {
      m.rejected++;
      // A duplicate/out-of-order tick is routine dedup, not a provider
      // failure — the relay legitimately re-emits the forming bar and the
      // /quotes poll can lag behind the stream. Count it, but never let it
      // become lastError: otherwise the monitor shows "Check failed" with
      // this detail while prices are ticking fine.
      // Same for a tick of a symbol no longer in view: the relay keeps
      // streaming a dropped symbol until it hears `unsubscribe`, so those
      // bars are routine routing, not a dead connection.
      if (reason !== "duplicate or out-of-order tick" && reason !== "symbol no longer in view") m.lastError = reason;
      return;
    }
    m.accepted++; m.lastTickAt = Date.now();
    instruments.delete(symbol);
    instruments.set(symbol, { provider: id, receivedAt: m.lastTickAt, eventAt });
    while (instruments.size > 512) { const key = instruments.keys().next().value; if (key === undefined) break; instruments.delete(key); }
  },
  history(id: string, ok: boolean, error?: string) {
    const m = metric(id); if (ok) m.historyOk++; else { m.historyFailed++; m.lastError = error; }
  },
  /**
   * Symbol-metadata resolve outcome. A failed resolve used to vanish
   * silently (fire-and-forget call sites swallow it), leaving the symbol
   * spec-less — session breaks then fell back to UTC midnight with
   * nothing in the monitor to explain it. Failures land here as
   * lastError, like history failures, so they are observable.
   */
  resolve(id: string, ok: boolean, error?: string) {
    const m = metric(id);
    if (ok) return;
    m.resolveFailed = (m.resolveFailed ?? 0) + 1;
    m.lastError = error;
  },
  beginProbe(id: string) { metric(id).probeStartedAt = Date.now(); },
  probe(id: string, elapsed: number, ok: boolean, error?: string) {
    const m = metric(id); m.lastProbeMs = elapsed; m.lastProbeOk = ok; m.lastProbeAt = Date.now(); delete m.probeStartedAt;
    if (!ok) m.lastError = error;
    else { m.probeSamples.push(elapsed); if (m.probeSamples.length > 60) m.probeSamples.shift(); }
  },
  /** Drop a provider's tick recency (its last-tick clock and every
   * instrument freshness it recorded). Used on a feed flip: the outgoing
   * feed's ticks stay "recent" for 30 s otherwise, and the monitor would
   * show both feeds "Receiving prices" after the switch. Probe results
   * are deliberately kept — a provider that was reachable 10 s ago is
   * still reachable; only its tick recency is stale. */
  clearProvider(id: string) {
    const m = providers.get(id);
    if (m) delete m.lastTickAt;
    for (const [symbol, im] of instruments) if (im.provider === id) instruments.delete(symbol);
  },
  snapshot() {
    return { providers: Object.fromEntries([...providers].map(([id,m]) => [id,{ ...m, probeSamples: [...m.probeSamples] }])), instruments: Object.fromEntries(instruments) };
  },
};
