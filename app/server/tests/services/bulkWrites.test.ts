// Bulk writes (D437): records written many at a time through a system's own bulk interface, as its manifest declares.
// Two fake systems: one taking a batch of records in a request and answering each (some refused), the other an import
// job (created, a CSV uploaded, closed, waited on, its successes and failures read back as CSV). Each record carries
// Silo's reference and comes back applied, failed or unknown; the checks every write passes come first; a batch the
// system refused for now is sent again, one that failed after it may have been taken is never sent again blindly.
// Real processes: credential, policy, auth, connect-registry and connect-runtime.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { bulkWrite } from '../../src/contracts/connect-runtime/write.contract.ts';
import { manifestSchema } from '../../src/contracts/connect/manifest.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { parseDelimitedRecords } from '../../src/utils/delimited.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

let api: Server;
let apiUrl: string;
let cell: ConnectCell;
let actions: ServiceClient;
let root: Signed;
let crm: string;
let ledger: string;
const created: Record<string, unknown>[] = [];
const uploads: { contentType: string; text: string }[] = [];
let busyOnce = 0;
let checks = 0;

const FIELDS = [{ name: 'id', type: 'string' }, { name: 'name', type: 'string' }, { name: 'email', type: 'string' }, { name: 'balance', type: 'number' }];

function manifest(slug: string, bulk: Record<string, unknown>) {
  return doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: apiUrl }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [{
      name: 'customers', identifier: ['id'], fields: FIELDS,
      source: { kind: 'rest', request: { method: 'GET', path: '/customers', query: {} }, records: { jsonata: 'results' } },
      writes: {
        create: { request: { method: 'POST', path: '/customers', query: {}, headers: {} } },
        bulk,
        // Never a negative balance.
        bounds: { maxRows: 1_000, valueCheck: { cel: '!has(values.balance) || values.balance >= 0' } },
      },
    }],
  });
}

// A batch of up to 100: each input carries its ref, refused ones come back under errors.
const BATCH = {
  operations: ['create', 'upsert'], size: 100,
  batch: {
    request: { method: 'POST', path: '/customers/batch', query: {}, headers: {} },
    body: { jsonata: '{"inputs": [$records.{"ref": ref, "properties": values}], "mode": $operation}' },
    result: { jsonata: '[results.{"ref": ref, "id": id}, errors.{"ref": ref, "error": message}]' },
  },
};

// An import job, as a CSV in and CSV results out, Salesforce's Bulk API in shape.
const JOB = {
  operations: ['create'], size: 10_000,
  job: {
    create: { request: { method: 'POST', path: '/jobs', query: {}, headers: {} }, body: { jsonata: '{"object": $object, "operation": $operation, "contentType": "CSV"}' }, id: { jsonata: 'id' } },
    upload: { request: { method: 'PUT', path: '/jobs/{job}/batches', query: {}, headers: {} }, format: 'csv' },
    close: { request: { method: 'PATCH', path: '/jobs/{job}', query: {}, headers: {} }, body: { jsonata: '{"state": "UploadComplete"}' } },
    wait: { request: { method: 'GET', path: '/jobs/{job}', query: {}, headers: {} }, done: { cel: 'body.state == "JobComplete" || body.state == "Failed"' },
      failed: { cel: 'body.state == "Failed"' }, intervalSeconds: 1 },
    results: [
      { request: { method: 'GET', path: '/jobs/{job}/successfulResults', query: {}, headers: { accept: 'text/csv' } }, format: 'csv', records: { jsonata: '$.{"ref": silo_ref, "id": sf__Id}' } },
      { request: { method: 'GET', path: '/jobs/{job}/failedResults', query: {}, headers: { accept: 'text/csv' } }, format: 'csv', records: { jsonata: '$.{"ref": silo_ref, "error": sf__Error}' } },
    ],
  },
};

