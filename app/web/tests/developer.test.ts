// Developer Mode, DM1 in a browser (ENG-722): a member has no Developer page until an admin gives them the Developer role
// from Members; then, in the Developer area's Credentials and tools, they make a credential choosing what it may do, see its secret once
// with how to use it, and that secret works from code as them; rotating gives a new secret and stops the old; revoking
// stops it. Settings › Developer Mode (ENG-725): an admin sets limits, lifetimes, rotation and addresses and turns a kind
// of tool off; the Developer page then holds new credentials to them, and a credential's owner narrows where it is used.
// Developer › Usage (ENG-726): a credential's calls, failures and credits, from real requests and a real charge.
// Webhooks (ENG-727): from Developer, a webhook added with the events chosen, its secret shown once; a test is delivered
// signed with it, one the endpoint refuses says so, and each attempt is shown.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { Browser, Page } from 'playwright-core';
import { createDeveloperCredential } from '../../server/src/contracts/auth/developerCredential.contract.ts';
import { charge } from '../../server/src/contracts/metering/charge.contract.ts';
import type { EgressRequest, EgressResult } from '../../server/src/infra/egress.infra.ts';
import { createActionsService } from '../../server/src/routes/actions/index.route.ts';
import { createAskService } from '../../server/src/routes/ask/index.route.ts';
import { createNotifyService } from '../../server/src/routes/notify/index.route.ts';
import { createMeteringService } from '../../server/src/routes/metering/index.route.ts';
import { createGatewayService } from '../../server/src/routes/gateway/index.route.ts';
import { createSiloesCaptureService } from '../../server/src/routes/siloes-capture/index.route.ts';
import { createWorkspaceService } from '../../server/src/routes/workspace/index.route.ts';
import { unavailableEngine } from '../../server/src/services/workspace/queryEngine.service.ts';
import { createConnectCell, type ConnectCell, type Signed } from '../../server/tests/services/connect.helper.ts';
import { uuidv7 } from '../../server/tests/db/harness.helper.ts';
import { LOCAL } from '../../server/tests/infra/services.helper.ts';
import { readTar } from '../../server/src/utils/tar.util.ts';
import { CODE_EXAMPLES } from '../src/help/codeExamples.help.ts';
import { buildExport, gatewayAt, launch, open, shot, signIn, skip } from './browser.helper.ts';

const CLI_STAND_IN = Buffer.from('a stand-in for the CLI built for macOS on Apple silicon');

let cell: ConnectCell;
let browser: Browser;
let origin: string;
let admin: Page;
let dev: Page;
let developer: Signed;
const problems: string[] = [];
// The webhook endpoint (ENG-727): what Silo would send, and what it answers.
const posted: EgressRequest[] = [];
const answers: number[] = [];
const egress = {
  async send(request: EgressRequest): Promise<EgressResult> {
    posted.push(request);
    return { status: answers.shift() ?? 200, headers: {}, setCookies: [], body: Buffer.alloc(0) };
  },
};

