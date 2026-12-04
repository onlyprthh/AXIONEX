import { create } from "zustand";
import { api } from "./api.ts";
import type { Quote } from "../adapter/types.ts";
import { wsClient } from "./ws.ts";
import type { Account, Order, Position, Symbol, User } from "./schemas.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefWithLegacy,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";
import { getDefaultSymbol } from "../market/config.ts";
import { readChartUrl, readLastSymbol } from "../routing.ts";

type LoginMfaResponse = {
  mfaRequired: true;
  mfaToken: string;
  userId: string;
};

// ── Auth Store ──────────────────────────────────────────────
interface AuthState {
  accessToken: string | null;
  refreshToken: string | null;
  user: User | null;
  mfaPending: { mfaToken: string; userId: string } | null;
  login: (email: string, password: string) => Promise<void>;
  googleLogin: (credential: string, firmSlug: string) => Promise<void>;
  completeMfa: (code: string) => Promise<void>;
  cancelMfa: () => void;
  logout: () => void;
  restoreSession: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: safeStorage.getItem("access_token"),
  refreshToken: safeStorage.getItem("refresh_token"),
  user: safeStorage.getJSON<User | null>("user", null),
  mfaPending: null,

  login: async (email, password) => {
    const data = await api.login(email, password);
    // Check if MFA is required
    if ("mfaRequired" in data && data.mfaRequired) {
      const mfaData = data as unknown as LoginMfaResponse;
      set({
        mfaPending: {
          mfaToken: mfaData.mfaToken,
          userId: mfaData.userId,
        },
      });
      return;
    }
    safeStorage.setItem("access_token", data.accessToken);
    safeStorage.setItem("refresh_token", data.refreshToken);
    safeStorage.setItem("user", JSON.stringify(data.user));
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
  },

  googleLogin: async (credential, firmSlug) => {
    const BASE = import.meta.env.VITE_API_URL || "";
    const res = await fetch(`${BASE}/api/auth/google`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential, firmSlug }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) throw new Error(json?.error?.message || "Google login failed");
    const data = json?.data ?? json;
    safeStorage.setItem("access_token", data.accessToken);
    safeStorage.setItem("refresh_token", data.refreshToken);
    safeStorage.setItem("user", JSON.stringify(data.user));
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
  },

  completeMfa: async (code) => {
    const pending = get().mfaPending;
    if (!pending) throw new Error("No MFA pending");
    const data = await api.completeMfaLogin(pending.mfaToken, code);
    safeStorage.setItem("access_token", data.accessToken);
    safeStorage.setItem("refresh_token", data.refreshToken);
    safeStorage.setItem("user", JSON.stringify(data.user));
    set({
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      user: data.user,
      mfaPending: null,
    });
    wsClient.connect(data.accessToken);
  },

  cancelMfa: () => {
    set({ mfaPending: null });
  },

  logout: () => {
    // AUTH-VULN-06/07: Send refresh token to server for proper revocation
    const rt = safeStorage.getItem("refresh_token");
    api.logout(rt || undefined).catch(() => {});
    safeStorage.removeItem("access_token");
    safeStorage.removeItem("refresh_token");
    safeStorage.removeItem("user");
    safeStorage.removeItem("active_account");
    set({ accessToken: null, refreshToken: null, user: null });
    wsClient.disconnect();
  },

  restoreSession: async () => {
    const token = safeStorage.getItem("access_token");
    if (!token) return;
    const rt = safeStorage.getItem("refresh_token");
    // If the token is expired or within 5 minutes of expiry, refresh immediately
    // rather than waiting for the scheduler (which floors at 60s and won't help
    // a token that's already dead after the phone was locked).
    if (rt && isTokenStale(token)) {
      try {
        const result = await api.refreshToken(rt);
        safeStorage.setItem("access_token", result.accessToken);
        safeStorage.setItem("refresh_token", result.refreshToken);
        set({ accessToken: result.accessToken, refreshToken: result.refreshToken });
        wsClient.connect(result.accessToken);
        startTokenRefresh();
      } catch {
        get().logout();
      }
      return;
    }
    wsClient.connect(token);
    if (rt) startTokenRefresh();
  },
}));

// Silent token refresh - refresh 60s before expiry
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function isTokenStale(token: string, thresholdMs = 5 * 60 * 1000): boolean {
  try {
    const payload = JSON.parse(atob(token.split(".")[1]!));
    return payload.exp * 1000 - Date.now() < thresholdMs;
  } catch {
    return true;
  }
}

