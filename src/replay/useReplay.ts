import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { safeStorage } from "../lib/safe-storage.ts";
import {
  CHART_PREFS_UPDATED_EVENT,
  readSyncedPrefWithLegacy,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";
import { getLockManager } from "../lib/web-locks.ts";
import type { Candle } from "../services/schemas.ts";
import { ReplayEngine, type ReplayState } from "./engine.ts";
import {
  type ClosedTrade,
  type EquityPoint,
  type OrderResult,
  type PaperMetrics,
  type PaperPosition,
  positionPnl,
  type ReplayBar,
  type ReplaySide,
} from "./paper.ts";
import { ProfileStore, type ProfileSummary } from "./profiles.ts";

/**
 * Bar replay, TradingView-style, on CheapTrader's model:
 *
 * - `off`: no replay;
 * - `picking`: choosing the bar to start on (the chart shows the live candles
 *   and a click on any bar starts there);
 * - `running`: the replay owns the chart, which shows the bars up to the cursor.
 *
 * Everything runs in the browser: the engine works on a snapshot of the
 * candles the chart had loaded, and the paper account is a profile kept in
 * localStorage, so a replay needs no backend and survives a reload's worth of
 * history (the account does; the cursor does not).
 */

export type ReplayMode = "off" | "picking" | "running";
type ReplayStart = "started" | "locked" | "unavailable";

/** Playback speeds in bar updates per second: TradingView's list. */
export const REPLAY_SPEEDS = [10, 7, 5, 3, 1, 0.5, 0.3, 0.2, 0.1] as const;
const DEFAULT_SPEED = 1;
const SPEED_KEY = "replay_speed";

/** At most this many cursor moves per second; faster speeds move several bars per move. */
const MAX_TICKS_PER_SECOND = 10;
/** Marks change on every bar; they are written to storage at most this often. */
const SAVE_EVERY_MS = 2_000;

export interface ReplayPosition extends PaperPosition {
  pnl: number;
}

export interface ReplaySnapshot {
  state: ReplayState;
  /** The candles the chart shows: everything up to the cursor. */
  candles: Candle[];
  price: number;
  positions: ReplayPosition[];
  /** This profile's history, newest last. */
  trades: ClosedTrade[];
  metrics: PaperMetrics;
  equity: EquityPoint[];
}

interface Options {
  symbol: string;
  timeframe: string;
  /** The chart's candles for `symbol` / `timeframe`, or null while they are not (yet) the right ones. */
  candles: Candle[] | null;
  contractSize: number;
  /** Stops and targets that closed positions while the cursor moved. */
  onClosed?: (trades: ClosedTrade[]) => void;
}

function readSpeed(): number {
  // The cloud row wins; the per-device key is the signed-out fallback
  // (and the one-time legacy source adopted on sign-in).
  const v = Number(readSyncedPrefWithLegacy("replaySpeed", SPEED_KEY));
  return (REPLAY_SPEEDS as readonly number[]).includes(v) ? v : DEFAULT_SPEED;
}

/** Fallback for browsers without Web Locks keeps local single-tab replay usable. */
function reserveReplay(name: string): Promise<(() => void) | null> {
  const locks = getLockManager();
  if (!locks) return Promise.resolve(() => {});
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  return new Promise((resolve) => {
    void locks.request(name, { mode: "exclusive", ifAvailable: true }, (lock) => {
      resolve(lock ? release : null);
      return lock ? hold : undefined;
    }).catch(() => resolve(null));
  });
}

/** Candle times may arrive in seconds or milliseconds; the replay works in seconds. */
function toBars(candles: Candle[]): ReplayBar[] {
  const out: ReplayBar[] = [];
  let last = -Infinity;
  for (const c of candles) {
    const time = c.time > 1e12 ? Math.floor(c.time / 1000) : c.time;
    if (!(time > last) || !Number.isFinite(c.close)) continue;
    out.push({ time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume });
    last = time;
  }
  return out;
}

/** Cheap content fingerprint of a bar series: length + first/last time + an
 *  FNV-1a hash over every bar's time and OHLCV. Two series with the same
 *  bars fingerprint identically; any corrected bar — even with the same
 *  length — fingerprints differently. Used so a same-length correction
 *  still rebases the replay (issue #18), while a byte-identical refetch
 *  still skips the rebuild. */
export function replayBarsFingerprint(bars: ReplayBar[]): string {
  let h = 0x811c9dc5;
  const mix = (n: number) => {
    const s = String(n);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= 0x2c;
    h = Math.imul(h, 0x01000193);
  };
  mix(bars.length);
  for (const b of bars) {
    mix(b.time); mix(b.open); mix(b.high); mix(b.low); mix(b.close);
    mix(b.volume ?? NaN);
  }
  return `${bars.length}:${(h >>> 0).toString(36)}`;
}

/** Bars the user scroll-loaded, tagged with the view they belong to. */
export interface HistoricalExtra {
  view: string;
  bars: Candle[];
}

/**
 * The bars a replay may start on: the chart's loaded candles plus any older
 * bars the user scroll-loaded for the same symbol/timeframe. Those bars live
 * only in the chart panel's scroll-back state, so a replay built from the
 * context candles alone can never start on one — startAt would clamp to the
 * oldest loaded bar and silently start the replay at the wrong (much later)
 * bar. Bars for another view are dropped, never mixed in. The result is
 * sorted ascending and de-duplicated by time, so an overlap at the join
 * (the scroll-back window and the deep load can share a bar) keeps one copy.
 */
export function mergeReplayCandles(
  extra: HistoricalExtra | null | undefined,
  view: string,
  candles: Candle[] | null,
): Candle[] | null {
  if (!candles) return null;
  if (!extra || extra.view !== view || extra.bars.length === 0) return candles;
  const sec = (c: Candle) => (c.time > 1e12 ? Math.floor(c.time / 1000) : c.time);
  // Scroll-loaded bars first, then the current deep load overwrites them at
  // any shared timestamp: the deep load is the newer fetch, so a corrected
  // bar in it must win (issue #18). This matches useChartData's dedupeByTime
  // (last row wins), so the chart and the replay can no longer disagree
  // about the same timestamp.
  const byTime = new Map<number, Candle>();
  for (const c of [...extra.bars, ...candles]) byTime.set(sec(c), c);
  return [...byTime.values()].sort((a, b) => sec(a) - sec(b));
}

export function useReplay({ symbol, timeframe, candles, contractSize, onClosed }: Options) {
  const [mode, setMode] = useState<ReplayMode>("off");
  const [playing, setPlaying] = useState(false);
  /** Which way the cursor moves while playing: forward (the only direction
   *  replay had before A-041) or reverse (A-041: play the bars backwards,
   *  shrinking the replayed series as the cursor moves back). */
  const [direction, setDirection] = useState<"forward" | "reverse">("forward");
  const [speed, setSpeedState] = useState(readSpeed);
  // Bumped on every change to the engine or the account: the engine is
  // mutable, so the snapshot is re-derived whenever `version` moves.
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  // The engine is held twice: as state for rendering, and in a ref so the
  // callbacks below always act on the current one without being recreated.
  const appliedFingerprintRef = useRef<string | null>(null);
  const [engine, setEngineState] = useState<ReplayEngine | null>(null);
  const engineRef = useRef<ReplayEngine | null>(null);
  const setEngine = useCallback((next: ReplayEngine | null) => {
    engineRef.current = next;
    setEngineState(next);
  }, []);
  const [store] = useState(() => new ProfileStore());
  const starting = useRef(0);
  const releaseReplay = useRef<(() => void) | null>(null);
  const refreshProfiles = useCallback(() => void store.hydrate().then(bump), [store, bump]);
  const savedAt = useRef(0);
  const onClosedRef = useRef(onClosed);
  useEffect(() => {
    onClosedRef.current = onClosed;
  });
  useEffect(() => {
    let active = true;
    void store.hydrate().then(() => { if (active) bump(); });
    return () => { active = false; };
  }, [store, bump]);
  useLayoutEffect(() => () => { starting.current++; }, [symbol, timeframe]);
  useLayoutEffect(() => () => { releaseReplay.current?.(); }, []);

  const save = useCallback(
    (force = false) => {
      const now = Date.now();
      if (!force && now - savedAt.current < SAVE_EVERY_MS) return;
      savedAt.current = now;
      store.save();
    },
    [store],
  );

  // ── entering and leaving ─────────────────────────────────

  const open = useCallback(() => {
    setMode((m) => (m === "off" ? "picking" : m));
  }, []);

  /** Settle the running session (if any) and forget the engine. */
  const finish = useCallback(() => {
    starting.current++;
    const engine = engineRef.current;
    if (engine) {
      // The close is real trading history, not a silent bookkeeping entry:
      // route it through onClosed like any other close, so the user is told
      // their positions closed at the cursor bar's price.
      const closed = engine.end();
      if (closed.length > 0) onClosedRef.current?.(closed);
      save(true);
    }
    releaseReplay.current?.();
    releaseReplay.current = null;
    appliedFingerprintRef.current = null;
    setEngine(null);
    setPlaying(false);
    // A fresh replay always starts forward; a reversed session leaves no
    // direction behind (exit / pick-again both go through here).
    setDirection("forward");
  }, [save, setEngine]);

  const exit = useCallback(() => {
    finish();
    setMode("off");
    bump();
  }, [finish, bump]);

  /** Back to choosing a bar; the profile keeps its balance and history. */
  const pickAgain = useCallback(() => {
    finish();
    setMode("picking");
    bump();
  }, [finish, bump]);

  /** Start the replay on the bar nearest `time` (unix seconds). */
  const startAt = useCallback(
    async (time: number): Promise<ReplayStart> => {
      if (!store.ready || !candles || candles.length < 2) return "unavailable";
      const bars = toBars(candles);
      if (bars.length < 2) return "unavailable";
      finish();
      const attempt = starting.current;
      const release = await reserveReplay(store.lockName);
      if (!release) return "locked";
      if (starting.current !== attempt || !store.prepareStart()) {
        release();
        return "unavailable";
      }
      releaseReplay.current = release;
      const next = new ReplayEngine(symbol, timeframe, bars, store.active(), contractSize);
      appliedFingerprintRef.current = replayBarsFingerprint(bars);
      const { closed } = next.begin(next.nearestIndex(time));
      if (closed.length) onClosedRef.current?.(closed);
      setEngine(next);
      save(true);
      setMode("running");
      bump();
      return "started";
    },
    [candles, symbol, timeframe, contractSize, finish, store, save, setEngine, bump],
  );

  // ── moving the cursor ────────────────────────────────────

  const move = useCallback(
    (delta: number) => {
      const engine = engineRef.current;
      if (!engine) return null;
      const moved = engine.step(delta);
      const byLevel = moved.closed.filter((t) => t.reason === "sl" || t.reason === "tp");
      if (byLevel.length) onClosedRef.current?.(byLevel);
      save(moved.closed.length > 0);
      bump();
      return moved;
    },
    [save, bump],
  );

  const step = useCallback((n = 1) => void move(n), [move]);

  const jumpToEnd = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    setPlaying(false);
    move(engine.total - 1 - engine.index);
  }, [move]);

  const play = useCallback(() => {
    // Playing always means forward: calling play while reversing switches
    // to forward play and keeps playing (A-041).
    if (engineRef.current && !engineRef.current.atEnd) {
      setDirection("forward");
      setPlaying(true);
    }
  }, []);
  const pause = useCallback(() => setPlaying(false), []);
  /**
   * Start (or switch to) reverse play: step the cursor backwards through
   * history at the replay speed, shrinking the replayed series. A reverse
   * step rewinds the engine — open positions close where they stand and
   * the paper curve starts again, exactly as scrubbing backwards does
   * (engine.seek); reverse cannot undo trades. No-op at the first bar.
   */
  const reverse = useCallback(() => {
    const engine = engineRef.current;
    if (engine && engine.index > 0) {
      setDirection("reverse");
      setPlaying(true);
    }
  }, []);
  const toggle = useCallback(() => {
    // The Play/Pause button and Shift+↓ do the same thing in every state:
    // pause forward play, otherwise play forward. So pressing play while
    // reversing switches to forward play; pausing while reversing is the
    // Reverse button's job (it pauses when reversing).
    if (playing && direction === "forward") setPlaying(false);
    else play();
  }, [playing, direction, play]);

  const setSpeed = useCallback((value: number) => {
    setSpeedState(value);
    safeStorage.setItem(SPEED_KEY, String(value));
    writeSyncedPref("replaySpeed", String(value));
  }, []);

  // A cloud restore on a fresh browser lands after this hook first read
  // the speed — pick it up when the prefs blob changes.
  useEffect(() => {
    const refresh = () => {
      const next = readSpeed();
      setSpeedState((prev) => (prev === next ? prev : next));
    };
    window.addEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(CHART_PREFS_UPDATED_EVENT, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  // The pace: one move per tick, several bars per move at the top speeds.
  // Reverse plays at the same speed, stepping backwards: the engine rewinds
  // (see reverse()), and play stops when the cursor reaches the first bar.
  // The ChartPanel follow gate (replayFollowsAtEdge) is direction-agnostic
  // and already covers reverse ticks — a tick moves one bar, so an anchored
  // view stays anchored on the new (earlier) latest bar and a panned view
  // is never snapped back — so no follow change is needed here.
  useEffect(() => {
    if (!playing || mode !== "running") return;
    const perTick = Math.max(1, Math.ceil(speed / MAX_TICKS_PER_SECOND));
    const gap = (1000 * perTick) / speed;
    const id = window.setInterval(() => {
      const moved = move(direction === "reverse" ? -perTick : perTick);
      if (!moved) {
        setPlaying(false);
        return;
      }
      const done =
        direction === "reverse"
          ? moved.state.index <= 0
          : moved.state.index >= moved.state.total - 1;
      if (done) setPlaying(false);
    }, gap);
    return () => window.clearInterval(id);
  }, [playing, speed, mode, move, direction]);

  // ── following the chart ──────────────────────────────────

  // Another symbol ends the replay (a position on one instrument has no
  // meaning on another). Another timeframe, or more history arriving, rebases
  // the replay onto the new bars at the same moment, as TradingView does.
  useEffect(() => {
    const current = engineRef.current;
    if (mode === "off") return;
    if (current && current.symbol !== symbol) {
      exit();
      return;
    }
    if (!current || !candles || candles.length === 0) return;
    // Another timeframe, a longer series, or a same-length series whose
    // *content* changed rebases the replay onto the new bars at the same
    // moment, as TradingView does. A byte-identical refetch still skips
    // the rebuild: the fingerprint, not the length, is the comparison —
    // a corrected dataset with the same bar count used to be silently
    // dropped here (issue #18).
    const bars = toBars(candles);
    if (bars.length === 0) return;
    const fp = replayBarsFingerprint(bars);
    if (current.timeframe === timeframe && appliedFingerprintRef.current === fp) return;
    appliedFingerprintRef.current = fp;
    setEngine(current.rebase(bars, timeframe));
    bump();
  }, [mode, symbol, timeframe, candles, exit, setEngine, bump]);

  // ── the paper account ────────────────────────────────────

  const order = useCallback(
    (side: ReplaySide, volume: number, sl?: number | null, tp?: number | null): OrderResult => {
      const engine = engineRef.current;
      if (!engine) return { ok: false, error: "No replay is running" };
      const r = engine.place({ side, volume, sl, tp });
      save(true);
      bump();
      return r;
    },
    [save, bump],
  );

  const closePosition = useCallback(
    (ticket: number): OrderResult => {
      const engine = engineRef.current;
      if (!engine) return { ok: false, error: "No replay is running" };
      const r = engine.close(ticket);
      save(true);
      bump();
      return r;
    },
    [save, bump],
  );

  const closeAll = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    for (const ticket of [...engine.account.positions.keys()]) engine.close(ticket);
    save(true);
    bump();
  }, [save, bump]);

  const modifyPosition = useCallback(
    (ticket: number, sl: number | null | undefined, tp: number | null | undefined): OrderResult => {
      const engine = engineRef.current;
      if (!engine) return { ok: false, error: "No replay is running" };
      const r = engine.account.modify(ticket, sl, tp);
      save(true);
      bump();
      return r;
    },
    [save, bump],
  );

  // ── profiles ─────────────────────────────────────────────

  /** Run a change to the profiles, moving a running replay onto whichever account is active after it. */
  const withProfiles = useCallback(
    (change: (profiles: ProfileStore) => void) => {
      change(store);
      engineRef.current?.useAccount(store.active());
      store.save();
      bump();
    },
    [store, bump],
  );

  const selectProfile = useCallback(
    (id: string) => withProfiles((s) => s.select(id)),
    [withProfiles],
  );
  const createProfile = useCallback(
    (name: string, balance: number) => withProfiles((s) => void s.create(name, balance)),
    [withProfiles],
  );
  const resetProfile = useCallback(
    (id: string, balance?: number) =>
      withProfiles((s) => {
        // Positions belong to the account being reset; settle them first so the
        // engine does not keep marking tickets that no longer exist.
        if (engineRef.current && id === s.activeId) engineRef.current.end();
        s.reset(id, balance);
        if (engineRef.current?.observedBar && id === s.activeId) {
          s.active().beginSession(engineRef.current.observedBar, engineRef.current.contractSize);
        }
      }),
    [withProfiles],
  );
  const deleteProfile = useCallback(
    (id: string) => withProfiles((s) => s.remove(id)),
    [withProfiles],
  );

  // ── what the UI reads ────────────────────────────────────

  const snapshot = useMemo<ReplaySnapshot | null>(() => {
    void version; // the engine is mutable; `version` says when it changed
    if (mode !== "running" || !engine) return null;
    const visible = engine.visibleBars();
    const price = engine.observedBar?.close ?? 0;
    const account = engine.account;
    return {
      state: engine.state(),
      candles: visible.map((b) => ({ ...b })),
      price,
      positions: [...account.positions.values()].map((p) => ({ ...p, pnl: positionPnl(p, price) })),
      trades: [...account.closed],
      metrics: account.metrics(price),
      equity: [...account.equityCurve],
    };
  }, [mode, version, engine]);

  const profileList = useMemo<{ list: ProfileSummary[]; activeId: string; activeName: string }>(() => {
    void version;
    return { list: store.list(), activeId: store.activeId, activeName: store.activeName() };
  }, [version, store]);

  return {
    mode,
    playing,
    direction,
    speed,
    snapshot,
    profiles: profileList,
    profilesReady: store.ready,
    refreshProfiles,
    canStart: (candles?.length ?? 0) > 1,
    open,
    exit,
    pickAgain,
    startAt,
    step,
    jumpToEnd,
    play,
    reverse,
    pause,
    toggle,
    setSpeed,
    order,
    closePosition,
    closeAll,
    modifyPosition,
    selectProfile,
    createProfile,
    resetProfile,
    deleteProfile,
  };
}

export type ReplayController = ReturnType<typeof useReplay>;
