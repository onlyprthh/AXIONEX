import { afterEach, describe, expect, it, vi } from "vitest";
import { createDemoAdapter } from "../adapter/demo.ts";
import { setAdapter } from "../adapter/registry.ts";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { api } from "../services/api.ts";
import { workspaceDrawingKey } from "../services/workspace-scope.ts";

const saved: DrawingLine = { id: "saved", type: "trendline", price: 100, color: "#123456" };
const incoming: DrawingLine = { ...saved, id: "incoming" };
const symbol = "FX:EURUSD";
const key = workspaceDrawingKey(symbol, null);

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

describe("drawing storage integrity", () => {
  it.each([
    ["SecurityError", "permission-denied"],
    ["InvalidStateError", "unavailable"],
    ["QuotaExceededError", "capacity-exhausted"],
  ])("preserves existing drawings when a read throws %s", async (name, code) => {
    const adapter = createDemoAdapter();
    const restore = setAdapter(adapter);
    try {
      localStorage.setItem(key, JSON.stringify([saved]));
      const read = vi.spyOn(localStorage, "getItem").mockImplementation(() => {
        throw new DOMException("Fixture storage error", name);
      });
      const result = await api.chartDrawings.save(symbol, "1h", incoming);
      read.mockRestore();
      expect(await api.chartDrawings.list(symbol)).toEqual([saved]);
      expect(result.saved).toBe(false);

      vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new DOMException("Fixture storage error", name); });
      await expect(api.chartDrawings.list(symbol)).rejects.toMatchObject({ code });
    } finally {
      restore();
    }
  });

  it.each(["{", "null", "{}", "[null]", '[{"id":"saved","type":"trendline"},42]'])(
    "preserves corrupted storage bytes %s",
    async (raw) => {
      const restore = setAdapter(createDemoAdapter());
      try {
        localStorage.setItem(key, raw);
        expect((await api.chartDrawings.save(symbol, "1h", incoming)).saved).toBe(false);
        expect(localStorage.getItem(key)).toBe(raw);
        await expect(api.chartDrawings.list(symbol)).rejects.toMatchObject({ code: "corrupted" });
      } finally {
        restore();
      }
    },
  );

  it("creates a collection when the key is absent", async () => {
    const restore = setAdapter(createDemoAdapter());
    try {
      expect(await api.chartDrawings.list(symbol)).toEqual([]);
      expect((await api.chartDrawings.save(symbol, "1h", incoming)).saved).toBe(true);
      expect(await api.chartDrawings.list(symbol)).toEqual([incoming]);
    } finally {
      restore();
    }
  });
});