// BUG-63 FIX: Calculate time-to-expiry from the JWT so the first refresh
// fires before the token actually expires, not on a blind 13-min interval.
// Floor is 60s — never refresh more often than once a minute, even if the
// token expiry math returns something tiny (clock skew, short-TTL token).
// Refreshing tighter than that just trips the gateway rate-limiter and
// cascades into a forced logout.
function getTokenExpiresIn(token: string): number {
  try {
    const payload = JSON.parse(atob(token.split(".")[1]!));
    const exp = payload.exp;
    if (typeof exp !== "number") return 13 * 60 * 1000; // fallback
    const msRemaining = exp * 1000 - Date.now();
    // Refresh 60 seconds before expiry, with a hard floor of 60s.
    return Math.max(msRemaining - 60_000, 60_000);
  } catch {
    return 13 * 60 * 1000; // fallback: 13 minutes
  }
}

function startTokenRefresh() {
  stopTokenRefresh();

  let retries = 0;
  const MAX_RETRIES = 3;

  const doRefresh = async () => {
    const rt = safeStorage.getItem("refresh_token");
    if (!rt) return;
    try {
      const result = await api.refreshToken(rt);
      retries = 0; // reset on success
      safeStorage.setItem("access_token", result.accessToken);
      safeStorage.setItem("refresh_token", result.refreshToken);
      useAuthStore.setState({
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });
      wsClient.reauthenticate(result.accessToken);
      // Schedule next refresh based on new token's expiry
      const nextDelay = getTokenExpiresIn(result.accessToken);
      refreshTimer = setTimeout(doRefresh, nextDelay);
    } catch {
      retries++;
      if (retries <= MAX_RETRIES) {
        // Retry after a short backoff instead of logging out immediately
        const backoff = retries * 5_000; // 5s, 10s, 15s
        refreshTimer = setTimeout(doRefresh, backoff);
      } else {
        // All retries exhausted — force logout
        useAuthStore.getState().logout();
      }
    }
  };

  // Schedule first refresh based on current token's actual expiry
  const currentToken = safeStorage.getItem("access_token");
  const firstDelay = currentToken ? getTokenExpiresIn(currentToken) : 13 * 60 * 1000;
  refreshTimer = setTimeout(doRefresh, firstDelay);
}

function stopTokenRefresh() {
  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }
}

// ── Trading Store ───────────────────────────────────────────
interface CandleBar {
  open: number;
  high: number;
  low: number;
  close: number;
  // Absent when the feed carries no volume — never 0 by default.
  volume?: number;
  timestamp: number;
}

export type TickEntry = {
  bid: number;
  ask: number;
  timestamp: number;
  priceBasis?: Quote["priceBasis"];
  source?: Quote["source"];
  /**
   * TradingView server time (ms) of the last price, when the relay carries
   * it — the bar countdown runs on this clock, not the laptop's. Absent
   * for ticks that carry no server clock.
   */
  serverTime?: number;
  /**
   * Last trade price, when the feed carries it (relay quote ticks and bar
   * messages). The live candle's close tracks `last`, falling back to the
   * bid/ask mid when absent. Absent for providers that carry no last
   * price — their candles keep the mid, as before.
   */
  last?: number;
  /** Pre-formatted with symbol-correct decimal places — avoids toFixed() during renders */
  bidFmt: string;
  askFmt: string;
};

// RAF tick buffers — batch all WS ticks arriving in one frame into a single set()
const _pendingTicks = new Map<string, TickEntry>();
let _tickRafId: number | null = null;
const _pendingLiveTicks = new Map<string, TickEntry>();
let _liveTickRafId: number | null = null;

/** Per-symbol decimal precision cache — populated on first tick, avoids O(n) symbol lookup per tick */
const _symbolDecimals = new Map<string, number>();
function _pipDecimals(tickSize?: number | null): number {
  if (!tickSize || !Number.isFinite(tickSize) || tickSize <= 0) return 5;
  // toFixed(20) normalises exponent notation (1e-7 → "0.00000010000000000000")
  // that String() would otherwise hand back with no decimal point at all.
  const fixed = tickSize.toFixed(20).replace(/0+$/, "");
  const dot = fixed.indexOf(".");
  if (dot < 0) return 0;
  return Math.min(10, fixed.length - dot - 1);
}

