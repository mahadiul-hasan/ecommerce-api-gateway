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
 * Redis-backed fixed-window limiter: INCR + EXPIRE per minute bucket.
 * Fails OPEN on Redis errors (logs once) so a Redis outage can never take
 * the gateway down; limits simply stop being enforced until Redis returns.
 */
export class RedisRateLimiter implements RateLimiter {
  private client: import("ioredis").Redis | null = null;
  private warned = false;

  constructor(
    private readonly redisUrl: string,
    private readonly limitPerMinute: number,
  ) {}

  private async redis(): Promise<import("ioredis").Redis> {
    if (!this.client) {
      const { Redis } = await import("ioredis");
      this.client = new Redis(this.redisUrl, {
        maxRetriesPerRequest: 1,
        connectTimeout: 3000,
        enableOfflineQueue: false,
        lazyConnect: true,
      });
      this.client.on("error", () => {
        if (!this.warned) {
          this.warned = true;
          console.warn("rate limiter: Redis unavailable, failing open");
        }
      });
    }
    return this.client;
  }

  async consume(key: string): Promise<boolean> {
    try {
      const redis = await this.redis();
      const bucket = Math.floor(Date.now() / 60_000);
      const redisKey = `ratelimit:${key}:${bucket}`;
      const count = await redis.incr(redisKey);
      if (count === 1) await redis.expire(redisKey, 60);
      return count <= this.limitPerMinute;
    } catch {
      if (!this.warned) {
        this.warned = true;
        console.warn("rate limiter: Redis error, failing open");
      }
      return true;
    }
  }
}

export function createRateLimiter(redisUrl: string | null, limitPerMinute: number): RateLimiter {
  return redisUrl
    ? new RedisRateLimiter(redisUrl, limitPerMinute)
    : new InMemoryRateLimiter(limitPerMinute);
}
