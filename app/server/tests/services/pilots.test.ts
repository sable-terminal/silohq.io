// The paid pilot (decision 2026-11-27; ENG-772) end to end: billing, auth and policy as real
// processes on a fresh cell, against a local fake of the payment provider.
//
// - Self-serve by card (a member, acme): two months at £200 per user per month for the users it
//   names, changed while its payment is awaited; it waits for its fee, then starts with Enterprise
//   features, Professional's allowances, its seats and plan pilot; converting to a subscription
//   credits the fee on the provider's balance before the checkout and moves the members on to the
//   new seats; a year on the credit's unused part is taken back.
// - A contract pilot by invoice (staff, beta): £7,500, five users; it starts at once, ends
//   read-only after eight weeks and lapses thirty days later, the organisation cancelled.
// - To a contract (staff, gamma): the fee comes off the contract's first-year invoices, a retried
//   invoice never taking it twice.
// - At sign-up (delta): a self-serve pilot by invoice, for the users named, starts when the emailed link is opened.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { completeSignup, confirmSignupRequest, declineSignup, readSignup, startSignup } from '../../src/contracts/auth/signup.contract.ts';
import * as bc from '../../src/contracts/billing/contract.contract.ts';
import { receivePaymentEvent } from '../../src/contracts/billing/paymentEvent.contract.ts';
import { startPilot } from '../../src/contracts/billing/pilot.contract.ts';
import { createStripePayments } from '../../src/infra/payments/stripe.infra.ts';
import { chargeableCustomer } from '../../src/services/billing/purchases.service.ts';
import { readBilling, readPaymentStanding, startCheckout } from '../../src/contracts/billing/subscription.contract.ts';
import { resolveSession } from '../../src/contracts/auth/session.contract.ts';
import { provisionOrganisation } from '../../src/db/scripts/provision.script.ts';
import { withTransaction } from '../../src/infra/postgres.infra.ts';
import { createBillingService } from '../../src/routes/billing/index.route.ts';
import type { Sweeps } from '../../src/services/billing/sweeps.service.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, PASSWORD, type ConnectCell, type Signed } from './connect.helper.ts';
import { FAKE_API_KEY, FAKE_WEBHOOK_SECRET, startFakePayments, type FakePayments } from './fakePayments.helper.ts';

type Json = Record<string, unknown>;

const VAT = 'txr_ukvat20';
const DAY = 86_400_000;
const alice = uuidv7();
const bob = uuidv7();

let fake: FakePayments;
let cell: ConnectCell;
let sweeps: Sweeps;
let offset = 0;
const clock = (): Date => new Date(Date.now() + offset);
const orgs: Record<'beta' | 'gamma', string> = { beta: '', gamma: '' };
let root: Signed;

const day = (n: number): string => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const rowsIn = async (org: string, sql: string, params: unknown[] = []) => (await inTx(cell.app, { orgId: org }, () => cell.app.query(sql, params))).rows;
const pilotOf = async (org: string) => (await rowsIn(org, 'select * from billing.pilots where organisation_id = $1', [org]))[0]!;
const events = async (org: string, name: string): Promise<Json[]> => (await rowsIn(org,
  `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = $2 order by created_at, id`,
  [org, name])).map((r) => r.detail as Json);
const statusOf = async (org: string): Promise<{ billing: string; plan: string }> =>
  (await rowsIn(org, 'select billing_status as billing, plan from iam.organisations where id = $1', [org]))[0] as { billing: string; plan: string };
const openEntitlement = async (org: string) => (await rowsIn(org, 'select * from billing.entitlements where effective_to is null', []))[0];
const asStaff = (org: string, operatorId: string) => ({ request: { organisationId: org, operatorId }, correlationId: uuidv7(), idempotencyKey: uuidv7() });
const deliver = (type: string, object: Json) => cell.client('gateway').call(receivePaymentEvent, { body: fake.signed(type, object) });

