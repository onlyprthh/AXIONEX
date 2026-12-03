import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { getAdapter, hasAdapter } from "../../adapter/registry.ts";
import type { LiveMarketData } from "../../market/composite.ts";
import { isAbortError } from "../../market/abort.ts";
import { toDerivSymbol } from "../../market/feeds/deriv.ts";
import { profileTickCache } from "../../market/tickCache.ts";
import { selectLtfGranularity, verifyLtfCompleteness, resolveLtfFetchSnapshot, ltfErrorSnapshot, type LtfCompleteness, type LtfProfileSnapshot, type LtfProvenance, type LtfSelection } from "../../market/ltfProfile.ts";
import { timeframeSeconds } from "../../market/timeframes.ts";
import {
  backfillTicks,
  decideProfileBackfill,
  effectiveTickRange,
  profileRange,
  rangeHasTradedVolume,
  tickVolumeProfile,
  type ProfileBar,
  type TickProfileSnapshot,
} from "../../market/tickVolume.ts";
import { calculateVolumeProfile, profileCalculationKey, profileValueAreaFor } from "../../lib/chart-plugins/drawing-tools/volume-profile.ts";
import type { DrawingToolsManager } from "../../lib/chart-plugins/drawing-tools/manager.ts";
import { isDrawingVisibleOn } from "../../lib/chart-plugins/drawing-tools/visibility.ts";
import type { Candle } from "../../services/schemas.ts";
import type { DrawingLine } from "./constants";

/**
 * On-demand tick backfill for volume profiles (GitHub issue #20).
 *
 * NOTE (30 Nov 2026): Deriv was disconnected at Prtha's order, so there
 * is no tick source any more. Relay candles carry real traded volume,
 * so ranges with volume refine from finer relay bars (LTF path) and
 * never reach the tick path. For a volumeless range the tick fetch now
 * throws "no tick history" from the composite, which the job runner
 * below catches into an honest error state — never a crash, never
 * invented volume. The Deriv mapping (`toDerivSymbol`) is still used
 * only to decide whether a tick fetch could ever apply.
 *
 * Fires ONLY when a fixed-range / anchored profile drawing is created,
 * dragged, has its range/settings changed, or a persisted profile is
 * loaded — AND the bars in its range carry no traded volume. Never on
 * chart load, interval change, symbol change, or a watchlist tick when
 * no profile is active. When the active provider already supplies real
 * volume (e.g. Bybit crypto) no tick is ever fetched.
 *
 * One AbortController per drawing id + range: a drag aborts the
 * in-flight request for that drawing and refetches debounced on
 * pointer-up / settle (~200 ms), never per mousemove — during a drag the
 * stale profile stays visible with an "updating…" state. A
 * provider/instrument/timeframe switch clears the snapshots, so ticks
 * are never reused across instruments.
 *
 * Tick volume is a count of observed Deriv quote ticks — not traded
 * volume. It is never written into `Candle.volume` or the volume
 * histogram; it lives only in the tick-cache entry and the renderer's
 * per-drawing snapshot.
 */

// Settle after a drag / settings change before refetching.
const SETTLE_MS = 200;

export interface ProfileTickBackfillInput {
  drawings: DrawingLine[];
  candles: Candle[];
  selectedSymbol: string;
  timeframe: string;
  tickSize?: number;
  managerRef: RefObject<DrawingToolsManager | null>;
  /** Changes when the chart recreates its drawing manager. */
  chartEpoch?: number;
  /** Active provider serving `selectedSymbol`; part of the invalidation key. */
  activeProvider: string | null;
  /** Inclusive last usable second while replaying (barEndSec of the cursor bar − 1); null when not replaying. */
  replayEnd?: number | null;
}

function barTimeSec(c: Candle): number {
  const raw =
    typeof c.time === "number" && c.time > 0
      ? c.time
      : typeof c.timestamp === "number" && c.timestamp > 0
        ? c.timestamp
        : typeof c.timestamp === "string"
          ? Date.parse(c.timestamp)
          : NaN;
  if (!Number.isFinite(raw) || raw <= 0) return NaN;
  // Epoch seconds or milliseconds, like candleTimeSec in ChartPanel.
  return Math.floor(raw > 1e11 ? raw / 1000 : raw);
}

/** Normalize merged history before deriving the profile's bar coverage.
 * Older-page overlap must not double-count a candle or distort the grid.
 * Newer observations for the same time take precedence. */
