// A connector build in a browser (D370): a connector drafted from a system's description, then
// followed on its build page from start to live, one marked step at a time, each action saying
// what it did: its credentials given in the step; the system read, tested and its object types
// proposed; the types confirmed; and live. The system is a stand-in on this machine (the Ledger
// the builder's own tests use), read through the cell as any connection is.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { draftConnector } from '../../server/src/contracts/connector-builder/build.contract.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { service as builderService } from '../../server/src/routes/connector-builder/index.route.ts';
import { service as ontologyService } from '../../server/src/routes/ontology/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { service as inferenceService } from '../../server/src/routes/schema-inference/index.route.ts';
import { service as visualBuilderService } from '../../server/src/routes/visual-builder/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

const FIXTURE = path.join(import.meta.dirname, '..', '..', 'server', 'tests', 'fixtures', 'connectors', 'ledger.openapi.json');
const CUSTOMERS = Array.from({ length: 12 }, (_, i) => ({ id: `cus_${i + 1}`, name: `Customer ${i + 1}`, email: `c${i + 1}@ledger.example`, country: i % 3 === 0 ? 'FR' : 'GB', created: '2026-05-01T09:00:00Z' }));
const INVOICES = Array.from({ length: 9 }, (_, i) => ({ id: 1000 + i, customer_id: `cus_${(i % 12) + 1}`, total: (i + 1) * 10.5, status: i % 2 === 0 ? 'paid' : 'open', issued: `2026-05-0${i + 1}` }));

let cell: ConnectCell;
let ledger: Server;
let browser: Browser;
let origin: string;
let page: Page;
let connectionId: string;
let oauthConnectionId: string;
const problems: string[] = [];

