// The fixed paid pilot (decision 2026-11-27) end to end: billing, auth and policy as real
// processes on a fresh cell, against a local fake of the payment provider.
//
// - By card (a member, acme): it waits for its fee, then starts with Enterprise features,
//   Business allowances, five seats and plan pilot; converting to a subscription credits the fee
//   on the provider's balance before the checkout and moves the members on to the new seats; a
//   year on the credit's unused part is taken back.
// - By invoice (staff, beta): it starts at once, ends read-only after eight weeks and lapses
//   thirty days later, the organisation cancelled.
// - To a contract (staff, gamma): the fee comes off the contract's first-year invoices, a retried
//   invoice never taking it twice.
// - At sign-up (delta): a pilot by invoice starts when the emailed link is opened.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { completeSignup, startSignup } from '../../src/contracts/auth/signup.contract.ts';
import * as bc from '../../src/contracts/billing/contract.contract.ts';
import { receivePaymentEvent } from '../../src/contracts/billing/paymentEvent.contract.ts';
import { startPilot } from '../../src/contracts/billing/pilot.contract.ts';
import { readBilling, startCheckout } from '../../src/contracts/billing/subscription.contract.ts';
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

describe('a pilot by card (decision 2026-11-27)', () => {
  let pilotId = '';
  let customer = '';

  test('it waits for its fee, then starts with Enterprise features, Business allowances, five seats and plan pilot', async () => {
    const gateway = cell.client('gateway');
    await assert.rejects(gateway.call(startPilot, { body: { payment: 'card', purchaseOrder: 'PO-1' } }, { ...cell.as(root), idempotencyKey: uuidv7() }),
      { code: 'billing.pilot_purchase_order' });
    const started = await gateway.call(startPilot, { body: { payment: 'card' } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.equal(started.pilot.status, 'awaiting_payment');
    assert.equal(started.pilot.fee, '7500.00');
    assert.match(started.checkoutUrl!, /^https:\/\/checkout\.example\/c\//);
    const pilot = await pilotOf(cell.org);
    pilotId = pilot.id;
    customer = pilot.stripe_customer_id;

    const checkout = fake.requests.findLast((r) => r.path === '/v1/checkout/sessions')!;
    assert.equal(checkout.form['mode'], 'payment');
    assert.equal(checkout.form['line_items[0][price_data][unit_amount]'], '750000');
    assert.equal(checkout.form['line_items[0][price_data][currency]'], 'gbp');
    assert.equal(checkout.form['line_items[0][tax_rates][0]'], VAT, 'the fee is quoted plus VAT');
    assert.equal(checkout.form['invoice_creation[invoice_data][metadata][pilot_id]'], pilotId);
    assert.notEqual((await openEntitlement(cell.org))?.source, 'pilot', 'nothing starts before the fee is paid');

    const now = Math.floor(Date.now() / 1000);
    await deliver('invoice.paid', {
      id: 'in_pilot_card', object: 'invoice', status: 'paid', customer, currency: 'gbp', amount_due: 900_000, created: now,
      collection_method: 'charge_automatically', status_transitions: { paid_at: now }, metadata: { organisation_id: cell.org, cell_id: CELL_ID, pilot_id: pilotId },
    });
    const running = await pilotOf(cell.org);
    assert.equal(running.status, 'active');
    assert.equal(Date.parse(running.ends_at) - Date.parse(running.starts_at), 56 * DAY);
    assert.equal(Date.parse(running.conversion_deadline) - Date.parse(running.ends_at), 30 * DAY);
    const entitlement = (await openEntitlement(cell.org))!;
    assert.equal(entitlement.source, 'pilot');
    assert.deepEqual([...entitlement.capabilities].sort(), ['ai_connector_builder', 'custom_roles', 'nocode_connector_builder', 'scim', 'sso']);
    assert.equal(entitlement.connections_limit, null, 'unlimited connections');
    assert.deepEqual([entitlement.seats, entitlement.tokens_per_seat_period, entitlement.daily_token_limit], [5, 1000, 40]);
    const seats = await rowsIn(cell.org, `select plan_tier from billing.seats where pilot_id = $1 and status <> 'released'`, [pilotId]);
    assert.deepEqual(seats.map((s) => s.plan_tier), Array(5).fill('enterprise'));
    assert.deepEqual(await statusOf(cell.org), { billing: 'active', plan: 'pilot' });
    const [invoice] = await rowsIn(cell.org, 'select pilot_id, amount from billing.invoices where stripe_invoice_id = $1', ['in_pilot_card']);
    assert.deepEqual([invoice!.pilot_id, invoice!.amount], [pilotId, '9000.00']);
    assert.equal((await events(cell.org, 'pilot_started'))[0]!['payment'], 'card');

    const billing = await gateway.call(readBilling, {}, cell.as(root));
    assert.equal(billing.pilot?.status, 'active');
    await assert.rejects(gateway.call(startPilot, { body: { payment: 'invoice' } }, { ...cell.as(root), idempotencyKey: uuidv7() }),
      { code: 'billing.pilot_taken' });
  });

  test('converting to a subscription credits the fee before the checkout and moves the members on', async () => {
    const [seat] = await rowsIn(cell.org, `select id from billing.seats where pilot_id = $1 order by id limit 1`, [pilotId]);
    await rowsIn(cell.org, `update billing.seats set status = 'assigned', membership_id = $2 where id = $1`, [seat!.id, root.membershipId]);

    await cell.client('gateway').call(startCheckout, {
      body: { term: 'monthly', seats: 5, tokensPerSeat: 1000, simulationsPerSeat: 5, systems: 15 },
    }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const credit = fake.requests.findLast((r) => r.path === `/v1/customers/${customer}/balance_transactions`)!;
    assert.equal(credit.form['amount'], '-750000');
    assert.equal(credit.key, `pilot-credit:${pilotId}`);
    assert.equal(fake.customers.get(customer)!['balance'], -750_000);
    assert.equal(fake.requests.findLast((r) => r.path === '/v1/checkout/sessions')!.form['customer'], customer, 'the pilot\'s customer, so the credit meets its invoices');
    assert.equal((await events(cell.org, 'pilot_credit_applied'))[0]!['to'], 'subscription');

    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id: 'sub_pilot', object: 'subscription', customer, status: 'active', canceled_at: null,
      items: {
        data: ([['seat', 1400, 5], ['tokens', 500, 50], ['simulations', 300, 25], ['systems', 2000, 15]] as const).map(([item, unit, quantity]) => ({
          id: `si_${item}`, price: { id: `price_${item}`, product: `silo_business_${item}`, unit_amount: unit, recurring: { interval: 'month' } }, quantity,
          current_period_start: now, current_period_end: now + 30 * 86_400,
        })),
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
    assert.deepEqual(await statusOf(cell.org), { billing: 'active', plan: 'business' });
    assert.equal((await openEntitlement(cell.org))!.source, 'subscription');
    const [event] = await events(cell.org, 'pilot_converted');
    assert.deepEqual([event!['to'], event!['credited'], event!['seats_moved']], ['subscription', true, 1]);
  });
});

describe('a pilot by invoice, set up by staff (decision 2026-11-27)', () => {
  test('staff invoice it with the purchase order and VAT, and it starts at once', async () => {
    const staff = cell.client('admin-portal');
    await assert.rejects(staff.call(startPilot, { body: { payment: 'card' } }, asStaff(orgs.beta, alice)), { code: 'billing.pilot_staff_invoice' });
    const started = await staff.call(startPilot, { body: { payment: 'invoice', purchaseOrder: 'PO-PILOT-7', billingEmail: 'accounts@beta.example' } },
      asStaff(orgs.beta, alice));
    assert.equal(started.pilot.status, 'active');
    assert.equal(started.checkoutUrl, null);
    const pilot = await pilotOf(orgs.beta);
    assert.deepEqual([pilot.started_by, pilot.started_by_operator_id, pilot.purchase_order], ['staff', alice, 'PO-PILOT-7']);
    const created = fake.requests.findLast((r) => r.path === '/v1/invoices')!;
    assert.deepEqual([created.form['collection_method'], created.form['days_until_due'], created.form['default_tax_rates[0]'], created.form['custom_fields[0][value]']],
      ['send_invoice', '30', VAT, 'PO-PILOT-7']);
    assert.equal(fake.requests.findLast((r) => r.path === '/v1/invoiceitems')!.form['amount'], '750000');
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
    fake.customers.get(pilot.stripe_customer_id)!['balance'] = -250_000;
    offset = 370 * DAY;
    const counts = await sweeps.run(uuidv7());
    offset = 0;
    assert.equal(counts.pilotCreditsExpired, 1);
    const back = fake.requests.findLast((r) => r.path === `/v1/customers/${pilot.stripe_customer_id}/balance_transactions`)!;
    assert.deepEqual([back.form['amount'], back.key], ['250000', `pilot-credit-expired:${pilot.id}`]);
    assert.ok((await pilotOf(cell.org)).credit_settled_at);
    assert.equal((await events(cell.org, 'pilot_credit_expired'))[0]!['unused'], '2500.00');
  });
});

describe('a pilot at sign-up (decision 2026-11-27)', () => {
  test('a subscription\'s fields and a pilot\'s are not mixed', async () => {
    const gateway = cell.client('gateway');
    const base = { firstName: 'Dee', lastName: 'Founder', email: 'mixed@delta.example', organisationName: 'Delta', organisationSlug: 'delta-mixed' };
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot', term: 'monthly', pilotPayment: 'card' } }), { category: 'validation' });
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot' } }), { category: 'validation' });
    const chosen = { tokensPerSeat: 1000, simulationsPerSeat: 5, systems: 15 } as const;
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'business', term: 'monthly', seats: 5, ...chosen, pilotPayment: 'card' } }), { category: 'validation' });
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'business', term: 'monthly', seats: 5 } }), { category: 'validation' },
      'a subscription names what it buys (D301)');
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot', pilotPayment: 'card', ...chosen } }), { category: 'validation' },
      'a pilot\'s allowances are fixed');
    await assert.rejects(gateway.call(startSignup, { body: { ...base, plan: 'pilot', pilotPayment: 'card', purchaseOrder: 'PO-2' } }), { category: 'validation' });
  });

  test('by invoice, the pilot starts when the emailed link is opened', async () => {
    const gateway = cell.client('gateway');
    await gateway.call(startSignup, {
      body: { firstName: 'Dee', lastName: 'Founder', email: 'founder@delta.example', organisationName: 'Delta Ltd', organisationSlug: 'delta', plan: 'pilot', pilotPayment: 'invoice', purchaseOrder: 'PO-9' },
    });
    const token = cell.emailed.signups.findLast((s) => s.email === 'founder@delta.example')!.token;
    const done = await gateway.call(completeSignup, { body: { token, password: PASSWORD } });
    assert.equal(done.checkoutUrl, null, 'by invoice there is no checkout');
    const pilot = await pilotOf(done.organisationId);
    assert.deepEqual([pilot.status, pilot.payment, pilot.purchase_order, pilot.started_by], ['active', 'invoice', 'PO-9', 'signup']);
    assert.equal(fake.customers.get(pilot.stripe_customer_id)!['email'], 'founder@delta.example', 'the invoice goes to the founder');
    assert.deepEqual(await statusOf(done.organisationId), { billing: 'active', plan: 'pilot' });
  });
});
