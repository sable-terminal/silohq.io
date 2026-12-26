// WebAuthn as an MFA factor and changing a password while signed in (spec 55.3, 55.4), end
// to end through the gateway, with a software authenticator (softKey.helper.ts): a P-256 key
// pair, the authenticator data and the 'none' attestation built as a security key would
// build them. The verification itself is @simplewebauthn/server's.

import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { issueToken } from '../../src/utils/token.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { SoftKey } from './softKey.helper.ts';
import { browser, call, ORIGIN, PASSWORD, startCell, type Browser, type Cell } from './sso.helper.ts';

let cell: Cell;
const RP_ID = new URL(ORIGIN).hostname;
const b64 = (data: Uint8Array | string): string => Buffer.from(data).toString('base64url');

/** A member who accepted an invitation by password: a signed-in browser. */
async function member(email: string): Promise<Browser> {
  const { token, hash } = issueToken('invitation');
  await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    `insert into iam.invitations (id, organisation_id, email, token_hash, role_id, invited_by, expires_at)
     values ($1, $2, $3, $4, $5, $6, now() + interval '1 day')`, [uuidv7(), cell.org, email, hash, cell.roles['Member'], cell.rootMembership]));
  const who = browser();
  const accepted = await call(cell.gateway, who, 'POST', '/invitations/accept', {
    organisationSlug: 'acme', token, password: PASSWORD, firstName: 'Key', lastName: 'Holder',
  });
  assert.equal(accepted.status, 201, accepted.text);
  return who;
}

async function signInAs(email: string, password = PASSWORD): Promise<{ who: Browser; status: number; body: any }> {
  const who = browser();
  const reply = await call(cell.gateway, who, 'POST', '/sessions', { organisationSlug: 'acme', email, password });
  return { who, status: reply.status, body: reply.body };
}

before(async () => {
  cell = await startCell();
});

after(async () => {
  await cell?.close();
});

describe('a security key as an MFA factor', () => {
  const key = new SoftKey(ORIGIN);
  const email = 'key.holder@acme.example';

  test('registered with the library\'s ceremony: confirmed at once, MFA satisfied', async () => {
    const who = await member(email);
    const started = await call(cell.gateway, who, 'POST', '/mfa/webauthn');
    assert.equal(started.status, 201, started.text);
    assert.equal(started.body.options.rp.id, RP_ID);
    assert.equal(started.body.options.attestation, 'none');
    const confirmed = await call(cell.gateway, who, 'POST', '/mfa/webauthn/confirm', { response: key.register(started.body.options) });
    assert.equal(confirmed.status, 200, confirmed.text);
    assert.equal(confirmed.body.mfa, 'satisfied');
    const { rows } = await cell.migrate.query(
      `select f.kind, f.confirmed_at is not null as confirmed, f.sign_count from iam.mfa_factors f join iam.users u on u.id = f.user_id where u.email = $1`, [email]);
    assert.deepEqual(rows, [{ kind: 'webauthn', confirmed: true, sign_count: '0' }]);
  });

  test('a new sign-in needs the key: only the MFA routes until it is verified', async () => {
    const { who, body } = await signInAs(email);
    assert.equal(body.mfa, 'required');
    assert.equal((await call(cell.gateway, who, 'GET', '/scim-tokens')).status, 403, 'nothing else yet');
    const started = await call(cell.gateway, who, 'POST', '/session/mfa/webauthn');
    assert.equal(started.status, 201, started.text);
    assert.deepEqual(started.body.options.allowCredentials.map((c: { id: string }) => c.id), [b64(key.id)]);
    const verified = await call(cell.gateway, who, 'POST', '/session/mfa/webauthn/verify', { response: key.assert(started.body.options) });
    assert.equal(verified.status, 200, verified.text);
    assert.equal(verified.body.mfa, 'satisfied');
    const { rows } = await cell.migrate.query(
      `select f.sign_count from iam.mfa_factors f join iam.users u on u.id = f.user_id where u.email = $1`, [email]);
    assert.equal(rows[0].sign_count, '1');
  });

  test('an assertion is used once, and a counter that does not move on is refused as a clone', async () => {
    const first = await signInAs(email);
    const options = (await call(cell.gateway, first.who, 'POST', '/session/mfa/webauthn')).body.options;
    const answer = key.assert(options);
    assert.equal((await call(cell.gateway, first.who, 'POST', '/session/mfa/webauthn/verify', { response: answer })).status, 200);

    const second = await signInAs(email);
    await call(cell.gateway, second.who, 'POST', '/session/mfa/webauthn');
    const replay = await call(cell.gateway, second.who, 'POST', '/session/mfa/webauthn/verify', { response: answer });
    assert.equal(replay.status, 401, 'the old challenge');
    assert.equal(replay.body.error.code, 'webauthn.failed');

    const third = await signInAs(email);
    const fresh = (await call(cell.gateway, third.who, 'POST', '/session/mfa/webauthn')).body.options;
    const clone = await call(cell.gateway, third.who, 'POST', '/session/mfa/webauthn/verify', { response: key.assert(fresh, { counter: 1 }) });
    assert.equal(clone.status, 401);
    assert.equal(await Number((await cell.migrate.query(
      `select count(*) as n from platform.outbox where payload->>'event' = 'login_failed' and payload->'detail'->>'reason' like 'mfa_webauthn%'`)).rows[0].n) >= 2, true);
    key.counter = 2;
  });

  test('another origin, or another key\'s signature, is refused', async () => {
    const { who } = await signInAs(email);
    const options = (await call(cell.gateway, who, 'POST', '/session/mfa/webauthn')).body.options;
    const phished = await call(cell.gateway, who, 'POST', '/session/mfa/webauthn/verify', { response: key.assert(options, { origin: 'https://app.silo.test.evil.example' }) });
    assert.equal(phished.status, 401);
    const again = (await call(cell.gateway, who, 'POST', '/session/mfa/webauthn')).body.options;
    const forged = await call(cell.gateway, who, 'POST', '/session/mfa/webauthn/verify', {
      response: key.assert(again, { signer: generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey }),
    });
    assert.equal(forged.status, 401);
  });

  test('a second key is added only after MFA is satisfied in the session', async () => {
    const { who } = await signInAs(email);
    const early = await call(cell.gateway, who, 'POST', '/mfa/webauthn');
    assert.equal(early.status, 403);
    assert.equal(early.body.error.code, 'mfa.verify_first');
    const options = (await call(cell.gateway, who, 'POST', '/session/mfa/webauthn')).body.options;
    assert.equal((await call(cell.gateway, who, 'POST', '/session/mfa/webauthn/verify', { response: key.assert(options) })).status, 200);
    const started = await call(cell.gateway, who, 'POST', '/mfa/webauthn');
    assert.deepEqual(started.body.options.excludeCredentials.map((c: { id: string }) => c.id), [b64(key.id)]);
    const second = new SoftKey(ORIGIN);
    assert.equal((await call(cell.gateway, who, 'POST', '/mfa/webauthn/confirm', { response: second.register(started.body.options) })).status, 200);
    const dup = (await call(cell.gateway, who, 'POST', '/mfa/webauthn')).body.options;
    const twice = await call(cell.gateway, who, 'POST', '/mfa/webauthn/confirm', { response: second.register(dup) });
    assert.equal(twice.status, 409);
  });
});

