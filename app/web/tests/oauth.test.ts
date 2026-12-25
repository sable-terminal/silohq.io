// Developer Mode, DM2 in a browser (ENG-723): a Developer registers an internal tool and sees its client id and secret
// once; the tool sends a person to Silo's consent page, which names it, where they go back to and what it asks for; the
// person allows it and goes back with a code that redeems for their own session, narrowed; the sign-in shows under
// Signed-in tools and signing it out ends it. A device's code is typed on Silo's device page and allowed. Signed out, a
// tool's link goes through sign-in and comes back; an unknown tool's link is explained, never followed.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { Browser, Page } from 'playwright-core';
import { grantRole } from '../../server/src/contracts/policy/admin.contract.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createConnectCell, type ConnectCell } from '../../server/tests/services/connect.helper.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

let cell: ConnectCell;
let browser: Browser;
let origin: string;
let dev: Page;
const problems: string[] = [];
/** The tool's own address on this computer: the browser is caught there, so nothing need listen. */
const CALLBACK = 'http://127.0.0.1:59999/callback';

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

async function token(fields: Record<string, string>, basic?: { id: string; secret: string }): Promise<{ status: number; body: any }> {
  const res = await fetch(`${origin}/api/v1/oauth/token`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(basic === undefined ? {} : { authorization: `Basic ${Buffer.from(`${basic.id}:${basic.secret}`).toString('base64')}` }),
    },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: res.status, body: await res.json() };
}

/** The address the browser was sent back to, caught before it leaves. */
function catchCallback(page: Page): Promise<URL> {
  return new Promise((resolve) => {
    void page.route(`${CALLBACK}**`, async (route) => {
      resolve(new URL(route.request().url()));
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Back in the tool</title><p>Signed in.</p>' });
    });
  });
}

const authoriseUrl = (clientId: string, challenge: string, scope = 'workspace:read'): string => `${origin}/oauth/authorize/?${new URLSearchParams({
  client_id: clientId, redirect_uri: CALLBACK, response_type: 'code', scope, state: 'from-the-tool', code_challenge: challenge, code_challenge_method: 'S256',
}).toString()}`;

