// Silo's ledger, connected (ENG-714, docs/siloBilling.doc.md 2.3): Silo Technologies' Xero organisation, connected by a
// member of staff through Xero's sign-in, against a stand-in of Xero. The tokens are the credential service's alone:
// sealed under Silo's system organisation, each opening in the unwrap ledger, the refresh token rotated on every refresh.
//
// What it shows: a sign-in is finished once, only by whoever began it; the connection names the Xero organisation and
// who connected it; a call to Xero refreshes a token Xero no longer takes and seals the new refresh token over the old;
// Xero's rate limit is answered with its wait; a refresh Xero refuses shreds the token and marks the connection failed;
// connecting again replaces it; disconnecting revokes it at Xero; only Xero's accounting API is reachable.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import * as bc from '../../src/contracts/billing/contract.contract.ts';
import * as lc from '../../src/contracts/billing/ledger.contract.ts';
import { readBilling } from '../../src/contracts/billing/subscription.contract.ts';
import { sendLedgerRequest } from '../../src/contracts/credential/ledger.contract.ts';
import { createBillingService } from '../../src/routes/billing/index.route.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from './connect.helper.ts';
import { startFakeXero, xeroEnv, type FakeXero } from './xero.helper.ts';
import * as po from '../../src/contracts/billing/purchaseOrder.contract.ts';
import { pdf } from '../fixtures/documents.fixture.ts';

const REDIRECT = 'https://staff.silo.test/settings/xero/callback/';
let cell: ConnectCell;
let xero: FakeXero;
let staff: ServiceClient;
let billing: ServiceClient;
let systemOrg: string;
const alice = uuidv7();
const bob = uuidv7();

