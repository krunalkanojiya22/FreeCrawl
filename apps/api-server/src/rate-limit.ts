/**
 * Per-key token buckets: each key may make `limit` requests per `windowMs`,
 * refilled smoothly rather than all at once when a window ends, so a
 * client cannot double its rate by bursting across a window boundary.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly perMs: number;

  constructor(
    /** Requests per window; 0 turns the limit off. */
    readonly limit: number,
    windowMs: number,
    private readonly now: () => number = Date.now,
  ) {
    this.perMs = limit / windowMs;
  }

  get enabled(): boolean {
    return this.limit > 0;
  }

  /**
   * Takes one request from `key`'s allowance. Returns whether it may go
   * ahead, what is left, and, when refused, how many seconds until the
   * next request is allowed.
   */
  take(key: string): { ok: boolean; remaining: number; retryAfterSec: number } {
    if (!this.enabled) return { ok: true, remaining: Infinity, retryAfterSec: 0 };
    const now = this.now();
    const b = this.buckets.get(key) ?? { tokens: this.limit, at: now };
    b.tokens = Math.min(this.limit, b.tokens + (now - b.at) * this.perMs);
    b.at = now;
    this.buckets.set(key, b);
    if (b.tokens >= 1) {
      b.tokens -= 1;
      return { ok: true, remaining: Math.floor(b.tokens), retryAfterSec: 0 };
    }
    return {
      ok: false,
      remaining: 0,
      // Rounded to the millisecond first, so float error cannot add a second.
      retryAfterSec: Math.max(1, Math.ceil(Math.round((1 - b.tokens) / this.perMs) / 1000)),
    };
  }
}
