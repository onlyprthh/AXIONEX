import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReplayEngine, lastIndexAtOrBefore } from "@/replay/engine";
import { PaperAccount, type ReplayBar } from "@/replay/paper";
import { ProfileStore } from "@/replay/profiles";
import { mergeReplayCandles, replayBarsFingerprint } from "@/replay/useReplay";
import type { Candle } from "@/services/schemas";
import { replayProfilesCollection, type ReplayProfileRow } from "@/services/persistence";
import * as supabase from "@/services/supabase";
import * as sessionToken from "@/owner/session-token";

/** Unsigned JWT carrying only the `sub` the owner-id readers decode. */
function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.sig`;
}

const candle = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });

const bar = (time: number, open: number, high: number, low: number, close: number): ReplayBar => ({
  time,
  open,
  high,
  low,
  close,
  volume: 1,
});

/** 10 bars, one per minute, drifting up by 1 from 100. */
function series(): ReplayBar[] {
  return Array.from({ length: 10 }, (_, i) => bar(60 * i, 100 + i, 100.5 + i, 99.5 + i, 100 + i));
}

function engineAt(index: number, balance = 10_000): ReplayEngine {
  const e = new ReplayEngine("TEST:X", "1m", series(), new PaperAccount(balance));
  e.begin(index);
  return e;
}

describe("paper account", () => {
  it("fills a market order at the close of the cursor bar", () => {
    const e = engineAt(2);
    const r = e.place({ side: "BUY", volume: 2 });
    expect(r).toEqual({ ok: true, ticket: 1, price: 102 });
    expect(e.account.equity(102)).toBe(10_000);
  });

  it("rejects stops on the wrong side of the entry", () => {
    const e = engineAt(2);
    expect(e.place({ side: "BUY", volume: 1, sl: 103 }).ok).toBe(false);
    expect(e.place({ side: "BUY", volume: 1, tp: 101 }).ok).toBe(false);
    expect(e.place({ side: "SELL", volume: 1, sl: 101 }).ok).toBe(false);
    expect(e.place({ side: "SELL", volume: 1, tp: 103 }).ok).toBe(false);
    expect(e.place({ side: "BUY", volume: 0 }).ok).toBe(false);
  });

  it("closes at the target when a later bar reaches it", () => {
    const e = engineAt(0);
    e.place({ side: "BUY", volume: 1, tp: 103 });
    const moved = e.step(3);
    expect(moved.closed).toHaveLength(1);
    expect(moved.closed[0]).toMatchObject({ reason: "tp", exitPrice: 103, pnl: 3, exitTime: 180 });
    expect(e.account.balance).toBe(10_003);
  });

  it("books USDJPY profit into the replay balance in USD", () => {
    const e = new ReplayEngine(
      "FX:USDJPY", "1m", [bar(0, 150, 150, 150, 150), bar(60, 152, 152, 152, 152)], new PaperAccount(), 100_000,
    );
    e.begin(0);
    e.place({ side: "BUY", volume: 1, tp: 151 });
    expect(e.step().closed[0]).toMatchObject({ exitPrice: 152, pnl: 1_315.79 });
    expect(e.account.balance).toBe(11_315.79);
  });

  it("assumes the stop came first when one bar spans both levels", () => {
    const e = new ReplayEngine(
      "TEST:X",
      "1m",
      [bar(0, 100, 100, 100, 100), bar(60, 100, 110, 90, 100)],
      new PaperAccount(),
    );
    e.begin(0);
    e.place({ side: "BUY", volume: 1, sl: 95, tp: 105 });
    const { closed } = e.step();
    expect(closed[0]).toMatchObject({ reason: "sl", exitPrice: 95, pnl: -5 });
  });

  it("fills at the open when a bar gaps through the stop", () => {
    const e = new ReplayEngine(
      "TEST:X",
      "1m",
      [bar(0, 100, 100, 100, 100), bar(60, 90, 92, 88, 91)],
      new PaperAccount(),
    );
    e.begin(0);
    e.place({ side: "BUY", volume: 1, sl: 95 });
    expect(e.step().closed[0]).toMatchObject({ reason: "sl", exitPrice: 90, pnl: -10 });
  });

  it.each([
    { side: "BUY", open: 107, sl: 95, tp: 105 },
    { side: "SELL", open: 93, sl: 105, tp: 95 },
  ] as const)("fills a $side target reached at the open before a later stop", ({ side, open, sl, tp }) => {
    const e = new ReplayEngine(
      "TEST:X", "1m", [bar(0, 100, 100, 100, 100), bar(60, open, 110, 90, 100)], new PaperAccount(),
    );
    e.begin(0);
    e.place({ side, volume: 1, sl, tp });
    expect(e.step().closed[0]).toMatchObject({ reason: "tp", exitPrice: open, pnl: 7 });
    expect(e.step().closed).toEqual([]);
  });

  it("checks every bar it jumps over, so a jump gives the result of playing", () => {
    const a = engineAt(0);
    a.place({ side: "SELL", volume: 1, sl: 104 });
    a.seek(9);
    const b = engineAt(0);
    b.place({ side: "SELL", volume: 1, sl: 104 });
    for (let i = 0; i < 9; i++) b.step();
    expect(a.account.closed).toEqual(b.account.closed);
    expect(a.account.closed[0]).toMatchObject({ reason: "sl", exitPrice: 104, exitTime: 240 });
  });

  it("closes open positions where they stand on a rewind and keeps the balance", () => {
    const e = engineAt(2);
    e.place({ side: "BUY", volume: 1 });
    e.step(3); // marked at 105
    const back = e.seek(1);
    expect(back.state.index).toBe(1);
    expect(back.closed[0]).toMatchObject({ reason: "rewind", exitPrice: 105, pnl: 3 });
    expect(e.account.positions.size).toBe(0);
    expect(e.account.balance).toBe(10_003);
  });

  it("modifies and validates stops against the current mark", () => {
    const e = engineAt(2);
    e.place({ side: "BUY", volume: 1 });
    expect(e.account.modify(1, 101, 110).ok).toBe(true);
    expect(e.account.modify(1, 103, undefined).ok).toBe(false);
    expect(e.account.modify(1, null, undefined).ok).toBe(true);
    expect(e.account.positions.get(1)).toMatchObject({ sl: 0, tp: 110 });
  });

  it("rejects non-finite protection without clearing existing levels", () => {
    const e = engineAt(0);
    expect(e.place({ side: "BUY", volume: 1, tp: Infinity }).ok).toBe(false);
    expect(e.place({ side: "BUY", volume: 1, sl: 95, tp: 105 }).ok).toBe(true);
    expect(e.account.modify(1, NaN, undefined).ok).toBe(false);
    expect(e.account.positions.get(1)).toMatchObject({ sl: 95, tp: 105 });
  });

  it("tracks drawdown, win rate and profit factor", () => {
    const e = engineAt(0);
    e.place({ side: "BUY", volume: 1 });
    e.step(4); // +4
    e.close(1);
    e.place({ side: "SELL", volume: 1 });
    e.step(2); // -2
    e.close(2);
    const m = e.account.metrics(e.bar!.close);
    expect(m.trades).toBe(2);
    expect(m.winRate).toBe(50);
    expect(m.profitFactor).toBe(2);
    expect(m.realized).toBe(2);
    expect(m.maxDrawdown).toBe(2);
  });

  it("round-trips through JSON", () => {
    const e = engineAt(1);
    e.place({ side: "BUY", volume: 3, tp: 120 });
    e.step(2);
    const copy = PaperAccount.fromJSON(JSON.parse(JSON.stringify(e.account.toJSON())));
    expect(copy.toJSON()).toEqual(e.account.toJSON());
  });

  it("tolerates a partial stored state instead of crashing (Phase 7)", () => {
    // A stored profile with only positions (e.g. a hand-written row or a
    // legacy import) used to crash the whole app on load in fromJSON.
    const partial = PaperAccount.fromJSON({ positions: [] } as never);
    expect(partial.balance).toBe(10_000);
    expect(partial.closed).toEqual([]);
    expect(() => partial.toJSON()).not.toThrow();
    const empty = PaperAccount.fromJSON({} as never);
    expect(empty.balance).toBe(10_000);
    expect(empty.closed).toEqual([]);
  });
});

describe("replay engine", () => {
  it("reveals the bars it moves over", () => {
    const e = engineAt(3);
    expect(e.visibleBars()).toHaveLength(4);
    const moved = e.step(2);
    expect(moved.bars.map((b) => b.time)).toEqual([240, 300]);
    expect(e.step(100).state.index).toBe(9);
    expect(e.atEnd).toBe(true);
  });

  it("finds the nearest bar to a time", () => {
    const e = engineAt(0);
    expect(e.nearestIndex(-50)).toBe(0);
    expect(e.nearestIndex(89)).toBe(1);
    expect(e.nearestIndex(90)).toBe(1);
    expect(e.nearestIndex(91)).toBe(2);
    expect(e.nearestIndex(10_000)).toBe(9);
  });

  it("rebases onto another timeframe at the same moment without settling", () => {
    const e = engineAt(5);
    e.place({ side: "BUY", volume: 1 });
    const fiveMin = [bar(0, 100, 106, 99, 104), bar(300, 104, 110, 103, 109)];
    const next = e.rebase(fiveMin, "5m");
    expect(next.index).toBe(0);
    expect(next.visibleBars()).toEqual([fiveMin[0]]);
    expect(next.account.positions.size).toBe(1);
    expect(lastIndexAtOrBefore(fiveMin, 299)).toBe(0);
  });

  it("settles at the latest known mark when the visible rebased bar is older", () => {
    const e = engineAt(5);
    e.place({ side: "BUY", volume: 1 });
    const next = e.rebase(
      [bar(0, 100, 106, 99, 104), bar(300, 104, 110, 103, 109)],
      "5m",
    );
    expect(next.index).toBe(0);
    expect(next.bar?.close).toBe(104);
    const closed = next.end();
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ reason: "session", entryTime: 300, exitPrice: 105, exitTime: 300, pnl: 0 });
  });

  it("marks the overlapping candle at its close and checks orders from the first fully new candle", () => {
    const e = engineAt(1);
    expect(e.place({ side: "BUY", volume: 1, sl: 98, tp: 108 }).ok).toBe(true);
    const next = e.rebase(
      [bar(0, 100, 110, 90, 104), bar(300, 104, 109, 103, 106)],
      "5m",
    );
    expect(next.step().closed).toEqual([]);
    expect([...next.account.positions.values()][0]).toMatchObject({ markPrice: 104, markTime: 300 });
    expect(next.step().closed[0]).toMatchObject({ reason: "tp", exitTime: 300, exitPrice: 108 });
  });

  it("does not reveal the first higher timeframe candle before its close", () => {
    const e = engineAt(1);
    const next = e.rebase([bar(0, 100, 106, 99, 104)], "5m");
    expect(next.index).toBe(-1);
    expect(next.visibleBars()).toEqual([]);
    expect(next.bar).toBeUndefined();
    expect(next.place({ side: "BUY", volume: 1 }).ok).toBe(false);
  });
});

describe("profiles", () => {
  beforeEach(() => localStorage.clear());

  it("always has a default profile and persists accounts", () => {
    const store = new ProfileStore();
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]).toMatchObject({ name: "Paper account", balance: 10_000 });
    store.active().balance = 12_345;
    store.save();
    expect(new ProfileStore().active().balance).toBe(12_345);
  });

  it("rejects a duplicate profile name instead of collapsing two profiles into one (issue #18 D3)", () => {
    // The persistence identity is the name: two "Test" profiles save as one
    // row, and a reload keeps only one of them. Creation must refuse.
    const store = new ProfileStore();
    store.create("Test", 10_000);
    expect(() => store.create("Test", 50_000)).toThrow(/already exists/);
    expect(store.list()).toHaveLength(2);
    expect(store.list().map((p) => p.name)).toEqual(["Paper account", "Test"]);
    store.save();
    expect(new ProfileStore().list()).toHaveLength(2);
    // Renaming onto an existing name is the same collapse, so it refuses too.
    const other = store.create("Other", 1_000);
    expect(() => store.rename(other, "Test")).toThrow(/already exists/);
    expect(store.list()).toHaveLength(3);
  });

  it("settles an open position at its last marked price when the store is restored (issue #18 D2)", () => {
    // Start a replay, open a BUY, step so the mark moves, then reload
    // without exiting: the cursor is gone, so the orphan must not survive
    // into the next replay, where it would be silently settled at its stale
    // price inside a new session. It closes here, at the last price the
    // user actually saw, in this profile's history.
    const store = new ProfileStore();
    const account = store.active();
    account.place({ symbol: "TEST:X", side: "BUY", volume: 1 }, bar(0, 100, 100, 100, 100));
    account.onBar(bar(60, 100, 106, 100, 105));
    store.save();
    const reloaded = new ProfileStore();
    expect(reloaded.active().positions.size).toBe(0);
    expect(reloaded.active().closed).toHaveLength(1);
    expect(reloaded.active().closed[0]).toMatchObject({
      reason: "session",
      exitPrice: 105,
      exitTime: 60,
      pnl: 5,
    });
    expect(reloaded.active().balance).toBe(10_005);
  });

  it("creates, selects, resets and deletes", () => {
    const store = new ProfileStore();
    const id = store.create("  Swing   trades ", 50_000);
    expect(store.activeName()).toBe("Swing trades");
    store.active().balance = 1;
    store.reset(id, 25_000);
    expect(store.active()).toMatchObject({ balance: 25_000, initialBalance: 25_000 });
    store.remove(id);
    expect(store.list()).toHaveLength(1);
    expect(() => store.create("", 100)).toThrow();
    expect(() => store.create("x", -5)).toThrow();
  });
});

describe("authenticated replay profile hydration", () => {
  const owner = "11111111-1111-4111-8111-111111111111";
  const secondOwner = "22222222-2222-4222-8222-222222222222";
  let activeOwner: string;
  const profile = (fields: Partial<ReplayProfileRow> = {}) => ({
    id: "33333333-3333-4333-8333-333333333333",
    user_id: owner,
    name: "Paper account",
    initial_balance: 30_000,
    state: { balance: 23_456, initialBalance: 30_000 },
    is_active: true,
    revision: 3,
    deleted_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    ...fields,
  });

  beforeEach(() => {
    localStorage.clear();
    activeOwner = owner;
    vi.spyOn(supabase, "getStoredSupabaseUserId").mockImplementation(() => activeOwner);
    // The workspace scope (used by ProfileStore.isCurrentScope) now reads
    // the owner id from the session token via workspace-scope.ts, not from
    // the supabase module — so the token itself is stubbed too, with the
    // closure reading the current activeOwner (tests switch owners mid-run).
    vi.spyOn(sessionToken, "getOwnerAccessToken").mockImplementation(() => fakeJwt(activeOwner));
  });
  afterEach(() => vi.restoreAllMocks());

  it("waits for the stored default and leaves profiles arriving from another session intact", async () => {
    vi.spyOn(supabase.supabaseRows, "list").mockResolvedValue([profile()]);
    const save = vi.spyOn(replayProfilesCollection, "saveLocal");
    const store = new ProfileStore();
    expect(store.ready).toBe(false);
    expect(save).not.toHaveBeenCalled();
    await store.hydrate();
    expect(store.ready).toBe(true);
    expect(store.active().balance).toBe(23_456);
    expect(save).not.toHaveBeenCalled();

    replayProfilesCollection.saveLocal([profile({ id: "44444444-4444-4444-8444-444444444444", name: "Second browser", is_active: false })]);
    store.active().balance = 25_000;
    store.save();
    expect(replayProfilesCollection.getAll().map((row) => [row.name, row.state.balance])).toEqual([
      ["Paper account", 25_000], ["Second browser", 23_456],
    ]);
  });

  it("distinguishes an unavailable profile list and allows retry after a confirmed empty response", async () => {
    vi.spyOn(supabase.supabaseRows, "list").mockResolvedValueOnce(null).mockResolvedValueOnce([]);
    const store = new ProfileStore();
    await store.hydrate();
    expect(store.ready).toBe(false);
    expect(() => store.create("Paper account", 10_000)).toThrow(/load your replay profiles/);
    expect(replayProfilesCollection.getAll()).toEqual([]);
    await store.hydrate();
    expect(store.ready).toBe(true);
    expect(store.active().balance).toBe(10_000);
  });

  it("ignores an in-flight profile response after the active account changes", async () => {
    let release!: (rows: Record<string, unknown>[]) => void;
    const response = new Promise<Record<string, unknown>[]>((resolve) => { release = resolve; });
    vi.spyOn(supabase.supabaseRows, "list").mockReturnValue(response);
    const original = new ProfileStore();
    const hydrated = original.hydrate();
    activeOwner = secondOwner;
    release([profile()]);
    await hydrated;
    expect(original.ready).toBe(false);
    expect(replayProfilesCollection.getAll()).toEqual([]);
  });
});

it("preserves the exact revealed time through consecutive timeframe changes", () => {
  const e = engineAt(5);
  const coarse = e.rebase([bar(0,100,106,99,104),bar(300,104,110,103,109)],"5m");
  expect(coarse.index).toBe(0);
  const fine = coarse.rebase(series(),"1m");
  expect(fine.index).toBe(5);
  expect(fine.visibleBars()).toHaveLength(6);
});

describe("mergeReplayCandles (issue #18 D1)", () => {
  it("prepends scroll-loaded bars for the same view", () => {
    const merged = mergeReplayCandles(
      { view: "X:15m", bars: [candle(0), candle(60)] },
      "X:15m",
      [candle(120), candle(180)],
    );
    expect(merged?.map((c) => c.time)).toEqual([0, 60, 120, 180]);
  });

  it("drops bars for another view and de-duplicates the join", () => {
    const otherView = mergeReplayCandles({ view: "Y:15m", bars: [candle(0)] }, "X:15m", [candle(120)]);
    expect(otherView?.map((c) => c.time)).toEqual([120]);
    const overlap = mergeReplayCandles(
      { view: "X:15m", bars: [candle(0), candle(120)] },
      "X:15m",
      [candle(120), candle(180)],
    );
    expect(overlap?.map((c) => c.time)).toEqual([0, 120, 180]);
  });

  it("returns null without candles and the candles unchanged without extra bars", () => {
    expect(mergeReplayCandles(null, "X:15m", null)).toBeNull();
    const rows = [candle(120)];
    expect(mergeReplayCandles(null, "X:15m", rows)).toBe(rows);
    expect(mergeReplayCandles({ view: "X:15m", bars: [] }, "X:15m", rows)).toBe(rows);
  });
});

describe("replayBarsFingerprint (issue #18)", () => {
  it("is identical for identical content and differs on any corrected field", () => {
    const a = series();
    const b = series();
    expect(replayBarsFingerprint(a)).toBe(replayBarsFingerprint(b));
    const closeChanged = series();
    closeChanged[3]!.close = 150;
    expect(replayBarsFingerprint(closeChanged)).not.toBe(replayBarsFingerprint(a));
    const highChanged = series();
    highChanged[3]!.high = 999;
    expect(replayBarsFingerprint(highChanged)).not.toBe(replayBarsFingerprint(a));
    const reordered = [series()[1]!, series()[0]!, ...series().slice(2)];
    expect(replayBarsFingerprint(reordered)).not.toBe(replayBarsFingerprint(a));
  });
  it("mergeReplayCandles prefers the fresh deep-load bar at the same timestamp", () => {
    const stale = { ...candle(0), close: 100 };
    const fresh = { ...candle(0), close: 105 };
    const merged = mergeReplayCandles({ view: "X:15m", bars: [stale] }, "X:15m", [fresh, candle(120)]);
    expect(merged).toHaveLength(2);
    expect(merged![0]!.close).toBe(105);
  });
  it("mergeReplayCandles yields each overlapping timestamp once, fresh wins", () => {
    const merged = mergeReplayCandles(
      { view: "X:15m", bars: [{ ...candle(0), close: 100 }, candle(60)] },
      "X:15m",
      [{ ...candle(60), close: 200 }, candle(120)],
    );
    expect(merged?.map((c) => c.time)).toEqual([0, 60, 120]);
    expect(merged![1]!.close).toBe(200);
  });
  it("stepping across a weekend gap reveals no synthetic bars", () => {
    const fri = bar(0, 100, 101, 99, 100);
    const fri2 = bar(60, 100, 101, 99, 101);
    const mon = bar(3 * 86_400, 102, 103, 101, 102);
    const mon2 = bar(3 * 86_400 + 60, 102, 103, 101, 103);
    const e = new ReplayEngine("TEST:X", "1m", [fri, fri2, mon, mon2], new PaperAccount(10_000));
    e.begin(1);
    const moved = e.step(1);
    expect(moved.state.index).toBe(2);
    expect(e.visibleBars()).toHaveLength(3);
    expect(e.visibleBars()[2]!.time).toBe(3 * 86_400);
    expect(e.visibleBars()[2]!.close).toBe(102);
  });
});

describe("monthly barEnd (issue #20)", () => {
  it("does not overflow on day-31 bars when rebasing", () => {
    // Off-calendar monthly bar opening Jan 31: the old setUTCMonth math
    // put its end in March; the calendar end is Feb 1.
    const jan31 = bar(Date.UTC(2024, 0, 31) / 1000, 100, 101, 99, 100);
    const jan1 = bar(Date.UTC(2024, 0, 1) / 1000, 99, 100, 98, 99);
    const e = new ReplayEngine("TEST:X", "1M", [jan1, jan31], new PaperAccount(10_000));
    e.begin(1);
    const daily = [bar(Date.UTC(2024, 0, 31) / 1000, 100, 101, 99, 100), bar(Date.UTC(2024, 1, 1) / 1000, 101, 102, 100, 101)];
    const rebased = e.rebase(daily, "1d");
    // Revealed through the Jan 31 bar's true end (Feb 1): the Feb 1 daily
    // bar is the first bar after the cursor, not a March bar.
    expect(rebased.state().cursorTime).toBe(Date.UTC(2024, 0, 31) / 1000);
    expect(rebased.visibleBars()).toHaveLength(1);
  });
});
