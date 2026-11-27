// What creating an organisation offers (spec 71.2 as amended by D76 and D301): Business, whose
// customer chooses its connected systems and each person's tokens and simulations a month, the
// price following; the fixed paid pilot (decision 2026-11-27); and Enterprise. The figures and
// the pricing are the server's own (app/server/src/contracts/billing/pricing.contract.ts,
// PILOT_ENTITLEMENT in its plans service, PILOT_TERMS in its pilot contract), copied here
// because the client cannot import the server; tests/plans.test.ts fails if they part. So the
// price shown is the price the checkout charges.

/** What a person may choose on the plan step: Business, the pilot, or to talk to Silo about Enterprise. */
export type PlanChoice = 'business' | 'pilot' | 'enterprise';

export type Term = 'monthly' | 'annual';
export type PriceItem = 'seats' | 'tokens' | 'simulations' | 'systems';

/** What a Business subscription buys: tokens and simulations are each person's, every month. */
export interface Selection {
  seats: number;
  tokensPerSeat: number;
  simulationsPerSeat: number;
  systems: number;
}

export const BUSINESS = {
  currency: 'GBP',
  seatMinor: 1_400,
  tokensPerHundredMinor: 500,
  simulationMinor: 300,
  systemMinor: 2_000,
  annualMonthsCharged: 10,
  annualSeatDiscountPercent: 20,
  tokenChoices: [300, 500, 1_000, 2_000, 3_000, 5_000],
  simulationChoices: [0, 5, 10, 25, 50],
  systemsMin: 1,
  systemsMax: 50,
  seatsMax: 499,
  defaults: { tokensPerSeat: 1_000, simulationsPerSeat: 5, systems: 15 },
} as const;

/** The seat discount ladder (72.1), on the seat price only. */
export function seatDiscountPercent(seats: number): number {
  if (seats >= 250) return 30;
  if (seats >= 100) return 20;
  if (seats >= 25) return 10;
  return 0;
}

export function unitPrices(term: Term, seats: number): Record<PriceItem, number> {
  const months = term === 'annual' ? BUSINESS.annualMonthsCharged : 1;
  const seatOff = (100 - seatDiscountPercent(seats)) * (term === 'annual' ? 100 - BUSINESS.annualSeatDiscountPercent : 100);
  return {
    seats: Math.round((BUSINESS.seatMinor * months * seatOff) / 10_000),
    tokens: BUSINESS.tokensPerHundredMinor * months,
    simulations: BUSINESS.simulationMinor * months,
    systems: BUSINESS.systemMinor * months,
  };
}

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

/** A person's daily token limit: 4% of their month's tokens, never under 20. */
export function dailyTokenLimit(tokensPerSeat: number): number {
  return Math.max(20, Math.round(tokensPerSeat / 25));
}

/** The fixed paid pilot's terms, the same for everyone. */
export const PILOT_OFFER = {
  weeks: 8, seats: 5, conversionWindowDays: 30, feeMinor: 750_000, creditMinor: 750_000, currency: 'GBP', invoiceDays: 30,
  /** What it gives while it runs: Enterprise's features with Business's starting allowances. */
  tokensPerSeat: 1000, dailyTokens: 40, simulationsPerSeat: 5, connections: null as number | null,
  capabilities: ['sso', 'scim', 'custom_roles', 'ai_connector_builder', 'nocode_connector_builder'] as readonly string[],
};

/** Whole pounds, for a fixed fee. */
export const pounds = (minor: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: PILOT_OFFER.currency, maximumFractionDigits: 0 }).format(minor / 100);

/** Pounds and pence, for a price that is a sum of parts. */
export const money = (minor: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: BUSINESS.currency, minimumFractionDigits: 2 }).format(minor / 100);

export const count = (n: number) => n.toLocaleString('en-GB');

/** An allowance in the table: a number, no limit (null), set in the contract, or up to a number, chosen. */
export type Allowance = number | null | 'agreed' | { upTo: number };

/** One row of the plan step's table. */
export interface PlanRow {
  value: PlanChoice;
  name: string;
  /** How it is bought, beside the name, where that is not a subscription. */
  tag?: string;
  /** What sets it apart, under the name. */
  about: string;
  connections: Allowance;
  tokensPerSeat: Allowance;
  simulationsPerSeat: Allowance;
}

export const PLAN_ROWS: readonly PlanRow[] = [
  {
    value: 'business', name: 'Business', about: 'Choose your systems, tokens and simulations',
    connections: { upTo: BUSINESS.systemsMax },
    tokensPerSeat: { upTo: BUSINESS.tokenChoices.at(-1)! },
    simulationsPerSeat: { upTo: BUSINESS.simulationChoices.at(-1)! },
  },
  {
    value: 'pilot', name: 'Pilot', tag: `${pounds(PILOT_OFFER.feeMinor)} + VAT`,
    about: `${PILOT_OFFER.weeks} weeks, ${PILOT_OFFER.seats} seats, Enterprise features`,
    connections: PILOT_OFFER.connections, tokensPerSeat: PILOT_OFFER.tokensPerSeat, simulationsPerSeat: PILOT_OFFER.simulationsPerSeat,
  },
  {
    value: 'enterprise', name: 'Enterprise', tag: 'Annual contract', about: 'Dedicated or UK sovereign hosting',
    connections: null, tokensPerSeat: 'agreed', simulationsPerSeat: 'agreed',
  },
];

/** An allowance as its column shows it: up to a number as ≤ it. */
export const allowance = (value: Allowance): string =>
  value === null ? 'Unlimited' : value === 'agreed' ? 'Agreed' : typeof value === 'object' ? `≤ ${count(value.upTo)}`
    : value === 0 ? '—' : count(value);

/** The same, read aloud: ≤ said in words. */
export const spokenAllowance = (value: Allowance): string =>
  typeof value === 'object' && value !== null ? `up to ${count(value.upTo)}, your choice` : allowance(value);

/** The note under the table: whose the allowances are, and the daily cap on tokens. */
export function allowanceNote(): string {
  return `Tokens and simulations are each person's, every month. Each person may use up to 4% of their month's tokens a day, and at least ${dailyTokenLimit(0)}.`;
}
