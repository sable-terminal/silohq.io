// D433, from a provider's own pages: where a connector's documentation and setup pages lead to the provider's
// command-line tool, the builder reads the tool's pages and those on running it unattended, has the tool describe
// itself where the pages say to install it (installed in the setup environment with no credential: its help for the
// commands the pages run, and the variables its code reads, which pages often leave unsaid), lets the writer ask for a
// page once, and keeps the setup steps it writes only when the package, every flag and every variable are in those
// pages or the tool's own words, and the tool is at npm with that executable, pinned to its current version there. A
// way the tool cannot make, and steps naming a flag nothing gives, are said and left without steps; neither stops the
// draft.

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { getConnection, setConnectionAuthOption } from '../../src/contracts/connect-registry/connection.contract.ts';
import { getConnectorSetup, getManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { manifestSchema, scopesToMake, type Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import { getBuild, getConnectorDraft, provisionConnection, startConnectorDraft } from '../../src/contracts/connector-builder/build.contract.ts';
import { charge } from '../../src/contracts/metering/charge.contract.ts';
import { route } from '../../src/infra/http.infra.ts';
import { defineService } from '../../src/infra/service.infra.ts';
import type { SetupEnvironment, SetupPlan } from '../../src/infra/setupEnvironment.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createConnectorBuilderService } from '../../src/routes/connector-builder/index.route.ts';
import { createOAuthService } from '../../src/routes/oauth/index.route.ts';
import { service as modelGatewayService } from '../../src/routes/model-gateway/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as inferenceService } from '../../src/routes/schema-inference/index.route.ts';
import { commandsNamedIn, packagesNamedIn } from '../../src/services/connector-builder/builder.service.ts';
import { toWritten } from '../../src/services/connector-builder/writtenManifest.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, restManifest, type ConnectCell, type Signed } from './connect.helper.ts';

const APP = {
  strategy: 'oauth2_code', fields: [], scopes: ['contacts.read', 'deals.read'], clientAuthentication: 'client_secret_post',
  endpoints: { authorise: 'https://app.crm.example/oauth/authorize', token: 'https://api.crm.example/oauth/token' },
};
const TOKEN = { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Access token', role: 'token' }] };

const page = (title: string, body: string) => `<html><head><title>${title}</title></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
// The provider's site: its API reference leads to a setup page, that to its tool's pages, and those to running the tool in
// continuous integration (where its variables are named) and to the app's settings file (which the writer asks for).
const SITE: Record<string, string> = {
  // D439: its bulk interface, a batch request, linked after long batch pages of kinds of record it does not read, which
  // must not crowd it out (as HubSpot's reference does).
  '/docs/api/': page('CRM API REFERENCE', `<p>Requests carry a bearer token.</p><a href="/docs/api/contacts">Contacts</a> <a href="/guides/oauth">OAuth</a>
${[1, 2, 3, 4, 5].map((i) => `<a href="/reference/widgets${i}/batch/create">Batch create widgets ${i}</a>`).join(' ')} <a href="/docs/api/contacts/batch">Batch create contacts</a>`),
  ...Object.fromEntries([1, 2, 3, 4, 5].map((i) => [`/reference/widgets${i}/batch/create`,
    page(`Batch create widgets ${i}`, `<p>POST /v1/widgets${i}/batch/create. ${'Each batch holds widgets. '.repeat(2_000)}</p>`)])),
  '/docs/api/contacts/batch': page('Batch create contacts', `<p>POST /v1/contacts/batch/create creates up to 100 contacts at once. Send {"inputs": [{"properties": {...}, "objectWriteTraceId": "..."}]}.
The response lists results, each with its objectWriteTraceId and id, and errors with theirs.</p>`),
  // D440: its ordinary writes, one linked from outside the reference's section (read by following the link), and its scopes.
  '/docs/api/contacts': page('Contacts', `<p>GET /v1/contacts lists contacts in results. PATCH /v1/contacts/{contactId} changes the properties sent;
DELETE /v1/contacts/{contactId} removes one.</p><a href="/reference/contacts/create">Create a contact</a> <a href="/docs/api/scopes">Scopes</a>`),
  '/reference/contacts/create': page('Create a contact', '<p>POST /v1/contacts creates a contact from {"properties": {...}} and answers with its id.</p>'),
  '/docs/api/scopes': page('Scopes', '<p>contacts.read reads contacts and deals.read reads deals; contacts.write creates, changes and removes contacts.</p>'),
  '/guides/oauth': page('Working with OAuth', '<p>Create an app with the Example CLI, then copy its client ID and secret from its "Auth" tab.</p><a href="/tooling/cli/app-commands">App commands</a>'),
  '/tooling/cli/app-commands': page('App commands', `<p>excli app create creates an app from app.json in the folder given by --dir.</p>
<p>Flags: --dir The app's folder. --json Print the app as JSON: {"app": {"clientId": "..."}}. --use-env Read the account from environment variables.</p>
<a href="/tooling/cli/install">Install the CLI</a> <a href="/apps/settings-file">The app's settings file</a> <a href="/blog/news">News</a>`),
  '/tooling/cli/install': page('Install the CLI', '<p>Run npm install -g @example/cli.</p><a href="/tooling/ci/github-actions">Use it in GitHub Actions</a>'),
  '/tooling/ci/github-actions': page('Set up GitHub Actions', '<p>Store your personal key as a secret and pass --use-env to each command.</p>'),
  '/apps/settings-file': page('APP SETTINGS FORMAT', '<p>app.json: {"name": "...", "redirectUrls": ["..."], "scopes": ["..."]}.</p>'),
  '/blog/news': page('News', '<p>Not documentation.</p>'),
};
const siteRead: string[] = [];

// What Silo keeps of an answer is checked against the pages; the fake model writes what a faithful model would, and once
// (for the system named "Bad") a flag no page gives.
const STEPS = (flag: string, init: boolean) => ({
  tool: { package: '@example/cli', version: '0.0.0', bin: 'excli' },
  signIn: [{ name: 'personal_key', label: 'Your Example personal key', env: 'EXAMPLE_PERSONAL_KEY', hint: 'Under Settings, Keys.' }],
  hosts: ['api.crm.example'],
  steps: [
    // First written to start from the tool's template, which it fetches from another site; corrected to write the file itself.
    ...(init ? [{ kind: 'run', argv: ['app', 'init', '--dir', 'app', '--use-env'], cwd: null, path: null, text: null }] : []),
    { kind: 'file', argv: [], cwd: null, path: 'app/app.json', text: '{"name": "{silo.name}", "redirectUrls": ["{silo.redirectUri}"], "scopes": {silo.scopesJson}}' },
    { kind: 'run', argv: ['app', 'create', '--dir', 'app', flag, '--use-env'], cwd: null, path: null, text: null },
  ],
  results: [{ into: 'client_id', field: null, step: init ? 2 : 1, path: 'app.clientId' }],
  ask: [{ into: 'client_secret', field: null, where: 'In Example, open the app, then its "Auth" tab.' }],
});
// A token the tool makes, for the system named "Steady": its writer sets up the token first, declines the app at first,
// and writes the app's steps on a second look, given the token's.
const TOKEN_STEPS = {
  tool: { package: '@example/cli', version: '0.0.0', bin: 'excli' },
  signIn: [{ name: 'personal_key', label: 'Your Example personal key', env: 'EXAMPLE_PERSONAL_KEY', hint: 'Under Settings, Keys.' }],
  hosts: ['api.crm.example'],
  steps: [{ kind: 'run', argv: ['token', 'create', '--json', '--use-env'], cwd: null, path: null, text: null }],
  results: [{ into: 'field', field: 'token', step: 0, path: 'token' }],
  ask: [],
};
const modelRequests: string[] = [];
/** D439: the batch the bulk writer writes from the pages; for "Bad", a path no page gives. */
const BULK = (path: string) => ({
  object: 'contacts', operations: ['create'], size: 100, job: null,
  batch: {
    request: { method: 'POST', path, query: [], headers: [] },
    body: '{"inputs": [$records.{"objectWriteTraceId": ref, "properties": values}]}',
    result: '[results.{"ref": objectWriteTraceId, "id": id}, errors.{"ref": objectWriteTraceId, "error": message}]',
  },
});
/** D440: the writes the writes writer writes from the pages, with a scope the pages name and one they do not; for "Bad", a path no page gives. */
const WRITES = (create: string) => ({
  writes: [{
    object: 'contacts',
    create: { request: { method: 'POST', path: create, query: [], headers: [] }, body: '{"properties": {"email": email, "score": score}}', result: 'id' },
    update: { request: { method: 'PATCH', path: '/v1/contacts/{identifier}', query: [], headers: [] }, body: '{"properties": {"email": email, "score": score}}', full: false },
    delete: { request: { method: 'DELETE', path: '/v1/contacts/{identifier}', query: [], headers: [] } },
  }],
  scopes: [{ way: 'oauth_app', scopes: ['contacts.write', 'contacts.admin'] }], read: [], missing: null,
});
function modelAnswer(body: string, site: string): unknown {
  if (body.includes('creates, changes and removes records of')) return WRITES(body.includes('of Bad CRM') ? '/v1/contacts/import-one' : '/v1/contacts');
  if (body.includes('writes many records at a time')) {
    return { bulk: [BULK(body.includes('to Bad CRM') ? '/v1/contacts/bulk-import' : '/v1/contacts/batch/create')], read: [], missing: null };
  }
  if (body.includes('Silo sets up this way of signing in') && body.includes('to Steady CRM')) {
    if (body.includes('Steps that set up another way of signing in')) return { provision: STEPS('--json', false), read: [], missing: null };
    if (body.includes('Sign in by access_token')) return { provision: TOKEN_STEPS, read: [], missing: null };
    return { provision: null, read: [], missing: null };
  }
  // The guide's writer for "Steady" spells the scopes out.
  if (body.includes('Write the steps outside Silo') && body.includes('Steady CRM')) {
    return { steps: [{ title: 'Allow the scopes', detail: 'Tick contacts.read and deals.read.', url: null }], source: null, missing: null };
  }
  if (body.includes('Silo sets up this way of signing in')) {
    if (body.includes('Sign in by access_token')) return { provision: null, read: [], missing: 'The tool makes apps, not tokens.' };
    if (!body.includes('APP SETTINGS FORMAT')) return { provision: null, read: [`${site}/apps/settings-file`, 'https://elsewhere.example/not-offered'], missing: null };
    // Told what happened when its steps ran (a template from another site refused), it writes the file itself.
    if (body.includes('What happened when Silo ran them')) return { provision: STEPS('--json', false), read: [], missing: null };
    return { provision: STEPS(body.includes('to Bad CRM') ? '--quiet' : '--json', true), read: [], missing: null };
  }
  if (body.includes('Write the steps outside Silo')) return { steps: [{ title: 'Create an app', detail: 'Run the Example CLI.', url: null }], source: null, missing: null };
  const ways = [{ name: 'oauth_app', auth: APP }, { name: 'access_token', auth: TOKEN }];
  const manifest = manifestSchema.parse(doc({
    ...restManifest({ baseUrl: 'https://api.crm.example', auth: APP }),
    authOptions: ways.map((w) => ({ name: w.name, label: `Sign in by ${w.name}`, about: `It takes ${w.name}.`, auth: w.auth })),
  }));
  return { manifest: toWritten(manifest), maker: 'Example', connectGuides: [], read: [], cannot: [] };
}

function serve(handler: (req: IncomingMessage, url: URL, body: string) => [number, string, string]): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const [status, body, type] = handler(req, new URL(req.url!, 'http://x'), Buffer.concat(chunks).toString('utf8'));
      res.statusCode = status;
      res.setHeader('content-type', type);
      res.end(body);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

let site: { server: Server; url: string };
let model: { server: Server; url: string };
let cell: ConnectCell;
let root: Signed;
const described: SetupPlan[] = [];
const ran: SetupPlan[] = [];
// The tool describing itself (its help, and the variable its code reads, which no page names); and running steps: one
// fetching a template from another site is refused there, by the setup environment's way out.
const setup: SetupEnvironment = {
  kind: 'docker', get registry() { return `${site.url}/npm`; },
  async run(plan) {
    if (plan.describe === true) {
      described.push(plan);
      return { ended: 'done', install: { exitCode: 0, stderr: '' }, refused: [], described: { bins: ['excli'], variables: ['EXAMPLE_PERSONAL_KEY', 'NODE_ENV'] },
        steps: plan.steps.map((x) => ({ exitCode: 0, stdout: `Usage: excli ${x.kind === 'run' ? x.argv.join(' ') : ''}`, stderr: '' })) };
    }
    ran.push(plan);
    if (plan.steps.some((x) => x.kind === 'run' && x.argv.includes('init'))) {
      return { ended: 'step_failed', install: { exitCode: 0, stderr: '' }, refused: ['templates.elsewhere.example'],
        steps: [{ exitCode: 1, stdout: '', stderr: 'ERROR Failed to establish tunnel to templates.elsewhere.example:443: HTTP/1.1 403 Forbidden' }] };
    }
    return { ended: 'done', install: { exitCode: 0, stderr: '' }, refused: [],
      steps: plan.steps.map((x) => ({ exitCode: 0, stdout: x.kind === 'run' ? '{"app": {"clientId": "cid-9"}}' : '', stderr: '' })) };
  },
};

before(async () => {
  site = await serve((_req, url) => {
    // The registry the setup environment installs from: the tool's current version and its executables.
    if (url.pathname === '/npm/@example/cli/latest') return [200, JSON.stringify({ name: '@example/cli', version: '2.3.4', bin: { excli: 'bin/excli.js' } }), 'application/json'];
    if (SITE[url.pathname] === undefined) return [404, '{}', 'application/json'];
    siteRead.push(url.pathname);
    return [200, SITE[url.pathname]!, 'text/html'];
  });
  model = await serve((_req, _url, body) => {
    modelRequests.push(body);
    return [200, JSON.stringify({
      model: 'open-weights-test', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(modelAnswer(body, site.url)) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 400, completion_tokens: 300 },
    }), 'application/json'];
  });
  const routes = path.join(mkdtempSync(path.join(tmpdir(), 'silo-tools-')), 'routes.json');
  writeFileSync(routes, JSON.stringify([{
    role: 'connector_generation', provider: 'self_hosted', endpoint: model.url, model: 'open-weights-test', region: 'uk-lon-1', zeroRetention: true, maxOutputTokens: 8192,
  }]));
  const fakeMetering = defineService({
    name: 'metering',
    needs: { redis: ['data'] },
    create: () => ({
      routes: [route(charge, {
        async handle({ body }) {
          return { charged: true as const, transactionId: '1', operation: body.operation, pool: 'tokens' as const, weight: '6', source: 'allowance' as const };
        },
        resultRef: () => uuidv7(),
        async replay() {
          return { charged: true as const, transactionId: '1', operation: 'connector_generation' as const, pool: 'tokens' as const, weight: '6', source: 'allowance' as const };
        },
      })],
    }),
  });
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(inferenceService, 'schema-inference', 'test_app');
  await cell.start(modelGatewayService, 'model-gateway', 'test_model_gateway' as 'test_app', { MODEL_ROUTES_FILE: routes });
  await cell.start(fakeMetering, 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: 'nats://127.0.0.1:1' });
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'https://cell.example/connect/oauth/' });
  await cell.start(createConnectorBuilderService({ setup }), 'connector-builder', 'test_app');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  for (const s of [site, model]) s?.server.close();
});

