// The error code reference (Developer Mode, ENG-724; src/contracts/gateway/errorCodes.generated.ts) is the source's
// current one: a code added, changed or removed anywhere fails here until it is regenerated
// (node src/scripts/errorCodes.script.ts), so every code a caller can be answered with is in the reference.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { CATEGORY_STATUS, ERROR_CODES } from '../../src/contracts/gateway/errorCodes.generated.ts';
import { ERROR_CODES_FILE, errorCodes } from '../../src/scripts/errorCodes.script.ts';
import { ERROR_CATEGORIES } from '../../src/utils/errors.util.ts';

test('the error code reference is the source\'s current one', async () => {
  const current = await readFile(ERROR_CODES_FILE, 'utf8').catch(() => '');
  assert.ok(current === await errorCodes(), 'regenerate it: node src/scripts/errorCodes.script.ts in app/server');
});

test('it finds codes however they are raised', () => {
  const byCode = new Map(ERROR_CODES.map((e) => [e.code, e]));
  // Written out in an AppError, with its category and message.
  assert.deepEqual(byCode.get('idempotency.key_reused'), {
    code: 'idempotency.key_reused', categories: ['validation'], message: 'this idempotency key was used for a different request',
  });
  // A ContractViolation's second argument.
  assert.deepEqual(byCode.get('contract.request_invalid')?.categories, ['validation']);
  // Built from a value: a pattern.
  assert.ok(byCode.has('oauth.<error>'));
  assert.ok(byCode.has('bound.<bound>'));
  // Through a helper with a prefix (tenant-migrations' conflict('...')) and an error class (new Refusal('...')).
  assert.ok([...byCode.keys()].some((c) => c.startsWith('tenant_migrations.') && !c.includes('<')));
  assert.ok([...byCode.keys()].filter((c) => c.startsWith('oauth.') && !c.includes('<')).length > 10);
  // Kept in a constant an error takes its code from.
  assert.deepEqual(byCode.get('request.json_invalid')?.categories, ['validation']);
  // Carried inside an answer: a refusal.
  assert.ok(byCode.has('compile.not_a_question'));
  // Computed families, listed in full.
  assert.ok(byCode.has('gateway.rate_limited.edge_session'));
  // Every category, with its status.
  assert.deepEqual(Object.keys(CATEGORY_STATUS), [...ERROR_CATEGORIES]);
  assert.equal(CATEGORY_STATUS['rate_limited'], 429);
});

test('codes are sorted, unique and well formed', () => {
  const codes = ERROR_CODES.map((e) => e.code);
  assert.deepEqual(codes, [...new Set(codes)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const { code, categories } of ERROR_CODES) {
    assert.match(code, /^[a-z][a-z0-9_]*(\.[a-z0-9_<>A-Z]+)+$/, code);
    for (const c of categories) assert.ok((ERROR_CATEGORIES as readonly string[]).includes(c), `${code}: ${c}`);
  }
});
