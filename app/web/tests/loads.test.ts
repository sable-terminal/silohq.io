// Bulk loads in a real browser (D438): a load asked for and approved by two other people, started by the person who
// asked from its page, run to the end with the records the new system refused listed with its reasons; the list shows
// it; the form names systems, records and fields, and previews the first records without writing them. No script or
// style is blocked anywhere.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createBulkLoad, getBulkLoad } from '../../server/src/contracts/actions/bulkLoad.contract.ts';
import { decideApproval } from '../../server/src/contracts/approvals/approval.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { putObjectType } from '../../server/src/contracts/ontology/element.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../server/src/contracts/ontology/proposal.contract.ts';
import { grantConnection } from '../../server/src/contracts/policy/governance.contract.ts';
import { createMigrationCheck, getMigrationCheckRun, runMigrationCheck } from '../../server/src/contracts/resolution/migrationCheck.contract.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { service as ontologyService } from '../../server/src/routes/ontology/index.route.ts';
import { service as resolutionService } from '../../server/src/routes/resolution/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { inTx, uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from '../../server/tests/services/connect.helper.ts';
import { freePort } from '../../server/tests/services/writeback.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

type Rec = Record<string, string | number | null>;
const OLD: Rec[] = Array.from({ length: 120 }, (_, k) => ({ id: `o${k + 1}`, cust_no: String(k + 1).padStart(4, '0'), name: `Customer ${k + 1}`, email: (k + 1) % 50 === 0 ? 'none' : `c${k + 1}@x.test` }));
const NEW: Rec[] = [];

let cell: ConnectCell;
let api: Server;
let baseUrl: string;
let browser: Browser;
let origin: string;
let page: Page;
let root: Signed;
let loadId: string;
let oldCrm: string;
let newErp: string;
/** The people who approve loads here (not the person who asks). */
const approvers: Signed[] = [];
const problems: string[] = [];

