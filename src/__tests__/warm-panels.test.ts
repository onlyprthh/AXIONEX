import { afterEach, describe, expect, it, vi } from "vitest";
import { warmPanels } from "../lib/warm-panels.ts";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("panel preloading", () => {
  it("starts at the first idle opportunity and does not pause between chunks", async () => {
    vi.useFakeTimers();
    const queue: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => { queue.push(cb); return queue.length; });
    vi.stubGlobal("cancelIdleCallback", () => {});
    const a = vi.fn(async () => {});
    const b = vi.fn(async () => {});
    const cancel = warmPanels([a, b]);
    expect(queue).toHaveLength(1);
    queue.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(a).toHaveBeenCalledTimes(1);
    expect(queue).toHaveLength(1);
    queue.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(b).toHaveBeenCalledTimes(1);
    cancel();
  });
  it("does not start the next chunk after cancellation", async () => {
    vi.useFakeTimers();
    const queue: Array<() => void> = [];
    vi.stubGlobal("requestIdleCallback", (cb: () => void) => { queue.push(cb); return queue.length; });
    vi.stubGlobal("cancelIdleCallback", () => {});
    const a = vi.fn(async () => {});
    const cancel = warmPanels([a]);
    cancel();
    queue.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(a).not.toHaveBeenCalled();
  });
});
