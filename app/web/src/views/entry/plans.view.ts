// What each self-serve plan gives (spec 71.2 as amended by D76), and the fixed paid pilot
// (decision 2026-11-27), as creating an organisation shows them. The figures are the server's
// own (PLAN_ENTITLEMENTS and PILOT_ENTITLEMENT in app/server/src/services/billing/plans.service.ts,
// PILOT_TERMS in its pilot contract); tests/plans.test.ts fails if they part. A subscription's
// price is the checkout's, after the founder's password is set; the pilot's is fixed, so stated.

export type SelfServePlan = 'standard' | 'business';

export interface PlanOffer {
  name: string;
  summary: string;
  connections: number;
  /** Tokens each person gets a month, and at most a day. */
  tokensPerSeat: number;
  dailyTokens: number;
  simulationsPerSeat: number;
  sso: boolean;
}

export const PLANS: Record<SelfServePlan, PlanOffer> = {
  standard: {
    name: 'Standard', summary: 'For the core systems a team runs: accounts, CRM, operations.',
    connections: 5, tokensPerSeat: 300, dailyTokens: 20, simulationsPerSeat: 0, sso: false,
  },
  business: {
    name: 'Business', summary: 'For the range of systems a firm runs, signing in through its identity provider.',
    connections: 15, tokensPerSeat: 1000, dailyTokens: 40, simulationsPerSeat: 5, sso: true,
  },
};

const count = (n: number) => n.toLocaleString('en-GB');

/** What a plan gives, in one line under its name. */
export function planLine(plan: PlanOffer): string {
  return [
    `${count(plan.connections)} connected systems`,
    `${count(plan.tokensPerSeat)} tokens a person each month, up to ${count(plan.dailyTokens)} a day`,
    ...plan.simulationsPerSeat > 0 ? [`${count(plan.simulationsPerSeat)} simulations a person each month`] : [],
    ...plan.sso ? ['single sign-on'] : [],
  ].join(' · ');
}

/** The fixed paid pilot's terms, the same for everyone. */
export const PILOT_OFFER = {
  weeks: 8, seats: 5, conversionWindowDays: 30, feeMinor: 750_000, creditMinor: 750_000, currency: 'GBP', invoiceDays: 30,
  /** What it gives while it runs: Enterprise's features with Business's allowances. */
  tokensPerSeat: 1000, dailyTokens: 40, simulationsPerSeat: 5, connections: null as number | null,
  capabilities: ['sso', 'scim', 'custom_roles', 'ai_connector_builder', 'nocode_connector_builder'] as readonly string[],
};

export const pounds = (minor: number): string =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: PILOT_OFFER.currency, maximumFractionDigits: 0 }).format(minor / 100);

/** The pilot, in one line under its name. */
export function pilotLine(): string {
  const p = PILOT_OFFER;
  return `${p.weeks} weeks · ${p.seats} seats · Enterprise features · ${pounds(p.feeMinor)} + VAT, credited against your first year `
    + `if you choose a plan within ${p.conversionWindowDays} days of its end`;
}

