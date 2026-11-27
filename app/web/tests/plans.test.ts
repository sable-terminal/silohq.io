// What creating an organisation says each plan gives is what billing grants (spec 71.2, D76).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PILOT_TERMS } from '../../server/src/contracts/billing/pilot.contract.ts';
import { PILOT_ENTITLEMENT, PLAN_ENTITLEMENTS } from '../../server/src/services/billing/plans.service.ts';
import { allowance, allowanceNote, PILOT_OFFER, PLAN_ROWS, PLANS } from '../src/views/entry/plans.view.ts';

test('each self-serve plan offers what billing grants', () => {
  assert.deepEqual(Object.keys(PLANS).sort(), Object.keys(PLAN_ENTITLEMENTS).sort());
  for (const [plan, offer] of Object.entries(PLANS)) {
    const granted = PLAN_ENTITLEMENTS[plan as keyof typeof PLAN_ENTITLEMENTS];
    assert.equal(offer.connections, granted.connectionsLimit, `${plan} connections`);
    assert.equal(offer.tokensPerSeat, granted.tokensPerSeatPeriod, `${plan} tokens a month`);
    assert.equal(offer.dailyTokens, granted.dailyTokenLimit, `${plan} tokens a day`);
    assert.equal(offer.simulationsPerSeat, granted.simulationsPerSeatPeriod, `${plan} simulations`);
    assert.equal(offer.sso, (granted.capabilities as readonly string[]).includes('sso'), `${plan} single sign-on`);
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

test('the plan table compares the plans by what billing grants, column by column', () => {
  const row = (value: string) => PLAN_ROWS.find((r) => r.value === value)!;
  assert.deepEqual(PLAN_ROWS.map((r) => r.value), ['standard', 'business', 'pilot', 'enterprise']);
  for (const plan of ['standard', 'business'] as const) {
    const granted = PLAN_ENTITLEMENTS[plan];
    assert.equal(row(plan).connections, granted.connectionsLimit, `${plan} connections`);
    assert.equal(row(plan).tokensPerSeat, granted.tokensPerSeatPeriod, `${plan} tokens`);
    assert.equal(row(plan).simulationsPerSeat, granted.simulationsPerSeatPeriod, `${plan} simulations`);
  }
  assert.equal(row('pilot').connections, PILOT_ENTITLEMENT.connectionsLimit ?? null);
  assert.equal(row('pilot').tokensPerSeat, PILOT_ENTITLEMENT.tokensPerSeatPeriod);
  assert.equal(row('pilot').tag, '£7,500 + VAT');
  assert.equal(row('pilot').about, '8 weeks, 5 seats, Enterprise features');
  assert.deepEqual(PLAN_ROWS.map((r) => [allowance(r.connections), allowance(r.tokensPerSeat), allowance(r.simulationsPerSeat)]), [
    ['5', '300', '—'], ['15', '1,000', '5'], ['Unlimited', '1,000', '5'], ['Unlimited', 'Agreed', 'Agreed'],
  ]);
  assert.equal(allowanceNote(), "Tokens and simulations are each person's, every month. Tokens are also capped at 20 a day on Standard and 40 on Business and the pilot.");
});