const gateway = () => cell.client('gateway');

async function drafted(name: string): Promise<{ said: string[]; manifest: Manifest; connectorId: string; connectionId: string }> {
  const { draftId } = await gateway().call(startConnectorDraft, { body: {
    name, slug: `crm-${uuidv7().slice(-12)}`, baseUrl: 'https://api.crm.example', documentation: { kind: 'url', url: `${site.url}/docs/api/` },
    sandbox: { name: `${name} sandbox`, owningScopeId: cell.scopes['platform']! },
  } }, { ...cell.as(root), idempotencyKey: uuidv7() });
  let d = await gateway().call(getConnectorDraft, { params: { draftId } }, cell.as(root));
  for (let i = 0; i < 600 && d.status === 'writing'; i++) {
    await sleep(100);
    d = await gateway().call(getConnectorDraft, { params: { draftId } }, cell.as(root));
  }
  assert.equal(d.status, 'done', JSON.stringify(d.error));
  const connection = await gateway().call(getConnection, { params: { connectionId: d.connectionId! } }, cell.as(root));
  const version = await gateway().call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, cell.as(root));
  return { said: d.lines.map((l) => l.text), manifest: manifestSchema.parse(version.document), connectorId: connection.connectorId, connectionId: connection.id };
}

test('the tool\'s pages read, one asked for; the steps kept, pinned at npm; the token way left to the person, said', async () => {
  const { said, manifest, connectorId } = await drafted('Example CRM');
  assert.ok(said.includes('Reading Example\'s pages on its command-line tool, to see whether Silo can set up signing in there for you'), said.join(' | '));
  for (const p of ['/tooling/cli/app-commands', '/tooling/cli/install', '/tooling/ci/github-actions', '/apps/settings-file']) assert.ok(siteRead.includes(p), `${p} read`);
  assert.ok(!siteRead.includes('/blog/news'), 'a page neither the tool\'s nor asked for is not read');
  assert.ok(said.includes('Installing @example/cli 2.3.4 in a space made for it, to read what it says of itself'), said.join(' | '));
  const plan = described[0]!;
  assert.deepEqual([plan.tool, plan.env, plan.describe], [{ registry: 'npm', package: '@example/cli', version: '2.3.4', bin: 'excli' }, {}, true], 'no credential');
  assert.deepEqual(plan.steps.map((x) => (x.kind === 'run' ? x.argv.join(' ') : x.kind)), ['--help', 'app --help', 'app create --help'], 'its help, for the commands its pages run');
  assert.ok(said.some((t) => t.startsWith('To set up "Sign in by oauth_app" at Example, it asked to read 1 more page')), 'only an address it was offered is read');
  assert.ok(said.includes('Silo can set up "Sign in by oauth_app" at Example for you, with its own tool @example/cli 2.3.4'), said.join(' | '));
  assert.ok(said.includes('Silo cannot set up "Sign in by access_token" at Example with its tool: The tool makes apps, not tokens.'));
  const app = manifest.authOptions!.find((o) => o.name === 'oauth_app')!.auth.provision!;
  assert.deepEqual(app.tool, { package: '@example/cli', version: '2.3.4', bin: 'excli' }, 'the version npm has now, never the one written');
  assert.deepEqual(app.hosts, ['api.crm.example', 'app.crm.example'], 'with the provider\'s own hosts');
  assert.equal(manifest.auth.provision?.tool.version, '2.3.4', 'the manifest\'s auth is its first way');
  assert.equal(manifest.authOptions!.find((o) => o.name === 'access_token')!.auth.provision, undefined);
  // Declined while the app was set up from the same pages, the token way is looked at once more, given the app's steps;
  // still declined, it keeps why, shown beside it.
  assert.ok(modelRequests.some((r) => r.includes('to Example CRM') && r.includes('Sign in by access_token') && r.includes('Steps that set up another way of signing in, Sign in by oauth_app')));
  assert.equal(manifest.authOptions!.find((o) => o.name === 'access_token')!.auth.cannotSetUp, 'The tool makes apps, not tokens.');
  assert.equal(manifest.authOptions!.find((o) => o.name === 'oauth_app')!.auth.cannotSetUp, undefined);
  const setupView = await gateway().call(getConnectorSetup, { params: { connectorId }, query: {} }, cell.as(root));
  assert.deepEqual(setupView.authOptions?.map((o) => o.setUp?.tool ?? null), ['@example/cli 2.3.4', null], '"Set it up for me" offered for the app');
  assert.deepEqual(setupView.authOptions?.map((o) => o.cannotSetUp), [null, 'The tool makes apps, not tokens.'], 'and why not for the token');
  // D439: its bulk interface, written from its batch page, kept; used once a write test has tried it.
  assert.ok(said.includes('Reading Example\'s pages on writing many records at once, to load into it in bulk'), said.join(' | '));
  assert.ok(said.includes('Silo can load contacts into Example in bulk: up to 100 records to a request, once a write test has tried it'), said.join(' | '));
  assert.ok(modelRequests.some((r) => r.includes('writes many records at a time') && r.includes('Batch create contacts')),
    'its own kind\'s batch page given first, not crowded out by the long pages of other kinds');
  const bulk = manifest.objects.find((o) => o.name === 'contacts')!.writes?.bulk;
  assert.deepEqual([bulk?.size, bulk?.operations, bulk?.batch?.request.path], [100, ['create'], '/v1/contacts/batch/create']);
  // D440: its ordinary writes, from the pages, one read by following a link; the write scope the pages name, asked for only
  // by a connection allowed to write; one they do not name left out, said.
  assert.ok(said.includes('Reading Example\'s pages on creating, changing and removing its records'), said.join(' | '));
  assert.ok(siteRead.includes('/reference/contacts/create'), 'the create page, linked from the reference, read');
  assert.ok(said.includes('Silo can create, change and remove contacts in Example, once a write test has tried it and writes are enabled'), said.join(' | '));
  const writes = manifest.objects.find((o) => o.name === 'contacts')!.writes!;
  assert.deepEqual([writes.create?.request?.method, writes.create?.request?.path, writes.update?.request?.path, writes.delete?.request?.method, writes.delete?.request?.path],
    ['POST', '/v1/contacts', '/v1/contacts/{identifier}', 'DELETE', '/v1/contacts/{identifier}']);
  assert.equal(writes.create?.body?.jsonata, '{"properties": {"email": email, "score": score}}', 'its values put where the system keeps them');
  assert.deepEqual([writes.bounds.maxRows, writes.risk], [100, 'standard']);
  assert.ok(said.includes('Silo left out contacts.admin: not named in Example\'s pages'), said.join(' | '));
  assert.deepEqual(manifest.authOptions!.map((o) => o.auth.writeScopes), [['contacts.write'], []]);
  assert.deepEqual(manifest.auth.scopes, ['contacts.read', 'deals.read'], 'reading asks for the read scopes alone');
  assert.ok(said.includes('To write, Example must also allow contacts.write: a connection asks for it once it is allowed to write'), said.join(' | '));
  assert.deepEqual(setupView.authOptions?.map((o) => o.writeScopes), [['contacts.write'], ['contacts.write']], 'the token is made with it too, borrowed');
  const asked = modelRequests.filter((r) => r.includes('Write how Silo sets up this way of signing in'));
  assert.ok(asked.some((r) => r.includes('Environment variables its own code reads: EXAMPLE_PERSONAL_KEY, NODE_ENV') && r.includes(`${site.url}/apps/settings-file`)),
    'given what the tool says of itself and the addresses to ask for');
});

