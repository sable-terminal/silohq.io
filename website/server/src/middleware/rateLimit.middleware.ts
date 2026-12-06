// A limit on requests from one address in a window, kept in memory: enough to stop a form being flooded from one place.
// The address is the client's as the trusted proxies report it (TRUST_PROXY_HOPS).

import type { RequestHandler } from 'express';
import { AppError } from '../utils/errors.util.ts';

export function rateLimit({ limit, windowMs }: { limit: number; windowMs: number }): RequestHandler {
  const seen = new Map<string, number[]>();
  return (req, _res, next) => {
    const key = req.ip ?? 'unknown';
    const now = Date.now();
    const recent = (seen.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      next(new AppError('rate_limited', 'too many requests from here: please try again later', 'request.rate_limited'));
      return;
    }
    recent.push(now);
    seen.set(key, recent);
    if (seen.size > 10_000) for (const [k, times] of seen) if (times.every((t) => now - t >= windowMs)) seen.delete(k);
    next();
  };
}
