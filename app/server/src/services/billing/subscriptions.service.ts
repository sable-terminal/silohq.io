// Self-serve billing (spec 71.3, 72.1, 74.5; D301). Starting a subscription opens the provider's
// hosted checkout for a term, seats and the allowances chosen, each item priced by
// pricing.contract.ts; nothing is written until the verified webhook reports the subscription.
// Changing the allowances happens here, against the provider's subscription, and is mirrored
// from its answer as the webhook would be; the payment method, invoices and cancelling are in
// the provider's billing portal, and arrive by webhook.

import { createHash } from 'node:crypto';
import type { HandlerOutput, ParsedInput } from '../../contracts/endpoint.contract.ts';
import type { changeSubscription, readBilling, startCheckout } from '../../contracts/billing/subscription.contract.ts';
import { BUSINESS_PRICING, type Selection } from '../../contracts/billing/pricing.contract.ts';
import { raiseAllowances } from '../../contracts/metering/allowance.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { contractRepo, entitlementRepo, invoiceRepo, pilotRepo, subscriptionRepo } from '../../repos/billing/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { requirePermission, type BillingDeps } from './deps.service.ts';
import { businessEntitlement, checkoutLines, intervalOf, itemChanges, PRODUCTS, selectionOf, selectionProblem } from './plans.service.ts';
import { createPilots, pilotViewOf } from './pilots.service.ts';
import { applySubscription } from './webhook.service.ts';

const returnUrl = (deps: BillingDeps, outcome?: string): string =>
  `https://${deps.config.cell.hosts.app}/settings/billing${outcome === undefined ? '' : `?checkout=${outcome}`}`;

export async function start(deps: BillingDeps, ctx: HandlerContext, body: ParsedInput<typeof startCheckout>['body'])
  : Promise<HandlerOutput<typeof startCheckout>> {
  await requirePermission(deps, ctx, 'billing.manage');
  const organisationId = ctx.request.organisationId!;
  const selection: Selection = { seats: body.seats, tokensPerSeat: body.tokensPerSeat, simulationsPerSeat: body.simulationsPerSeat, systems: body.systems };
  const problem = selectionProblem(selection);
  if (problem !== undefined) {
    throw new AppError('validation', `${problem.field}: ${problem.message}`, { code: 'billing.selection_invalid', details: { field: problem.field } });
  }
  // Priced plus VAT (D301), as the pilot is: without the cell's VAT rate it is not sold.
  const taxRateId = deps.config.payments!.vatTaxRateId;
  if (taxRateId === undefined) {
    throw new AppError('unavailable', 'a subscription cannot be bought in this cell yet: its VAT rate is not configured', {
      code: 'billing.plan_unavailable', retryable: false,
    });
  }
  const { organisation, previous } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    if (await subscriptionRepo.findLive(db, organisationId) !== undefined) {
      throw new AppError('conflict', 'the organisation already has a subscription; change it in the billing portal', {
        code: 'billing.subscription_live',
      });
    }
    if (await contractRepo.findActive(db, organisationId) !== undefined) {
      throw new AppError('conflict', 'the organisation is on an Enterprise contract', { code: 'billing.contract_active' });
    }
    return { organisation: await organisationRepo.findById(db, organisationId), previous: await subscriptionRepo.findLatest(db, organisationId) };
  }, { readOnly: true });
  if (organisation === undefined) throw new AppError('not_found', 'no such organisation', { code: 'billing.organisation_unknown' });

  // A pilot converting in time has its fee credited on the balance first, so the first year's
  // invoices use it (decision 2026-11-27); it also names the customer the organisation already has.
  const pilot = await createPilots(deps).prepareCheckout(ctx);
  // One provider customer per organisation; the key makes a repeated first checkout reuse it.
  const customerId = previous?.stripeCustomerId ?? pilot.customerId ?? (await deps.payments.createCustomer(
    { organisationId, cellId: deps.config.cell.id, name: organisation.name }, `customer-${organisationId}`)).id;
  await deps.payments.ensureProducts(Object.values(PRODUCTS));
  const checkout = await deps.payments.createCheckout({
    customerId, currency: BUSINESS_PRICING.currency, interval: intervalOf(body.term), taxRateId, lines: checkoutLines(selection, body.term),
    organisationId, cellId: deps.config.cell.id, successUrl: returnUrl(deps, 'complete'), cancelUrl: returnUrl(deps, 'cancelled'),
  }, `checkout-${organisationId}-${ctx.idempotencyKey}`);
  return { checkoutId: checkout.id, checkoutUrl: checkout.url };
}

