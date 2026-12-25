// Staff sign in to the admin portal with Google Workspace (D-50, ENG-750), end to end: a staff identity provider whose
// ID tokens carry neither amr nor groups, as Google's do not; the groups read from a stand-in of Google's Cloud Identity
// Groups API, as the cell's service account with a token from a stand-in metadata server; and the security key checked
// by the portal itself, with a software key (softKey.helper.ts).
//
// What it shows: someone unknown is told their identity at the provider; the domain is required; a first key needs a
// code another member of staff issued, used once; the key's answer, not the provider's, opens the session; a replayed
// step, a stranger's key and a counter that does not move are refused; a spare is added and the last key kept; a lost key
// is removed by a colleague, never by oneself; and a directory that refuses the cell says what it needs.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { createAdminPortalService } from '../../src/routes/admin-portal/index.route.ts';
import { issueKeyEnrolmentByScript } from '../../src/services/admin-portal/staffKeys.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, type ConnectCell } from './connect.helper.ts';
import { SoftKey } from './softKey.helper.ts';
import { startFakeOidc, type FakeOidc } from './sso.helper.ts';

const ORIGIN = 'https://staff.silo.test';
const CLIENT_ID = 'silo-staff-portal';
const CLIENT_SECRET = randomBytes(24).toString('base64url');
const DOMAIN = 'silohq.example';
const TOKEN = `ya29.${randomBytes(24).toString('base64url')}`;
// Keyed by the groups' emails as people write them; Google's are compared in lower case.
const GROUPS = {
  'Staff-Admin@silohq.example': ['staff.manage', 'staff.review'],
  'finance@silohq.example': ['contracts.manage'],
  'sales@silohq.example': ['contracts.quote'],
};

let cell: ConnectCell;
let idp: FakeOidc;
let directory: Server;
let metadata: Server;
let staffPort = 0;
const ops: Record<string, string> = {};
/** Each person's groups in the directory; tommy's come over two pages, one through a nested group. */
const memberships: Record<string, string[][]> = {
  [`tommy@${DOMAIN}`]: [['staff-admin@silohq.example'], ['finance@silohq.example']],
  [`chris@${DOMAIN}`]: [['sales@silohq.example']],
};
const seen = { metadata: [] as { scopes: string | null; flavour: string | undefined }[], directory: [] as { authorization: string | undefined; query: string | null }[] };
let directoryRefuses = false;

const listen = (server: Server): Promise<number> => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

before(async () => {
  cell = await createConnectCell();
  idp = await startFakeOidc(CLIENT_ID, CLIENT_SECRET);
  metadata = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://metadata');
    seen.metadata.push({ scopes: url.searchParams.get('scopes'), flavour: req.headers['metadata-flavor'] as string | undefined });
    if (url.pathname !== '/computeMetadata/v1/instance/service-accounts/default/token' || req.headers['metadata-flavor'] !== 'Google') {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: TOKEN, expires_in: 3599, token_type: 'Bearer' }));
  });
  directory = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://directory');
    seen.directory.push({ authorization: req.headers.authorization, query: url.searchParams.get('query') });
    if (directoryRefuses || req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":{"code":403}}');
      return;
    }
    const email = /member_key_id == '([^']+)'/.exec(url.searchParams.get('query') ?? '')?.[1] ?? '';
    const pages = memberships[email] ?? [[]];
    const page = Number(url.searchParams.get('pageToken') ?? '0');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      memberships: (pages[page] ?? []).map((group) => ({ group: `groups/${group}`, groupKey: { id: group.toUpperCase() }, relationType: 'DIRECT' })),
      ...(page + 1 < pages.length ? { nextPageToken: String(page + 1) } : {}),
    }));
  });
  const [metadataPort, directoryPort] = [await listen(metadata), await listen(directory)];
  for (const name of ['tommy', 'chris'] as const) {
    ops[name] = uuidv7();
    await cell.migrate.query(
      `insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident) values ($1, $2, $3, 'sc', true)`,
      [ops[name], `sub-${name}`, name[0]!.toUpperCase() + name.slice(1)]);
  }
  await cell.start(createAdminPortalService({ onListening: (port) => { staffPort = port; }, sweep: false }), 'admin-portal', 'test_app', {
    IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'), ADMIN_PORTAL_PUBLIC_ORIGIN: ORIGIN, ADMIN_PORTAL_PUBLIC_HOST: '127.0.0.1',
    ADMIN_PORTAL_PUBLIC_PORT: '0', ADMIN_PORTAL_IDP_ISSUER: idp.issuer, ADMIN_PORTAL_IDP_CLIENT_ID: CLIENT_ID,
    ADMIN_PORTAL_IDP_CLIENT_SECRET: CLIENT_SECRET, ADMIN_PORTAL_IDP_REDIRECT_URI: `${ORIGIN}/sso/callback`, ADMIN_PORTAL_IDP_ALLOW_INSECURE: 'true',
    ADMIN_PORTAL_GROUP_CAPABILITIES: JSON.stringify(GROUPS),
    ADMIN_PORTAL_KEY_CHECK: 'portal', ADMIN_PORTAL_GROUPS_FROM: 'directory',
    ADMIN_PORTAL_DIRECTORY_URL: `http://127.0.0.1:${directoryPort}`, ADMIN_PORTAL_DIRECTORY_METADATA_HOST: `127.0.0.1:${metadataPort}`,
    ADMIN_PORTAL_DEVICE_CLAIMS: JSON.stringify({ hd: DOMAIN, email_verified: true }),
  });
});