async function exchange(clientId: string, clientSecret: string): Promise<{ status: number; token?: string }> {
  const res = await fetch(`${origin}/api/v1/developer/sessions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ organisationId: cell.org, clientId, clientSecret }),
  });
  const body = await res.json() as { accessToken?: string };
  return { status: res.status, ...(body.accessToken === undefined ? {} : { token: body.accessToken }) };
}

const SERVER = path.resolve(import.meta.dirname, '../../server');

interface Ran { code: number | null; out: string; err: string }

/** A command run to its end, never synchronously: the cell answering it runs in this process. */
function runCommand(command: string, args: string[], cwd: string, env: Record<string, string> = {}): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
    child.stderr.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

const runNode = (args: string[], env: Record<string, string>): Promise<Ran> => runCommand(process.execPath, args, path.dirname(args[0]!), env);

/** One of the SDKs this Silo serves, unpacked into a folder of its own: the folder its files are in. */
async function unpack(language: string): Promise<string> {
  const res = await fetch(`${origin}/api/v1/sdks/${language}`);
  assert.equal(res.status, 200);
  const files = readTar(gunzipSync(Buffer.from(await res.arrayBuffer())));
  const into = mkdtempSync(path.join(os.tmpdir(), `silo-${language}-`));
  for (const f of files) {
    mkdirSync(path.dirname(path.join(into, f.path)), { recursive: true });
    writeFileSync(path.join(into, f.path), f.body);
  }
  return path.join(into, files[0]!.path.split('/')[0]!);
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
    // Charges from code, for Developer usage's credits (ENG-726).
    await cell.start(createMeteringService(), 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl });
    // Webhooks (ENG-727): actions keeps them, notify sends them to a fake endpoint.
    await cell.start(createNotifyService({ egress, sweep: false }), 'notify', 'test_app',
      { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://app.test/' });
    await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
    // One build of the CLI for the page to offer (ENG-729): a stand-in for what npm run cli:build makes.
    const cliRoot = mkdtempSync(path.join(os.tmpdir(), 'silo-cli-dist-'));
    writeFileSync(path.join(cliRoot, 'silo-darwin-arm64'), CLI_STAND_IN);
    writeFileSync(path.join(cliRoot, 'version.txt'), '1.0.0\n');
    await cell.start(createGatewayService(), 'gateway', 'test_app', { ...gateway.env, GATEWAY_CLI_ROOT: cliRoot });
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

  test('without the Developer role a member has no Developer area; an admin gives it from Members, and it appears in the sidebar (D-45 a)', async () => {
    await dev.getByRole('button', { name: /^Your account/ }).waitFor();
    const menu = await accountMenu(dev);
    assert.ok(menu.includes('Profile') && !menu.includes('Developer'), menu.join(', '));
    const sidebar = dev.getByRole('navigation', { name: 'Main' });
    // Once the member's permissions are known, the sidebar has no Developer area.
    await Promise.all([dev.waitForResponse((r) => r.url().includes('/api/v1/session/permissions') && r.ok()), dev.reload()]);
    await sidebar.getByRole('link', { name: 'Home', exact: true }).waitFor();
    assert.equal(await sidebar.getByRole('link', { name: 'Developer', exact: true }).count(), 0, 'no Developer area without the role');

    await admin.goto(`${origin}/settings/people/?member=${developer.membershipId}`);
    const grant = admin.getByRole('form', { name: 'Grant a role' });
    await grant.getByRole('combobox', { name: 'Grant' }).selectOption({ label: 'Developer' });
    await grant.getByRole('combobox', { name: 'Where' }).selectOption({ label: 'platform' });
    await grant.getByRole('button', { name: 'Grant' }).click();
    await admin.getByRole('table', { name: 'Their roles' }).getByRole('row').filter({ hasText: 'Developer' }).waitFor();

    await dev.reload();
    await sidebar.getByRole('link', { name: 'Developer', exact: true }).click();
    await dev.waitForURL(/\/developer\/start\//);
    await dev.getByRole('list', { name: 'Getting started with Developer Mode' }).waitFor();
    const tabs = dev.getByRole('navigation', { name: 'Developer sections' });
    assert.deepEqual((await tabs.getByRole('link').allInnerTexts()).map((t) => t.trim()),
      ['Getting started', 'Credentials and tools', 'Usage', 'Webhooks', 'API explorer', 'Code examples', 'Docs']);
    await tabs.getByRole('link', { name: 'Credentials and tools' }).click();
    await dev.waitForURL(/\/developer\/credentials\//);
    await dev.getByText('Next: make your first credential').waitFor();
    // The old address in Account, from a bookmark or a guide, opens the page where it is now.
    await dev.goto(`${origin}/account/developer-usage/?subject=x`);
    await dev.waitForURL(/\/developer\/usage\/\?subject=x/);
    await dev.goto(`${origin}/account/developer/`);
    await dev.waitForURL(/\/developer\/credentials\//);
    await dev.getByText('Next: make your first credential').waitFor();
    assert.deepEqual(problems, []);
  });

  test('a credential made with what it may do, its secret shown once, works from code as the person', async () => {
    await dev.getByRole('button', { name: 'Make a credential' }).first().click();
    const dialog = dev.getByRole('dialog', { name: 'Make a credential' });
    await dialog.getByLabel('Name').fill('Nightly export');
    // The first credential asks for the terms (ENG-731): it cannot be made until they are accepted.
    const terms = dialog.getByRole('group', { name: 'Developer Mode\'s terms' });
    await terms.getByText('for your organisation\'s own internal use', { exact: false }).waitFor();
    await terms.getByText('white-labelling', { exact: false }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Make it' }).isDisabled(), true, 'not until the terms are accepted');
    await terms.getByLabel('I accept Developer Mode\'s terms').check();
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

  test('the page points to the API\'s specification, its error codes, its SDKs and its CLI, each made from the routes served (ENG-724, ENG-728, ENG-729)', async () => {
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

    // The SDKs, made by this Silo from the same specification (ENG-728).
    const sdks = dev.locator('section').filter({ has: dev.getByRole('heading', { name: 'SDKs' }) });
    for (const [name, language] of [['TypeScript and JavaScript', 'typescript'], ['Python', 'python'], ['Go', 'go'], ['Rust', 'rust']] as const) {
      assert.equal(await sdks.getByRole('link', { name }).getAttribute('href'), `/api/v1/sdks/${language}`);
    }
    const download = await dev.evaluate(async () => {
      const res = await fetch('/api/v1/sdks/python');
      return { status: res.status, type: res.headers.get('content-type'), name: res.headers.get('content-disposition'), size: (await res.arrayBuffer()).byteLength };
    });
    assert.deepEqual([download.status, download.type], [200, 'application/gzip']);
    assert.match(download.name ?? '', /filename="silo-sdk-python-1\.0\.0\.tar\.gz"/);
    assert.ok(download.size > 10_000, `an archive of ${download.size} bytes`);
    await sdks.scrollIntoViewIfNeeded();
    await shot(dev, 'developer-sdks');

    // The CLI: the builds this Silo has, each with its SHA-256, then how to sign in to this Silo (ENG-729).
    const cli = dev.locator('section').filter({ has: dev.getByRole('heading', { name: 'Silo CLI' }) });
    const mac = cli.getByRole('link', { name: 'macOS (Apple silicon)' });
    await mac.waitFor();
    assert.equal(await mac.getAttribute('href'), '/api/v1/cli/darwin-arm64');
    assert.equal(await cli.getByRole('link', { name: 'Windows (x86-64)' }).count(), 0, 'only what was built is offered');
    const sha = createHash('sha256').update(CLI_STAND_IN).digest('hex');
    await cli.getByText(sha.slice(0, 16)).waitFor();
    await cli.getByText(`silo login ${origin}`).waitFor();
    const fetched = await dev.evaluate(async () => {
      const res = await fetch('/api/v1/cli/darwin-arm64');
      return { status: res.status, name: res.headers.get('content-disposition'), sha: res.headers.get('x-content-sha256'), body: await res.text(), other: (await fetch('/api/v1/cli/windows-amd64')).status };
    });
    assert.deepEqual([fetched.status, fetched.name, fetched.sha, fetched.body, fetched.other], [200, 'attachment; filename="silo"', sha, CLI_STAND_IN.toString(), 404]);
    await cli.scrollIntoViewIfNeeded();
    await shot(dev, 'developer-cli');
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

  test('an admin sets Developer Mode\'s controls in Settings; new credentials are held to them, and an owner narrows where one is used (ENG-725)', async () => {
    await admin.goto(`${origin}/settings/developer-mode/`);
    await admin.getByRole('heading', { name: 'Developer Mode', level: 1 }).waitFor();
    await admin.getByText('Silo\'s defaults: no limits of your own').waitFor();
    const limits = admin.locator('section').filter({ has: admin.getByRole('heading', { name: 'Requests per minute' }) });
    await limits.getByLabel('Each credential or tool').fill('100');
    // Simulations have their own budget beside tokens (D-29, ENG-734).
    await admin.getByLabel('Each person, simulations').fill('40');
    await admin.getByLabel('Each credential or tool, simulations').fill('10');
    await admin.getByText('the owner of the credential or tool, are told at 80% and at 100%', { exact: false }).waitFor();
    await admin.getByLabel('Longest a credential lasts, days').fill('30');
    // Background work from code has its own time limit, whatever its token (ENG-732).
    assert.equal(await admin.getByLabel('Longest background work from code runs, minutes').inputValue(), '360');
    await admin.getByLabel('Longest background work from code runs, minutes').fill('120');
    await admin.getByLabel('Require credentials\' secrets to be rotated').check();
    await admin.getByLabel('Rotate at least every, days').fill('7');
    await admin.getByLabel('Allowed addresses').fill('127.0.0.0/8\n::1');
    const kinds = admin.getByRole('table', { name: 'Kinds of credential' });
    await kinds.getByRole('row').filter({ hasText: 'Tools that registered themselves' }).getByRole('button', { name: 'Change' }).click();
    const picker = admin.getByRole('dialog', { name: /tools that registered themselves may be given/ });
    await picker.getByRole('button', { name: 'Clear' }).click();
    await picker.getByRole('button', { name: 'Use these' }).click();
    await kinds.getByRole('row').filter({ hasText: 'Tools that registered themselves' }).getByText('Turned off').waitFor();
    await shot(admin, 'developer-mode-settings');
    await admin.getByRole('button', { name: 'Save changes' }).click();
    await admin.getByText('Saved: it applies from the next request').waitFor();
    await admin.getByText(/^Last changed by/).waitFor();
    const policy = await admin.evaluate(async () => (await (await fetch('/api/v1/developer/policy')).json()) as {
      policy: { requestsPerMinute: { credential: number }; lifetime: { maxCredentialDays: number; rotationDays: number }; ipAllow: string[]; scopes: { registered: string[] };
        budget: { personSimulations: number | null; credentialSimulations: number | null; personTokens: number | null } };
    });
    assert.deepEqual([policy.policy.requestsPerMinute.credential, policy.policy.lifetime.maxCredentialDays, policy.policy.lifetime.rotationDays,
      policy.policy.ipAllow, policy.policy.scopes.registered], [100, 30, 7, ['127.0.0.0/8', '::1/128'], []]);
    assert.deepEqual([policy.policy.budget.personSimulations, policy.policy.budget.credentialSimulations, policy.policy.budget.personTokens], [40, 10, null]);
    assert.equal((policy.policy.lifetime as { maxJobMinutes?: number }).maxJobMinutes, 120);

    // Credentials and tools holds a new credential to the organisation's longest lifetime, and says when it must be rotated.
    await dev.goto(`${origin}/developer/credentials/`);
    await dev.getByRole('button', { name: 'Make a credential' }).first().click();
    const making = dev.getByRole('dialog', { name: 'Make a credential' });
    await making.getByText('your organisation allows at most 30 days', { exact: false }).waitFor();
    await making.getByLabel('Name').fill('Office script');
    assert.equal(await making.getByRole('group', { name: 'Developer Mode\'s terms' }).count(), 0, 'accepted once, never asked again');
    await making.getByRole('button', { name: 'Make it' }).click();
    await dev.getByRole('dialog', { name: 'Office script: its secret' }).getByRole('button', { name: 'Done' }).click();
    const row = dev.getByRole('table', { name: 'Your credentials' }).getByRole('row').filter({ hasText: 'Office script' });
    await row.getByText('Anywhere allowed').waitFor();
    await dev.getByRole('columnheader', { name: 'Rotate by' }).waitFor();

    await row.getByRole('button', { name: 'Office script actions' }).click();
    await dev.getByRole('menuitem', { name: 'Where it may be used from' }).click();
    const where = dev.getByRole('dialog', { name: 'Where Office script may be used from' });
    await where.getByLabel('Addresses').fill('10.1.2.3/8');
    await where.getByRole('button', { name: 'Save' }).click();
    await row.getByText('1 address range').waitFor();
    await shot(dev, 'developer-addresses');
    const listed = await dev.evaluate(async () => (await (await fetch('/api/v1/developer/credentials')).json()) as { credentials: { name: string; ipAllow: string[]; rotationDueAt: string | null }[] });
    const office = listed.credentials.find((c) => c.name === 'Office script')!;
    assert.deepEqual(office.ipAllow, ['10.0.0.0/8'], 'kept as its network');
    assert.ok(office.rotationDueAt !== null && Date.parse(office.rotationDueAt) > Date.now() + 6 * 86_400_000, 'its rotation is due in a week');
    assert.deepEqual(problems, []);
  });
  test('Developer usage shows a credential\'s calls, errors and credits from real requests (ENG-726)', async () => {
    await dev.goto(`${origin}/developer/credentials/`);
    await dev.getByRole('navigation', { name: 'Developer sections' }).getByRole('link', { name: 'Usage', exact: true }).waitFor();
    await dev.getByRole('button', { name: 'Make a credential' }).first().click();
    const making = dev.getByRole('dialog', { name: 'Make a credential' });
    await making.getByLabel('Name').fill('Usage report');
    await making.getByRole('button', { name: 'Make it' }).click();
    const shown = dev.getByRole('dialog', { name: 'Usage report: its secret' });
    const secret = (await shown.getByTestId('developer-secret').innerText()).trim();
    await shown.getByRole('button', { name: 'Done' }).click();
    const listed = await dev.evaluate(async () => (await (await fetch('/api/v1/developer/credentials')).json()) as { credentials: { id: string; name: string }[] });
    const id = listed.credentials.find((c) => c.name === 'Usage report')!.id;
    const issued = await exchange(id, secret);
    assert.equal(issued.status, 201);

    // Two answered and one refused: a credential never makes another.
    const as = { authorization: `Bearer ${issued.token}` };
    for (let i = 0; i < 2; i += 1) assert.equal((await fetch(`${origin}/api/v1/background-jobs`, { headers: as })).status, 200);
    const refused = await fetch(`${origin}/api/v1/developer/credentials`, {
      method: 'POST', headers: { ...as, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', scopes: ['model:read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() }),
    });
    assert.equal(refused.status, 403);
    let rows: { correlation_id: string; status: number }[] = [];
    for (const deadline = Date.now() + 10_000; Date.now() < deadline && rows.length < 3;) {
      rows = (await cell.migrate.query('select correlation_id, status from iam.developer_requests where credential_id = $1 order by occurred_at, id', [id])).rows;
      if (rows.length < 3) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(rows.length, 3);

    // A charge in the credential's session, made by the first request.
    await cell.migrate.query(
      `insert into billing.token_balances (id, organisation_id, membership_id, purchased_remaining, simulations_purchased_remaining) values ($1, $2, $3, 100000, 10)
       on conflict (organisation_id, membership_id) do update set purchased_remaining = 100000, simulations_purchased_remaining = 10`,
      [uuidv7(), cell.org, developer.membershipId]);
    const session = (await cell.migrate.query('select id from iam.sessions where developer_credential_id = $1 order by issued_at desc limit 1', [id])).rows[0].id as string;
    const inSession = () => ({ request: { organisationId: cell.org, membershipId: developer.membershipId, sessionId: session }, idempotencyKey: uuidv7() });
    const done = await cell.client('compile').call(charge, { body: { operation: 'compile', correlationId: rows[0]!.correlation_id } }, inSession());
    assert.equal(done.charged, true);
    // And a simulation, a run of a scenario, shown beside the tokens (ENG-734).
    const [scenario, run] = [uuidv7(), uuidv7()];
    await cell.migrate.query(
      `insert into simulation.scenarios (id, organisation_id, owner_membership_id, name, kind, mode, bounds, graph_version)
       values ($1, $2, $3, 'From code', 'branch', 'deterministic', '{}', 1)`, [scenario, cell.org, developer.membershipId]);
    await cell.migrate.query(
      `insert into simulation.simulation_runs (id, organisation_id, scenario_id, run_by_membership_id, mode, graph_version, started_at)
       values ($1, $2, $3, $4, 'deterministic', 1, now())`, [run, cell.org, scenario, developer.membershipId]);
    const simulated = await cell.client('compile').call(charge, {
      body: { operation: 'simulation', correlationId: rows[1]!.correlation_id, simulationRunId: run },
    }, inSession());
    assert.equal(simulated.charged, true);
    const tokens = Number((await cell.migrate.query(
      `select sum(weight)::int as n from billing.token_transactions where developer_credential_id = $1 and pool = 'tokens'`, [id])).rows[0].n);
    assert.ok(tokens > 0);

    // From the credential's own menu to its usage.
    await dev.reload();
    const row = dev.getByRole('table', { name: 'Your credentials' }).getByRole('row').filter({ hasText: 'Usage report' });
    await row.getByRole('button', { name: 'Usage report actions' }).click();
    await dev.getByRole('menuitem', { name: 'See its requests' }).click();
    await dev.waitForURL(new RegExp(`/developer/usage/\\?subject=c(:|%3A)${id}`));
    await dev.getByRole('heading', { name: 'Developer usage', level: 1 }).waitFor();
    const figures = dev.locator('div').filter({ has: dev.getByText('Requests', { exact: true }) }).first();
    await figures.waitFor();
    const subjects = dev.getByRole('table', { name: 'Credentials and tools' });
    const mine = subjects.getByRole('row').filter({ hasText: 'Usage report' });
    await mine.getByText('3', { exact: true }).waitFor();
    await mine.getByText('1 (33%)').waitFor();
    await mine.getByText(`${tokens} token${tokens === 1 ? '' : 's'} · 1 simulation`).waitFor();
    await figures.getByText('and 1 simulation').waitFor();
    const errors = dev.getByRole('table', { name: 'Errors seen most' });
    await errors.getByText('developer.browser_only').waitFor();
    const history = dev.getByRole('table', { name: 'Requests' });
    await history.getByRole('row').filter({ hasText: 'developer.browser_only' }).waitFor();
    assert.equal(await history.getByRole('row').filter({ hasText: 'Usage report' }).count(), 3);
    // The charged request says what it was charged.
    await history.getByRole('row').filter({ hasText: rows[0]!.correlation_id.slice(0, 8) }).getByText(`${tokens} token${tokens === 1 ? '' : 's'}`).waitFor();
    await dev.getByRole('columnheader', { name: 'Client' }).waitFor();
    await shot(dev, 'developer-usage');

    // Only the failures.
    await dev.getByLabel('Outcome').selectOption('failed');
    await dev.waitForURL(/outcome=failed/);
    await history.getByRole('row').filter({ hasText: 'Usage report' }).first().waitFor();
    await dev.waitForFunction(() => document.querySelectorAll('table[aria-label="Requests"] tbody tr').length === 1);

    // An admin who manages Developer Mode sees everyone's; the member does not get the choice.
    assert.equal(await dev.getByLabel('Whose').count(), 0);
    await admin.goto(`${origin}/developer/usage/?whose=everyone`);
    await admin.getByRole('table', { name: 'Credentials and tools' }).getByRole('row').filter({ hasText: 'Usage report' }).waitFor();
    await admin.getByRole('columnheader', { name: 'Person' }).first().waitFor();
    assert.deepEqual(problems, []);
  });

  test('a webhook added from Developer, its secret shown once; a test is delivered signed, a refused one says so, each attempt shown (ENG-727)', async () => {
    await dev.goto(`${origin}/developer/start/`);
    await dev.getByRole('navigation', { name: 'Developer sections' }).getByRole('link', { name: 'Webhooks' }).click();
    await dev.waitForURL(`${origin}/developer/webhooks/`);
    await dev.getByRole('region', { name: 'No webhook yet' }).getByRole('button', { name: 'Add a webhook' }).click();
    const dialog = dev.getByRole('dialog', { name: 'Add a webhook' });
    await dialog.getByLabel('Name').fill('Change feed');
    await dialog.getByLabel('Destination address (https)').fill('https://hooks.example.test/silo');
    assert.equal(await dialog.getByLabel('An Action ran').isChecked(), true, 'an Action running is chosen to start with');
    await dialog.getByLabel('A change was approved').check();
    await shot(dev, 'webhook-add');
    await dialog.getByRole('button', { name: 'Add the webhook' }).click();
    const shown = dev.getByRole('dialog', { name: 'Change feed: its signing secret' });
    const secret = (await shown.getByTestId('webhook-secret').innerText()).trim();
    assert.ok(secret.length >= 40);
    await shown.getByText('timingSafeEqual', { exact: false }).waitFor();
    await shown.getByRole('button', { name: 'Done' }).click();

    const row = dev.getByRole('table', { name: 'Webhooks' }).getByRole('row').filter({ hasText: 'Change feed' });
    await row.waitFor();
    assert.match(await row.innerText(), /Active/);
    assert.match(await row.innerText(), /An Action ran, A change was approved/);
    assert.match(await row.innerText(), /None yet/);

    await row.getByRole('button', { name: 'Change feed actions' }).click();
    await dev.getByRole('menuitem', { name: 'Send a test' }).click();
    await dev.getByText('Test delivered: Change feed answered 200').waitFor();
    const ping = posted.at(-1)!;
    assert.equal(ping.url.toString(), 'https://hooks.example.test/silo');
    const signature = `v1=${createHmac('sha256', secret).update(`${ping.headers['silo-timestamp']}.${String(ping.body)}`).digest('hex')}`;
    assert.equal(ping.headers['silo-signature'], signature, 'the receiver checks it with the secret it was shown');
    const log = dev.getByRole('table', { name: 'Deliveries' });
    await log.getByRole('row').filter({ hasText: 'Test ping' }).filter({ hasText: 'Delivered' }).waitFor();

    answers.push(500);
    await row.getByRole('button', { name: 'Change feed actions' }).click();
    await dev.getByRole('menuitem', { name: 'Send a test' }).click();
    await dev.getByText('Test failed: Change feed answered 500').waitFor();
    const refused = log.getByRole('row').filter({ hasText: 'Gave up' });
    await refused.getByText('Answered 500').waitFor();
    await log.scrollIntoViewIfNeeded();
    await shot(dev, 'webhook-deliveries');
    await refused.getByRole('button', { name: 'Details' }).click();
    const details = dev.getByRole('dialog', { name: 'ping to Change feed' });
    await details.getByRole('table', { name: 'Attempts' }).getByRole('row').filter({ hasText: 'Failed' }).filter({ hasText: '500' }).waitFor();
    await details.getByText('"type": "ping"', { exact: false }).waitFor();
    await details.getByRole('button', { name: 'Done' }).click();
    assert.deepEqual(problems, []);
  });

  test('the API explorer: an operation found by what it does, tried as the person, its code copied and run as it is (ENG-730)', async () => {
    await dev.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await dev.goto(`${origin}/developer/credentials/`);
    await dev.getByRole('link', { name: 'API explorer' }).first().click();
    await dev.waitForURL(`${origin}/developer/api-explorer/`);
    await dev.getByRole('searchbox', { name: 'Find an operation' }).fill('webhook events');
    const ops = dev.getByRole('navigation', { name: 'Operations' });
    await ops.getByRole('button', { name: /listWebhookEvents/ }).click();
    await dev.getByRole('heading', { name: 'listWebhookEvents' }).waitFor();
    await dev.getByText('Reads only').waitFor();
    await dev.getByRole('button', { name: 'Send', exact: true }).click();
    await dev.getByLabel('Answer').getByText('"action.executed"', { exact: false }).waitFor();
    await shot(dev, 'api-explorer');

    // The code for it, copied.
    await dev.getByRole('tab', { name: 'TypeScript' }).click();
    const shownCode = await dev.getByLabel('TypeScript code').innerText();
    await dev.getByRole('button', { name: 'Copy the code' }).click();
    const copied = await dev.evaluate(() => navigator.clipboard.readText());
    assert.equal(copied.trim(), shownCode.trim(), 'what is copied is what is shown');

    // Run as it is, beside the TypeScript SDK this Silo serves, with a credential of the person's.
    const made = await cell.client('gateway').call(createDeveloperCredential, {
      body: { acceptTerms: true, name: 'Explorer code', scopes: ['actions:read'] as never, expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    }, cell.as(developer));
    const sdk = await unpack('typescript');
    writeFileSync(path.join(sdk, 'example.ts'), copied);
    const ran = await runNode([path.join(sdk, 'example.ts')], { SILO_CLIENT_ID: made.credential.id, SILO_CLIENT_SECRET: made.secret });
    assert.equal(ran.code, 0, ran.err);
    assert.ok((JSON.parse(ran.out) as { events: unknown[] }).events.length >= 7, ran.out);

    // A call that changes something asks first.
    await dev.getByRole('searchbox', { name: 'Find an operation' }).fill('revoke developer credential');
    await ops.getByRole('button', { name: /revokeDeveloperCredential/ }).click();
    await dev.getByText('Changes things', { exact: true }).waitFor();
    await dev.getByRole('textbox', { name: 'credentialId' }).fill(made.credential.id);
    await dev.getByRole('button', { name: 'Send', exact: true }).click();
    const ask = dev.getByRole('dialog', { name: 'Send revokeDeveloperCredential?' });
    await ask.getByText('recorded as yours', { exact: false }).waitFor();
    await ask.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(problems, []);
  });

  test('the code examples: each task in each language, every one of them compiling against what this Silo serves (ENG-730)', async () => {
    await dev.goto(`${origin}/developer/code-examples/`);
    for (const example of CODE_EXAMPLES) await dev.getByRole('heading', { name: example.title }).waitFor();
    await dev.getByRole('tab', { name: 'Python' }).click();
    await dev.getByLabel(`${CODE_EXAMPLES[0]!.title}: Python`).getByText('run_named_plan', { exact: false }).waitFor();
    await shot(dev, 'code-examples');

    // TypeScript: strict tsc against silo.ts.
    const ts = await unpack('typescript');
    for (const e of CODE_EXAMPLES) writeFileSync(path.join(ts, `example_${e.id}.ts`), `${e.code.typescript}\nexport {};\n`);
    writeFileSync(path.join(ts, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2022', lib: ['ES2022', 'DOM'], module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, allowImportingTsExtensions: true,
        noUncheckedIndexedAccess: true, skipLibCheck: true, typeRoots: [path.join(SERVER, 'node_modules/@types')], types: ['node'],
      },
      include: ['*.ts'],
    }));
    const checked = await runNode([path.join(SERVER, 'node_modules/typescript/bin/tsc'), '-p', ts], {});
    assert.equal(checked.code, 0, checked.out + checked.err);
    // Python: compiled beside the silo package.
    if (spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0) {
      const py = await unpack('python');
      for (const e of CODE_EXAMPLES) writeFileSync(path.join(py, `example_${e.id}.py`), e.code.python);
      const compiled = await runCommand('python3', ['-I', '-m', 'py_compile', ...CODE_EXAMPLES.map((e) => path.join(py, `example_${e.id}.py`))], py);
      assert.equal(compiled.code, 0, compiled.err);
    }
    // Go: vetted in a module of its own, on the Go SDK.
    if (spawnSync('go', ['version'], { stdio: 'ignore' }).status === 0) {
      const go = await unpack('go');
      const module = mkdtempSync(path.join(os.tmpdir(), 'silo-go-examples-'));
      writeFileSync(path.join(module, 'go.mod'), `module examples\n\ngo 1.23\n\nrequire silohq.io/sdk/silo v0.0.0\n\nreplace silohq.io/sdk/silo => ${go}\n`);
      for (const e of CODE_EXAMPLES) {
        mkdirSync(path.join(module, e.id));
        writeFileSync(path.join(module, e.id, 'main.go'), e.code.go);
      }
      const vetted = await runCommand('go', ['vet', './...'], module, { GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' });
      assert.equal(vetted.code, 0, vetted.err);
    }
    assert.deepEqual(problems, []);
  });

  test('Getting started marks the next step: a credential, then a first call from code (ENG-730)', async () => {
    await dev.goto(`${origin}/developer/`);
    await dev.waitForURL(`${origin}/developer/start/`);
    const steps = dev.getByRole('list', { name: 'Getting started with Developer Mode' });
    await steps.waitFor();
    // Earlier tests made a credential and called Silo with it: both done, and nothing required is left.
    await steps.getByRole('listitem').filter({ hasText: 'Make a credential' }).filter({ hasText: 'Done' }).waitFor();
    await steps.getByRole('listitem').filter({ hasText: 'Make your first call from code' }).filter({ hasText: 'Done' }).waitFor();
    await dev.getByText('Every step is done.').waitFor();
    await shot(dev, 'developer-getting-started');
    assert.deepEqual(problems, []);
  });

  test('Developer docs: the guides beside their list, each code block copied as shown, and every error code found by a word (ENG-731)', async () => {
    await dev.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await dev.goto(`${origin}/developer/start/`);
    await dev.getByRole('link', { name: 'Docs', exact: true }).click();
    await dev.waitForURL(`${origin}/developer/docs/`);
    await dev.getByRole('heading', { name: 'Getting started', level: 2 }).waitFor();
    const guides = dev.getByRole('navigation', { name: 'Guides' });
    await guides.getByRole('button', { name: 'The CLI' }).click();
    await dev.waitForURL(`${origin}/developer/docs/?guide=cli`);
    await dev.getByRole('heading', { name: 'The CLI', level: 2 }).waitFor();
    const block = dev.getByRole('article').locator('pre').filter({ hasText: 'silo whoami --output json' });
    const shown = await block.innerText();
    await block.locator('..').getByRole('button', { name: 'Copy code' }).click();
    assert.equal((await dev.evaluate(() => navigator.clipboard.readText())).trim(), shown.trim(), 'what is copied is what is shown');
    await shot(dev, 'developer-docs');
    await dev.getByRole('button', { name: 'Next: Error codes' }).click();
    await dev.getByRole('heading', { name: 'Error codes', level: 2 }).waitFor();

    // Every error code this Silo can answer with, found by a word.
    await guides.getByRole('button', { name: 'Every error code' }).click();
    await dev.getByRole('searchbox', { name: 'Find an error code' }).fill('webhook.not_found');
    await dev.getByRole('row').filter({ hasText: 'webhook.not_found' }).getByText('not_found 404').waitFor();
    await shot(dev, 'developer-docs-error-codes');
    assert.deepEqual(problems, []);
  });
});
