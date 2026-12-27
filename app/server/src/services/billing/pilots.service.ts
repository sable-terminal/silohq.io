// The paid pilot (decision 2026-11-27; ENG-772; contracts/billing/pilot.contract.ts): self-serve when the
// organisation starts it (two months, £200 per user per month, its users chosen), a contract pilot
// when Silo staff do (£7,500, eight weeks, five users, invoiced).
//
//   start ─ card ─▶ awaiting_payment ─ fee paid (webhook) ─▶ active
//         └ invoice (sent, 30 days' terms) ────────────────▶ active
//   active ─ its months or weeks ─▶ ended (read-only: billing status suspended, no entitlement)
//   active or ended, before the conversion deadline ─ a subscription or contract ─▶ converted
//   ended ─ deadline passes ─▶ lapsed (billing status cancelled; seats released)
//
// - Running, the organisation holds the pilot's entitlement (Enterprise capabilities, Business
//   allowances, unlimited connections), its seats (tier enterprise) and plan 'pilot'.
// - Converting moves the members on the pilot's seats to the new plan's seats.
// - The credit is the whole fee, against the first year of the plan converted to:
//   * self-serve: put on the provider's balance before the checkout opens, so the first year's
//     invoices use it; what is left a year after converting is taken back; a checkout abandoned
//     until the pilot lapses has its credit taken back then;
//   * Enterprise: kept here and taken off the contract's invoices for periods starting in its
//     first year, reserved before each invoice is created.
// - Provider calls happen outside transactions, each with an idempotency key, so a retry never
//   charges or credits twice.

import { selfServePilotFeeMinor, type PilotView } from '../../contracts/billing/pilot.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Contract } from '../../models/billing/contract.model.ts';
import type { Pilot } from '../../models/billing/pilot.model.ts';
import type { Subscription } from '../../models/billing/subscription.model.ts';
import { contractRepo, entitlementRepo, pilotRepo, seatRepo, subscriptionRepo } from '../../repos/billing/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { AppError, fromDatabaseError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordEvent, requirePermission, seatWaitingMembers, SYSTEM, type BillingDeps } from './deps.service.ts';
import { majorAmount, PILOT, PILOT_ENTITLEMENT } from './plans.service.ts';
import { upsertProviderInvoice, writeBillingStatus } from './webhook.service.ts';

const DAY_MS = 86_400_000;
const addDays = (iso: string, days: number): string => new Date(Date.parse(iso) + days * DAY_MS).toISOString();
/** Calendar months on, the day kept where the month has it, else its last day (31 December and 2 months: 28 or 29 February). */
function addMonths(iso: string, months: number): string {
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d.toISOString();
}

/** When a pilot started at the moment given ends: its months, or its weeks. */
const endOf = (p: Pick<Pilot, 'months' | 'weeks'>, from: string): string =>
  p.months !== null ? addMonths(from, p.months) : addDays(from, p.weeks! * 7);

const users = (n: number): string => `${n} ${n === 1 ? 'user' : 'users'}`;
/** The checkout's or invoice's line. */
function descriptionOf(p: Pick<Pilot, 'months' | 'weeks' | 'seats'>): string {
  return p.months !== null
    ? `Silo pilot: ${p.months} months, ${users(p.seats)} at £${PILOT.selfServe.pricePerUserMonthMinor / 100} per user per month`
    : `Silo pilot: ${p.weeks} weeks, ${users(p.seats)}`;
}

export function pilotViewOf(p: Pilot): PilotView {
  return {
    status: p.status, kind: p.startedBy === 'staff' ? 'contract' : 'self_serve', payment: p.payment, purchaseOrder: p.purchaseOrder,
    seats: p.seats, months: p.months, weeks: p.weeks,
    pricePerUserMonth: p.months !== null ? majorAmount(PILOT.selfServe.pricePerUserMonthMinor) : null,
    conversionWindowDays: p.conversionWindowDays, fee: majorAmount(Number(p.feeMinor)), credit: majorAmount(Number(p.creditMinor)),
    currency: p.currency, startsAt: p.startsAt, endsAt: p.endsAt, conversionDeadline: p.conversionDeadline, convertedAt: p.convertedAt,
    convertedTo: p.convertedSubscriptionId !== null ? 'subscription' : p.convertedContractId !== null ? 'contract' : null,
    creditExpiresAt: p.creditExpiresAt, creditRemaining: p.creditRemainingMinor === null ? null : majorAmount(Number(p.creditRemainingMinor)),
  };
}

