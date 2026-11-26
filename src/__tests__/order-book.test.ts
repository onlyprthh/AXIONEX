import { describe, expect, it } from "vitest";
import { parseDepth } from "../market/orderBook.ts";
describe("exchange order book", () => {
  it("sorts actual bid and ask sizes without inventing levels", () => {
    const result = parseDepth({lastUpdateId:2,bids:[["98","4"],["99","1"]],asks:[["102","2"],["101","3"]]},123);
    expect(result).toEqual({updateId:2,receivedAt:123,bids:[[99,1],[98,4]],asks:[[101,3],[102,2]]});
  });
  it("rejects crossed or invalid snapshots", () => {
    expect(() => parseDepth({lastUpdateId:2,bids:[["102","4"]],asks:[["101","3"]]})).toThrow();
    expect(() => parseDepth({lastUpdateId:2,bids:[["99","-1"]],asks:[["101","3"]]})).toThrow();
  });
});
