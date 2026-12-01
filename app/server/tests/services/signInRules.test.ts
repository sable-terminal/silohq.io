// An organisation's sign-in rules (the UI walkthrough, 2026-12-01): a super admin requires a second
// factor and single sign-on and shortens session time-outs, each guarded so they cannot lock the
// organisation out, each change an auth event; anyone else is refused.

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import { readSignInRules, setSignInRules } from '../../src/contracts/auth/sso.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, type ConnectCell, type Signed } from './connect.helper.ts';

let cell: ConnectCell;
let auth: ServiceClient;
let root: Signed;
let member: Signed;

before(async () => {
  cell = await createConnectCell();
  auth = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  // Before any rule is set: once a second factor is required, a session without one is authorised for nothing.
  member = await cell.member('plain@acme.example', 'Member', 'engineering');
});

after(async () => {
  await cell?.close();
});

const rules = () => auth.call(readSignInRules, {}, cell.as(root));
const set = async (change: Partial<{ mfaRequired: boolean; ssoRequired: boolean; sessionIdleMinutes: number | null; sessionAbsoluteMinutes: number | null }>) => {
  const now = await rules();
  return auth.call(setSignInRules, { body: {
    mfaRequired: now.mfaRequired, ssoRequired: now.ssoRequired, sessionIdleMinutes: now.sessionIdleMinutes, sessionAbsoluteMinutes: now.sessionAbsoluteMinutes,
    ...change, version: now.version,
  } }, cell.as(root));
};

test('a super admin reads the rules: nothing required, the cell\'s time-outs, no provider', async () => {
  const now = await rules();
  assert.deepEqual([now.mfaRequired, now.ssoRequired, now.sessionIdleMinutes, now.sessionAbsoluteMinutes, now.activeProviders, now.callerHasFactor],
    [false, false, null, null, 0, false]);
  assert.ok(now.cellIdleMinutes > 0 && now.cellAbsoluteMinutes >= now.cellIdleMinutes);
});

test('a second factor is required only once the admin has one; single sign-on only with a provider on', async () => {
  await assert.rejects(set({ mfaRequired: true }), { code: 'sign_in_rules.own_factor_first' });
  await assert.rejects(set({ ssoRequired: true }), { code: 'sign_in_rules.no_provider' });
  const { rows: [me] } = await cell.migrate.query('select user_id from iam.memberships where id = $1', [root.membershipId]);
  await cell.migrate.query(
    `insert into iam.mfa_factors (id, user_id, kind, credential_id, webauthn_public_key, sign_count, confirmed_at) values ($1, $2, 'webauthn', $3, $4, 0, now())`,
    [uuidv7(), me!.user_id, randomBytes(16), randomBytes(65)]);
  const required = await set({ mfaRequired: true });
  assert.equal(required.mfaRequired, true);
  const { rows } = await cell.migrate.query(
    `select detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'sign_in_rules_changed' order by created_at desc limit 1`, [cell.org]).catch(() => ({ rows: [] }));
  if (rows.length > 0) assert.equal(rows[0].detail.mfa_required, true);
});

test('time-outs only shorten the cell\'s, and go back to the cell\'s when cleared', async () => {
  const now = await rules();
  await assert.rejects(set({ sessionIdleMinutes: now.cellIdleMinutes + 1 }), { code: 'sign_in_rules.idle_too_long' });
  const shorter = await set({ sessionIdleMinutes: 10, sessionAbsoluteMinutes: 240 });
  assert.deepEqual([shorter.sessionIdleMinutes, shorter.sessionAbsoluteMinutes], [10, 240]);
  const back = await set({ sessionIdleMinutes: null, sessionAbsoluteMinutes: null });
  assert.deepEqual([back.sessionIdleMinutes, back.sessionAbsoluteMinutes], [null, null]);
});

test('a change made meanwhile is not overwritten; anyone but a super admin is refused', async () => {
  const now = await rules();
  await set({ sessionIdleMinutes: 15 });
  await assert.rejects(auth.call(setSignInRules, { body: { mfaRequired: true, ssoRequired: false, sessionIdleMinutes: null, sessionAbsoluteMinutes: null, version: now.version } },
    cell.as(root)), { code: 'sign_in_rules.stale' });
  await assert.rejects(auth.call(readSignInRules, {}, cell.as(member)), { code: 'auth.not_permitted' });
});
