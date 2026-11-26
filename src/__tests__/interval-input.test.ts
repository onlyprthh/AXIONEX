import { describe, expect, it } from "vitest";
import { formatIntervalLabel, parseIntervalInput } from "../market/intervalInput.ts";

describe("parseIntervalInput", () => {
  it("treats a plain number as minutes", () => {
    expect(parseIntervalInput("3")).toEqual({ tf: "3m", label: "3 minutes" });
    expect(parseIntervalInput("30")).toEqual({ tf: "30m", label: "30 minutes" });
    expect(parseIntervalInput("45")).toEqual({ tf: "45m", label: "45 minutes" });
    expect(parseIntervalInput("67")).toEqual({ tf: "67m", label: "67 minutes" });
    expect(parseIntervalInput("90")).toEqual({ tf: "90m", label: "90 minutes" });
  });

  it("normalises minutes to hours when they divide evenly", () => {
    expect(parseIntervalInput("60")).toEqual({ tf: "1h", label: "1 hour" });
    expect(parseIntervalInput("120")).toEqual({ tf: "2h", label: "2 hours" });
    expect(parseIntervalInput("180")).toEqual({ tf: "3h", label: "3 hours" });
  });

  it("reads suffixed hours, days and weeks (either case)", () => {
    expect(parseIntervalInput("2h")).toEqual({ tf: "2h", label: "2 hours" });
    expect(parseIntervalInput("2H")).toEqual({ tf: "2h", label: "2 hours" });
    expect(parseIntervalInput("1D")).toEqual({ tf: "1d", label: "1 day" });
    expect(parseIntervalInput("2d")).toEqual({ tf: "2d", label: "2 days" });
    expect(parseIntervalInput("5d")).toEqual({ tf: "5d", label: "5 days" });
    expect(parseIntervalInput("1w")).toEqual({ tf: "1w", label: "1 week" });
    expect(parseIntervalInput("2w")).toEqual({ tf: "2w", label: "2 weeks" });
    expect(parseIntervalInput("3w")).toEqual({ tf: "3w", label: "3 weeks" });
    expect(parseIntervalInput("4w")).toEqual({ tf: "4w", label: "4 weeks" });
  });

  it("reads `m` as months in this box, never minutes", () => {
    expect(parseIntervalInput("1m")).toEqual({ tf: "1M", label: "1 month" });
    expect(parseIntervalInput("2m")).toEqual({ tf: "2M", label: "2 months" });
    expect(parseIntervalInput("1M")).toEqual({ tf: "1M", label: "1 month" });
  });

  it("treats 120 and 2h as the same interval", () => {
    expect(parseIntervalInput("120")).toEqual(parseIntervalInput("2h"));
  });

  it("rejects anything that is not an interval", () => {
    expect(parseIntervalInput("")).toBeNull();
    expect(parseIntervalInput("   ")).toBeNull();
    expect(parseIntervalInput("0")).toBeNull();
    expect(parseIntervalInput("0h")).toBeNull();
    expect(parseIntervalInput("abc")).toBeNull();
    expect(parseIntervalInput("1.5h")).toBeNull();
    expect(parseIntervalInput("1s")).toBeNull();
    expect(parseIntervalInput("1t")).toBeNull();
    expect(parseIntervalInput("-5")).toBeNull();
    expect(parseIntervalInput("h")).toBeNull();
    for (const unsupported of ["1441", "10140", "169h", "367d", "105w", "61m"]) {
      expect(parseIntervalInput(unsupported)).toBeNull();
    }
    expect(parseIntervalInput("10080")?.tf).toBe("168h");
    expect(parseIntervalInput("60m")?.tf).toBe("60M");
  });

  it("ignores surrounding whitespace", () => {
    expect(parseIntervalInput("  45  ")).toEqual({ tf: "45m", label: "45 minutes" });
  });

  it("spells out any timeframe", () => {
    expect(formatIntervalLabel("1m")).toBe("1 minute");
    expect(formatIntervalLabel("12M")).toBe("12 months");
    expect(formatIntervalLabel("1w")).toBe("1 week");
  });
});