before(async () => {
  fake = await startFakePayments();
  // Billing starts before auth, so a completed sign-up can start its pilot.
  cell = await createConnectCell({
    early: [{
      definition: createBillingService({ sweep: false, now: clock, onSweeps: (s) => { sweeps = s; } }), name: 'billing', login: 'test_billing',
      extra: {
        PAYMENTS_API_URL: fake.url, PAYMENTS_API_KEY: FAKE_API_KEY, PAYMENTS_WEBHOOK_SECRET: FAKE_WEBHOOK_SECRET,
        PAYMENTS_VAT_TAX_RATE: VAT,
      },
    }],
  });
  for (const [id, name] of [[alice, 'Alice Sales'], [bob, 'Bob Finance']] as const) {
    await cell.migrate.query(
      `insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
       values ($1, $2, $3, 'sc', true, false, 'active')`, [id, `sub-${id}`, name]);
  }
  for (const slug of ['beta', 'gamma'] as const) {
    const created = await withTransaction(cell.migrate, {}, (db) => provisionOrganisation(db, {
      slug, name: slug, email: `root@${slug}.example`, firstName: 'Root', lastName: 'Admin', password: PASSWORD, cellId: CELL_ID,
      plan: 'business', timeZone: 'Europe/London',
    }, { ARGON2_MEMORY_KIB: '1024', ARGON2_PASSES: '1' }));
    orgs[slug] = created.organisationId;
  }
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  await fake?.close();
});

