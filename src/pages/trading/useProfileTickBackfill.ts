import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { getAdapter, hasAdapter } from "../../adapter/registry.ts";
import type { LiveMarketData } from "../../market/composite.ts";
import { isAbortError } from "../../market/abort.ts";
import { toDerivSymbol } from "../../market/feeds/deriv.ts";
import { profileTickCache } from "../../market/tickCache.ts";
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
import type { DrawingToolsManager } from "../../lib/chart-plugins/drawing-tools/manager.ts";
import { isDrawingVisibleOn } from "../../lib/chart-plugins/drawing-tools/visibility.ts";
import type { Candle } from "../../services/schemas.ts";
import type { DrawingLine } from "./constants";

/**
 * On-demand Deriv tick backfill for volume profiles (GitHub issue #20).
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

export function useProfileTickBackfill(input: ProfileTickBackfillInput): void {
  const { drawings, candles, selectedSymbol, timeframe, tickSize, managerRef, activeProvider, replayEnd } = input;
  const snapshotsRef = useRef(new Map<string, TickProfileSnapshot>());
  const prevViewRef = useRef("");

  useLayoutEffect(() => {
    const manager = managerRef.current;
    // A provider/instrument/timeframe switch invalidates every snapshot:
    // ticks must never be reused across providers, instruments or timeframes.
    const view = `${activeProvider ?? "?"}:${selectedSymbol}:${timeframe}`;
    if (prevViewRef.current !== "" && prevViewRef.current !== view) {
      snapshotsRef.current.clear();
      manager?.clearTickProfiles();
      profileTickCache.clear();
    }
    prevViewRef.current = view;
    if (replayEnd != null) {
      for (const [id, snapshot] of snapshotsRef.current) {
        if (snapshot.provenance && snapshot.provenance.rangeEnd > replayEnd) {
          snapshotsRef.current.delete(id);
          manager?.setTickProfile(id, null);
        }
      }
    }
  }, [activeProvider, selectedSymbol, timeframe, replayEnd, managerRef]);

  useEffect(() => {
    const manager = managerRef.current;
    const setSnap = (id: string, snap: TickProfileSnapshot | null): void => {
      if (snap === null) snapshotsRef.current.delete(id);
      else snapshotsRef.current.set(id, snap);
      manager?.setTickProfile(id, snap);
    };

    const profiles = drawings.filter(
      (d) =>
        (d.type === "frvp" || d.type === "avp") &&
        !d.hidden &&
        isDrawingVisibleOn(d, timeframe),
    );
    // Drop snapshots for drawings that are no longer profiles.
    const liveIds = new Set(profiles.map((d) => d.id));
    for (const id of [...snapshotsRef.current.keys()]) {
      if (!liveIds.has(id)) setSnap(id, null);
    }
    if (!hasAdapter() || !manager || profiles.length === 0) return;

    const bars = candles
      .map((c) => ({
        time: barTimeSec(c),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume:
          typeof c.volume === "number" && Number.isFinite(c.volume) && c.volume >= 0
            ? c.volume
            : undefined,
      }))
      .filter((b) => Number.isFinite(b.time) && b.time > 0)
      .sort((a, b) => a.time - b.time);
    const lastBarTime = bars.length ? bars[bars.length - 1]!.time : null;

    const md = getAdapter().marketData as Partial<LiveMarketData>;
    const fetchTicksFn =
      typeof md.fetchTicks === "function" ? md.fetchTicks.bind(md) : undefined;
    const derivSymbol = toDerivSymbol(selectedSymbol);

    interface Job {
      id: string;
      derivSymbol: string;
      start: number;
      end: number;
      drawnRange: { start: number; end: number };
      rangeBars: readonly ProfileBar[];
      rows: number | undefined;
      valueArea: number | undefined;
    }
    const jobs: Job[] = [];
    for (const d of profiles) {
      const range = profileRange(d, lastBarTime);
      if (!range || derivSymbol === null) {
        setSnap(d.id, null);
        continue;
      }
      const rangeBars = effectiveTickRange(range, bars, timeframe);
      if (rangeBars.rangeBars.length === 0) {
        setSnap(d.id, null);
        continue;
      }
      // Replay clamp: nothing after the cursor is fetched, counted or kept.
      const clampedEnd = replayEnd != null ? Math.min(rangeBars.end, replayEnd) : rangeBars.end;
      if (replayEnd != null && rangeBars.start > replayEnd) {
        // Whole profile is beyond the cursor: show nothing, not the stale profile.
        setSnap(d.id, null);
        continue;
      }
      const decision = decideProfileBackfill({
        activeProvider,
        canFetchTicks: fetchTicksFn !== undefined,
        rangeBarsHaveVolume: rangeHasTradedVolume(rangeBars.rangeBars),
      });
      if (!decision.fetch) {
        setSnap(d.id, null);
        continue;
      }
      // Recompute the effective range on the clamped end so the job's
      // bars, start and end all agree on one code path.
      const clamped = replayEnd != null ? effectiveTickRange({ start: range.start, end: clampedEnd }, bars, timeframe) : rangeBars;
      if (clamped.rangeBars.length === 0) {
        setSnap(d.id, null);
        continue;
      }
      jobs.push({
        id: d.id,
        derivSymbol,
        start: clamped.start,
        end: Math.min(clamped.end, clampedEnd),
        drawnRange: range,
        rangeBars: clamped.rangeBars,
        rows: d.profileRows,
        valueArea: d.profileValueArea,
      });
    }
    if (jobs.length === 0) return;

    const controllers = new Map<string, AbortController>();
    const timer = window.setTimeout(() => {
      for (const job of jobs) {
        const controller = new AbortController();
        controllers.set(job.id, controller);
        const previous = snapshotsRef.current.get(job.id) ?? null;
        // Stale profile stays visible while the refetch runs.
        setSnap(job.id, {
          status: "loading",
          profile: previous?.profile ?? null,
          provenance: previous?.provenance ?? null,
        });
        void (async () => {
          try {
            const backfill = await profileTickCache.read(
              [activeProvider ?? "deriv", job.derivSymbol, job.start, job.end],
              (signal) =>
                backfillTicks(
                  (req, pageSignal) => fetchTicksFn!(selectedSymbol, req, pageSignal),
                  { symbol: job.derivSymbol, start: job.start, end: job.end, signal },
                ),
              controller.signal,
            );
            if (controller.signal.aborted) return;
            const { profile, provenance } = tickVolumeProfile({
              ticks: backfill.ticks,
              bars: job.rangeBars,
              timeframe,
              rows: job.rows,
              valueArea: job.valueArea,
              tickSize,
              derivSymbol: job.derivSymbol,
              // The gate already ensures a fetch only runs when the active
              // provider is Deriv; "deriv" here is only the null-until-loads fallback.
              provider: activeProvider ?? "deriv",
              rangeStart: job.start,
              rangeEnd: job.end,
              drawnRange: job.drawnRange,
              cutoff: replayEnd ?? undefined,
              requestsUsed: backfill.requestsUsed,
              truncated: backfill.truncated,
              uncertainBoundarySeconds: backfill.uncertainBoundarySeconds,
              fetchedAt: Date.now(),
            });
            setSnap(job.id, { status: "ready", profile, provenance });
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
  }, [drawings, candles, selectedSymbol, timeframe, tickSize, managerRef, activeProvider, replayEnd]);
}
