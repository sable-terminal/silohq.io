// The server answers its health, refuses what is not there, and never says what failed inside.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import { runProcess, type RunningProcess } from '../../src/process.ts';

let running: RunningProcess;
let base: string;

describe('the website server', () => {
  before(async () => {
    running = await runProcess(createApp(), loadConfig({ HTTP_PORT: '0', HTTP_DRAIN_SECONDS: '0' }));
    base = `http://127.0.0.1:${running.port}`;
  });

  after(async () => {
    await running?.stop('test');
  });

  test('its health', async () => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok', service: 'website-server' });
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-powered-by'), null);
  });

  test('an address with nothing there', async () => {
    const res = await fetch(`${base}/nothing-here`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: { category: 'not_found', code: 'route.not_found', message: 'there is nothing at this address' } });
  });

  test('a body that is not JSON', async () => {
    const res = await fetch(`${base}/health`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'request.body_unreadable');
  });
});
