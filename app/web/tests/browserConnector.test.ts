// D327, limit 9: a browser connector in a real browser. In Connector code, a session recorded in
// Chrome's Recorder is put into the connector: read in the page, what was typed into the login's
// fields never leaving it, the manifest showing the login's parts where they were. Then a browser
// connection's Steps tab says its steps in plain words, with no login in them. No script or style
// is blocked anywhere.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createAgentPool } from '../../server/src/contracts/connect-registry/agent.contract.ts';
import { createConnection } from '../../server/src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../server/src/contracts/connect-registry/connector.contract.ts';
import { service as conformanceService } from '../../server/src/routes/conformance/index.route.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { service as catalogueService } from '../../server/src/routes/catalogue/index.route.ts';
import { createOAuthService } from '../../server/src/routes/oauth/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createConnectRuntimeService } from '../../server/src/routes/connect-runtime/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { service as visualBuilderService } from '../../server/src/routes/visual-builder/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { browserManifest } from '../../server/tests/services/browser.helper.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let cell: ConnectCell;
let browser: Browser;
let origin: string;
let page: Page;
let connectorId = '';
let connectionId = '';
const problems: string[] = [];
const sent: string[] = [];

// As Chrome's Recorder exports a session: the login typed in, then the orders page opened.
const RECORDING = {
  title: 'Ledger sign-in',
  steps: [
    { type: 'setViewport', width: 1366, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false, isLandscape: false },
    { type: 'navigate', url: 'https://ledger.corp.example/app/login' },
    { type: 'click', target: 'main', selectors: [['#user']], offsetX: 5, offsetY: 5 },
    { type: 'change', value: 'clerk', selectors: [['aria/User'], ['#user']], target: 'main' },
    { type: 'change', value: 'hunter2-recorded', selectors: [['aria/Password'], ['#pass']], target: 'main' },
    { type: 'click', target: 'main', selectors: [['aria/Sign in[role="button"]'], ['form > button']], offsetX: 5, offsetY: 5 },
  ],
};

describe('A browser connector in a browser (D327)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    await cell.start(conformanceService, 'conformance', 'test_app');
    await cell.start(visualBuilderService, 'visual-builder', 'test_app');
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: `${origin}/connect/oauth/` });
    await cell.start(catalogueService, 'catalogue', 'test_app', { CATALOGUE_DATABASE_URL: cell.h.url('test_migrate') });
    await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');
    const key = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
    const connector = await cell.client('gateway').call(createConnector, { body: { slug: 'ledger-pages', name: 'Ledger pages', provider: 'Example', sourceRoute: 'visual' } }, key());
    connectorId = connector.id;
    await cell.client('gateway').call(createManifestVersion, { params: { connectorId }, body: { document: browserManifest('https://ledger.corp.example/app') } }, key());
    const pool = await cell.client('gateway').call(createAgentPool, { body: { name: 'Plant', environment: 'production' } }, cell.as(root));
    connectionId = (await cell.client('gateway').call(createConnection, {
      body: { connectorId, name: 'Ledger', owningScopeId: cell.scopes['engineering']!, agentPoolId: pool.id, parameters: { branch: 'north' } },
    }, key())).id;

    browser = await launch();
    page = await open(browser, problems);
    // Everything the page sends, to show what was typed into the login never leaves it.
    page.on('request', (request) => sent.push(`${request.url()} ${request.postData() ?? ''}`));
    await page.goto(`${origin}/connect/builder/?edit=${connectorId}`);
    await page.waitForURL(/\/sign-in\//);
    await signIn(page, 'root@acme.example');
    await page.waitForURL(new RegExp(`/connect/builder/\\?edit=${connectorId}`));
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
  });

  test('a Chrome recording put into the connector: read in the page, the login\'s typed values never sent', async () => {
    const editor = page.getByLabel('Manifest (YAML)');
    await editor.waitFor({ timeout: 20_000 }).catch(async (e: unknown) => {
      throw new Error(`${String(e)}\n${(await page.locator('body').innerText()).slice(0, 800)}\n${problems.join('\n')}`);
    });
    await page.waitForFunction(() => (document.querySelector('textarea') as HTMLTextAreaElement | null)?.value.includes('kind: browser') === true);
    await page.getByRole('button', { name: 'Start from a recording' }).click();
    const dialog = page.getByRole('dialog', { name: 'Start from a recording' });
    const dir = mkdtempSync(path.join(tmpdir(), 'silo-recording-'));
    const file = path.join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify(RECORDING));
    await dialog.locator('input[type=file]').setInputFiles(file);
    // Its steps in words; the login's fields taken as the login's.
    await dialog.getByText('Open /login').waitFor();
    const typed = dialog.getByLabel('What it types');
    assert.deepEqual([await typed.nth(0).inputValue(), await typed.nth(1).inputValue()], ['username', 'password']);
    await shot(page, 'browser-recording');
    await dialog.getByRole('button', { name: 'Put it in the manifest' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.waitForFunction(() => (document.querySelector('textarea') as HTMLTextAreaElement).value.includes('login: password'));
    const yaml = await editor.inputValue();
    assert.ok(yaml.includes('login: username') && yaml.includes('url: /login'), yaml.slice(0, 600));
    assert.ok(!yaml.includes('hunter2') && !yaml.includes('clerk'), 'the login\'s typed values are not in the manifest');
    assert.ok(!sent.some((s) => s.includes('hunter2') || s.includes('clerk')), 'nor sent anywhere');
    assert.deepEqual(problems, []);
  });

  test('a browser connection\'s Steps tab says its steps in plain words, with no login in them', async () => {
    await page.goto(`${origin}/connect/connections/?connection=${connectionId}&tab=steps`);
    await page.getByRole('heading', { level: 1, name: 'Ledger' }).waitFor({ timeout: 20_000 }).catch(async (e: unknown) => {
      throw new Error(`${String(e)}\n${(await page.locator('body').innerText()).slice(0, 1500)}\n${problems.join('\n')}`);
    });
    assert.equal(await page.getByRole('tab', { name: 'Steps' }).getAttribute('aria-selected'), 'true');
    await page.getByText("Type the login's password into #pass").waitFor();
    await page.getByText("Type the login's one-time code into #code").waitFor();
    const table = page.getByText(/^Read the records in the table #orders: /);
    await table.waitFor();
    const said = await table.innerText();
    for (const column of ['number from "Order No"', 'customer from "Customer"', 'total from "Total"', 'page after page (a.next)']) {
      assert.ok(said.includes(column), `${column} in: ${said}`);
    }
    // What fills in an address or a form is said in plain words, beside the address itself.
    await page.getByText(/^Open \/orders\?.*, filling in the branch setting, the lowest placed asked for and the order by placed$/).waitFor();
    await page.getByText("Type the record's customer into #customer").first().waitFor();
    await page.getByText('Changing a record').waitFor();
    await page.getByText(/Download the CSV file/).waitFor();
    await shot(page, 'browser-steps-tab');
    assert.ok(!(await page.locator('main').innerText()).includes('ledger-secret'));
    assert.deepEqual(problems, []);
  });
});