after(async () => {
  await cell?.close();
  await idp?.close();
  await new Promise((resolve) => directory?.close(resolve));
  await new Promise((resolve) => metadata?.close(resolve));
});

interface Browser { cookie: string | undefined; address: string }
interface Reply { status: number; body: any; text: string }
let addresses = 0;
const browser = (): Browser => ({ cookie: undefined, address: `198.51.100.${++addresses}` });

async function staff(who: Browser, method: string, path: string, body?: unknown): Promise<Reply> {
  const h: Record<string, string> = { 'x-forwarded-for': who.address };
  if (method !== 'GET') Object.assign(h, { origin: ORIGIN, 'x-silo-csrf': '1' });
  if (who.cookie) h['cookie'] = `__Host-silo_staff=${who.cookie}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await fetch(`http://127.0.0.1:${staffPort}/staff/v1${path}`, { method, headers: h, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  for (const cookie of res.headers.getSetCookie()) {
    const match = /^__Host-silo_staff=([^;]*);.*Max-Age=(\d+)$/.exec(cookie);
    if (match) who.cookie = match[2] === '0' ? undefined : match[1];
  }
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text), text };
}

const expectRefused = (reply: Reply, status: number, code: string): void => {
  assert.equal(reply.status, status, reply.text);
  assert.equal(reply.body.error.code, code, reply.text);
};

/** Signs in at the provider as Google would answer: a subject, an email, the domain, and nothing of how or which groups. */
async function provider(name: string, claims: Record<string, unknown> = {}): Promise<{ who: Browser; reply: Reply; scope: string | null }> {
  const who = browser();
  const started = await staff(who, 'POST', '/sso/start');
  assert.equal(started.status, 201, started.text);
  idp.next = { claims: { sub: `sub-${name}`, email: `${name}@${DOMAIN}`, email_verified: true, hd: DOMAIN, ...claims } };
  const authorise = await fetch(started.body.redirectUrl, { redirect: 'manual' });
  const callback = new URL(authorise.headers.get('location')!);
  const reply = await staff(who, 'POST', '/sso/complete', { callbackQuery: callback.search.slice(1), binding: started.body.binding });
  return { who, reply, scope: new URL(started.body.redirectUrl).searchParams.get('scope') };
}

/** Through the provider, then the key: an assertion by `key`, or a registration with `code`. */
async function signIn(name: string, key: SoftKey, code?: string): Promise<{ who: Browser; reply: Reply }> {
  const { who, reply } = await provider(name);
  assert.equal(reply.status, 201, reply.text);
  assert.equal(who.cookie, undefined, 'no session before the key answers');
  const token = reply.body.keyStep.token as string;
  const options = await staff(who, 'POST', '/sso/key/options', { token, ...(code === undefined ? {} : { enrolmentCode: code }) });
  assert.equal(options.status, 200, options.text);
  const response = options.body.ceremony === 'register' ? key.register(options.body.options) : key.assert(options.body.options);
  return { who, reply: await staff(who, 'POST', '/sso/key/complete', { token, response, ...(code === undefined ? {} : { name: 'Blue key' }) }) };
}

