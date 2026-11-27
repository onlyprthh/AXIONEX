import { describe, it, expect, vi } from "vitest";
import { syncSeries } from "../lib/series-sync.ts";
const bar = (time: number, close = 1) => ({ time, open: 1, high: 2, low: 1, close });
const sink = (current: ReturnType<typeof bar>[]) => ({ data: () => current, setData: vi.fn(), update: vi.fn() });
describe("incremental chart history sync", () => {
  it("does not repaint identical history", () => {
    const s = sink([bar(1), bar(2)]);
    expect(syncSeries(s, [bar(1), bar(2)])).toBe("unchanged");
    expect(s.update).not.toHaveBeenCalled();
    expect(s.setData).not.toHaveBeenCalled();
  });
  it("updates only the changed tail and appends new bars", () => {
    const s = sink([bar(1), bar(2)]);
    expect(syncSeries(s, [bar(1), bar(2, 2), bar(3)])).toBe("tail");
    expect(s.update.mock.calls).toEqual([[bar(2, 2)], [bar(3)]]);
    expect(s.setData).not.toHaveBeenCalled();
  });
  it("replaces history if an older bar was corrected", () => {
    const s = sink([bar(1), bar(2)]);
    const corrected = [bar(1, 2), bar(2)];
    expect(syncSeries(s, corrected)).toBe("reset");
    expect(s.setData).toHaveBeenCalledWith(corrected);
  });
  it("replaces history when scrolling backwards or truncating", () => {
    const s = sink([bar(2), bar(3)]);
    expect(syncSeries(s, [bar(1), bar(2), bar(3)])).toBe("reset");
    expect(syncSeries(s, [bar(2)])).toBe("reset");
  });
});
describe("alt-series correction (issue #18)", () => {
  it("a corrected middle bar with identical length and last-bar time resets", () => {
    const s = sink([bar(1), bar(2), bar(3)]);
    const corrected = [bar(1), bar(2, 9), bar(3)];
    expect(syncSeries(s, corrected)).toBe("reset");
    expect(s.setData).toHaveBeenCalledWith(corrected);
  });
});
