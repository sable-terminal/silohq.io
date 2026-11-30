// Request chains (D362): a REST read where one request depends on another's answer, written in
// the manifest, with no code for the system. The stand-in server has the four shapes the engine
// meets most: a list that gives only identifiers (each record's details asked for one by one, a
// record gone since the list dropped); parents whose children are a list of their own over
// pages; an export the source prepares in its own time (asked again until ready); and a tenant
// found first and sent as a header on every request after.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { changeConnectionStatus, createConnection } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { manifestSchema, restSource } from '../../src/contracts/connect/manifest.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { checkManifestExpressions } from '../../src/services/expression-evaluator/evaluator.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const DETAILS: Record<string, { subject: string; at: number }> = {
  m1: { subject: 'Quarterly figures', at: 1_764_500_000_000 }, m2: { subject: 'Site visit', at: 1_764_500_060_000 },
  m3: { subject: 'Invoice 42', at: 1_764_500_120_000 }, m4: { subject: 'Re: Invoice 42', at: 1_764_500_180_000 },
};
const CHILDREN: Record<string, { messages: { ts: string; text: string }[]; next: string | null }[]> = {
  c1: [{ messages: [{ ts: '1', text: 'morning' }, { ts: '2', text: 'deploy at ten' }], next: 'c1-2' }, { messages: [{ ts: '3', text: 'done' }], next: null }],
  c2: [{ messages: [{ ts: '4', text: 'pager quiet' }], next: null }],
};

let server: Server;
let base = '';
const asked: string[] = [];
let polls = 0;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;

function reply(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    asked.push(`${req.method} ${url.pathname}${url.search}`);
    const p = url.pathname;
    // A list of identifiers over two pages; each message's details by its identifier.
    if (p === '/mail/messages') {
      return url.searchParams.get('pageToken') === 'p2'
        ? reply(res, 200, { messages: [{ id: 'm4' }, { id: 'gone' }] })
        : reply(res, 200, { messages: [{ id: 'm1', threadId: 't1' }, { id: 'm2', threadId: 't1' }, { id: 'm3', threadId: 't2' }], nextPageToken: 'p2' });
    }
    const detail = /^\/mail\/messages\/([^/]+)$/.exec(p);
    if (detail) {
      const d = DETAILS[decodeURIComponent(detail[1]!)];
      if (d === undefined || url.searchParams.get('format') !== 'metadata') return reply(res, 404, { error: 'not found' });
      return reply(res, 200, { id: detail[1], internalDate: String(d.at), payload: { headers: [{ name: 'From', value: 'ops@example.test' }, { name: 'Subject', value: d.subject }] } });
    }
    // Parents, then each parent's children over pages of their own.
    if (p === '/chat/channels') return reply(res, 200, { channels: [{ id: 'c1', name: 'general' }, { id: 'c2', name: 'ops' }] });
    const children = /^\/chat\/channels\/([^/]+)\/messages$/.exec(p);
    if (children) {
      const pages = CHILDREN[children[1]!] ?? [];
      return reply(res, 200, url.searchParams.get('cursor') === 'c1-2' ? pages[1] : pages[0]);
    }
    // An export: started, asked about until done, then its file read.
    if (p === '/exports' && req.method === 'POST') { polls = 0; return reply(res, 202, { id: 'job-1' }); }
    if (p === '/exports/job-1') { polls += 1; return reply(res, 200, polls < 3 ? { status: 'running' } : { status: 'done', file: 'f-9' }); }
    if (p === '/exports/job-1/files/f-9') return reply(res, 200, { rows: [{ n: 1 }, { n: 2 }] });
    // Who the connection is, then its tenant on every request.
    if (p === '/me') return reply(res, 200, { tenants: [{ id: 't-9', name: 'Acme Trading' }] });
    if (p === '/invoices') return req.headers['tenant-id'] === 't-9' ? reply(res, 200, { invoices: [{ id: 'i1', total: 120 }] }) : reply(res, 403, {});
    return reply(res, 404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  server?.close();
});