async function connection(slug: string, bulk: Record<string, unknown>): Promise<string> {
  const gateway = cell.client('gateway');
  const keyed = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed());
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: manifest(slug, bulk) } }, keyed());
  let c = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed());
  await gateway.call(setConnectionSecrets, { params: { connectionId: c.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(c.id);
    c = await gateway.call(changeConnectionStatus, { params: { connectionId: c.id }, body: { move, version: c.version } }, cell.as(root));
  }
  return c.id;
}

const enableWrites = (id: string) => inTx(cell.app, { orgId: cell.org }, () => cell.app.query('update connect.connections set writes_enabled = true where id = $1', [id]));

before(async () => {
  const jobs = new Map<string, { state: string; rows: Record<string, string>[] }>();
  api = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const raw = Buffer.concat(chunks).toString('utf8');
      const reply = (status: number, body: unknown, type = 'application/json') => {
        res.statusCode = status;
        res.setHeader('content-type', type);
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      if (req.headers.authorization !== 'Bearer tok_valid') return reply(401, {});
      if (url.pathname === '/customers/batch' && req.method === 'POST') {
        if (busyOnce > 0) { busyOnce--; return reply(429, { message: 'slow down' }); }
        const body = JSON.parse(raw) as { inputs: { ref: string; properties: Record<string, unknown> }[] };
        const results: unknown[] = [];
        const errors: unknown[] = [];
        for (const input of body.inputs) {
          if (typeof input.properties['email'] !== 'string' || !String(input.properties['email']).includes('@')) errors.push({ ref: input.ref, message: 'INVALID_EMAIL: email is not an address' });
          else { created.push(input.properties); results.push({ ref: input.ref, id: `c${created.length}` }); }
        }
        return reply(207, { results, errors });
      }
      if (url.pathname === '/jobs' && req.method === 'POST') {
        const id = `J${jobs.size + 1}`;
        jobs.set(id, { state: 'Open', rows: [] });
        return reply(200, { id, state: 'Open', ...JSON.parse(raw) });
      }
      const job = /^\/jobs\/(J\d+)(\/.*)?$/.exec(url.pathname);
      const j = job === null ? undefined : jobs.get(job[1]!);
      if (j !== undefined) {
        const rest = job![2] ?? '';
        if (rest === '/batches' && req.method === 'PUT') {
          uploads.push({ contentType: String(req.headers['content-type']), text: raw });
          const [header, ...rows] = parseDelimitedRecords(raw, ',');
          j.rows = rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ''])));
          return reply(201, '');
        }
        if (rest === '' && req.method === 'PATCH') { j.state = 'UploadComplete'; return reply(200, { state: j.state }); }
        if (rest === '' && req.method === 'GET') {
          checks++;
          // The first look finds it still working.
          if (j.state === 'UploadComplete') { j.state = 'InProgress'; return reply(200, { state: 'InProgress' }); }
          j.state = 'JobComplete';
          return reply(200, { state: 'JobComplete', numberRecordsProcessed: j.rows.length });
        }
        const good = j.rows.filter((r) => r['email']!.includes('@'));
        const bad = j.rows.filter((r) => !r['email']!.includes('@'));
        if (rest === '/successfulResults') return reply(200, ['sf__Id,sf__Created,silo_ref,name', ...good.map((r, i) => `00Q${i},true,${r['silo_ref']},"${r['name']}"`)].join('\n'), 'text/csv');
        if (rest === '/failedResults') return reply(200, ['"sf__Error",silo_ref,name', ...bad.map((r) => `"INVALID_EMAIL:Email: invalid email address: ${r['email']}",${r['silo_ref']},"${r['name']}"`)].join('\n'), 'text/csv');
      }
      reply(404, {});
    });
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  actions = cell.client('actions');
  root = await cell.signIn('root@acme.example');
  crm = await connection('crm', BATCH);
  ledger = await connection('ledger', JOB);
});

after(async () => {
  await cell?.close();
  api?.close();
});

