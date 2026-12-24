// The guard in front of a sign-in (services/auth/guard.service.ts), against redis-data: a login's limit counts every
// attempt; a machine credential's counts only its failures, refusing without counting while they are used up, so its
// routine successes never lock it out (ENG-742).

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { connectRedis, type RedisStore } from '../../src/infra/redis.infra.ts';
import { createGuard, type Guard } from '../../src/services/auth/guard.service.ts';
import { isAppError } from '../../src/utils/errors.util.ts';
import { LOCAL } from '../infra/services.helper.ts';

let data: RedisStore;
let guard: Guard;

const code = async (attempt: Promise<void>): Promise<string | undefined> => {
  try {
    await attempt;
    return undefined;
  } catch (error) {
    assert.ok(isAppError(error));
    return error.code;
  }
};

before(async () => {
  data = await connectRedis('data', { data: `${LOCAL.redisUrl}/1` } as never);
  guard = createGuard(randomBytes(32), data);
});

after(async () => {
  await data?.close();
});

test('a login\'s limit counts every attempt, and refuses once it is used up', async () => {
  const subject = randomUUID();
  for (let i = 0; i < 3; i += 1) assert.equal(await code(guard.limit('t_login', subject, 3, 60)), undefined);
  assert.equal(await code(guard.limit('t_login', subject, 3, 60)), 'auth.rate_limited.t_login');
});

test('a credential\'s failures alone are counted: refused while they are used up, however often it succeeded (ENG-742)', async () => {
  const subject = randomUUID();
  // Checking never counts: a credential used a thousand times is not refused.
  for (let i = 0; i < 1000; i += 1) await guard.refuseIfOver('t_exchange', subject, 10, 60);
  for (let i = 0; i < 9; i += 1) await guard.countFailure('t_exchange', subject, 60);
  assert.equal(await code(guard.refuseIfOver('t_exchange', subject, 10, 60)), undefined, 'nine failures leave it usable');
  await guard.countFailure('t_exchange', subject, 60);
  assert.equal(await code(guard.refuseIfOver('t_exchange', subject, 10, 60)), 'auth.rate_limited.t_exchange', 'the tenth uses the limit up');
  assert.equal(await code(guard.refuseIfOver('t_exchange', randomUUID(), 10, 60)), undefined, 'another credential is not affected');
});
