// Configuration: defaults where nothing is set; a bad value refused by its variable's name, never its value.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config/index.config.ts';

test('defaults where nothing is set', () => {
  assert.deepEqual(loadConfig({}), { http: { host: '127.0.0.1', port: 4300, drainSeconds: 10 } });
});

test('a bad value is refused by its name, never its value', () => {
  assert.throws(() => loadConfig({ HTTP_PORT: 'secret-looking-value' }), (error: unknown) => {
    assert.ok(error instanceof ConfigError);
    assert.equal(error.problems.length, 1);
    assert.match(error.problems[0]!, /^HTTP_PORT: /);
    assert.equal(error.problems[0]!.includes('secret-looking-value'), false);
    return true;
  });
});
