// What creating an organisation offers and prices is what billing grants and charges (spec 71.2,
// D76, D301): the client's copy of the pricing gives the server's prices for every choice.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PILOT_TERMS } from '../../server/src/contracts/billing/pilot.contract.ts';
import * as server from '../../server/src/contracts/billing/pricing.contract.ts';
import { businessEntitlement, PILOT_ENTITLEMENT } from '../../server/src/services/billing/plans.service.ts';
import {
  allowance, allowanceNote, BUSINESS, dailyTokenLimit, PILOT_OFFER, PLAN_ROWS, priceOf, seatDiscountPercent, unitPrices,
} from '../src/views/entry/plans.view.ts';

test('Business is priced as billing prices it, for every choice, term and seat discount', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(BUSINESS)), JSON.parse(JSON.stringify(server.BUSINESS_PRICING)));
  for (const seats of [1, 5, 24, 25, 99, 100, 249, 250, 499]) {
    assert.equal(seatDiscountPercent(seats), server.seatDiscountPercent(seats), `${seats} seats`);
    for (const term of ['monthly', 'annual'] as const) {
      assert.deepEqual(unitPrices(term, seats), server.unitPrices(term, seats), `${term}, ${seats} seats`);
      for (const tokensPerSeat of BUSINESS.tokenChoices) {
        for (const simulationsPerSeat of BUSINESS.simulationChoices) {
          const s = { seats, tokensPerSeat, simulationsPerSeat, systems: 7 };
          assert.deepEqual(priceOf(s, term), server.priceOf(s, term));
        }
      }
    }
  }
  for (const tokens of BUSINESS.tokenChoices) assert.equal(dailyTokenLimit(tokens), server.dailyTokenLimit(tokens));
});

test('the old plans\' prices still hold at their allowances: £29 and £79 a person, before systems', () => {
  const perPerson = (tokensPerSeat: number, simulationsPerSeat: number) =>
    priceOf({ seats: 1, tokensPerSeat, simulationsPerSeat, systems: 1 }, 'monthly').totalMinor - BUSINESS.systemMinor;
  assert.equal(perPerson(300, 0), 2_900, 'Standard\'s');
  assert.equal(perPerson(1_000, 5), 7_900, 'Business\'s');
});

test('what a Business choice grants is what billing writes', () => {
  const granted = businessEntitlement({ tokensPerSeat: 2_000, simulationsPerSeat: 10, systems: 22 });
  assert.deepEqual([granted.tokensPerSeatPeriod, granted.dailyTokenLimit, granted.simulationsPerSeatPeriod, granted.connectionsLimit, granted.capabilities],
    [2_000, dailyTokenLimit(2_000), 10, 22, ['sso']]);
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

test('the plan table: the most Business may choose, the pilot\'s and Enterprise\'s terms', () => {
  const row = (value: string) => PLAN_ROWS.find((r) => r.value === value)!;
  assert.deepEqual(PLAN_ROWS.map((r) => r.value), ['business', 'pilot', 'enterprise']);
  assert.equal(row('pilot').tag, '£7,500 + VAT');
  assert.equal(row('pilot').about, '8 weeks, 5 seats, Enterprise features');
  assert.deepEqual(PLAN_ROWS.map((r) => [allowance(r.connections), allowance(r.tokensPerSeat), allowance(r.simulationsPerSeat)]), [
    ['≤ 50', '≤ 5,000', '≤ 50'], ['Unlimited', '1,000', '5'], ['Unlimited', 'Agreed', 'Agreed'],
  ]);
  assert.equal(allowanceNote(), "Tokens and simulations are each person's, every month. Each person may use up to 4% of their month's tokens a day, and at least 20.");
});