/** Whether a plan taken now converts the pilot, earning its credit: while it runs, or ended within its window. */
export function convertible(p: Pilot | undefined, now: Date): p is Pilot {
  if (p === undefined) return false;
  if (p.status === 'active') return true;
  return p.status === 'ended' && p.conversionDeadline !== null && Date.parse(p.conversionDeadline) >= now.getTime();
}

const metadataOf = (deps: BillingDeps, p: Pilot): Record<string, string> =>
  ({ organisation_id: p.organisationId, cell_id: deps.config.cell.id, pilot_id: p.id });

/**
 * Starts the pilot's term: its entitlement, its seats, plan 'pilot' and an active billing
 * status. Nothing for a pilot already started. Call with the pilot locked.
 */
export async function beginPilot(db: Queryable, pilot: Pilot, now: Date, correlationId: string): Promise<Pilot> {
  if (pilot.status !== 'awaiting_payment') return pilot;
  const startsAt = now.toISOString();
  const endsAt = endOf(pilot, startsAt);
  const started = (await pilotRepo.update(db, pilot.id, {
    status: 'active', startsAt, endsAt, conversionDeadline: addDays(endsAt, pilot.conversionWindowDays), version: pilot.version + 1,
  }))!;
  const organisationId = pilot.organisationId;
  await entitlementRepo.closeOpen(db, organisationId);
  await entitlementRepo.insertEffectiveNow(db, {
    id: uuidv7(), organisationId, seats: pilot.seats, ...PILOT_ENTITLEMENT, source: 'pilot', subscriptionId: null, contractId: null, pilotId: pilot.id,
  });
  for (let n = 0; n < pilot.seats; n++) await seatRepo.insert(db, { id: uuidv7(), organisationId, pilotId: pilot.id, planTier: 'enterprise' });
  await recordEvent(db, {
    organisationId, correlationId, event: 'seat_allocated', actor: SYSTEM, resource: { type: 'pilot', id: pilot.id },
    detail: { seats: pilot.seats, plan_tier: 'enterprise', source: 'pilot' },
  });
  await seatWaitingMembers(db, organisationId, correlationId);
  await organisationRepo.setPlan(db, organisationId, 'pilot');
  const status = await organisationRepo.lockBillingStatus(db, organisationId);
  if (status !== undefined) await writeBillingStatus(db, organisationId, status, 'active', correlationId, { source: 'pilot_started' });
  await recordEvent(db, {
    organisationId, correlationId, event: 'pilot_started', actor: SYSTEM, resource: { type: 'pilot', id: pilot.id },
    detail: { payment: pilot.payment, seats: pilot.seats, months: pilot.months, weeks: pilot.weeks, ends_at: endsAt },
  });
  return started;
}

/**
 * The members on a pilot's seats move to free seats of the plan it became, and the pilot's
 * seats are released. A member for whom no seat is free stays seatless, and is counted.
 */
async function handOverSeats(db: Queryable, pilot: Pilot, now: Date, correlationId: string): Promise<{ moved: number; seatless: number }> {
  const live = await seatRepo.liveForPilot(db, pilot.id);
  const members = live.filter((s) => s.status === 'assigned').map((s) => s.membershipId!);
  const at = now.toISOString();
  for (const seat of live) await seatRepo.update(db, seat.id, { status: 'released', membershipId: null, releasedAt: at });
  if (live.length > 0) {
    await recordEvent(db, {
      organisationId: pilot.organisationId, correlationId, event: 'seat_released', actor: SYSTEM, resource: { type: 'pilot', id: pilot.id },
      detail: { seats: live.length, reason: 'pilot_converted' },
    });
  }
  let moved = 0;
  for (const membershipId of members) {
    const free = await seatRepo.takeAvailable(db, null, undefined);
    if (free === undefined) continue;
    await seatRepo.update(db, free.id, { status: 'assigned', membershipId });
    moved += 1;
  }
  return { moved, seatless: members.length - moved };
}

