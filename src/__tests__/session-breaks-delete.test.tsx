import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChartLegendRows, legendRowVisibility } from "../pages/trading/ChartPanel.tsx";
import {
  DEFAULT_CHART_PREFS,
  getChartPreferencesFromStorage,
  updateChartPreferences,
  useChartPreferences,
} from "../hooks/useChartPreferences.ts";
import { useAuthStore } from "../services/store.tsx";

/**
 * Session Breaks legend bugs (owner report, 4 Dec 2026, XAUUSD 15m):
 * 1. The trash on the "Session breaks" legend row did nothing.
 *    Root cause: a read/write storage-key mismatch. The signed-out local
 *    session's user id is "local-user", so updateChartPreferences wrote
 *    sessionBreaks:false to "trader_prefs:local-user" — but
 *    getChartPreferencesFromStorage() read through getEffectiveTraderPrefs()
 *    with no user, which resolved the unscoped "trader_prefs" key and
 *    returned the default (true). The write was persisted yet never read
 *    back, so the row stayed on screen and on reload — and the same
 *    mismatch built every update's baseline from the wrong blob, so a
 *    later unrelated write dropped the removal again.
 * 2. The "^" collapse arrow showed under a Session-breaks-only legend.
 *    Session breaks is a legend row, not an indicator, so the toggle
 *    (Vol / library indicators only) must not render for it.
 */

const LEGEND = { o: 1.3, h: 1.31, l: 1.29, c: 1.305, v: 1234, change: 0.4 };

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({ user: { id: "local-user" } as never });
});

afterEach(() => {
  localStorage.clear();
  useAuthStore.setState({ user: null });
});

function readBlob(): Record<string, string> {
  return JSON.parse(localStorage.getItem("trader_prefs:local-user") ?? "{}") as Record<string, string>;
}

describe("Session Breaks delete: the removal persists", () => {
  it("writes sessionBreaks:false to the blob the reader uses, and reads it back false", () => {
    updateChartPreferences({ sessionBreaks: false });
    expect(readBlob().sessionBreaks).toBe("false");
    expect(getChartPreferencesFromStorage().sessionBreaks).toBe(false);
  });

  it("a later unrelated write does not resurrect Session Breaks", () => {
    updateChartPreferences({ sessionBreaks: false });
    updateChartPreferences({ showVolume: true });
    expect(readBlob().sessionBreaks).toBe("false");
    expect(getChartPreferencesFromStorage().sessionBreaks).toBe(false);
    expect(getChartPreferencesFromStorage().showVolume).toBe(true);
  });

  it("clicking the legend trash removes the row and the pref stays false", () => {
    function LegendWithLivePrefs() {
      const prefs = useChartPreferences();
      return (
        <ChartLegendRows
          chartPrefs={prefs}
          legend={LEGEND}
          volumeHidden={false}
          sessionBreaksHidden={false}
          indicators={[]}
          onUpdateIndicator={vi.fn()}
          onRemoveIndicator={vi.fn()}
          setVolumeHidden={vi.fn()}
          setSessionBreaksHidden={vi.fn()}
          setIndicatorEditor={vi.fn()}
          setSettingsInitialSection={vi.fn()}
          setShowChartSettings={vi.fn()}
        />
      );
    }
    const { unmount } = render(<LegendWithLivePrefs />);
    expect(screen.getByText("Session breaks")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Remove Session breaks"));
    expect(getChartPreferencesFromStorage().sessionBreaks).toBe(false);
    expect(screen.queryByText("Session breaks")).toBeNull();
    unmount();
  });
});

describe("legendRowVisibility: Session breaks is a row, not an indicator", () => {
  it("Session Breaks alone: rows yes, toggle no", () => {
    expect(
      legendRowVisibility({ ...DEFAULT_CHART_PREFS, showVolume: false, sessionBreaks: true }, []),
    ).toEqual({ hasLegendRows: true, hasIndicatorRows: false });
  });

  it("Volume: rows yes, toggle yes", () => {
    expect(
      legendRowVisibility({ ...DEFAULT_CHART_PREFS, showVolume: true, sessionBreaks: false }, []),
    ).toEqual({ hasLegendRows: true, hasIndicatorRows: true });
  });

  it("nothing: rows no, toggle no", () => {
    expect(
      legendRowVisibility({ ...DEFAULT_CHART_PREFS, showVolume: false, sessionBreaks: false }, []),
    ).toEqual({ hasLegendRows: false, hasIndicatorRows: false });
  });

  it("library indicator (SMA): rows yes, toggle yes", () => {
    expect(
      legendRowVisibility({ ...DEFAULT_CHART_PREFS, showVolume: false, sessionBreaks: false }, [
        { type: "SMA", settings: {} },
      ]),
    ).toEqual({ hasLegendRows: true, hasIndicatorRows: true });
  });
});
