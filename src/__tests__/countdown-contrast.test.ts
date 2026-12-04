import { describe, expect, it } from "vitest";
import { priceLabelInk, countdownText } from "../lib/chart-plugins/countdown-label.ts";

describe("price-axis countdown contrast", () => {
  it.each(["#A3A3A3", "#E5E5E5", "#ffffff", "#86D09A", "#F4A0A8", "rgba(163, 163, 163, 0.3)", "#a3a3a380"])("uses dark ink on light fill %s", (fill) => {
    expect(priceLabelInk(fill)).toBe("dark");
  });
  it.each(["#303030", "#171717", "#000000", "#24643A", "#A52C3A", "rgb(100, 100, 100)"])("uses light ink on dark fill %s", (fill) => {
    expect(priceLabelInk(fill)).toBe("light");
  });
  it("keeps countdown formatting unchanged", () => {
    expect(countdownText(65)).toBe("01:05");
    expect(countdownText(0)).toBe("00:00");
  });
});
