import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Session restore for alerts (Issue #19, GAP-RELOAD): an unacknowledged
// alarm and an armed alert both survive a module reload (the reload
// stands in for a page reload — the durable state lives in localStorage).

const ALARM_KEY = "nexus:price-alarms:unacknowledged:v1";

describe("alert session restore (Issue #19)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("an unacknowledged alarm survives a module reload and is resumed on mount", async () => {
    const sound = await import("../lib/alert-sound.ts");
    try {
      sound.raisePriceAlarm({ id: "alarm-1", symbol: "EURUSD", detail: "Crosses above 1.5" });
      expect(sound.getPriceAlarms()).toHaveLength(1);
      const persisted = JSON.parse(window.localStorage.getItem(ALARM_KEY) ?? "[]");
      expect(persisted).toEqual([{ id: "alarm-1", symbol: "EURUSD", detail: "Crosses above 1.5" }]);

      // Simulate the reload: fresh module state, same localStorage.
      vi.resetModules();
      const fresh = await import("../lib/alert-sound.ts");
      try {
        // The mount path: read the persisted record and raise it again.
        const resumed = fresh.readPersistedAlarms();
        expect(resumed).toHaveLength(1);
        for (const alarm of resumed) fresh.raisePriceAlarm(alarm);
        expect(fresh.getPriceAlarms()).toHaveLength(1);
        expect(fresh.getPriceAlarms()[0]!.id).toBe("alarm-1");
        // The explicit stop forgets it everywhere.
        fresh.stopAllPriceAlarms();
        expect(fresh.getPriceAlarms()).toHaveLength(0);
        expect(window.localStorage.getItem(ALARM_KEY)).toBeNull();
      } finally {
        fresh.stopAllPriceAlarms();
      }
    } finally {
      sound.stopAllPriceAlarms();
    }
  });

  it("armed alerts survive a reload (cache + remote load)", async () => {
    const persistence = await import("../services/persistence.ts");
    const at = new Date().toISOString();
    await persistence.alertsCollection.save({
      id: "alert-1",
      user_id: "",
      symbol: "EURUSD",
      drawing_id: null,
      condition: { kind: "above", price: 1.5 },
      message: null,
      enabled: true,
      trigger_count: 0,
      last_triggered_at: null,
      created_at: at,
      updated_at: at,
      revision: 1,
      deleted_at: null,
    });
    expect(persistence.alertsCollection.get("alert-1")?.enabled).toBe(true);

    // Simulate the reload: fresh module state, same localStorage cache.
    vi.resetModules();
    const fresh = await import("../services/persistence.ts");
    const rows = fresh.alertsCollection.getAll();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe("alert-1");
    expect(rows[0]!.enabled).toBe(true);
    expect(rows[0]!.condition).toEqual({ kind: "above", price: 1.5 });
  });
});
