// The commercial rules billing applies (spec 71.2, 72.1, 75.1), with no database, so they
// can be tested on their own.

import { PILOT_TERMS } from '../../contracts/billing/pilot.contract.ts';
import { dailyTokenLimit, PLAN_IDS, PLANS, perUserYearMinor, type PlanId, type Term } from '../../contracts/billing/pricing.contract.ts';
import type { PaymentSubscription, ProviderSubscriptionStatus } from '../../infra/payments/payments.infra.ts';
import type { NewEntitlement } from '../../models/billing/entitlement.model.ts';

/** awaiting_payment: a self-serve sign-up not yet paid for (ENG-773); billing alone moves it on. */
export type BillingStatus = 'awaiting_payment' | 'active' | 'past_due' | 'suspended' | 'cancelled';
/** A subscription's own status, as the provider's maps to it: never awaiting payment (that is the organisation's before one). */
export type SubscriptionStatus = Exclude<BillingStatus, 'awaiting_payment'>;

type Allowances = Pick<NewEntitlement,
  'tokensPerSeatPeriod' | 'simulationsPerSeatPeriod' | 'dailyTokenLimit' | 'storageIncludedBytes' | 'capabilities' | 'connectionsLimit'
  | 'plan' | 'computeSecondsPeriod' | 'concurrencyPerPerson' | 'support'>;

const GB = 1024 ** 3;

/**
 * What a plan entitles the organisation to (ENG-744, D-46): each person's tokens and simulations a month and the daily
 * limit that follows; its connected systems (D76: refused beyond them, never disconnected); its Data Silo storage and
 * compute; how many Ask turns and background jobs a person may run at once; its support; and SSO. Neither builder
 * capability: the AI connector builder and the no-code builder are Enterprise only.
 */
export function planEntitlement(plan: PlanId): Allowances {
  const p = PLANS[plan];
  return {
    plan, tokensPerSeatPeriod: p.tokensPerSeat, simulationsPerSeatPeriod: p.simulationsPerSeat, dailyTokenLimit: dailyTokenLimit(p.tokensPerSeat),
    storageIncludedBytes: String(p.storageGb * GB), capabilities: ['sso'], connectionsLimit: p.systems,
    computeSecondsPeriod: String(p.computeHours * 3600), concurrencyPerPerson: p.concurrencyPerPerson, support: p.support,
  };
}

/**
 * The paid pilot (decision 2026-11-27; ENG-772): self-serve, two months at a price per user per
 * month for the users chosen, or a contract pilot arranged with Silo, a fixed fee for eight weeks
 * and five users; plus VAT, by card or invoice; then thirty days to convert, read-only. Converting
 * in time credits the whole fee against the first year of the plan converted to. One per organisation.
 */
export const PILOT = PILOT_TERMS;

/**
 * What a pilot organisation may do while it runs: Enterprise's capabilities (bar dedicated and
 * sovereign hosting, which stay on contract) and unlimited connections, with the recommended plan's
 * allowances per person (Professional, ENG-744).
 */
export const PILOT_ENTITLEMENT: Allowances = {
  ...planEntitlement('professional'), plan: null,
  capabilities: ['sso', 'scim', 'custom_roles', 'ai_connector_builder', 'nocode_connector_builder'], connectionsLimit: null,
};

/** The provider product for each plan, one for every cell (made on first use): a user for a year. */
export const PRODUCTS: Record<PlanId, { id: string; name: string }> = {
  starter: { id: 'silo_plan_starter', name: 'Silo Starter: a user for a year' },
  professional: { id: 'silo_plan_professional', name: 'Silo Professional: a user for a year' },
  business: { id: 'silo_plan_business_user', name: 'Silo Business: a user for a year' },
};
const PLAN_OF_PRODUCT = new Map(Object.entries(PRODUCTS).map(([plan, product]) => [product.id, plan as PlanId]));

export const intervalOf = (_term: Term): 'year' => 'year';

/** A checkout's one line: the plan, a user for a year, for each seat. */
export function checkoutLines(plan: PlanId, seats: number): { productId: string; unitAmountMinor: number; quantity: number }[] {
  return [{ productId: PRODUCTS[plan].id, unitAmountMinor: perUserYearMinor(plan), quantity: seats }];
}

/**
 * A live subscription's item set to a plan and seats (a change of plan, or of seats): its quantity follows the seats,
 * and another plan swaps its price for the new plan's.
 */
export interface ItemChange { id?: string | undefined; productId: string; quantity: number; unitAmountMinor?: number | undefined }

export function itemChanges(provider: PaymentSubscription, plan: PlanId, seats: number): ItemChange[] {
  const current = provider.items.find((i) => i.productId !== undefined && PLAN_OF_PRODUCT.has(i.productId));
  if (current === undefined) return [{ productId: PRODUCTS[plan].id, quantity: seats, unitAmountMinor: perUserYearMinor(plan) }];
  if (current.productId === PRODUCTS[plan].id) {
    return current.quantity === seats ? [] : [{ id: current.id, productId: PRODUCTS[plan].id, quantity: seats }];
  }
  // Another plan: the same item, priced as the new plan (the provider swaps its price).
  return [{ id: current.id, productId: PRODUCTS[plan].id, quantity: seats, unitAmountMinor: perUserYearMinor(plan) }];
}

/**
 * What a provider subscription is (ENG-744): its plan and seats, from its one item. Undefined when it is not one Silo
 * priced: no plan item, an item of another product, more than one, or not yearly.
 */
export function planOf(provider: PaymentSubscription): { term: Term; plan: PlanId; seats: number } | undefined {
  if (provider.items.length !== 1) return undefined;
  const item = provider.items[0]!;
  const plan = item.productId === undefined ? undefined : PLAN_OF_PRODUCT.get(item.productId);
  if (plan === undefined || item.interval !== 'year') return undefined;
  return { term: 'annual', plan, seats: Math.max(1, item.quantity) };
}

export { PLAN_IDS };

/** Capabilities every Enterprise contract's entitlements carry, whatever else it names (D76). */
export const ENTERPRISE_CAPABILITIES = ['ai_connector_builder', 'nocode_connector_builder'] as const;

/**
 * The provider's subscription status as billing status (spec 75.1, 75.3). An unpaid or
 * paused subscription suspends; one not yet paid for (incomplete) is not mirrored at all.
 */
export function billingStatusOf(status: ProviderSubscriptionStatus): SubscriptionStatus | undefined {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'active';
    case 'past_due':
      return 'past_due';
    case 'unpaid':
    case 'paused':
      return 'suspended';
    case 'canceled':
      return 'cancelled';
    default:
      return undefined;
  }
}

/** Top-up is £20 per 100 tokens (spec 73.4): defined beside the purchase it prices, so metering can use it too. */
export { TOKEN_TOPUP_PENCE_PER_HUNDRED } from '../../contracts/billing/autoTopup.contract.ts';

/** YYYY-MM, or YYYY-MM/YYYY-MM for an invoice covering more than one month. */
export function periodCovered(start: string, end: string): string {
  const first = start.slice(0, 7);
  // The end is exclusive: a period ending at midnight on the 1st covers the month before.
  const last = new Date(Date.parse(end) - 1000).toISOString().slice(0, 7);
  return first === last || Date.parse(end) - Date.parse(start) <= 32 * 86_400_000 ? first : `${first}/${last}`;
}

/** Minor units to the two-decimal major amount the tables hold. */
export function majorAmount(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minor));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