export async function replayStart(deps: BillingDeps, checkoutId: string | undefined): Promise<HandlerOutput<typeof startCheckout>> {
  if (checkoutId === undefined) throw new AppError('internal', 'the checkout was not recorded', { code: 'billing.replay_missing' });
  const checkout = await deps.payments.getCheckout(checkoutId);
  return { checkoutId: checkout.id, checkoutUrl: checkout.url };
}

/**
 * billing.manage: the live subscription's allowances changed (D301). The provider's items are
 * set from the new selection at the current seats: an increase in anything is invoiced now for
 * the rest of the period, otherwise the change bills from the next invoice and refunds nothing.
 * The answer is mirrored at once, which writes the new entitlement (the connection limit, and
 * the allowances each new period opens with); more tokens or simulations a person then raise
 * this period's allowances by metering, prorated.
 */
export async function change(deps: BillingDeps, ctx: HandlerContext, body: ParsedInput<typeof changeSubscription>['body'])
  : Promise<HandlerOutput<typeof changeSubscription>> {
  await requirePermission(deps, ctx, 'billing.manage');
  const organisationId = ctx.request.organisationId!;
  const { live, contract } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    live: await subscriptionRepo.findLive(db, organisationId), contract: await contractRepo.findActive(db, organisationId),
  }), { readOnly: true });
  if (contract !== undefined) throw new AppError('conflict', 'the organisation is on an Enterprise contract', { code: 'billing.contract_active' });
  if (live === undefined) throw new AppError('conflict', 'the organisation has no subscription; start one first', { code: 'billing.no_subscription' });
  const before: Selection = { seats: live.seatCount, tokensPerSeat: live.tokensPerSeat, simulationsPerSeat: live.simulationsPerSeat, systems: live.systems };
  const after: Selection = { ...before, tokensPerSeat: body.tokensPerSeat, simulationsPerSeat: body.simulationsPerSeat, systems: body.systems };
  const problem = selectionProblem(after);
  if (problem !== undefined) {
    throw new AppError('validation', `${problem.field}: ${problem.message}`, { code: 'billing.selection_invalid', details: { field: problem.field } });
  }
  const increase = after.tokensPerSeat > before.tokensPerSeat || after.simulationsPerSeat > before.simulationsPerSeat || after.systems > before.systems;
  const provider = await deps.payments.getSubscription(live.stripeSubscriptionId);
  // What the provider holds is the truth: a seat change Silo has not mirrored yet still counts.
  const held = selectionOf(provider);
  const seats = held?.selection.seats ?? before.seats;
  const items = itemChanges(provider, { ...after, seats }, live.term);
  const key = `allowances:${organisationId}:${ctx.idempotencyKey}`;
  if (items.length > 0) {
    const answered = await deps.payments.setSubscriptionItems(live.stripeSubscriptionId, {
      currency: BUSINESS_PRICING.currency, interval: intervalOf(live.term), items, prorate: increase,
    }, key);
    await applySubscription(deps, answered, key, ctx.correlationId, deps.logger);
  }
  if (after.tokensPerSeat > before.tokensPerSeat || after.simulationsPerSeat > before.simulationsPerSeat) {
    await deps.services.call(raiseAllowances, {
      body: {
        tokensPerSeat: { from: before.tokensPerSeat, to: after.tokensPerSeat },
        simulationsPerSeat: { from: before.simulationsPerSeat, to: after.simulationsPerSeat },
        dailyTokenLimit: businessEntitlement(after).dailyTokenLimit,
      },
    }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `raise-${createHash('sha256').update(key).digest('hex')}` });
  }
  return { tokensPerSeat: after.tokensPerSeat, simulationsPerSeat: after.simulationsPerSeat, systems: after.systems, invoiced: increase && items.length > 0 };
}

