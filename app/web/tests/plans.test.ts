// What creating an organisation says each plan gives is what billing grants (spec 71.2, D76).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PILOT_TERMS } from '../../server/src/contracts/billing/pilot.contract.ts';
import { PILOT_ENTITLEMENT, PLAN_ENTITLEMENTS } from '../../server/src/services/billing/plans.service.ts';
import { PILOT_OFFER, pilotLine, PLANS, planLine } from '../src/views/entry/plans.view.ts';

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

test('a plan is told in one line under its name', () => {
  assert.equal(planLine(PLANS.business), '15 connected systems · 1,000 tokens a person each month, up to 40 a day · 5 simulations a person each month · single sign-on');
  assert.equal(planLine(PLANS.standard), '5 connected systems · 300 tokens a person each month, up to 20 a day');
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
  assert.equal(pilotLine(), '8 weeks · 5 seats · Enterprise features · £7,500 + VAT, credited against your first year if you choose a plan within 30 days of its end');
});

