/**
 * In-Memory Sliding-Window Rate Limiter
 *
 * State Invariants:
 * - Tracks request timestamps per key within a bounded window (`windowMs`) and rejects once count >= `maxRequests`.
 * - Periodically prunes expired buckets so memory stays bounded during multi-day school uptime.
 *
 * Ownership & Boundaries:
 * - Express middleware factory only; does not depend on external Redis or SQLite state.
 *
 * Concurrency & Performance:
 * - O(k) per check where k <= maxRequests (typically <= 60).
 *
 * Non-Goals / Anti-Patterns:
 * - Not designed for multi-node horizontal clusters (single-process school deployment).
 */

import type { Request, Response, NextFunction, RequestHandler } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const buckets = new Map<string, number[]>();
  const keyGen = options.keyGenerator ?? ((req: Request) => req.ip || 'unknown');
  const message =
    options.message ?? 'Too many requests in a short period. Please pause a moment and try again.';

  let checksSinceCleanup = 0;

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const cutoff = now - options.windowMs;
    const key = keyGen(req);

    const existing = buckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= options.maxRequests) {
      const oldest = recent[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: message, retryAfterSec });
      return;
    }

    recent.push(now);
    buckets.set(key, recent);

    checksSinceCleanup += 1;
    if (checksSinceCleanup >= 200) {
      checksSinceCleanup = 0;
      for (const [k, list] of buckets.entries()) {
        const filtered = list.filter((ts) => ts > cutoff);
        if (filtered.length === 0) buckets.delete(k);
        else buckets.set(k, filtered);
      }
    }

    next();
  };
}
