// Migration checks in a real browser (D436): a person opens Connections, Migration checks, finds a check of a merger
// (two old systems into one new one, fake systems here), runs it, reads the counts and totals side by side and per
// currency, sees what did not arrive, what arrived from nowhere and what arrived different, opens one to see both
// systems' values read live, and starts a new check from the form, choosing systems and fields by name. No script or
// style is blocked anywhere.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { createMigrationCheck } from '../../server/src/contracts/resolution/migrationCheck.contract.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { service as resolutionService } from '../../server/src/routes/resolution/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

type Rec = Record<string, string | number | null | undefined>;
const OLD_A: Rec[] = Array.from({ length: 40 }, (_, k) => ({ id: `a${k + 1}`, cust_no: String(k + 1).padStart(4, '0'), name: `Customer ${k + 1}`, balance: 100 + k, currency: k % 4 === 0 ? 'EUR' : 'GBP' }));
const OLD_B: Rec[] = Array.from({ length: 10 }, (_, k) => ({ id: `b${k + 1}`, cust_no: String(k + 1).padStart(4, '0'), name: `Account ${k + 1}`, balance: 50, currency: 'STG' }));
const NEW: Rec[] = [
  ...OLD_A.filter((r) => r.cust_no !== '0007').map((r) => ({ id: `n-${r.id}`, legacy_id: `A-${r.cust_no}`, name: r.name, balance: r.cust_no === '0003' ? 999 : r.balance, currency: r.currency })),
  ...OLD_B.map((r) => ({ id: `n-${r.id}`, legacy_id: `B-${r.cust_no}`, name: r.name, balance: r.balance, currency: 'GBP' })),
  { id: 'n-x', legacy_id: 'X-1', name: 'From nowhere', balance: 1, currency: 'GBP' },
];
const SYSTEMS: Record<string, Rec[]> = { '/a': OLD_A, '/b': OLD_B, '/erp': NEW };

let cell: ConnectCell;
let api: Server;
let baseUrl: string;
let browser: Browser;
let origin: string;
let page: Page;
let root: Signed;
const problems: string[] = [];