describe('staff sign in with Google Workspace and a key the portal checks (D-50)', () => {
  const tommyKey = new SoftKey(ORIGIN);
  const tommySpare = new SoftKey(ORIGIN);
  const chrisKey = new SoftKey(ORIGIN);
  let tommy: Browser;
  let chrisCode = '';

  test('someone the portal does not know is told their identity; the domain and a verified email are required', async () => {
    const unknown = await provider('nobody');
    expectRefused(unknown.reply, 401, 'staff.sign_in_refused');
    assert.equal(unknown.reply.body.error.details.reason, 'unknown_operator');
    assert.equal(unknown.reply.body.error.details.subject, 'sub-nobody', 'they can pass it on to be added');
    assert.equal(unknown.scope, 'openid profile email', 'the email is asked for, to read the directory');
    expectRefused((await provider('tommy', { hd: 'elsewhere.example' })).reply, 401, 'staff.sign_in_refused');
    expectRefused((await provider('tommy', { email_verified: false })).reply, 401, 'staff.sign_in_refused');
  });

  test('a first key needs a code, used once; the key, not the provider, opens the session, with the directory\'s groups', async () => {
    // The admin portal's script (staffKeys.script.ts): no second "first" member of staff while one is active, and a code
    // for an active one, which is how the first member of staff gets theirs.
    await assert.rejects(issueKeyEnrolmentByScript(cell.migrate, { first: { displayName: 'Mallory', clearance: 'sc', ukResident: true }, idpSubject: 'sub-mallory', hours: 72, now: new Date() }),
      { code: 'staff.not_first' });
    const issued = await issueKeyEnrolmentByScript(cell.migrate, { idpSubject: 'sub-tommy', hours: 72, now: new Date() });
    assert.equal(issued.operator.id, ops['tommy']);
    assert.match(issued.code, /^[A-Z2-7]{5}(-[A-Z2-7]{5}){3}$/);

    const first = await provider('tommy');
    assert.equal(first.reply.status, 201, first.reply.text);
    assert.equal(first.reply.body.keyStep.enrol, true);
    assert.equal(first.who.cookie, undefined);
    const token = first.reply.body.keyStep.token;
    expectRefused(await staff(first.who, 'POST', '/sso/key/options', { token }), 400, 'staff.key_enrolment_needed');
    expectRefused(await staff(first.who, 'POST', '/sso/key/options', { token, enrolmentCode: 'AAAAA-BBBBB-CCCCC-DDDDD' }), 401, 'staff.key_enrolment_invalid');
    // Typed in lower case and with spaces, it is the same code.
    const options = await staff(first.who, 'POST', '/sso/key/options', { token, enrolmentCode: issued.code.toLowerCase().replaceAll('-', ' ') });
    assert.equal(options.status, 200, options.text);
    assert.equal(options.body.ceremony, 'register');
    assert.equal(options.body.options.rp.id, 'staff.silo.test');
    const done = await staff(first.who, 'POST', '/sso/key/complete', { token, response: tommyKey.register(options.body.options), name: 'Blue key' });
    assert.equal(done.status, 201, done.text);
    assert.deepEqual(done.body.capabilities, ['staff.manage', 'staff.review', 'contracts.manage'], 'both directory pages, compared in lower case');
    assert.equal(done.body.keysChecked, true);
    assert.ok(first.who.cookie, 'the session, once the key answered');
    tommy = first.who;
    assert.ok(seen.metadata.every((m) => m.flavour === 'Google' && m.scopes === 'https://www.googleapis.com/auth/cloud-identity.groups.readonly'));
    assert.ok(seen.directory.some((d) => d.query === `member_key_id == 'tommy@${DOMAIN}' && 'cloudidentity.googleapis.com/groups.discussion_forum' in labels`));

    // The code worked once.
    const again = await provider('tommy');
    expectRefused(await staff(again.who, 'POST', '/sso/key/options', { token: again.reply.body.keyStep.token, enrolmentCode: issued.code }), 401, 'staff.key_enrolment_invalid');
  });

  test('the key signs in; a step is used once, a stranger\'s key and a counter that does not move are refused', async () => {
    const signed = await signIn('tommy', tommyKey);
    assert.equal(signed.reply.status, 201, signed.reply.text);
    const self = await staff(signed.who, 'GET', '/session');
    assert.equal(self.body.displayName, 'Tommy');

    // A step finished once cannot be finished again.
    const { who, reply } = await provider('tommy');
    const token = reply.body.keyStep.token;
    const options = await staff(who, 'POST', '/sso/key/options', { token });
    assert.equal(options.body.ceremony, 'assert');
    const answer = tommyKey.assert(options.body.options);
    assert.equal((await staff(who, 'POST', '/sso/key/complete', { token, response: answer })).status, 201);
    expectRefused(await staff(browser(), 'POST', '/sso/key/complete', { token, response: answer }), 401, 'staff.sign_in_invalid');

    // Another key, not his.
    const stranger = await provider('tommy');
    const strangerOptions = await staff(stranger.who, 'POST', '/sso/key/options', { token: stranger.reply.body.keyStep.token });
    expectRefused(await staff(stranger.who, 'POST', '/sso/key/complete',
      { token: stranger.reply.body.keyStep.token, response: new SoftKey(ORIGIN).assert(strangerOptions.body.options) }), 401, 'staff.key_refused');

    // His key, replayed with a counter that did not move forward.
    const cloned = await provider('tommy');
    const clonedOptions = await staff(cloned.who, 'POST', '/sso/key/options', { token: cloned.reply.body.keyStep.token });
    expectRefused(await staff(cloned.who, 'POST', '/sso/key/complete',
      { token: cloned.reply.body.keyStep.token, response: tommyKey.assert(clonedOptions.body.options, { counter: tommyKey.counter }) }), 401, 'staff.key_refused');
  });

  test('a spare key is added and signs in; the last key cannot be removed', async () => {
    const started = await staff(tommy, 'POST', '/keys/options');
    assert.equal(started.status, 200, started.text);
    assert.equal(started.body.options.excludeCredentials.length, 1, 'his own key is not registered twice');
    const added = await staff(tommy, 'POST', '/keys', { response: tommySpare.register(started.body.options), name: 'Spare key' });
    assert.equal(added.status, 201, added.text);
    const listed = await staff(tommy, 'GET', '/keys');
    assert.deepEqual(listed.body.keys.map((k: { name: string }) => k.name), ['Blue key', 'Spare key']);
    assert.equal((await signIn('tommy', tommySpare)).reply.status, 201, 'the spare signs in');
    assert.equal((await staff(tommy, 'DELETE', `/keys/${added.body.id}`)).status, 204);
    const blue = listed.body.keys[0].id as string;
    expectRefused(await staff(tommy, 'DELETE', `/keys/${blue}`), 409, 'staff.key_last');
  });

  test('a colleague issues the code, never for themselves; a new code revokes the last; the directory\'s groups decide who may', async () => {
    expectRefused(await staff(tommy, 'POST', `/operators/${ops['tommy']}/key-enrolment`), 403, 'staff.not_yourself');
    const firstCode = await staff(tommy, 'POST', `/operators/${ops['chris']}/key-enrolment`);
    assert.equal(firstCode.status, 201, firstCode.text);
    const second = await staff(tommy, 'POST', `/operators/${ops['chris']}/key-enrolment`);
    chrisCode = second.body.code;
    assert.notEqual(chrisCode, firstCode.body.code);

    const old = await provider('chris');
    assert.equal(old.reply.body.keyStep.enrol, true);
    expectRefused(await staff(old.who, 'POST', '/sso/key/options', { token: old.reply.body.keyStep.token, enrolmentCode: firstCode.body.code }), 401, 'staff.key_enrolment_invalid');

    const chris = await signIn('chris', chrisKey, chrisCode);
    assert.equal(chris.reply.status, 201, chris.reply.text);
    assert.deepEqual(chris.reply.body.capabilities, ['contracts.quote']);
    expectRefused(await staff(chris.who, 'POST', `/operators/${ops['tommy']}/key-enrolment`), 403, 'staff.not_permitted');

    const operators = await staff(tommy, 'GET', '/operators');
    const keys = Object.fromEntries(operators.body.operators.map((o: { displayName: string; securityKeys: number }) => [o.displayName, o.securityKeys]));
    assert.deepEqual(keys, { Chris: 1, Tommy: 1 });
  });

  test('a lost key: a colleague removes their keys and they enrol again; nobody removes their own', async () => {
    expectRefused(await staff(tommy, 'POST', `/operators/${ops['tommy']}/keys/removal`), 403, 'staff.not_yourself');
    const removed = await staff(tommy, 'POST', `/operators/${ops['chris']}/keys/removal`);
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.removed, 1);
    const after = await provider('chris');
    assert.equal(after.reply.body.keyStep.enrol, true, 'no key: an enrolment code again');
    const options = await staff(after.who, 'POST', '/sso/key/options', { token: after.reply.body.keyStep.token, enrolmentCode: chrisCode });
    expectRefused(options, 401, 'staff.key_enrolment_invalid');
  });

  test('a directory that refuses the cell says what it needs', async () => {
    directoryRefuses = true;
    try {
      const refused = await provider('tommy');
      assert.equal(refused.reply.body.error.code, 'staff.directory_refused', refused.reply.text);
    } finally {
      directoryRefuses = false;
    }
  });
});
