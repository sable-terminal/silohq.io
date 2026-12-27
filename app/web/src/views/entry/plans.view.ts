// What creating an organisation offers (Tommy, 25 December 2026; ENG-744): three plans, Starter, Professional and
// Business, each priced per user a month and paid yearly, plus VAT, with fixed allowances and top-ups; the paid pilot
// (decision 2026-11-27; ENG-772: two months at £200 per user a month, or a contract pilot arranged with Silo at £7,500); and Enterprise. The figures are the server's own (app/server/src/contracts/billing/pricing.contract.ts,
// PILOT_ENTITLEMENT in its plans service, PILOT_TERMS in its pilot contract), copied here because the client cannot import
// the server; tests/plans.test.ts fails if they part. So the price shown is the price the checkout charges.

export type PlanId = 'starter' | 'professional' | 'business';

/** What a person may choose on the plan step: a plan, the pilot, or to talk to Silo about Enterprise. */
export type PlanChoice = PlanId | 'pilot' | 'enterprise';

export interface PlanTerms {
  id: PlanId;
  name: string;
  forWhom: string;
  perUserMonthMinor: number;
  tokensPerSeat: number;
  simulationsPerSeat: number;
  systems: number;
  storageGb: number;
  computeHours: number;
  concurrencyPerPerson: number;
  support: 'standard' | 'priority';
  recommended: boolean;
  features: readonly string[];
}

export const PLAN_IDS = ['starter', 'professional', 'business'] as const;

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

export const SELF_SERVE = { currency: 'GBP', term: 'annual', monthsPerTerm: 12, seatsMax: 499 } as const;

export const planRank = (plan: PlanId): number => PLAN_IDS.indexOf(plan);

export const perUserYearMinor = (plan: PlanId): number => PLANS[plan].perUserMonthMinor * SELF_SERVE.monthsPerTerm;

/** The price of a plan for this many users, for the year, before VAT. */
export function priceOf(plan: PlanId, seats: number): { perUserMonthMinor: number; perUserYearMinor: number; totalMinor: number; interval: 'year' } {
  return { perUserMonthMinor: PLANS[plan].perUserMonthMinor, perUserYearMinor: perUserYearMinor(plan), totalMinor: perUserYearMinor(plan) * seats, interval: 'year' };
}

/** A person's daily token limit: 4% of their month's tokens, never under 20. */
export function dailyTokenLimit(tokensPerSeat: number): number {
  return Math.max(20, Math.round(tokensPerSeat / 25));
}

/**
 * The pilot a person starts at sign-up (ENG-772): two calendar months for the users they choose, at a price per user a month,
 * all of it credited against the first year of a plan chosen in time.
 */
export const PILOT_OFFER = {
  months: 2, pricePerUserMonthMinor: 20_000, conversionWindowDays: 30, currency: 'GBP', invoiceDays: 30,
  /** What it gives while it runs: Enterprise's features with the recommended plan's allowances (Professional). */
  tokensPerSeat: 2500, dailyTokens: 100, simulationsPerSeat: 15, connections: null as number | null,
  capabilities: ['sso', 'scim', 'custom_roles', 'ai_connector_builder', 'nocode_connector_builder'] as readonly string[],
};

/** A pilot arranged with Silo (ENG-772: "all contract pilots are at 7.5k"): a fixed fee for eight weeks and five users, invoiced. */
export const CONTRACT_PILOT = { weeks: 8, seats: 5, feeMinor: 750_000 } as const;

/** A pilot's fee for its users, before VAT; its credit is the same. */
export const pilotFeeMinor = (seats: number): number => seats * PILOT_OFFER.pricePerUserMonthMinor * PILOT_OFFER.months;

/** Whole pounds, for a fixed fee. */
export const pounds = (minor: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: PILOT_OFFER.currency, maximumFractionDigits: 0 }).format(minor / 100);

/** Pounds and pence, for a price that is a sum of parts. */
export const money = (minor: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: SELF_SERVE.currency, minimumFractionDigits: 2 }).format(minor / 100);

export const count = (n: number) => n.toLocaleString('en-GB');

/** An allowance in the table: a number, no limit (null), or set in the contract. */
export type Allowance = number | null | 'agreed';

/** One row of the plan step's table. */
export interface PlanRow {
  value: PlanChoice;
  name: string;
  /** Its price, beside the name: per user a month, or how it is bought. */
  tag: string;
  /** Who it is for, under the name. */
  about: string;
  recommended: boolean;
  connections: Allowance;
  tokensPerSeat: Allowance;
  simulationsPerSeat: Allowance;
}

const planRow = (plan: PlanTerms): PlanRow => ({
  value: plan.id, name: plan.name, tag: `${pounds(plan.perUserMonthMinor)} per user a month`, about: plan.forWhom, recommended: plan.recommended,
  connections: plan.systems, tokensPerSeat: plan.tokensPerSeat, simulationsPerSeat: plan.simulationsPerSeat,
});

export const PLAN_ROWS: readonly PlanRow[] = [
  ...PLAN_IDS.map((id) => planRow(PLANS[id])),
  {
    value: 'pilot', name: 'Pilot', tag: `${pounds(PILOT_OFFER.pricePerUserMonthMinor)} per user a month`, recommended: false,
    about: `${PILOT_OFFER.months} months with Enterprise features, paid up front`,
    connections: PILOT_OFFER.connections, tokensPerSeat: PILOT_OFFER.tokensPerSeat, simulationsPerSeat: PILOT_OFFER.simulationsPerSeat,
  },
  {
    value: 'enterprise', name: 'Enterprise', tag: 'Annual contract', about: 'Dedicated, VPC-linked, on-site or UK sovereign hosting', recommended: false,
    connections: null, tokensPerSeat: 'agreed', simulationsPerSeat: 'agreed',
  },
];

/** An allowance as its column shows it. */
export const allowance = (value: Allowance): string =>
  value === null ? 'Unlimited' : value === 'agreed' ? 'Agreed' : value === 0 ? '—' : count(value);

/** The same, read aloud. */
export const spokenAllowance = (value: Allowance): string => allowance(value);

/** The note under the table: whose the allowances are, the daily cap on tokens, how the plans are paid. */
export function allowanceNote(): string {
  return `Plans are paid yearly, plus VAT. Tokens and simulations are each person's, every month, with top-ups when you need more. `
    + `Each person may use up to 4% of their month's tokens a day, and at least ${dailyTokenLimit(0)}.`;
}
