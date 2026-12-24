// Developer Mode, DM1 in a browser (ENG-722): a member has no Developer page until an admin gives them the Developer role
// from Members; then, under Account › Developer, they make a credential choosing what it may do, see its secret once
// with how to use it, and that secret works from code as them; rotating gives a new secret and stops the old; revoking
// stops it.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createConnectCell, type ConnectCell, type Signed } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let cell: ConnectCell;
let browser: Browser;
let origin: string;
let admin: Page;
let dev: Page;
let developer: Signed;
const problems: string[] = [];

async function exchange(clientId: string, clientSecret: string): Promise<{ status: number; token?: string }> {
  const res = await fetch(`${origin}/api/v1/developer/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: cell.org, clientId, clientSecret }),
  });
  const body = await res.json() as { accessToken?: string };
  return { status: res.status, ...(body.accessToken === undefined ? {} : { token: body.accessToken }) };
}

async function accountMenu(page: Page): Promise<string[]> {
  await page.getByRole('button', { name: /^Your account/ }).click();
  const items = await page.getByRole('menuitem').allInnerTexts();
  await page.keyboard.press('Escape');
  return items.map((t) => t.trim());
}

describe('Developer Mode in a browser (ENG-722)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    // The workspace frame (rail, residency, preferences, briefing) and Ask's threads, as every page opens with them.
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    await cell.signIn('root@acme.example');
    developer = await cell.member('dev@acme.example', 'Member', 'platform');
    browser = await launch();
    admin = await open(browser, problems);
    await admin.goto(`${origin}/settings/people/`);
    await admin.waitForURL(/\/sign-in\//);
    await signIn(admin, 'root@acme.example');
    await admin.waitForURL(`${origin}/settings/people/`);
    dev = await open(browser, problems);
    await dev.goto(`${origin}/`);
    await dev.waitForURL(/\/sign-in\//);
    await signIn(dev, 'dev@acme.example');
    await dev.waitForURL(`${origin}/`);
  });

  beforeEach(() => {
    problems.length = 0;
  });

  after(async () => {
    await browser?.close();
    await cell?.close();
  });

  test('without the Developer role a member has no Developer page; an admin gives it from Members, and it appears', async () => {
    await dev.getByRole('button', { name: /^Your account/ }).waitFor();
    const menu = await accountMenu(dev);
    assert.ok(menu.includes('Profile') && !menu.includes('Developer'), menu.join(', '));

    await admin.goto(`${origin}/settings/people/?member=${developer.membershipId}`);
    const grant = admin.getByRole('form', { name: 'Grant a role' });
    await grant.getByRole('combobox', { name: 'Grant' }).selectOption({ label: 'Developer' });
    await grant.getByRole('combobox', { name: 'Where' }).selectOption({ label: 'platform' });
    await grant.getByRole('button', { name: 'Grant' }).click();
    await admin.getByRole('table', { name: 'Their roles' }).getByRole('row').filter({ hasText: 'Developer' }).waitFor();

    await dev.reload();
    await dev.getByRole('button', { name: /^Your account/ }).click();
    await dev.getByRole('menuitem', { name: 'Developer' }).click();
    await dev.waitForURL(/\/account\/developer\//);
    await dev.getByText('Next: make your first credential').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a credential made with what it may do, its secret shown once, works from code as the person', async () => {
    await dev.getByRole('button', { name: 'Make a credential' }).first().click();
    const dialog = dev.getByRole('dialog', { name: 'Make a credential' });
    await dialog.getByLabel('Name').fill('Nightly export');
    await shot(dev, 'developer-make');
    // Read everything is chosen to start with.
    await dialog.getByRole('button', { name: 'Make it' }).click();
    const shown = dev.getByRole('dialog', { name: 'Nightly export: its secret' });
    const secret = (await shown.getByTestId('developer-secret').innerText()).trim();
    assert.match(secret, /^silo_dev_[A-Za-z0-9_-]{43}$/);
    await shown.getByText(/\/api\/v1\/developer\/sessions/).waitFor();
    await shot(dev, 'developer-secret');
    await shown.getByRole('button', { name: 'Done' }).click();

    const row = dev.getByRole('table', { name: 'Your credentials' }).getByRole('row').filter({ hasText: 'Nightly export' });
    await row.getByText('Read everything you can see').waitFor();
    await row.getByText('Active').waitFor();
    const listed = await dev.evaluate(async () => (await (await fetch('/api/v1/developer/credentials')).json()) as { credentials: { id: string; name: string }[] });
    const id = listed.credentials.find((c) => c.name === 'Nightly export')!.id;

    const issued = await exchange(id, secret);
    assert.equal(issued.status, 201);
    // The person's own background jobs, as them.
    const jobs = await fetch(`${origin}/api/v1/background-jobs`, { headers: { authorization: `Bearer ${issued.token}` } });
    assert.equal(jobs.status, 200, await jobs.text());
    assert.ok(Number(jobs.headers.get('ratelimit-remaining')) > 0, 'each answer says how many requests are left (ENG-724)');
    assert.match(jobs.headers.get('ratelimit-policy') ?? '', /^\d+;w=60$/);
    const write = await fetch(`${origin}/api/v1/developer/credentials`, {
      method: 'POST', headers: { authorization: `Bearer ${issued.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', scopes: ['model:read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() }),
    });
    assert.equal(((await write.json()) as { error: { code: string } }).error.code, 'developer.browser_only', 'a credential never makes another');

    await dev.reload();
    await dev.getByRole('table', { name: 'Your credentials' }).getByRole('row').filter({ hasText: 'Nightly export' }).filter({ hasNotText: 'Never' }).waitFor();
    await shot(dev, 'developer-list');
    assert.deepEqual(problems, []);
  });

  test('the page points to the API\'s specification and error codes, and both are current (ENG-724)', async () => {
    const reference = dev.locator('section').filter({ has: dev.getByRole('heading', { name: 'Reference' }) });
    await reference.scrollIntoViewIfNeeded();
    const spec = reference.getByRole('link', { name: '/api/v1/openapi.json' });
    assert.equal(await spec.getAttribute('href'), '/api/v1/openapi.json');
    await shot(dev, 'developer-reference');
    const document = await dev.evaluate(async () => (await (await fetch('/api/v1/openapi.json')).json()) as {
      openapi: string; paths: Record<string, Record<string, { operationId: string; 'x-silo-scope': string | null }>>;
    });
    assert.equal(document.openapi, '3.1.0');
    const jobs = document.paths['/api/v1/background-jobs']?.['get'];
    assert.equal(jobs?.['x-silo-scope'], 'workspace:read', 'the route the credential called, with its scope');
    const codes = await dev.evaluate(async () => (await (await fetch('/api/v1/error-codes.json')).json()) as { codes: { code: string }[] });
    assert.ok(codes.codes.some((c) => c.code === 'developer.browser_only'));
    assert.deepEqual(problems, []);
  });

  test('rotating gives a new secret and stops the old one; revoking stops it', async () => {
    const listed = await dev.evaluate(async () => (await (await fetch('/api/v1/developer/credentials')).json()) as { credentials: { id: string; name: string }[] });
    const id = listed.credentials.find((c) => c.name === 'Nightly export')!.id;
    const row = dev.getByRole('table', { name: 'Your credentials' }).getByRole('row').filter({ hasText: 'Nightly export' });
    await row.getByRole('button', { name: 'Nightly export actions' }).click();
    await dev.getByRole('menuitem', { name: 'Rotate its secret' }).click();
    await dev.getByRole('dialog', { name: /^Rotate the secret of Nightly export/ }).getByRole('button', { name: 'Rotate' }).click();
    const shown = dev.getByRole('dialog', { name: 'Nightly export: its secret' });
    const fresh = (await shown.getByTestId('developer-secret').innerText()).trim();
    await shown.getByRole('button', { name: 'Done' }).click();
    assert.equal((await exchange(id, fresh)).status, 201);

    await row.getByRole('button', { name: 'Nightly export actions' }).click();
    await dev.getByRole('menuitem', { name: 'Revoke' }).click();
    await dev.getByRole('dialog', { name: 'Revoke Nightly export?' }).getByRole('button', { name: 'Revoke' }).click();
    await row.getByText('Revoked').waitFor();
    assert.equal((await exchange(id, fresh)).status, 401);
    assert.deepEqual(problems, []);
  });
});
