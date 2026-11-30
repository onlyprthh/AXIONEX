import { describe, expect, it } from "vitest";
import type { DrawingLine } from "../pages/trading/constants.ts";
import { compareDrawingCopies } from "../services/drawing-verification.ts";
import { drawingScope } from "../services/revisions.ts";
import type { SupabaseDrawingRow } from "../services/supabase.ts";

const symbol = "FX:EURUSD";

function drawing(id: string, price = 100): DrawingLine {
  return { id, type: "horizontal", color: "#2962ff", price };
}

function row(id: string, revision = 1, deleted = false, price?: number): SupabaseDrawingRow {
  return {
    id, user_id: "owner-fixture", symbol, timeframe: "1h", drawing_id: id,
    drawing: drawing(id, price), revision, deleted_at: deleted ? "2026-11-29T10:00:00Z" : null,
    updated_at: "2026-11-29T10:00:00Z",
  };
}

describe("drawing verification", () => {
  it("identifies durability, content, revision and tombstone differences when counts agree", () => {
    const stored = ["match", "absent", "content", "revision", "deleted"].map((id) => drawing(id));
    const result = compareDrawingCopies(symbol, [...stored.filter(({ id }) => id !== "deleted"), drawing("editing")], stored, [
      row("match"), row("content", 1, false, 90), row("revision", 2), row("deleted", 2, true), row("extra"), row("other"),
    ], {
      [drawingScope(symbol, "revision")]: { revision: 1, hash: JSON.stringify(drawing("revision")) },
    });
    expect(result).toEqual({
      matched: 1, missing: ["absent"], cloudOnly: ["extra", "other"], contentMismatches: ["content"],
      revisionMismatches: ["revision"], deletedRemotely: ["deleted"], chartMismatches: ["editing", "deleted"],
      localCount: 5, cloudCount: 5,
    });
  });

  it("rejects a readback with duplicate identities", () => {
    expect(() => compareDrawingCopies(symbol, [drawing("same")], [drawing("same")], [row("same"), row("same")], {}))
      .toThrow("Duplicate drawing identities");
  });
});
