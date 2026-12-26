// D433, "Set it up for me": Silo makes what a way of signing in needs at the provider with the provider's own tool, in a
// throwaway environment (D432; scripted here, run for real in tests/infra/setupEnvironment.test.ts). The person's value
// for the tool is sealed at once and taken once by the job; the steps are filled in; what the tool printed becomes the
// connection's sealed key, or an app's client ID with its secret asked last; a refusal is said as the provider said it.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import { createConnection, getConnection, setConnectionScopesLeftOut, setConnectionWriteAccess } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion, getConnectorSetup } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getSetupEnvironment, provisionConnection } from '../../src/contracts/connector-builder/build.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import type { SetupEnvironment, SetupPlan, SetupResult } from '../../src/infra/setupEnvironment.infra.ts';
import { createConnectorBuilderService } from '../../src/routes/connector-builder/index.route.ts';
import { createOAuthService } from '../../src/routes/oauth/index.route.ts';
import { sleep } from '../../src/utils/time.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, restManifest, type ConnectCell, type Signed } from './connect.helper.ts';

const runs: SetupPlan[] = [];
let answer: (plan: SetupPlan) => SetupResult;
const fake: SetupEnvironment = { kind: 'docker', async run(plan) { runs.push(plan); return answer(plan); } };
const done = (...stdout: string[]): SetupResult => ({ ended: 'done', install: { exitCode: 0, stderr: '' }, steps: stdout.map((o) => ({ exitCode: 0, stdout: o, stderr: '' })), refused: [] });

const TOOL = { package: '@example/cli', version: '2.1.0', bin: 'excli' };
const KEYED = {
  strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Access token', role: 'token' }],
  provision: {
    tool: TOOL, signIn: [{ name: 'personal_key', label: 'Your Example personal key', env: 'EXAMPLE_KEY', hint: 'Under Settings, Keys.' }], hosts: ['api.example.com'],
    steps: [
      { kind: 'file', path: 'app/app.json', text: '{"name": "{silo.name}", "scopes": {silo.scopesJson}}' },
      { kind: 'run', argv: ['token', 'create', '--name', '{silo.name}', '--json', '--use-env'], cwd: 'app' },
    ],
    results: [{ into: 'field', field: 'token', from: { step: 1, path: 'token.value' } }],
  },
};
const APP = {
  strategy: 'oauth2_code', fields: [], scopes: ['contacts.read', 'deals.read'], clientAuthentication: 'client_secret_post',
  endpoints: { authorise: 'https://app.example.com/oauth/authorize', token: 'https://api.example.com/oauth/token' },
  provision: {
    tool: TOOL, signIn: [{ name: 'personal_key', label: 'Your Example personal key', env: 'EXAMPLE_KEY' }], hosts: ['api.example.com'],
    steps: [{ kind: 'run', argv: ['app', 'create', '--redirect', '{silo.redirectUri}', '--scopes', '{silo.scopes}', '--json'] }],
    results: [{ into: 'client_id', from: { step: 0, path: 'app.clientId' } }],
    ask: [{ into: 'client_secret', where: 'In Example, open Development, then the app, then its Auth tab.' }],
  },
};

describe('the manifest\'s setup steps', () => {
  test('a pinned tool, the person\'s values as its variables, what is kept into this way\'s fields or an app\'s; nothing else', () => {
    const base = restManifest({ baseUrl: 'https://api.example.com' }) as Record<string, unknown>;
    assert.ok(manifestSchema.safeParse({ ...base, auth: KEYED }).success);
    const issues = (auth: object) => manifestSchema.safeParse({ ...base, auth }).error?.issues.map((i) => i.path.join('.')) ?? [];
    assert.deepEqual(issues({ ...KEYED, provision: { ...KEYED.provision, tool: { ...TOOL, version: 'latest' } } }), ['auth.provision.tool.version']);
    assert.deepEqual(issues({ ...KEYED, provision: { ...KEYED.provision, results: [{ into: 'field', field: 'nope', from: { step: 1, path: 'token' } }] } }), ['auth.provision.results.0.field']);
    assert.deepEqual(issues({ ...KEYED, provision: { ...KEYED.provision, results: [{ into: 'client_id', from: { step: 1, path: 'id' } }] } }), ['auth.provision.results.0.into'],
      'a client ID is an OAuth way\'s');
    assert.deepEqual(issues({ ...KEYED, provision: { ...KEYED.provision, signIn: [{ name: 'k', label: 'K', env: 'HTTPS_PROXY' }] } }), ['auth.provision.signIn']);
    assert.deepEqual(issues({ ...KEYED, provision: { ...KEYED.provision, steps: [{ kind: 'file', path: '../x', text: '' }] } }),
      ['auth.provision.results.0.from.step', 'auth.provision.steps'], 'a path outside its folder, and a result from a step it no longer has');
  });
});