/** Lifts the read-only status a pilot's end set, once a plan replaces it. */
async function liftPilotSuspension(db: Queryable, organisationId: string, correlationId: string): Promise<void> {
  const status = await organisationRepo.lockBillingStatus(db, organisationId);
  if (status === 'suspended') await writeBillingStatus(db, organisationId, status, 'active', correlationId, { source: 'pilot_converted' });
}

/**
 * A subscription the provider reports new converts the pilot while it may: in the webhook's
 * transaction, after the subscription's entitlement and seats. Its credit was put on the
 * balance before the checkout (prepareCheckout); without that, there is none to expire.
 */
export async function convertToSubscription(db: Queryable, organisationId: string, subscription: Subscription, now: Date,
  correlationId: string): Promise<void> {
  const pilot = await pilotRepo.lockForOrganisation(db, organisationId);
  if (!convertible(pilot, now)) return;
  const credited = pilot.creditBalanceAppliedAt !== null;
  await pilotRepo.update(db, pilot.id, {
    status: 'converted', convertedAt: now.toISOString(), convertedSubscriptionId: subscription.id,
    creditExpiresAt: credited ? addMonths(now.toISOString(), PILOT.creditMonths) : null, version: pilot.version + 1,
  });
  const seats = await handOverSeats(db, pilot, now, correlationId);
  await recordEvent(db, {
    organisationId, correlationId, event: 'pilot_converted', actor: SYSTEM, resource: { type: 'pilot', id: pilot.id },
    detail: { to: 'subscription', plan: subscription.plan, credited, credit: majorAmount(Number(pilot.creditMinor)), seats_moved: seats.moved, seatless: seats.seatless },
  });
}

/**
 * An Enterprise contract activated converts the pilot while it may: in the activation's
 * transaction, after the contract's entitlement and seats. The credit comes off the contract's
 * invoices for its first year.
 */
export async function convertToContract(db: Queryable, contract: Contract, now: Date, correlationId: string): Promise<void> {
  const pilot = await pilotRepo.lockForOrganisation(db, contract.organisationId);
  if (!convertible(pilot, now)) return;
  await pilotRepo.update(db, pilot.id, {
    status: 'converted', convertedAt: now.toISOString(), convertedContractId: contract.id, creditRemainingMinor: pilot.creditMinor,
    creditExpiresAt: addMonths(`${contract.termStart}T00:00:00Z`, PILOT.creditMonths), version: pilot.version + 1,
  });
  const seats = await handOverSeats(db, pilot, now, correlationId);
  await liftPilotSuspension(db, contract.organisationId, correlationId);
  await recordEvent(db, {
    organisationId: contract.organisationId, correlationId, event: 'pilot_converted', actor: SYSTEM, resource: { type: 'pilot', id: pilot.id },
    detail: { to: 'contract', contract_id: contract.id, credit: majorAmount(Number(pilot.creditMinor)), seats_moved: seats.moved, seatless: seats.seatless },
  });
}

/**
 * Reserves the pilot credit an Enterprise invoice for a period starting at periodStart may
 * take, up to its total: what is left of it, within its first year. Call inside a transaction;
 * release() gives it back if the invoice is never created.
 */
export async function reserveContractCredit(db: Queryable, contractId: string, organisationId: string, totalMinor: number, periodStart: string)
  : Promise<{ pilotId: string; amountMinor: number } | undefined> {
  const pilot = await pilotRepo.lockForOrganisation(db, organisationId);
  if (pilot === undefined || pilot.convertedContractId !== contractId || pilot.creditSettledAt !== null) return undefined;
  const remaining = Number(pilot.creditRemainingMinor ?? 0);
  if (remaining <= 0 || pilot.creditExpiresAt === null || Date.parse(periodStart) >= Date.parse(pilot.creditExpiresAt)) return undefined;
  const amountMinor = Math.min(remaining, totalMinor);
  if (amountMinor <= 0) return undefined;
  await pilotRepo.update(db, pilot.id, {
    creditRemainingMinor: String(remaining - amountMinor), ...(remaining - amountMinor === 0 ? { creditSettledAt: new Date().toISOString() } : {}),
    version: pilot.version + 1,
  });
  return { pilotId: pilot.id, amountMinor };
}

