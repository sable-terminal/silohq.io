// Request rate limits on the public listeners (spec 7.3).
//
// The public API and the staff console: fixed one-minute windows in redis-data, per client
// address and per session, under each listener's own names so the two never share a count.
// The address is a keyed hash, so the key never holds it (spec 13.1). These bound what any
// one client can make the cell do; sign-in, MFA and reset attempts have their own, tighter
// limits in the auth service. Redis unreachable: the request is refused (unavailable),
// like everything else that needs redis-data; no listener runs unmetered.
//
// The directory's login listener runs on the global tier with no redis-data: a fixed
// window per address held in its process (AddressRateLimit), behind the global load
// balancer's own limit.
//
// The public API shows the caller where it stands (Developer Mode, ENG-724): every response carries the tightest window
// the request counted against, in the IETF draft's fields (draft-ietf-httpapi-ratelimit-headers): RateLimit-Limit,
// RateLimit-Remaining, RateLimit-Reset (seconds until the window ends) and RateLimit-Policy (`<limit>;w=<seconds>`). A
// refusal answers 429 with Retry-After, the seconds until the window that refused ends, and the same fields at 0.
//
// Developer Mode's controls (ENG-725): where an organisation sets them, a developer session's requests also count in
// windows for the organisation's credentials and signed-in tools together, the person's, and the credential's or
// sign-in's; and its requests in flight are leased slots per credential or sign-in and per person (developerSlotKeys), held
// until the response closes. These hold beside the cell's own windows, which always apply.

import type { RequestHandler, Response } from 'express';
import type { AdminPortalConfig } from '../config/adminPortal.config.ts';
import type { GatewayConfig } from '../config/gateway.config.ts';
import { developerSlotKeys, rateLimitKeys } from '../infra/keyspaces.infra.ts';
import type { RedisStore } from '../infra/redis.infra.ts';
import { keyedHash } from '../utils/crypto.util.ts';
import { AppError, refuse } from '../utils/errors.util.ts';
import { edgeClientOf } from './clientAddress.middleware.ts';
import { localsOf } from './request.middleware.ts';

/** Where a caller stands in one fixed window. */
export interface RateWindow {
  limit: number;
  remaining: number;
  /** Seconds until the window ends. */
  resetSeconds: number;
  windowSeconds: number;
}

export interface RequestLimiter {
  /** Each returns the window counted, or undefined when nothing was counted; over the limit, each throws rate_limited. */
  perAddress(address: string | undefined): Promise<RateWindow | undefined>;
  perSession(sessionKey: string): Promise<RateWindow>;
  /** Every session and API client of one organisation together (12.4); the staff console has none. */
  perOrganisation(organisationId: string): Promise<RateWindow | undefined>;
}

/** A Developer Mode window (ENG-725): the organisation's developer traffic, a person's, or a credential's or sign-in's. */
export type DeveloperWindow = 'developer_organisation' | 'developer_person' | 'developer_credential';

/** A bound on a Developer Mode subject's requests in flight (ENG-725). */
export interface InFlightBound {
  kind: 'credential' | 'grant' | 'person';
  subjectId: string;
  max: number;
}

export interface EdgeLimiter extends RequestLimiter {
  /** Counts the request in a Developer Mode window; over the limit, throws rate_limited. */
  perDeveloper(window: DeveloperWindow, subject: string, max: number): Promise<RateWindow>;
  /**
   * Holds a slot for the request (its correlation id) under each bound, for at most leaseMs; over any bound, takes none
   * and throws rate_limited. Returns what gives the slots back.
   */
  holdInFlight(organisationId: string, requestId: string, bounds: readonly InFlightBound[], leaseMs: number): Promise<() => Promise<void>>;
}
export type StaffLimiter = RequestLimiter;

interface WindowLimits {
  windowSeconds: number;
  perAddress: number;
  perSession: number;
  perOrganisation?: number;
}

