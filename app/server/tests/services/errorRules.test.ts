// A connector's error rules (connect-runtime's engine, classify): what a system's error reply
// means. The UI walkthrough: Gmail's connector had `body.contains('rateLimitExceeded')` for a 403,
// but a JSON body is an object, so the rule failed and the read failed as the connector's
// expression, instead of being waited out as the rate limit it was.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import { classify } from '../../src/services/connect-runtime/engine.service.ts';
import { httpStandard } from '../../src/services/connect-runtime/protocols/rest/rest.protocol.ts';

const now = new Date('2026-12-01T09:00:00Z');
const rules = (...classify: { when: string; meaning: string }[]) =>
  ({ errors: { classify: classify.map((r) => ({ when: { cel: r.when }, meaning: r.meaning })) } }) as unknown as Manifest;
const googleLimit = { error: { code: 403, message: 'Quota exceeded for quota metric', errors: [{ reason: 'rateLimitExceeded' }] } };

test('a rule that cannot run on a reply does not match it: the standard meaning says what it is', async () => {
  const manifest = rules({ when: "status == 429 || (status == 403 && body.contains('rateLimitExceeded'))", meaning: 'rate_limit' });
  const out = await classify(manifest, { status: 403, headers: {}, body: googleLimit, sqlstate: '' }, httpStandard, now);
  assert.equal(out?.meaning, 'rate_limit', 'the 403 says it is a rate limit, so it is one');
  const refused = await classify(manifest, { status: 403, headers: {}, body: { error: { message: 'insufficient permission' } }, sqlstate: '' }, httpStandard, now);
  assert.equal(refused?.meaning, 'auth', 'a 403 that says nothing of limits is still a refusal');
});

test('a rule reads the reply as text', async () => {
  const manifest = rules({ when: "status == 403 && text.contains('rateLimitExceeded')", meaning: 'rate_limit' });
  const out = await classify(manifest, { status: 403, headers: {}, body: googleLimit, sqlstate: '' }, () => 'auth', now);
  assert.equal(out?.meaning, 'rate_limit');
  const plain = await classify(manifest, { status: 403, headers: {}, body: null, text: 'rateLimitExceeded: slow down', sqlstate: '' }, () => 'auth', now);
  assert.equal(plain?.meaning, 'rate_limit', 'a reply that is not JSON is read as it came');
});

test('a 403 saying a rate or quota limit, or with no requests remaining, is a rate limit; a plain 403 is a refusal', () => {
  const at = (headers: Record<string, string>, text: string) => httpStandard({ status: 403, headers, body: null, text, sqlstate: '' });
  assert.equal(at({}, '{"message":"API rate limit exceeded for 1.2.3.4"}'), 'rate_limit');
  assert.equal(at({}, 'User Rate Limit Exceeded'), 'rate_limit');
  assert.equal(at({}, 'Quota exceeded for quota metric'), 'rate_limit');
  assert.equal(at({ 'x-ratelimit-remaining': '0' }, ''), 'rate_limit');
  assert.equal(at({}, '{"message":"Forbidden"}'), 'auth');
});