export async function releaseContractCredit(db: Queryable, pilotId: string, amountMinor: number): Promise<void> {
  const pilot = await pilotRepo.lockById(db, pilotId);
  if (pilot === undefined) return;
  await pilotRepo.update(db, pilotId, {
    creditRemainingMinor: String(Number(pilot.creditRemainingMinor ?? 0) + amountMinor), creditSettledAt: null, version: pilot.version + 1,
  });
}

export interface PilotSweepCounts { ended: number; lapsed: number; creditsExpired: number }

export function createPilots(deps: BillingDeps, now: () => Date = () => new Date()) {
  const control = deps.databases.pool('control');

  const unavailable = (): AppError => new AppError('unavailable', 'a pilot cannot be bought in this cell yet: its VAT rate is not configured', {
    code: 'billing.pilot_unavailable', retryable: false,
  });

  /** Before a self-serve checkout: the pilot's customer, and its credit on their balance once, while the pilot may convert. */
  async function prepareCheckout(ctx: HandlerContext): Promise<{ customerId: string | undefined }> {
    const organisationId = ctx.request.organisationId!;
    const pilot = await inTransaction(control, ctx.request, (db) => pilotRepo.findByOrganisationId(db, organisationId), { readOnly: true });
    if (pilot === undefined) return { customerId: undefined };
    const customerId = pilot.stripeCustomerId ?? undefined;
    if (!convertible(pilot, now()) || customerId === undefined || pilot.creditBalanceAppliedAt !== null || Number(pilot.creditMinor) <= 0) {
      return { customerId };
    }
    await deps.payments.adjustBalance({
      customerId, amountMinor: -Number(pilot.creditMinor), currency: pilot.currency, description: 'Silo pilot credit',
      metadata: metadataOf(deps, pilot),
    }, `pilot-credit:${pilot.id}`);
    await inTransaction(control, ctx.request, async (db) => {
      const locked = await pilotRepo.lockById(db, pilot.id);
      if (locked === undefined || locked.creditBalanceAppliedAt !== null) return;
      await pilotRepo.update(db, pilot.id, { creditBalanceAppliedAt: now().toISOString(), version: locked.version + 1 });
      await recordEvent(db, {
        organisationId, correlationId: ctx.correlationId, event: 'pilot_credit_applied', actor: SYSTEM, resource: { type: 'pilot', id: pilot.id },
        detail: { to: 'subscription', amount: majorAmount(Number(pilot.creditMinor)), currency: pilot.currency },
      });
    });
    return { customerId };
  }

  async function view(ctx: HandlerContext): Promise<PilotView | undefined> {
    const pilot = await inTransaction(control, ctx.request, (db) => pilotRepo.findByOrganisationId(db, ctx.request.organisationId!), { readOnly: true });
    return pilot === undefined ? undefined : pilotViewOf(pilot);
  }

  return {
    prepareCheckout,
    view,

    async start(ctx: HandlerContext, body: {
      payment: 'card' | 'invoice'; seats?: number | undefined; purchaseOrder?: string | undefined; billingEmail?: string | undefined;
    }): Promise<{ pilot: PilotView; checkoutUrl: string | null }> {
      const operatorId = ctx.request.operatorId;
      if (operatorId === undefined) await requirePermission(deps, ctx, 'billing.manage');
      else if (body.payment !== 'invoice') {
        throw new AppError('validation', 'a pilot Silo staff start is invoiced', { code: 'billing.pilot_staff_invoice' });
      }
      // ENG-772: the organisation's own pilot is self-serve, for the users it names; one Silo staff arrange is a contract pilot.
      let terms: { seats: number; months: number | null; weeks: number | null; feeMinor: number };
      if (operatorId === undefined) {
        if (body.seats === undefined) {
          throw new AppError('validation', 'say how many users the pilot is for', { code: 'billing.pilot_seats_required' });
        }
        terms = { seats: body.seats, months: PILOT.selfServe.months, weeks: null, feeMinor: selfServePilotFeeMinor(body.seats) };
      } else {
        if (body.seats !== undefined) {
          throw new AppError('validation', 'a contract pilot is for five users', { code: 'billing.pilot_contract_seats' });
        }
        terms = { seats: PILOT.contract.seats, months: null, weeks: PILOT.contract.weeks, feeMinor: PILOT.contract.feeMinor };
      }
      if (body.payment === 'card' && body.purchaseOrder !== undefined) {
        throw new AppError('validation', 'a purchase order goes on an invoice; a card payment has none', { code: 'billing.pilot_purchase_order' });
      }
      const taxRateId = deps.config.payments?.vatTaxRateId;
      if (taxRateId === undefined) throw unavailable();
      const organisationId = ctx.request.organisationId!;
      const cellId = deps.config.cell.id;

      const state = await inTransaction(control, ctx.request, async (db) => {
        if (await subscriptionRepo.findLive(db, organisationId) !== undefined) {
          throw new AppError('conflict', 'the organisation already has a subscription', { code: 'billing.subscription_live' });
        }
        if (await contractRepo.findActive(db, organisationId) !== undefined) {
          throw new AppError('conflict', 'the organisation is on an Enterprise contract', { code: 'billing.contract_active' });
        }
        const existing = await pilotRepo.findByOrganisationId(db, organisationId);
        if (existing !== undefined && existing.status !== 'awaiting_payment') {
          throw new AppError('conflict', 'an organisation has one pilot, and this one has had it', { code: 'billing.pilot_taken' });
        }
        return {
          organisation: await organisationRepo.findById(db, organisationId), existing,
          previousCustomer: (await subscriptionRepo.findLatest(db, organisationId))?.stripeCustomerId,
        };
      }, { readOnly: true });
      if (state.organisation === undefined) throw new AppError('not_found', 'no such organisation', { code: 'billing.organisation_unknown' });

      // One provider customer per organisation, whatever it buys, so a conversion's credit meets its invoices.
      const known = state.existing?.stripeCustomerId ?? state.previousCustomer;
      const customerId = known ?? (await deps.payments.createCustomer(
        { organisationId, cellId, name: state.organisation.name, email: body.billingEmail }, `customer-${organisationId}`)).id;
      // An invoice is emailed: the address given reaches a customer made before it was known.
      if (known !== undefined && body.billingEmail !== undefined && body.payment === 'invoice') await deps.payments.setCustomerEmail(customerId, body.billingEmail);

      let pilot: Pilot;
      try {
        pilot = await inTransaction(control, ctx.request, async (db) => {
          if (state.existing !== undefined) {
            const locked = await pilotRepo.lockById(db, state.existing.id);
            if (locked === undefined || locked.status !== 'awaiting_payment') {
              throw new AppError('conflict', 'an organisation has one pilot, and this one has had it', { code: 'billing.pilot_taken' });
            }
            // Paying again, perhaps for other users: its terms follow, as nothing has been paid.
            return (await pilotRepo.update(db, locked.id, {
              payment: body.payment, purchaseOrder: body.purchaseOrder ?? null, stripeCustomerId: customerId, stripeCheckoutId: null,
              ...(locked.startedBy === 'staff' ? {} : {
                seats: terms.seats, months: terms.months, weeks: terms.weeks, feeMinor: String(terms.feeMinor), creditMinor: String(terms.feeMinor),
              }),
              version: locked.version + 1,
            }))!;
          }
          return pilotRepo.insert(db, {
            id: uuidv7(), organisationId, status: 'awaiting_payment', payment: body.payment, purchaseOrder: body.purchaseOrder ?? null,
            seats: terms.seats, months: terms.months, weeks: terms.weeks, conversionWindowDays: PILOT.conversionWindowDays,
            feeMinor: String(terms.feeMinor), creditMinor: String(terms.feeMinor), currency: PILOT.currency,
            startedBy: operatorId === undefined ? 'signup' : 'staff',
            startedByOperatorId: operatorId ?? null, stripeCustomerId: customerId,
          });
        });
      } catch (error) {
        const mapped = fromDatabaseError(error);
        if (mapped.category === 'conflict' && mapped.code !== 'billing.pilot_taken') {
          throw new AppError('conflict', 'the organisation\'s pilot was started meanwhile', { code: 'billing.pilot_taken' });
        }
        throw error;
      }

      const billingPage = `https://${deps.config.cell.hosts.app}/settings/billing`;
      if (body.payment === 'card') {
        const checkout = await deps.payments.createPaymentCheckout({
          customerId, description: descriptionOf(pilot), amountMinor: Number(pilot.feeMinor), currency: pilot.currency, taxRateId, metadata: metadataOf(deps, pilot),
          successUrl: `${billingPage}?pilot=paid`, cancelUrl: `${billingPage}?pilot=cancelled`,
          // ENG-784: so tokens can be bought, and topped up, while the pilot runs.
          keepCard: true,
        }, `pilot-checkout:${pilot.id}:${ctx.idempotencyKey ?? pilot.version}`);
        const saved = await inTransaction(control, ctx.request, async (db) => {
          const locked = (await pilotRepo.lockById(db, pilot.id))!;
          return (await pilotRepo.update(db, pilot.id, { stripeCheckoutId: checkout.id, version: locked.version + 1 }))!;
        });
        return { pilot: pilotViewOf(saved), checkoutUrl: checkout.url };
      }

      const issuedAt = now().toISOString();
      const invoice = await deps.payments.createContractInvoice({
        customerId, currency: pilot.currency, daysUntilDue: PILOT.invoiceDays, lines: [{ description: descriptionOf(pilot), amountMinor: Number(pilot.feeMinor) }],
        purchaseOrder: body.purchaseOrder, periodStart: issuedAt, periodEnd: endOf(pilot, issuedAt), metadata: metadataOf(deps, pilot),
        taxRateId,
      }, `pilot-invoice:${pilot.id}`);
      const started = await inTransaction(control, ctx.request, async (db) => {
        const status = await organisationRepo.lockBillingStatus(db, organisationId);
        await upsertProviderInvoice(db, organisationId, invoice, null, status!, ctx.correlationId, pilot.id);
        return beginPilot(db, (await pilotRepo.lockById(db, pilot.id))!, now(), ctx.correlationId);
      });
      return { pilot: pilotViewOf(started), checkoutUrl: null };
    },

    /** A repeated start: the pilot as it is, and a card checkout still waiting to be paid. */
    async replayStart(ctx: HandlerContext): Promise<{ pilot: PilotView; checkoutUrl: string | null }> {
      const pilot = await inTransaction(control, ctx.request, (db) => pilotRepo.findByOrganisationId(db, ctx.request.organisationId!), { readOnly: true });
      if (pilot === undefined) throw new AppError('internal', 'the pilot was not recorded', { code: 'billing.replay_missing' });
      const checkoutUrl = pilot.status === 'awaiting_payment' && pilot.stripeCheckoutId !== null
        ? (await deps.payments.getCheckout(pilot.stripeCheckoutId)).url : null;
      return { pilot: pilotViewOf(pilot), checkoutUrl };
    },

    /** Pilots whose end, conversion deadline or credit expiry has come. */
    async sweep(correlationId: string, batch: number): Promise<PilotSweepCounts> {
      const counts: PilotSweepCounts = { ended: 0, lapsed: 0, creditsExpired: 0 };
      const at = now();
      const due = await inTransaction(control, {}, (db) => pilotRepo.due(db, at.toISOString(), batch), { readOnly: true });
      for (const { organisationId, id } of due) {
        try {
          const outcome = await settle(organisationId, id, at, correlationId);
          if (outcome !== undefined) counts[outcome] += 1;
        } catch (error) {
          deps.logger.failure('a pilot could not be moved on; the next sweep tries again', error, { event: 'billing.pilot_sweep_failed', organisationId });
        }
      }
      return counts;
    },
  };

  async function settle(organisationId: string, id: string, at: Date, correlationId: string): Promise<keyof PilotSweepCounts | undefined> {
    const pilot = await inTransaction(control, { organisationId }, (db) => pilotRepo.findById(db, id), { readOnly: true });
    if (pilot === undefined) return undefined;
    const iso = at.toISOString();

    // Its months or weeks are over: read-only until it converts or the window closes.
    if (pilot.status === 'active' && pilot.endsAt !== null && Date.parse(pilot.endsAt) <= at.getTime()) {
      return inTransaction(control, { organisationId }, async (db) => {
        const locked = await pilotRepo.lockById(db, id);
        if (locked?.status !== 'active') return undefined;
        await pilotRepo.update(db, id, { status: 'ended', endedAt: iso, version: locked.version + 1 });
        const open = await entitlementRepo.findOpen(db, organisationId);
        if (open?.source === 'pilot') await entitlementRepo.closeOpen(db, organisationId);
        const status = await organisationRepo.lockBillingStatus(db, organisationId);
        if (status !== undefined) await writeBillingStatus(db, organisationId, status, 'suspended', correlationId, { source: 'pilot_ended' });
        await recordEvent(db, {
          organisationId, correlationId, event: 'pilot_ended', actor: SYSTEM, resource: { type: 'pilot', id },
          detail: { conversion_deadline: locked.conversionDeadline },
        });
        return 'ended';
      });
    }

    // Its window has closed unconverted: the organisation is cancelled, and a credit put on the
    // balance for a checkout never finished is taken back.
    if (pilot.status === 'ended' && pilot.conversionDeadline !== null && Date.parse(pilot.conversionDeadline) <= at.getTime()) {
      if (pilot.creditBalanceAppliedAt !== null && pilot.stripeCustomerId !== null) {
        await deps.payments.adjustBalance({
          customerId: pilot.stripeCustomerId, amountMinor: Number(pilot.creditMinor), currency: pilot.currency,
          description: 'Silo pilot credit withdrawn: the pilot lapsed', metadata: metadataOf(deps, pilot),
        }, `pilot-credit-withdrawn:${id}`);
      }
      return inTransaction(control, { organisationId }, async (db) => {
        const locked = await pilotRepo.lockById(db, id);
        if (locked?.status !== 'ended') return undefined;
        await pilotRepo.update(db, id, { status: 'lapsed', lapsedAt: iso, version: locked.version + 1 });
        const live = await seatRepo.liveForPilot(db, id);
        for (const seat of live) await seatRepo.update(db, seat.id, { status: 'released', membershipId: null, releasedAt: iso });
        if (live.length > 0) {
          await recordEvent(db, {
            organisationId, correlationId, event: 'seat_released', actor: SYSTEM, resource: { type: 'pilot', id },
            detail: { seats: live.length, reason: 'pilot_lapsed' },
          });
        }
        const status = await organisationRepo.lockBillingStatus(db, organisationId);
        if (status !== undefined) await writeBillingStatus(db, organisationId, status, 'cancelled', correlationId, { source: 'pilot_lapsed' });
        await recordEvent(db, { organisationId, correlationId, event: 'pilot_lapsed', actor: SYSTEM, resource: { type: 'pilot', id } });
        return 'lapsed';
      });
    }

    // A year on from converting, the credit's unused part expires.
    if (pilot.status === 'converted' && pilot.creditSettledAt === null && pilot.creditExpiresAt !== null && Date.parse(pilot.creditExpiresAt) <= at.getTime()) {
      let unused = 0;
      if (pilot.convertedSubscriptionId !== null && pilot.creditBalanceAppliedAt !== null && pilot.stripeCustomerId !== null) {
        const balance = await deps.payments.customerBalance(pilot.stripeCustomerId);
        unused = balance < 0 ? Math.min(-balance, Number(pilot.creditMinor)) : 0;
        if (unused > 0) {
          await deps.payments.adjustBalance({
            customerId: pilot.stripeCustomerId, amountMinor: unused, currency: pilot.currency,
            description: 'Unused Silo pilot credit expired after the first year', metadata: metadataOf(deps, pilot),
          }, `pilot-credit-expired:${id}`);
        }
      } else {
        unused = Number(pilot.creditRemainingMinor ?? 0);
      }
      return inTransaction(control, { organisationId }, async (db) => {
        const locked = await pilotRepo.lockById(db, id);
        if (locked === undefined || locked.creditSettledAt !== null) return undefined;
        await pilotRepo.update(db, id, {
          creditSettledAt: iso, ...(locked.creditRemainingMinor === null ? {} : { creditRemainingMinor: '0' }), version: locked.version + 1,
        });
        await recordEvent(db, {
          organisationId, correlationId, event: 'pilot_credit_expired', actor: SYSTEM, resource: { type: 'pilot', id },
          detail: { unused: majorAmount(unused), currency: pilot.currency },
        });
        return 'creditsExpired';
      });
    }
    return undefined;
  }
}

export type Pilots = ReturnType<typeof createPilots>;
