// ENG-751 (Tommy, 25 Dec 2026): one flow from connecting a system to Silo understanding it, with C.H.A.O.S applied and
// no step of the person's beyond connecting. The organisation's people system is connected already. In a real browser
// an admin chooses the service desk from the catalogue, creates its connection, gives its token and presses "Save and
// connect". Nothing else is clicked: its tests run and pass, Silo confirms and activates it as the admin, makes its
// object types, finds that a ticket's employee_id holds the people system's keys, tests that link against the data and
// proves it. Its page says each step as it happens; Home counts the system as connected. No script or style is blocked.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { deriveAndApply } from '../../server/src/contracts/ontology/proposal.contract.ts';
import { service as approvalsService } from '../../server/src/routes/approvals/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { service as compileService } from '../../server/src/routes/compile/index.route.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../server/src/routes/executor/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createNotifyService } from '../../server/src/routes/notify/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { createOntologyService } from '../../server/src/routes/ontology/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { service as plannerService } from '../../server/src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../server/src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../server/src/routes/resolution/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { createConnectCell, restManifest, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, freePort, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const EMPLOYEES = Array.from({ length: 300 }, (_, i) => ({ employee_id: `E${pad(i + 1, 6)}`, full_name: `Person ${i + 1}` }));
const TICKETS = Array.from({ length: 120 }, (_, i) => ({
  ticket_no: `T-${pad(i + 1, 5)}`, employee_id: EMPLOYEES[(i * 7) % 300]!.employee_id, subject: `Request ${i + 1}`,
}));
const TOKENS: Record<string, string> = { people: 'tok_people', desk: 'tok_desk_4321' };
/** ENG-760: a public system that needs no sign-in (the weather board), read without a token. */
const STATIONS = Array.from({ length: 12 }, (_, i) => ({ station_id: `S${pad(i + 1, 3)}`, place: `Place ${i + 1}` }));
const PAGE = 50;

let cell: ConnectCell;
let api: Server;
let baseUrl: string;
let browser: Browser;
let origin: string;
let page: Page;
const problems: string[] = [];

/** One system's object as its manifest reads it: filters on each field, paged by page number. */
const object = (name: string, path: string, identifier: string, fields: string[]) => ({
  name, identifier: [identifier], fields: fields.map((f) => ({ name: f, type: 'string' })),
  source: {
    kind: 'rest', request: { method: 'GET', path }, records: { jsonata: 'results' },
    paging: { next: { cel: 'response.body.next != null ? {"query": {"page": string(response.body.next)}} : stop()' }, maxPages: 20 },
  },
  pushdown: { filters: fields.map((f) => ({ field: f, ops: ['eq'], patch: { cel: `{"query": {"${f}": string(value)}}` } })) },
});