describe('Developer Mode OAuth in a browser (ENG-723)', { skip }, () => {
  before(async () => {
    await buildExport();
    const gateway = await gatewayAt();
    origin = gateway.origin;
    cell = await createConnectCell();
    await cell.start(createSiloesCaptureService({ schedule: false }), 'siloes-capture', 'test_app',
      { SILOES_POSTGRES_PRICE_PER_GIB_MONTH: '0.20', SILOES_STORAGE_PRICE_PER_GIB_MONTH: '0.02' });
    await cell.start(createWorkspaceService(), 'workspace', 'test_app');
    await cell.start(createAskService({ engine: unavailableEngine, webSearch: { search: async () => [] } }), 'ask', 'test_app');
    await cell.start(createGatewayService(), 'gateway', 'test_app', gateway.env);
    const root = await cell.signIn('root@acme.example');
    const developer = await cell.member('dev@acme.example', 'Member', 'platform');
    await cell.client('gateway').call(grantRole, {
      body: { membershipId: developer.membershipId, roleId: cell.roles['Developer']!, scopeId: cell.scopes['platform']! },
    }, cell.as(root));
    browser = await launch();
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

  test('a registered tool: its secret once; the consent page names it; allowing gives the tool the person\'s session; signing out ends it', async () => {
    await dev.goto(`${origin}/developer/credentials/`);
    await dev.getByRole('button', { name: 'Register an application' }).click();
    const dialog = dev.getByRole('dialog', { name: 'Register an application' });
    await dialog.getByLabel('Name').fill('Planning board');
    await dialog.getByLabel('Where it sends people back').fill(CALLBACK);
    // A person's first application asks for Developer Mode's terms (ENG-731).
    await dialog.getByLabel('I accept Developer Mode\'s terms').check();
    await shot(dev, 'oauth-register');
    await dialog.getByRole('button', { name: 'Register it' }).click();
    const shown = dev.getByRole('dialog', { name: 'Planning board: how it signs people in' });
    const secret = (await shown.getByTestId('application-secret').innerText()).trim();
    const clientId = (await shown.getByTestId('application-client-id').innerText()).trim();
    assert.match(secret, /^silo_oas_[A-Za-z0-9_-]{43}$/);
    await shown.getByText(`${origin}/.well-known/oauth-authorization-server`).waitFor();
    await shown.getByRole('button', { name: 'Done' }).click();
    await dev.getByRole('table', { name: 'Your applications' }).getByRole('row').filter({ hasText: 'Planning board' }).getByText('Server with a secret').waitFor();

    const { verifier, challenge } = pkce();
    const back = catchCallback(dev);
    await dev.goto(authoriseUrl(clientId, challenge));
    await dev.getByRole('heading', { name: 'Allow Planning board to use Silo as you?' }).waitFor();
    await dev.getByText('Afterwards you go back to').waitFor();
    const list = dev.getByRole('list', { name: 'What it may do' });
    assert.equal(await list.getByRole('checkbox', { name: 'Read workspace' }).isChecked(), true, 'what it asked for, ticked');
    assert.equal(await list.getByRole('checkbox').count(), 1, 'only what it asked for, at first');
    await shot(dev, 'oauth-consent');
    await dev.getByRole('button', { name: /^Show everything it may have/ }).click();
    assert.equal(await list.getByRole('checkbox', { name: 'Read organisational model' }).isChecked(), false);
    await dev.getByRole('button', { name: 'Allow', exact: true }).click();
    const returned = await back;
    assert.equal(returned.searchParams.get('state'), 'from-the-tool');
    const issued = await token({ grant_type: 'authorization_code', code: returned.searchParams.get('code')!, redirect_uri: CALLBACK, code_verifier: verifier },
      { id: clientId, secret });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.equal(issued.body.scope, 'workspace:read');
    const jobs = await fetch(`${origin}/api/v1/background-jobs`, { headers: { authorization: `Bearer ${issued.body.access_token}` } });
    assert.equal(jobs.status, 200, await jobs.text());

    await dev.unroute(`${CALLBACK}**`);
    await dev.goto(`${origin}/developer/credentials/`);
    const row = dev.getByRole('table', { name: 'Your signed-in tools' }).getByRole('row').filter({ hasText: 'Planning board' });
    await row.getByText('Signed in').waitFor();
    await shot(dev, 'oauth-signed-in');
    await row.getByRole('button', { name: 'Sign it out' }).click();
    await dev.getByRole('dialog', { name: 'Sign Planning board out?' }).getByRole('button', { name: 'Sign it out' }).click();
    await row.getByText('Signed out').waitFor();
    const after = await fetch(`${origin}/api/v1/background-jobs`, { headers: { authorization: `Bearer ${issued.body.access_token}` } });
    assert.equal(after.status, 401);
    assert.deepEqual(problems, []);
  });

  test('a device\'s code, typed on the device page and allowed, signs the Silo CLI in', async () => {
    const started = await fetch(`${origin}/api/v1/oauth/device_authorization`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'client_id=silo-cli&scope=workspace%3Aread',
    });
    const device = await started.json() as { device_code: string; user_code: string; verification_uri_complete: string; interval: number };
    await dev.goto(device.verification_uri_complete);
    assert.equal(await dev.getByLabel('Code').inputValue(), device.user_code);
    await dev.getByRole('button', { name: 'Continue' }).click();
    await dev.getByRole('heading', { name: 'Allow Silo CLI to use Silo as you?' }).waitFor();
    await dev.getByText('Silo CLI is Silo\'s own tool.').waitFor();
    await shot(dev, 'oauth-device');
    await dev.getByRole('button', { name: 'Allow', exact: true }).click();
    await dev.getByRole('heading', { name: 'Done: go back to your device' }).waitFor();
    const issued = await token({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: device.device_code, client_id: 'silo-cli' });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.deepEqual(problems, []);
  });

  test('signed out, a tool\'s link goes through sign-in and comes back; an unknown tool\'s link is explained', async () => {
    const fresh = await open(browser, problems);
    const { challenge } = pkce();
    await fresh.goto(authoriseUrl('silo-cli', challenge));
    await fresh.waitForURL(/\/sign-in\//);
    await signIn(fresh, 'dev@acme.example');
    await fresh.getByRole('heading', { name: 'Allow Silo CLI to use Silo as you?' }).waitFor();
    assert.match(fresh.url(), /\/oauth\/authorize\/\?client_id=silo-cli/);

    await fresh.goto(authoriseUrl('00000000-0000-7000-8000-000000000000', challenge));
    await fresh.getByRole('heading', { name: 'This sign-in cannot go on' }).waitFor();
    await fresh.getByText('Silo does not know the application this sign-in link names').waitFor();
    await shot(fresh, 'oauth-unknown');
    await fresh.close();
    assert.deepEqual(problems, []);
  });
});