async function connection(slug: string, path: string, key: string, fields: string[]): Promise<string> {
  const gateway = cell.client('gateway');
  const keyed = { ...cell.as(root), idempotencyKey: uuidv7() };
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed);
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [{
      name: 'customers', label: 'Customers', identifier: ['id'],
      source: { kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: 'results' } },
      fields: fields.map((name) => ({ name, type: name === 'balance' ? 'number' : 'string' })),
      pushdown: { filters: [{ field: key, ops: ['eq'], patch: { cel: '{"query": {"key": string(value)}}' } }, { field: 'id', ops: ['eq'], patch: { cel: '{"query": {"id": string(value)}}' } }] },
    }],
  }) } }, { ...cell.as(root), idempotencyKey: uuidv7() });
  let c = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, { ...cell.as(root), idempotencyKey: uuidv7() });
  await gateway.call(setConnectionSecrets, { params: { connectionId: c.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(c.id);
    c = await gateway.call(changeConnectionStatus, { params: { connectionId: c.id }, body: { move, version: c.version } }, cell.as(root));
  }
  return c.id;
}

describe('Migration checks in a browser (D436)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    api = createServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
      let rows = SYSTEMS[url.pathname] ?? [];
      const key = url.searchParams.get('key');
      const id = url.searchParams.get('id');
      if (key !== null) rows = rows.filter((r) => r['cust_no'] === key || r['legacy_id'] === key);
      if (id !== null) rows = rows.filter((r) => r['id'] === id);
      res.end(JSON.stringify({ results: rows }));
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

    cell = await createConnectCell();
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    await cell.start(resolutionService, 'resolution', 'test_app');
    // What the shell itself reads as it opens (Home's workspace, the catalogue, approvals and Silos).
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'http://127.0.0.1/connect/oauth/' });
    await cell.start(catalogueService, 'catalogue', 'test_app', { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate') });
    await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    root = await cell.signIn('root@acme.example');
    const a = await connection('company-a-crm', '/a', 'cust_no', ['id', 'cust_no', 'name', 'balance', 'currency']);
    const b = await connection('company-b-ledger', '/b', 'cust_no', ['id', 'cust_no', 'name', 'balance', 'currency']);
    const erp = await connection('new-erp', '/erp', 'legacy_id', ['id', 'legacy_id', 'name', 'balance', 'currency']);
    await cell.client('gateway').call(createMigrationCheck, { body: { name: 'Customers into the new ERP', definition: {
      from: [
        { label: 'Company A CRM', connectionId: a, object: 'customers', key: 'cust_no', keyPrefix: 'A-' },
        { label: 'Company B ledger', connectionId: b, object: 'customers', key: 'cust_no', keyPrefix: 'B-' },
      ],
      to: { label: 'New ERP', connectionId: erp, object: 'customers', key: 'legacy_id' },
      totals: [{ label: 'Balance', from: ['balance', 'balance'], to: 'balance' }],
      groupBy: { label: 'Currency', from: ['currency', 'currency'], to: 'currency', map: { STG: 'GBP' } },
      compare: [{ label: 'Balance', from: ['balance', 'balance'], to: 'balance', as: 'number', places: 2 }, { label: 'Name', from: ['name', 'name'], to: 'name' }],
    } } }, { ...cell.as(root), idempotencyKey: uuidv7() });

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/connect/migration/`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/connect/migration/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await new Promise((resolve) => api?.close(resolve));
  });

  test('a check run from its page: counts and totals side by side, per currency, and the records that differ, each opened live', async () => {
    const row = page.getByRole('table', { name: 'Migration checks' }).getByRole('row').filter({ hasText: 'Customers into the new ERP' });
    await row.waitFor();
    assert.match(await row.innerText(), /Company A CRM, Company B ledger into New ERP/);
    assert.match(await row.innerText(), /Not run yet/);
    await shot(page, 'migration-list');
    await row.getByRole('link').first().click();
    await page.getByRole('heading', { level: 1, name: 'Customers into the new ERP' }).waitFor();
    await page.getByRole('button', { name: 'Run it now' }).first().click();

    const totals = page.getByRole('table', { name: 'Counts and totals' });
    await totals.waitFor({ timeout: 60_000 });
    const records = totals.getByRole('row').filter({ hasText: 'Records' });
    assert.match(await records.innerText(), /50\D+50/, 'fifty records each side');
    const balance = totals.getByRole('row').filter({ hasText: 'Balance' });
    const oldTotal = [...OLD_A, ...OLD_B].reduce((t, r) => t + (r['balance'] as number), 0);
    const newTotal = NEW.reduce((t, r) => t + (r['balance'] as number), 0);
    assert.match(await balance.innerText(), new RegExp(String(newTotal - oldTotal).replace('-', '[-−]')), 'the difference in the total');
    const currency = page.getByRole('table', { name: 'Per group' });
    assert.ok(!(await currency.innerText()).includes('STG'), 'B\'s STG counted as GBP');
    await page.getByText('Not in the new system').first().waitFor();
    await shot(page, 'migration-report');

    const differences = page.getByRole('table', { name: 'Differences' });
    await differences.getByRole('row').filter({ hasText: 'a7' }).waitFor();
    assert.match(await differences.getByRole('row').filter({ hasText: 'a7' }).innerText(), /Not in the new system/);
    assert.match(await differences.getByRole('row').filter({ hasText: 'n-x' }).innerText(), /Only in the new system/);
    const changed = differences.getByRole('row').filter({ hasText: 'a3' });
    assert.match(await changed.innerText(), /Arrived different[\s\S]*Balance/);
    await changed.getByRole('button', { name: 'a3' }).click();
    const values = page.getByRole('dialog', { name: 'Arrived different' });
    const side = values.getByRole('table', { name: 'The records side by side' });
    await side.waitFor();
    assert.match(await side.getByRole('row').filter({ hasText: 'Balance' }).innerText(), /102[\s\S]*999/, 'both values, read now');
    await shot(page, 'migration-difference');
    await values.getByRole('button', { name: 'Close' }).click();
    assert.deepEqual(problems, []);
  });

  test('a new check from the form: systems, records and fields chosen by name', async () => {
    await page.goto(`${origin}/connect/migration/?new=1`);
    const form = page.getByRole('dialog', { name: 'New migration check' });
    await form.waitFor();
    await form.getByLabel('Name', { exact: true }).first().fill('Suppliers');
    const connection = form.getByLabel('Connection').first();
    await connection.locator('option', { hasText: 'company-a-crm' }).waitFor({ state: 'attached' });
    await connection.selectOption({ label: 'company-a-crm (Example)' });
    const records = form.getByLabel('Records').first();
    await records.locator('option', { hasText: 'Customers' }).waitFor({ state: 'attached' });
    await records.selectOption({ label: 'Customers' });
    const key = form.getByLabel('Its key');
    await key.locator('option', { hasText: 'cust_no' }).waitFor({ state: 'attached' });
    assert.equal(await form.getByRole('button', { name: 'Save the check' }).isDisabled(), true, 'the new system is still to choose');
    await shot(page, 'migration-form');
    await form.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(problems, []);
  });
});