describe('A connector build in a browser (D370)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    ledger = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      res.setHeader('content-type', 'application/json');
      const page = (rows: readonly unknown[], size: number) => {
        const from = Number(url.searchParams.get('cursor') ?? 0);
        return { data: rows.slice(from, from + size), meta: { next_cursor: from + size < rows.length ? String(from + size) : null } };
      };
      // D372: the provider's sign-in: the person allows access at once and is sent back with a code, which the token endpoint exchanges.
      if (url.pathname === '/oauth/authorize') {
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('code', 'code-ledger');
        back.searchParams.set('state', url.searchParams.get('state')!);
        res.writeHead(302, { location: back.href }).end();
        return;
      }
      if (url.pathname === '/oauth/token' && req.method === 'POST') {
        req.resume();
        res.end(JSON.stringify({ access_token: 'at-ledger', refresh_token: 'rt-ledger', expires_in: 3600, token_type: 'Bearer', scope: 'ledger.read' }));
        return;
      }
      if (req.headers.authorization !== 'Bearer tok_ledger' && req.headers.authorization !== 'Bearer at-ledger') { res.statusCode = 401; res.end('{"error":"unauthorised"}'); return; }
      if (url.pathname === '/v2/customers') { res.end(JSON.stringify(page(CUSTOMERS, 5))); return; }
      if (url.pathname === '/v2/invoices') {
        const status = url.searchParams.get('status');
        res.end(JSON.stringify(page(status === null ? INVOICES : INVOICES.filter((i) => i.status === status), 4)));
        return;
      }
      res.statusCode = 404;
      res.end('{"error":"not found"}');
    });
    await new Promise<void>((resolve) => ledger.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${(ledger.address() as { port: number }).port}`;

    cell = await createConnectCell();
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(inferenceService, 'schema-inference', 'test_app');
    // D379: a confirmed build's objects become object types at once.
    await cell.start(ontologyService, 'ontology', 'test_app');
    await cell.start(builderService, 'connector-builder', 'test_app');
    await cell.start(visualBuilderService, 'visual-builder', 'test_app');
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: `${origin}/connect/oauth/` });
    await cell.start(catalogueService, 'catalogue', 'test_app', { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate') });
    await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');
    const drafted = await cell.client('gateway').call(draftConnector, {
      body: {
        name: 'Ledger', slug: 'ledger', provider: 'Example', baseUrl, documentation: { kind: 'openapi', text: readFileSync(FIXTURE, 'utf8') },
        sandbox: { name: 'Ledger', owningScopeId: cell.scopes['engineering']! },
      },
    }, { ...cell.as(root), idempotencyKey: uuidv7() });
    connectionId = drafted.connectionId;
    // D372: the same system described with an OAuth sign-in, to be signed in to on its connection's own page.
    const described = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Record<string, unknown> & { components?: Record<string, unknown> };
    described.components = { ...(described.components ?? {}), securitySchemes: { o: { type: 'oauth2', flows: { authorizationCode: {
      authorizationUrl: `${baseUrl}/oauth/authorize`, tokenUrl: `${baseUrl}/oauth/token`, scopes: { 'ledger.read': 'Read the ledger' },
    } } } } };
    described['security'] = [{ o: ['ledger.read'] }];
    oauthConnectionId = (await cell.client('gateway').call(draftConnector, {
      body: {
        name: 'Ledger accounts', slug: 'ledger-accounts', provider: 'Example', baseUrl, documentation: { kind: 'openapi', text: JSON.stringify(described) },
        sandbox: { name: 'Ledger accounts', owningScopeId: cell.scopes['engineering']! },
      },
    }, { ...cell.as(root), idempotencyKey: uuidv7() })).connectionId;

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/connect/connections/?connection=${connectionId}`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(/\/connect\/connections\/\?connection=/);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await new Promise((resolve) => ledger?.close(resolve));
  });

  test('from its description to live, one marked step at a time, each action saying what it did', async () => {
    const steps = page.getByRole('list', { name: 'Connecting Ledger' });
    const next = steps.locator('[aria-current="step"]');
    // Written; its credentials are next, their form in the step.
    await next.getByRole('button', { name: 'Save credentials' }).waitFor();
    await page.getByText('Your move', { exact: true }).waitFor();
    await shot(page, 'build-credentials');
    await next.getByLabel(/token/i).fill('tok_ledger');
    await next.getByRole('button', { name: 'Save credentials' }).click();
    await page.getByText('Credentials sealed: Silo never shows them again').waitFor();
    await steps.getByText('1 credential sealed: Silo never shows them again.').waitFor();

    // Reading it is next: started from the step, said, then followed to its object types.
    await next.getByRole('button', { name: 'Read Example' }).click();
    await page.getByText('Reading Example: each step shows here as it happens').waitFor();
    const confirm = steps.getByRole('button', { name: 'Confirm 2 object types' });
    await confirm.waitFor({ timeout: 120_000 });
    const said = await steps.innerText();
    assert.match(said, /Read Customers \(\d+ records\), Invoices \(\d+ records\)/);
    assert.match(said, /Passed \d+ tests/);
    await shot(page, 'build-object-types');

    // Its object types confirmed; then live.
    await confirm.click();
    await page.getByText('2 object types confirmed').waitFor();
    await steps.getByText('Confirmed: Customer, Invoice.').waitFor();
    // D379: confirmed, they are object types at once, nothing more to draft or apply.
    await steps.getByText(/^Made from what it reads and applied/).waitFor();
    await steps.getByRole('button', { name: 'Make it live' }).click();
    await page.getByText('Ledger is live').waitFor();
    // Live: the steps give way to what Silo has done since (D372, ENG-751), the next useful thing marked.
    await page.getByRole('heading', { name: 'From connected to understood' }).waitFor();
    // Its object types were made as they were confirmed (D379), so it is ready to be asked about, by them.
    await page.getByText(/^Its tables are object types people can find and ask about: .*Customer.*Invoice/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Make its object types' }).count(), 0, 'nothing left to make');
    await shot(page, 'build-live');
    assert.deepEqual(problems, []);
  });

  test('D372: signed in at the provider on the connection\'s own page: its app registered in the step, the sign-in said and shown done, the next step marked', async () => {
    await page.goto(`${origin}/connect/connections/?connection=${oauthConnectionId}`);
    const steps = page.getByRole('list', { name: 'Connecting Ledger accounts' });
    const next = steps.locator('[aria-current="step"]');
    // The app at the provider: its guide, the values to paste and the form, in the step.
    await next.getByLabel('Client ID').fill('silo-test-client');
    await next.getByLabel('Client secret').fill('silo-test-secret');
    await next.getByRole('button', { name: 'Register the application' }).click();
    await page.getByText('Application registered: sign in when you are ready').waitFor();
    // Signing in: off to the provider and straight back here, told what it allowed.
    await next.getByRole('button', { name: 'Sign in to Example' }).click();
    await page.getByText('Signed in. It allowed: ledger.read').waitFor();
    assert.match(page.url(), /\/connect\/connections\/\?connection=/, 'back on the page the sign-in started from');
    await steps.getByText('Silo keeps the sign-in sealed and renews it itself.').waitFor();
    await next.getByRole('button', { name: 'Read Example' }).waitFor();
    await shot(page, 'connection-signed-in');
    assert.deepEqual(problems, []);
  });
});
