// The commercial rules billing applies (spec 71.2, 72.1, 75.1), with no database, so they
// can be tested on their own.

import { PILOT_TERMS } from '../../contracts/billing/pilot.contract.ts';
import {
  BUSINESS_PRICING, dailyTokenLimit, quantities, selectionProblem, unitPrices, type PriceItem, type Selection, type Term,
} from '../../contracts/billing/pricing.contract.ts';
import type { PaymentSubscription, PaymentSubscriptionItem, ProviderSubscriptionStatus } from '../../infra/payments/payments.infra.ts';
import type { NewEntitlement } from '../../models/billing/entitlement.model.ts';
import type { Subscription } from '../../models/billing/subscription.model.ts';

export type BillingStatus = 'active' | 'past_due' | 'suspended' | 'cancelled';

type Allowances = Pick<NewEntitlement,
  'tokensPerSeatPeriod' | 'simulationsPerSeatPeriod' | 'dailyTokenLimit' | 'storageIncludedBytes' | 'capabilities' | 'connectionsLimit'>;

/**
 * What a Business subscription entitles the organisation to (D301, amending 71.2): the tokens
 * and simulations each person was bought, the daily limit that follows, SSO, and as many
 * connections as systems were bought (D76: refused beyond it, never disconnected). Storage
 * included is an open decision (74.2); until it is settled none is, so all Silo storage bills at
 * cost plus 10%. Neither builder capability: the AI connector builder and the no-code builder
 * are Enterprise only.
 */
export function businessEntitlement(s: Pick<Selection, 'tokensPerSeat' | 'simulationsPerSeat' | 'systems'>): Allowances {
  return {
    tokensPerSeatPeriod: s.tokensPerSeat, simulationsPerSeatPeriod: s.simulationsPerSeat, dailyTokenLimit: dailyTokenLimit(s.tokensPerSeat),
    storageIncludedBytes: '0', capabilities: ['sso'], connectionsLimit: s.systems,
  };
}

/**
 * The fixed paid pilot (decision 2026-11-27): eight weeks, five seats, a fixed fee plus VAT by
 * card or invoice; then thirty days to convert, read-only. Converting in time credits the whole
 * fee against the first year of the plan converted to. One per organisation.
 */
export const PILOT = PILOT_TERMS;

/**
 * What a pilot organisation may do while it runs: Enterprise's capabilities (bar dedicated and
 * sovereign hosting, which stay on contract) and unlimited connections, with the Business plan's
 * default allowances per person.
 */
export const PILOT_ENTITLEMENT: Allowances = {
  ...businessEntitlement({ ...BUSINESS_PRICING.defaults }),
  capabilities: ['sso', 'scim', 'custom_roles', 'ai_connector_builder', 'nocode_connector_builder'], connectionsLimit: null,
};

/** The provider product for each priced item, one per item for every cell (made on first use). */
export const PRODUCTS: Record<PriceItem, { id: string; name: string }> = {
  seats: { id: 'silo_business_seat', name: 'Silo Business: seats' },
  tokens: { id: 'silo_business_tokens', name: 'Silo Business: 100 tokens a person a month' },
  simulations: { id: 'silo_business_simulations', name: 'Silo Business: simulations a person a month' },
  systems: { id: 'silo_business_systems', name: 'Silo Business: connected systems' },
};
const ITEM_OF_PRODUCT = new Map(Object.entries(PRODUCTS).map(([item, product]) => [product.id, item as PriceItem]));

export const intervalOf = (term: Term): 'month' | 'year' => (term === 'annual' ? 'year' : 'month');

/**
 * A checkout's lines for a selection: each item at its price for the term and seats. An item
 * bought none of (simulations, at none a person) is left out; a change adds it.
 */
