/**
 * Cloud sync for ALL user settings (feat/cloud-sync-all-settings).
 *
 * Every user-facing setting rides the existing `chart_preferences` row
 * (one JSON blob per owner) — no schema change, no new tables.
 *
 * These tests cover, per setting:
 *  - a change lands in the synced prefs blob (the cloud store's local
 *    cache, which `useSupabasePrefsSync` uploads on its debounce);
 *  - a fresh client (cleared local state) restores the same value from a
 *    cloud row, including the detail-section toggles;
 *  - legacy per-device keys are adopted on sign-in only when neither the
 *    cloud row nor the local store has the key yet.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  DEFAULT_CHART_PREFS,
  getChartPreferencesFromStorage,
  legacyCloudSettingsPatch,
  updateChartPreferences,
} from "../hooks/useChartPreferences.ts";
import { useSupabasePrefsSync } from "../hooks/useSupabasePrefsSync.ts";
import {
  readSyncedPref,
  readSyncedPrefWithLegacy,
  syncedPrefsKey,
  writeSyncedPref,
} from "../lib/syncedPrefs.ts";
import { safeStorage } from "../lib/safe-storage.ts";
import { getTheme, setTheme } from "../hooks/useTheme.ts";
import {
  isBackupEnabled,
  resetBackupStateForTests,
  setBackupEnabled,
} from "../market/backupFailover.ts";
import { loadRecentSymbols, saveRecentSymbol } from "../market/feeds/recentSymbols.ts";
import { readDisplayPrefs, writeDisplayPrefs } from "../pages/chart/watchlistCatalog.ts";
import * as sync from "../services/supabase.ts";
import { resetRetryState } from "../services/supabase.ts";
import { installLocksMock } from "./locks-mock.ts";

const REF = "sgnnvnvejarygpzydaqk";

function fakeJwt(sub: string): string {
  const payload = btoa(JSON.stringify({ sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `header.${payload}.signature`;
}

function signIn(userId = "user-123") {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${REF}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "anon-key");
  localStorage.setItem(`sb-${REF}-auth-token`, JSON.stringify({ access_token: fakeJwt(userId) }));
}

afterEach(async () => {
  await new Promise((r) => setTimeout(r, 0));
  localStorage.clear();
  resetRetryState();
  resetBackupStateForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllTimers();
});

describe("synced prefs leaf store", () => {
  it("round-trips a key through the owner's scoped blob", () => {
    signIn();
    expect(syncedPrefsKey()).not.toBeNull();
    expect(writeSyncedPref("theme", "dark")).toBe(true);
    expect(readSyncedPref("theme")).toBe("dark");
    // The blob is the trader_prefs store the prefs hook already syncs.
    const blob = JSON.parse(localStorage.getItem(syncedPrefsKey()!) ?? "{}") as Record<string, string>;
    expect(blob.theme).toBe("dark");
  });

  it("is a no-op with no signed-in owner and keeps the legacy key", () => {
    localStorage.setItem("tv_theme", "dark");
    expect(syncedPrefsKey()).toBeNull();
    expect(writeSyncedPref("theme", "light")).toBe(false);
    expect(readSyncedPref("theme")).toBeUndefined();
    expect(readSyncedPrefWithLegacy("theme", "tv_theme")).toBe("dark");
  });

  it("never falls back to a legacy key for a signed-in owner", () => {
    signIn();
    localStorage.setItem("tv_theme", "dark");
    // No synced value yet: the legacy key belongs to whoever used this
    // browser before and must not leak into this owner's row.
    expect(readSyncedPrefWithLegacy("theme", "tv_theme")).toBeUndefined();
    expect(getChartPreferencesFromStorage().theme).toBe("");
  });
});

describe("cloud-synced settings in chart preferences", () => {
  it("parses the new settings from the blob and round-trips them", () => {
    updateChartPreferences({
      theme: "dark",
      backupServers: true,
      tradeSoundMuted: true,
      lastSymbol: "FX:GBPUSD",
      sidePage: "objtree",
      sideWidth: "300",
      bottomHeight: "200",
      workspaceMode: "overview",
      chartPanes: JSON.stringify({ layout: "four-grid", symbols: ["FX:EURUSD"], intervals: ["15m"], active: 0, sync: {} }),
      watchlistDisplay: JSON.stringify({ tableView: true, groupBy: "custom", columns: { last: true, change: true, changePct: true, volume: true, extendedHours: false }, showLogo: true, symbolMode: "name" }),
      indicatorFavorites: ["rsi", "macd"],
      recentColors: ["#ff0000"],
      customColors: ["#00ff00"],
      replaySpeed: "3",
      newsOverlay: JSON.stringify({ enabled: false }),
      recentSymbols: JSON.stringify([{ key: "FX:EURUSD", id: "FX:EURUSD" }]),
      terminalOneClick: true,
      activeAccountId: "acct-1",
      econCalendarLive: false,
      detailSections: { bidAsk: false, volume: true },
      iconsTab: "icons",
      recentEmojis: ["😀"],
      recentIcons: [61440],
    });
    const prefs = getChartPreferencesFromStorage();
    expect(prefs.theme).toBe("dark");
    expect(prefs.backupServers).toBe(true);
    expect(prefs.tradeSoundMuted).toBe(true);
    expect(prefs.lastSymbol).toBe("FX:GBPUSD");
    expect(prefs.sidePage).toBe("objtree");
    expect(prefs.sideWidth).toBe("300");
    expect(prefs.bottomHeight).toBe("200");
    expect(prefs.workspaceMode).toBe("overview");
    expect(JSON.parse(prefs.chartPanes).layout).toBe("four-grid");
    expect(JSON.parse(prefs.watchlistDisplay).tableView).toBe(true);
    expect(prefs.indicatorFavorites).toEqual(["rsi", "macd"]);
    expect(prefs.recentColors).toEqual(["#ff0000"]);
    expect(prefs.customColors).toEqual(["#00ff00"]);
    expect(prefs.replaySpeed).toBe("3");
    expect(JSON.parse(prefs.newsOverlay).enabled).toBe(false);
    expect(JSON.parse(prefs.recentSymbols)).toEqual([{ key: "FX:EURUSD", id: "FX:EURUSD" }]);
    expect(prefs.terminalOneClick).toBe(true);
    expect(prefs.activeAccountId).toBe("acct-1");
    expect(prefs.econCalendarLive).toBe(false);
    // Detail-section toggles travel in the same row.
    expect(prefs.detailSections).toMatchObject({ bidAsk: false, volume: true });
    // Icons picker tab + recents travel too.
    expect(prefs.iconsTab).toBe("icons");
    expect(prefs.recentEmojis).toEqual(["😀"]);
    expect(prefs.recentIcons).toEqual([61440]);
  });

  it("keeps the defaults when nothing was ever stored", () => {
    const prefs = getChartPreferencesFromStorage();
    expect(prefs).toMatchObject({
      theme: "",
      backupServers: false,
      tradeSoundMuted: false,
      lastSymbol: "",
      sidePage: "watchlist",
      sideWidth: "260",
      bottomHeight: "260",
      workspaceMode: "analysis",
      replaySpeed: "1",
      terminalOneClick: false,
      activeAccountId: "",
      econCalendarLive: true,
      detailSections: null,
      iconsTab: "emojis",
    });
    expect(prefs.indicatorFavorites).toEqual([]);
    expect(prefs.recentColors).toEqual([]);
    expect(prefs.customColors).toEqual([]);
    expect(prefs.recentEmojis).toEqual([]);
    expect(prefs.recentIcons).toEqual([]);
  });

  it("reads legacy per-device keys while signed out", () => {
    localStorage.setItem("tv_theme", "dark");
    localStorage.setItem("tvBackupServers", "1");
    localStorage.setItem("tv_watchlist_display_v1", JSON.stringify({ tableView: true }));
    const prefs = getChartPreferencesFromStorage();
    expect(prefs.theme).toBe("dark");
    expect(prefs.backupServers).toBe(true);
    expect(JSON.parse(prefs.watchlistDisplay).tableView).toBe(true);
  });
});

describe("legacy settings adoption on sign-in", () => {
  it("adopts legacy values only when the cloud row and local store lack them", () => {
    localStorage.setItem("tv_theme", "dark");
    localStorage.setItem("tvBackupServers", "1");
    localStorage.setItem("opencharts_indicator_favorites", JSON.stringify(["rsi"]));
    localStorage.setItem("tv_icons_tab", "icons");
    localStorage.setItem("tv_recent_emojis", JSON.stringify(["😀"]));
    localStorage.setItem("tv_recent_icons", JSON.stringify([61440]));
    expect(legacyCloudSettingsPatch({})).toMatchObject({
      theme: "dark",
      backupServers: true,
      indicatorFavorites: ["rsi"],
      iconsTab: "icons",
      recentEmojis: ["😀"],
      recentIcons: [61440],
    });
    // A cloud value wins over the legacy key.
    expect(legacyCloudSettingsPatch({ theme: "light" }).theme).toBeUndefined();
    expect(legacyCloudSettingsPatch({ theme: "light" }).backupServers).toBe(true);
    // A local value wins over the legacy key too.
    localStorage.setItem("trader_prefs", JSON.stringify({ theme: "light" }));
    expect(legacyCloudSettingsPatch({}).theme).toBeUndefined();
    expect(legacyCloudSettingsPatch({}).backupServers).toBe(true);
  });

  it("adopts the legacy layout bundle (mode + sizes) together", () => {
    localStorage.setItem(
      "nexus_workspace_layout_v1",
      JSON.stringify({ mode: "overview", sideWidth: 320, bottomHeight: 180 }),
    );
    expect(legacyCloudSettingsPatch({})).toMatchObject({
      workspaceMode: "overview",
      sideWidth: "320",
      bottomHeight: "180",
    });
  });
});

describe("fresh-client restore from the cloud row", () => {
  it("restores theme, backup toggle, layout and detail sections from a cloud row", async () => {
    installLocksMock();
    signIn();
    const remotePrefs = {
      ...DEFAULT_CHART_PREFS,
      theme: "dark",
      backupServers: true,
      workspaceMode: "focus",
      sideWidth: "320",
      lastSymbol: "FX:XAUUSD",
      detailSections: { bidAsk: false, volume: true, performance: false },
      watchlistDisplay: JSON.stringify({ tableView: true, groupBy: "custom", columns: { last: true }, showLogo: true, symbolMode: "name" }),
      indicatorFavorites: ["rsi"],
      recentSymbols: JSON.stringify([{ key: "FX:EURUSD", id: "FX:EURUSD" }]),
      iconsTab: "icons",
      recentEmojis: ["😀"],
    };
    const load = vi
      .spyOn(sync.supabasePrefs, "lookup")
      .mockResolvedValue({ prefs: remotePrefs, revision: 9, deleted_at: null });
    const hook = renderHook(() => useSupabasePrefsSync());
    try {
      await waitFor(() => expect(load).toHaveBeenCalled());
      await waitFor(() => expect(getChartPreferencesFromStorage().theme).toBe("dark"), { timeout: 5000 });
      const prefs = getChartPreferencesFromStorage();
      expect(prefs.backupServers).toBe(true);
      expect(prefs.workspaceMode).toBe("focus");
      expect(prefs.sideWidth).toBe("320");
      expect(prefs.lastSymbol).toBe("FX:XAUUSD");
      expect(prefs.detailSections).toMatchObject({ bidAsk: false, volume: true, performance: false });
      expect(JSON.parse(prefs.watchlistDisplay).tableView).toBe(true);
      expect(prefs.indicatorFavorites).toEqual(["rsi"]);
      expect(JSON.parse(prefs.recentSymbols)).toEqual([{ key: "FX:EURUSD", id: "FX:EURUSD" }]);
      expect(prefs.iconsTab).toBe("icons");
      expect(prefs.recentEmojis).toEqual(["😀"]);
    } finally {
      hook.unmount();
    }
  });

  it("uploads a changed setting to the cloud store (debounced prefs save)", async () => {
    installLocksMock();
    signIn();
    const load = vi
      .spyOn(sync.supabasePrefs, "lookup")
      .mockResolvedValue({ prefs: { ...DEFAULT_CHART_PREFS }, revision: 3, deleted_at: null });
    const send = vi.spyOn(sync, "queueAtomicMutationsSync").mockReturnValue(true);
    const hook = renderHook(() => useSupabasePrefsSync());
    try {
      await waitFor(() => expect(load).toHaveBeenCalled());
      await waitFor(() => expect(getChartPreferencesFromStorage().theme).toBe(""), { timeout: 5000 });
      act(() => updateChartPreferences({ theme: "dark", backupServers: true, detailSections: { bidAsk: false } }));
      await waitFor(
        () =>
          expect(send).toHaveBeenCalledWith(
            expect.any(String),
            [
              expect.objectContaining({
                table: "chart_preferences",
                expected_revision: 3,
                row: expect.objectContaining({
                  prefs: expect.objectContaining({ theme: "dark", backupServers: true, detailSections: { bidAsk: false } }),
                }),
              }),
            ],
          ),
        { timeout: 5000 },
      );
    } finally {
      hook.unmount();
    }
  });
});

describe("individual settings write through the synced store", () => {
  it("theme follows the synced value and applies a cloud restore", () => {
    signIn();
    setTheme("dark");
    expect(getTheme()).toBe("dark");
    expect(readSyncedPref("theme")).toBe("dark");
    // Simulate a restore arriving from the cloud on a fresh client.
    safeStorage.setJSON(syncedPrefsKey()!, { ...JSON.parse(localStorage.getItem(syncedPrefsKey()!) ?? "{}"), theme: "light" });
    window.dispatchEvent(new Event("chart-preferences-updated"));
    expect(getTheme()).toBe("light");
  });

  it("backup toggle follows the synced value", () => {
    signIn();
    expect(isBackupEnabled()).toBe(false);
    setBackupEnabled(true);
    expect(isBackupEnabled()).toBe(true);
    expect(readSyncedPref("backupServers")).toBe("true");
    safeStorage.setJSON(syncedPrefsKey()!, { ...JSON.parse(localStorage.getItem(syncedPrefsKey()!) ?? "{}"), backupServers: "false" });
    window.dispatchEvent(new Event("chart-preferences-updated"));
    expect(isBackupEnabled()).toBe(false);
  });

  it("recent symbols and watchlist display prefs write through the synced store", () => {
    signIn();
    expect(loadRecentSymbols()).toEqual([]);
    saveRecentSymbol("FX:EURUSD", "FX:EURUSD");
    expect(loadRecentSymbols()).toEqual([{ key: "FX:EURUSD", id: "FX:EURUSD" }]);
    expect(JSON.parse(readSyncedPref("recentSymbols") ?? "[]")).toEqual([{ key: "FX:EURUSD", id: "FX:EURUSD" }]);

    writeDisplayPrefs({ ...readDisplayPrefs(), tableView: true });
    expect(readDisplayPrefs().tableView).toBe(true);
    expect(JSON.parse(readSyncedPref("watchlistDisplay") ?? "{}").tableView).toBe(true);
  });
});
