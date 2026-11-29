// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attemptChunkRecovery, isChunkLoadError, reloadWorkspace, handleVitePreloadError } from "../lib/chunk-recovery.ts";

import { markWorkspaceDirty, registerWorkspaceFlush } from "../lib/workspace-flush.ts";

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

  it("waits for a local commit before setting the loop guard and reloading", async () => {
    let finish!: (saved: boolean) => void;
    const localCommit = new Promise<boolean>((resolve) => { finish = resolve; });
    const unregister = registerWorkspaceFlush(() => localCommit);
    try {
      const recovery = attemptChunkRecovery(error);
      expect(attemptChunkRecovery(error)).toBe(recovery);
      await Promise.resolve();
      expect(reload).not.toHaveBeenCalled();
      expect(storage.size).toBe(0);
      finish(true);
      await expect(recovery).resolves.toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(storage.get("nexus_chunk_recovery:build-a")).toBe("1");
    } finally {
      unregister();
    }
  });

  it("keeps the tab open and allows a retry after a failed durability check", async () => {
    let saved = false;
    const unregister = registerWorkspaceFlush(() => saved);
    try {
      await expect(attemptChunkRecovery(error)).resolves.toBe(false);
      await expect(reloadWorkspace()).resolves.toBe(false);
      expect(reload).not.toHaveBeenCalled();
      expect(storage.size).toBe(0);
      saved = true;
      await expect(attemptChunkRecovery(error)).resolves.toBe(true);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      unregister();
    }
  });

  it("checks edits submitted while another domain is still committing", async () => {
    let finish!: (saved: boolean) => void;
    const first = new Promise<boolean>((resolve) => { finish = resolve; });
    const flush = vi.fn().mockReturnValueOnce(first).mockReturnValue(false);
    const unregister = registerWorkspaceFlush(flush);
    try {
      const recovery = reloadWorkspace();
      await Promise.resolve();
      markWorkspaceDirty();
      finish(true);
      await expect(recovery).resolves.toBe(false);
      expect(flush).toHaveBeenCalledTimes(2);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("allows recovery once for each deployment", async () => {
    await expect(attemptChunkRecovery(error)).resolves.toBe(true);
    await expect(attemptChunkRecovery(error)).resolves.toBe(false);
    build = "build-b";
    await expect(attemptChunkRecovery(error)).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload offline or when the loop guard cannot be saved", async () => {
    online = false;
    await expect(attemptChunkRecovery(error)).resolves.toBe(false);
    online = true;
    blocked = true;
    await expect(attemptChunkRecovery(error)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
  });

  it("routes an uncaught Vite payload without suppressing the event",async()=>{
    const event=Object.assign(new Event("vite:preloadError",{cancelable:true}),{payload:error});
    await expect(handleVitePreloadError(event)).resolves.toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    await expect(handleVitePreloadError(event)).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("ignores unrelated failures", async () => {
    await expect(attemptChunkRecovery(new Error("Failed to fetch /api/orders"))).resolves.toBe(false);
    await expect(attemptChunkRecovery(null)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
  });
});
