// What each plan gives (spec 71.2 as amended by D76), the fixed paid pilot (decision 2026-11-27)
// and Enterprise, as creating an organisation compares them: one row each, the allowances in
// columns side by side. The figures are the server's own (PLAN_ENTITLEMENTS and PILOT_ENTITLEMENT
// in app/server/src/services/billing/plans.service.ts, PILOT_TERMS in its pilot contract);
// tests/plans.test.ts fails if they part. A subscription's price is the checkout's, after the
// founder's password is set; the pilot's is fixed, so stated; Enterprise's is agreed in its contract.

export type SelfServePlan = 'standard' | 'business';

/** What a person may choose on the plan step: a subscription, the pilot, or to talk to Silo about Enterprise. */
export type PlanChoice = SelfServePlan | 'pilot' | 'enterprise';

export interface PlanOffer {
  name: string;
  connections: number;
  /** Tokens each person gets a month, and at most a day. */
  tokensPerSeat: number;
  dailyTokens: number;
  simulationsPerSeat: number;
  sso: boolean;
}

export const PLANS: Record<SelfServePlan, PlanOffer> = {
  standard: { name: 'Standard', connections: 5, tokensPerSeat: 300, dailyTokens: 20, simulationsPerSeat: 0, sso: false },
  business: { name: 'Business', connections: 15, tokensPerSeat: 1000, dailyTokens: 40, simulationsPerSeat: 5, sso: true },
};

/** The fixed paid pilot's terms, the same for everyone. */
export const PILOT_OFFER = {
  weeks: 8, seats: 5, conversionWindowDays: 30, feeMinor: 750_000, creditMinor: 750_000, currency: 'GBP', invoiceDays: 30,
  /** What it gives while it runs: Enterprise's features with Business's allowances. */
  tokensPerSeat: 1000, dailyTokens: 40, simulationsPerSeat: 5, connections: null as number | null,
  capabilities: ['sso', 'scim', 'custom_roles', 'ai_connector_builder', 'nocode_connector_builder'] as readonly string[],
};

export const pounds = (minor: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: PILOT_OFFER.currency, maximumFractionDigits: 0 }).format(minor / 100);

const count = (n: number) => n.toLocaleString('en-GB');

/** An allowance in the table: a number, no limit (null), or set in the contract. */
export type Allowance = number | null | 'agreed';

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
    value: 'standard', name: PLANS.standard.name, about: 'The core systems one team runs',
    connections: PLANS.standard.connections, tokensPerSeat: PLANS.standard.tokensPerSeat, simulationsPerSeat: PLANS.standard.simulationsPerSeat,
  },
  {
    value: 'business', name: PLANS.business.name, about: 'Every system a firm runs, with SSO',
    connections: PLANS.business.connections, tokensPerSeat: PLANS.business.tokensPerSeat, simulationsPerSeat: PLANS.business.simulationsPerSeat,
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

/** An allowance as its column shows it. */
export const allowance = (value: Allowance): string =>
  value === null ? 'Unlimited' : value === 'agreed' ? 'Agreed' : value === 0 ? '—' : count(value);

/** The note under the table: whose the allowances are, and the daily cap on tokens, plan by plan. */
export function allowanceNote(): string {
  const caps = new Map<number, string[]>();
  for (const [name, daily] of [[PLANS.standard.name, PLANS.standard.dailyTokens], [PLANS.business.name, PLANS.business.dailyTokens], ['the pilot', PILOT_OFFER.dailyTokens]] as const) {
    caps.set(daily, [...caps.get(daily) ?? [], name]);
  }
  const list = (names: readonly string[]) => names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
  const parts = [...caps].map(([daily, names], i) => `${count(daily)}${i === 0 ? ' a day' : ''} on ${list(names)}`);
  return `Tokens and simulations are each person's, every month. Tokens are also capped at ${list(parts)}.`;
}