describe('set it up for me', () => {
  let cell: ConnectCell;
  let gateway: ServiceClient;
  let root: Signed;

  before(async () => {
    cell = await createConnectCell();
    await cell.start(createOAuthService(), 'oauth', 'test_app', { OAUTH_REDIRECT_URI: 'https://cell.example/connect/oauth/' });
    await cell.start(createConnectorBuilderService({ setup: fake }), 'connector-builder', 'test_app');
    gateway = cell.client('gateway');
    root = await cell.signIn('root@acme.example');
  });
  after(async () => {
    await cell?.close();
  });

  async function connectionWith(auth: object) {
    const connector = await gateway.call(createConnector, { body: { slug: `c-${uuidv7().slice(-12)}`, name: 'Example', provider: 'Example', sourceRoute: 'visual' } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({ ...restManifest({ baseUrl: 'https://api.example.com', auth: auth as never }) }) } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    const connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Sales Example', owningScopeId: cell.scopes['engineering']! } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    return { connectorId: connector.id, connectionId: connection.id };
  }
  const jobOf = async (jobId: string) => {
    for (let i = 0; i < 300; i++) {
      const { rows } = await cell.migrate.query('select status, result, failure_message from platform.background_jobs where id = $1', [jobId]);
      if (rows[0] !== undefined && !['queued', 'running'].includes(rows[0].status)) return rows[0] as { status: string; result: Record<string, string>; failure_message: string | null };
      await sleep(100);
    }
    throw new Error('the job did not end');
  };
  const live = async (connectionId: string) => inTx(cell.app, { orgId: cell.org }, async () =>
    Number((await cell.app.query('select count(*) from connect.connection_credentials where connection_id = $1 and revoked_at is null', [connectionId])).rows[0].count));

  test('offered where the cell runs tools; the setup form says what the tool needs', async () => {
    assert.deepEqual(await gateway.call(getSetupEnvironment, {}, cell.as(root)), { available: true, where: 'docker' });
    const { connectorId } = await connectionWith(KEYED);
    const setup = await gateway.call(getConnectorSetup, { params: { connectorId }, query: {} }, cell.as(root));
    assert.deepEqual(setup.setUp, { tool: '@example/cli 2.1.0', signIn: [{ name: 'personal_key', label: 'Your Example personal key', hint: 'Under Settings, Keys.' }], ask: [] });
  });

  test('a key made by the tool is sealed as the connection\'s; the person\'s value reached the tool alone, once', async () => {
    const { connectionId } = await connectionWith(KEYED);
    answer = () => done('', 'creating…\n{"token": {"value": "tok_made_by_tool", "id": 7}}');
    const { jobId } = await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk-person-123' } } }, cell.as(root));
    const job = await jobOf(jobId);
    assert.equal(job.status, 'succeeded', job.failure_message ?? '');
    assert.deepEqual([job.result['outcome'], job.result['made']], ['made', 'Access token, sealed']);
    assert.equal(await live(connectionId), 1, 'the token is the connection\'s, sealed');
    const plan = runs.at(-1)!;
    assert.deepEqual(plan.env, { EXAMPLE_KEY: 'pk-person-123' });
    assert.deepEqual(plan.steps, [
      { kind: 'file', path: 'app/app.json', text: '{"name": "sales-example", "scopes": []}' },
      { kind: 'run', argv: ['token', 'create', '--name', 'sales-example', '--json', '--use-env'], cwd: 'app' },
    ]);
    const kept = await cell.migrate.query(`select count(*)::int as n from platform.background_jobs where id = $1 and (subject::text like '%pk-person%' or result::text like '%pk-person%' or result::text like '%tok_made%')`, [jobId]);
    assert.equal(kept.rows[0].n, 0, 'neither value is in the job\'s record');
  });

  test('an app made by the tool: its client ID shown, its secret asked last, saying where; the scopes and return address filled in', async () => {
    const { connectionId } = await connectionWith(APP);
    answer = () => done('{"app": {"clientId": "cid-42"}}');
    const { jobId } = await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root));
    const job = await jobOf(jobId);
    assert.equal(job.status, 'succeeded', job.failure_message ?? '');
    assert.equal(job.result['clientId'], 'cid-42');
    assert.deepEqual(JSON.parse(job.result['ask']!), [{ into: 'client_secret', field: null, where: 'In Example, open Development, then the app, then its Auth tab.' }]);
    assert.deepEqual(runs.at(-1)!.steps, [{ kind: 'run', argv: ['app', 'create', '--redirect', 'https://cell.example/connect/oauth/', '--scopes', 'contacts.read deals.read', '--json'], cwd: undefined }]);
  });

  test('a step the provider refused is said as it said it; a connector Silo did not write is a ticket\'s', async () => {
    const { connectionId } = await connectionWith(APP);
    answer = () => ({ ended: 'step_failed', install: { exitCode: 0, stderr: '' }, refused: [],
      steps: [{ exitCode: 1, stdout: '{"message": "The scope deals.read has been replaced by more specific scopes and is no longer available."}', stderr: '' }] });
    const { jobId } = await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root));
    const job = await jobOf(jobId);
    assert.equal(job.result['outcome'], 'failed');
    assert.equal(job.result['said'], 'The scope deals.read has been replaced by more specific scopes and is no longer available.');
    assert.match(job.result['fix']!, /ticket/);
  });

  test('a tool printing JSON as asked says on its errors what failed: that is what is said', async () => {
    const { connectionId } = await connectionWith(APP);
    answer = () => ({ ended: 'step_failed', install: { exitCode: 0, stderr: '' }, refused: [],
      steps: [{ exitCode: 1, stdout: '{"buildId": 1, "deployId": 1}', stderr: '✖ ERROR The scope deals.read isn\'t available to this app.' }] });
    const { jobId } = await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root));
    const job = await jobOf(jobId);
    assert.equal(job.result['outcome'], 'failed');
    assert.match(job.result['said']!, /The scope deals\.read isn't available to this app\./);
  });

  test('the tool\'s own values are asked for by name; none taken that it does not read', async () => {
    const { connectionId } = await connectionWith(KEYED);
    await assert.rejects(gateway.call(provisionConnection, { params: { connectionId }, body: { values: {} } }, cell.as(root)), { code: 'setup.values_invalid' });
    await assert.rejects(gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk', other: 'x' } } }, cell.as(root)),
      { code: 'setup.values_invalid' });
    const plain = await connectionWith({ strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Token', role: 'token' }] });
    await assert.rejects(gateway.call(provisionConnection, { params: { connectionId: plain.connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root)),
      { code: 'setup.not_offered' });
  });

  test('D434: a scope the provider withholds, named, is given back to choose; left out, it is never asked for; asked for again', async () => {
    const { connectionId } = await connectionWith(APP);
    answer = () => ({ ended: 'step_failed', install: { exitCode: 0, stderr: '' }, refused: [],
      steps: [{ exitCode: 1, stdout: '', stderr: '✖ ERROR The scope deals.read isn\'t available to this app. If your app needs it, contact Example support to request access.' }] });
    const first = await jobOf((await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root))).jobId);
    assert.equal(first.result['outcome'], 'failed');
    assert.equal(first.result['withheld'], 'deals.read');
    assert.match(first.result['fix']!, /^Example does not let this app have deals\.read until it allows it\. Ask Example for access to it, or set it up without it/);

    const version = async () => (await gateway.call(getConnection, { params: { connectionId } }, cell.as(root))).version;
    const leaveOut = async (scopes: string[]) => gateway.call(setConnectionScopesLeftOut, { params: { connectionId }, body: { scopes, version: await version() } }, cell.as(root));
    await assert.rejects(leaveOut(['tickets.read']), { code: 'connection.scope_unknown' }, 'only a scope the connector asks for');
    assert.deepEqual((await leaveOut(['deals.read'])).scopesLeftOut, ['deals.read']);

    answer = () => done('{"app": {"clientId": "cid-43"}}');
    const second = await jobOf((await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root))).jobId);
    assert.equal(second.result['outcome'], 'made', second.failure_message ?? '');
    assert.deepEqual(runs.at(-1)!.steps, [{ kind: 'run', argv: ['app', 'create', '--redirect', 'https://cell.example/connect/oauth/', '--scopes', 'contacts.read', '--json'], cwd: undefined }],
      'set up without it');

    assert.deepEqual((await leaveOut([])).scopesLeftOut, [], 'asked for again');
    await jobOf((await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root))).jobId);
    assert.deepEqual(runs.at(-1)!.steps[0], { kind: 'run', argv: ['app', 'create', '--redirect', 'https://cell.example/connect/oauth/', '--scopes', 'contacts.read deals.read', '--json'], cwd: undefined });

    const events = (await cell.migrate.query(`select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'connection_scopes_left_out' order by seq`, [cell.org]))
      .rows.map((r) => r.payload as { detail: Record<string, string> }).filter((p) => JSON.stringify(p).includes(connectionId)).map((p) => p.detail);
    assert.deepEqual(events.map((d) => [d['from'], d['to']]), [['none', 'deals.read'], ['deals.read', 'none']]);
  });
  test('D440: a connection allowed to write asks for the write scopes too when it is set up again; one that reads, the read ones alone', async () => {
    const { connectionId, connectorId } = await connectionWith({ ...APP, writeScopes: ['contacts.write'] });
    const setupView = await gateway.call(getConnectorSetup, { params: { connectorId }, query: {} }, cell.as(root));
    assert.deepEqual([setupView.scopes, setupView.writeScopes], [['contacts.read', 'deals.read'], ['contacts.write']], 'the setup says which writing needs');
    answer = () => done('{"app": {"clientId": "cid-50"}}');
    const made = async () => {
      await jobOf((await gateway.call(provisionConnection, { params: { connectionId }, body: { values: { personal_key: 'pk' } } }, cell.as(root))).jobId);
      const step = runs.at(-1)!.steps[0];
      assert.ok(step?.kind === 'run', 'the first step runs a command');
      return step.argv.at(-2);
    };
    assert.equal(await made(), 'contacts.read deals.read', 'reading asks for no write scope');

    const version = async () => (await gateway.call(getConnection, { params: { connectionId } }, cell.as(root))).version;
    const allow = async (allowed: boolean) => gateway.call(setConnectionWriteAccess, { params: { connectionId }, body: { allowed, version: await version() } }, cell.as(root));
    const allowed = await allow(true);
    assert.deepEqual([allowed.writeAccess, allowed.writesEnabled], [true, false], 'allowed to write, no write enabled: the write test earns that');
    assert.equal(await made(), 'contacts.read deals.read contacts.write', 'set up again, asking for it');
    assert.equal((await allow(false)).writeAccess, false);
    assert.equal(await made(), 'contacts.read deals.read', 'and no longer');

    const reads = await connectionWith(APP);
    await assert.rejects(gateway.call(setConnectionWriteAccess, { params: { connectionId: reads.connectionId }, body: { allowed: true, version: 1 } }, cell.as(root)),
      { code: 'connection.no_write_scopes' }, 'nothing to allow where writing needs no scope of its own');
    const events = (await cell.migrate.query(`select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'connection_write_access' order by seq`, [cell.org]))
      .rows.map((r) => r.payload as { detail: Record<string, string> }).filter((p) => JSON.stringify(p).includes(connectionId)).map((p) => p.detail);
    assert.deepEqual(events.map((d) => [d['from'], d['to']]), [['read_only', 'allowed'], ['allowed', 'read_only']]);
  });
});
