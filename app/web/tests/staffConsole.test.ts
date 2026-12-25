// The staff console (ENG-745; Tommy, 25 December 2026): the admin portal's own web interface, built from the web client's
// components into its own export and served by the portal on the staff host beside /staff/v1.
//
// - The console's copy of each staff route's method, path and capabilities is the server's.
// - In a real browser, against the admin portal with a stand-in staff identity provider and the real billing service:
//   a member of staff in sales signs in, moves an Enterprise enquiry on, and quotes and drafts a contract below the
//   margin floor, which they may not approve themselves; a member of staff in finance signs in, approves its margin and
//   activates it with the customer's signatory, and the organisation is on Enterprise. Every step says it worked, and
//   no script or style is blocked.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { STAFF_ROUTES } from '../../server/src/contracts/admin-portal/staffApi.contract.ts';
import { submitEnterpriseEnquiry } from '../../server/src/contracts/admin-portal/enterpriseEnquiry.contract.ts';
import { createAdminPortalService } from '../../server/src/routes/admin-portal/index.route.ts';
import { createBillingService } from '../../server/src/routes/billing/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { startFakeOidc, type FakeOidc } from '../../server/tests/services/sso.helper.ts';
import { startFakeXero, xeroEnv, type FakeXero } from '../../server/tests/services/xero.helper.ts';
import { CELL_ID } from '../../server/tests/db/fixtures.helper.ts';
import { STAFF_ROUTE_NEEDS, STAFF_ROUTE_TABLE } from '../staff/src/staff/routes.ts';
import { buildStaffExport, freePort, launch, open, shot, skip, WEB_DIR } from './browser.helper.ts';

test('the console calls each staff route by its own method and path, and asks for the capabilities it needs', () => {
  for (const [name, { method, path: at }] of Object.entries(STAFF_ROUTE_TABLE)) {
    const route = STAFF_ROUTES.find((r) => r.name === name);
    assert.ok(route !== undefined, `${name} is a staff route`);
    assert.deepEqual([method, at], [route.method, route.path], name);
    const needs = STAFF_ROUTE_NEEDS[name as keyof typeof STAFF_ROUTE_NEEDS];
    if (route.access.kind === 'capability') assert.deepEqual([...(needs ?? [])].sort(), [...route.access.anyOf].sort(), `${name}'s capabilities`);
    else assert.equal(needs, undefined, `${name} needs no capability`);
  }
});

const CLIENT_ID = 'silo-staff-console';
const CLIENT_SECRET = randomBytes(24).toString('base64url');
const GROUPS = { 'silo-sales': ['contracts.quote'], 'silo-finance': ['contracts.manage'] };

let cell: ConnectCell;
let idp: FakeOidc;
let xero: FakeXero;
let browser: Browser;
let origin: string;
const problems: string[] = [];
const staff: Record<'alice' | 'bob', string> = { alice: uuidv7(), bob: uuidv7() };

