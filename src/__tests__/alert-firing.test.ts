import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALERT_FIRE_LOCK_PREFIX,
  alertFireLockName,
  broadcastAlertFired,
  subscribeAlertFired,
  withAlertFiring,
} from "../lib/alert-firing.ts";
import { installLocksMock, removeLocksMock } from "./locks-mock.ts";

// Cross-tab firing coordination (Issue #19, G2 — corrected): exactly one
// tab fires a given crossing. The mechanism is an exclusive Web Lock per
// alert, held for the whole fire-and-save section; a waiting tab re-reads
// the alert inside the lock and finds it disabled, so it never sounds.
describe("cross-tab alert firing (Web Locks)", () => {
  afterEach(() => {
    window.localStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("grants the lock to exactly one of two concurrent firings, and the loser finds the alert disabled", async () => {
    installLocksMock();
    // Shared alert row: the first firing disables it inside the lock.
    const store = new Map([["a1", { enabled: true }]]);
    let sounded = 0;
    const fire = async (tabId: string) =>
      withAlertFiring("a1", tabId, async () => {
        const row = store.get("a1")!;
        if (!row.enabled) return; // re-check inside the lock (usePriceAlerts discipline)
        sounded += 1;
        store.set("a1", { enabled: false });
      });
    const [a, b] = await Promise.all([fire("tab-a"), fire("tab-b")]);
    expect(a).toBe(true);
    expect(b).toBe(true); // both held the lock in turn; only one sounded
    expect(sounded).toBe(1);
    expect(store.get("a1")!.enabled).toBe(false);
  });

  it("releases the lock when the holder's work throws, and the next waiter can fire", async () => {
    installLocksMock();
    const holder = withAlertFiring("a1", "tab-a", async () => {
      throw new Error("save failed");
    });
    const waiter = withAlertFiring("a1", "tab-b", async () => undefined);
    await expect(holder).rejects.toThrow("save failed");
    await expect(waiter).resolves.toBe(true);
  });

  it("uses one lock per alert, so different alerts do not block each other", async () => {
    installLocksMock();
    expect(alertFireLockName("a1")).toBe(ALERT_FIRE_LOCK_PREFIX + "a1");
    const order: string[] = [];
    const slow = withAlertFiring("a1", "tab-a", async () => {
      await new Promise((r) => setTimeout(r, 30));
      order.push("a1");
    });
    const fast = withAlertFiring("a2", "tab-b", async () => {
      order.push("a2");
    });
    await Promise.all([slow, fast]);
    expect(order).toEqual(["a2", "a1"]);
  });

  it("releases the lock when the holder tab dies (lock released on tab close)", async () => {
    // Cannot be unit-tested with a mock: the mock has no browsing
    // context to destroy. Assert the mechanism instead — the mock's
    // request releases on promise rejection, simulating tab death —
    // and document that the real guarantee is the browser's (MDN Web
    // Locks: locks are released when the browsing context is destroyed).
    // The real two-tab proof is the Playwright test T3.10.
    installLocksMock();
    const holder = withAlertFiring("a1", "tab-a", async () => {
      throw new Error("tab died");
    });
    await expect(holder).rejects.toThrow("tab died");
    await expect(withAlertFiring("a1", "tab-b", async () => undefined)).resolves.toBe(true);
  });

  it("falls back to the lease when navigator.locks is absent, and release is token-checked", async () => {
    removeLocksMock();
    vi.useFakeTimers();
    let sounded = 0;
    const first = withAlertFiring("a1", "tab-a", async () => {
      sounded += 1;
    });
    // A second tab writes its lease 10 ms later; its beat then finds its own lease.
    const second = (async () => {
      await new Promise((r) => setTimeout(r, 10));
      return withAlertFiring("a1", "tab-b", async () => {
        sounded += 1;
      });
    })();
    await vi.advanceTimersByTimeAsync(200);
    const [a, b] = await Promise.all([first, second]);
    // Exactly one tab ran its work: the second lease overwrote the first,
    // so the first tab's beat saw a foreign lease and stood down.
    expect(a !== b).toBe(true);
    expect(sounded).toBe(1);

    // Token-checked release: while tab A holds the lease and runs its
    // work, tab B claims the same alert (a re-arm). A's finally must not
    // delete B's lease — it releases only what it still owns.
    const holder = withAlertFiring("a2", "tab-a", async () => {
      window.localStorage.setItem(
        "nexus:alert-fire-lease:a2",
        JSON.stringify({ tabId: "tab-b", token: "b-token", at: Date.now() }),
      );
    });
    await vi.advanceTimersByTimeAsync(200);
    await expect(holder).resolves.toBe(true);
    const lease = JSON.parse(window.localStorage.getItem("nexus:alert-fire-lease:a2")!);
    expect(lease.tabId).toBe("tab-b");
    expect(lease.token).toBe("b-token");
  });

  it("broadcasting a firing never throws when no channel exists", () => {
    expect(() =>
      broadcastAlertFired({
        alertId: "alert-4",
        tabId: "tab-a",
        symbol: "EURUSD",
        detail: "Crosses above 1.5",
        at: new Date().toISOString(),
      }),
    ).not.toThrow();
    expect(() => subscribeAlertFired(() => undefined)()).not.toThrow();
  });
});
