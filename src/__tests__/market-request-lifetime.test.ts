// @vitest-environment node
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequestLifetime } from "../../server/request-lifetime.js";

function response() {
  return Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
}
afterEach(() => vi.useRealTimers());

describe("market request lifetime", () => {
  it("propagates a disconnected HTTP client to the upstream operation", () => {
    vi.useFakeTimers();
    const res = response();
    const lifetime = createRequestLifetime(res, 25_000);
    res.emit("close");
    expect(lifetime.signal.aborted).toBe(true);
    lifetime.dispose();
    expect(res.listenerCount("close")).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("cancels an unresponsive upstream before the HTTP server deadline", () => {
    vi.useFakeTimers();
    const res = response();
    const lifetime = createRequestLifetime(res, 25_000);
    vi.advanceTimersByTime(24_999);
    expect(lifetime.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1);
    expect(lifetime.signal.aborted).toBe(true);
    lifetime.dispose();
  });
  it("does not cancel a completed response and releases its listener and timer", () => {
    vi.useFakeTimers();
    const res = response();
    const lifetime = createRequestLifetime(res, 25_000);
    res.writableEnded = true;
    res.emit("close");
    lifetime.dispose();
    vi.advanceTimersByTime(30_000);
    expect(lifetime.signal.aborted).toBe(false);
    expect(res.listenerCount("close")).toBe(0);
  });
});