const OBJECTS = [
  {
    name: 'messages', identifier: ['id'],
    fields: [{ name: 'id', type: 'string' }, { name: 'subject', type: 'string' }, { name: 'sender', type: 'string' }, { name: 'sent_at', type: 'date-time' }],
    source: {
      kind: 'rest', request: { method: 'GET', path: '/mail/messages' }, records: { jsonata: 'messages' },
      paging: { next: { cel: 'has(response.body.nextPageToken) ? {"query": {"pageToken": response.body.nextPageToken}} : stop()' }, maxPages: 10 },
      each: [{
        request: { method: 'GET', path: '/mail/messages/{record.id}', query: { format: 'metadata' } },
        merge: { jsonata: '{"id": id, "subject": payload.headers[name="Subject"].value, "sender": payload.headers[name="From"].value, "sent_at": $fromMillis($number(internalDate))}' },
      }],
    },
  },
  {
    name: 'channel_messages', identifier: ['channel', 'ts'],
    fields: [{ name: 'channel', type: 'string' }, { name: 'ts', type: 'string' }, { name: 'text', type: 'string' }],
    source: {
      kind: 'rest', request: { method: 'GET', path: '/chat/channels' }, records: { jsonata: 'channels' },
      each: [{
        request: { method: 'GET', path: '/chat/channels/{record.id}/messages' },
        paging: { next: { cel: 'response.body.next != null ? {"query": {"cursor": response.body.next}} : stop()' }, maxPages: 5 },
        merge: { jsonata: 'messages.{"channel": $record.name, "ts": ts, "text": text}' },
      }],
    },
  },
  {
    name: 'export_rows', identifier: ['n'], fields: [{ name: 'n', type: 'integer' }],
    source: {
      kind: 'rest',
      setup: [
        { name: 'job', request: { method: 'POST', path: '/exports', body: { kind: 'all' } }, value: { jsonata: 'id' } },
        {
          name: 'export', request: { method: 'GET', path: '/exports/{vars.job}' }, value: { jsonata: '$' },
          until: { ready: { cel: 'response.body.status == "done"' }, intervalSeconds: 1, maxAttempts: 5 },
        },
      ],
      request: { method: 'GET', path: '/exports/{vars.job}/files/{vars.export.file}' }, records: { jsonata: 'rows' },
    },
  },
  {
    name: 'invoices', identifier: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'total', type: 'number' }, { name: 'tenant', type: 'string' }],
    source: {
      kind: 'rest',
      setup: [{ name: 'tenant', request: { method: 'GET', path: '/me' }, value: { jsonata: 'tenants[0]' } }],
      request: { method: 'GET', path: '/invoices' }, patch: { cel: '{"headers": {"tenant-id": vars.tenant.id}}' },
      records: { jsonata: 'invoices.$merge([$, {"tenant": $vars.tenant.name}])' },
    },
  },
];

async function connection(): Promise<string> {
  const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
  const connector = await gateway.call(createConnector, { body: { slug: `chains-${uuidv7().slice(-12)}`, name: 'Chained API', provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: 'Chained API', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: base }, protocol: { kind: 'rest' }, params: [], auth: { strategy: 'none', fields: [] }, objects: OBJECTS,
  }) } }, keyed());
  const created = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'Chained API', owningScopeId: cell.scopes['engineering']! } }, keyed());
  await gateway.call(changeConnectionStatus, { params: { connectionId: created.id }, body: { move: 'probe', version: created.version } }, cell.as(root));
  return created.id;
}

const read = (connectionId: string, object: string, limit?: number) =>
  cell.client('executor').call(readObject, { body: { connectionId, reason: 'probe', step: { object, ...(limit === undefined ? {} : { limit }) } as never } }, cell.as(root));

