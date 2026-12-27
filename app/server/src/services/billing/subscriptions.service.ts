// Self-serve billing (spec 71.3, 74.5; ENG-744). Starting a subscription opens the provider's hosted checkout for a
// plan and seats, paid yearly, priced by pricing.contract.ts; nothing is written until the verified webhook reports the
// subscription. Changing plan happens here, against the provider's subscription, and is mirrored from its answer as the
// webhook would be: a dearer plan at once and pro rata, a cheaper one at renewal (D-47). The payment method, invoices and
// cancelling are in the provider's billing portal, and arrive by webhook.

import { createHash } from 'node:crypto';
import type { HandlerOutput, ParsedInput } from '../../contracts/endpoint.contract.ts';
import type { changeSubscription, readBilling, startCheckout } from '../../contracts/billing/subscription.contract.ts';
import { PLANS, planRank, seatsProblem, SELF_SERVE } from '../../contracts/billing/pricing.contract.ts';
import { raiseAllowances } from '../../contracts/metering/allowance.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { contractRepo, entitlementRepo, invoiceRepo, pilotRepo, subscriptionRepo } from '../../repos/billing/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { requirePermission, type BillingDeps } from './deps.service.ts';
import { checkoutLines, intervalOf, itemChanges, planEntitlement, planOf, PRODUCTS } from './plans.service.ts';
import { createPilots, pilotViewOf } from './pilots.service.ts';
import { applySubscription } from './webhook.service.ts';

const returnUrl = (deps: BillingDeps, outcome?: string): string =>
  `https://${deps.config.cell.hosts.app}/settings/billing${outcome === undefined ? '' : `?checkout=${outcome}`}`;

export async function start(deps: BillingDeps, ctx: HandlerContext, body: ParsedInput<typeof startCheckout>['body'])
  : Promise<HandlerOutput<typeof startCheckout>> {
  await requirePermission(deps, ctx, 'billing.manage');
  const organisationId = ctx.request.organisationId!;
  // Shared cloud only (ENG-744): a dedicated, VPC-linked or on-site deployment is billed under its contract.
  if (deps.config.cell.kind !== 'commercial') {
    throw new AppError('forbidden', 'plans are bought on Silo\'s shared cloud; this deployment is billed under its contract', {
      code: 'billing.shared_cloud_only', retryable: false,
    });
  }
  const problem = seatsProblem(body.seats);
  if (problem !== undefined) throw new AppError('validation', `seats: ${problem}`, { code: 'billing.selection_invalid', details: { field: 'seats' } });
  // Priced plus VAT, as the pilot is: without the cell's VAT rate it is not sold.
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
    customerId, currency: SELF_SERVE.currency, interval: intervalOf(SELF_SERVE.term), taxRateId, lines: checkoutLines(body.plan, body.seats),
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
 * billing.manage: the live subscription moved to another plan (ENG-744, D-47). A dearer plan swaps the provider's price
 * now, invoicing the rest of the year pro rata, is mirrored from its answer, and raises this period's allowances by
 * metering; a cheaper plan is kept as pending, and the renewal sweep moves the provider to it just before the period ends,
 * with no proration. Choosing the plan it is on cancels a pending move.
 */
export async function change(deps: BillingDeps, ctx: HandlerContext, body: ParsedInput<typeof changeSubscription>['body'])
  : Promise<HandlerOutput<typeof changeSubscription>> {
  await requirePermission(deps, ctx, 'billing.manage');
  const organisationId = ctx.request.organisationId!;
  const control = deps.databases.pool('control');
  const { live, contract } = await inTransaction(control, ctx.request, async (db) => ({
    live: await subscriptionRepo.findLive(db, organisationId), contract: await contractRepo.findActive(db, organisationId),
  }), { readOnly: true });
  if (contract !== undefined) throw new AppError('conflict', 'the organisation is on an Enterprise contract', { code: 'billing.contract_active' });
  if (live === undefined) throw new AppError('conflict', 'the organisation has no subscription; start one first', { code: 'billing.no_subscription' });
  // The plan it is on, or a cheaper one: kept for renewal (or a pending move cancelled), nothing changes at the provider.
  if (planRank(body.plan) <= planRank(live.plan)) {
    const pendingPlan = body.plan === live.plan ? null : body.plan;
    await inTransaction(control, ctx.request, (db) => subscriptionRepo.update(db, live.id, { pendingPlan }));
    return { plan: live.plan, pendingPlan, invoiced: false };
  }
  const provider = await deps.payments.getSubscription(live.stripeSubscriptionId);
  // What the provider holds is the truth: a seat change Silo has not mirrored yet still counts.
  const seats = planOf(provider)?.seats ?? live.seatCount;
  const items = itemChanges(provider, body.plan, seats);
  const key = `plan:${organisationId}:${ctx.idempotencyKey}`;
  if (items.length > 0) {
    const answered = await deps.payments.setSubscriptionItems(live.stripeSubscriptionId, {
      currency: SELF_SERVE.currency, interval: intervalOf(live.term), items, prorate: true,
    }, key);
    await applySubscription(deps, answered, key, ctx.correlationId, deps.logger);
  }
  await inTransaction(control, ctx.request, (db) => subscriptionRepo.update(db, live.id, { pendingPlan: null }));
  const before = PLANS[live.plan];
  const after = PLANS[body.plan];
  await deps.services.call(raiseAllowances, {
    body: {
      tokensPerSeat: { from: before.tokensPerSeat, to: after.tokensPerSeat },
      simulationsPerSeat: { from: before.simulationsPerSeat, to: after.simulationsPerSeat },
      dailyTokenLimit: planEntitlement(body.plan).dailyTokenLimit,
    },
  }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `raise-${createHash('sha256').update(key).digest('hex')}` });
  return { plan: body.plan, pendingPlan: null, invoiced: items.length > 0 };
}