test('a bulk write is a REST system\'s, a batch or a job, exactly one', () => {
  const rest = manifest('x', BATCH) as Record<string, unknown>;
  assert.equal(manifestSchema.safeParse(rest).success, true);
  const both = manifest('x', { ...BATCH, job: JOB.job });
  assert.match(JSON.stringify(manifestSchema.safeParse(both).error?.issues), /a batch or a job, exactly one/);
  const sql: Record<string, unknown> = { ...(manifest('x', BATCH) as Record<string, unknown>), transport: { viaAgent: true }, protocol: { kind: 'sql', dialect: 'postgres' } };
  (sql['objects'] as Record<string, unknown>[])[0]!['source'] = { kind: 'sql', table: 'customers' };
  assert.match(JSON.stringify(manifestSchema.safeParse(sql).error?.issues), /bulk writes are a REST system's/);
});

test('a batch: every record answered by its reference, refused ones with the system\'s reason; asked to slow down, sent again', async () => {
  await assert.rejects(actions.call(bulkWrite, { body: { step: 'batch', connectionId: crm, object: 'customers', operation: 'create', records: [{ ref: 'r1', values: { name: 'A' } }] } },
    cell.as(root)), { code: 'write.not_enabled' });
  await enableWrites(crm);
  busyOnce = 1;
  const records = [
    { ref: 'r1', values: { name: 'Ada', email: 'ada@x.test', balance: 10 } },
    { ref: 'r2', values: { name: 'Bob', email: 'not-an-address', balance: 5 } },
    { ref: 'r3', values: { name: 'Cy', email: 'cy@x.test', balance: -1 } },
    { ref: 'r4', values: { name: 'Di', email: 'di@x.test' } },
  ];
  const out = await actions.call(bulkWrite, { body: { step: 'batch', connectionId: crm, object: 'customers', operation: 'create', records } }, cell.as(root));
  const by = new Map(out.outcomes.map((o) => [o.ref, o]));
  assert.deepEqual([...by.keys()].sort(), ['r1', 'r2', 'r3', 'r4']);
  assert.deepEqual([by.get('r1')!.outcome, by.get('r1')!.identifier], ['applied', 'c1']);
  assert.deepEqual([by.get('r2')!.outcome, by.get('r2')!.error], ['failed', 'INVALID_EMAIL: email is not an address']);
  assert.deepEqual([by.get('r3')!.outcome, by.get('r3')!.error], ['failed', 'write.value_check'], 'refused by the manifest\'s value check, never sent');
  assert.deepEqual([by.get('r4')!.outcome, by.get('r4')!.identifier], ['applied', 'c2']);
  assert.equal(busyOnce, 0, 'the batch the system refused for now was sent again');
  assert.equal(created.length, 2);

  await assert.rejects(actions.call(bulkWrite, { body: { step: 'batch', connectionId: crm, object: 'customers', operation: 'update', records: [{ ref: 'u', identifier: 'c1', values: {} }] } },
    cell.as(root)), { code: 'bulk.operation_undeclared' });
  await assert.rejects(actions.call(bulkWrite, { body: { step: 'batch', connectionId: crm, object: 'customers', operation: 'create', records: [{ ref: 'z', values: { colour: 'red' } }] } },
    cell.as(root)), { code: 'write.field_unknown' });
  await assert.rejects(actions.call(bulkWrite, { body: { step: 'batch', connectionId: crm, object: 'customers', operation: 'create',
    records: Array.from({ length: 101 }, (_, i) => ({ ref: `x${i}`, values: {} })) } }, cell.as(root)), { code: 'bulk.size' });
  await assert.rejects(actions.call(bulkWrite, { body: { step: 'start', connectionId: crm, object: 'customers', operation: 'create', records: [{ ref: 'r', values: {} }] } },
    cell.as(root)), { code: 'bulk.not_a_job' });
});

test('an import job: started with its records uploaded as CSV, checked until done, its outcomes read back by reference', async () => {
  await enableWrites(ledger);
  const records = Array.from({ length: 1_200 }, (_, i) => ({ ref: `L${i}`, values: { name: i === 7 ? 'Smith, "Jo"' : `Account ${i}`, email: i % 100 === 0 ? 'none' : `a${i}@x.test`, balance: i } }));
  const started = await actions.call(bulkWrite, { body: { step: 'start', connectionId: ledger, object: 'customers', operation: 'create', records } }, cell.as(root));
  assert.equal(started.job, 'J1');
  assert.deepEqual(started.outcomes, [], 'nothing refused before it was sent');
  assert.equal(uploads[0]!.contentType, 'text/csv');
  const lines = uploads[0]!.text.trim().split('\n');
  assert.equal(lines[0], 'silo_ref,name,email,balance', 'Silo\'s reference first, then the object\'s fields in its order');
  assert.equal(lines.length, 1_201);
  assert.ok(lines.includes('L7,"Smith, ""Jo""",a7@x.test,7'), 'quoted as CSV quotes');

  const first = await actions.call(bulkWrite, { body: { step: 'check', connectionId: ledger, object: 'customers', job: 'J1' } }, cell.as(root));
  assert.equal(first.state, 'running');
  const second = await actions.call(bulkWrite, { body: { step: 'check', connectionId: ledger, object: 'customers', job: 'J1' } }, cell.as(root));
  assert.equal(second.state, 'done');
  assert.equal(checks, 2);
  const results = await actions.call(bulkWrite, { body: { step: 'results', connectionId: ledger, object: 'customers', job: 'J1' } }, cell.as(root));
  assert.equal(results.outcomes.length, 1_200);
  const by = new Map(results.outcomes.map((o) => [o.ref, o]));
  assert.equal(by.get('L1')!.outcome, 'applied');
  assert.match(by.get('L1')!.identifier!, /^00Q/);
  assert.deepEqual([by.get('L100')!.outcome, by.get('L100')!.error], ['failed', 'INVALID_EMAIL:Email: invalid email address: none']);
  assert.equal(results.outcomes.filter((o) => o.outcome === 'failed').length, 12);
  await assert.rejects(actions.call(bulkWrite, { body: { step: 'batch', connectionId: ledger, object: 'customers', operation: 'create', records: [{ ref: 'r', values: {} }] } },
    cell.as(root)), { code: 'bulk.not_a_batch' });
});
