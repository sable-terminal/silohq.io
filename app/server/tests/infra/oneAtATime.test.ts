// A transaction's connection runs one statement at a time (postgres.infra oneAtATime): work that asks several queries at
// once has them run in turn, in the order asked, each answering its own caller, a failure only its own.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { oneAtATime, type Queryable } from '../../src/infra/postgres.infra.ts';

test('several queries asked at once run one at a time, in order; each answers its own caller, a failure only its own', async () => {
  let inFlight = 0;
  let most = 0;
  const order: string[] = [];
  const client = {
    query: async (text: string) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      order.push(text);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (text === 'bad') throw new Error('refused');
      return { rows: [{ text }] };
    },
  } as unknown as Queryable;
  const db = oneAtATime(client);
  const results = await Promise.allSettled([db.query('a'), db.query('bad'), db.query('c')]);
  assert.equal(most, 1, 'never two at once');
  assert.deepEqual(order, ['a', 'bad', 'c']);
  assert.deepEqual(results.map((r) => (r.status === 'fulfilled' ? (r.value as { rows: { text: string }[] }).rows[0]!.text : (r.reason as Error).message)), ['a', 'refused', 'c']);
});
