// What stands in front of a login: keyed hashes of who is asking (so a client address or
// an email address is comparable without being stored, spec 13.1) and fixed-window rate
// limits in redis-data, keyed by those hashes.

import { rateLimitKeys } from '../../infra/keyspaces.infra.ts';
import type { RedisStore } from '../../infra/redis.infra.ts';
import { keyedHash } from '../../utils/crypto.util.ts';
import { normaliseEmail } from '../../utils/email.util.ts';
import { AppError } from '../../utils/errors.util.ts';

export interface Guard {
  addressHash(address: string | undefined): Buffer | undefined;
  userAgentHash(userAgent: string | undefined): Buffer | undefined;
  emailHash(email: string): Buffer;
  /** Counts one attempt against a limit; refuses with a retry time once it is used up. */
  limit(name: string, subject: Buffer | string, max: number, windowSeconds: number): Promise<void>;
  /**
   * Refuses, counting nothing, while failures against a limit are used up (ENG-742): for a machine's credential, whose
   * successful exchanges are routine and must not count as guessing. countFailure counts one.
   */
  refuseIfOver(name: string, subject: Buffer | string, max: number, windowSeconds: number): Promise<void>;
  countFailure(name: string, subject: Buffer | string, windowSeconds: number): Promise<void>;
}

export function createGuard(identifierKey: Buffer, data: RedisStore): Guard {
  return {
    addressHash: (address) => (address === undefined ? undefined : keyedHash(identifierKey, 'client_address', address)),
    userAgentHash: (userAgent) => (userAgent === undefined ? undefined : keyedHash(identifierKey, 'user_agent', userAgent)),
    emailHash: (email) => keyedHash(identifierKey, 'email', normaliseEmail(email)),
    async limit(name, subject, max, windowSeconds) {
      const count = await data.increment(rateLimitKeys, keyOf(name, subject), 1, { ttlSeconds: windowSeconds });
      if (count > max) throw tooMany(name, max, windowSeconds);
    },
    async refuseIfOver(name, subject, max, windowSeconds) {
      if (await data.readCounter(rateLimitKeys, keyOf(name, subject)) >= max) throw tooMany(name, max, windowSeconds);
    },
    async countFailure(name, subject, windowSeconds) {
      await data.increment(rateLimitKeys, keyOf(name, subject), 1, { ttlSeconds: windowSeconds });
    },
  };
}

const keyOf = (name: string, subject: Buffer | string) =>
  rateLimitKeys.key({ subject: typeof subject === 'string' ? subject : subject.toString('hex'), limit: name });

const tooMany = (name: string, max: number, windowSeconds: number) => new AppError('rate_limited', 'too many attempts; wait and try again', {
  code: `auth.rate_limited.${name}`, retryAfterSeconds: windowSeconds, details: { limit: max },
});