export async function replayChange(deps: BillingDeps, ctx: HandlerContext): Promise<HandlerOutput<typeof changeSubscription>> {
  const live = await inTransaction(deps.databases.pool('control'), ctx.request,
    (db) => subscriptionRepo.findLive(db, ctx.request.organisationId!), { readOnly: true });
  if (live === undefined) throw new AppError('internal', 'the change was not recorded', { code: 'billing.replay_missing' });
  return { plan: live.plan, pendingPlan: live.pendingPlan, invoiced: false };
}

/** How long before renewal a pending move to a cheaper plan is made at the provider. */
const PENDING_PLAN_WINDOW_MS = 2 * 86_400_000;

/**
 * The renewal sweep's part (D-47): each subscription moving to a cheaper plan at a renewal within two days is moved at the
 * provider now, with no proration, so the renewal bills the new plan and the year paid for keeps its plan to the end.
 * Mirrored from the provider's answer, which clears the pending plan and writes the new entitlement.
 */
export async function sweepPendingPlans(deps: BillingDeps, correlationId: string, now: Date, batch = 200): Promise<number> {
  const control = deps.databases.pool('control');
  const due = await inTransaction(control, {}, (db) => subscriptionRepo.pendingPlanDue(db, new Date(now.getTime() + PENDING_PLAN_WINDOW_MS).toISOString(), batch),
    { readOnly: true });
  let moved = 0;
  for (const organisationId of due) {
    try {
      const live = await inTransaction(control, { organisationId }, (db) => subscriptionRepo.findLive(db, organisationId), { readOnly: true });
      if (live === undefined || live.pendingPlan === null) continue;
      const provider = await deps.payments.getSubscription(live.stripeSubscriptionId);
      const items = itemChanges(provider, live.pendingPlan, planOf(provider)?.seats ?? live.seatCount);
      const key = `pending-plan:${live.id}:${live.pendingPlan}:${live.currentPeriodEnd}`;
      const answered = items.length === 0 ? provider : await deps.payments.setSubscriptionItems(live.stripeSubscriptionId, {
        currency: SELF_SERVE.currency, interval: intervalOf(live.term), items, prorate: false,
      }, key);
      await applySubscription(deps, answered, key, correlationId, deps.logger);
      moved += 1;
    } catch (error) {
      deps.logger.failure('a move to a cheaper plan was not made; the next sweep retries', error, { event: 'billing.pending_plan_failed', organisationId });
    }
  }
  return moved;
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

/** ENG-773: whether the organisation waits for its first payment, and whether the caller may pay for it. */
export async function paymentStanding(deps: BillingDeps, ctx: HandlerContext): Promise<{ paymentRequired: boolean; mayPay: boolean }> {
  const organisationId = ctx.request.organisationId!;
  const organisation = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => organisationRepo.findById(db, organisationId),
    { readOnly: true });
  if (organisation === undefined) throw new AppError('not_found', 'no such organisation', { code: 'billing.organisation_unknown' });
  if (organisation.billingStatus !== 'awaiting_payment') return { paymentRequired: false, mayPay: false };
  const mayPay = await requirePermission(deps, ctx, 'billing.manage').then(() => true, (error: unknown) => {
    if (isAppError(error) && error.code === 'billing.not_permitted') return false;
    throw error;
  });
  return { paymentRequired: true, mayPay };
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
        plan: subscription.plan, seatCount: subscription.seatCount, term: subscription.term, pendingPlan: subscription.pendingPlan,
        currentPeriodStart: subscription.currentPeriodStart, currentPeriodEnd: subscription.currentPeriodEnd, status: subscription.status,
      },
      entitlement: entitlement === undefined ? null : {
        seats: entitlement.seats, tokensPerSeatPeriod: entitlement.tokensPerSeatPeriod,
        simulationsPerSeatPeriod: entitlement.simulationsPerSeatPeriod, dailyTokenLimit: entitlement.dailyTokenLimit,
        storageIncludedBytes: entitlement.storageIncludedBytes, capabilities: entitlement.capabilities, source: entitlement.source,
        connectionsLimit: entitlement.connectionsLimit ?? null, effectiveFrom: entitlement.effectiveFrom, plan: entitlement.plan,
        computeSecondsPeriod: entitlement.computeSecondsPeriod, concurrencyPerPerson: entitlement.concurrencyPerPerson, support: entitlement.support,
      },
      invoices: invoices.map((i) => ({
        id: i.id, periodCovered: i.periodCovered, amount: i.amount, currency: i.currency, status: i.status, dueDate: i.dueDate, paidAt: i.paidAt,
      })),
    };
  }, { readOnly: true });
}