export function checkoutLines(s: Selection, term: Term): { productId: string; unitAmountMinor: number; quantity: number }[] {
  const units = unitPrices(term, s.seats);
  const counts = quantities(s);
  return (Object.keys(PRODUCTS) as PriceItem[]).filter((item) => counts[item] > 0)
    .map((item) => ({ productId: PRODUCTS[item].id, unitAmountMinor: units[item], quantity: counts[item] }));
}

/**
 * A live subscription's items set to a selection (seat changes, D301 changes): every item's
 * quantity follows; the seat price is set again, since the discount follows the seat count;
 * an item the subscription lacks is added at its price; one it no longer needs goes to none.
 */
export interface ItemChange { id?: string | undefined; productId: string; quantity: number; unitAmountMinor?: number | undefined }

export function itemChanges(provider: PaymentSubscription, s: Selection, term: Term): ItemChange[] {
  const units = unitPrices(term, s.seats);
  const counts = quantities(s);
  return (Object.keys(PRODUCTS) as PriceItem[]).flatMap((item): ItemChange[] => {
    const existing = provider.items.find((i) => i.productId === PRODUCTS[item].id);
    if (existing === undefined) {
      return counts[item] > 0 ? [{ productId: PRODUCTS[item].id, quantity: counts[item], unitAmountMinor: units[item] }] : [];
    }
    const repriced = item === 'seats' && existing.unitAmountMinor !== units.seats;
    if (existing.quantity === counts[item] && !repriced) return [];
    return [{ id: existing.id, productId: PRODUCTS[item].id, quantity: counts[item], ...(repriced ? { unitAmountMinor: units.seats } : {}) }];
  });
}

/**
 * What a provider subscription bought, read from its items (D301). Undefined when it is not one
 * Silo priced: no seat item, an item of another product, or items on different intervals. A
 * per-person quantity that does not divide by the seats (changed at the provider, not by Silo)
 * reads down to whole tokens and simulations a person.
 */
export function selectionOf(provider: PaymentSubscription): { term: Term; selection: Selection } | undefined {
  const byItem = new Map<PriceItem, PaymentSubscriptionItem>();
  for (const item of provider.items) {
    const which = item.productId === undefined ? undefined : ITEM_OF_PRODUCT.get(item.productId);
    if (which === undefined || byItem.has(which)) return undefined;
    byItem.set(which, item);
  }
  const seat = byItem.get('seats');
  const intervals = new Set([...byItem.values()].map((i) => i.interval));
  if (seat === undefined || intervals.size !== 1 || seat.interval === undefined) return undefined;
  const seats = Math.max(1, seat.quantity);
  return {
    term: seat.interval === 'year' ? 'annual' : 'monthly',
    selection: {
      seats,
      tokensPerSeat: Math.floor(((byItem.get('tokens')?.quantity ?? 0) * 100) / seats),
      simulationsPerSeat: Math.floor((byItem.get('simulations')?.quantity ?? 0) / seats),
      systems: byItem.get('systems')?.quantity ?? 0,
    },
  };
}

export { selectionProblem };

/** Capabilities every Enterprise contract's entitlements carry, whatever else it names (D76). */
export const ENTERPRISE_CAPABILITIES = ['ai_connector_builder', 'nocode_connector_builder'] as const;

/** Spec 72.1: the seat discount ladder. 500 and above is quoted, so not self-serve. */
export function discountTier(seats: number): Subscription['discountTier'] {
  if (seats >= 500) return 'quoted';
  if (seats >= 250) return 'tier_250_499';
  if (seats >= 100) return 'tier_100_249';
  if (seats >= 25) return 'tier_25_99';
  return 'list';
}

/**
 * The provider's subscription status as billing status (spec 75.1, 75.3). An unpaid or
 * paused subscription suspends; one not yet paid for (incomplete) is not mirrored at all.
 */
export function billingStatusOf(status: ProviderSubscriptionStatus): BillingStatus | undefined {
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

/** Top-up is £20 per 100 tokens (spec 73.4), in pence. The seat discount never applies (72.1). */
export const TOKEN_TOPUP_PENCE_PER_HUNDRED = 2_000;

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