function createLimiter(data: RedisStore, identifierKey: Buffer, limits: WindowLimits,
  names: { code: string; address: string; session: string }): RequestLimiter {
  const count = async (name: string, subject: string, max: number): Promise<RateWindow> => {
    const { value: used, ttlSeconds } = await data.incrementWithTtl(rateLimitKeys, rateLimitKeys.key({ subject, limit: name }), 1,
      { ttlSeconds: limits.windowSeconds });
    const resetSeconds = Math.min(Math.max(1, ttlSeconds), limits.windowSeconds);
    if (used > max) {
      throw new AppError('rate_limited', 'too many requests; wait and try again', {
        code: `${names.code}.rate_limited.${name}`, retryAfterSeconds: resetSeconds, details: { limit: max, windowSeconds: limits.windowSeconds },
      });
    }
    return { limit: max, remaining: max - used, resetSeconds, windowSeconds: limits.windowSeconds };
  };
  return {
    async perAddress(address) {
      if (address === undefined) return undefined;
      return count(names.address, keyedHash(identifierKey, 'client_address', address).toString('hex'), limits.perAddress);
    },
    perSession: (sessionKey) => count(names.session, sessionKey, limits.perSession),
    async perOrganisation(organisationId) {
      return limits.perOrganisation === undefined ? undefined : count(`${names.session}_organisation`, organisationId, limits.perOrganisation);
    },
  };
}

const WORDS: Record<InFlightBound['kind'], string> = { credential: 'this credential', grant: 'this sign-in', person: 'you' };

export function createEdgeLimiter(data: RedisStore, identifierKey: Buffer, limits: GatewayConfig['rateLimits']): EdgeLimiter {
  const base = createLimiter(data, identifierKey, limits, { code: 'gateway', address: 'edge_address', session: 'edge_session' });
  const windowSeconds = limits.windowSeconds;
  // Released: scored at zero, so it no longer counts, and swept at once (as the model gateway's slots).
  const give = async (organisationId: string, bound: InFlightBound, requestId: string): Promise<void> => {
    const key = developerSlotKeys.key(organisationId, { kind: bound.kind, subjectId: bound.subjectId });
    await data.addScored(developerSlotKeys, key, [{ member: requestId, score: 0 }]);
    await data.removeScoredUpTo(developerSlotKeys, key, 0);
  };
  return {
    ...base,
    async perDeveloper(window, subject, max) {
      const { value: used, ttlSeconds } = await data.incrementWithTtl(rateLimitKeys, rateLimitKeys.key({ subject, limit: window }), 1, { ttlSeconds: windowSeconds });
      const resetSeconds = Math.min(Math.max(1, ttlSeconds), windowSeconds);
      if (used > max) {
        throw new AppError('rate_limited', 'too many requests for your organisation\'s Developer Mode limits; wait and try again', {
          code: `gateway.rate_limited.${window}`, retryAfterSeconds: resetSeconds, details: { limit: max, windowSeconds },
        });
      }
      return { limit: max, remaining: max - used, resetSeconds, windowSeconds };
    },
    async holdInFlight(organisationId, requestId, bounds, leaseMs) {
      const held: InFlightBound[] = [];
      const release = async () => { await Promise.all(held.map((bound) => give(organisationId, bound, requestId))); };
      for (const bound of bounds) {
        const key = developerSlotKeys.key(organisationId, { kind: bound.kind, subjectId: bound.subjectId });
        const now = Date.now();
        await data.removeScoredUpTo(developerSlotKeys, key, now);
        await data.addScored(developerSlotKeys, key, [{ member: requestId, score: now + leaseMs }]);
        held.push(bound);
        if (await data.countScored(developerSlotKeys, key, now, Number.POSITIVE_INFINITY) > bound.max) {
          await release();
          throw new AppError('rate_limited', `${WORDS[bound.kind]} already ${bound.kind === 'person' ? 'have' : 'has'} ${bound.max} requests running, the most your organisation allows at once; wait for one to finish`, {
            code: 'developer.concurrency_limit', retryAfterSeconds: 1, details: { limit: bound.max, bound: bound.kind },
          });
        }
      }
      return release;
    },
  };
}