test('steps naming a flag no page gives are refused, said; the connector is still written', async () => {
  const { said, manifest } = await drafted('Bad CRM');
  assert.ok(said.includes('Silo cannot set up "Sign in by oauth_app" at Example with its tool: the flag --quiet is not in its pages'), said.join(' | '));
  assert.ok(manifest.authOptions!.every((o) => o.auth.provision === undefined));
  assert.deepEqual(manifest.authOptions!.map((o) => o.auth.cannotSetUp), ['The flag --quiet is not in its pages.', 'The tool makes apps, not tokens.'], 'each says why');
  assert.ok(!modelRequests.some((r) => r.includes('to Bad CRM') && r.includes('Steps that set up another way of signing in')), 'no second look with nothing set up');
  assert.ok(said.includes('Silo did not keep the bulk interface written for contacts: bulk-import is not in Example\'s pages'), said.join(' | '));
  assert.ok(said.includes('Silo did not keep how it writes contacts: import-one is not in Example\'s pages'), said.join(' | '));
  assert.equal(manifest.objects[0]?.writes?.create, undefined);
  assert.deepEqual(manifest.authOptions!.map((o) => o.auth.writeScopes), [[], []], 'no scope for writes it did not keep');
  assert.equal(manifest.objects[0]?.writes?.bulk, undefined);
  assert.equal(manifest.objects[0]?.name, 'contacts');
});