export async function replayChange(deps: BillingDeps, ctx: HandlerContext): Promise<HandlerOutput<typeof changeSubscription>> {
  const live = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => subscriptionRepo.findLive(db, ctx.request.organisationId!), { readOnly: true });
  if (live === undefined) throw new AppError('internal', 'the change was not recorded', { code: 'billing.replay_missing' });
  return { tokensPerSeat: live.tokensPerSeat, simulationsPerSeat: live.simulationsPerSeat, systems: live.systems, invoiced: false };
}

export async function portal(deps: BillingDeps, ctx: HandlerContext): Promise<{ portalUrl: string }> {
  await requirePermission(deps, ctx, 'billing.manage');
  const latest = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => subscriptionRepo.findLatest(db, ctx.request.organisationId!), { readOnly: true });
  if (latest === undefined) {
    throw new AppError('not_found', 'the organisation has no subscription yet; start one first', { code: 'billing.no_customer' });
  }
  const session = await deps.payments.createPortal({ customerId: latest.stripeCustomerId, returnUrl: returnUrl(deps) });
  return { portalUrl: session.url };
}

export async function read(deps: BillingDeps, ctx: HandlerContext): Promise<HandlerOutput<typeof readBilling>> {
  await requirePermission(deps, ctx, 'billing.view');
  const organisationId = ctx.request.organisationId!;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const organisation = await organisationRepo.findById(db, organisationId);
    if (organisation === undefined) throw new AppError('not_found', 'no such organisation', { code: 'billing.organisation_unknown' });
    const subscription = await subscriptionRepo.findLive(db, organisationId) ?? await subscriptionRepo.findLatest(db, organisationId);
    const entitlement = await entitlementRepo.findOpen(db, organisationId);
    const invoices = await invoiceRepo.listRecent(db, organisationId, 24);
    const pilot = await pilotRepo.findByOrganisationId(db, organisationId);
    return {
      billingStatus: organisation.billingStatus,
      pilot: pilot === undefined ? null : pilotViewOf(pilot),
      subscription: subscription === undefined ? null : {
        plan: subscription.plan, seatCount: subscription.seatCount, term: subscription.term, discountTier: subscription.discountTier,
        tokensPerSeat: subscription.tokensPerSeat, simulationsPerSeat: subscription.simulationsPerSeat, systems: subscription.systems,
        currentPeriodStart: subscription.currentPeriodStart, currentPeriodEnd: subscription.currentPeriodEnd, status: subscription.status,
      },
      entitlement: entitlement === undefined ? null : {
        seats: entitlement.seats, tokensPerSeatPeriod: entitlement.tokensPerSeatPeriod,
        simulationsPerSeatPeriod: entitlement.simulationsPerSeatPeriod, dailyTokenLimit: entitlement.dailyTokenLimit,
        storageIncludedBytes: entitlement.storageIncludedBytes, capabilities: entitlement.capabilities, source: entitlement.source,
        connectionsLimit: entitlement.connectionsLimit ?? null, effectiveFrom: entitlement.effectiveFrom,
      },
      invoices: invoices.map((i) => ({
        id: i.id, periodCovered: i.periodCovered, amount: i.amount, currency: i.currency, status: i.status, dueDate: i.dueDate, paidAt: i.paidAt,
      })),
    };
  }, { readOnly: true });
}
