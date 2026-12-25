// The self-serve plans (Tommy, 25 December 2026; ENG-744, docs/siloBilling.doc.md 2.1), replacing D301's one plan whose
// price varied with what was chosen. Three fixed plans, each priced per user a month and paid yearly, plus VAT, each with
// fixed allowances and top-ups beside them. Sign-up, billing, the web client and the website all price from this (the web
// client's copy is checked against it by its plans test), so the price a person is shown is the price the provider
// charges. The allowances are D-46's proposal, carrying D301's unit costs forward so its margins hold.

import { z } from 'zod';

export const PLAN_IDS = ['starter', 'professional', 'business'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanTerms {
  id: PlanId;
  name: string;
  /** Who it is for, as the plan cards say. */
  forWhom: string;
  /** Per user a month, before VAT, in pence. Paid yearly: twelve of these a user a year. */
  perUserMonthMinor: number;
  /** Each person's tokens and simulations a month (73.3: they never pool). */
  tokensPerSeat: number;
  simulationsPerSeat: number;
  /** Connected systems the organisation may hold. */
  systems: number;
  /** Data Silo storage included for the organisation, in gigabytes. */
  storageGb: number;
  /** Data Silo compute a month for the organisation, in hours. */
  computeHours: number;
  /** Ask turns and background jobs one person may have running at once. */
  concurrencyPerPerson: number;
  support: 'standard' | 'priority';
  recommended: boolean;
  /** The plan cards' lines, in the order shown. */
  features: readonly string[];
}

export const PLANS: Readonly<Record<PlanId, PlanTerms>> = {
  starter: {
    id: 'starter', name: 'Starter', forWhom: 'Smaller teams and initial adoption.', perUserMonthMinor: 10_000,
    tokensPerSeat: 1_000, simulationsPerSeat: 5, systems: 5, storageGb: 50, computeHours: 10, concurrencyPerPerson: 2,
    support: 'standard', recommended: false,
    features: ['Full core platform', 'Lower credit allowances', 'Standard support'],
  },
  professional: {
    id: 'professional', name: 'Professional', forWhom: 'Operational teams using Silo daily.', perUserMonthMinor: 20_000,
    tokensPerSeat: 2_500, simulationsPerSeat: 15, systems: 20, storageGb: 200, computeHours: 40, concurrencyPerPerson: 4,
    support: 'standard', recommended: true,
    features: ['Higher credit allowances', 'Higher compute limits', 'Standard support'],
  },
  business: {
    id: 'business', name: 'Business', forWhom: 'Data-intensive teams.', perUserMonthMinor: 35_000,
    tokensPerSeat: 5_000, simulationsPerSeat: 30, systems: 50, storageGb: 500, computeHours: 120, concurrencyPerPerson: 8,
    support: 'priority', recommended: false,
    features: ['Highest credit allowances', 'Higher concurrency', 'Priority support'],
  },
};

export const SELF_SERVE = {
  currency: 'GBP',
  /** Paid yearly, always. */
  term: 'annual',
  monthsPerTerm: 12,
  /** 500 and above is a contract (72.1). */
  seatsMax: 499,
} as const;

export type Term = typeof SELF_SERVE.term;

/** The order of the plans, cheapest first: an upgrade moves along it. */
export const planRank = (plan: PlanId): number => PLAN_IDS.indexOf(plan);

/** A user's price for the year, before VAT, in pence. */
export const perUserYearMinor = (plan: PlanId): number => PLANS[plan].perUserMonthMinor * SELF_SERVE.monthsPerTerm;

/** The price of a plan for this many users, for the year, before VAT. */
export function priceOf(plan: PlanId, seats: number): { perUserMonthMinor: number; perUserYearMinor: number; totalMinor: number; interval: 'year' } {
  return { perUserMonthMinor: PLANS[plan].perUserMonthMinor, perUserYearMinor: perUserYearMinor(plan), totalMinor: perUserYearMinor(plan) * seats, interval: 'year' };
}

/** A person's daily token limit (73.3): 4% of their month's tokens, and never under 20. */
export function dailyTokenLimit(tokensPerSeat: number): number {
  return Math.max(20, Math.round(tokensPerSeat / 25));
}

/** Why a number of seats cannot be bought, or undefined when it can. */
export function seatsProblem(seats: number): string | undefined {
  return Number.isInteger(seats) && seats >= 1 && seats <= SELF_SERVE.seatsMax ? undefined : `from 1 to ${SELF_SERVE.seatsMax} seats`;
}

export const planField = z.enum(PLAN_IDS);
export const seatsField = z.int().min(1).max(SELF_SERVE.seatsMax);