test('a way declined while another was set up from the same pages is looked at again, given those steps; a guide\'s scopes kept as {silo.scopes}', async () => {
  const { said, manifest, connectorId } = await drafted('Steady CRM');
  const ways = new Map(manifest.authOptions!.map((o) => [o.name, o.auth]));
  assert.deepEqual(ways.get('access_token')!.provision?.steps.map((x) => (x.kind === 'run' ? x.argv.join(' ') : x.kind)), ['token create --json --use-env']);
  assert.deepEqual(ways.get('oauth_app')!.provision?.steps.map((x) => (x.kind === 'run' ? x.argv.join(' ') : x.kind)), ['file', 'app create --dir app --json --use-env'],
    'written on the second look');
  assert.ok([...ways.values()].every((a) => a.cannotSetUp === undefined));
  assert.ok(said.includes('Silo can set up "Sign in by oauth_app" at Example for you, with its own tool @example/cli 2.3.4'), said.join(' | '));
  assert.ok(!said.some((t) => t.startsWith('Silo cannot set up')), 'nothing said of a way it then set up');
  // The guides: the scopes spelled out put back, for the token too, which is given the app's; its writer told so.
  assert.deepEqual(manifest.authOptions!.map((o) => o.connectGuide?.steps[0]?.detail), ['Tick {silo.scopes}.', 'Tick {silo.scopes}.']);
  assert.ok(modelRequests.some((r) => r.includes('Steady CRM') && r.includes('Write the steps outside Silo') && r.includes('It asks no scopes itself')
    && r.includes('contacts.read deals.read')));
  const setupView = await gateway().call(getConnectorSetup, { params: { connectorId }, query: {} }, cell.as(root));
  assert.deepEqual(setupView.authOptions?.map((o) => o.scopes), [['contacts.read', 'deals.read'], ['contacts.read', 'deals.read']]);
});