before(async () => {
  xero = await startFakeXero();
  cell = await createConnectCell({ credentialEnv: xeroEnv(xero, REDIRECT) });
  // As Fleet provisions them: the cell's system organisation, and two members of staff.
  systemOrg = uuidv7();
  await cell.migrate.query(`insert into iam.organisations (id, name, slug, plan, cell_id, calendar_time_zone, is_system)
    values ($1, 'Silo', 'silo-system', 'enterprise', $2, 'Europe/London', true)`, [systemOrg, CELL_ID]);
  for (const [id, name] of [[alice, 'Alice Finance'], [bob, 'Bob Sales']] as const) {
    await cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident, sovereign_access_listed, status)
      values ($1, $2, $3, 'sc', true, false, 'active')`, [id, `sub-${id}`, name]);
  }
  await cell.start(createBillingService({ sweep: false }), 'billing', 'test_billing', {
    PAYMENTS_API_URL: 'http://127.0.0.1:1', PAYMENTS_API_KEY: 'sk_test_fake_key_1234', PAYMENTS_WEBHOOK_SECRET: 'whsec_test_secret_5678',
    ...xeroEnv(xero, REDIRECT),
    // Purchase orders of up to 10 MB (ENG-746).
    HTTP_MAX_BODY_BYTES: String(16 * 1024 * 1024),
  });
  staff = cell.client('admin-portal');
  billing = cell.client('billing');
});

after(async () => {
  await cell?.close();
  await xero?.close();
});

const as = (operatorId: string) => ({ request: { operatorId }, correlationId: uuidv7() });
const refused = async (work: Promise<unknown>, code: string) => assert.rejects(work, (e: { code?: string }) => e.code === code);

/** Begins a sign-in and follows Xero's answer to the console, as a browser would: the code and the state. */
async function signInAt(operatorId: string): Promise<{ code: string; state: string; authorise: URL }> {
  const started = await staff.call(lc.startLedgerConnection, {}, as(operatorId));
  const authorise = new URL(started.authoriseUrl);
  const back = await fetch(authorise, { redirect: 'manual' });
  const location = new URL(back.headers.get('location')!);
  assert.equal(`${location.origin}${location.pathname}`, REDIRECT);
  return { code: location.searchParams.get('code')!, state: location.searchParams.get('state')!, authorise };
}

const ledgerRow = async () => (await cell.migrate.query(
  `select id, credential_id, tenant_name, status, failure, last_heard_at from billing.ledger_connections where status <> 'disconnected'`)).rows[0];
const credentialRow = async (id: string) => (await cell.migrate.query(
  'select organisation_id, connection_id, purpose, ciphertext, revoked_at, last_four from connect.connection_credentials where id = $1', [id])).rows[0];
const unwraps = async (id: string) => Number((await cell.migrate.query(
  `select count(*)::int as n from iam.credential_unwraps where connection_credential_id = $1 and reason = 'ledger' and calling_service = 'billing'`, [id])).rows[0].n);
const asSilo = () => ({ request: { organisationId: systemOrg }, correlationId: uuidv7() });

describe('connecting Silo\'s Xero (ENG-714)', () => {
  test('nothing is connected at first; Silo\'s Xero app is configured, with its webhooks and where Xero returns staff', async () => {
    const read = await staff.call(lc.readLedgerConnection, {}, as(alice));
    assert.deepEqual(read, { configured: true, webhooksConfigured: true, redirectUri: REDIRECT, connection: null });
  });

  test('a sign-in goes to Xero for invoices and contacts, kept connected; it is finished once, only by whoever began it', async () => {
    const { code, state, authorise } = await signInAt(alice);
    assert.equal(`${authorise.origin}${authorise.pathname}`, xero.loginUrl);
    assert.deepEqual([authorise.searchParams.get('client_id'), authorise.searchParams.get('redirect_uri'), authorise.searchParams.get('scope')],
      [xero.clientId, REDIRECT, 'openid offline_access accounting.transactions accounting.contacts']);
    await refused(staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(bob)), 'ledger.flow_invalid');
    const connected = await staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(alice));
    assert.deepEqual([connected.tenantName, connected.tenantId, connected.status, connected.connectedByName],
      ['Silo Technologies Ltd', xero.tenant.tenantId, 'connected', 'Alice Finance']);
    assert.ok(connected.grantedScopes.includes('accounting.transactions'));
    await refused(staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(alice)), 'ledger.flow_invalid');

    // The refresh token is the credential service's, sealed under Silo's system organisation; nothing of it is in clear.
    const row = await ledgerRow();
    const credential = await credentialRow(row.credential_id);
    assert.deepEqual([credential.organisation_id, credential.connection_id, credential.purpose, credential.revoked_at], [systemOrg, null, 'ledger_token', null]);
    assert.ok(!Buffer.from(credential.ciphertext).toString('latin1').includes('refresh-'), 'sealed, not in clear');
    assert.equal((await staff.call(lc.readLedgerConnection, {}, as(bob))).connection?.tenantName, 'Silo Technologies Ltd');
  });

  test('a call to Xero as Silo: a token Xero no longer takes is refreshed under the ledger reason and the new refresh token sealed over the old', async () => {
    const row = await ledgerRow();
    const first = await billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo());
    assert.deepEqual([first.status, first.body], [200, { Contacts: [] }]);
    assert.equal(await unwraps(row.credential_id), 0, 'the access token from connecting, in memory: nothing opened');
    const before = await credentialRow(row.credential_id);
    xero.expireAccess();
    const again = await billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo());
    assert.equal(again.status, 200);
    assert.equal(await unwraps(row.credential_id), 1, 'opened once, to refresh');
    const after = await credentialRow(row.credential_id);
    assert.notDeepEqual(after.ciphertext, before.ciphertext, 'Xero rotated it, and the new one is sealed over the old');
    assert.equal(xero.requests.at(-1)!.headers['xero-tenant-id'], xero.tenant.tenantId);

    // Xero's rate limit comes back with its wait, for billing to honour.
    xero.rateLimitNext = 1;
    const limited = await billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo());
    assert.deepEqual([limited.status, limited.retryAfterSeconds], [429, 1]);

    // Only Xero's accounting API: its sign-in and connections are not reachable this way.
    await refused(billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/connections' as never } }, asSilo()), 'contract.request_invalid');
    await refused(billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/../../connect/token' } }, asSilo()), 'contract.request_invalid');
  });

  test('a refresh Xero refuses shreds the token: Xero is disconnected until staff connect it again, which replaces it', async () => {
    const row = await ledgerRow();
    xero.expireAccess();
    xero.revokeRefresh();
    await refused(billing.call(sendLedgerRequest, { body: { credentialId: row.credential_id, tenantId: xero.tenant.tenantId, method: 'GET', path: '/api.xro/2.0/Contacts' } }, asSilo()), 'ledger.disconnected');
    const shredded = await credentialRow(row.credential_id);
    assert.ok(shredded.revoked_at !== null && shredded.ciphertext === null);

    const { code, state } = await signInAt(bob);
    const again = await staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(bob));
    assert.equal(again.connectedByName, 'Bob Sales');
    const live = (await cell.migrate.query(`select count(*)::int as n from billing.ledger_connections where status <> 'disconnected'`)).rows[0].n;
    assert.equal(live, 1, 'one connection at a time');
  });

  test('disconnecting revokes the token at Xero and shreds it; nothing is then connected', async () => {
    const row = await ledgerRow();
    const revokedBefore = xero.revoked.length;
    assert.deepEqual(await staff.call(lc.disconnectLedger, {}, as(alice)), { disconnected: true });
    assert.equal(xero.revoked.length, revokedBefore + 1, 'revoked at Xero');
    assert.ok((await credentialRow(row.credential_id)).revoked_at !== null);
    const { rows: [closed] } = await cell.migrate.query('select status, disconnected_by from billing.ledger_connections where id = $1', [row.id]);
    assert.deepEqual([closed.status, closed.disconnected_by], ['disconnected', alice]);
    assert.equal((await staff.call(lc.readLedgerConnection, {}, as(alice))).connection, null);
    assert.deepEqual(await staff.call(lc.disconnectLedger, {}, as(alice)), { disconnected: false });
  });

  test('only staff, from the admin portal', async () => {
    await refused(staff.call(lc.startLedgerConnection, {}, { request: {}, correlationId: uuidv7() }), 'billing.staff_required');
  });
});

describe('contract invoices in Silo\'s Xero (ENG-714)', () => {
  let contractId: string;
  let root: Awaited<ReturnType<ConnectCell['signIn']>>;
  const onOrg = (operatorId: string) => ({ request: { organisationId: cell.org, operatorId }, correlationId: uuidv7() });
  const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const raise = (requestKey: string, extra: Record<string, unknown> = {}) => staff.call(bc.raiseContractInvoice, {
    params: { contractId },
    body: { lines: [{ description: 'Platform fee', amount: '30000.00' }, { description: 'Seats, 25 a year', amount: '15000.00' }],
      periodStart: day(0), periodEnd: day(364), requestKey, ...extra } as never,
  }, onOrg(alice));
  const customerSees = async () => ((await cell.client('gateway').call(readBilling, {}, cell.as(root))).invoices as { id: string; status: string }[]);

  before(async () => {
    root = await cell.signIn('root@acme.example');
    const { code, state } = await signInAt(alice);
    await staff.call(lc.completeLedgerConnection, { body: { code, state } }, as(alice));
    // An Enterprise contract, signed: drafted by Bob, its margin approved and activated by Alice.
    const created = await staff.call(bc.createContract, { body: { terms: {
      platformFee: '30000', seatCount: 25, seatRate: '50', tokenAllocation: 5000, dailyTokenLimit: 200, simulationAllocation: 30,
      storageIncludedBytes: 0, termStart: day(0), termEnd: day(364), paymentTerms: 'Net 30', purchaseOrderRef: 'PO-ACME-881',
    } as never, levers: {} } }, onOrg(bob));
    contractId = created.contract.id;
    let version = created.contract.version;
    if (created.contract.status === 'awaiting_margin_approval') {
      version = (await staff.call(bc.approveContractMargin, { params: { contractId }, body: { version } }, onOrg(alice))).version;
    }
    await staff.call(bc.activateContract, { params: { contractId }, body: { version, signedBy: 'Dana Ops, Head of Data' } }, onOrg(alice));
  });

  test('raised, it is drafted in Xero: the customer as a contact, each line coded to sales with VAT, the PO as its reference, due in 30 days', async () => {
    const key = uuidv7();
    const drafted = await raise(key, { billingEmail: 'accounts@acme.example' });
    assert.deepEqual([drafted.status, drafted.ledgerNumber, drafted.amount, drafted.purchaseOrder, drafted.terms, drafted.dueDate, drafted.sentAt],
      ['draft', 'INV-0001', '54000.00', 'PO-ACME-881', 'net 30', day(30), null]);
    const invoice = xero.invoices.get(drafted.ledgerInvoiceId!)!;
    assert.deepEqual([invoice.Type, invoice.Status, invoice.Reference, invoice.LineAmountTypes, invoice.SubTotal, invoice.TotalTax, invoice.Total],
      ['ACCREC', 'DRAFT', 'PO-ACME-881', 'Exclusive', 45000, 9000, 54000]);
    assert.deepEqual(invoice.LineItems.map((l: { AccountCode: string; TaxType: string; UnitAmount: number }) => [l.AccountCode, l.TaxType, l.UnitAmount]),
      [['200', 'OUTPUT2', 30000], ['200', 'OUTPUT2', 15000]]);
    const { rows: [org] } = await cell.migrate.query('select name from iam.organisations where id = $1', [cell.org]);
    assert.deepEqual([invoice.Contact.Name, invoice.Contact.EmailAddress], [org.name, 'accounts@acme.example']);
    const { rows: [kept] } = await cell.migrate.query('select ledger_contact_id, billing_email from billing.contracts where id = $1', [contractId]);
    assert.deepEqual([kept.ledger_contact_id, kept.billing_email], [invoice.Contact.ContactID, 'accounts@acme.example'], 'kept on the contract');

    // A retried request is the same invoice, once.
    const again = await raise(key, { billingEmail: 'accounts@acme.example' });
    assert.equal(again.id, drafted.id);
    assert.equal(xero.invoices.size, 1);

    // A draft is staff's alone: the customer does not see it yet.
    assert.ok(!(await customerSees()).some((i) => i.id === drafted.id));
    const listed = await staff.call(bc.listInvoices, { query: { limit: 50 } }, onOrg(bob));
    assert.equal(listed.invoices.find((i) => i.id === drafted.id)?.status, 'draft');
  });

  test('sent, Xero approves it and emails it to the customer\'s accounts address; it is raised for the customer now', async () => {
    const draft = (await staff.call(bc.listInvoices, { query: { limit: 50 } }, onOrg(bob))).invoices.find((i) => i.status === 'draft')!;
    const sent = await staff.call(bc.sendContractInvoice, { params: { invoiceId: draft.id } }, onOrg(alice));
    assert.equal(sent.status, 'open');
    assert.ok(sent.sentAt !== null);
    assert.equal(xero.invoices.get(draft.ledgerInvoiceId!)!.Status, 'AUTHORISED');
    assert.deepEqual(xero.emailed, [draft.ledgerInvoiceId]);
    assert.equal((await customerSees()).find((i) => i.id === draft.id)?.status, 'open');
    const { rows: events } = await cell.migrate.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'invoice_raised' and payload->'resource'->>'id' = $2`,
      [cell.org, draft.id]);
    assert.equal(events.length, 1);
    assert.equal(events[0].detail.ledger_number, 'INV-0001');
    // Sending again changes nothing.
    assert.equal((await staff.call(bc.sendContractInvoice, { params: { invoiceId: draft.id } }, onOrg(alice))).sentAt, sent.sentAt);
    assert.deepEqual(xero.emailed, [draft.ledgerInvoiceId]);
  });

  test('the next invoice goes to the same contact; only staff raise and send', async () => {
    const contacts = xero.contacts.size;
    const next = await raise(uuidv7());
    assert.equal(xero.contacts.size, contacts);
    assert.equal(next.ledgerNumber, 'INV-0002');
    await refused(staff.call(bc.sendContractInvoice, { params: { invoiceId: next.id } }, { request: { organisationId: cell.org }, correlationId: uuidv7() }),
      'billing.staff_required');
  });
});

