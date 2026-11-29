import { afterEach, describe, expect, it, vi } from "vitest";
import { flushWorkspace } from "../lib/workspace-flush.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { stageDrawingWrite } from "../services/drawing-sync-staging.ts";
import { currentRevision, drawingScope } from "../services/revisions.ts";
import { supabaseDrawings } from "../services/supabase.ts";

const ref = "fixture";
const eur = "FX:EURUSD";
const gbp = "FX:GBPUSD";
const drawing: DrawingLine = { id: "shared-id", type: "horizontal", color: "#2962ff", price: 100 };

function signIn(owner: string) {
  const token = "header." + btoa(JSON.stringify({ sub: owner })) + ".signature";
  vi.stubEnv("VITE_SUPABASE_URL", "https://fixture.supabase.co");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "fixture-key");
  localStorage.setItem(`sb-${ref}-auth-token`, JSON.stringify({ access_token: token }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  localStorage.clear();
});

describe("scoped drawing writes", () => {
  it("waits for both symbols and keeps a failed enqueue under its original symbol", async () => {
    signIn("fixture-first");
    const enqueue = vi.spyOn(supabaseDrawings, "upsertManySync").mockReturnValueOnce(false).mockReturnValue(true);
    let finish!: (saved: boolean) => void;
    const committing = new Promise<boolean>((resolve) => { finish = resolve; });
    stageDrawingWrite(eur, "1h", [drawing], false, committing);
    stageDrawingWrite(gbp, "5m", [drawing], true, Promise.resolve(true));
    const afterCommit = flushWorkspace();
    await Promise.resolve();
    expect(enqueue).not.toHaveBeenCalled();

    finish(true);
    await expect(afterCommit).resolves.toBe(false);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenNthCalledWith(1, eur, "1h", [{ drawing, revision: 1, deleted: false }]);
    expect(enqueue).toHaveBeenNthCalledWith(2, gbp, "5m", [{ drawing, revision: 1, deleted: true }]);
    expect(currentRevision(drawingScope(eur, drawing.id))).toBe(0);
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(enqueue).toHaveBeenCalledTimes(3);
    expect(enqueue).toHaveBeenLastCalledWith(eur, "1h", [{ drawing, revision: 1, deleted: false }]);
  });

  it("retains a failed local gesture in its owner workspace without cloud delivery", async () => {
    signIn("fixture-second");
    const enqueue = vi.spyOn(supabaseDrawings, "upsertManySync").mockReturnValue(true);
    stageDrawingWrite(eur, "1h", [drawing], false, Promise.resolve(false));
    await expect(flushWorkspace()).resolves.toBe(false);
    expect(enqueue).not.toHaveBeenCalled();

    signIn("fixture-third");
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(enqueue).not.toHaveBeenCalled();

    signIn("fixture-second");
    stageDrawingWrite(eur, "1h", [drawing], false, Promise.resolve(true));
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});