describe('a self-serve pilot by card (decision 2026-11-27; ENG-772)', () => {
  let pilotId = '';
  let customer = '';

  test('it is priced per user for two months, waits for its fee, then starts with Enterprise features, Professional\'s allowances, its seats and plan pilot', async () => {
    const gateway = cell.client('gateway');
    await assert.rejects(gateway.call(startPilot, { body: { payment: 'card', seats: 3, purchaseOrder: 'PO-1' } }, { ...cell.as(root), idempotencyKey: uuidv7() }),
      { code: 'billing.pilot_purchase_order' });
    await assert.rejects(gateway.call(startPilot, { body: { payment: 'card' } }, { ...cell.as(root), idempotencyKey: uuidv7() }),
      { code: 'billing.pilot_seats_required' }, 'the organisation\'s own pilot names its users');
    const first = await gateway.call(startPilot, { body: { payment: 'card', seats: 2 } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.deepEqual([first.pilot.seats, first.pilot.fee], [2, '800.00']);
    // Paying again before anything was paid, for another number of users: the terms follow.
    const started = await gateway.call(startPilot, { body: { payment: 'card', seats: 3 } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.equal(started.pilot.status, 'awaiting_payment');
    assert.deepEqual(
      [started.pilot.kind, started.pilot.seats, started.pilot.months, started.pilot.weeks, started.pilot.pricePerUserMonth, started.pilot.fee, started.pilot.credit],
      ['self_serve', 3, 2, null, '200.00', '1200.00', '1200.00'], '3 users × £200 × 2 months, all of it credited');
    assert.match(started.checkoutUrl!, /^https:\/\/checkout\.example\/c\//);
    const pilot = await pilotOf(cell.org);
    pilotId = pilot.id;
    customer = pilot.stripe_customer_id;

    const checkout = fake.requests.findLast((r) => r.path === '/v1/checkout/sessions')!;
    assert.equal(checkout.form['mode'], 'payment');
    assert.equal(checkout.form['line_items[0][price_data][unit_amount]'], '120000');
    assert.equal(checkout.form['line_items[0][price_data][product_data][name]'], 'Silo pilot: 2 months, 3 users at £200 per user per month');
    assert.equal(checkout.form['line_items[0][price_data][currency]'], 'gbp');
    assert.equal(checkout.form['line_items[0][tax_rates][0]'], VAT, 'the fee is quoted plus VAT');
    assert.equal(checkout.form['invoice_creation[invoice_data][metadata][pilot_id]'], pilotId);
    assert.equal(checkout.form['payment_intent_data[setup_future_usage]'], 'off_session', 'the card is kept for tokens bought later (ENG-784)');
    assert.notEqual((await openEntitlement(cell.org))?.source, 'pilot', 'nothing starts before the fee is paid');

    const now = Math.floor(Date.now() / 1000);
    await deliver('invoice.paid', {
      id: 'in_pilot_card', object: 'invoice', status: 'paid', customer, currency: 'gbp', amount_due: 144_000, created: now,
      collection_method: 'charge_automatically', status_transitions: { paid_at: now }, metadata: { organisation_id: cell.org, cell_id: CELL_ID, pilot_id: pilotId },
    });
    const running = await pilotOf(cell.org);
    assert.equal(running.status, 'active');
    const twoMonthsOn = new Date(running.starts_at);
    const startDay = twoMonthsOn.getUTCDate();
    twoMonthsOn.setUTCDate(1);
    twoMonthsOn.setUTCMonth(twoMonthsOn.getUTCMonth() + 2);
    twoMonthsOn.setUTCDate(Math.min(startDay, new Date(Date.UTC(twoMonthsOn.getUTCFullYear(), twoMonthsOn.getUTCMonth() + 1, 0)).getUTCDate()));
    assert.equal(new Date(running.ends_at).toISOString(), twoMonthsOn.toISOString(), 'two calendar months');
    assert.equal(Number(running.months), 2);
    assert.equal(Date.parse(running.conversion_deadline) - Date.parse(running.ends_at), 30 * DAY);
    const entitlement = (await openEntitlement(cell.org))!;
    assert.equal(entitlement.source, 'pilot');
    assert.deepEqual([...entitlement.capabilities].sort(), ['ai_connector_builder', 'custom_roles', 'nocode_connector_builder', 'scim', 'sso']);
    assert.equal(entitlement.connections_limit, null, 'unlimited connections');
    assert.deepEqual([entitlement.seats, entitlement.tokens_per_seat_period, entitlement.daily_token_limit], [3, 2500, 100], 'Professional\'s allowances');
    const seats = await rowsIn(cell.org, `select plan_tier from billing.seats where pilot_id = $1 and status <> 'released'`, [pilotId]);
    assert.deepEqual(seats.map((s) => s.plan_tier), Array(3).fill('enterprise'));
    const [founderSeat] = await rowsIn(cell.org, `select pilot_id from billing.seats where membership_id = $1 and status = 'assigned'`, [root.membershipId]);
    assert.equal(founderSeat?.pilot_id, pilotId, 'the founder takes one of its seats at once, as joining would have given them (ENG-781)');
    assert.ok((await events(cell.org, 'seat_assigned')).length >= 1);
    assert.deepEqual(await statusOf(cell.org), { billing: 'active', plan: 'pilot' });
    const [invoice] = await rowsIn(cell.org, 'select pilot_id, amount from billing.invoices where stripe_invoice_id = $1', ['in_pilot_card']);
    assert.deepEqual([invoice!.pilot_id, invoice!.amount], [pilotId, '1440.00']);
    assert.equal((await events(cell.org, 'pilot_started'))[0]!['payment'], 'card');

    const billing = await gateway.call(readBilling, {}, cell.as(root));
    assert.equal(billing.pilot?.status, 'active');
    await assert.rejects(gateway.call(startPilot, { body: { payment: 'invoice', seats: 3 } }, { ...cell.as(root), idempotencyKey: uuidv7() }),
      { code: 'billing.pilot_taken' });
    await assert.rejects(rowsIn(cell.org, 'update billing.pilots set seats = 4 where id = $1', [pilotId]), /seats cannot be changed/,
      'once it has started, its users and fee are fixed');
  });

  test('while it runs, a one-off charge (tokens bought, an auto top-up) goes to its customer, on the card its checkout kept (ENG-784)', async () => {
    assert.equal(await inTx(cell.app, { orgId: cell.org }, () => chargeableCustomer(cell.app, cell.org)), customer, 'no subscription: the card pilot\'s customer');
    const payments = createStripePayments({ apiUrl: fake.url, apiKey: FAKE_API_KEY, webhookSecret: FAKE_WEBHOOK_SECRET, webhookToleranceSeconds: 300, timeoutMs: 5_000,
      simulationTopupPence: undefined, vatTaxRateId: VAT } as never);
    const charge = (key: string) => payments.chargeOnce({ customerId: customer, amountMinor: 10_000, currency: 'GBP', description: '500 Silo tokens', metadata: { kind: 'purchase' } }, key);
    const invoicesBefore = fake.requests.filter((r) => r.path === '/v1/invoices').length;
    await assert.rejects(charge(uuidv7()), { code: 'billing.no_payment_method' }, 'no card kept: refused');
    assert.equal(fake.requests.filter((r) => r.path === '/v1/invoices').length, invoicesBefore, 'and no invoice made to collect later');
    fake.keepCard(customer);
    assert.equal((await charge(uuidv7())).outcome, 'paid');
    const paid = fake.requests.findLast((r) => /^\/v1\/invoices\/\w+\/pay$/.test(r.path))!;
    assert.match(paid.form['payment_method'] ?? '', /^pm_/, 'on the kept card');
    assert.equal(await inTx(cell.app, { orgId: orgs.beta }, () => chargeableCustomer(cell.app, orgs.beta)), undefined, 'neither a plan nor a card pilot: no one to charge');
  });

  test('converting to a subscription credits the fee before the checkout and moves the members on', async () => {
    // ENG-781: the founder already sits on one of the pilot's seats, with any other member.
    const seated = (await rowsIn(cell.org, `select count(*)::int as n from billing.seats where pilot_id = $1 and status = 'assigned'`, [pilotId]))[0]!.n as number;
    assert.ok(seated >= 1);

    await cell.client('gateway').call(startCheckout, {
      body: { plan: 'professional', seats: 5 },
    }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const credit = fake.requests.findLast((r) => r.path === `/v1/customers/${customer}/balance_transactions`)!;
    assert.equal(credit.form['amount'], '-120000');
    assert.equal(credit.key, `pilot-credit:${pilotId}`);
    assert.equal(fake.customers.get(customer)!['balance'], -120_000);
    assert.equal(fake.requests.findLast((r) => r.path === '/v1/checkout/sessions')!.form['customer'], customer, 'the pilot\'s customer, so the credit meets its invoices');
    assert.equal((await events(cell.org, 'pilot_credit_applied'))[0]!['to'], 'subscription');

    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id: 'sub_pilot', object: 'subscription', customer, status: 'active', canceled_at: null,
      items: {
        data: [{
          id: 'si_plan', price: { id: 'price_plan', product: 'silo_plan_professional', unit_amount: 240_000, recurring: { interval: 'year' } }, quantity: 5,
          current_period_start: now, current_period_end: now + 365 * 86_400,
        }],
      },
      metadata: { organisation_id: cell.org, cell_id: CELL_ID },
    };
    fake.subscriptions.set('sub_pilot', subscription);
    await deliver('customer.subscription.created', subscription);

    const converted = await pilotOf(cell.org);
    assert.equal(converted.status, 'converted');
    assert.ok(converted.converted_subscription_id);
    assert.ok(Math.abs(Date.parse(converted.credit_expires_at) - (Date.now() + 365 * DAY)) < 2 * DAY, 'the credit runs a year from converting');
    assert.equal((await rowsIn(cell.org, `select count(*)::int as n from billing.seats where pilot_id = $1 and status <> 'released'`, [pilotId]))[0]!.n, 0);
    const [moved] = await rowsIn(cell.org, `select subscription_id from billing.seats where membership_id = $1 and status = 'assigned'`, [root.membershipId]);
    assert.equal(moved!.subscription_id, converted.converted_subscription_id, 'the member sits on a subscription seat now');
    assert.deepEqual(await statusOf(cell.org), { billing: 'active', plan: 'professional' });
    assert.equal((await openEntitlement(cell.org))!.source, 'subscription');
    const [event] = await events(cell.org, 'pilot_converted');
    assert.deepEqual([event!['to'], event!['credited'], event!['seats_moved']], ['subscription', true, seated]);
  });
});

describe('a contract pilot by invoice, set up by staff (decision 2026-11-27; ENG-772)', () => {
  test('staff invoice it for £7,500 with the purchase order and VAT, five users, and it starts at once', async () => {
    const staff = cell.client('admin-portal');
    await assert.rejects(staff.call(startPilot, { body: { payment: 'card' } }, asStaff(orgs.beta, alice)), { code: 'billing.pilot_staff_invoice' });
    await assert.rejects(staff.call(startPilot, { body: { payment: 'invoice', seats: 20 } }, asStaff(orgs.beta, alice)),
      { code: 'billing.pilot_contract_seats' }, 'a contract pilot\'s fee and users are fixed');
    const started = await staff.call(startPilot, { body: { payment: 'invoice', purchaseOrder: 'PO-PILOT-7', billingEmail: 'accounts@beta.example' } },
      asStaff(orgs.beta, alice));
    assert.equal(started.pilot.status, 'active');
    assert.deepEqual(
      [started.pilot.kind, started.pilot.seats, started.pilot.weeks, started.pilot.months, started.pilot.pricePerUserMonth, started.pilot.fee],
      ['contract', 5, 8, null, null, '7500.00']);
    assert.equal(started.checkoutUrl, null);
    const pilot = await pilotOf(orgs.beta);
    assert.deepEqual([pilot.started_by, pilot.started_by_operator_id, pilot.purchase_order], ['staff', alice, 'PO-PILOT-7']);
    const created = fake.requests.findLast((r) => r.path === '/v1/invoices')!;
    assert.deepEqual([created.form['collection_method'], created.form['days_until_due'], created.form['default_tax_rates[0]'], created.form['custom_fields[0][value]']],
      ['send_invoice', '30', VAT, 'PO-PILOT-7']);
    const item = fake.requests.findLast((r) => r.path === '/v1/invoiceitems')!;
    assert.deepEqual([item.form['amount'], item.form['description']], ['750000', 'Silo pilot: 8 weeks, 5 users']);
    const [invoice] = await rowsIn(orgs.beta, 'select pilot_id, status, amount from billing.invoices where organisation_id = $1', [orgs.beta]);
    assert.deepEqual([invoice!.pilot_id, invoice!.status, invoice!.amount], [pilot.id, 'open', '7500.00']);
    assert.equal((await openEntitlement(orgs.beta))!.source, 'pilot');
  });

  test('after eight weeks it is read-only; thirty days on, unconverted, it lapses and the organisation is cancelled', async () => {
    offset = 57 * DAY;
    assert.equal((await sweeps.run(uuidv7())).pilotsEnded, 1);
    assert.equal((await pilotOf(orgs.beta)).status, 'ended');
    assert.equal((await statusOf(orgs.beta)).billing, 'suspended', 'read-only: no new writes or runs');
    assert.equal(await openEntitlement(orgs.beta), undefined, 'nothing new is spent');
    assert.ok((await events(orgs.beta, 'pilot_ended'))[0]!['conversion_deadline']);

    offset = (57 + 31) * DAY;
    assert.equal((await sweeps.run(uuidv7())).pilotsLapsed, 1);
    const lapsed = await pilotOf(orgs.beta);
    assert.equal(lapsed.status, 'lapsed');
    assert.equal((await statusOf(orgs.beta)).billing, 'cancelled');
    assert.equal((await rowsIn(orgs.beta, `select count(*)::int as n from billing.seats where pilot_id = $1 and status <> 'released'`, [lapsed.id]))[0]!.n, 0);
    assert.equal((await events(orgs.beta, 'pilot_lapsed')).length, 1);
    offset = 0;
  });
});

describe('a pilot converted to an Enterprise contract (decision 2026-11-27)', () => {
  let contractId = '';

  test('activating the contract converts it; the fee comes off the first year\'s invoices, never twice', async () => {
    const staff = cell.client('admin-portal');
    await staff.call(startPilot, { body: { payment: 'invoice' } }, asStaff(orgs.gamma, alice));
    const terms = {
      platformFee: '24000', seatCount: 10, seatRate: '60', tokenAllocation: 500, dailyTokenLimit: 60, simulationAllocation: 5,
      storageIncludedBytes: 50 * 1024 ** 3, termStart: day(-1), termEnd: day(364), paymentTerms: 'net 30', capabilities: ['sso', 'scim'] as ('sso' | 'scim')[],
    };
    const created = await staff.call(bc.createContract, { body: { terms } }, asStaff(orgs.gamma, alice));
    contractId = created.contract.id;
    let version = created.contract.version;
    if (created.contract.status === 'awaiting_margin_approval') {
      version = (await staff.call(bc.approveContractMargin, { params: { contractId }, body: { version } }, asStaff(orgs.gamma, bob))).version;
    }
    await staff.call(bc.activateContract, { params: { contractId }, body: { version, signedBy: 'Jane Customer' } }, asStaff(orgs.gamma, bob));
    const converted = await pilotOf(orgs.gamma);
    assert.deepEqual([converted.status, converted.converted_contract_id, converted.credit_remaining_minor], ['converted', contractId, '750000']);

    const raise = (amount: string, requestKey = uuidv7()) => staff.call(bc.raiseContractInvoice, {
      params: { contractId }, body: { lines: [{ description: 'Platform fee', amount }], periodStart: day(0), periodEnd: day(90), requestKey },
    }, asStaff(orgs.gamma, bob));
    const key = uuidv7();
    const first = await raise('5000.00', key);
    assert.equal(first.amount, '0.00', 'met in full by the credit');
    const items = fake.requests.filter((r) => r.path === '/v1/invoiceitems').slice(-2);
    assert.deepEqual(items.map((r) => [r.form['description'], r.form['amount']]), [['Platform fee', '500000'], ['Pilot credit', '-500000']]);
    assert.equal((await pilotOf(orgs.gamma)).credit_remaining_minor, '250000');
    await raise('5000.00', key);
    assert.equal((await pilotOf(orgs.gamma)).credit_remaining_minor, '250000', 'a retried invoice never takes the credit twice');
    const second = await raise('4000.00');
    assert.equal(second.amount, '1500.00');
    const settled = await pilotOf(orgs.gamma);
    assert.equal(settled.credit_remaining_minor, '0');
    assert.ok(settled.credit_settled_at);
    const third = await raise('1000.00');
    assert.equal(third.amount, '1000.00', 'the credit is spent');
    assert.equal((await events(orgs.gamma, 'pilot_credit_applied')).length, 2);
  });
});

describe('the pilot credit a year on (decision 2026-11-27)', () => {
  test('a subscription\'s unused credit is taken back from the balance', async () => {
    const pilot = await pilotOf(cell.org);
    fake.customers.get(pilot.stripe_customer_id)!['balance'] = -50_000;
    offset = 370 * DAY;
    const counts = await sweeps.run(uuidv7());
    offset = 0;
    assert.equal(counts.pilotCreditsExpired, 1);
    const back = fake.requests.findLast((r) => r.path === `/v1/customers/${pilot.stripe_customer_id}/balance_transactions`)!;
    assert.deepEqual([back.form['amount'], back.key], ['50000', `pilot-credit-expired:${pilot.id}`]);
    assert.ok((await pilotOf(cell.org)).credit_settled_at);
    assert.equal((await events(cell.org, 'pilot_credit_expired'))[0]!['unused'], '500.00');
  });
});

describe('a pilot at sign-up (decision 2026-11-27; ENG-772)', () => {
  test('a subscription\'s fields and a pilot\'s are not mixed', async () => {
    const gateway = cell.client('gateway');
    const base = { firstName: 'Dee', lastName: 'Founder', email: 'mixed@delta.example', organisationName: 'Delta', organisationSlug: 'delta-mixed' };
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot', pilotPayment: 'card' } }), { category: 'validation' },
      'a pilot names its users (ENG-772)');
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot' } }), { category: 'validation' });
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'business', seats: 5, pilotPayment: 'card' } }), { category: 'validation' });
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'business' } }), { category: 'validation' },
      'a subscription names its seats (ENG-744)');
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot', seats: 2, pilotPayment: 'card', purchaseOrder: 'PO-2' } }), { category: 'validation' });
  });

  test('by invoice, the pilot for the users named starts when the emailed link is opened', async () => {
    const gateway = cell.client('gateway');
    await gateway.call(startSignup, {
      body: {
        firstName: 'Dee', lastName: 'Founder', email: 'founder@delta.example', organisationName: 'Delta Ltd', organisationSlug: 'delta', plan: 'pilot',
        seats: 4, pilotPayment: 'invoice', purchaseOrder: 'PO-9',
      },
    });
    const token = cell.emailed.signups.findLast((s) => s.email === 'founder@delta.example')!.token;
    const done = await gateway.call(completeSignup, { body: { token, password: PASSWORD } });
    assert.equal(done.checkoutUrl, null, 'by invoice there is no checkout');
    const pilot = await pilotOf(done.organisationId);
    assert.deepEqual([pilot.status, pilot.payment, pilot.purchase_order, pilot.started_by], ['active', 'invoice', 'PO-9', 'signup']);
    assert.deepEqual([pilot.seats, pilot.months, pilot.weeks, pilot.fee_minor], [4, 2, null, '160000'], '4 users × £200 × 2 months');
    assert.equal(fake.customers.get(pilot.stripe_customer_id)!['email'], 'founder@delta.example', 'the invoice goes to the founder');
    assert.deepEqual(await statusOf(done.organisationId), { billing: 'active', plan: 'pilot' });
  });
});

