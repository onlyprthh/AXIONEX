/**
 * Tests for the relay auth + rate limiting (B-001).
 *
 * Pure module — no server, no TradingView, no sockets — so these run
 * anywhere with `npm test` (tsx --test). The live end-to-end behaviour
 * (secret accepted, missing secret served while unenforced, 429s under
 * load, bid/ask on bars) is verified against a locally started relay in
 * the branch notes, not here.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import {
  TokenBucketLimiter,
  clientIp,
  isAuthenticatedRequest,
  isValidSecret,
  readRelayAuthConfig,
  relayAuthMode,
  timingSafeEqual,
} from "./relay-auth.js";

function fakeReq(headers: Record<string, string | string[] | undefined>, remoteAddress?: string): IncomingMessage {
  return { headers, socket: { remoteAddress } } as unknown as IncomingMessage;
}

describe("readRelayAuthConfig", () => {
  it("is open with no secret and no enforce flag", () => {
    const config = readRelayAuthConfig({});
    assert.equal(config.secret, undefined);
    assert.equal(config.enforce, false);
    assert.equal(relayAuthMode(config), "off");
  });

  it("is optional when the secret is set but enforcement is off", () => {
    const config = readRelayAuthConfig({ TV_RELAY_SECRET: "s3cr3t" });
    assert.equal(config.secret, "s3cr3t");
    assert.equal(config.enforce, false);
    assert.equal(relayAuthMode(config), "optional");
  });

  it("is enforced only when the secret AND the flag are both set", () => {
    const config = readRelayAuthConfig({ TV_RELAY_SECRET: "s3cr3t", TV_RELAY_ENFORCE_AUTH: "1" });
    assert.equal(config.enforce, true);
    assert.equal(relayAuthMode(config), "enforced");
    // The flag alone, with no secret, never enforces (nothing to check).
    const noSecret = readRelayAuthConfig({ TV_RELAY_ENFORCE_AUTH: "1" });
    assert.equal(noSecret.enforce, false);
    assert.equal(relayAuthMode(noSecret), "off");
  });

  it("trims a secret with surrounding whitespace", () => {
    assert.equal(readRelayAuthConfig({ TV_RELAY_SECRET: "  s3cr3t  " }).secret, "s3cr3t");
    assert.equal(readRelayAuthConfig({ TV_RELAY_SECRET: "   " }).secret, undefined);
  });
});

describe("timingSafeEqual", () => {
  it("accepts equal strings and rejects anything else, without throwing", () => {
    assert.equal(timingSafeEqual("abc", "abc"), true);
    assert.equal(timingSafeEqual("abc", "abd"), false);
    assert.equal(timingSafeEqual("abc", "abcd"), false);
    assert.equal(timingSafeEqual("", ""), true);
    assert.equal(timingSafeEqual("a", ""), false);
  });
});

describe("isAuthenticatedRequest / isValidSecret", () => {
  const config = { secret: "s3cr3t", enforce: false };

  it("accepts the exact secret from the X-Relay-Secret header", () => {
    assert.equal(isAuthenticatedRequest(fakeReq({ "x-relay-secret": "s3cr3t" }), config), true);
  });

  it("rejects a missing, empty or wrong header", () => {
    assert.equal(isAuthenticatedRequest(fakeReq({}), config), false);
    assert.equal(isAuthenticatedRequest(fakeReq({ "x-relay-secret": "   " }), config), false);
    assert.equal(isAuthenticatedRequest(fakeReq({ "x-relay-secret": "wrong" }), config), false);
  });

  it("is never authenticated when no secret is configured", () => {
    const open = { secret: undefined, enforce: false };
    assert.equal(isAuthenticatedRequest(fakeReq({ "x-relay-secret": "anything" }), open), false);
  });

  it("validates the WS auth message body the same way", () => {
    assert.equal(isValidSecret("s3cr3t", config), true);
    assert.equal(isValidSecret("wrong", config), false);
    assert.equal(isValidSecret("", config), false);
    assert.equal(isValidSecret(undefined, config), false);
    assert.equal(isValidSecret(123, config), false);
    assert.equal(isValidSecret("s3cr3t", { secret: undefined, enforce: false }), false);
  });
});

describe("clientIp", () => {
  it("takes the leftmost X-Forwarded-For entry (Render terminates TLS)", () => {
    assert.equal(clientIp(fakeReq({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }, "10.0.0.2")), "203.0.113.7");
    assert.equal(clientIp(fakeReq({ "x-forwarded-for": ["198.51.100.9", "10.0.0.1"] })), "198.51.100.9");
  });

  it("falls back to the socket address with no forwarded header", () => {
    assert.equal(clientIp(fakeReq({}, "192.0.2.5")), "192.0.2.5");
    assert.equal(clientIp(fakeReq({})), "unknown");
  });
});

describe("TokenBucketLimiter", () => {
  it("allows up to capacity, then denies with a retry delay", () => {
    const limiter = new TokenBucketLimiter(3, 1); // 3 burst, 1/s refill
    const now = 1_000_000;
    assert.equal(limiter.allow("ip:1", now).allowed, true);
    assert.equal(limiter.allow("ip:1", now).allowed, true);
    assert.equal(limiter.allow("ip:1", now).allowed, true);
    const denied = limiter.allow("ip:1", now);
    assert.equal(denied.allowed, false);
    assert.ok(denied.retryAfterMs > 0);
    // Another key is unaffected.
    assert.equal(limiter.allow("ip:2", now).allowed, true);
  });

  it("refills over time", () => {
    const limiter = new TokenBucketLimiter(2, 1);
    const now = 1_000_000;
    limiter.allow("k", now);
    limiter.allow("k", now);
    assert.equal(limiter.allow("k", now).allowed, false);
    // 1.5 s later one token has refilled.
    assert.equal(limiter.allow("k", now + 1500).allowed, true);
    assert.equal(limiter.allow("k", now + 1500).allowed, false);
    // And the bucket never exceeds capacity after a long idle.
    assert.equal(limiter.allow("k", now + 60_000).allowed, true);
    assert.equal(limiter.allow("k", now + 60_000).allowed, true);
    assert.equal(limiter.allow("k", now + 60_000).allowed, false);
  });

  it("prunes buckets idle for over an hour", () => {
    const limiter = new TokenBucketLimiter(2, 1);
    const now = 1_000_000;
    limiter.allow("old", now);
    limiter.allow("new", now + 3_599_000);
    limiter.prune(now + 3_601_000);
    assert.equal(limiter.size, 1);
  });
});
