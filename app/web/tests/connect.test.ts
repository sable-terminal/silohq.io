// Connect in a real browser (spec 14, 15, 33.3; U8): an admin finds the organisation's own
// connector in the catalogue, creates a connection owned by a scope they may create in, gives
// it its token on the connection's Settings and credentials tab (never shown back, only its
// last four), and saving it sends it for testing and connecting (ENG-751). The list shows
// it; a Silo Agent pool is created and an enrolment token shown once; an Action webhook is added
// and its signing secret shown once. No script or style is blocked anywhere.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createConnection } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { createConnectorBuilderService } from '../../server/src/routes/connector-builder/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, restManifest, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let cell: ConnectCell;
let api: Server;
let baseUrl: string;
let browser: Browser;
let origin: string;
let page: Page;
const seen: string[] = [];
const problems: string[] = [];

describe('Connect in a browser (spec 33.3)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    api = createServer((req, res) => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization ?? ''}`);
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== 'Bearer tok_browser_5678') { res.statusCode = 401; res.end('{}'); return; }
      res.end(JSON.stringify({ results: [{ id: 'c1', properties: { email: 'a@x.test', first: 'Ada', last: 'L', score: 3 } }], next: null }));
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

    cell = await createConnectCell();
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'http://127.0.0.1/connect/oauth/' });
    await cell.start(catalogueService, 'catalogue', 'test_app', { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate') });
    await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    // ENG-768: a database connected from its own tables.
    await cell.start(createConnectorBuilderService(), 'connector-builder', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');
    const connector = await cell.client('gateway').call(createConnector, { body: { slug: 'browser-crm', name: 'Browser CRM', provider: 'Example', sourceRoute: 'visual' } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    await cell.client('gateway').call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: restManifest({ baseUrl }) } },
      { ...cell.as(root), idempotencyKey: uuidv7() });

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/connect/connections/?new=1`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/connect/connections/?new=1`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await new Promise((resolve) => api?.close(resolve));
  });

  test('from the catalogue to a connection owned by a scope the admin may create in; its token sealed, never shown back', async () => {
    const row = page.getByRole('table', { name: 'Connectors' }).getByRole('row').filter({ hasText: 'Browser CRM' });
    await row.waitFor();
    assert.match(await row.innerText(), /Your organisation's/);
    await row.getByRole('button', { name: 'Choose' }).click();
    await page.getByRole('heading', { level: 1, name: 'Connect Browser CRM' }).waitFor();
    await page.getByText(/It reads 1 object: contacts/i).waitFor();
    const name = page.getByLabel('Name', { exact: true });
    assert.equal(await name.inputValue(), 'Browser CRM', 'named after its connector until the person names it');
    await name.fill('Sales CRM');
    const owner = page.getByLabel('Team', { exact: true });
    await owner.locator('option', { hasText: 'engineering' }).waitFor({ state: 'attached' });
    await owner.selectOption({ label: 'engineering' });
    await page.getByRole('button', { name: 'Create the connection' }).click();
    await page.waitForURL(/\/connect\/connections\/\?connection=[0-9a-f-]{36}&tab=setup/);
    await page.getByRole('heading', { level: 1, name: 'Sales CRM' }).waitFor();
    assert.equal(await page.getByRole('tab', { name: 'Settings and credentials' }).getAttribute('aria-selected'), 'true');

    const token = page.getByLabel('API token');
    assert.equal(await token.getAttribute('type'), 'password');
    await token.fill('tok_browser_5678');
    await shot(page, 'connect-connection');
    // ENG-751: while it is being set up, saving its credentials carries on to testing it and, once the tests pass,
    // connecting it: the Overview opens on its steps, the tests running.
    await page.getByRole('button', { name: 'Save and connect' }).click();
    await page.waitForURL(/tab=overview/);
    const steps = page.getByRole('list', { name: 'Setting up Sales CRM' });
    await steps.getByText('1 credential sealed.').waitFor();
    await steps.getByText(/Running: \d+ done so far.*Once they pass, Silo connects it\.|Its tests passed|The last run did not pass/).waitFor();
    await shot(page, 'connect-setup-steps');
    // Sealed, never shown back.
    await page.getByRole('tab', { name: 'Settings and credentials' }).click();
    await page.getByText('Leave empty to keep what is sealed.').waitFor();
    assert.equal(await page.getByLabel('API token').inputValue(), '', 'never shown back');
    await page.getByRole('tab', { name: 'Overview' }).click();
    assert.match(await page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) }).innerText(), /Being tested|Live|Confirmed/);
    assert.deepEqual(problems, []);
  });

  test('the list shows it with where it stands', async () => {
    await page.getByRole('navigation', { name: 'Connections sections' }).getByRole('link', { name: 'Connections', exact: true }).click();
    const row = page.getByRole('table', { name: 'Connections' }).getByRole('row').filter({ hasText: 'Sales CRM' });
    await row.waitFor();
    assert.match(await row.innerText(), /Active/, 'tested, confirmed and made live by Silo as the admin asked (ENG-751)');
    assert.match(await row.innerText(), /Read only/);
    assert.deepEqual(problems, []);
  });

  test('D375: a super admin asks for a second person to review what is drafted from a system, on its Access tab', async () => {
    await page.getByRole('table', { name: 'Connections' }).getByRole('link', { name: 'Sales CRM' }).click();
    await page.getByRole('tab', { name: 'Access' }).click();
    const review = page.getByRole('switch', { name: 'A second person must review them' });
    assert.equal(await review.getAttribute('aria-checked'), 'false', 'lenient by default: whoever drafts them may approve them');
    await review.click();
    await page.getByText('A second person now reviews the object types drafted from it').waitFor();
    await page.getByText(/^Set by Root Admin, .+Only a super admin changes it\.$/).waitFor();
    assert.equal(await review.getAttribute('aria-checked'), 'true');
    assert.deepEqual(problems, []);
  });

  test('D376: a super admin has each person sign in with their own account; every sign-in held ends, and the credentials become each person\'s own', async () => {
    const shared = page.getByRole('radio', { name: 'One account for everyone' });
    assert.equal(await shared.isChecked(), true, 'one account for everyone by default');
    await page.getByRole('radio', { name: 'Each person signs in with their own' }).click(); // asks first: it stays unchosen until confirmed
    const confirm = page.getByRole('dialog', { name: 'Have each person sign in with their own account?' });
    await confirm.getByText(/Every sign-in held for Sales CRM ends now/).waitFor();
    await confirm.getByRole('button', { name: 'Change and end every sign-in' }).click();
    await page.getByText('Each person now signs in with their own account. Every earlier sign-in has ended.').waitFor();
    await page.getByText('Nobody has signed in yet. Each person signs in on Settings and credentials.').waitFor();
    assert.equal(await page.getByRole('radio', { name: 'Each person signs in with their own' }).isChecked(), true);
    await page.getByRole('tab', { name: 'Settings and credentials' }).click();
    await page.getByRole('heading', { name: 'Your own sign-in' }).waitFor();
    assert.deepEqual(problems, []);
  });

  test('a Silo Agent pool, and an enrolment token shown once', async () => {
    await page.goto(`${origin}/connect/?tab=agents`);
    await page.waitForURL(`${origin}/connect/agents/`);
    await page.getByRole('button', { name: 'New pool' }).click();
    const dialog = page.getByRole('dialog', { name: 'New agent pool' });
    await dialog.getByLabel('Name', { exact: true }).fill('Factory floor');
    await dialog.getByRole('button', { name: 'Create the pool' }).click();
    await page.waitForURL(/\/connect\/agents\/\?pool=[0-9a-f-]{36}/);
    const pool = page.getByRole('dialog', { name: 'Factory floor' });
    await pool.getByText(/at least two/).waitFor();
    await pool.getByRole('button', { name: 'Enrol an agent' }).click();
    const enrol = page.getByRole('dialog', { name: 'Enrol an agent in Factory floor' });
    await enrol.getByRole('button', { name: 'Make a token' }).click();
    await enrol.getByText(/Shown once; valid until/).waitFor();
    assert.match(await enrol.getByText('Enrolment token', { exact: true }).locator('..').innerText(), /silo_enr_\S{20,}/);
    await shot(page, 'connect-agents');
    await enrol.getByRole('button', { name: 'Done' }).click();
    await pool.getByRole('button', { name: 'Close' }).click();
    const row = page.getByRole('table', { name: 'Agent pools' }).getByRole('row').filter({ hasText: 'Factory floor' });
    assert.match(await row.innerText(), /Too few/);
    assert.deepEqual(problems, []);
  });

  test('ENG-768: a database, through the Silo Agent: where it is and a read-only login; then its tables, read before it is tested', async () => {
    await page.goto(`${origin}/connect/connections/?new=1`);
    await page.getByRole('button', { name: 'Connect a database' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Connect a database' });
    await dialog.getByLabel('Name', { exact: true }).fill('Orders database');
    await dialog.getByLabel('Silo Agent').selectOption({ label: 'Factory floor' });
    await dialog.getByLabel('Host').fill('db.corp.example');
    assert.equal(await dialog.getByLabel('Port').getAttribute('placeholder'), '5432', 'its usual port, unless told otherwise');
    await dialog.getByLabel('Database name').fill('erp');
    await dialog.getByText('Which login should Silo use?').click();
    await dialog.getByText(/GRANT SELECT, REFERENCES ON ALL TABLES IN SCHEMA public TO silo_reader/).waitFor();
    await shot(page, 'connect-database');
    await dialog.getByRole('button', { name: 'Create the connection' }).click();
    await page.waitForURL(/\/connect\/connections\/\?connection=[0-9a-f-]{36}&tab=setup/);
    await page.getByRole('heading', { level: 1, name: 'Orders database' }).waitFor();
    assert.equal(await page.getByLabel('Host').inputValue(), 'db.corp.example', 'where it is, kept and shown though no expression reads it');
    await page.getByLabel('User').waitFor();
    await page.getByRole('tab', { name: 'Overview' }).click();
    const steps = page.getByRole('list', { name: 'Setting up Orders database' });
    await steps.getByText(/Made from your PostgreSQL database's own tables, read through your Silo Agent/).waitFor();
    await steps.getByText('Its tables', { exact: true }).waitFor();
    await shot(page, 'connect-database-steps');
    assert.deepEqual(problems, []);
  });

  test('D430: a system offering two ways to sign in shows both, none chosen; the way chosen is the form, and another asks first', async () => {
    const root = await cell.signIn('root@acme.example');
    const gateway = cell.client('gateway');
    const token = { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Access token', role: 'token' }] };
    const key = { strategy: 'api_key', fields: [{ name: 'api_key', kind: 'secret', label: 'API key', role: 'api_key', location: 'header', key: 'x-api-key' }] };
    const connector = await gateway.call(createConnector, { body: { slug: 'two-way-crm', name: 'Two-way CRM', provider: 'Example', sourceRoute: 'visual' } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: {
      ...restManifest({ baseUrl, auth: token }),
      connectGuide: { steps: [{ title: 'Make a token', detail: 'In "Settings", under "Tokens", make one that reads contacts.' }] },
      authOptions: [
        { name: 'access_token', label: 'Paste an access token', about: 'Make a token in its settings and paste it; quickest.', auth: token,
          connectGuide: { steps: [{ title: 'Make a token', detail: 'In "Settings", under "Tokens", make one that reads contacts.' }] } },
        { name: 'api_key', label: 'Use an API key', about: 'An administrator makes a key for the whole account.', auth: key },
      ],
    } as never } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Two-way CRM', owningScopeId: cell.scopes['engineering']! } },
      { ...cell.as(root), idempotencyKey: uuidv7() });

    await page.goto(`${origin}/connect/connections/?connection=${connection.id}&tab=setup`);
    const ways = page.getByRole('list', { name: 'Ways to sign in to Example' });
    await ways.waitFor();
    assert.deepEqual(await ways.getByRole('heading').allInnerTexts(), ['Paste an access token', 'Use an API key']);
    assert.equal(await page.getByLabel('Access token', { exact: true }).count(), 0, 'nothing asked for until a way is chosen');
    assert.equal(await page.getByLabel('API key', { exact: true }).count(), 0);
    await shot(page, 'connect-sign-in-ways');

    await ways.getByRole('listitem').filter({ hasText: 'Paste an access token' }).getByRole('button', { name: 'Use this way' }).click();
    await page.getByText('Two-way CRM signs in this way now: Paste an access token').waitFor();
    await page.getByRole('list', { name: 'Steps' }).getByText('1. Make a token').waitFor();
    assert.equal(await page.getByLabel('Access token', { exact: true }).getAttribute('type'), 'password');
    await page.getByLabel('Access token', { exact: true }).fill('tok_browser_5678');
    // ENG-751: saved while it is set up, it goes on to testing and connecting it, on its Overview.
    await page.getByRole('button', { name: 'Save and connect' }).click();
    await page.waitForURL(/tab=overview/);
    await page.getByRole('tab', { name: 'Settings and credentials' }).click();

    await page.getByRole('button', { name: 'Choose another way' }).click();
    await page.getByRole('list', { name: 'Ways to sign in to Example' }).getByRole('listitem').filter({ hasText: 'Use an API key' }).getByRole('button', { name: 'Use this way' }).click();
    const confirm = page.getByRole('dialog', { name: 'Sign in by "Use an API key" instead?' });
    await confirm.getByText(/is removed/).waitFor();
    await confirm.getByRole('button', { name: 'Change how it signs in' }).click();
    await confirm.waitFor({ state: 'hidden' });
    await page.getByText('Two-way CRM signs in this way now: Use an API key').waitFor();
    assert.equal(await page.getByLabel('API key', { exact: true }).getAttribute('type'), 'password');
    assert.equal(await page.getByLabel('Access token', { exact: true }).count(), 0, 'the other way\'s field is gone');
    assert.equal(await page.getByText(/Sealed; ends/).count(), 0, 'what was given for it was removed');
    // Its About says the way it signs in now (set up or, once Silo has tested and connected it, live).
    await page.getByRole('tab', { name: 'Overview' }).click();
    await page.getByText(/^Use an API key \(/).waitFor();
    assert.deepEqual(problems, []);
  });

  test('a webhook told of governed changes, its signing secret shown once (DM6)', async () => {
    await page.goto(`${origin}/connect/?tab=webhooks`);
    await page.waitForURL(`${origin}/connect/webhooks/`);
    // D342: none yet, so the page is its setup screen, its next step the button.
    await page.getByRole('region', { name: 'No webhook yet' }).getByRole('button', { name: 'Add a webhook' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a webhook' });
    await dialog.getByLabel('Name').fill('Plant feed');
    await dialog.getByLabel('Destination address (https)').fill('https://hooks.example.test/silo');
    await dialog.getByLabel('A change was approved').check();
    await dialog.getByLabel('Physical').check();
    await dialog.getByRole('button', { name: 'Add the webhook' }).click();
    const shown = page.getByRole('dialog', { name: 'Plant feed: its signing secret' });
    await shown.getByText('Signing secret', { exact: true }).waitFor();
    await shown.getByRole('button', { name: 'Done' }).click();
    const row = page.getByRole('table', { name: 'Webhooks' }).getByRole('row').filter({ hasText: 'https://hooks.example.test/silo' });
    await row.waitFor();
    assert.match(await row.innerText(), /Active/);
    assert.match(await row.innerText(), /physical risk/);
    assert.match(await row.innerText(), /A change was approved/);
    assert.deepEqual(problems, []);
  });
});
