import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestAdapter } from "./test-adapter.ts";
import { setAdapter } from "../adapter/registry.ts";
import { readTraderPrefs, writeTraderPrefs } from "../hooks/useTraderPreferences.ts";
import { api } from "../services/api.ts";
import { bumpRevision, currentRevision, getWritten, recordWritten } from "../services/revisions.ts";
import { getConflicts, recordConflict } from "../services/persistence.ts";
import { initPaperPersistence } from "../services/paperSync.ts";
import * as engine from "../services/paper/engine.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";

function signIn(project: string, user: string): void {
  vi.stubEnv("VITE_SUPABASE_URL", `https://${project}.supabase.co`);
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "mock-key");
  const payload = btoa(JSON.stringify({ sub: user, exp: Date.now() / 1000 + 3600 }));
  localStorage.setItem(`sb-${project}-auth-token`, JSON.stringify({ access_token: `header.${payload}.signature` }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("workstation storage scope", () => {
  it("separates chart preferences and revision metadata by project and account", () => {
    const revisionScope = "prefs:";
    localStorage.setItem("trader_prefs", JSON.stringify({ color: "guest" }));
    localStorage.setItem("nexus:revisions:v1", JSON.stringify({ [revisionScope]: 88 }));
    signIn("a", "same-user");
    expect(readTraderPrefs()).toEqual({});
    expect(bumpRevision(revisionScope)).toBe(1);
    expect(writeTraderPrefs({ color: "first" }, "demo-user")).toBe(true);
    recordWritten(revisionScope, 1, { color: "first" });
    recordConflict("chart_preferences", "global", { color: "first" }, { color: "other" }, 1, 2);
    signIn("a", "other-user");
    expect(readTraderPrefs("demo-user")).toEqual({});
    expect(currentRevision(revisionScope)).toBe(0);
    expect(getWritten(revisionScope)).toBeNull();
    expect(getConflicts()).toEqual([]);
    signIn("b", "same-user");
    expect(readTraderPrefs()).toEqual({});
    expect(bumpRevision(revisionScope)).toBe(1);
    expect(getWritten(revisionScope)).toBeNull();
    signIn("a", "same-user");
    expect(readTraderPrefs()).toEqual({ color: "first" });
    expect(currentRevision(revisionScope)).toBe(1);
    expect(getWritten(revisionScope)?.hash).toBe('{"color":"first"}');
    expect(getConflicts()).toHaveLength(1);
    expect(localStorage.getItem("nexus:revisions:v1")).toBe('{"prefs:":88}');
  });

  it("keeps drawings from another account or project out of the local view", async () => {
    const restoreAdapter = setAdapter(createTestAdapter());
    try {
      const drawing = { id: "new", type: "trendline" } as DrawingLine;
      localStorage.setItem("oc_drawings_user_same-user_EURUSD", JSON.stringify([{ ...drawing, id: "legacy" }]));
      signIn("a", "same-user");
      expect(await api.chartDrawings.list("EURUSD")).toEqual([]);
      expect(await api.chartDrawings.save("EURUSD", "15m", drawing)).toEqual({ saved: true });
      signIn("a", "other-user");
      expect(await api.chartDrawings.list("EURUSD")).toEqual([]);
      signIn("b", "same-user");
      expect(await api.chartDrawings.list("EURUSD")).toEqual([]);
      signIn("a", "same-user");
      expect(await api.chartDrawings.list("EURUSD")).toEqual([drawing]);
      expect(localStorage.getItem("oc_drawings_user_same-user_EURUSD")).toContain("legacy");
    } finally {
      restoreAdapter();
    }
  });

  it("resets the paper engine when a different account opens the terminal", () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline fixture")));
    signIn("paper", "paper-a");
    initPaperPersistence();
    const first = engine.snapshotPaperState();
    engine.restorePaperState({ ...first, account: { ...first.account, balance: 42 } });
    signIn("paper", "paper-b");
    initPaperPersistence();
    expect(engine.getAccount().id).not.toBe(first.account.id);
    expect(engine.getAccount().balance).toBe(first.account.balance);
    expect(engine.getPositions()).toEqual([]);
    expect(engine.getOrders()).toEqual([]);
  });

  it("leaves the hosted account untouched if the initial paper snapshot cannot be loaded", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 503 });
    vi.stubGlobal("fetch", fetchMock);
    signIn("paper", "paper-offline-start");
    initPaperPersistence();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const [, request] of fetchMock.mock.calls) expect(request.method).toBe("GET");
  });
});
