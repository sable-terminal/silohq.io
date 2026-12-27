// Auto top-up's purchase (spec 73.4), asked by metering when a charge would be refused and
// the membership has auto top-up on. Billing charges the organisation's payment method at the
// top-up price (£20 per 100 tokens), then has metering credit the membership as an automatic
// purchase. Bounded: at most BILLING_AUTO_TOPUPS_PER_DAY top-ups per membership per day, so a
// runaway loop cannot spend without limit. Refusals name why: no payment method, a declined
// payment, or the day's limit.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/** Top-up is £20 per 100 tokens (spec 73.4), in pence, whatever the plan. */
export const TOKEN_TOPUP_PENCE_PER_HUNDRED = 2_000;

/** Pounds as whole tokens at the top-up price (ENG-763: the AI engineer's monthly limit is set in pounds). */
export const tokensForPounds = (pounds: number): number => Math.floor((pounds * 100 * 100) / TOKEN_TOPUP_PENCE_PER_HUNDRED);

/** Tokens as pounds at the top-up price, to the penny. */
export const poundsForTokens = (tokens: number): string => ((tokens * TOKEN_TOPUP_PENCE_PER_HUNDRED) / 100 / 100).toFixed(2);

/** The first instant of the calendar month (UTC) a moment is in: where a monthly limit starts again. */
export const monthStart = (at: Date): string => new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1)).toISOString();

export const autoTopUp = defineContract({
  service: 'billing', name: 'autoTopUp', method: 'POST', path: '/v1/auto-topups', callers: ['metering'],
  // The purchase id is derived from requestKey, and every provider call is keyed from it: a
  // retry finds the same payment and credits once.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    membershipId: z.uuid(),
    tokens: z.int().min(100).max(1_000).refine((n) => n % 100 === 0, 'tokens are bought in hundreds'),
    requestKey: z.string().regex(/^[A-Za-z0-9_.:-]{1,240}$/),
  }),
  response: z.object({ purchaseId: z.uuid(), tokens: z.int(), amount: z.string(), currency: z.string() }),
  status: 201,
  maxBodyBytes: 1_024,
});