interface TradingState {
  activeAccountId: string | null;
  accounts: Account[];
  positions: Position[];
  orders: Order[];
  symbols: Symbol[];
  selectedSymbol: string;
  /** Delayed ticks — HFT lag applied; what the account "sees" */
  ticks: Record<string, TickEntry>;
  /** Live (undelayed) ticks — pushed as HftLiveTick by ws-handler for HFT clients.
   *  Empty for non-HFT users. Replaces the 500ms REST poll for gap detection. */
  liveTicks: Record<string, TickEntry>;
  /** Latest WS candle update keyed by "symbol:timeframe" */
  liveCandleUpdates: Record<string, CandleBar>;

  setActiveAccount: (id: string) => void;
  loadAccounts: () => Promise<void>;
  updateAccountInStore: (updated: Partial<Account> & Pick<Account, "id">) => void;
  loadPositions: () => Promise<void>;
  loadOrders: () => Promise<void>;
  loadSymbols: () => Promise<void>;
  updateTick: (symbolName: string, bid: number, ask: number, timestamp: number, priceBasis?: Quote["priceBasis"], source?: Quote["source"], serverTime?: number, last?: number) => void;
  updateLiveTick: (symbolName: string, bid: number, ask: number, timestamp: number) => void;
  updateCandleFromWs: (symbol: string, timeframe: string, bar: CandleBar) => void;
  setSelectedSymbol: (symbol: string) => void;
  setPositions: (positions: Position[]) => void;
  setOrders: (orders: Order[]) => void;
}