test('what pages say to install, and the commands they run with its executable', () => {
  assert.deepEqual(packagesNamedIn([
    'Run npm install -g @acme/cli in your command line. To update, run npm install -g @acme/cli@latest.',
    'Or yarn global add @acme/cli; then npm i left-pad.',
  ]), ['@acme/cli', 'left-pad']);
  assert.deepEqual(commandsNamedIn(['Run acme project create to start, then `acme project upload --json`. Acme is great; acme init.'], 'acme'),
    [['project'], ['project', 'create'], ['project', 'upload'], ['init']]);
});

test('a way with no scopes of its own (a token) is made with those the other ways ask for', () => {
  const ways = [{ name: 'oauth_app', auth: APP }, { name: 'access_token', auth: TOKEN }];
  const m = manifestSchema.parse(doc({
    ...restManifest({ baseUrl: 'https://api.crm.example', auth: APP }),
    authOptions: ways.map((w) => ({ name: w.name, label: w.name, about: w.name, auth: w.auth })),
  }));
  assert.deepEqual(scopesToMake(m, m.authOptions![1]!.auth), ['contacts.read', 'deals.read']);
  assert.deepEqual(scopesToMake(m, m.authOptions![0]!.auth), ['contacts.read', 'deals.read']);
  const single = manifestSchema.parse(doc(restManifest({ baseUrl: 'https://api.crm.example' })));
  assert.deepEqual(scopesToMake(single, single.auth), [], 'none to borrow');
});