async function connection(slug: string, object: Record<string, unknown>): Promise<string> {
  const gateway = cell.client('gateway');
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, { ...cell.as(root), idempotencyKey: uuidv7() });
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects: [object],
  }) } }, { ...cell.as(root), idempotencyKey: uuidv7() });
  let c = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, { ...cell.as(root), idempotencyKey: uuidv7() });
  await gateway.call(setConnectionSecrets, { params: { connectionId: c.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(c.id);
    c = await gateway.call(changeConnectionStatus, { params: { connectionId: c.id }, body: { move, version: c.version } }, cell.as(root));
  }
  return c.id;
}

describe('Bulk loads in a browser (D438)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gw = await gatewayAt();
    origin = gw.origin;
    api = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const url = new URL(req.url!, 'http://x');
        res.setHeader('content-type', 'application/json');
        if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
        if (url.pathname === '/old' && req.method === 'GET') {
          let rows = OLD;
          const limit = url.searchParams.get('limit');
          if (limit !== null) rows = rows.slice(0, Number(limit));
          res.end(JSON.stringify({ results: rows }));
          return;
        }
        if (url.pathname === '/new' && req.method === 'GET') { res.end(JSON.stringify({ results: NEW })); return; }
        const one = /^\/new\/(n\d+)$/.exec(url.pathname);
        if (one !== null && req.method === 'DELETE') {
          const at = NEW.findIndex((r) => r['id'] === one[1]);
          if (at < 0) { res.statusCode = 404; res.end('{}'); return; }
          NEW.splice(at, 1);
          res.statusCode = 204;
          res.end();
          return;
        }
        if (url.pathname === '/new/batch' && req.method === 'POST') {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { inputs: { ref: string; properties: Rec }[] };
          const results: unknown[] = [];
          const errors: unknown[] = [];
          for (const input of body.inputs) {
            if (!String(input.properties['email']).includes('@')) errors.push({ ref: input.ref, message: 'INVALID_EMAIL: email is not an address' });
            else { NEW.push({ id: `n${NEW.length + 1}`, ...input.properties }); results.push({ ref: input.ref, id: `n${NEW.length}` }); }
          }
          res.statusCode = 207;
          res.end(JSON.stringify({ results, errors }));
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

    cell = await createConnectCell();
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    // ENG-559: the organisation model a matching load finds the same customer by (before resolution, which reads it).
    await cell.start(ontologyService, 'ontology', 'test_app');
    await cell.start(resolutionService, 'resolution', 'test_app');
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'http://127.0.0.1/connect/oauth/' });
    await cell.start(catalogueService, 'catalogue', 'test_app', { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate') });
    const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
    await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
    await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort), SERVICE_URL_ACTIONS: `http://127.0.0.1:${actionsPort}` });
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gw.env);
    root = await cell.signIn('root@acme.example');
    const gateway = cell.client('gateway');

    oldCrm = await connection('old-crm', {
      name: 'customers', label: 'Customers', identifier: ['id'],
      fields: [{ name: 'id', type: 'string' }, { name: 'cust_no', type: 'string' }, { name: 'name', type: 'string' }, { name: 'email', type: 'string' }],
      source: { kind: 'rest', request: { method: 'GET', path: '/old', query: {} }, records: { jsonata: 'results' } },
    });
    newErp = await connection('new-erp', {
      name: 'customers', label: 'Customers', identifier: ['id'],
      fields: [{ name: 'id', type: 'string' }, { name: 'legacy_id', type: 'string' }, { name: 'name', type: 'string' }, { name: 'email', type: 'string' }],
      source: { kind: 'rest', request: { method: 'GET', path: '/new', query: {} }, records: { jsonata: 'results' } },
      writes: {
        create: { request: { method: 'POST', path: '/new', query: {}, headers: {} } },
        delete: { request: { method: 'DELETE', path: '/new/{identifier}', query: {}, headers: {} } },
        bulk: {
          operations: ['create'], size: 50,
          batch: { request: { method: 'POST', path: '/new/batch', query: {}, headers: {} }, body: { jsonata: '{"inputs": [$records.{"ref": ref, "properties": values}]}' },
            result: { jsonata: '[results.{"ref": ref, "id": id}, errors.{"ref": ref, "error": message}]' } },
        },
        bounds: { maxRows: 1_000 },
      },
    });
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('update connect.connections set writes_enabled = true where id = $1', [newErp]));
    // As its write test, which tried its bulk interface (D439).
    await cell.passBulkWriteTest(newErp, 'customers');
    const made = await gateway.call(createBulkLoad, { body: { name: 'Customers into the ERP', definition: {
      from: { label: 'Old CRM', connectionId: oldCrm, object: 'customers', key: 'cust_no' }, to: { label: 'New ERP', connectionId: newErp, object: 'customers' },
      operation: 'create', mapping: [{ to: 'legacy_id', template: 'A-{cust_no}' }, { to: 'name', from: 'name' }, { to: 'email', from: 'email' }],
    } } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    loadId = made.id;
    let load = made;
    for (let i = 0; i < 300 && load.status !== 'awaiting_approval'; i++) {
      await sleep(100);
      load = await gateway.call(getBulkLoad, { params: { loadId } }, cell.as(root));
    }
    for (const email of ['approver@acme.example', 'second@acme.example']) {
      const who = await cell.member(email, 'Super admin');
      approvers.push(who);
      for (const id of [oldCrm, newErp]) await gateway.call(grantConnection, { body: { connectionId: id, grantee: { kind: 'membership', id: who.membershipId }, access: 'read' } },
        { ...cell.as(root), idempotencyKey: uuidv7() });
      await gateway.call(decideApproval, { params: { chainId: load.approvalChainId! }, body: { decision: 'approved', diffHash: load.documentHash! } }, cell.as(who));
    }

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/connect/loads/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/connect/loads/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await new Promise((resolve) => api?.close(resolve));
  });

  test('an approved load started from its page, run to the end, the records it could not write listed with why', async () => {
    const row = page.getByRole('table', { name: 'Bulk loads' }).getByRole('row').filter({ hasText: 'Customers into the ERP' });
    await row.waitFor();
    await row.getByText('Approved: ready to start').waitFor({ timeout: 30_000 });
    await shot(page, 'loads-list');
    await row.getByRole('link').first().click();
    await page.getByRole('heading', { level: 1, name: 'Customers into the ERP' }).waitFor();
    await page.getByRole('button', { name: 'Start the load' }).click();
    await page.getByText('Done, with records not written').waitFor({ timeout: 60_000 });
    assert.equal(NEW.length, 118);
    const notWritten = page.getByRole('table', { name: 'Records not written' });
    await notWritten.waitFor();
    assert.match(await notWritten.getByRole('row').filter({ hasText: 'o50' }).innerText(), /Failed[\s\S]*INVALID_EMAIL/);
    await shot(page, 'loads-done');
    assert.deepEqual(problems, []);
  });

  test('D440: a connection whose system needs a write scope is allowed to write before its write test, and told to sign in again', async () => {
    const gateway = cell.client('gateway');
    const connector = await gateway.call(createConnector, { body: { slug: 'scoped-crm', name: 'scoped-crm', provider: 'Example', sourceRoute: 'visual' } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'scoped-crm', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl }, protocol: { kind: 'rest' }, params: [],
      auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }], scopes: ['customers.read'], writeScopes: ['customers.write'] },
      objects: [{
        name: 'customers', label: 'Customers', identifier: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'email', type: 'string' }],
        source: { kind: 'rest', request: { method: 'GET', path: '/new', query: {} }, records: { jsonata: 'results' } },
        writes: { create: { request: { method: 'POST', path: '/new', query: {}, headers: {} } }, delete: { request: { method: 'DELETE', path: '/new/{identifier}', query: {}, headers: {} } }, bounds: { maxRows: 10 } },
      }],
    }) } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const made = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'scoped-crm', owningScopeId: cell.scopes['engineering']! } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    await page.goto(`${origin}/connect/connections/?connection=${made.id}&tab=tests`);
    const allowed = page.getByRole('switch', { name: 'Allowed to write to Example' });
    await allowed.waitFor();
    assert.equal(await allowed.getAttribute('aria-checked'), 'false');
    await page.getByText('It asks only for what reading needs. To write, Example must also allow customers.write.').waitFor();
    assert.equal(await page.getByRole('button', { name: 'Run the write test' }).getAttribute('aria-disabled'), 'true', 'its write test waits for it');
    await allowed.click();
    await page.getByText('Sign in again so Example allows customers.write').first().waitFor();
    assert.equal(await allowed.getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByRole('button', { name: 'Run the write test' }).getAttribute('aria-disabled'), null);
    const row = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query('select write_access, writes_enabled from connect.connections where id = $1', [made.id])).rows[0]);
    assert.deepEqual([row.write_access, row.writes_enabled], [true, false], 'allowed to write; no write enabled');
    await shot(page, 'connection-write-access');
    assert.deepEqual(problems, []);
  });

  test('the form: systems, records and fields by name, and the first records previewed without writing them', async () => {
    await page.goto(`${origin}/connect/loads/?new=1`);
    const form = page.getByRole('dialog', { name: 'New bulk load' });
    await form.waitFor();
    await form.getByLabel('Name', { exact: true }).fill('Again');
    const [fromConnection, toConnection] = [form.getByLabel('Connection').nth(0), form.getByLabel('Connection').nth(1)];
    await fromConnection.locator('option', { hasText: 'old-crm' }).waitFor({ state: 'attached' });
    await fromConnection.selectOption({ label: 'old-crm (Example)' });
    await form.getByLabel('Records').nth(0).locator('option', { hasText: 'Customers' }).waitFor({ state: 'attached' });
    await form.getByLabel('Records').nth(0).selectOption({ label: 'Customers' });
    await form.getByLabel('Read in order of').locator('option', { hasText: 'cust_no' }).waitFor({ state: 'attached' });
    await form.getByLabel('Read in order of').selectOption({ label: 'cust_no' });
    await toConnection.selectOption({ label: 'new-erp (Example)' });
    await form.getByLabel('Records').nth(1).locator('option', { hasText: 'Customers' }).waitFor({ state: 'attached' });
    await form.getByLabel('Records').nth(1).selectOption({ label: 'Customers' });
    await form.getByRole('button', { name: 'Fill those with the same name' }).click();
    const before = NEW.length;
    await form.getByRole('button', { name: 'Preview the first records' }).click();
    const preview = form.getByRole('table', { name: 'Preview' });
    await preview.waitFor();
    assert.match(await preview.innerText(), /Customer 1\b/);
    assert.equal(NEW.length, before, 'a preview writes nothing');
    await shot(page, 'loads-form');
    await form.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(problems, []);
  });

  test('ENG-558: from a check\'s report, only the records it found missing are loaded, once what kept them out is put right', async () => {
    const gateway = cell.client('gateway');
    const check = await gateway.call(createMigrationCheck, { body: { name: 'CRM into ERP', definition: {
      from: [{ label: 'Old CRM', connectionId: oldCrm, object: 'customers', key: 'cust_no', keyPrefix: 'A-' }],
      to: { label: 'New ERP', connectionId: newErp, object: 'customers', key: 'legacy_id' },
    } } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    let run = await gateway.call(runMigrationCheck, { params: { checkId: check.id } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    for (let i = 0; i < 300 && (run.status === 'queued' || run.status === 'running'); i++) {
      await sleep(200);
      run = await gateway.call(getMigrationCheckRun, { params: { runId: run.id } }, cell.as(root));
    }
    assert.equal(run.result?.differences.onlyOld, 2, 'the two the ERP refused');
    for (const c of OLD) if (c['email'] === 'none') c['email'] = `${String(c['id'])}@x.test`;

    await page.goto(`${origin}/connect/migration/?check=${check.id}&run=${run.id}`);
    await page.getByText('2 not in New ERP').waitFor();
    await page.getByRole('link', { name: 'load the missing ones from Old CRM' }).click();
    const form = page.getByRole('dialog', { name: 'New bulk load' });
    await form.getByText('Only what the check found missing').waitFor();
    await form.getByText(/The records CRM into ERP found in Old CRM and not in New ERP/).waitFor();
    assert.equal(await form.getByLabel('Name', { exact: true }).inputValue(), 'What CRM into ERP found missing from Old CRM');
    await form.getByLabel('legacy_id').locator('option', { hasText: 'A pattern' }).waitFor({ state: 'attached' });
    await form.getByLabel('legacy_id').selectOption({ label: 'A pattern' });
    await form.getByLabel('Pattern').fill('A-{cust_no}');
    await form.getByRole('button', { name: 'Fill those with the same name' }).click();
    await form.getByRole('button', { name: 'Preview the first records' }).click();
    const preview = form.getByRole('table', { name: 'Preview' });
    await preview.waitFor();
    assert.deepEqual((await preview.getByRole('row').allInnerTexts()).slice(1).map((r) => r.split(/\s+/)[0]).sort(), ['o100', 'o50'], 'only the missing ones');
    await shot(page, 'loads-missing-form');
    await form.getByRole('button', { name: 'Ask for the load' }).click();
    await page.getByRole('heading', { level: 1, name: 'What CRM into ERP found missing from Old CRM' }).waitFor({ timeout: 15_000 }).catch(async (e: unknown) => {
      throw new Error(`${String(e)}\n${page.url()}\n${(await page.locator('body').innerText()).slice(0, 2500)}`);
    });
    await page.getByText('Waiting for approval').first().waitFor({ timeout: 30_000 });
    const made = (await gateway.call(getBulkLoad, { params: { loadId: new URL(page.url()).searchParams.get('load')! } }, cell.as(root)));
    assert.equal(made.recordsCounted, 2);
    for (const who of approvers) {
      await gateway.call(decideApproval, { params: { chainId: made.approvalChainId! }, body: { decision: 'approved', diffHash: made.documentHash! } }, cell.as(who)).catch(() => undefined);
    }
    await page.getByRole('button', { name: 'Start the load' }).click({ timeout: 30_000 });
    await page.getByText('Every record was written').waitFor({ timeout: 60_000 });
    await page.getByText('Old CRM: only the records its check found missing').waitFor();
    assert.equal(NEW.length, 120);
    await shot(page, 'loads-missing-done');
    assert.deepEqual(problems, []);
  });

  test('ENG-557: what a load created, withdrawn from its page: asked for, approved as one write, started, and deleted from the new system', async () => {
    const gateway = cell.client('gateway');
    // The page of the load just done (the two the check found missing).
    await page.getByRole('button', { name: 'Withdraw what it created' }).click();
    const confirm = page.getByRole('dialog', { name: /^Withdraw what .* created\?$/ });
    await confirm.getByText(/Each of the 2 records it created in New ERP is deleted there/).waitFor();
    await confirm.getByRole('button', { name: 'Ask to withdraw it' }).click();
    await page.getByRole('heading', { level: 1, name: 'Withdraw: What CRM into ERP found missing from Old CRM' }).waitFor();
    await page.getByText(/Deletes from New ERP what/).waitFor();
    await page.getByText('Waiting for approval').first().waitFor({ timeout: 30_000 });
    const asked = await gateway.call(getBulkLoad, { params: { loadId: new URL(page.url()).searchParams.get('load')! } }, cell.as(root));
    assert.deepEqual([asked.recordsCounted, asked.withdraws !== null], [2, true]);
    assert.equal(NEW.length, 120, 'nothing deleted before it is approved');
    for (const who of approvers) {
      await gateway.call(decideApproval, { params: { chainId: asked.approvalChainId! }, body: { decision: 'approved', diffHash: asked.documentHash! } }, cell.as(who)).catch(() => undefined);
    }
    await page.getByRole('button', { name: 'Start the withdrawal' }).click({ timeout: 30_000 });
    await page.getByText('Every record was withdrawn').waitFor({ timeout: 60_000 });
    assert.equal(NEW.length, 118, 'the two it created are gone; the first load\'s stay');
    await shot(page, 'loads-withdrawn');
    await page.getByRole('link', { name: 'its load' }).click();
    await page.getByText('Withdrawn', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Withdraw what it created' }).count(), 0, 'withdrawn once');
    assert.deepEqual(problems, []);
  });

  test('ENG-559: what is already in the new system found through the organisation model and left as it is; only what it lacks is created', async () => {
    const gateway = cell.client('gateway');
    // A customer is the same in the old CRM and the new ERP by their email.
    const editor = approvers[0]!;
    const branch = await gateway.call(openBranch, { body: { name: 'customers' } }, { ...cell.as(editor), idempotencyKey: uuidv7() });
    const m = (connectionId: string, fieldPath: string) => ({ connectionId, sourceObject: 'customers', fieldPath });
    await gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'customer' }, body: {
      displayName: 'Customer', pluralName: 'Customers',
      contributingObjects: [{ connectionId: oldCrm, sourceObject: 'customers', identifierFieldPath: 'id' }, { connectionId: newErp, sourceObject: 'customers', identifierFieldPath: 'id' }],
      properties: [
        { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m(oldCrm, 'name'), m(newErp, 'name')] },
        { apiName: 'email', displayName: 'Email', dataType: 'string', mappings: [m(oldCrm, 'email'), m(newErp, 'email')] },
      ],
      title: 'name', matchKeys: [{ property: 'email', normalisation: 'value.trim()' }],
    } as never }, { ...cell.as(editor), idempotencyKey: uuidv7() });
    const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Customers' } }, { ...cell.as(editor), idempotencyKey: uuidv7() });
    await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
    await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.equal(NEW.length, 118, 'the two the check found missing were withdrawn');

    await page.goto(`${origin}/connect/loads/?new=1`);
    const form = page.getByRole('dialog', { name: 'New bulk load' });
    await form.getByLabel('Name', { exact: true }).fill('Every customer, once');
    await form.getByLabel('Connection').nth(0).locator('option', { hasText: 'old-crm' }).waitFor({ state: 'attached' });
    await form.getByLabel('Connection').nth(0).selectOption({ label: 'old-crm (Example)' });
    await form.getByLabel('Records').nth(0).locator('option', { hasText: 'Customers' }).waitFor({ state: 'attached' });
    await form.getByLabel('Records').nth(0).selectOption({ label: 'Customers' });
    await form.getByLabel('Read in order of').locator('option', { hasText: 'cust_no' }).waitFor({ state: 'attached' });
    await form.getByLabel('Read in order of').selectOption({ label: 'cust_no' });
    await form.getByLabel('Connection').nth(1).selectOption({ label: 'new-erp (Example)' });
    await form.getByLabel('Records').nth(1).locator('option', { hasText: 'Customers' }).waitFor({ state: 'attached' });
    await form.getByLabel('Records').nth(1).selectOption({ label: 'Customers' });
    await form.getByLabel('If it is already in the new system').selectOption({ label: 'Left as it is' });
    await form.getByLabel('legacy_id').selectOption({ label: 'A pattern' });
    await form.getByLabel('Pattern').fill('A-{cust_no}');
    await form.getByRole('button', { name: 'Fill those with the same name' }).click();
    await shot(page, 'loads-match-form');
    await form.getByRole('button', { name: 'Ask for the load' }).click();
    await page.getByRole('heading', { level: 1, name: 'Every customer, once' }).waitFor();
    await page.getByText('Waiting for approval').first().waitFor({ timeout: 30_000 });
    const made = await gateway.call(getBulkLoad, { params: { loadId: new URL(page.url()).searchParams.get('load')! } }, cell.as(root));
    assert.equal(made.recordsCounted, 120);
    for (const who of approvers) {
      await gateway.call(decideApproval, { params: { chainId: made.approvalChainId! }, body: { decision: 'approved', diffHash: made.documentHash! } }, cell.as(who)).catch(() => undefined);
    }
    await page.getByRole('button', { name: 'Start the load' }).click({ timeout: 30_000 });
    await page.getByText('118 were already there, and left as they were.', { exact: false }).waitFor({ timeout: 60_000 });
    await page.getByText('Found through the organisation model, and left as it is').waitFor();
    assert.equal(NEW.length, 120, 'only the two the ERP lacked were created');
    assert.equal(NEW.filter((r) => r['legacy_id'] === 'A-0001').length, 1, 'none twice');
    await shot(page, 'loads-match-done');
    assert.deepEqual(problems, []);
  });
});
