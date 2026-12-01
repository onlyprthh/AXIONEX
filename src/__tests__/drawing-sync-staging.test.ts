import { afterEach, describe, expect, it, vi } from "vitest";
import { flushWorkspace } from "../lib/workspace-flush.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { stageDrawingWrite, drawingEditBase } from "../services/drawing-sync-staging.ts";
import { drawingScope, getBaselineRevision } from "../services/revisions.ts";
import * as sync from "../services/supabase.ts";
import { observeRevision } from "../services/revisions.ts";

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
  it("captures only a matching rendered origin rather than a later revision",()=>{
    expect(drawingEditBase(drawing,{revision:7,drawing})).toBe(7);
    expect(drawingEditBase({...drawing,price:101},{revision:9,drawing})).toBeNull();
    expect(drawingEditBase(null,{revision:8,drawing:null})).toBe(8);
    expect(drawingEditBase(drawing,undefined)).toBeNull();
    expect(drawingEditBase(null,undefined)).toBe(0);
    // A restore re-adds the exact observed drawing: it descends from
    // the observed row even though it is absent locally (before null).
    expect(drawingEditBase(null,{revision:7,drawing},drawing)).toBe(7);
    expect(drawingEditBase(null,{revision:7,drawing},{...drawing,price:101})).toBeNull();
  });
  it("flushes a restore staged against a stale-live observed base instead of stranding it",async()=>{
    signIn("fixture-restore");
    vi.stubEnv("VITE_AXIONEX_ATOMIC_DRAWINGS","1");
    const send=vi.spyOn(sync,"queueAtomicMutationsSync").mockReturnValue(true);
    // The observed base is still the live row (no pull has refreshed it
    // to the tombstone yet), but the restore re-adds that exact row —
    // so the observed revision is its base and the flush proceeds.
    const origins=new Map([[drawing.id,{before:null,observed:{revision:7,drawing}}]]);
    stageDrawingWrite(eur,"1h",[drawing],false,Promise.resolve(true),origins);
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({expected_revision:7,row:expect.objectContaining({drawing,deleted_at:null})}),
    ]);
  });
  it("retains a frozen exact-base gesture across queue failure and a later revision observation",async()=>{
    signIn("fixture-cas");
    vi.stubEnv("VITE_AXIONEX_ATOMIC_DRAWINGS","1");
    const send=vi.spyOn(sync,"queueAtomicMutationsSync").mockReturnValueOnce(false).mockReturnValue(true);
    const updated={...drawing,price:105};
    const origins=new Map([[drawing.id,{before:drawing,observed:{revision:7,drawing}}]]);
    stageDrawingWrite(eur,"1h",[updated],false,Promise.resolve(true),origins);
    observeRevision(drawingScope(eur,drawing.id),99);
    await expect(flushWorkspace()).resolves.toBe(false);
    expect(send).toHaveBeenCalledWith(expect.any(String),[{table:"drawings",expected_revision:7,row:expect.objectContaining({drawing:updated,deleted_at:null})}]);
    const envelope=JSON.stringify(send.mock.calls[0]);
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(JSON.stringify(send.mock.calls[1])).toBe(envelope);
  });
  it("does not split an overlapping multi-drawing gesture when coalescing",async()=>{
    signIn("fixture-cas-batch");
    vi.stubEnv("VITE_AXIONEX_ATOMIC_DRAWINGS","1");
    const send=vi.spyOn(sync,"queueAtomicMutationsSync").mockReturnValue(true);
    const second={...drawing,id:"second"};
    const origins=new Map([[drawing.id,{before:null}],[second.id,{before:null}]]);
    stageDrawingWrite(eur,"1h",[drawing,second],false,Promise.resolve(true),origins);
    const updated={...drawing,price:103};
    stageDrawingWrite(eur,"1h",[updated],false,Promise.resolve(true),new Map([[drawing.id,{before:drawing}]]));
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({expected_revision:0,row:expect.objectContaining({drawing:updated})}),
      expect.objectContaining({expected_revision:0,row:expect.objectContaining({drawing:second})}),
    ]));
  });
  it("waits for both symbols and keeps a failed enqueue under its original symbol", async () => {
    signIn("fixture-first");
    vi.stubEnv("VITE_AXIONEX_ATOMIC_DRAWINGS", "1");
    const send = vi.spyOn(sync, "queueAtomicMutationsSync").mockReturnValueOnce(false).mockReturnValue(true);
    let finish!: (saved: boolean) => void;
    const committing = new Promise<boolean>((resolve) => { finish = resolve; });
    const origins = new Map([[drawing.id, { before: drawing, observed: { revision: 7, drawing } }]]);
    stageDrawingWrite(eur, "1h", [drawing], false, committing, origins);
    stageDrawingWrite(gbp, "5m", [drawing], true, Promise.resolve(true), origins);
    const afterCommit = flushWorkspace();
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();

    finish(true);
    await expect(afterCommit).resolves.toBe(false);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(1, expect.any(String), [expect.objectContaining({ table: "drawings", expected_revision: 7 })]);
    expect(send).toHaveBeenNthCalledWith(2, expect.any(String), [expect.objectContaining({ table: "drawings", expected_revision: 7 })]);
    expect(getBaselineRevision(drawingScope(eur, drawing.id))).toBe(0);
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("retains a failed local gesture in its owner workspace without cloud delivery", async () => {
    signIn("fixture-second");
    vi.stubEnv("VITE_AXIONEX_ATOMIC_DRAWINGS", "1");
    const send = vi.spyOn(sync, "queueAtomicMutationsSync").mockReturnValue(true);
    const origins = new Map([[drawing.id, { before: drawing, observed: { revision: 7, drawing } }]]);
    stageDrawingWrite(eur, "1h", [drawing], false, Promise.resolve(false), origins);
    await expect(flushWorkspace()).resolves.toBe(false);
    expect(send).not.toHaveBeenCalled();

    signIn("fixture-third");
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(send).not.toHaveBeenCalled();

    signIn("fixture-second");
    stageDrawingWrite(eur, "1h", [drawing], false, Promise.resolve(true), origins);
    await expect(flushWorkspace()).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
