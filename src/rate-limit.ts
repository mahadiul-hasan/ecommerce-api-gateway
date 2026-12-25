// Rate limiting skeleton: fixed window per key (user id when signed in,
// else client IP). Production uses Redis so limits hold across gateway
// replicas; the in-memory fallback is for local development / single node
// and is NOT correct behind a load balancer.

export interface RateLimiter {
  /** Returns true when the request is allowed. */
  consume(key: string): Promise<boolean>;
}

export class InMemoryRateLimiter implements RateLimiter {
  private readonly hits = new Map<string, { count: number; windowStart: number }>();

  constructor(
    private readonly limitPerMinute: number,
    private readonly windowMs = 60_000,
  ) {}

  async consume(key: string): Promise<boolean> {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      this.hits.set(key, { count: 1, windowStart: now });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limitPerMinute;
  }
}

/**
 * Redis-backed limiter placeholder. Implement with INCR + EXPIRE (or a Lua
 * script for atomicity) once REDIS_URL is provisioned; the interface above
 * keeps call sites unchanged.
 */
export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redisUrl: string,
    private readonly limitPerMinute: number,
  ) {}

  async consume(_key: string): Promise<boolean> {
    // TODO(phase-1): connect a Redis client and run:
    //   count = INCR ratelimit:{key}:{minuteBucket}
    //   if count == 1: EXPIRE ratelimit:{key}:{minuteBucket} 60
    //   allow = count <= limitPerMinute
    throw new Error(
      `RedisRateLimiter not implemented yet (limit ${this.limitPerMinute}/min, ${this.redisUrl ? "REDIS_URL set" : "REDIS_URL missing"})`,
    );
  }
}

export function createRateLimiter(redisUrl: string | null, limitPerMinute: number): RateLimiter {
  return redisUrl
    ? new RedisRateLimiter(redisUrl, limitPerMinute)
    : new InMemoryRateLimiter(limitPerMinute);
}