describe('knowing a Xero invoice is paid (ENG-714)', () => {
  const onOrg = (operatorId: string) => ({ request: { organisationId: cell.org, operatorId }, correlationId: uuidv7() });
  const invoices = async () => (await staff.call(bc.listInvoices, { query: { limit: 50 } }, onOrg(alice))).invoices;
  const byNumber = async (number: string) => (await invoices()).find((i) => i.ledgerNumber === number)!;
  const events = async (name: string, invoiceId: string) => (await cell.migrate.query(
    `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = $2 and payload->'resource'->>'id' = $3`,
    [cell.org, name, invoiceId])).rows.map((r) => r.detail);
  const until = async (check: () => Promise<boolean>) => {
    for (let i = 0; i < 50 && !(await check()); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(await check(), 'in time');
  };

  test('a part-payment reconciled in Xero is read back as part-paid; checking again changes nothing', async () => {
    const first = await byNumber('INV-0001');
    xero.pay(first.ledgerInvoiceId!, 20_000);
    assert.deepEqual(await staff.call(lc.syncLedger, {}, as(alice)), { checked: 1, changed: 1, paid: 0 });
    const part = await byNumber('INV-0001');
    assert.deepEqual([part.status, part.amountPaid, part.paidAt], ['open', '20000.00', null]);
    assert.deepEqual(await staff.call(lc.syncLedger, {}, as(alice)), { checked: 1, changed: 0, paid: 0 });
  });

  test('the rest paid, Xero\'s signed webhook has it read back at once: paid, and recorded so', async () => {
    const first = await byNumber('INV-0001');
    xero.pay(first.ledgerInvoiceId!, 34_000);
    const forged = xero.webhookFor([first.ledgerInvoiceId!], 'not-the-key-at-all-xxxxxxxx');
    await refused(cell.client('gateway').call(lc.receiveLedgerEvent, { body: { payload: forged.body, signature: forged.signature } }, { correlationId: uuidv7() }),
      'ledger.webhook_signature');
    const signed = xero.webhookFor([first.ledgerInvoiceId!]);
    assert.deepEqual(await cell.client('gateway').call(lc.receiveLedgerEvent, { body: { payload: signed.body, signature: signed.signature } }, { correlationId: uuidv7() }),
      { outcome: 'applied' });
    await until(async () => (await byNumber('INV-0001')).status === 'paid');
    const paid = await byNumber('INV-0001');
    assert.equal(paid.amountPaid, '54000.00');
    assert.ok(paid.paidAt !== null);
    assert.equal((await events('invoice_paid', paid.id)).length, 1);
    // Another Xero organisation's events, and Xero's own check with no invoice, change nothing.
    const other = JSON.stringify({ events: [{ resourceId: first.ledgerInvoiceId, eventCategory: 'INVOICE', tenantId: 'someone-else' }], entropy: 'x' });
    const otherSigned = createHmac('sha256', xero.webhookKey).update(other).digest('base64');
    assert.deepEqual(await cell.client('gateway').call(lc.receiveLedgerEvent, { body: { payload: other, signature: otherSigned } }, { correlationId: uuidv7() }),
      { outcome: 'ignored' });
  });

  test('a credit note is raised against an invoice sent, allocated to it in Xero; paying what is left lifts a past-due status', async () => {
    const second = await byNumber('INV-0002');
    await refused(staff.call(bc.creditContractInvoice, { params: { invoiceId: second.id }, body: { amount: '1000.00', reason: 'Seats reduced', requestKey: uuidv7() } }, onOrg(alice)),
      'invoice.not_creditable');
    await staff.call(bc.sendContractInvoice, { params: { invoiceId: second.id } }, onOrg(alice));
    const credited = await staff.call(bc.creditContractInvoice, {
      params: { invoiceId: second.id }, body: { amount: '1000.00', reason: 'Seats reduced at the amendment of 1 March', requestKey: uuidv7() },
    }, onOrg(alice));
    assert.deepEqual([credited.amountCredited, credited.status], ['1200.00', 'open'], 'credited with its VAT');
    const note = [...xero.creditNotes.values()].at(-1)!;
    assert.deepEqual([note.Type, note.LineItems[0].Description, note.LineItems[0].UnitAmount], ['ACCRECCREDIT', 'Seats reduced at the amendment of 1 March', 1000]);
    assert.equal((await events('invoice_credited', second.id))[0].reason, 'Seats reduced at the amendment of 1 March');

    // Overdue, as the sweep would mark it: paying what is left settles it and lifts past-due.
    await cell.migrate.query(`update billing.invoices set status = 'overdue' where id = $1`, [second.id]);
    await cell.migrate.query(`update iam.organisations set billing_status = 'past_due' where id = $1`, [cell.org]);
    const due = xero.invoices.get(second.ledgerInvoiceId!)!.AmountDue as number;
    xero.pay(second.ledgerInvoiceId!, due);
    const counts = await staff.call(lc.syncLedger, {}, as(alice));
    assert.equal(counts.paid, 1);
    assert.equal((await byNumber('INV-0002')).status, 'paid');
    const { rows: [org] } = await cell.migrate.query('select billing_status from iam.organisations where id = $1', [cell.org]);
    assert.equal(org.billing_status, 'active', 'past-due lifted once nothing is overdue');
  });
});

describe('a purchase order becomes an invoice (ENG-746)', () => {
  const onOrg = (operatorId: string) => ({ request: { organisationId: cell.org, operatorId }, correlationId: uuidv7() });
  const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  let contractId: string;
  const letter = (total: string, number = 'PO-90210') => [
    'Defence BattleLab Ltd', 'PURCHASE ORDER', `PO Number: ${number}`, '', 'Invoice address:', 'Defence BattleLab Ltd', 'Accounts Payable', '1 Parade Road',
    'Salisbury SP4 0AA', '', 'Please send invoices to accounts.payable@battlelab.example', '',
    `Silo Enterprise subscription for the period ${day(0)} to ${day(364)}`, `Total ${total}`,
  ];

  before(async () => {
    contractId = (await staff.call(bc.listContracts, { query: { limit: 20 } }, onOrg(alice))).contracts.find((c) => c.status === 'active')!.id;
  });

  test('a PDF is read from its own text: each field, checked against the contract, matches', async () => {
    const document = pdf([{ lines: letter('£54,000.00') }]);
    const read = await staff.call(po.uploadPurchaseOrder, { params: { contractId }, body: { filename: 'PO-90210.pdf', contentBase64: document.toString('base64') } }, onOrg(alice));
    assert.deepEqual([read.contentType, read.readMethod, read.status], ['application/pdf', 'native', 'read']);
    assert.deepEqual([read.fields.poNumber, read.fields.amount, read.fields.currency, read.fields.accountsEmail, read.fields.periodStart, read.fields.periodEnd],
      ['PO-90210', '54000.00', 'GBP', 'accounts.payable@battlelab.example', day(0), day(364)]);
    assert.deepEqual(read.check.due, { net: '45000.00', gross: '54000.00', months: 12 });
    assert.equal(read.check.matches, true, read.check.results.map((r) => r.said).join(' '));
    assert.match(read.text, /PURCHASE ORDER/);
    const file = await staff.call(po.readPurchaseOrderFile, { params: { purchaseOrderId: read.id } }, onOrg(bob));
    assert.equal(file.contentBase64, document.toString('base64'), 'kept as uploaded');

    // Invoiced: the contract's lines for its period, its number as the reference, to its accounts email, drafted in Xero.
    const before = xero.invoices.size;
    const done = await staff.call(po.invoicePurchaseOrder, { params: { purchaseOrderId: read.id }, body: { requestKey: uuidv7() } }, onOrg(alice));
    assert.deepEqual([done.purchaseOrder.status, done.purchaseOrder.invoiceId, done.invoice.status, done.invoice.purchaseOrder, done.invoice.amount],
      ['invoiced', done.invoice.id, 'draft', 'PO-90210', '54000.00']);
    assert.equal(xero.invoices.size, before + 1);
    const drafted = xero.invoices.get(done.invoice.ledgerInvoiceId!)!;
    assert.deepEqual([drafted.Reference, drafted.Contact.EmailAddress, drafted.LineItems.map((l: { UnitAmount: number }) => l.UnitAmount)],
      ['PO-90210', 'accounts.payable@battlelab.example', [30000, 15000]]);
    // Invoicing it again is the same invoice; its fields no longer change.
    assert.equal((await staff.call(po.invoicePurchaseOrder, { params: { purchaseOrderId: read.id }, body: { requestKey: uuidv7() } }, onOrg(alice))).invoice.id, done.invoice.id);
    await refused(staff.call(po.updatePurchaseOrder, { params: { purchaseOrderId: read.id }, body: { fields: read.fields } }, onOrg(alice)), 'purchase_order.invoiced');
  });

  test('a mismatch is said field by field; corrected, it is checked again; invoiced anyway, its reason is kept', async () => {
    const text = Buffer.from(letter('£50,000.00', 'PO-90211').join('\n'), 'utf8');
    const read = await staff.call(po.uploadPurchaseOrder, { params: { contractId }, body: { filename: 'po.txt', contentBase64: text.toString('base64') } }, onOrg(alice));
    assert.equal(read.check.matches, false);
    const amount = read.check.results.find((r) => r.field === 'amount')!;
    assert.deepEqual([amount.ok, amount.said], [false, '£50000.00, but the contract says £45000.00 before VAT (£54000.00 with it) for 12 months.']);
    await refused(staff.call(po.invoicePurchaseOrder, { params: { purchaseOrderId: read.id }, body: { requestKey: uuidv7() } }, onOrg(alice)), 'purchase_order.mismatch');

    // A wrong reading corrected by staff is checked again.
    const corrected = await staff.call(po.updatePurchaseOrder, { params: { purchaseOrderId: read.id }, body: { fields: { ...read.fields, amount: '45000.00' } } }, onOrg(alice));
    assert.equal(corrected.check.matches, true);
    assert.equal(corrected.readFields.amount, '50000.00', 'what was read is kept beside it');
    const mismatched = await staff.call(po.updatePurchaseOrder, { params: { purchaseOrderId: read.id }, body: { fields: { ...read.fields, currency: 'EUR' } } }, onOrg(alice));
    assert.equal(mismatched.check.results.find((r) => r.field === 'currency')!.said, 'EUR, but the contract is in pounds.');
    const done = await staff.call(po.invoicePurchaseOrder, {
      params: { purchaseOrderId: read.id }, body: { mismatchReason: 'Their PO says euros by mistake; agreed by email to invoice in pounds', requestKey: uuidv7() },
    }, onOrg(alice));
    assert.equal(done.purchaseOrder.mismatchReason, 'Their PO says euros by mistake; agreed by email to invoice in pounds');
    const listed = await staff.call(po.listPurchaseOrders, { query: { contractId, limit: 10 } }, onOrg(bob));
    assert.deepEqual(listed.purchaseOrders.map((p) => p.status), ['invoiced', 'invoiced']);
  });

  test('only a PDF, an image or text; every contract invoice listed for staff, overdue first', async () => {
    await refused(staff.call(po.uploadPurchaseOrder, { params: { contractId }, body: { filename: 'po.zip', contentBase64: Buffer.from('PK\u0003\u0004zipzip').toString('base64') } }, onOrg(alice)),
      'purchase_order.format');
    await cell.migrate.query(`update billing.invoices set status = 'overdue' where ledger_number = 'INV-0001'`);
    const all = await staff.call(po.listContractInvoicesForStaff, { query: { limit: 50 } }, as(bob));
    const { rows: [org] } = await cell.migrate.query('select name from iam.organisations where id = $1', [cell.org]);
    assert.equal(all.invoices[0]!.status, 'overdue');
    assert.ok(all.invoices.every((i) => i.organisationName === org.name));
    assert.ok(all.invoices.some((i) => i.purchaseOrder === 'PO-90211' && i.status === 'draft'));
  });
});