describe('From connecting a system to Silo understanding it, with no step beyond connecting (ENG-751)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    api = createServer((req, res) => {
      const url = new URL(req.url!, 'http://x');
      const [, system, collection] = url.pathname.split('/');
      res.setHeader('content-type', 'application/json');
      if (system !== 'weather' && req.headers.authorization !== `Bearer ${TOKENS[system ?? '']}`) { res.statusCode = 401; res.end('{"message":"bad token"}'); return; }
      let rows = ({ 'people/employees': EMPLOYEES, 'desk/tickets': TICKETS, 'weather/stations': STATIONS } as Record<string, Record<string, string>[]>)[`${system}/${collection}`];
      if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
      for (const [k, v] of url.searchParams) if (k !== 'page') rows = rows.filter((r) => r[k] === v);
      const n = Number(url.searchParams.get('page') ?? 1);
      res.end(JSON.stringify({ results: rows.slice((n - 1) * PAGE, n * PAGE), next: n * PAGE < rows.length ? n + 1 : null }));
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

    // The registry models a connection the moment it goes live, so it is told where the ontology service will be.
    const ontologyPort = await freePort();
    cell = await createConnectCell({ deployment: { SERVICE_URL_ONTOLOGY: `http://127.0.0.1:${ontologyPort}` } });
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'http://127.0.0.1/connect/oauth/' });
    await cell.start(catalogueService, 'catalogue', 'test_app', { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate') });
    await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
    await cell.start(createNotifyService({ mailer: { async send() {}, close() {} } }), 'notify', 'test_app', {
      SMTP_HOST: '127.0.0.1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: origin,
    });
    await cell.start(createOntologyService(), 'ontology', 'test_app', { HTTP_PORT: String(ontologyPort) });
    await cell.start(resolutionService, 'resolution', 'test_app');
    await cell.start(plannerService, 'planner', 'test_app');
    await cell.start(executorService, 'executor', 'test_app');
    // The rail reads whether Siloes are switched on from siloes-capture.
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(approvalsService, 'approvals', 'test_app');
    // Home reads the model's words from compile.
    await cell.start(compileService, 'compile', 'test_app');
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');
    const keyed = { ...cell.as(root) };
    const call = cell.client('gateway');

    // The people system, connected and modelled already.
    const people = await call.call(createConnector, { body: { slug: 'people-hr', name: 'People', provider: 'Example', sourceRoute: 'visual' } }, { ...keyed, idempotencyKey: uuidv7() });
    await call.call(createManifestVersion, { params: { connectorId: people.id }, body: { document: restManifest({
      baseUrl: `${baseUrl}/people`, objects: [object('employees', '/employees', 'employee_id', ['employee_id', 'full_name'])],
    }) } }, { ...keyed, idempotencyKey: uuidv7() });
    let connection = await call.call(createConnection, { body: { connectorId: people.id, name: 'People', owningScopeId: cell.scopes['engineering']! } }, { ...keyed, idempotencyKey: uuidv7() });
    await call.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: TOKENS['people']! } } }, keyed);
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await call.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, keyed);
    }
    // Activating it modelled it in the background (ENG-751); asking again waits for that and finds it made.
    assert.ok(['applied', 'nothing_new'].includes((await call.call(deriveAndApply, { body: { connectionId: connection.id } }, { ...keyed, idempotencyKey: uuidv7() })).outcome));

    // The service desk's connector, in the organisation's catalogue, for the admin to connect in the browser.
    const desk = await call.call(createConnector, { body: { slug: 'service-desk', name: 'Service desk', provider: 'Example', sourceRoute: 'visual' } }, { ...keyed, idempotencyKey: uuidv7() });
    await call.call(createManifestVersion, { params: { connectorId: desk.id }, body: { document: restManifest({
      baseUrl: `${baseUrl}/desk`, objects: [object('tickets', '/tickets', 'ticket_no', ['ticket_no', 'employee_id', 'subject'])],
    }) } }, { ...keyed, idempotencyKey: uuidv7() });

    // ENG-760: a public weather board, needing no sign-in, also in the catalogue.
    const weather = await call.call(createConnector, { body: { slug: 'weather-board', name: 'Weather board', provider: 'Example', sourceRoute: 'visual' } }, { ...keyed, idempotencyKey: uuidv7() });
    await call.call(createManifestVersion, { params: { connectorId: weather.id }, body: { document: restManifest({
      baseUrl: `${baseUrl}/weather`, auth: { strategy: 'none', fields: [] }, objects: [object('stations', '/stations', 'station_id', ['station_id', 'place'])],
    }) } }, { ...keyed, idempotencyKey: uuidv7() });

    browser = await launch();
    page = await open(browser, problems);
    await page.goto(`${origin}/connect/connections/?new=1`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(`${origin}/connect/connections/?new=1`);
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
    await new Promise((resolve) => api?.close(resolve));
  });

  test('chosen, its token given and "Save and connect" pressed: tested, live, modelled and linked, each said as it happens', async () => {
    const row = page.getByRole('table', { name: 'Connectors' }).getByRole('row').filter({ hasText: 'Service desk' });
    await row.getByRole('button', { name: 'Choose' }).click();
    await page.getByRole('heading', { level: 1, name: 'Connect Service desk' }).waitFor();
    const owner = page.getByLabel('Team', { exact: true });
    await owner.locator('option', { hasText: 'engineering' }).waitFor({ state: 'attached' });
    await owner.selectOption({ label: 'engineering' });
    await page.getByRole('button', { name: 'Create the connection' }).click();
    await page.waitForURL(/\/connect\/connections\/\?connection=[0-9a-f-]{36}&tab=setup/);

    // The one step that is the person's: its token. Saving it carries on to testing and connecting it.
    await page.getByLabel('API token').fill(TOKENS['desk']!);
    await page.getByRole('button', { name: 'Save and connect' }).click();
    await page.waitForURL(/tab=overview/);
    await shot(page, 'connect-flow-testing');

    // Tested, confirmed and made live by Silo, with nothing clicked: the page turns to how far Silo has got with it.
    const progress = page.getByRole('list', { name: 'How far Silo has got with Service desk' });
    await progress.waitFor({ timeout: 180_000 });
    await progress.getByText(/Live/).first().waitFor();
    // Modelled on its own: its table an object type.
    await progress.getByText(/Its tables are object types people can find and ask about/).waitFor({ timeout: 180_000 });
    await progress.getByRole('link', { name: /Tickets/i }).waitFor();
    await shot(page, 'connect-flow-modelled');
    // Linked by C.H.A.O.S: a ticket's employee_id holds the people system's keys, named for them, tested against the data
    // and proven, with no question for anyone.
    await progress.getByText(/Silo found 1 link between Service desk and your systems: 1 link proven against the data/).waitFor({ timeout: 180_000 });
    await progress.getByRole('link', { name: 'Ask about it' }).waitFor();
    await shot(page, 'connect-flow-linked');
    assert.deepEqual(problems, []);
  });

  test('Home counts the system as connected: there is no separate step to model the organisation', async () => {
    await page.goto(`${origin}/`);
    await page.getByRole('heading', { level: 1, name: /Good (morning|afternoon|evening)/ }).waitFor();
    // Its setting up, settled: connecting is done (both systems connected and modelled), and the next step is the team.
    await page.getByText('Connect a system (done)').waitFor({ timeout: 120_000 });
    await page.getByText('1 of 3', { exact: true }).waitFor();
    assert.equal(await page.getByText('Model your organisation').count(), 0);
    // Modelling Silo started on its own as each system went live is not a piece of work the person asked for: no notice.
    assert.equal(await page.getByText('Something you asked Silo to work on has finished').count(), 0);
    await shot(page, 'connect-flow-home');
    assert.deepEqual(problems, []);
  });

  test('ENG-760: a system needing no sign-in is tested and connected as it is created, with nothing more to press', async () => {
    await page.goto(`${origin}/connect/connections/?new=1`);
    const row = page.getByRole('table', { name: 'Connectors' }).getByRole('row').filter({ hasText: 'Weather board' });
    await row.getByRole('button', { name: 'Choose' }).click();
    await page.getByRole('heading', { level: 1, name: 'Connect Weather board' }).waitFor();
    const owner = page.getByLabel('Team', { exact: true });
    await owner.locator('option', { hasText: 'engineering' }).waitFor({ state: 'attached' });
    await owner.selectOption({ label: 'engineering' });
    await page.getByRole('button', { name: 'Create the connection' }).click();
    // Straight to how far Silo has got, not to a credentials form with nothing in it.
    await page.waitForURL(/\/connect\/connections\/\?connection=[0-9a-f-]{36}&tab=overview/);
    await page.getByText(/It needs no sign-in, so Silo is testing it now/).waitFor();
    const progress = page.getByRole('list', { name: 'How far Silo has got with Weather board' });
    await progress.waitFor({ timeout: 180_000 });
    await progress.getByText(/Live/).first().waitFor();
    await shot(page, 'connect-flow-no-sign-in');
    assert.deepEqual(problems, []);
  });

  test('ENG-760: a system not in the catalogue is connected by the name searched for, its documentation\'s address optional', async () => {
    await page.goto(`${origin}/connect/connections/?new=1`);
    await page.getByPlaceholder('Search the catalogue by name').fill('Ledgerline');
    await page.getByText('Ledgerline is not in the catalogue yet').waitFor();
    await page.getByRole('button', { name: 'Connect it from its documentation', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect a system from its documentation' });
    await dialog.waitFor();
    assert.equal(await dialog.getByRole('textbox', { name: /System/ }).inputValue(), 'Ledgerline', 'the name searched for, not typed again');
    await dialog.getByText('Leave it empty and Silo finds the documentation itself.', { exact: false }).waitFor();
    await dialog.getByLabel('Team', { exact: true }).selectOption({ label: 'engineering' });
    assert.equal(await dialog.getByRole('button', { name: 'Connect Ledgerline' }).isEnabled(), true, 'no documentation address needed');
    await shot(page, 'connect-flow-by-name');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(problems, []);
  });
});
