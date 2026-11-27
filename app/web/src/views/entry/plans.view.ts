// What each self-serve plan gives (spec 71.2 as amended by D76), as creating an organisation
// shows it. The figures are the server's own (PLAN_ENTITLEMENTS in
// app/server/src/services/billing/plans.service.ts); tests/plans.test.ts fails if they part.
// Prices are the checkout's, after the founder's password is set, so none is stated here.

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