export const useTradingStore = create<TradingState>((set, get) => ({
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  activeAccountId: readSyncedPrefWithLegacy("activeAccountId", "active_account") ?? null,
  accounts: [],
  positions: [],
  orders: [],
  symbols: [],
  // The URL's ?symbol= wins, then the last symbol charted, then the providers' default.
  selectedSymbol: readChartUrl().symbol ?? readLastSymbol() ?? getDefaultSymbol(),
  ticks: {},
  liveTicks: {},
  liveCandleUpdates: {},

  setActiveAccount: (id) => {
    safeStorage.setItem("active_account", id);
    writeSyncedPref("activeAccountId", id);
    set({ activeAccountId: id });
  },

  loadAccounts: async () => {
    const accounts = await api.getMyAccounts();
    set({ accounts });
    const currentId = get().activeAccountId;
    // Auto-select first account if none selected OR if current selection isn't in the list
    const currentValid = currentId && accounts.some((account) => account.id === currentId);
    if (!currentValid && accounts.length > 0) {
      const firstAccountId = accounts[0]?.id;
      if (firstAccountId) get().setActiveAccount(firstAccountId);
    }
    // Register all account IDs with the WS client so EquityUpdated events are received
    wsClient.subscribeAccounts(accounts.map((account) => account.id));
  },

  updateAccountInStore: (updated) => {
    set((state) => ({
      accounts: state.accounts.map((account) =>
        account.id === updated.id ? { ...account, ...updated } : account,
      ),
    }));
  },

  loadPositions: async () => {
    const id = get().activeAccountId;
    if (!id) return;
    const positions = await api.getPositions(id);
    set({ positions });
  },

  loadOrders: async () => {
    const id = get().activeAccountId;
    if (!id) return;
    const orders = await api.getOrders(id);
    set({ orders });
  },

  loadSymbols: async () => {
    _symbolDecimals.clear();
    const symbols = await api.getSymbols();
    set({ symbols });
  },

  updateTick: (symbolName, bid, ask, timestamp, priceBasis, source, serverTime, last) => {
    if (![bid, ask, timestamp].every(Number.isFinite) || bid <= 0 || ask < bid || timestamp <= 0) return;
    if (last !== undefined && (!Number.isFinite(last) || last <= 0)) last = undefined;
    const previous = _pendingTicks.get(symbolName) ?? get().ticks[symbolName];
    // A tick with a newer server stamp is new even at an identical price:
    // the countdown extrapolates "now" from that stamp, so dropping it
    // would let the offset go stale by a tick. Likewise a tick whose last
    // price moved is new even when the book did not: the live candle's
    // close tracks `last`, so dropping it would freeze the candle.
    if (previous && previous.source === source && (timestamp < previous.timestamp ||
      (timestamp === previous.timestamp && bid === previous.bid && ask === previous.ask && priceBasis === previous.priceBasis && serverTime === previous.serverTime && last === previous.last))) return;
    if (!_symbolDecimals.has(symbolName)) {
      const sym = get().symbols.find((s) => s.name === symbolName);
      if (sym) _symbolDecimals.set(symbolName, _pipDecimals(sym.tickSize));
    }
    const decimals = _symbolDecimals.get(symbolName) ?? 5;
    _pendingTicks.set(symbolName, {
      bid,
      ask,
      timestamp,
      priceBasis,
      source,
      serverTime,
      last,
      bidFmt: bid.toFixed(decimals),
      askFmt: ask.toFixed(decimals),
    });
    if (_tickRafId === null) {
      _tickRafId = requestAnimationFrame(() => {
        const updates = Object.fromEntries(_pendingTicks);
        // Clear BEFORE set() so any tick that arrives synchronously inside a Zustand
        // subscriber during set() goes into a fresh buffer and gets its own RAF.
        _pendingTicks.clear();
        _tickRafId = null;
        set((s) => ({ ticks: { ...s.ticks, ...updates } }));
      });
    }
  },

  updateLiveTick: (symbolName, bid, ask, timestamp) => {
    if (![bid, ask, timestamp].every(Number.isFinite) || bid <= 0 || ask < bid || timestamp <= 0) return;
    const previous = _pendingLiveTicks.get(symbolName) ?? get().liveTicks[symbolName];
    if (previous && (timestamp < previous.timestamp ||
      (timestamp === previous.timestamp && bid === previous.bid && ask === previous.ask))) return;
    if (!_symbolDecimals.has(symbolName)) {
      const sym = get().symbols.find((s) => s.name === symbolName);
      if (sym) _symbolDecimals.set(symbolName, _pipDecimals(sym.tickSize));
    }
    const decimals = _symbolDecimals.get(symbolName) ?? 5;
    _pendingLiveTicks.set(symbolName, {
      bid,
      ask,
      timestamp,
      bidFmt: bid.toFixed(decimals),
      askFmt: ask.toFixed(decimals),
    });
    if (_liveTickRafId === null) {
      _liveTickRafId = requestAnimationFrame(() => {
        const updates = Object.fromEntries(_pendingLiveTicks);
        _pendingLiveTicks.clear();
        _liveTickRafId = null;
        set((s) => ({ liveTicks: { ...s.liveTicks, ...updates } }));
      });
    }
  },

  updateCandleFromWs: (symbol, timeframe, bar) => {
    if (![bar.timestamp, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) ||
        bar.timestamp <= 0 || Math.min(bar.open, bar.high, bar.low, bar.close) <= 0 ||
        bar.high < Math.max(bar.open, bar.close) || bar.low > Math.min(bar.open, bar.close) ||
        (bar.volume != null && (!Number.isFinite(bar.volume) || bar.volume < 0))) return;
    const key = `${symbol}:${timeframe}`;
    set((state) => {
      const previous = state.liveCandleUpdates[key];
      if (previous && previous.timestamp > bar.timestamp) return state;
      return { liveCandleUpdates: { ...state.liveCandleUpdates, [key]: bar } };
    });
  },

  setSelectedSymbol: (symbol) =>
    set((state) =>
      state.selectedSymbol === symbol
        ? { selectedSymbol: symbol }
        : { selectedSymbol: symbol, liveCandleUpdates: {} },
    ),
  setPositions: (positions) => set({ positions }),
  setOrders: (orders) => set({ orders }),
}));

// Re-register account IDs on every WS (re)connect so sensitive-channel
// subscriptions (positions/orders/account/ledger) never go out with an empty
// accountIds filter after a reconnect, network blip, or token rotation.
let wasWsConnected = wsClient.state === "connected";
wsClient.onStateChange((state) => {
  if (state === "connected" && !wasWsConnected) {
    const accountIds = useTradingStore.getState().accounts.map((a) => a.id);
    if (accountIds.length > 0) wsClient.subscribeAccounts(accountIds);
  }
  wasWsConnected = state === "connected";
});

// A cloud restore on a fresh browser lands after this store first read the
// active account — pick it up when the prefs blob changes.
if (typeof window !== "undefined") {
  const refreshActiveAccount = () => {
    const next = readSyncedPrefWithLegacy("activeAccountId", "active_account") ?? null;
    const current = useTradingStore.getState().activeAccountId;
    if (next !== current) useTradingStore.setState({ activeAccountId: next });
  };
  window.addEventListener(CHART_PREFS_UPDATED_EVENT, refreshActiveAccount);
  window.addEventListener("storage", refreshActiveAccount);
}
