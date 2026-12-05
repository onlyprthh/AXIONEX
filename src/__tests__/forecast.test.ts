import { describe, expect, it } from "vitest";
import { tvTimeSpan } from "../lib/chart-time";

describe("tvTimeSpan (TimeSpanFormatter)", () => {
  it("formats spans with every non-zero unit, as TradingView's TimeSpanFormatter", () => {
    expect(tvTimeSpan(8 * 3600 + 30 * 60)).toBe("8h 30m");
    expect(tvTimeSpan(86400 + 2 * 3600 + 5 * 60)).toBe("1d 2h 5m");
    expect(tvTimeSpan(-90)).toBe("-1m 30s");
    expect(tvTimeSpan(0)).toBe("0s"); // never "" (a dangling comma in range labels)
  });
});
