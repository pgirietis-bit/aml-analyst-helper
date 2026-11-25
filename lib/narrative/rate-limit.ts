// A simple per-user rate limit for /api/narrative, kept in server memory.
//
// Limits: each server instance counts on its own and forgets on restart, so this is a brake for the
// demo, not a guarantee. The hard ceiling is the credit limit on the OpenRouter key. A shared limit
// (a Supabase table) comes with the investigation log.

export const NARRATIVE_RATE_LIMIT = Object.freeze({ maxRequests: 10, windowMs: 10 * 60 * 1000 });

export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number = NARRATIVE_RATE_LIMIT.maxRequests,
    private readonly windowMs: number = NARRATIVE_RATE_LIMIT.windowMs,
  ) {}

  /** Records a request and returns true if the user is still within the limit. */
  allow(userId: string, now: number = Date.now()): boolean {
    const recent = (this.hits.get(userId) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.maxRequests) {
      this.hits.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(userId, recent);
    // Keep the map small: drop users with no recent requests.
    if (this.hits.size > 1_000) {
      for (const [id, times] of this.hits) if (times.every((t) => now - t >= this.windowMs)) this.hits.delete(id);
    }
    return true;
  }
}
