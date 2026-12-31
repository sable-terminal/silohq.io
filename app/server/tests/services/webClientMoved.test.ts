// Pages that moved (ENG-862: Scenarios became Simulations): an old address, bookmarked or in a notification already sent,
// goes to the page at the new one with its query; an old address with no page now is still the 404 page. Pure: no cell.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { answerFor, loadWebClient, type WebClient } from '../../src/services/gateway/webClient.service.ts';

let root: string;
let client: WebClient;
const page = (title: string) => `<!doctype html><html><head><title>${title}</title></head><body><main>${title}</main></body></html>`;

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'silo-web-moved-'));
  await mkdir(path.join(root, 'simulations/list'), { recursive: true });
  await writeFile(path.join(root, 'index.html'), page('Home'));
  await writeFile(path.join(root, '404.html'), page('Not found'));
  await writeFile(path.join(root, 'simulations/index.html'), page('Simulations'));
  await writeFile(path.join(root, 'simulations/list/index.html'), page('Simulation list'));
  client = await loadWebClient(root);
});
after(async () => { if (root) await rm(root, { recursive: true, force: true }); });

test('an old Scenarios address goes to its Simulations page, with its query', () => {
  assert.deepEqual(answerFor(client, '/scenarios/list/', '?scenario=abc&run=def'), { kind: 'redirect', location: '/simulations/list/?scenario=abc&run=def' });
  assert.deepEqual(answerFor(client, '/scenarios/list', ''), { kind: 'redirect', location: '/simulations/list/' });
  assert.deepEqual(answerFor(client, '/scenarios/', '?tab=graph'), { kind: 'redirect', location: '/simulations/?tab=graph' });
  assert.deepEqual(answerFor(client, '/scenarios', ''), { kind: 'redirect', location: '/simulations/' });
});

test('an old address with no page now is the 404 page, and a lookalike path is not moved', () => {
  for (const p of ['/scenarios/nowhere/', '/scenariosx/list/', '/scenarios/..%2F..%2F.env']) {
    const answer = answerFor(client, p, '');
    assert.equal(answer?.kind, 'file', p);
    assert.equal(answer?.kind === 'file' && answer.status, 404, p);
  }
});
