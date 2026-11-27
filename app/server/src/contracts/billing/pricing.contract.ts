// The self-serve plan's price (decision 2026-11-27, D301, amending spec 71.2, 72.1 and 73.3):
// one plan, Business, whose customer chooses how many systems it connects and how many tokens
// and simulations each person gets a month; the price follows from those and the seats. There
// is no Standard plan. Sign-up, billing and the web client all price from this (the web
// client's copy is checked against it by its plans test), so the price a person is shown is
// the price the provider charges.
//
// The figures are set so that the old plans' points still hold: 300 tokens and no simulations
// is £29 a person, Standard's price; 1,000 tokens and 5 simulations is £79, Business's. A
// connected system's price had no figure before. All are untested with customers.

import { z } from 'zod';

/** What is chosen. Tokens and simulations are each person's, every month (73.3: they never pool). */
export interface Selection {
  seats: number;
  tokensPerSeat: number;
  simulationsPerSeat: number;
  systems: number;
}

export type Term = 'monthly' | 'annual';
export type PriceItem = 'seats' | 'tokens' | 'simulations' | 'systems';

export const BUSINESS_PRICING = {
  currency: 'GBP',
  /** A person a month, before the seat discount (72.1). */
  seatMinor: 1_400,
  /** Each 100 tokens a person gets a month. */
  tokensPerHundredMinor: 500,
  /** Each simulation a person gets a month. */
  simulationMinor: 300,
  /** Each connected system, for the organisation, a month. */
  systemMinor: 2_000,
  /** Annual (72.1): two months free on everything, and a further 20% off the seat price. */
  annualMonthsCharged: 10,
  annualSeatDiscountPercent: 20,
  tokenChoices: [300, 500, 1_000, 2_000, 3_000, 5_000],
  simulationChoices: [0, 5, 10, 25, 50],
  systemsMin: 1,
  systemsMax: 50,
  /** 500 and above is quoted (72.1). */
  seatsMax: 499,
  /** What sign-up starts from, and what the pilot gives each person. */
  defaults: { tokensPerSeat: 1_000, simulationsPerSeat: 5, systems: 15 },
} as const;

/** Spec 72.1's ladder, on the seat price only: never on tokens, simulations or systems. */
export function seatDiscountPercent(seats: number): number {
  if (seats >= 250) return 30;
  if (seats >= 100) return 20;
  if (seats >= 25) return 10;
  return 0;
}

/** Each item's price for one unit over the term's interval (a month, or a year), for this many seats. */
export function unitPrices(term: Term, seats: number): Record<PriceItem, number> {
  const p = BUSINESS_PRICING;
  const months = term === 'annual' ? p.annualMonthsCharged : 1;
  const seatOff = (100 - seatDiscountPercent(seats)) * (term === 'annual' ? 100 - p.annualSeatDiscountPercent : 100);
  return {
    seats: Math.round((p.seatMinor * months * seatOff) / 10_000),
    tokens: p.tokensPerHundredMinor * months,
    simulations: p.simulationMinor * months,
    systems: p.systemMinor * months,
  };
}

/** How many units of each item a selection buys: tokens in hundreds, both per-person items times the seats. */
export function quantities(s: Selection): Record<PriceItem, number> {
  return { seats: s.seats, tokens: (s.seats * s.tokensPerSeat) / 100, simulations: s.seats * s.simulationsPerSeat, systems: s.systems };
}

export interface PriceLine { item: PriceItem; quantity: number; unitMinor: number; totalMinor: number }

/** The price of a selection over its term's interval, item by item, before VAT. */
export function priceOf(s: Selection, term: Term): { lines: PriceLine[]; totalMinor: number; interval: 'month' | 'year' } {
  const units = unitPrices(term, s.seats);
  const counts = quantities(s);
  const lines = (['seats', 'tokens', 'simulations', 'systems'] as const).map((item) => ({
    item, quantity: counts[item], unitMinor: units[item], totalMinor: counts[item] * units[item],
  }));
  return { lines, totalMinor: lines.reduce((sum, l) => sum + l.totalMinor, 0), interval: term === 'annual' ? 'year' : 'month' };
}

/** A person's daily token limit (73.3): 4% of their month's tokens, and never under 20. */
export function dailyTokenLimit(tokensPerSeat: number): number {
  return Math.max(20, Math.round(tokensPerSeat / 25));
}

/** Why a selection cannot be bought, or undefined when it can. */
export function selectionProblem(s: Selection): { field: keyof Selection; message: string } | undefined {
  const p = BUSINESS_PRICING;
  if (!Number.isInteger(s.seats) || s.seats < 1 || s.seats > p.seatsMax) return { field: 'seats', message: `from 1 to ${p.seatsMax} seats` };
  if (!(p.tokenChoices as readonly number[]).includes(s.tokensPerSeat)) return { field: 'tokensPerSeat', message: `one of ${p.tokenChoices.join(', ')}` };
  if (!(p.simulationChoices as readonly number[]).includes(s.simulationsPerSeat)) {
    return { field: 'simulationsPerSeat', message: `one of ${p.simulationChoices.join(', ')}` };
  }
  if (!Number.isInteger(s.systems) || s.systems < p.systemsMin || s.systems > p.systemsMax) {
    return { field: 'systems', message: `from ${p.systemsMin} to ${p.systemsMax} systems` };
  }
  return undefined;
}

/** The choices a request names, as billing and sign-up accept them. */
export const ALLOWANCE_FIELDS = {
  tokensPerSeat: z.literal([...BUSINESS_PRICING.tokenChoices]),
  simulationsPerSeat: z.literal([...BUSINESS_PRICING.simulationChoices]),
  systems: z.int().min(BUSINESS_PRICING.systemsMin).max(BUSINESS_PRICING.systemsMax),
};
