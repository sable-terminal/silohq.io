// The server answers its health, refuses what is not there, and never says what failed inside.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createApp } from '../../src/app.ts';
import { closedConsultations } from '../fixtures/consultations.fixture.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import { openDatabase } from '../../src/infra/sqlite.infra.ts';
import { runProcess, type RunningProcess } from '../../src/process.ts';
import { createEnquiryRepo } from '../../src/repos/enquiry.repo.ts';
import { createEnquiryService } from '../../src/services/enquiries/enquiry.service.ts';

let running: RunningProcess;
let base: string;

describe('the website server', () => {
  before(async () => {
    const config = loadConfig({ HTTP_PORT: '0', HTTP_DRAIN_SECONDS: '0' });
    const enquiries = createEnquiryService({ repo: createEnquiryRepo(openDatabase(':memory:')), mailer: undefined, notifyTo: undefined, limit: { count: 5, windowMinutes: 60 } });
    running = await runProcess(createApp(config, { enquiries, consultations: closedConsultations() }), config);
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
    const res = await fetch(`${base}/api/v1/enquiries`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'request.body_unreadable');
  });
});
