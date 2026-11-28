import { describe, expect, it } from "vitest";
import { TickCache } from "../market/tickCache.ts";

const NOW = 1_700_010_000_000;
const T0 = 1_700_000_000; // recent: within 24h of NOW

function seededCache() {
  const cache = new TickCache({ now: () => NOW });
  return cache;
}

describe("TickCache.appendTicks (drawings-recon 04 P4)", () => {
  it("merges fresh ticks into a live entry, sorted and deduped", async () => {
    const cache = seededCache();
    const key: [string, string, number, number] = ["deriv", "frxEURUSD", T0, T0 + 3600];
    const page = await cache.read(key, async () => ({
      ticks: [
        { time: T0 + 60, price: 1.1 },
        { time: T0 + 120, price: 1.1 },
      ],
      requestsUsed: 1,
      truncated: false,
    }));
    expect(page.ticks).toHaveLength(2);
    const merged = cache.appendTicks(key, [
      { time: T0 + 90, price: 1.1005 },
      { time: T0 + 60, price: 1.1 }, // already present: deduped
      { time: T0 + 30, price: 1.0995 },
    ]);
    expect(merged?.ticks).toEqual([
      { time: T0 + 30, price: 1.0995 },
      { time: T0 + 60, price: 1.1 },
      { time: T0 + 90, price: 1.1005 },
      { time: T0 + 120, price: 1.1 },
    ]);
    // The stored page is the merged one: a second append sees the new ticks.
    expect(cache.appendTicks(key, [{ time: T0 + 90, price: 1.1005 }])).toBeNull();
  });

  it("returns null with no entry, an expired entry, or a historical range", async () => {
    const cache = seededCache();
    const liveKey: [string, string, number, number] = ["deriv", "frxEURUSD", T0, T0 + 3600];
    expect(cache.appendTicks(liveKey, [{ time: T0 + 10, price: 1.1 }])).toBeNull();

    await cache.read(liveKey, async () => ({
      ticks: [{ time: T0 + 60, price: 1.1 }],
      requestsUsed: 1,
      truncated: false,
    }));
    // Expired: live TTL is 30s; seed, then move the clock past it.
    let now = NOW;
    const clock = new TickCache({ now: () => now });
    await clock.read(liveKey, async () => ({
      ticks: [{ time: T0 + 60, price: 1.1 }],
      requestsUsed: 1,
      truncated: false,
    }));
    now = NOW + 60_000;
    expect(clock.appendTicks(liveKey, [{ time: T0 + 70, price: 1.1 }])).toBeNull();

    // Historical range (end more than 24h ago): ticks are immutable.
    const oldKey: [string, string, number, number] = ["deriv", "frxEURUSD", 1_600_000_000, 1_600_003_600];
    await cache.read(oldKey, async () => ({
      ticks: [{ time: 1_600_000_060, price: 1.1 }],
      requestsUsed: 1,
      truncated: false,
    }));
    expect(cache.appendTicks(oldKey, [{ time: 1_600_000_070, price: 1.1 }])).toBeNull();

    // Wrong provider in the key: no entry under that key.
    expect(
      cache.appendTicks(["biquote", "frxEURUSD", T0, T0 + 3600], [{ time: T0 + 70, price: 1.1 }]),
    ).toBeNull();
    expect(cache.appendTicks(liveKey, [])).toBeNull();
  });
});
