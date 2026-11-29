import { describe, expect, it } from "vitest";
import { shouldOpenOverview } from "../routing.ts";

describe("Axionex hosted landing route", () => {
  it("opens only the clean hosted root", () => {
    expect(shouldOpenOverview(true, { pathname: "/", search: "", hash: "" }, "/")).toBe(true);
    expect(shouldOpenOverview(false, { pathname: "/", search: "", hash: "" }, "/")).toBe(false);
  });
  it("preserves OAuth callbacks and chart deep links", () => {
    for (const location of [
      { pathname: "/", search: "?code=abc", hash: "" },
      { pathname: "/", search: "", hash: "#access_token=abc" },
      { pathname: "/", search: "?symbol=FX%3AEURUSD&interval=60", hash: "" },
      { pathname: "/chart/", search: "", hash: "" },
      { pathname: "/chart/", search: "?symbol=FX%3AGBPUSD", hash: "" },
    ]) expect(shouldOpenOverview(true, location, "/")).toBe(false);
  });
});
