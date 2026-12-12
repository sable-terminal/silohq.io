// D430: a system offering several ways to sign in. The manifest lists them (authOptions), the first being its auth; the
// person connecting chooses one for each connection, none chosen for them; the connection signs in, reads and is tested
// by the way chosen, and choosing another revokes the credentials of the one before.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, describe, test } from 'node:test';
import {
  chosenAuthOption, manifestExpressions, manifestForConnection, manifestSchema, needsAuthOption, scopesToMake, writeScopesToMake,
} from '../../src/contracts/connect/manifest.contract.ts';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import {
  changeConnectionStatus, createConnection, getConnection, setConnectionAuthOption, setConnectionSecrets,
} from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion, getConnectorSetup } from '../../src/contracts/connect-registry/connector.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as evaluatorService } from '../../src/routes/expression-evaluator/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { protocolIssues } from '../../src/services/connect-runtime/protocols/checks.protocol.ts';
import { toManifestDocument, toWritten } from '../../src/services/connector-builder/writtenManifest.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, restManifest, type ConnectCell, type Signed } from './connect.helper.ts';

const TOKEN = { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'Access token', role: 'token' }] };
const KEY = { strategy: 'api_key', fields: [{ name: 'api_key', kind: 'secret', label: 'API key', role: 'api_key', location: 'header', key: 'x-api-key' }] };
const APP = {
  strategy: 'oauth2_code', fields: [], scopes: ['contacts.read'], clientAuthentication: 'client_secret_post',
  endpoints: { authorise: 'https://crm.example/oauth/authorize', token: 'https://api.crm.example/oauth/token' },
};
const GUIDE = { steps: [{ title: 'Make a token', detail: 'In Settings, under "Tokens", make one that reads contacts.' }] };

/** A manifest offering the ways given, the first its auth. */
function offering(baseUrl: string, ways: { name: string; auth: object; connectGuide?: object }[]) {
  const options = ways.map((w) => ({ name: w.name, label: `Sign in by ${w.name}`, about: `It takes ${w.name}.`, auth: w.auth, ...(w.connectGuide === undefined ? {} : { connectGuide: w.connectGuide }) }));
  return doc({ ...restManifest({ baseUrl, auth: ways[0]!.auth as Record<string, unknown> }), ...(ways[0]!.connectGuide === undefined ? {} : { connectGuide: ways[0]!.connectGuide }), authOptions: options });
}

