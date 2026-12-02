/**
 * Relay auth + rate limiting (B-001).
 *
 * The relay is the app's sole live feed, so the rollout is zero-downtime by
 * design and happens in two operational steps:
 *
 *   1. THIS BRANCH — optional secret, no enforcement. Set TV_RELAY_SECRET on
 *      the relay and VITE_TV_RELAY_SECRET on the app; the app sends the
 *      secret (header on REST, `{"type":"auth"}` message on WS) and the
 *      relay rate-limits unauthenticated traffic. Nothing is rejected for
 *      lacking the secret yet, so the feed cannot break while the secret
 *      propagates.
 *   2. FOLLOW-UP — flip enforcement on (TV_RELAY_ENFORCE_AUTH=1 on the
 *      relay, then redeploy). From then on, TV-backed routes and WS
 *      subscribes require the secret; /health stays open (Render's health
 *      check and the UptimeRobot keep-alive must point at /health, not
 *      /quotes, once enforcement is on).
 *
 * Rate limits are sized from the app's measured traffic (2 Dec 2026):
 * one tab polls /quotes batched once per 10 s (~6 req/min steady) and a
 * cold start bursts ~15–25 requests (symbol resolves + history + quotes);
 * three tabs on one IP stay under ~30 req/min steady. The unauthenticated
 * bucket (60 tokens, 2/s refill = 120/min) fits a three-tab cold start
 * with headroom and still stops sustained scraping (60 fast requests,
 * then 2/s). Authenticated traffic gets a far higher bucket (600/min) —
 * far above any plausible app traffic, still bounding a leaked secret.
 * WS: 20 new connections/min per IP (reconnect storms fit; floods do
 * not), max 32 subscribes per connection (the app's interest union is
 * ~17–20 symbols).
 *
 * This module is pure (no server, no sockets) so the rate limiter and the
 * secret check are unit-testable without starting the relay.
 */

import { timingSafeEqual as cryptoTimingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

export const RELAY_SECRET_HEADER = "x-relay-secret";

export interface RelayAuthConfig {
  /** Shared secret; undefined means the relay is open (today's behaviour). */
  secret: string | undefined;
  /** True only when TV_RELAY_ENFORCE_AUTH=1 AND a secret is set. */
  enforce: boolean;
}

export function readRelayAuthConfig(env: NodeJS.ProcessEnv = process.env): RelayAuthConfig {
  const secret = env.TV_RELAY_SECRET?.trim() || undefined;
  return { secret, enforce: env.TV_RELAY_ENFORCE_AUTH === "1" && secret !== undefined };
}

/** "off" (no secret) / "optional" (secret set, enforcement off) / "enforced". */
export function relayAuthMode(config: RelayAuthConfig): "off" | "optional" | "enforced" {
  if (!config.secret) return "off";
  return config.enforce ? "enforced" : "optional";
}

/** Constant-time compare; false on length mismatch (never throws). */
export function timingSafeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return cryptoTimingSafeEqual(ab, bb);
}

export function requestSecret(req: IncomingMessage): string | undefined {
  const raw = req.headers[RELAY_SECRET_HEADER];
  if (typeof raw !== "string") return undefined;
  const value = raw.trim();
  return value === "" ? undefined : value;
}

export function isAuthenticatedRequest(req: IncomingMessage, config: RelayAuthConfig): boolean {
  if (!config.secret) return false;
  const presented = requestSecret(req);
  return presented !== undefined && timingSafeEqual(presented, config.secret);
}

/** Same check for a WS `{"type":"auth","secret":...}` message body. */
export function isValidSecret(presented: unknown, config: RelayAuthConfig): boolean {
  return (
    config.secret !== undefined &&
    typeof presented === "string" &&
    presented !== "" &&
    timingSafeEqual(presented, config.secret)
  );
}

/**
 * Client IP for rate limiting. Render terminates TLS in front of the
 * service, so the real client is the leftmost X-Forwarded-For entry;
 * fall back to the socket address (direct / local dev).
 */
export function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  if (first) return first;
  return req.socket.remoteAddress ?? "unknown";
}

export interface AllowResult {
  allowed: boolean;
  /** Milliseconds until one token is available (0 when allowed). */
  retryAfterMs: number;
}

/**
 * In-memory token bucket, one bucket per key. Unbounded key growth is
 * capped by pruning idle buckets (see prune()).
 */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, { tokens: number; updatedAtMs: number }>();

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
  ) {}

  allow(key: string, nowMs = Date.now()): AllowResult {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAtMs: nowMs };
      this.buckets.set(key, bucket);
    }
    const elapsedSec = Math.max(0, (nowMs - bucket.updatedAtMs) / 1000);
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSec);
    bucket.updatedAtMs = nowMs;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return { allowed: true, retryAfterMs: 0 };
    }
    const retryAfterMs = Math.ceil(((1 - bucket.tokens) / this.refillPerSec) * 1000);
    return { allowed: false, retryAfterMs };
  }

  /** Drop buckets idle for over an hour so the map cannot grow forever. */
  prune(nowMs = Date.now()): void {
    for (const [key, bucket] of this.buckets) {
      if (nowMs - bucket.updatedAtMs > 3_600_000) this.buckets.delete(key);
    }
  }

  /** Test hook: how many buckets are tracked. */
  get size(): number {
    return this.buckets.size;
  }
}

/** Unauthenticated REST traffic: 60-token burst, 120/min sustained. */
export const UNAUTHENTICATED_REST_LIMITER = (): TokenBucketLimiter => new TokenBucketLimiter(60, 2);
/** Authenticated REST traffic: 120-token burst, 600/min sustained. */
export const AUTHENTICATED_REST_LIMITER = (): TokenBucketLimiter => new TokenBucketLimiter(120, 10);
/** New WS connections per IP: 20-token burst, 20/min sustained. */
export const WS_CONNECT_LIMITER = (): TokenBucketLimiter => new TokenBucketLimiter(20, 1 / 3);

/** Max live subscribes per WS connection (app interest union is ~17–20). */
export const MAX_SUBSCRIBES_PER_CONNECTION = 32;