describe('request chains (D362)', () => {
  test('the manifest: a value is named only after the step that reads it; a record only in an each step; names are unique; files take no each', () => {
    const base = { kind: 'rest', request: { method: 'GET', path: '/x' }, records: { jsonata: '$' } };
    const step = { name: 'job', request: { method: 'POST', path: '/jobs' }, value: { jsonata: 'id' } };
    assert.equal(restSource.safeParse({ ...base, setup: [step], request: { method: 'GET', path: '/jobs/{vars.job}' } }).success, true);
    assert.equal(restSource.safeParse({ ...base, request: { method: 'GET', path: '/jobs/{vars.job}' } }).success, false, 'no step reads job');
    assert.equal(restSource.safeParse({ ...base, setup: [{ ...step, request: { method: 'GET', path: '/a/{vars.job}' } }] }).success, false, 'a step cannot use its own value');
    assert.equal(restSource.safeParse({ ...base, setup: [step, step] }).success, false, 'two steps named job');
    assert.equal(restSource.safeParse({ ...base, request: { method: 'GET', path: '/x/{record.id}' } }).success, false, 'no record outside an each step');
    const each = { request: { method: 'GET', path: '/x/{record.id}' }, merge: { jsonata: '$' } };
    assert.equal(restSource.safeParse({ ...base, each: [each] }).success, true);
    assert.equal(restSource.safeParse({ ...base, each: [each], format: 'csv' }).success, false, 'a file\'s rows take no each step');
    assert.equal(restSource.safeParse({ ...base, each: [{ ...each, request: { method: 'DELETE', path: '/x/{record.id}' } }] }).success, false, 'a read is a GET or a POST');
  });

  test('every chain expression is compiled for its block when the manifest is checked', () => {
    const manifest = manifestSchema.parse({
      schemaVersion: '1', identity: { name: 'Chained API', provider: 'Example', version: '1.0.0' },
      transport: { viaAgent: false, baseUrl: 'https://api.example.test' }, protocol: { kind: 'rest' }, params: [], auth: { strategy: 'none', fields: [] },
      objects: [{
        ...OBJECTS[0], source: { ...OBJECTS[0]!.source, each: [{ request: { method: 'GET', path: '/m/{record.id}' }, merge: { jsonata: '$eval("1")' } }] },
      }],
    });
    const issues = checkManifestExpressions(manifest);
    assert.deepEqual(issues.map((i) => [i.block, i.path]), [['chain.merge', 'objects.0.source.each.0.merge']], '$eval is refused in a merge as anywhere');
  });

  test('a list of identifiers: each record\'s details asked for by its identifier, over the list\'s pages; one gone since the list is dropped', async () => {
    const id = await connection();
    asked.length = 0;
    const result = await read(id, 'messages');
    assert.deepEqual(result.rows, [
      { id: 'm1', subject: 'Quarterly figures', sender: 'ops@example.test', sent_at: '2025-11-30T10:53:20.000Z' },
      { id: 'm2', subject: 'Site visit', sender: 'ops@example.test', sent_at: '2025-11-30T10:54:20.000Z' },
      { id: 'm3', subject: 'Invoice 42', sender: 'ops@example.test', sent_at: '2025-11-30T10:55:20.000Z' },
      { id: 'm4', subject: 'Re: Invoice 42', sender: 'ops@example.test', sent_at: '2025-11-30T10:56:20.000Z' },
    ]);
    assert.ok(asked.includes('GET /mail/messages/gone?format=metadata'), 'the gone message was asked about, and dropped');
  });

  test('with a limit, only as many records\' details are asked for as the read returns', async () => {
    const id = await connection();
    asked.length = 0;
    const result = await read(id, 'messages', 2);
    assert.deepEqual(result.rows.map((r) => r['id']), ['m1', 'm2']);
    assert.deepEqual(asked.filter((a) => a.startsWith('GET /mail/messages/')), ['GET /mail/messages/m1?format=metadata', 'GET /mail/messages/m2?format=metadata']);
  });

  test('parents and their children: each parent\'s own list read over its pages, every child a record carrying its parent', async () => {
    const id = await connection();
    const result = await read(id, 'channel_messages');
    assert.deepEqual(result.rows, [
      { channel: 'general', ts: '1', text: 'morning' }, { channel: 'general', ts: '2', text: 'deploy at ten' }, { channel: 'general', ts: '3', text: 'done' },
      { channel: 'ops', ts: '4', text: 'pager quiet' },
    ]);
  });

  test('an export: started, asked about until the source says it is done, then its file read by the values found', async () => {
    const id = await connection();
    asked.length = 0;
    const result = await read(id, 'export_rows');
    assert.deepEqual(result.rows, [{ n: 1 }, { n: 2 }]);
    assert.deepEqual(asked, ['POST /exports', 'GET /exports/job-1', 'GET /exports/job-1', 'GET /exports/job-1', 'GET /exports/job-1/files/f-9']);
  });

  test('a tenant found first, sent as a header on the request after it and read into the records', async () => {
    const id = await connection();
    assert.deepEqual((await read(id, 'invoices')).rows, [{ id: 'i1', total: 120, tenant: 'Acme Trading' }]);
  });
});