describe('the staff console in a browser (ENG-745)', { skip }, () => {
  before(async () => {
    await buildStaffExport();
    const port = await freePort();
    origin = `http://localhost:${port}`;
    xero = await startFakeXero();
    const xeroSettings = xeroEnv(xero, `${origin}/settings/xero/callback/`);
    cell = await createConnectCell({ credentialEnv: xeroSettings });
    idp = await startFakeOidc(CLIENT_ID, CLIENT_SECRET);
    // As Fleet provisions it: the cell's system organisation, whose credential Silo's Xero tokens are.
    await cell.migrate.query(`insert into iam.organisations (id, name, slug, plan, cell_id, calendar_time_zone, is_system)
      values ($1, 'Silo', 'silo-system', 'enterprise', $2, 'Europe/London', true)`, [uuidv7(), CELL_ID]);
    for (const [name, display] of [['alice', 'Alice Sales'], ['bob', 'Bob Finance']] as const) {
      await cell.migrate.query(
        `insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
         values ($1, $2, $3, 'sc', true, false, 'active')`, [staff[name], `sub-${name}-${staff[name]}`, display]);
    }
    await cell.start(createBillingService({ sweep: false }), 'billing', 'test_billing', {
      PAYMENTS_API_URL: 'http://127.0.0.1:1', PAYMENTS_API_KEY: 'sk_test_fake_key_1234', PAYMENTS_WEBHOOK_SECRET: 'whsec_test_secret_5678',
      ...xeroSettings, HTTP_MAX_BODY_BYTES: String(16 * 1024 * 1024),
    });
    await cell.start(createAdminPortalService({ sweep: false }), 'admin-portal', 'test_app', {
      IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'), ADMIN_PORTAL_PUBLIC_ORIGIN: origin, ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
      ADMIN_PORTAL_PUBLIC_PORT: String(port), ADMIN_PORTAL_WEB_ROOT: path.join(WEB_DIR, 'staff', 'out'),
      ADMIN_PORTAL_IDP_ISSUER: idp.issuer, ADMIN_PORTAL_IDP_CLIENT_ID: CLIENT_ID, ADMIN_PORTAL_IDP_CLIENT_SECRET: CLIENT_SECRET,
      ADMIN_PORTAL_IDP_ALLOW_INSECURE: 'true', ADMIN_PORTAL_GROUP_CAPABILITIES: JSON.stringify(GROUPS), PG_REPORT_URL: cell.h.url('test_report'),
    });
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await idp?.close();
    await xero?.close();
  });

  /** Signs in through the stand-in staff identity provider, with a security key and the groups given. */
  async function signIn(page: Page, name: 'alice' | 'bob', groups: string[]): Promise<void> {
    await page.goto(`${origin}/`);
    await page.waitForURL(/\/sign-in\/\?next=%2F$/);
    await page.getByRole('heading', { name: 'Sign in to the staff console' }).waitFor();
    idp.next = { claims: { sub: `sub-${name}-${staff[name]}`, amr: ['pwd', 'hwk'], groups } };
    await page.getByRole('button', { name: 'Sign in with the staff identity provider' }).click();
    await page.waitForURL(`${origin}/`);
    await page.getByRole('heading', { name: 'Organisations', level: 1 }).waitFor();
  }

  const contractRow = (page: Page) => page.getByRole('table', { name: 'Contracts' }).getByRole('row').nth(1);

  test('sales: signed in through the identity provider, an enquiry moved on, a contract quoted and drafted below the floor', async () => {
    const page = await open(browser, problems);
    const sent = await cell.client('gateway').call(submitEnterpriseEnquiry, { body: {
      name: 'Dana Ops', email: 'dana@battlelab.example', organisationName: 'Defence BattleLab', seats: 40, needs: ['pilot', 'sovereign'],
      client: { address: '198.51.100.7' },
    } });
    await signIn(page, 'alice', ['silo-sales']);
    await page.getByText('Alice Sales').waitFor();
    await shot(page, 'staff-organisations');

    // An enquiry, marked contacted.
    await page.getByRole('link', { name: 'Enquiries' }).click();
    await page.getByRole('heading', { name: 'Enquiries', level: 1 }).waitFor();
    const enquiry = page.getByRole('row').filter({ hasText: sent.reference });
    await enquiry.getByText('Defence BattleLab').waitFor();
    await enquiry.getByRole('button', { name: 'Mark contacted' }).click();
    await page.getByText(`${sent.reference} marked contacted`).waitFor();
    await enquiry.getByText('Contacted').waitFor();
    await shot(page, 'staff-enquiries');

    // The organisation, and a contract quoted below the margin floor.
    await page.getByRole('link', { name: 'Organisations' }).click();
    const { rows: [acme] } = await cell.migrate.query('select name from iam.organisations where id = $1', [cell.org]);
    await page.getByRole('link', { name: acme.name }).click();
    await page.getByRole('heading', { name: acme.name, level: 1 }).waitFor();
    await page.getByText('No contracts yet').waitFor();
    await page.getByRole('button', { name: 'New contract' }).click();
    const dialog = page.getByRole('dialog', { name: 'New contract' });
    await dialog.getByLabel('Platform fee (£ a year)').fill('1000');
    await dialog.getByLabel('Seat rate (£ a seat a month)').fill('1');
    await dialog.getByLabel('Purchase order (optional)').fill('PO-77812');
    await dialog.getByRole('button', { name: 'Price it' }).click();
    await dialog.getByText('Below the margin floor').waitFor();
    await dialog.getByText('Silo\'s cost', { exact: true }).waitFor();
    await dialog.getByText('Over the term (12 months)').waitFor({ timeout: 2_000 });
    await shot(page, 'staff-contract-quote');
    // A change is priced again before it is drafted.
    await dialog.getByLabel('Seats').fill('26');
    await dialog.getByText('The terms have changed since they were priced: price them again.').waitFor();
    await dialog.getByRole('button', { name: 'Price it' }).click();
    await dialog.getByRole('button', { name: 'Draft the contract' }).click();
    await page.getByText('Contract drafted. It is below the margin floor, so another member of staff approves it next.').waitFor();
    await contractRow(page).getByText('Awaiting margin approval').waitFor();
    await contractRow(page).getByText('You', { exact: true }).waitFor();
    assert.equal(await contractRow(page).getByRole('button', { name: 'Approve margin' }).isDisabled(), true, 'not by its author, nor without contracts.manage');
    await shot(page, 'staff-contract-awaiting');
    const [drafted] = (await cell.migrate.query('select status, seat_count, purchase_order_ref, created_by from billing.contracts where organisation_id = $1', [cell.org])).rows;
    assert.deepEqual([drafted.status, drafted.seat_count, drafted.purchase_order_ref, drafted.created_by], ['awaiting_margin_approval', 26, 'PO-77812', staff.alice]);

    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForURL(/\/sign-in\/$/);
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('finance: the margin approved by someone other than its author, then activated with the customer\'s signatory', async () => {
    const page = await open(browser, problems);
    await signIn(page, 'bob', ['silo-finance']);
    const { rows: [acme] } = await cell.migrate.query('select name from iam.organisations where id = $1', [cell.org]);
    await page.getByRole('link', { name: acme.name }).click();
    await contractRow(page).getByText('Another member of staff').waitFor();
    await contractRow(page).getByRole('button', { name: 'Approve margin' }).click();
    await page.getByText('Margin approved. The contract can be activated once it is signed.').waitFor();
    await contractRow(page).getByText('Draft', { exact: true }).waitFor();
    await contractRow(page).getByRole('button', { name: 'Activate' }).click();
    const dialog = page.getByRole('dialog', { name: 'Activate the contract' });
    await dialog.getByLabel('Signed for the customer by').fill('Dana Ops, Head of Data');
    await shot(page, 'staff-contract-activate');
    await dialog.getByRole('button', { name: 'Activate' }).click();
    await page.getByText('Contract activated. The organisation is on Enterprise with its terms.').waitFor();
    await contractRow(page).getByText('Active', { exact: true }).waitFor();
    await contractRow(page).getByText('Signed by Dana Ops, Head of Data').waitFor();
    await page.getByText('Enterprise', { exact: true }).waitFor();
    await shot(page, 'staff-contract-active');
    const [active] = (await cell.migrate.query(
      'select c.status, c.signed_by, c.countersigned_by, c.margin_approved_by, o.plan from billing.contracts c join iam.organisations o on o.id = c.organisation_id where c.organisation_id = $1',
      [cell.org])).rows;
    assert.deepEqual([active.status, active.signed_by, active.countersigned_by, active.margin_approved_by, active.plan],
      ['active', 'Dana Ops, Head of Data', staff.bob, staff.bob, 'enterprise']);
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('finance connects Silo\'s Xero through Xero\'s own sign-in, sees what is connected, and disconnects it (ENG-714)', async () => {
    const page = await open(browser, problems);
    await signIn(page, 'bob', ['silo-finance']);
    await page.getByRole('link', { name: 'Xero', exact: true }).click();
    await page.getByRole('heading', { name: 'Xero', level: 1 }).waitFor();
    await page.getByRole('heading', { name: 'Not connected' }).waitFor();
    await page.getByText(`${origin}/settings/xero/callback/`).waitFor();
    await shot(page, 'staff-xero-not-connected');
    await page.getByRole('button', { name: 'Connect Xero' }).click();
    // Xero's sign-in (the stand-in agrees at once) returns to the console, which finishes the connection.
    await page.getByText('Xero connected: Silo Technologies Ltd.').waitFor();
    await page.waitForURL(`${origin}/settings/xero/`);
    await page.getByRole('heading', { name: 'Connected' }).waitFor();
    await page.getByText('Silo Technologies Ltd', { exact: true }).waitFor();
    await page.locator('#main').getByText('Bob Finance', { exact: true }).waitFor();
    await page.getByText('At once, by Xero\'s webhook, and every 15 minutes').waitFor();
    await shot(page, 'staff-xero-connected');
    const { rows: [live] } = await cell.migrate.query(`select tenant_name, connected_by from billing.ledger_connections where status = 'connected'`);
    assert.deepEqual([live.tenant_name, live.connected_by], ['Silo Technologies Ltd', staff.bob]);

    // With Xero connected, an invoice for the signed contract is drafted there and sent from here.
    await page.getByRole('link', { name: 'Organisations' }).click();
    const { rows: [acme] } = await cell.migrate.query('select name from iam.organisations where id = $1', [cell.org]);
    await page.getByRole('link', { name: acme.name }).click();
    await page.getByText('No invoices yet').waitFor();
    await contractRow(page).getByRole('button', { name: 'Raise invoice' }).click();
    const raise = page.getByRole('dialog', { name: 'Raise an invoice' });
    assert.equal(await raise.getByLabel('Purchase order').inputValue(), 'PO-77812', 'the contract\'s purchase order');
    await raise.getByLabel('Customer\'s accounts email').fill('accounts@acme.example');
    await shot(page, 'staff-invoice-raise');
    await raise.getByRole('button', { name: 'Raise the invoice' }).click();
    await page.getByText('Drafted in Xero as INV-0001. Send it when it is right.').waitFor();
    const invoiceRow = page.getByRole('table', { name: 'Invoices' }).getByRole('row').nth(1);
    await invoiceRow.getByText('Draft', { exact: true }).waitFor();
    await invoiceRow.getByRole('button', { name: 'Send' }).click();
    await page.getByText('INV-0001 sent: Xero has emailed it to the customer.').waitFor();
    await invoiceRow.getByText('Sent', { exact: true }).waitFor();
    await shot(page, 'staff-invoice-sent');
    const sent = [...xero.invoices.values()][0]!;
    assert.deepEqual([sent.Status, sent.Reference, sent.Contact.EmailAddress, xero.emailed.length], ['AUTHORISED', 'PO-77812', 'accounts@acme.example', 1]);

    // Part of it paid in Xero: checked from Settings › Xero, it shows as part-paid; a credit note then reduces what is due.
    xero.pay(sent.InvoiceID, 500);
    await page.getByRole('link', { name: 'Xero', exact: true }).click();
    await page.getByRole('button', { name: 'Check for payments now' }).click();
    await page.getByText('1 checked: 0 newly paid, 1 changed.').waitFor();
    await page.getByRole('link', { name: 'Organisations' }).click();
    await page.getByRole('link', { name: acme.name }).click();
    await invoiceRow.getByText('Part paid', { exact: true }).waitFor();
    await invoiceRow.getByRole('button', { name: 'Credit' }).click();
    const credit = page.getByRole('dialog', { name: 'Credit INV-0001' });
    await credit.getByLabel('Amount (£, before VAT)').fill('100');
    await credit.getByLabel('Why').fill('One seat fewer from 1 February');
    await credit.getByRole('button', { name: 'Raise the credit note' }).click();
    await page.getByText('Credited £120 against INV-0001, VAT included.').waitFor();
    await shot(page, 'staff-invoice-part-paid');
    assert.equal([...xero.creditNotes.values()][0]!.LineItems[0].Description, 'One seat fewer from 1 February');

    // A purchase order (ENG-746): uploaded against the contract, read, checked against it, and invoiced from it.
    const { rows: [term] } = await cell.migrate.query(`select term_start::text as s, term_end::text as e from billing.contracts where organisation_id = $1 and status = 'active'`, [cell.org]);
    const letter = ['Defence BattleLab Ltd', 'PURCHASE ORDER', 'PO Number: PO-55120', '', 'Invoice address:', 'Defence BattleLab Ltd', 'Accounts Payable',
      '1 Parade Road', '', 'Send invoices to accounts.payable@battlelab.example', `Silo for the period ${term.s} to ${term.e}`, 'Total £1,574.40'].join('\n');
    await page.getByLabel('Purchase order file').setInputFiles({ name: 'PO-55120.txt', mimeType: 'text/plain', buffer: Buffer.from(letter) });
    const review = page.getByRole('dialog', { name: 'Purchase order PO-55120' });
    await review.getByText(/PURCHASE ORDER/).waitFor();
    assert.equal(await review.getByLabel('Accounts email').inputValue(), 'accounts.payable@battlelab.example');
    await review.getByText('£1574.40, what the contract says is due for 12 months with VAT.').waitFor();
    await shot(page, 'staff-purchase-order-review');
    await review.getByRole('button', { name: 'Create the invoice' }).click();
    await page.getByText('Drafted in Xero as INV-0002. Send it from Invoices below when it is right.').waitFor();
    const poRow = page.getByRole('table', { name: 'Purchase orders' }).getByRole('row').nth(1);
    await poRow.getByText('Invoiced', { exact: true }).waitFor();

    // Every contract invoice in one place, the draft from the PO to send.
    await page.getByRole('link', { name: 'Invoices' }).click();
    await page.getByRole('heading', { name: 'Invoices', level: 1 }).waitFor();
    await page.getByText('1 to send').waitFor();
    const fromPo = page.getByRole('table', { name: 'Contract invoices' }).getByRole('row').filter({ hasText: 'PO-55120' });
    await fromPo.getByText('Draft: to send').waitFor();
    await shot(page, 'staff-contract-invoices');

    await page.getByRole('link', { name: 'Xero', exact: true }).click();
    await page.getByRole('heading', { name: 'Connected' }).waitFor();

    await page.getByRole('button', { name: 'Disconnect' }).click();
    const confirm = page.getByRole('dialog', { name: 'Disconnect Xero?' });
    await confirm.getByRole('button', { name: 'Disconnect' }).click();
    await page.getByText('Xero disconnected. Silo\'s access is revoked at Xero.').waitFor();
    await page.getByRole('heading', { name: 'Not connected' }).waitFor();
    assert.equal(xero.revoked.length, 1, 'revoked at Xero');
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });

  test('a new organisation for a contract, deployed on the shared cloud, its first administrator\'s link issued to copy (ENG-747)', async () => {
    const page = await open(browser, problems);
    await signIn(page, 'bob', ['silo-finance', 'silo-sales']);
    await page.getByRole('button', { name: 'New organisation' }).click();
    const make = page.getByRole('dialog', { name: 'New organisation' });
    await make.getByLabel('Organisation name').fill('Northwind Water Ltd');
    assert.equal(await make.getByLabel('Short name').inputValue(), 'northwind-water-ltd');
    await make.getByRole('button', { name: 'Make the organisation' }).click();
    await page.getByText('Northwind Water Ltd made. Quote its contract next.').waitFor();
    await page.getByRole('heading', { name: 'Northwind Water Ltd', level: 1 }).waitFor();
    const id = new URL(page.url()).searchParams.get('id')!;
    // Its contract, quoted, approved and signed as before: here written as billing activates one.
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    await cell.migrate.query(
      `insert into billing.contracts (id, organisation_id, status, platform_fee, seat_count, seat_rate, token_allocation, daily_token_limit,
         simulation_allocation, storage_included_bytes, capabilities, term_start, term_end, payment_terms, created_by, signed_by, countersigned_at, countersigned_by)
       values ($1, $2, 'active', 30000, 25, 50, 5000, 200, 30, 0, '{sso}', $3, $4, 'Net 30', $5, 'Nia Water', now(), $5)`,
      [uuidv7(), id, day(0), day(364), staff.bob]);
    await page.reload();
    await page.getByText('Not deployed yet').waitFor();
    await contractRow(page).getByRole('button', { name: 'Deploy' }).click();
    const deploy = page.getByRole('dialog', { name: 'Deploy the contract' });
    assert.equal(await deploy.getByRole('radio', { name: 'Shared cloud' }).isChecked(), true);
    await deploy.getByRole('button', { name: 'Start the deployment' }).click();
    await page.getByText('Shared cloud: ready. Issue the link for their first administrator.').waitFor();
    await page.getByText('Placed on this shared cell').waitFor();
    await page.getByRole('button', { name: 'Issue the link' }).click();
    await page.getByText('Send this link to their first administrator').waitFor();
    await page.getByText(/\/claim\/#token=silo_clm_/).waitFor();
    await page.getByRole('button', { name: 'Copy the link' }).waitFor();
    await shot(page, 'staff-deployment-link');
    const { rows: [claim] } = await cell.migrate.query('select count(*)::int as n from iam.organisation_claims where organisation_id = $1 and used_at is null and revoked_at is null', [id]);
    assert.equal(claim.n, 1);
    assert.deepEqual(problems, [], 'no script or style blocked, no error thrown');
    await page.context().close();
  });
});
