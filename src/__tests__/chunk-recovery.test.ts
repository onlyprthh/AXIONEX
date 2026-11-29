// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attemptChunkRecovery, handleVitePreloadError, isChunkLoadError } from "../lib/chunk-recovery.ts";

const error = new Error("Unable to preload CSS for /assets/route-Abc12345.css");
let build: string;
let online: boolean;
let blocked: boolean;
let storage: Map<string, string>;
const reload = vi.fn();

beforeEach(() => {
  build = "build-a";
  online = true;
  blocked = false;
  storage = new Map();
  reload.mockClear();
  vi.stubGlobal("window", {
    location: { reload },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (blocked) throw new Error("Storage unavailable");
        storage.set(key, value);
      },
    },
  });
  vi.stubGlobal("document", { querySelector: () => ({ content: build }) });
  vi.stubGlobal("navigator", { get onLine() { return online; } });
});

afterEach(() => vi.unstubAllGlobals());

describe("deployment chunk recovery", () => {
  it.each([
    "Failed to fetch dynamically imported module: /assets/route.js",
    "Importing a module script failed",
    "error loading dynamically imported module: /assets/route.js",
    "Unable to preload CSS for /assets/route.css",
    "ChunkLoadError",
  ])("recognizes %s", (message) => {
    expect(isChunkLoadError(new Error(message))).toBe(true);
  });

  it("routes the Vite payload without suppressing the normal error path", () => {
    const event = Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload: error });
    handleVitePreloadError(event);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
    expect(storage.get("nexus_chunk_recovery:build-a")).toBe("1");
    handleVitePreloadError(event);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("allows recovery for a different deployment", () => {
    expect(attemptChunkRecovery(error)).toBe(true);
    expect(attemptChunkRecovery(error)).toBe(false);
    build = "build-b";
    expect(attemptChunkRecovery(error)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload offline or when the loop guard cannot be saved", () => {
    online = false;
    expect(attemptChunkRecovery(error)).toBe(false);
    online = true;
    blocked = true;
    expect(attemptChunkRecovery(error)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
  });

  it("ignores unrelated failures and events without a payload", () => {
    expect(attemptChunkRecovery(new Error("Failed to fetch /api/orders"))).toBe(false);
    expect(attemptChunkRecovery(null)).toBe(false);
    handleVitePreloadError(new Event("vite:preloadError"));
    expect(reload).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
  });
});
