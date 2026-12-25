// What creating an organisation offers and prices is what billing grants and charges (spec 71.2, D76; ENG-744): the
// client's copy of the plans gives the server's prices and allowances for every plan and number of users.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PILOT_TERMS } from '../../server/src/contracts/billing/pilot.contract.ts';
import * as server from '../../server/src/contracts/billing/pricing.contract.ts';
import { PILOT_ENTITLEMENT, planEntitlement } from '../../server/src/services/billing/plans.service.ts';
import {
  allowance, allowanceNote, dailyTokenLimit, PILOT_OFFER, PLAN_IDS, PLAN_ROWS, planRank, PLANS, priceOf, SELF_SERVE,
} from '../src/views/entry/plans.view.ts';

test('the three plans are priced as billing prices them, for every plan and number of users', () => {
  assert.deepEqual([...PLAN_IDS], [...server.PLAN_IDS]);
  assert.deepEqual(JSON.parse(JSON.stringify(PLANS)), JSON.parse(JSON.stringify(server.PLANS)));
  assert.deepEqual({ ...SELF_SERVE }, { ...server.SELF_SERVE });
  for (const plan of PLAN_IDS) {
    assert.equal(planRank(plan), server.planRank(plan));
    for (const seats of [1, 5, 25, 100, 499]) assert.deepEqual(priceOf(plan, seats), server.priceOf(plan, seats), `${plan}, ${seats} users`);
    assert.equal(dailyTokenLimit(PLANS[plan].tokensPerSeat), server.dailyTokenLimit(PLANS[plan].tokensPerSeat));
  }
});

test('£100, £200 and £350 a user a month, paid yearly: Professional recommended', () => {
  assert.deepEqual(PLAN_IDS.map((p) => priceOf(p, 1).totalMinor), [120_000, 240_000, 420_000]);
  assert.deepEqual(PLAN_IDS.filter((p) => PLANS[p].recommended), ['professional']);
  assert.equal(priceOf('professional', 10).totalMinor, 2_400_000);
});

test('what each plan grants is what billing writes', () => {
  for (const plan of PLAN_IDS) {
    const granted = planEntitlement(plan);
    const p = PLANS[plan];
    assert.deepEqual([granted.tokensPerSeatPeriod, granted.dailyTokenLimit, granted.simulationsPerSeatPeriod, granted.connectionsLimit, granted.concurrencyPerPerson, granted.support],
      [p.tokensPerSeat, dailyTokenLimit(p.tokensPerSeat), p.simulationsPerSeat, p.systems, p.concurrencyPerPerson, p.support], plan);
    assert.equal(Number(granted.storageIncludedBytes), p.storageGb * 1024 ** 3);
    assert.equal(Number(granted.computeSecondsPeriod), p.computeHours * 3600);
  }
});

test('the pilot is offered on the terms billing sells it, with what it grants', () => {
  for (const key of ['weeks', 'seats', 'conversionWindowDays', 'feeMinor', 'creditMinor', 'currency', 'invoiceDays'] as const) {
    assert.equal(PILOT_OFFER[key], PILOT_TERMS[key], key);
  }
  assert.equal(PILOT_OFFER.tokensPerSeat, PILOT_ENTITLEMENT.tokensPerSeatPeriod);
  assert.equal(PILOT_OFFER.dailyTokens, PILOT_ENTITLEMENT.dailyTokenLimit);
  assert.equal(PILOT_OFFER.simulationsPerSeat, PILOT_ENTITLEMENT.simulationsPerSeatPeriod);
  assert.equal(PILOT_OFFER.connections, PILOT_ENTITLEMENT.connectionsLimit ?? null);
  assert.deepEqual([...PILOT_OFFER.capabilities].sort(), [...(PILOT_ENTITLEMENT.capabilities as string[])].sort());
});

test('the plan table: the three plans, the pilot\'s and Enterprise\'s terms', () => {
  const row = (value: string) => PLAN_ROWS.find((r) => r.value === value)!;
  assert.deepEqual(PLAN_ROWS.map((r) => r.value), ['starter', 'professional', 'business', 'pilot', 'enterprise']);
  assert.deepEqual(PLAN_ROWS.slice(0, 3).map((r) => r.tag), ['£100 per user a month', '£200 per user a month', '£350 per user a month']);
  assert.equal(row('professional').recommended, true);
  assert.equal(row('pilot').tag, '£7,500 + VAT');
  assert.equal(row('pilot').about, '8 weeks, 5 seats, Enterprise features');
  assert.deepEqual(PLAN_ROWS.map((r) => [allowance(r.connections), allowance(r.tokensPerSeat), allowance(r.simulationsPerSeat)]), [
    ['5', '1,000', '5'], ['20', '2,500', '15'], ['50', '5,000', '30'], ['Unlimited', '2,500', '15'], ['Unlimited', 'Agreed', 'Agreed'],
  ]);
  assert.equal(allowanceNote(), "Plans are paid yearly, plus VAT. Tokens and simulations are each person's, every month, with top-ups when you need more. Each person may use up to 4% of their month's tokens a day, and at least 20.");
});