export const createStaffLimiter = (data: RedisStore, identifierKey: Buffer, limits: AdminPortalConfig['rateLimits']): StaffLimiter =>
  createLimiter(data, identifierKey, limits, { code: 'admin_portal', address: 'staff_address', session: 'staff_session' });

const setWindowHeaders = (res: Response, window: RateWindow): void => {
  if (res.headersSent) return;
  res.setHeader('ratelimit-limit', String(window.limit));
  res.setHeader('ratelimit-remaining', String(Math.max(0, window.remaining)));
  res.setHeader('ratelimit-reset', String(window.resetSeconds));
  res.setHeader('ratelimit-policy', `${window.limit};w=${window.windowSeconds}`);
};

/** Shows the window in the RateLimit-* headers when it is the tightest the request has counted against: the fewest left, and of two alike the one ending later. */
export function showWindow(res: Response, window: RateWindow | undefined): void {
  if (window === undefined) return;
  const locals = localsOf(res);
  const shown = locals.rateWindow;
  if (shown !== undefined && (shown.remaining < window.remaining || (shown.remaining === window.remaining && shown.resetSeconds >= window.resetSeconds))) return;
  locals.rateWindow = window;
  setWindowHeaders(res, window);
}

/** A rate limit refusal's window, at 0, for the 429's headers: the edge's error handler shows it. */
export function showRefusedWindow(res: Response, error: AppError): void {
  const limit = error.details['limit'];
  const windowSeconds = error.details['windowSeconds'];
  if (error.category !== 'rate_limited' || typeof limit !== 'number' || typeof windowSeconds !== 'number') return;
  setWindowHeaders(res, { limit, remaining: 0, resetSeconds: error.retryAfterSeconds ?? windowSeconds, windowSeconds });
}

/** The limits per session and per organisation, each window shown. */
export async function limitSession(limiter: RequestLimiter, res: Response, sessionKey: string, organisationId: string): Promise<void> {
  showWindow(res, await limiter.perSession(sessionKey));
  showWindow(res, await limiter.perOrganisation(organisationId));
}

/** The limit per client address; the client is kept for the steps after. */
export function limitPerAddress(limiter: RequestLimiter, trustProxyHops: number): RequestHandler {
  return async (req, res, next) => {
    const client = edgeClientOf(req, trustProxyHops);
    localsOf(res).client = client;
    showWindow(res, await limiter.perAddress(client.address));
    next();
  };
}

const WINDOW_MS = 60_000;
const MAX_TRACKED_ADDRESSES = 100_000;

/** A fixed one-minute window per client address, in this process. */
export class AddressRateLimit {
  private windowStart = 0;
  private readonly counts = new Map<string, number>();
  private readonly perMinute: number;
  private readonly now: () => number;

  constructor(perMinute: number, now: () => number = Date.now) {
    this.perMinute = perMinute;
    this.now = now;
  }

  /**
   * Throws a refusal naming the wait when the address is over its limit. When the table
   * of addresses is full the listener sheds load rather than forget who it limited.
   */
  take(address: string): void {
    const now = this.now();
    if (now - this.windowStart >= WINDOW_MS) {
      this.windowStart = now;
      this.counts.clear();
    }
    const retryAfterSeconds = Math.max(1, Math.ceil((this.windowStart + WINDOW_MS - now) / 1000));
    const count = this.counts.get(address);
    if (count === undefined && this.counts.size >= MAX_TRACKED_ADDRESSES) throw refuse.capacity(retryAfterSeconds);
    if ((count ?? 0) >= this.perMinute) {
      throw new AppError('rate_limited', 'too many requests; wait and try again', {
        code: 'login.rate_limited', retryAfterSeconds, retryable: true,
      });
    }
    this.counts.set(address, (count ?? 0) + 1);
  }
}