type VolumeProfileBar = ProfileBar & { volume?: number };

function normalizedProfileBars(candles: Candle[]): VolumeProfileBar[] {
  const unique = new Map<number, VolumeProfileBar>();
  for (const c of candles) {
    const time = barTimeSec(c);
    const open = Number(c.open), high = Number(c.high), low = Number(c.low), close = Number(c.close);
    if (!Number.isFinite(time) || time <= 0 || ![open, high, low, close].every(Number.isFinite) ||
        high < Math.max(open, close) || low > Math.min(open, close)) continue;
    unique.set(time, { time, open, high, low, close, volume: typeof c.volume === "number" && Number.isFinite(c.volume) && c.volume >= 0 ? c.volume : undefined });
  }
  return [...unique.values()].sort((a,b) => a.time - b.time);
}

type ActiveJob = Job & { key: [string, string, number, number]; grid?: { bars: readonly ProfileBar[]; timeframe: string }; /** Provider id that served this job's ticks (Deriv), for the live-tick path's provenance. */ tickProvider?: string };

export function useProfileTickBackfill(input: ProfileTickBackfillInput): void {
  const { drawings, candles, selectedSymbol, timeframe, tickSize, managerRef, activeProvider, replayEnd, chartEpoch } = input;
  // Live quotes replace the current candle many times per second. Do not
  // restart a historical request on every price movement or cosmetic edit.
  const latestInputs = useRef({ drawings, candles });
  useLayoutEffect(() => { latestInputs.current = { drawings, candles }; }, [drawings, candles]);
  const profilesKey = JSON.stringify(drawings.filter(d => d.type === "frvp" || d.type === "avp").map(d => [d.id, d.type, d.hidden, isDrawingVisibleOn(d, timeframe), d.time, d.time2, d.points?.map(p => p.time), d.profileExtendRight, d.profileRows, d.profileValueArea, d.profileRowLayout, d.profileRowSize]));
  const volumeCount = candles.reduce((count, bar) => count + (typeof bar.volume === "number" && Number.isFinite(bar.volume) && bar.volume >= 0 ? 1 : 0), 0);
  const coverageKey = JSON.stringify([candles.length, candles[0] ? barTimeSec(candles[0]) : null, candles.at(-1) ? barTimeSec(candles.at(-1)!) : null, volumeCount]);
  const [refreshEpoch, setRefreshEpoch] = useState(0);
  const refreshLive = replayEnd == null && volumeCount > 0 && drawings.some(d => !d.hidden && isDrawingVisibleOn(d, timeframe) && (d.type === "avp" || (d.type === "frvp" && d.profileExtendRight)));
  useEffect(() => {
    if (!refreshLive) return;
    const timer = window.setInterval(() => setRefreshEpoch(n => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, [refreshLive]);
  const snapshotsRef = useRef(new Map<string, TickProfileSnapshot>());
  const prevViewRef = useRef("");
  /** Last backfill job per drawing id, for the incremental live-tick path. */
  const jobsRef = useRef(new Map<string, ActiveJob>());
  const setSnap = useCallback((id: string, snap: TickProfileSnapshot | null): void => {
    if (snap === null) snapshotsRef.current.delete(id);
    else snapshotsRef.current.set(id, snap);
    managerRef.current?.setTickProfile(id, snap);
  }, [managerRef]);

  /** LTF snapshots per profile drawing (profile-depth P2). */
  const ltfSnapsRef = useRef(new Map<string, LtfProfileSnapshot>());
  const setLtf = useCallback((id: string, snap: LtfProfileSnapshot | null): void => {
    if (snap === null) ltfSnapsRef.current.delete(id);
    else ltfSnapsRef.current.set(id, snap);
    managerRef.current?.setLtfProfile(id, snap);
  }, [managerRef]);

  useLayoutEffect(() => {
    const manager = managerRef.current;
    // A provider/instrument/timeframe switch invalidates every snapshot:
    // ticks must never be reused across providers, instruments or timeframes.
    const view = `${activeProvider ?? "?"}:${selectedSymbol}:${timeframe}:${chartEpoch ?? 0}`;
    if (prevViewRef.current !== "" && prevViewRef.current !== view) {
      snapshotsRef.current.clear();
      jobsRef.current.clear();
      manager?.clearTickProfiles();
      profileTickCache.clear();
      ltfSnapsRef.current.clear();
      manager?.clearLtfProfiles();
    }
    prevViewRef.current = view;
    if (replayEnd != null) {
      for (const [id, snapshot] of snapshotsRef.current) {
        if (snapshot.provenance && snapshot.provenance.rangeEnd > replayEnd) {
          snapshotsRef.current.delete(id);
          manager?.setTickProfile(id, null);
        }
      }
      for (const [id, snapshot] of ltfSnapsRef.current) {
        if (snapshot.provenance && snapshot.provenance.rangeEnd > replayEnd) {
          ltfSnapsRef.current.delete(id);
          manager?.setLtfProfile(id, null);
        }
      }
    }
  }, [activeProvider, selectedSymbol, timeframe, replayEnd, managerRef, chartEpoch]);

  useEffect(() => {
    const manager = managerRef.current;
    const { drawings, candles } = latestInputs.current;

    const profiles = drawings.filter(
      (d) =>
        (d.type === "frvp" || d.type === "avp") &&
        !d.hidden &&
        isDrawingVisibleOn(d, timeframe),
    );
    // Drop snapshots only for drawings that no longer exist or are no
    // longer profiles — NOT for hidden or timeframe-invisible ones.
    // Hiding a profile (legend eye) used to delete its LTF snapshot, so
    // showing it again flashed the coarser chart-bar profile until the
    // refetch finished; the primitive keeps `_ltfProfiles` across
    // setDrawings, so retaining the snapshot here means show paints the
    // LTF profile immediately, with no fallback frame.
    const existingProfileIds = new Set(
      drawings.filter((d) => d.type === "frvp" || d.type === "avp").map((d) => d.id),
    );
    for (const id of [...snapshotsRef.current.keys()]) {
      if (!existingProfileIds.has(id)) setSnap(id, null);
    }
    for (const id of [...ltfSnapsRef.current.keys()]) {
      if (!existingProfileIds.has(id)) setLtf(id, null);
    }
    if (!hasAdapter() || !manager || profiles.length === 0) {
      jobsRef.current.clear();
      return;
    }

    const bars = normalizedProfileBars(candles);
    const lastBarTime = bars.length ? bars[bars.length - 1]!.time : null;

    const md = getAdapter().marketData as Partial<LiveMarketData>;
    const fetchTicksFn =
      typeof md.fetchTicks === "function" ? md.fetchTicks.bind(md) : undefined;
    const fetchCandlesFn =
      typeof md.getCandles === "function" ? md.getCandles.bind(md) : undefined;
    const derivSymbol = toDerivSymbol(selectedSymbol);

    // Lower-timeframe bars for a profile range (profile-depth P2): a
    // bounded window fetch, clamped to the replay cursor like the tick
    // path. Windowed loads go to the composite's side-loads, never the
    // chart's primary slot, so an LTF fetch never aborts the chart load.
    const fetchLtf = (
      job: { symbol: string; start: number; end: number; selection: LtfSelection },
      signal: AbortSignal,
    ): Promise<Candle[]> =>
      fetchCandlesFn!({
        symbol: job.symbol,
        timeframe: job.selection.timeframe,
        fromMs: job.start * 1000,
        toMs: (job.end + 1) * 1000,
        limit: 5000,
        signal,
      });
    const ltfProvenance = (job: LtfJob, barCount: number, verification?: LtfCompleteness): LtfProvenance => ({
      source: "ltf-candles",
      calculationKey: job.calculationKey,
      provider: activeProvider ?? "deriv",
      symbol: job.symbol,
      granularitySec: job.selection.granularitySec,
      timeframe: job.selection.timeframe,
      chartTimeframe: timeframe,
      rangeStart: job.start,
      rangeEnd: job.end,
      barCount,
      estimatedBars: job.selection.estimatedBars,
      capped: job.selection.capped,
      fetchedAt: Date.now(),
      // Verified against the chart's own bars (see verifyLtfCompleteness):
      // complete only when the fetched series was actually checked and no
      // bar is provably missing. Unverifiable paths (empty fetch, thrown
      // fetch) report complete: false with no missing count — the
      // renderer only ever prints the partial line when missingBars > 0,
      // so no "unverified" qualifier can leak into the tooltip.
      complete: verification?.complete ?? false,
      missingBars: verification?.missingBars ?? 0,
    });

    const jobs: Job[] = [];
    const ltfJobs: LtfJob[] = [];
    for (const d of profiles) {
      const range = profileRange(d, lastBarTime);
      if (!range) {
        setSnap(d.id, null);
        setLtf(d.id, null);
        continue;
      }
      const rangeBars = effectiveTickRange(range, bars, timeframe);
      if (rangeBars.rangeBars.length === 0) {
        setSnap(d.id, null);
        setLtf(d.id, null);
        continue;
      }
      // Replay clamp: nothing after the cursor is fetched, counted or kept.
      const clampedEnd = replayEnd != null ? Math.min(rangeBars.end, replayEnd) : rangeBars.end;
      if (replayEnd != null && rangeBars.start > replayEnd) {
        // Whole profile is beyond the cursor: show nothing, not the stale profile.
        setSnap(d.id, null);
        setLtf(d.id, null);
        continue;
      }
      // Lower-timeframe selection (profile-depth P2): finer bars for the
      // same range, from the ladder — shared by both paths below. A 1s
      // selection never attempts a candle fetch: 1s candles are
      // unfetchable through this stack (timeframeSeconds("1s") is 0),
      // and the tick path already counts ticks at per-second resolution.
      const ltfSelection = selectLtfGranularity({
        tool: d.type as "frvp" | "avp",
        rangeStartSec: rangeBars.start,
        rangeEndSec: clampedEnd,
        chartIntervalSec: timeframeSeconds(timeframe),
      });
      const ltfKey =
        ltfSelection != null && ltfSelection.granularitySec > 1
          ? JSON.stringify([activeProvider, selectedSymbol, rangeBars.start, clampedEnd, ltfSelection.granularitySec, d.profileRows, d.profileValueArea, d.profileRowLayout, d.profileRowSize, tickSize])
          : null;
      // A stale LTF snapshot belongs to the previous range only when LTF
      // no longer applies at all (selection null): clear it then, so the
      // chart-bar profile shows. When the range merely moved on — a new
      // bar for an anchored profile, a drag, a settings change — the
      // previous snapshot stays visible while the refetch runs (the tick
      // path's rule), instead of flashing the coarser chart-bar profile
      // for a fetch: the owner's AVP top row flipped 329×292 (1m) to
      // 647×647 (15m fallback) on exactly that clear.
      if (ltfKey == null) {
        setLtf(d.id, null);
      }
      if (rangeHasTradedVolume(rangeBars.rangeBars)) {
        // Traded range: refine the profile from finer bars. No tick
        // fetch ever runs for a range that already carries traded volume.
        setSnap(d.id, null);
        if (ltfKey != null && ltfSelection != null && fetchCandlesFn !== undefined) {
          ltfJobs.push({
            id: d.id,
            calculationKey: profileCalculationKey(d, tickSize),
            symbol: selectedSymbol,
            start: rangeBars.start,
            end: clampedEnd,
            selection: ltfSelection,
            rows: d.profileRows,
            valueArea: profileValueAreaFor(d),
            rowLayout: d.profileRowLayout,
            rowSize: d.profileRowSize,
          });
        }
        continue;
      }
      // Tick path: only Deriv quote ticks can fill a volumeless range.
      if (derivSymbol === null) {
        setSnap(d.id, null);
        continue;
      }
      const decision = decideProfileBackfill({
        canFetchTicks: fetchTicksFn !== undefined,
        rangeBarsHaveVolume: rangeHasTradedVolume(rangeBars.rangeBars),
      });
      if (!decision.fetch) {
        setSnap(d.id, null);
        continue;
      }
      // Recompute the effective range on the clamped end so the job's
      // bars, start and end all agree on one code path.
      const clamped = clampedEnd !== rangeBars.end ? effectiveTickRange({ start: rangeBars.start, end: clampedEnd }, bars, timeframe) : rangeBars;
      if (clamped.rangeBars.length === 0) {
        setSnap(d.id, null);
        continue;
      }
      jobs.push({
        id: d.id,
        calculationKey: profileCalculationKey(d, tickSize),
        derivSymbol,
        start: clamped.start,
        end: Math.min(clamped.end, clampedEnd),
        drawnRange: range,
        rangeBars: clamped.rangeBars,
        rows: d.profileRows,
        valueArea: profileValueAreaFor(d),
        rowLayout: d.profileRowLayout,
        rowSize: d.profileRowSize,
        ltf:
          ltfKey != null && ltfSelection != null
            ? { selection: ltfSelection, start: rangeBars.start, end: clampedEnd }
            : null,
      });
    }
    if (jobs.length === 0 && ltfJobs.length === 0) {
      jobsRef.current.clear();
      return;
    }
    for (const job of jobs) {
      const previous = jobsRef.current.get(job.id);
      // Do not display old price bins at a new anchor or time range.
      if (previous && (previous.start !== job.start || previous.end !== job.end || previous.calculationKey !== job.calculationKey)) setSnap(job.id, null);
      jobsRef.current.set(job.id, {
        ...job,
        key: [activeProvider ?? "deriv", job.derivSymbol, job.start, job.end],
      });
    }
    for (const id of [...jobsRef.current.keys()]) {
      if (!jobs.some((j) => j.id === id)) jobsRef.current.delete(id);
    }

    const controllers = new Map<string, AbortController>();
    const timer = window.setTimeout(() => {
      // LTF traded jobs: finer bars for a range that already carries
      // traded volume. The fetch is bounded by the range itself and
      // clamped to the replay cursor, like the tick path. A failed or
      // empty fetch leaves the chart-bar profile in place with an honest
      // label — never invented volume.
      for (const ltfJob of ltfJobs) {
        const controller = new AbortController();
        controllers.set(`ltf:${ltfJob.id}`, controller);
        void (async () => {
          try {
            const fetched = await fetchLtf(ltfJob, controller.signal);
            if (controller.signal.aborted) return;
            const gridBars = normalizedProfileBars(fetched).filter(b => b.time >= ltfJob.start && b.time <= ltfJob.end);
            if (gridBars.length === 0) {
              // A failed/empty refetch keeps the last good snapshot (see
              // ltfErrorSnapshot) instead of dropping to chart bars.
              setLtf(ltfJob.id, ltfErrorSnapshot(ltfSnapsRef.current.get(ltfJob.id) ?? null, ltfProvenance(ltfJob, 0), "no lower-timeframe bars returned"));
              return;
            }
            // Verify the fetched series against the chart's own bars before
            // it is ever labelled: a gap the chart feed also lacks is a
            // session break, not missing history (see ltfProfile).
            const verification = verifyLtfCompleteness({
              ltfBars: gridBars,
              chartBars: bars,
              chartTimeframe: timeframe,
              granularitySec: ltfJob.selection.granularitySec,
              rangeStart: ltfJob.start,
              rangeEnd: ltfJob.end,
            });
            // An unknown tick size degrades to equal slices (tickAlignedRows
            // returns null for NaN) — never a fabricated 0.01 grid, which
            // collapsed five-decimal forex profiles to a single row.
            const result = calculateVolumeProfile(gridBars, ltfJob.rows, ltfJob.valueArea, tickSize ?? NaN, {
              rowLayout: ltfJob.rowLayout,
              rowSize: ltfJob.rowSize,
            });
            if (result.kind !== "profile") {
              setLtf(ltfJob.id, ltfErrorSnapshot(ltfSnapsRef.current.get(ltfJob.id) ?? null, ltfProvenance(ltfJob, gridBars.length, verification), "lower-timeframe bars carry no volume"));
              return;
            }
            // A thinner re-fetch never displaces a fuller snapshot for
            // the same-or-wider window (see resolveLtfFetchSnapshot).
            setLtf(ltfJob.id, resolveLtfFetchSnapshot(ltfSnapsRef.current.get(ltfJob.id) ?? null, result, ltfProvenance(ltfJob, gridBars.length, verification)));
          } catch (err) {
            if (isAbortError(err) || controller.signal.aborted) return;
            setLtf(ltfJob.id, ltfErrorSnapshot(ltfSnapsRef.current.get(ltfJob.id) ?? null, ltfProvenance(ltfJob, 0), (err as Error)?.message ?? "lower-timeframe fetch failed"));
          }
        })();
      }
      for (const job of jobs) {
        const controller = new AbortController();
        controllers.set(job.id, controller);
        const previous = snapshotsRef.current.get(job.id) ?? null;
        // Stale profile stays visible while the refetch runs.
        setSnap(job.id, {
          status: "loading",
          calculationKey: previous?.calculationKey ?? job.calculationKey,
          profile: previous?.profile ?? null,
          provenance: previous?.provenance ?? null,
        });
        void (async () => {
          try {
            // LTF grid for the tick computation, fetched in parallel with
            // the ticks: finer bars give the tick counts a finer per-bar
            // grid (and the coverage report the LTF bar count). A failed
            // LTF fetch falls back to the chart grid — the tick fetch
            // still runs.
            const ltfGridPromise =
              job.ltf != null && fetchCandlesFn !== undefined
                ? fetchLtf({ symbol: selectedSymbol, ...job.ltf }, controller.signal)
                    .then(rows => normalizedProfileBars(rows).filter(b => b.time >= job.start && b.time <= job.end))
                    .catch(() => null)
                : Promise.resolve(null);
            const backfill = await profileTickCache.read(
              [activeProvider ?? "deriv", job.derivSymbol, job.start, job.end],
              (signal) =>
                backfillTicks(
                  (req, pageSignal) => fetchTicksFn!(selectedSymbol, req, pageSignal),
                  {
                    symbol: job.derivSymbol, start: job.start, end: job.end, signal,
                    // Paint after the first page: on a slow feed the
                    // profile appears in seconds and densifies per page,
                    // instead of a "Loading…" box for the whole 25-page
                    // walk. The renderer draws a loading-status snapshot
                    // that carries a profile, with an "updating…" line.
                    onProgress: (partial) => {
                      const current = jobsRef.current.get(job.id);
                      if (controller.signal.aborted || !current || current.start !== job.start || current.end !== job.end || current.calculationKey !== job.calculationKey) return;
                      const { profile, provenance } = tickVolumeProfile({
                        ticks: partial.ticks,
                        bars: job.rangeBars,
                        timeframe,
                        rows: job.rows,
                        valueArea: job.valueArea,
                        rowLayout: job.rowLayout,
                        rowSize: job.rowSize,
                        tickSize,
                        derivSymbol: job.derivSymbol,
                        provider: partial.tickProvider ?? "deriv",
                        rangeStart: job.start,
                        rangeEnd: job.end,
                        drawnRange: job.drawnRange,
                        cutoff: replayEnd ?? undefined,
                        requestsUsed: partial.requestsUsed,
                        truncated: partial.truncated,
                        uncertainBoundarySeconds: partial.uncertainBoundarySeconds,
                        fetchedAt: Date.now(),
                      });
                      setSnap(job.id, { status: "loading", calculationKey: job.calculationKey, profile, provenance });
                    },
                  },
                ),
              controller.signal,
            );
            if (controller.signal.aborted) return;
            // The LTF grid is a refinement, not a gate: on a degraded
            // feed the candle fetch can take minutes, and the profile
            // must not wait for it — the chart grid already paints.
            const ltfGrid = await Promise.race([
              ltfGridPromise,
              new Promise<null>((resolve) => {
                setTimeout(() => resolve(null), 10_000);
              }),
            ]);
            // Cancellation can occur while awaiting the separate LTF grid,
            // even after the tick request itself already completed.
            if (controller.signal.aborted) return;
            const gridBars = ltfGrid != null && ltfGrid.length > 0 ? ltfGrid : job.rangeBars;
            const gridTimeframe =
              ltfGrid != null && ltfGrid.length > 0 && job.ltf != null ? job.ltf.selection.timeframe : timeframe;
            const { profile, provenance } = tickVolumeProfile({
              ticks: backfill.ticks,
              bars: gridBars,
              timeframe: gridTimeframe,
              rows: job.rows,
              valueArea: job.valueArea,
              rowLayout: job.rowLayout,
              rowSize: job.rowSize,
              tickSize,
              derivSymbol: job.derivSymbol,
              // Provenance names the tick source, not the candle provider:
              // the ticks come from Deriv even on a failover chart whose
              // candles were served by another provider.
              provider: backfill.tickProvider ?? "deriv",
              rangeStart: job.start,
              rangeEnd: job.end,
              drawnRange: job.drawnRange,
              cutoff: replayEnd ?? undefined,
              requestsUsed: backfill.requestsUsed,
              truncated: backfill.truncated,
              uncertainBoundarySeconds: backfill.uncertainBoundarySeconds,
              fetchedAt: Date.now(),
            });
            const current = jobsRef.current.get(job.id);
            if (current) jobsRef.current.set(job.id, { ...current, grid: { bars: gridBars, timeframe: gridTimeframe }, tickProvider: backfill.tickProvider });
            setSnap(job.id, { status: "ready", calculationKey: job.calculationKey, profile, provenance });
          } catch (err) {
            // An abort means a newer range already superseded this fetch.
            if (isAbortError(err) || controller.signal.aborted) return;
            const prev = snapshotsRef.current.get(job.id) ?? null;
            // After a rewind, the previous profile may extend past the new
            // cursor: never keep it as "showing last fetch".
            const keepPrev =
              prev != null && !(replayEnd != null && prev.provenance != null && prev.provenance.rangeEnd > replayEnd);
            setSnap(job.id, {
              status: "error",
              calculationKey: keepPrev ? prev?.calculationKey : job.calculationKey,
              profile: keepPrev ? prev?.profile ?? null : null,
              provenance: keepPrev ? prev?.provenance ?? null : null,
              error: (err as Error)?.message ?? "tick backfill failed",
            });
          }
        })();
      }
    }, SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      for (const controller of controllers.values()) controller.abort();
    };
  }, [profilesKey, coverageKey, refreshEpoch, chartEpoch, selectedSymbol, timeframe, tickSize, managerRef, activeProvider, replayEnd, setSnap, setLtf]);

  // P4 — incremental AVP live updates: a live Deriv quote tick inside a
  // tick-mode profile's range is appended to the cached page and the
  // profile is recomputed from the cached ticks (rows only, no refetch).
  // A new bar moves the range end, so the main effect still refetches
  // then. Deriv live ticks carry a single quote price (bid === ask), so
  // the appended price is exactly that quote — no mid approximation.
  // Live-Deriv verification is impossible from this VM; see the report.
  useEffect(() => {
    if (!hasAdapter() || activeProvider !== "deriv" || replayEnd != null) return;
    const unsubscribe = getAdapter().marketData.subscribe((event) => {
      if (event.type !== "tick" || event.symbol !== selectedSymbol || (event.source != null && event.source !== "deriv") || event.timestamp == null) return;
      const price = event.bid;
      const time = Math.floor(event.timestamp / 1000);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(time)) return;
      const appended = new Map<string, ReturnType<typeof profileTickCache.appendTicks>>();
      for (const [id, job] of jobsRef.current) {
        if (time < job.start || time > job.end) continue;
        const snap = snapshotsRef.current.get(id);
        if (!snap || snap.status !== "ready" || !snap.profile) continue;
        const cacheKey = JSON.stringify(job.key);
        if (!appended.has(cacheKey)) appended.set(cacheKey, profileTickCache.appendTicks(job.key, [{ time, price }]));
        const merged = appended.get(cacheKey);
        if (!merged) continue;
        const { profile, provenance } = tickVolumeProfile({
          ticks: merged.ticks,
          bars: job.grid?.bars ?? job.rangeBars,
          timeframe: job.grid?.timeframe ?? timeframe,
          rows: job.rows,
          valueArea: job.valueArea,
          rowLayout: job.rowLayout,
          rowSize: job.rowSize,
          tickSize,
          derivSymbol: job.derivSymbol,
          // Live ticks are Deriv quotes (the subscription filters on
          // source "deriv"); the provenance names that source, never the
          // candle provider.
          provider: job.tickProvider ?? "deriv",
          rangeStart: job.start,
          rangeEnd: job.end,
          drawnRange: job.drawnRange,
          cutoff: replayEnd ?? undefined,
          requestsUsed: merged.requestsUsed,
          truncated: merged.truncated,
          uncertainBoundarySeconds: merged.uncertainBoundarySeconds,
          fetchedAt: Date.now(),
        });
        setSnap(id, { status: "ready", calculationKey: job.calculationKey, profile, provenance });
      }
    });
    return unsubscribe;
  }, [selectedSymbol, activeProvider, replayEnd, timeframe, tickSize, setSnap]);
}

interface Job {
  id: string;
  calculationKey: string;
  derivSymbol: string;
  start: number;
  end: number;
  drawnRange: { start: number; end: number };
  rangeBars: readonly ProfileBar[];
  rows: number | undefined;
  valueArea: number | undefined;
  rowLayout: "rows" | "ticksPerRow" | undefined;
  rowSize: number | undefined;
  /** The LTF grid for the tick computation, when one was selected (P2). */
  ltf: { selection: LtfSelection; start: number; end: number } | null;
}

interface LtfJob {
  id: string;
  calculationKey: string;
  symbol: string;
  start: number;
  end: number;
  selection: LtfSelection;
  rows: number | undefined;
  valueArea: number | undefined;
  rowLayout: "rows" | "ticksPerRow" | undefined;
  rowSize: number | undefined;
}