describe('ENG-761: a passkey signs in with no password; recovery codes stand in for the second factor', () => {
  const key = new SoftKey(ORIGIN);
  const email = 'passkey.holder@acme.example';
  let userHandle: Buffer;

  test('a key added now is made discoverable where it can be, and signs in with no password, its second factor satisfied', async () => {
    const who = await member(email);
    const started = await call(cell.gateway, who, 'POST', '/mfa/webauthn');
    assert.equal(started.body.options.authenticatorSelection.residentKey, 'preferred');
    assert.equal((await call(cell.gateway, who, 'POST', '/mfa/webauthn/confirm', { response: key.register(started.body.options) })).status, 200);
    const { rows } = await cell.migrate.query('select id from iam.users where email = $1', [email]);
    userHandle = Buffer.from((rows[0].id as string).replaceAll('-', ''), 'hex');

    const visitor = browser();
    const begun = await call(cell.gateway, visitor, 'POST', '/session/passkey');
    assert.equal(begun.status, 201, begun.text);
    assert.equal(begun.body.options.userVerification, 'required');
    assert.ok((begun.body.options.allowCredentials ?? []).length === 0, 'nobody is known yet: every passkey for the site is offered');
    const signedIn = await call(cell.gateway, visitor, 'POST', '/session/passkey/verify', {
      flowId: begun.body.flowId, response: key.assert(begun.body.options, { verified: true, userHandle }),
    });
    assert.equal(signedIn.status, 201, signedIn.text);
    assert.equal(signedIn.body.authMethod, 'passkey');
    assert.equal(signedIn.body.mfa, 'satisfied');
    assert.equal((await call(cell.gateway, visitor, 'GET', '/session')).status, 200, 'the session cookie is set');
  });

  test('refused: without the person verified, a flow used twice, another person\'s handle, a key nobody has', async () => {
    const attempt = async (answer: (options: { challenge: string }) => unknown, flow?: { flowId: string; options: { challenge: string } }) => {
      const begun = flow ?? (await call(cell.gateway, browser(), 'POST', '/session/passkey')).body;
      return call(cell.gateway, browser(), 'POST', '/session/passkey/verify', { flowId: begun.flowId, response: answer(begun.options) });
    };
    const unverified = await attempt((o) => key.assert(o, { userHandle }));
    assert.equal(unverified.status, 401);
    assert.equal(unverified.body.error.code, 'webauthn.failed');
    const flow = (await call(cell.gateway, browser(), 'POST', '/session/passkey')).body;
    assert.equal((await attempt((o) => key.assert(o, { verified: true, userHandle }), flow)).status, 201);
    const again = await attempt((o) => key.assert(o, { verified: true, userHandle }), flow);
    assert.equal(again.status, 400);
    assert.equal(again.body.error.code, 'webauthn.challenge_missing');
    const theirs = await attempt((o) => key.assert(o, { verified: true, userHandle: Buffer.alloc(16, 7) }));
    assert.equal(theirs.status, 401);
    const nobody = await attempt((o) => new SoftKey(ORIGIN).assert(o, { verified: true }));
    assert.equal(nobody.status, 401);
  });

  test('ten recovery codes, made once the second factor is verified; each signs in once in its place; new ones end the old', async () => {
    const plain = await member('no.factor@acme.example');
    const none = await call(cell.gateway, plain, 'POST', '/mfa/recovery-codes');
    assert.equal(none.status, 400, 'nothing to stand in for');
    assert.equal(none.body.error.code, 'mfa.not_enrolled');

    const passkey = browser();
    const begun = (await call(cell.gateway, passkey, 'POST', '/session/passkey')).body;
    await call(cell.gateway, passkey, 'POST', '/session/passkey/verify', { flowId: begun.flowId, response: key.assert(begun.options, { verified: true, userHandle }) });
    const made = await call(cell.gateway, passkey, 'POST', '/mfa/recovery-codes');
    assert.equal(made.status, 201, made.text);
    assert.equal(made.body.codes.length, 10);
    assert.equal((await call(cell.gateway, passkey, 'GET', '/mfa/factors')).body.recoveryCodesLeft, 10);

    const pending = await signInAs(email);
    assert.equal(pending.body.mfa, 'required');
    const code = made.body.codes[0] as string;
    const early = await call(cell.gateway, pending.who, 'POST', '/mfa/recovery-codes');
    assert.equal(early.status, 403, 'not made before the second factor is verified');
    const used = await call(cell.gateway, pending.who, 'POST', '/session/mfa/recovery', { code: code.toUpperCase().replace('-', ' ') });
    assert.equal(used.status, 200, used.text);
    assert.equal(used.body.mfa, 'satisfied');
    const later = await signInAs(email);
    const twice = await call(cell.gateway, later.who, 'POST', '/session/mfa/recovery', { code });
    assert.equal(twice.status, 401);
    assert.equal(twice.body.error.code, 'mfa.recovery_code_wrong');
    assert.equal((await call(cell.gateway, pending.who, 'GET', '/mfa/factors')).body.recoveryCodesLeft, 9);

    const remade = await call(cell.gateway, passkey, 'POST', '/mfa/recovery-codes');
    assert.equal(remade.status, 201);
    const old = await call(cell.gateway, later.who, 'POST', '/session/mfa/recovery', { code: made.body.codes[1] });
    assert.equal(old.status, 401, 'the old unused codes stopped working');
    assert.equal((await call(cell.gateway, later.who, 'POST', '/session/mfa/recovery', { code: remade.body.codes[0] })).status, 200);
  });
});

