// The payment provider, as the billing service sees it (spec 74.5): Silo's own platform
// supplier for subscriptions, invoices and payments. The billing
// service works only with these neutral shapes; the provider's own API, its event names and
// its signature scheme stay inside this folder. Nothing else in the product reads payments
// (spec 71.4): it reads entitlements.

import type { PaymentsConfig } from '../../config/payments.config.ts';
import { createStripePayments } from './stripe.infra.ts';

export type ProviderSubscriptionStatus =
  | 'active' | 'trialing' | 'past_due' | 'unpaid' | 'canceled' | 'incomplete' | 'incomplete_expired' | 'paused';

/** One priced line of a subscription: which product it is, how many, at what price and interval. */
export interface PaymentSubscriptionItem {
  id: string;
  productId: string | undefined;
  quantity: number;
  /** Minor units for one, over the interval. */
  unitAmountMinor: number | undefined;
  interval: 'month' | 'year' | undefined;
}

export interface PaymentSubscription {
  id: string;
  customerId: string;
  status: ProviderSubscriptionStatus;
  /** Its items; billing reads what was bought from them (D301). */
  items: readonly PaymentSubscriptionItem[];
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelledAt: string | null;
  metadata: Readonly<Record<string, string>>;
}

export interface PaymentInvoice {
  id: string;
  customerId: string;
  subscriptionId: string | null;
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible';
  /** Minor units (pence). */
  amountDue: number;
  currency: string;
  /** The service period the invoice bills. */
  periodStart: string;
  periodEnd: string;
  /** YYYY-MM-DD, for an invoice sent with terms; null when charged automatically. */
  dueDate: string | null;
  createdAt: string;
  paidAt: string | null;
  collection: 'automatic' | 'send_invoice';
  daysUntilDue: number | null;
  metadata: Readonly<Record<string, string>>;
}

/** A verified webhook event, reduced to what billing acts on. */
export type PaymentEvent =
  | { id: string; kind: 'subscription'; subscriptionId: string; metadata: Readonly<Record<string, string>> }
  | { id: string; kind: 'invoice'; invoice: PaymentInvoice }
  | { id: string; kind: 'other' };

export interface ChargeOutcome {
  invoiceId: string;
  outcome: 'paid' | 'declined' | 'requires_action';
}

export interface PaymentProvider {
  /** Verifies the signature over the raw payload and its age, then reads the event. Throws unauthenticated. */
  verifyEvent(payload: string, signatureHeader: string): PaymentEvent;
  /** email: where the provider sends invoices issued with terms, when Silo knows it. */
  createCustomer(input: { organisationId: string; cellId: string; name: string; email?: string | undefined }, idempotencyKey: string): Promise<{ id: string }>;
  /** Sets where the provider sends the customer's invoices. */
  setCustomerEmail(customerId: string, email: string): Promise<void>;
  customerMetadata(customerId: string): Promise<Readonly<Record<string, string>>>;
  /** Makes each product that does not yet exist, under the identifier given; one that does is left as it is. */
  ensureProducts(products: readonly { id: string; name: string }[]): Promise<void>;
  /**
   * A subscription in the provider's hosted checkout, its lines priced here (D301): each a product,
   * a unit amount over the interval and a quantity; VAT (taxRateId) on all of them, and on any
   * line added later.
   */
  createCheckout(input: {
    customerId: string; currency: string; interval: 'month' | 'year'; taxRateId: string;
    lines: readonly { productId: string; unitAmountMinor: number; quantity: number }[];
    organisationId: string; cellId: string; successUrl: string; cancelUrl: string;
  }, idempotencyKey: string): Promise<{ id: string; url: string }>;
  getCheckout(id: string): Promise<{ id: string; url: string }>;
  /**
   * A one-off payment in the provider's hosted checkout (a pilot's fee): one line at a fixed
   * amount with VAT added, paid by card, an invoice raised for the record and carrying the
   * metadata, so its paid event names what it paid for.
   */
  createPaymentCheckout(input: {
    customerId: string; description: string; amountMinor: number; currency: string; taxRateId: string;
    metadata: Record<string, string>; successUrl: string; cancelUrl: string;
    /** ENG-784: the card is kept on the customer for later charges made without them (tokens bought, an auto top-up). */
    keepCard?: boolean;
  }, idempotencyKey: string): Promise<{ id: string; url: string }>;
  /**
   * Moves the customer's balance, which the provider takes from their next invoices: a
   * negative amount is a credit (a pilot's fee credited on conversion), a positive one takes an
   * unused credit back.
   */
  adjustBalance(input: { customerId: string; amountMinor: number; currency: string; description: string; metadata: Record<string, string> },
    idempotencyKey: string): Promise<void>;
  /** The customer's balance in minor units: negative is credit still to be used. */
  customerBalance(customerId: string): Promise<number>;
  createPortal(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  getSubscription(id: string): Promise<PaymentSubscription>;
  /**
   * Sets the subscription's items (72.2, 74.5, D301): an existing item (by id) takes the quantity
   * and, where given, a new unit amount; a line without an id is added. prorate: the change is
   * billed for the rest of the period and invoiced now (an addition); otherwise it applies from
   * the next invoice with no refund (a release).
   */
  setSubscriptionItems(subscriptionId: string, input: {
    currency: string; interval: 'month' | 'year';
    items: readonly { id?: string | undefined; productId: string; quantity: number; unitAmountMinor?: number | undefined }[];
    prorate: boolean;
  }, idempotencyKey: string): Promise<PaymentSubscription>;
  /**
   * One immediate payment, as a paid invoice: with the customer's default payment method, else (ENG-784) the card kept on
   * them at a checkout. A customer with neither is refused (billing.no_payment_method) before any invoice is made.
   */
  chargeOnce(input: {
    customerId: string; amountMinor: number; currency: string; description: string; metadata: Record<string, string>;
  }, idempotencyKey: string): Promise<ChargeOutcome>;
  /**
   * An Enterprise invoice (74.5): Stripe Invoicing without a subscription, sent with payment
   * terms for bank transfer, its lines and the purchase order on it. Returned finalised and sent.
   * A pilot's invoice is sent the same way, with VAT (taxRateId) added to its lines.
   */
  createContractInvoice(input: {
    customerId: string; currency: string; daysUntilDue: number; lines: readonly { description: string; amountMinor: number }[];
    purchaseOrder: string | undefined; periodStart: string; periodEnd: string; metadata: Record<string, string>;
    taxRateId?: string | undefined;
  }, idempotencyKey: string): Promise<PaymentInvoice>;
  /**
   * A usage invoice in arrears (74.5: Siloes at cost plus 10%): its lines, for a service period.
   * A self-serve customer's card is charged automatically; an Enterprise customer's invoice is
   * sent with terms and the purchase order. Returned finalised.
   */
  createUsageInvoice(input: {
    customerId: string; currency: string; collection: { kind: 'automatic' } | { kind: 'send_invoice'; daysUntilDue: number };
    lines: readonly { description: string; amountMinor: number }[]; purchaseOrder: string | undefined;
    periodStart: string; periodEnd: string; metadata: Record<string, string>;
  }, idempotencyKey: string): Promise<PaymentInvoice>;
}

export function createPaymentProvider(config: PaymentsConfig): PaymentProvider {
  return createStripePayments(config);
}
