// Unit tests for the quote-tick broadcast helpers (fix/live-candle).
// Pure functions — index.ts self-starts the server on import, so these
// live in quote-tick.ts and are tested in isolation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sameTickTriple, tickMessage, validTickTriple, type TickTriple } from "./quote-tick.js";

const TRIPLE: TickTriple = { lp: 43.5348, bid: 43.5268, ask: 43.5428 };

describe("sameTickTriple", () => {
  it("treats an identical triple as a duplicate", () => {
    assert.equal(sameTickTriple(TRIPLE, { ...TRIPLE }), true);
  });

  it("treats any changed leg as new", () => {
    assert.equal(sameTickTriple(TRIPLE, { ...TRIPLE, lp: 43.5349 }), false);
    assert.equal(sameTickTriple(TRIPLE, { ...TRIPLE, bid: 43.5269 }), false);
    assert.equal(sameTickTriple(TRIPLE, { ...TRIPLE, ask: 43.5429 }), false);
  });

  it("treats null/undefined as equal only to itself", () => {
    assert.equal(sameTickTriple(null, null), true);
    assert.equal(sameTickTriple(undefined, undefined), true);
    assert.equal(sameTickTriple(null, TRIPLE), false);
    assert.equal(sameTickTriple(TRIPLE, undefined), false);
  });
});

describe("validTickTriple", () => {
  it("accepts a sane triple", () => {
    assert.equal(validTickTriple(TRIPLE), true);
  });

  it("rejects non-positive or inverted legs", () => {
    assert.equal(validTickTriple({ ...TRIPLE, lp: 0 }), false);
    assert.equal(validTickTriple({ ...TRIPLE, lp: -1 }), false);
    assert.equal(validTickTriple({ ...TRIPLE, bid: 0 }), false);
    assert.equal(validTickTriple({ ...TRIPLE, ask: 43.5 }), false); // ask < bid
    assert.equal(validTickTriple({ ...TRIPLE, lp: Number.NaN }), false);
    assert.equal(validTickTriple(null), false);
    assert.equal(validTickTriple(undefined), false);
  });
});

describe("tickMessage", () => {
  it("carries the triple and the server time", () => {
    const msg = JSON.parse(tickMessage("FX_IDC:XAGUSD", TRIPLE, 1796364943000));
    assert.deepEqual(msg, {
      type: "tick",
      symbol: "FX_IDC:XAGUSD",
      lp: 43.5348,
      bid: 43.5268,
      ask: 43.5428,
      serverTime: 1796364943000,
    });
  });

  it("omits serverTime when unknown", () => {
    const msg = JSON.parse(tickMessage("FX_IDC:XAGUSD", TRIPLE));
    assert.ok(!("serverTime" in msg));
  });
});
