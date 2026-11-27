// What creating an organisation says each plan gives is what billing grants (spec 71.2, D76).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLAN_ENTITLEMENTS } from '../../server/src/services/billing/plans.service.ts';
import { PLANS, planFeatures } from '../src/views/entry/plans.view.ts';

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

test('a plan is described a line for each thing it gives', () => {
  assert.deepEqual(planFeatures(PLANS.business), [
    'Up to 15 connected systems',
    '1,000 tokens a person each month, up to 40 a day',
    '5 scenario simulations a person each month',
    'Single sign-on through your identity provider',
  ]);
  assert.equal(planFeatures(PLANS.standard).length, 2);
});