test('a run its steps could not finish (a template from another site) is told to the writer, corrected and run again', async () => {
  const { connectionId } = await drafted('Example CRM again');
  const version = async () => (await gateway().call(getConnection, { params: { connectionId } }, cell.as(root))).version;
  await gateway().call(setConnectionAuthOption, { params: { connectionId }, body: { authOption: 'oauth_app', version: await version() } }, cell.as(root));
  const { jobId } = await gateway().call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk-1' } } }, cell.as(root));
  let job: { status: string; result: Record<string, string>; failure_message: string | null } | undefined;
  for (let i = 0; i < 600; i++) {
    const { rows } = await cell.migrate.query('select status, result, failure_message from platform.background_jobs where id = $1', [jobId]);
    if (rows[0] !== undefined && !['queued', 'running'].includes(rows[0].status)) {
      job = rows[0];
      break;
    }
    await sleep(100);
  }
  assert.equal(job?.status, 'succeeded', job?.failure_message ?? 'the job did not end');
  assert.deepEqual([job!.result['outcome'], job!.result['clientId']], ['made', 'cid-9'], JSON.stringify(job!.result));
  assert.deepEqual(ran.map((x) => x.steps.filter((y) => y.kind === 'run').map((y) => (y.kind === 'run' ? y.argv[1] : ''))), [['init', 'create'], ['create']],
    'run, corrected, run again');
  assert.deepEqual(ran.map((x) => x.env), [{ EXAMPLE_PERSONAL_KEY: 'pk-1' }, { EXAMPLE_PERSONAL_KEY: 'pk-1' }]);
  const told = modelRequests.filter((r) => r.includes('What happened when Silo ran them')).at(-1) ?? '';
  assert.ok(told.includes('The tool tried to reach templates.elsewhere.example, which it may not'), 'the writer is told what happened');
  const connection = await gateway().call(getConnection, { params: { connectionId } }, cell.as(root));
  const now = manifestSchema.parse((await gateway().call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, cell.as(root))).document);
  assert.ok(now.authOptions![0]!.auth.provision!.steps.every((x) => x.kind !== 'run' || !x.argv.includes('init')), 'the connection follows the corrected steps');
  const build = await gateway().call(getBuild, { params: { connectionId } }, cell.as(root));
  assert.ok(build.stages.some((st) => (st.errors as { code?: string } | null)?.code === 'build.setup_corrected'), 'its build says so');
});
