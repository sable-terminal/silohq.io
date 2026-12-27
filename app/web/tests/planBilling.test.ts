// A self-serve plan on the billing page, in a real browser (ENG-744; Tommy, 25 December 2026): the plan, its users, its
// price a user and a year, and what it gives; changing plan says what each choice does before it is made. A cheaper plan
// waits for the renewal, named with its date, and choosing the plan held again cancels the move. Neither calls the
// payment provider, so both are made here; a dearer plan is only chosen, its effect read (billing.test.ts makes it
// against the provider's stand-in). The subscription is written as the payment webhook would write it. No script or
// style is blocked.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createBillingService } from '../../server/src/routes/billing/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { CELL_ID } from '../../server/tests/db/fixtures.helper.ts';
import { provisionOrganisation } from '../../server/src/db/scripts/provision.script.ts';
import { withTransaction } from '../../server/src/infra/postgres.infra.ts';
import { PASSWORD } from '../../server/tests/services/connect.helper.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let cell: ConnectCell;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];
const renewal = new Date(Date.now() + 200 * 86_400_000);
const renewalWords = renewal.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

describe('a self-serve plan on the billing page (ENG-744)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    await cell.start(createBillingService({ sweep: false }), 'billing', 'test_billing', {
      PAYMENTS_API_URL: 'http://127.0.0.1:1', PAYMENTS_API_KEY: 'sk_test_fake_key_1234', PAYMENTS_WEBHOOK_SECRET: 'whsec_test_secret_5678',
    });
    // What the shell reads, as the settings test starts it.
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    await cell.signIn('root@acme.example');
    // As the payment webhook writes it: Professional for five users, renewing in 200 days, and its entitlement.
    const subscription = uuidv7();
    await cell.migrate.query(
      `insert into billing.subscriptions (id, organisation_id, plan, seat_count, term, stripe_customer_id, stripe_subscription_id,
         current_period_start, current_period_end, status)
       values ($1, $2, 'professional', 5, 'annual', 'cus_plan', 'sub_plan', now() - interval '165 days', $3, 'active')`,
      [subscription, cell.org, renewal.toISOString()]);
    await cell.migrate.query(
      `insert into billing.entitlements (id, organisation_id, seats, tokens_per_seat_period, simulations_per_seat_period, daily_token_limit,
         storage_included_bytes, capabilities, source, subscription_id, connections_limit, plan, compute_seconds_period, concurrency_per_person,
         support, effective_from)
       values ($1, $2, 5, 2500, 15, 100, $3, '{sso}', 'subscription', $4, 20, 'professional', 144000, 4, 'standard', now())`,
      [uuidv7(), cell.org, String(200 * 1024 ** 3), subscription]);
    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/settings/billing/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/settings/billing/`);
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
  });

  const pendingPlan = async () => (await cell.migrate.query(
    'select pending_plan from billing.subscriptions where organisation_id = $1', [cell.org])).rows[0]?.pending_plan as string | null;

  test('the plan, its users, its price a user and a year, and what it gives', async () => {
    const plan = page.locator('section', { has: page.getByRole('heading', { name: 'Plan', exact: true }) }).first();
    await plan.getByText('Professional', { exact: true }).waitFor();
    await plan.getByText('£200.00 a month, paid yearly').waitFor();
    await plan.getByText('£12,000.00 + VAT a year').waitFor();
    const gives = page.locator('section', { has: page.getByRole('heading', { name: 'What it gives you' }) }).first();
    await gives.getByText('Jobs a person runs at once').waitFor();
    await gives.getByText('Standard', { exact: true }).waitFor();
    await shot(page, 'billing-plan');
    assert.deepEqual(problems, []);
  });

  test('changing plan says what each choice does; a cheaper one waits for the renewal, and choosing the plan held cancels it', async () => {
    await page.getByRole('button', { name: 'Change plan' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change plan' });
    assert.equal(await dialog.getByRole('radio', { name: /^Professional, .*\(your plan\)$/ }).isChecked(), true);
    assert.equal(await dialog.getByRole('button', { name: 'Keep this plan' }).isDisabled(), true, 'nothing to change yet');

    // A dearer plan: what it does, read before it is made.
    await dialog.getByRole('radio', { name: /^Business, / }).check();
    await dialog.getByText('Business starts now. The rest of this year is invoiced at once and everyone\'s allowances rise straight away.').waitFor();
    await dialog.getByRole('cell', { name: '£21,000.00 + VAT' }).waitFor();
    await dialog.getByRole('button', { name: 'Upgrade now' }).waitFor();
    await shot(page, 'billing-plan-upgrade');

    // A cheaper plan: kept for the renewal, nothing changed now.
    await dialog.getByRole('radio', { name: /^Starter, / }).check();
    await dialog.getByText(`Starter starts at your renewal, on ${renewalWords}. Until then you keep Professional; nothing is refunded.`).waitFor();
    await dialog.getByRole('button', { name: 'Change at renewal' }).click();
    await page.getByText('Starter starts at your renewal.').waitFor();
    await page.getByText('Starter from your renewal').waitFor();
    await page.getByText(`You move to Starter on ${renewalWords}. Until then you keep Professional and its allowances.`).waitFor();
    assert.equal(await pendingPlan(), 'starter');
    await shot(page, 'billing-plan-pending');

    // Choosing the plan held again cancels the move.
    await page.getByRole('button', { name: 'Change plan' }).click();
    assert.equal(await dialog.getByRole('radio', { name: /^Starter, / }).isChecked(), true, 'the move asked for is what is chosen');
    await dialog.getByRole('radio', { name: /^Professional, / }).check();
    await dialog.getByText('You stay on Professional; the move at renewal is cancelled.').waitFor();
    await dialog.getByRole('button', { name: 'Keep this plan' }).click();
    await page.getByText('You stay on Professional.').waitFor();
    await page.getByText('Starter from your renewal').waitFor({ state: 'detached' });
    assert.equal(await pendingPlan(), null);
    assert.deepEqual(problems, []);
  });

  test('an organisation not yet paid for opens only its billing page, to pay; once paid, everything (ENG-773)', async () => {
    const made = await withTransaction(cell.migrate, {}, (db) => provisionOrganisation(db, {
      slug: 'india', name: 'India Works', email: 'root@india.example', firstName: 'Ida', lastName: 'Root', password: PASSWORD, cellId: CELL_ID,
      plan: 'starter', timeZone: 'Europe/London',
    }, { ARGON2_MEMORY_KIB: '1024', ARGON2_PASSES: '1' }));
    await cell.migrate.query(`update iam.organisations set billing_status = 'awaiting_payment' where id = $1`, [made.organisationId]);
    const unpaid = await open(browser, problems);
    await unpaid.goto(`${origin}/`);
    await unpaid.waitForURL(/\/sign-in\//);
    await signIn(unpaid, 'root@india.example', PASSWORD, 'india');
    await unpaid.getByRole('heading', { name: 'Pay for your plan to start' }).waitFor();
    await unpaid.getByText('India Works is set up, but its plan has not been paid for.', { exact: false }).waitFor();
    await shot(unpaid, 'billing-payment-required');
    await unpaid.getByRole('link', { name: 'Pay for your plan' }).click();
    await unpaid.waitForURL(`${origin}/settings/billing/`);
    await unpaid.getByRole('button', { name: 'Choose a plan and pay' }).waitFor();
    await unpaid.getByText('Not paid for yet.').waitFor();
    assert.equal(await unpaid.locator('nav[aria-label="Main"]').count(), 0, 'the billing page alone, without the workspace');
    await shot(unpaid, 'billing-payment-required-page');

    // Paid: Silo opens on its own.
    await cell.migrate.query(`update iam.organisations set billing_status = 'active' where id = $1`, [made.organisationId]);
    await unpaid.goto(`${origin}/`);
    await unpaid.getByRole('heading', { name: 'Pay for your plan to start' }).waitFor({ state: 'detached', timeout: 20_000 });
    await unpaid.locator('nav[aria-label="Main"]').waitFor();
    assert.deepEqual(problems, []);
    await unpaid.close();
  });
});