describe('changing a password while signed in', () => {
  const email = 'changer@acme.example';

  test('needs the current password; revokes every other session, keeps this one', async () => {
    const here = await member(email);
    const elsewhere = (await signInAs(email)).who;
    const wrong = await call(cell.gateway, here, 'POST', '/password', { currentPassword: 'not it at all', newPassword: 'a whole new passphrase' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error.code, 'auth.password_wrong');
    const short = await call(cell.gateway, here, 'POST', '/password', { currentPassword: PASSWORD, newPassword: 'short' });
    assert.equal(short.status, 400);
    assert.equal(short.body.error.code, 'password.too_short');

    const changed = await call(cell.gateway, here, 'POST', '/password', { currentPassword: PASSWORD, newPassword: 'a whole new passphrase' });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(changed.body.otherSessionsRevoked, 1);
    assert.equal((await call(cell.gateway, here, 'GET', '/session')).status, 200, 'this session stays');
    assert.equal((await call(cell.gateway, elsewhere, 'GET', '/session')).status, 401, 'the other is gone at once');
    assert.equal((await signInAs(email)).status, 401, 'the old password no longer works');
    assert.equal((await signInAs(email, 'a whole new passphrase')).status, 201);
    const { rows } = await cell.migrate.query(
      `select payload->'detail' as detail from platform.outbox where payload->>'event' = 'password_changed'`);
    assert.equal(rows[0].detail.sessions_revoked, 1);
  });

  test('needs a signed-in, complete session', async () => {
    const reply = await call(cell.gateway, browser(), 'POST', '/password', { currentPassword: PASSWORD, newPassword: 'a whole new passphrase' });
    assert.equal(reply.status, 401);
  });
});