describe('the manifest', () => {
  test('lists every way, the first its auth; a connection reads the way it chose, and nothing is chosen for it', () => {
    const m = manifestSchema.parse(offering('https://api.crm.example', [{ name: 'oauth_app', auth: APP }, { name: 'access_token', auth: TOKEN, connectGuide: GUIDE }]));
    assert.equal(m.authOptions?.length, 2);
    assert.equal(needsAuthOption(m, null), true, 'not chosen');
    assert.equal(needsAuthOption(m, 'gone'), true, 'a way the version no longer has is asked again');
    assert.equal(needsAuthOption(m, 'access_token'), false);
    const way = (authOption: string | null) => ({ authOption, scopesLeftOut: [], writeAccess: false });
    const chosen = manifestForConnection(m, way('access_token'));
    assert.equal(chosen.auth.strategy, 'bearer');
    assert.equal(chosen.connectGuide?.steps[0]?.title, 'Make a token', 'its own steps');
    assert.equal(manifestForConnection(m, way('oauth_app')).connectGuide, undefined, 'a way with no steps shows none');
    assert.equal(manifestForConnection(m, way(null)), m);
    assert.equal(manifestForConnection(m, null), m);
    assert.equal(chosenAuthOption(m, 'oauth_app')?.label, 'Sign in by oauth_app');
    const single = manifestSchema.parse(restManifest({ baseUrl: 'https://api.crm.example' }));
    assert.equal(needsAuthOption(single, null), false, 'a system signing in one way needs no choice');
  });

  test('D434: a connection asks for none of the scopes it connects without, by any way', () => {
    const m = manifestSchema.parse(offering('https://api.crm.example', [
      { name: 'oauth_app', auth: { ...APP, scopes: ['contacts.read', 'emails.read'] } }, { name: 'access_token', auth: TOKEN },
    ]));
    const without = manifestForConnection(m, { authOption: 'oauth_app', scopesLeftOut: ['emails.read'], writeAccess: false });
    assert.deepEqual(without.auth.scopes, ['contacts.read']);
    assert.deepEqual(without.authOptions?.map((o) => o.auth.scopes), [['contacts.read'], []], 'a way borrowing them borrows none either');
    assert.deepEqual(manifestForConnection(m, { authOption: null, scopesLeftOut: ['emails.read'], writeAccess: false }).auth.scopes, ['contacts.read'], 'not chosen yet: the first way, without it');
    assert.deepEqual(manifestForConnection(m, { authOption: 'oauth_app', scopesLeftOut: [], writeAccess: false }).auth.scopes, ['contacts.read', 'emails.read']);
    assert.deepEqual(m.auth.scopes, ['contacts.read', 'emails.read'], 'the connector itself is unchanged');
  });

  test('D440: a connection allowed to write asks for the write scopes too, by every way; one that reads asks for the read ones alone', () => {
    const m = manifestSchema.parse(offering('https://api.crm.example', [
      { name: 'oauth_app', auth: { ...APP, scopes: ['contacts.read'], writeScopes: ['contacts.write'] } }, { name: 'access_token', auth: TOKEN },
    ]));
    const reads = manifestForConnection(m, { authOption: 'oauth_app', scopesLeftOut: [], writeAccess: false });
    assert.deepEqual(reads.auth.scopes, ['contacts.read'], 'reading asks for no write scope');
    const writes = manifestForConnection(m, { authOption: 'oauth_app', scopesLeftOut: [], writeAccess: true });
    assert.deepEqual(writes.auth.scopes, ['contacts.read', 'contacts.write']);
    assert.deepEqual(writes.auth.writeScopes, [], 'asked for once, with the rest');
    assert.deepEqual(scopesToMake(writes, writes.authOptions![1]!.auth), ['contacts.read', 'contacts.write'], 'a token made at the provider is given them too');
    assert.deepEqual(writeScopesToMake(m, m.authOptions![1]!.auth), ['contacts.write'], 'a way asking none borrows the others\' write scopes');
    assert.deepEqual(manifestForConnection(m, { authOption: 'oauth_app', scopesLeftOut: ['contacts.write'], writeAccess: true }).auth.scopes, ['contacts.read'],
      'one the system withholds is still left out');
    const issue = manifestSchema.safeParse(offering('https://api.crm.example', [
      { name: 'oauth_app', auth: { ...APP, scopes: ['contacts.read'], writeScopes: ['contacts.read'] } }, { name: 'access_token', auth: TOKEN },
    ])).error?.issues.map((i) => i.message) ?? [];
    assert.ok(issue.some((i) => i.includes('only writing needs')), 'a write scope is not one reading asks for already');
  });

  test('refused: auth not the first way, ways sharing a name, a choice through the Silo Agent, and one way alone', () => {
    const issue = (d: object) => manifestSchema.safeParse(d).error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`) ?? [];
    const two = offering('https://api.crm.example', [{ name: 'oauth_app', auth: APP }, { name: 'access_token', auth: TOKEN }]) as Record<string, unknown>;
    assert.ok(issue({ ...two, auth: TOKEN }).some((i) => i.startsWith('auth:')));
    const options = two['authOptions'] as Record<string, unknown>[];
    assert.ok(issue({ ...two, authOptions: [options[0], { ...options[1], name: 'oauth_app' }] }).some((i) => i.includes('names of their own')));
    assert.ok(issue({ ...two, transport: { viaAgent: true } }).some((i) => i.includes('reached over HTTP')));
    assert.ok(issue({ ...two, authOptions: [options[0]] }).some((i) => i.startsWith('authOptions')));
    assert.ok(issue({ ...two, connectGuide: GUIDE }).some((i) => i.startsWith('connectGuide')), 'the steps are the first way\'s');
  });

  test('every way is checked: its strategy against the engine, its expressions compiled', () => {
    const signed = { strategy: 'expression', fields: [{ name: 'secret', kind: 'secret', label: 'Secret' }], sign: { cel: '{"headers": {"x-sig": secret.secret}}' } };
    const m = manifestSchema.parse(offering('https://api.crm.example', [{ name: 'access_token', auth: TOKEN }, { name: 'signed', auth: signed }]));
    assert.ok(manifestExpressions(m).some((e) => e.path === 'authOptions.1.auth.sign'));
    const sftpOnly = manifestSchema.parse(offering('https://api.crm.example', [{ name: 'access_token', auth: TOKEN }, { name: 'key', auth: { strategy: 'ssh_key', fields: [{ name: 'u', kind: 'public', label: 'User', role: 'username' }, { name: 'k', kind: 'secret', label: 'Key', role: 'private_key' }] } }]));
    assert.deepEqual(protocolIssues(sftpOnly).map((i) => i.path), ['authOptions.1.auth.strategy']);
  });

  test('the writer\'s list of ways becomes the ways offered, and back', () => {
    const m = manifestSchema.parse(offering('https://api.crm.example', [{ name: 'oauth_app', auth: APP }, { name: 'access_token', auth: TOKEN }]));
    const written = toWritten(m);
    assert.deepEqual(written.auth.map((a) => [a.name, a.strategy]), [['oauth_app', 'oauth2_code'], ['access_token', 'bearer']]);
    const { document, issues } = toManifestDocument(written, m.identity);
    assert.deepEqual(issues, []);
    const again = manifestSchema.parse(document);
    assert.deepEqual(again.authOptions?.map((o) => [o.name, o.about, o.auth.strategy]), [['oauth_app', 'It takes oauth_app.', 'oauth2_code'], ['access_token', 'It takes access_token.', 'bearer']]);
    assert.deepEqual(again.auth, again.authOptions![0]!.auth);
    const one = toManifestDocument({ ...written, auth: [written.auth[1]!] }, m.identity);
    assert.equal(one.document['authOptions'], undefined, 'one way is no choice');
    assert.equal((one.document['auth'] as { strategy: string }).strategy, 'bearer');
  });
});

describe('a connection choosing how it signs in', () => {
  let cell: ConnectCell;
  let gateway: ServiceClient;
  let executor: ServiceClient;
  let root: Signed;
  let api: Server;
  let baseUrl: string;
  const seen: string[] = [];

  before(async () => {
    api = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      const by = req.headers.authorization === 'Bearer tok_valid' ? 'token' : req.headers['x-api-key'] === 'key_valid' ? 'key' : undefined;
      if (by === undefined) {
        res.statusCode = 401;
        return res.end(JSON.stringify({ message: 'bad credentials' }));
      }
      seen.push(by);
      res.end(JSON.stringify({ results: [{ id: 'c1', properties: { email: 'a@example.com', first: 'A', last: 'B', score: 1 } }], next: null }));
    });
    await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
    cell = await createConnectCell();
    await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
    await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
    await cell.start(evaluatorService, 'expression-evaluator', 'test_app');
    gateway = cell.client('gateway');
    executor = cell.client('executor');
    root = await cell.signIn('root@acme.example');
  });

  after(async () => {
    await cell?.close();
    api?.close();
  });

  async function draft(document: Record<string, never>) {
    const connector = await gateway.call(createConnector, { body: { slug: `c-${uuidv7().slice(-12)}`, name: 'CRM', provider: 'Example', sourceRoute: 'visual' } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'CRM', owningScopeId: cell.scopes['engineering']! } },
      { ...cell.as(root), idempotencyKey: uuidv7() });
    return { connectorId: connector.id, connection };
  }
  const version = async (connectionId: string) => (await gateway.call(getConnection, { params: { connectionId } }, cell.as(root))).version;
  const choose = async (connectionId: string, authOption: string) =>
    gateway.call(setConnectionAuthOption, { params: { connectionId }, body: { authOption, version: await version(connectionId) } }, cell.as(root));
  const live = async (connectionId: string) => inTx(cell.app, { orgId: cell.org }, async () =>
    Number((await cell.app.query('select count(*) from connect.connection_credentials where connection_id = $1 and revoked_at is null', [connectionId])).rows[0].count));
  const read = (connectionId: string) => executor.call(readObject, { body: { connectionId, reason: 'query', step: { object: 'contacts' } } }, cell.as(root));

  test('the setup form shows every way, none chosen; keys wait for a choice; the way chosen signs in, and another revokes its keys', async () => {
    const { connectorId, connection } = await draft(offering(baseUrl, [{ name: 'access_token', auth: TOKEN, connectGuide: GUIDE }, { name: 'api_key', auth: KEY }]));
    const setup = await gateway.call(getConnectorSetup, { params: { connectorId }, query: {} }, cell.as(root));
    assert.deepEqual(setup.authOptions?.map((o) => [o.name, o.auth.strategy, o.auth.fields.map((f) => f.name), o.guide?.steps.length ?? 0]),
      [['access_token', 'bearer', ['token'], 1], ['api_key', 'api_key', ['api_key'], 0]]);
    assert.equal(connection.authOption, null, 'nothing is chosen for the person');

    await assert.rejects(gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root)),
      { code: 'connection.auth_option_needed' });
    await assert.rejects(choose(connection.id, 'password'), { code: 'connection.auth_option_unknown' });

    const keyed = await choose(connection.id, 'api_key');
    assert.equal(keyed.authOption, 'api_key');
    await assert.rejects(gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root)),
      { code: 'credential.field_unknown' }, 'only the chosen way\'s fields');
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { api_key: 'key_valid' } } }, cell.as(root));
    let moved = keyed;
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      moved = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: await version(connection.id) } }, cell.as(root));
    }
    assert.equal(moved.status, 'active');
    assert.equal((await read(connection.id)).rows.length, 1);
    assert.equal(seen.at(-1), 'key', 'signed in by the API key');

    assert.equal((await choose(connection.id, 'api_key')).authOption, 'api_key', 'the same way again changes nothing');
    assert.equal(await live(connection.id), 1);

    await choose(connection.id, 'access_token');
    assert.equal(await live(connection.id), 0, 'the API key belonged to the other way');
    await assert.rejects(read(connection.id));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
    assert.equal((await read(connection.id)).rows.length, 1);
    assert.equal(seen.at(-1), 'token', 'now by the token');

    const events = (await cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'connection_auth_option_chosen' order by seq`, [cell.org]))
      .rows.map((r) => r.payload as { detail: Record<string, string> }).filter((p) => JSON.stringify(p).includes(connection.id)).map((p) => p.detail);
    assert.deepEqual(events.map((d) => [d['from'], d['to']]), [['none', 'api_key'], ['api_key', 'access_token']]);
  });

  test('a system signing in one way offers no choice', async () => {
    const { connection } = await draft(restManifest({ baseUrl }));
    await assert.rejects(choose(connection.id, 'access_token'), { code: 'connection.auth_option_unknown' });
  });
});