describe('a sign-up sent to the person who approves the purchase (ENG-771)', () => {
  const gateway = () => cell.client('gateway');
  const requester = { firstName: 'Eli', lastName: 'Engineer', jobTitle: 'Data engineer', email: 'eli@echo.example' };
  const approver = { firstName: 'Dana', lastName: 'Approver', email: 'dana@echo.example' };
  const linkTo = (email: string) => cell.emailed.signups.findLast((s) => s.email === email)!;

  test('the one who asks confirms their address; the approver changes the plan, approves, pays and the one who asked is invited as an Admin', async () => {
    await assert.rejects(gateway().call(startSignup, {
      body: { ...requester, organisationName: 'Echo', organisationSlug: 'echo-self', plan: 'professional', seats: 2, approver: { ...approver, email: 'ELI@echo.example' } },
    }), { category: 'validation' }, 'the approver is someone else');
    await gateway().call(startSignup, {
      body: {
        ...requester, organisationName: 'Echo Ltd', organisationSlug: 'echo', plan: 'professional', seats: 2,
        approver: { ...approver, note: 'Two of us want to trial it on the plant data.' },
      },
    });
    const first = linkTo(requester.email);
    assert.deepEqual([first.purpose, first.names], ['send_for_approval', 'Dana Approver <dana@echo.example>'], 'the one who asked confirms first');
    assert.equal(cell.emailed.signups.some((s) => s.email === approver.email), false, 'nothing goes to the approver before that');
    const asked = await gateway().call(readSignup, { body: { token: first.token } });
    assert.deepEqual([asked.purpose, asked.email, asked.approver?.email, asked.plan, asked.seats], ['send_for_approval', requester.email, approver.email, 'professional', 2]);
    await assert.rejects(gateway().call(completeSignup, { body: { token: first.token, password: PASSWORD } }), { code: 'signup.awaiting_confirmation' });
    await assert.rejects(gateway().call(declineSignup, { body: { token: first.token } }), { code: 'signup.invalid' });

    const sent = await gateway().call(confirmSignupRequest, { body: { token: first.token } });
    assert.equal(sent.approverEmail, approver.email);
    assert.ok(Math.abs(Date.parse(sent.expiresAt) - (Date.now() + 7 * DAY)) < 60_000, 'the approver has seven days');
    await assert.rejects(gateway().call(readSignup, { body: { token: first.token } }), { code: 'signup.invalid' }, 'the confirming link works once');
    const theirs = linkTo(approver.email);
    assert.deepEqual([theirs.purpose, theirs.names], ['approve', 'Eli Engineer <eli@echo.example>']);
    const seen = await gateway().call(readSignup, { body: { token: theirs.token } });
    assert.deepEqual([seen.purpose, seen.email, seen.account, seen.note], ['approve', approver.email, 'new', 'Two of us want to trial it on the plant data.']);
    assert.deepEqual(seen.requester, { name: 'Eli Engineer', jobTitle: 'Data engineer', email: requester.email });

    // The approver takes a pilot for three by invoice instead, and corrects their name.
    const done = await gateway().call(completeSignup, {
      body: {
        token: theirs.token, password: PASSWORD, firstName: 'Dana', lastName: 'Approver-Smith',
        changes: { plan: 'pilot', seats: 3, pilotPayment: 'invoice', purchaseOrder: 'PO-77' },
      },
    });
    assert.equal(done.checkoutUrl, null, 'a pilot by invoice starts at once');
    assert.equal(done.invited, requester.email);
    const org = done.organisationId;
    const [founder] = (await cell.migrate.query(`select u.email, u.first_name, u.last_name from iam.memberships m join iam.users u on u.id = m.user_id
      where m.organisation_id = $1`, [org])).rows;
    assert.deepEqual([founder!.email, founder!.first_name, founder!.last_name], [approver.email, 'Dana', 'Approver-Smith'], 'the approver is the founder');
    const pilot = await pilotOf(org);
    assert.deepEqual([pilot.seats, pilot.fee_minor, pilot.payment, pilot.purchase_order], [3, '120000', 'invoice', 'PO-77']);
    assert.equal(fake.customers.get(pilot.stripe_customer_id)!['email'], approver.email, 'the invoice goes to the approver');
    const [invitation] = await rowsIn(org, `select i.email, r.name from iam.invitations i join iam.roles r on r.id = i.role_id where i.organisation_id = $1`, [org]);
    assert.deepEqual([invitation!.email, invitation!.name], [requester.email, 'Admin'], 'the one who asked is invited as an Admin');
    assert.ok(cell.emailed.invitations.some((i) => i.email === requester.email));
    const [row] = (await cell.migrate.query(`select plan, seats, approver_first_name, first_name, completed_at from iam.signups where organisation_slug = 'echo'`)).rows;
    assert.deepEqual([row.plan, row.seats, row.approver_first_name, row.first_name], ['pilot', 3, null, null], 'the plan as approved; no names kept');
    assert.ok(row.completed_at);
  });

  test('the approver declines it: nothing is made, their link stops, and the one who asked is told why', async () => {
    await gateway().call(startSignup, {
      body: { ...requester, organisationName: 'Foxtrot', organisationSlug: 'foxtrot', plan: 'starter', seats: 1, approver },
    });
    await gateway().call(confirmSignupRequest, { body: { token: linkTo(requester.email).token } });
    const theirs = linkTo(approver.email);
    await assert.rejects(gateway().call(confirmSignupRequest, { body: { token: theirs.token } }), { code: 'signup.invalid' }, 'the approver\'s link does not resend');
    assert.deepEqual(await gateway().call(declineSignup, { body: { token: theirs.token, reason: 'We have budget for this next quarter.' } }), { declined: true });
    assert.deepEqual(cell.emailed.declines.at(-1), {
      email: requester.email, organisationName: 'Foxtrot', approverName: 'Dana Approver', reason: 'We have budget for this next quarter.',
    });
    await assert.rejects(gateway().call(readSignup, { body: { token: theirs.token } }), { code: 'signup.invalid' });
    await assert.rejects(gateway().call(completeSignup, { body: { token: theirs.token, password: PASSWORD } }), { code: 'signup.invalid' });
    assert.equal((await cell.migrate.query(`select count(*)::int as n from iam.organisations where slug = 'foxtrot'`)).rows[0].n, 0);
  });

  test('a sign-up of one\'s own takes no approver\'s changes', async () => {
    await gateway().call(startSignup, {
      body: { firstName: 'Gil', lastName: 'Golf', email: 'gil@golf.example', organisationName: 'Golf', organisationSlug: 'golf', plan: 'starter', seats: 1 },
    });
    const link = linkTo('gil@golf.example');
    assert.equal(link.purpose, 'create');
    await assert.rejects(gateway().call(completeSignup, {
      body: { token: link.token, password: PASSWORD, changes: { plan: 'business', seats: 9 } },
    }), { code: 'signup.changes_not_allowed' });
    await assert.rejects(gateway().call(confirmSignupRequest, { body: { token: link.token } }), { code: 'signup.invalid' });
  });
});

describe('an organisation signed up and not yet paid for (ENG-773)', () => {
  test('it waits for payment: every write but paying refused, reads go on, until the subscription is paid', async () => {
    const gateway = cell.client('gateway');
    await gateway.call(startSignup, {
      body: { firstName: 'Hal', lastName: 'Hotel', email: 'hal@hotel.example', organisationName: 'Hotel', organisationSlug: 'hotel', plan: 'starter', seats: 2 },
    });
    const done = await gateway.call(completeSignup, { body: { token: cell.emailed.signups.findLast((l) => l.email === 'hal@hotel.example')!.token, password: PASSWORD } });
    assert.match(done.checkoutUrl!, /^https:\/\/checkout\.example\//, 'off to pay');
    const org = done.organisationId;
    assert.deepEqual(await statusOf(org), { billing: 'awaiting_payment', plan: 'starter' });
    const as = { request: { organisationId: org, membershipId: done.membershipId, userId: done.userId, sessionId: done.sessionId }, correlationId: uuidv7() };
    assert.deepEqual(await gateway.call(readPaymentStanding, {}, as), { paymentRequired: true, mayPay: true });

    const resolve = (extra: { writes?: boolean; paying?: boolean }) =>
      gateway.call(resolveSession, { body: { sessionToken: done.sessionToken, activity: 'http_request', ...extra } });
    await resolve({});
    await assert.rejects(resolve({ writes: true }), { code: 'billing.payment_required' }, 'a write waits for the payment');
    await resolve({ writes: true, paying: true });

    // The checkout is paid: the provider's subscription makes it active, and everything opens.
    const customer = fake.requests.findLast((r) => r.path === '/v1/checkout/sessions')!.form['customer']!;
    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id: 'sub_hotel', object: 'subscription', customer, status: 'active', canceled_at: null,
      items: {
        data: [{
          id: 'si_hotel', price: { id: 'price_starter', product: 'silo_plan_starter', unit_amount: 120_000, recurring: { interval: 'year' } }, quantity: 2,
          current_period_start: now, current_period_end: now + 365 * 86_400,
        }],
      },
      metadata: { organisation_id: org, cell_id: CELL_ID },
    };
    fake.subscriptions.set('sub_hotel', subscription);
    await deliver('customer.subscription.created', subscription);
    assert.deepEqual(await statusOf(org), { billing: 'active', plan: 'starter' });
    assert.deepEqual(await gateway.call(readPaymentStanding, {}, as), { paymentRequired: false, mayPay: false });
    await resolve({ writes: true });
  });

  test('a pilot by invoice is paid for by its invoice: it starts active', async () => {
    const [delta] = (await cell.migrate.query(`select billing_status from iam.organisations where slug = 'delta'`)).rows;
    assert.equal(delta.billing_status, 'active', 'awaiting_payment only until the pilot started');
  });
});
