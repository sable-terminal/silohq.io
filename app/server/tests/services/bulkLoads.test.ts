// Bulk loads end to end (D438): an old CRM's customers into a new ERP, through the ERP's batch interface, approved once
// by two people under the target's bulk guardrails (never the person who asked), run a page at a time in key order,
// its failures kept with the ERP's reasons, and the migration check it names run when it ends; the same into a system
// that runs import jobs, and into one with only its ordinary writes. Waiting, a load is stopped at once; a preview maps
// the first records without writing anything.
// Real processes: credential, policy, auth, connect-registry, connect-runtime, approvals, actions (its jobs and its
// approval watcher) and resolution.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import {
  cancelBulkLoad, createBulkLoad, getBulkLoad, listBulkLoadOutcomes, previewBulkLoad, startBulkLoad, withdrawBulkLoad, type BulkLoadDefinitionInput, type BulkLoadView,
} from '../../src/contracts/actions/bulkLoad.contract.ts';
import { decideApproval, getChain } from '../../src/contracts/approvals/approval.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { createMigrationCheck, getMigrationCheckRun, listMigrationCheckDifferences } from '../../src/contracts/resolution/migrationCheck.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { service as conformanceService } from '../../src/routes/conformance/index.route.ts';
import { runWriteClass } from '../../src/contracts/conformance/writeClass.contract.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { mapRecord } from '../../src/services/actions/bulkLoads.service.ts';
import { parseDelimitedRecords } from '../../src/utils/delimited.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { freePort } from './writeback.helper.ts';

type Rec = Record<string, string | number | null | undefined>;
const pad = (n: number) => String(n).padStart(6, '0');
// The old CRM: 2,500 customers, every hundredth with no email address (the ERP refuses those), and one with no number.
const CRM: Rec[] = [
  ...Array.from({ length: 2_500 }, (_, k) => ({ id: `c${k + 1}`, cust_no: pad(k + 1), name: `Customer ${k + 1}`, email: (k + 1) % 100 === 0 ? 'none' : `c${k + 1}@x.test`, balance: k, status: k % 2 === 0 ? 'O' : 'C' })),
  { id: 'c-nokey', cust_no: null, name: 'Walk-in', email: 'w@x.test', balance: 1, status: 'O' },
];
const ERP = new Map<string, Rec>();
const PLAIN: Rec[] = [];
const jobs = new Map<string, { state: string; rows: Record<string, string>[] }>();

let api: Server;
let apiUrl: string;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let approver: Signed;
let second: Signed;
let crm: string;
let erp: string;
let sf: string;
let plain: string;
/** The first load's check and the run it made when the load ended (ENG-558 loads what that run found missing). */
let firstCheck = { checkId: '', runId: '' };
/** ENG-557: loads later withdrawn: the missing ones loaded into the ERP, and the one into the sales cloud (which does not delete). */
let missingLoadId = '';
let jobLoadId = '';
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const FIELDS = (names: string[]) => names.map((name) => ({ name, type: name === 'balance' ? 'number' : 'string' }));

/** Reads in key order, filtered by key, a page at a time, as a system that sorts and pages does. */
const keyed_read = (key: string, identifier: string) => ({
  filters: [
    { field: key, ops: ['gte', 'is_not_null', 'is_null', 'eq'],
      patch: { cel: 'op == "gte" ? {"query": {"from": string(value)}} : op == "is_not_null" ? {"query": {"keyed": "yes"}} : op == "is_null" ? {"query": {"keyed": "no"}} : {"query": {"key": string(value)}}' } },
    { field: identifier, ops: ['eq'], patch: { cel: '{"query": {"id": string(value)}}' } },
  ],
  sort: [{ field: key, patch: { cel: '{"query": {"sort": direction}}' }, directions: ['asc'] }],
  limit: { patch: { cel: '{"query": {"limit": string(limit)}}' } },
});

function manifest(slug: string, object: Record<string, unknown>) {
  return doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: apiUrl }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects: [object],
  });
}

async function connection(slug: string, object: Record<string, unknown>, writes = false): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: manifest(slug, object) } }, keyed(root));
  let c = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: c.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(c.id);
    c = await gateway.call(changeConnectionStatus, { params: { connectionId: c.id }, body: { move, version: c.version } }, cell.as(root));
  }
  if (writes) await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('update connect.connections set writes_enabled = true where id = $1', [c.id]));
  return c.id;
}

async function until(loadId: string, done: (l: BulkLoadView) => boolean, seconds = 90): Promise<BulkLoadView> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const l = await gateway.call(getBulkLoad, { params: { loadId } }, cell.as(root));
    if (done(l)) return l;
    if (Date.now() > deadline) assert.fail(`the load did not get there (${l.status}, ${l.stage}, ${l.failureCode})`);
    await sleep(200);
  }
}

/** Approvers approve exactly the load they read, as many as its chain needs; then the person who asked starts it. */
async function approve(l: BulkLoadView): Promise<void> {
  for (const who of [approver, second]) {
    const chain = await gateway.call(getChain, { params: { chainId: l.approvalChainId! } }, cell.as(approver));
    if (chain.status !== 'pending') break;
    await gateway.call(decideApproval, { params: { chainId: l.approvalChainId! }, body: { decision: 'approved', diffHash: l.documentHash! } }, cell.as(who));
  }
  await until(l.id, (x) => x.status === 'approved');
  const started = await gateway.call(startBulkLoad, { params: { loadId: l.id } }, cell.as(root));
  assert.equal(started.status, 'approved');
}

const ERP_DEFINITION = (): BulkLoadDefinitionInput => ({
  from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no' },
  to: { label: 'New ERP', connectionId: erp, object: 'customers' },
  operation: 'create',
  mapping: [
    { to: 'legacy_id', template: 'A-{cust_no}' }, { to: 'name', from: 'name' }, { to: 'email', from: 'email' }, { to: 'balance', from: 'balance' },
    { to: 'status', from: 'status', map: { O: 'Open', C: 'Closed' } }, { to: 'source', value: 'crm-migration' },
  ],
});

before(async () => {
  api = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      const raw = Buffer.concat(chunks).toString('utf8');
      const q = Object.fromEntries(url.searchParams);
      const reply = (status: number, body: unknown, type = 'application/json') => {
        res.statusCode = status;
        res.setHeader('content-type', type);
        res.end(typeof body === 'string' ? body : JSON.stringify(body));
      };
      if (req.headers.authorization !== 'Bearer tok_valid') return reply(401, {});
      const list = (rows: Rec[], key: string) => {
        let out = rows;
        if (q['keyed'] === 'yes') out = out.filter((r) => r[key] !== null && r[key] !== undefined);
        if (q['keyed'] === 'no') out = out.filter((r) => r[key] === null || r[key] === undefined);
        if (q['from'] !== undefined) out = out.filter((r) => r[key] !== null && String(r[key]) >= q['from']!);
        if (q['key'] !== undefined) out = out.filter((r) => r[key] === q['key']);
        if (q['id'] !== undefined) out = out.filter((r) => r['id'] === q['id']);
        if (q['sort'] === 'asc') out = [...out].sort((x, y) => (String(x[key]) < String(y[key]) ? -1 : String(x[key]) > String(y[key]) ? 1 : 0));
        if (q['limit'] !== undefined) out = out.slice(0, Number(q['limit']));
        return reply(200, { results: out });
      };
      if (url.pathname === '/crm/customers' && req.method === 'GET') return list(CRM, 'cust_no');
      if (url.pathname === '/erp/customers' && req.method === 'GET') return list([...ERP.values()], 'legacy_id');
      if (url.pathname === '/erp/customers' && req.method === 'POST') {
        const body = JSON.parse(raw) as Rec;
        const id = `e${ERP.size + 1}`;
        ERP.set(String(body['legacy_id']), { id, ...body });
        return reply(201, { id });
      }
      const one = /^\/erp\/customers\/(e\d+)$/.exec(url.pathname);
      if (one !== null && req.method === 'PATCH') {
        const found = [...ERP.values()].find((r) => r['id'] === one[1]);
        if (found === undefined) return reply(404, {});
        Object.assign(found, JSON.parse(raw) as Rec);
        return reply(200, { id: one[1] });
      }
      if (one !== null && req.method === 'DELETE') {
        const found = [...ERP.entries()].find(([, r]) => r['id'] === one[1]);
        if (found === undefined) return reply(404, {});
        ERP.delete(found[0]);
        return reply(204, '');
      }
      if (url.pathname === '/erp/customers/batch' && req.method === 'POST') {
        const body = JSON.parse(raw) as { inputs: { ref: string; properties: Rec }[] };
        const results: unknown[] = [];
        const errors: unknown[] = [];
        for (const input of body.inputs) {
          if (!String(input.properties['email']).includes('@')) { errors.push({ ref: input.ref, message: 'INVALID_EMAIL: email is not an address' }); continue; }
          const id = `e${ERP.size + 1}`;
          ERP.set(String(input.properties['legacy_id']), { id, ...input.properties });
          results.push({ ref: input.ref, id });
        }
        return reply(207, { results, errors });
      }
      if (url.pathname === '/plain/customers' && req.method === 'POST') {
        const body = JSON.parse(raw) as Rec;
        PLAIN.push(body);
        return reply(201, { id: `p${PLAIN.length}` });
      }
      if (url.pathname === '/sf/jobs' && req.method === 'POST') {
        const id = `J${jobs.size + 1}`;
        jobs.set(id, { state: 'Open', rows: [] });
        return reply(200, { id });
      }
      const job = /^\/sf\/jobs\/(J\d+)(\/.*)?$/.exec(url.pathname);
      const j = job === null ? undefined : jobs.get(job[1]!);
      if (j !== undefined) {
        const rest = job![2] ?? '';
        if (rest === '/batches') {
          const [header, ...rows] = parseDelimitedRecords(raw, ',');
          j.rows = rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ''])));
          return reply(201, '');
        }
        if (rest === '' && req.method === 'PATCH') { j.state = 'UploadComplete'; return reply(200, {}); }
        if (rest === '' && req.method === 'GET') { j.state = j.state === 'UploadComplete' ? 'InProgress' : 'JobComplete'; return reply(200, { state: j.state }); }
        const good = j.rows.filter((r) => r['email']!.includes('@'));
        const bad = j.rows.filter((r) => !r['email']!.includes('@'));
        if (rest === '/successfulResults') return reply(200, ['sf__Id,silo_ref', ...good.map((r, i) => `00Q${i},${r['silo_ref']}`)].join('\n'), 'text/csv');
        if (rest === '/failedResults') return reply(200, ['sf__Error,silo_ref', ...bad.map((r) => `INVALID_EMAIL,${r['silo_ref']}`)].join('\n'), 'text/csv');
      }
      reply(404, {});
    });
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  // ENG-559: the organisation model a matching load finds the same customer by (before resolution, which reads it).
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  // D439: the write test, which tries a bulk interface before a load may use it.
  await cell.start(conformanceService, 'conformance', 'test_app');
  // actions and approvals call each other: each is told the other's address.
  const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
  await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
  await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort), SERVICE_URL_ACTIONS: `http://127.0.0.1:${actionsPort}` });
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  approver = await cell.member('approver@acme.example', 'Super admin');
  second = await cell.member('second@acme.example', 'Super admin');

  crm = await connection('old-crm', {
    name: 'customers', identifier: ['id'], fields: FIELDS(['id', 'cust_no', 'name', 'email', 'balance', 'status']),
    source: { kind: 'rest', request: { method: 'GET', path: '/crm/customers', query: {} }, records: { jsonata: 'results' } }, pushdown: keyed_read('cust_no', 'id'),
  });
  const erpFields = FIELDS(['id', 'legacy_id', 'name', 'email', 'balance', 'status', 'source']);
  erp = await connection('new-erp', {
    name: 'customers', identifier: ['id'], fields: erpFields,
    source: { kind: 'rest', request: { method: 'GET', path: '/erp/customers', query: {} }, records: { jsonata: 'results' } }, pushdown: keyed_read('legacy_id', 'id'),
    writes: {
      create: { request: { method: 'POST', path: '/erp/customers', query: {}, headers: {} }, result: { jsonata: 'id' } },
      update: { request: { method: 'PATCH', path: '/erp/customers/{identifier}', query: {}, headers: {} } },
      delete: { request: { method: 'DELETE', path: '/erp/customers/{identifier}', query: {}, headers: {} } },
      bulk: {
        operations: ['create'], size: 1_000,
        batch: {
          request: { method: 'POST', path: '/erp/customers/batch', query: {}, headers: {} },
          body: { jsonata: '{"inputs": [$records.{"ref": ref, "properties": values}]}' },
          result: { jsonata: '[results.{"ref": ref, "id": id}, errors.{"ref": ref, "error": message}]' },
        },
      },
      bounds: { maxRows: 1_000 },
    },
  }, true);
  sf = await connection('sales-cloud', {
    name: 'contacts', identifier: ['id'], fields: FIELDS(['id', 'name', 'email']),
    source: { kind: 'rest', request: { method: 'GET', path: '/sf/contacts', query: {} }, records: { jsonata: 'results' } },
    writes: {
      create: { request: { method: 'POST', path: '/sf/contacts', query: {}, headers: {} } },
      bulk: {
        operations: ['create'], size: 10_000,
        job: {
          create: { request: { method: 'POST', path: '/sf/jobs', query: {}, headers: {} }, body: { jsonata: '{"object": $object, "operation": $operation}' }, id: { jsonata: 'id' } },
          upload: { request: { method: 'PUT', path: '/sf/jobs/{job}/batches', query: {}, headers: {} }, format: 'csv' },
          close: { request: { method: 'PATCH', path: '/sf/jobs/{job}', query: {}, headers: {} }, body: { jsonata: '{"state": "UploadComplete"}' } },
          wait: { request: { method: 'GET', path: '/sf/jobs/{job}', query: {}, headers: {} }, done: { cel: 'body.state == "JobComplete"' }, intervalSeconds: 1 },
          results: [
            { request: { method: 'GET', path: '/sf/jobs/{job}/successfulResults', query: {}, headers: {} }, format: 'csv', records: { jsonata: '$.{"ref": silo_ref, "id": sf__Id}' } },
            { request: { method: 'GET', path: '/sf/jobs/{job}/failedResults', query: {}, headers: {} }, format: 'csv', records: { jsonata: '$.{"ref": silo_ref, "error": sf__Error}' } },
          ],
        },
      },
      bounds: { maxRows: 1_000 },
    },
  }, true);
  await cell.passBulkWriteTest(sf, 'contacts');
  plain = await connection('plain-crm', {
    name: 'customers', identifier: ['id'], fields: FIELDS(['id', 'name', 'email']),
    source: { kind: 'rest', request: { method: 'GET', path: '/plain/customers', query: {} }, records: { jsonata: 'results' } },
    writes: { create: { request: { method: 'POST', path: '/plain/customers', query: {}, headers: {} }, result: { jsonata: 'id' } }, bounds: { maxRows: 1_000 } },
  }, true);
  for (const who of [approver, second]) {
    for (const id of [crm, erp, sf, plain]) {
      await gateway.call(grantConnection, { body: { connectionId: id, grantee: { kind: 'membership', id: who.membershipId }, access: 'read' } }, keyed(root));
    }
  }
});

after(async () => {
  await cell?.close();
  api?.close();
});

test('a record mapped: from a field, a template, a fixed value, an old code as the new system writes it', () => {
  assert.deepEqual(mapRecord([
    { to: 'legacy_id', template: 'A-{cust_no}', map: {} }, { to: 'status', from: 'status', map: { O: 'Open' } }, { to: 'source', value: 'migration', map: {} },
    { to: 'missing', from: 'nothing', map: {} },
  ], { cust_no: '000042', status: 'O' }), { legacy_id: 'A-000042', status: 'Open', source: 'migration', missing: null });
});

test('a load into a new ERP: counted, approved by two people (never the asker), run in key order, failures kept, its check run', async () => {
  const check = await gateway.call(createMigrationCheck, { body: { name: 'CRM into ERP', definition: {
    from: [{ label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no', keyPrefix: 'A-' }],
    to: { label: 'New ERP', connectionId: erp, object: 'customers', key: 'legacy_id' },
  } } }, keyed(root));
  // Its bulk interface is used only once the write test has written, read back and removed a record through it.
  assert.equal((await gateway.call(previewBulkLoad, { body: { definition: ERP_DEFINITION() } }, cell.as(root))).via, 'writes');
  const tested = await gateway.call(runWriteClass, { params: { connectionId: erp }, body: {
    object: 'customers', create: { legacy_id: 'WT-1', name: 'Write test', email: 'wt@x.test', balance: 1, status: 'Open', source: 'test' },
  } }, cell.as(root));
  assert.deepEqual(tested.tests.map((t) => [t.id, t.outcome]), [
    ['write_verify_undo.create.customers', 'passed'], ['write_verify_undo.update.customers', 'not_applicable'], ['write_verify_undo.undo.customers', 'passed'],
    ['write_verify_undo.bulk_create.customers', 'passed'], ['write_verify_undo.bulk_undo.customers', 'passed'],
  ]);
  assert.equal(ERP.size, 0, 'the test records removed');
  const preview = await gateway.call(previewBulkLoad, { body: { definition: ERP_DEFINITION() } }, cell.as(root));
  assert.equal(preview.via, 'batch');
  assert.deepEqual(preview.records[0], { identifier: 'c1', values: { legacy_id: 'A-000001', name: 'Customer 1', email: 'c1@x.test', balance: 0, status: 'Open', source: 'crm-migration' } });
  assert.equal(ERP.size, 0, 'a preview writes nothing');

  const made = await gateway.call(createBulkLoad, { body: { name: 'Customers into the ERP', definition: { ...ERP_DEFINITION(), checkId: check.id } } }, keyed(root));
  assert.equal(made.status, 'counting');
  const waiting = await until(made.id, (l) => l.status === 'awaiting_approval');
  assert.equal(waiting.recordsCounted, 2_500, 'the record with no key is not loaded, and not counted');
  assert.match(waiting.documentHash!, /^[0-9a-f]{64}$/);
  const chain = await gateway.call(getChain, { params: { chainId: waiting.approvalChainId! } }, cell.as(approver));
  assert.deepEqual([chain.subjectKind, chain.riskClass, chain.approvalsRequired], ['bulk_load', 'bulk', 2], 'the bulk guardrails: two approvers at 100 or more');
  await assert.rejects(gateway.call(decideApproval, { params: { chainId: waiting.approvalChainId! }, body: { decision: 'approved', diffHash: waiting.documentHash! } }, cell.as(root)),
    (e: { code?: string }) => /approval\./.test(e.code ?? ''), 'the person who asked never approves their own load');
  assert.equal(ERP.size, 0, 'nothing is written before it is approved');
  await assert.rejects(gateway.call(startBulkLoad, { params: { loadId: made.id } }, cell.as(root)), { code: 'load.not_startable' });
  await approve(waiting);

  const done = await until(made.id, (l) => l.status === 'completed' || l.status === 'failed');
  assert.equal(done.status, 'completed', String(done.failureCode));
  assert.deepEqual(done.progress, { read: 2_500, sent: 2_500, applied: 2_475, failed: 25, unknown: 0 });
  assert.equal(ERP.size, 2_475);
  assert.deepEqual(ERP.get('A-000002'), { id: ERP.get('A-000002')!.id, legacy_id: 'A-000002', name: 'Customer 2', email: 'c2@x.test', balance: 1, status: 'Closed', source: 'crm-migration' });
  const failed = await gateway.call(listBulkLoadOutcomes, { params: { loadId: made.id }, query: { after: -1, limit: 100 } }, cell.as(root));
  assert.equal(failed.outcomes.length, 25);
  assert.deepEqual(failed.outcomes[0], { seq: 0, outcome: 'failed', identifier: 'c100', reason: 'INVALID_EMAIL: email is not an address' });

  // The check it names, run as the person who asked: the 25 the ERP refused are not in the new system.
  assert.ok(done.checkRunId !== null);
  let run = await gateway.call(getMigrationCheckRun, { params: { runId: done.checkRunId! } }, cell.as(root));
  for (let i = 0; i < 300 && (run.status === 'queued' || run.status === 'running'); i++) {
    await sleep(200);
    run = await gateway.call(getMigrationCheckRun, { params: { runId: done.checkRunId! } }, cell.as(root));
  }
  assert.equal(run.status, 'completed', String(run.failureCode));
  assert.equal(run.result!.differences.onlyOld, 25);
  assert.equal(run.result!.differences.onlyNew, 0);
  firstCheck = { checkId: check.id, runId: run.id };
});

test('only what the check found missing (ENG-558): put right, the 25 the ERP refused are loaded, and the check then finds none missing', async () => {
  // Put right in the old CRM for this test only: the later tests load the CRM as it was.
  const putRight = CRM.filter((c) => c['email'] === 'none');
  for (const c of putRight) c['email'] = `${String(c['id'])}@x.test`;
  try {
    await missingLoaded();
  } finally {
    for (const c of putRight) c['email'] = 'none';
  }
});

async function missingLoaded(): Promise<void> {
  const definition = (): BulkLoadDefinitionInput => ({ ...ERP_DEFINITION(), from: { ...ERP_DEFINITION().from, missing: { checkRunId: firstCheck.runId } }, checkId: firstCheck.checkId });
  const preview = await gateway.call(previewBulkLoad, { body: { definition: definition() } }, cell.as(root));
  const listed = await gateway.call(listMigrationCheckDifferences, { params: { runId: firstCheck.runId }, query: { kind: 'only_old', after: -1, limit: 5 } }, cell.as(root));
  assert.deepEqual(preview.records.map((x) => x.identifier), listed.differences.map((x) => x.identifier), 'the records the check found missing, in its order');
  assert.ok(preview.records.every((x) => /^c\d+00$/.test(x.identifier)));
  await assert.rejects(gateway.call(createBulkLoad, { body: { name: 'Elsewhere', definition: { ...definition(), to: { label: 'Plain CRM', connectionId: plain, object: 'customers' },
    mapping: [{ to: 'name', from: 'name' }] } } }, keyed(root)), { code: 'load.check_target_differs' }, 'missing from the new ERP, not from another system');

  const made = await gateway.call(createBulkLoad, { body: { name: 'The ones the ERP refused', definition: definition() } }, keyed(root));
  missingLoadId = made.id;
  const waiting = await until(made.id, (l) => l.status === 'awaiting_approval');
  assert.equal(waiting.recordsCounted, 25, 'what the check found missing, not the whole CRM');
  assert.deepEqual(waiting.missing, { gone: 0, partial: false });
  await approve(waiting);
  const done = await until(made.id, (l) => l.status === 'completed' || l.status === 'failed');
  assert.equal(done.status, 'completed', String(done.failureCode));
  assert.deepEqual(done.progress, { read: 25, sent: 25, applied: 25, failed: 0, unknown: 0 });
  assert.equal(ERP.size, 2_500);
  assert.equal(ERP.get('A-000100')?.['email'], 'c100@x.test');

  let run = await gateway.call(getMigrationCheckRun, { params: { runId: done.checkRunId! } }, cell.as(root));
  for (let i = 0; i < 300 && (run.status === 'queued' || run.status === 'running'); i++) {
    await sleep(200);
    run = await gateway.call(getMigrationCheckRun, { params: { runId: done.checkRunId! } }, cell.as(root));
  }
  assert.equal(run.status, 'completed', String(run.failureCode));
  assert.equal(run.result!.differences.onlyOld, 0, 'nothing missing now');
}

test('a load into a system that runs import jobs: started, waited on, every outcome read back', async () => {
  const made = await gateway.call(createBulkLoad, { body: { name: 'Contacts into the sales cloud', definition: {
    from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no', filters: [{ field: 'cust_no', op: 'gte', value: '001300' }] },
    to: { label: 'Sales cloud', connectionId: sf, object: 'contacts' }, operation: 'create',
    mapping: [{ to: 'name', from: 'name' }, { to: 'email', from: 'email' }],
  } } }, keyed(root));
  jobLoadId = made.id;
  const waiting = await until(made.id, (l) => l.status === 'awaiting_approval');
  assert.equal(waiting.via, 'job');
  assert.equal(waiting.recordsCounted, 1_201);
  await approve(waiting);
  const done = await until(made.id, (l) => l.status === 'completed' || l.status === 'failed');
  assert.equal(done.status, 'completed', String(done.failureCode));
  assert.deepEqual(done.progress, { read: 1_201, sent: 1_201, applied: 1_188, failed: 13, unknown: 0 }, 'every hundredth (1,300 to 2,500) has no email address');
  assert.equal(jobs.size, 1, 'one job for the lot, within its size');
});

test('a load that stopped (its session ended) carries on from where it got: nothing before its kept place is sent again', async () => {
  const made = await gateway.call(createBulkLoad, { body: { name: 'Carried on', definition: {
    from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no', filters: [{ field: 'cust_no', op: 'gte', value: '002300' }] },
    to: { label: 'Sales cloud', connectionId: sf, object: 'contacts' }, operation: 'create', mapping: [{ to: 'name', from: 'name' }, { to: 'email', from: 'email' }],
  } } }, keyed(root));
  const waiting = await until(made.id, (l) => l.status === 'awaiting_approval');
  for (const who of [approver, second]) {
    await gateway.call(decideApproval, { params: { chainId: waiting.approvalChainId! }, body: { decision: 'approved', diffHash: waiting.documentHash! } }, cell.as(who));
  }
  await until(made.id, (l) => l.status === 'approved');
  // As a load whose session ended after it sent up to 002400 is left.
  await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    `update action.bulk_loads set status = 'failed', failure_code = 'jobs.session_ended', finished_at = now(), started_at = now(),
       cursor = '{"after": "002400", "atKey": ["c2400"]}', progress = progress || '{"read": 101, "sent": 101, "applied": 100, "failed": 1}' where id = $1`, [made.id]));
  const before = jobs.size;
  await gateway.call(startBulkLoad, { params: { loadId: made.id } }, cell.as(root));
  const done = await until(made.id, (l) => l.status === 'completed' || l.status === 'failed');
  assert.equal(done.status, 'completed', String(done.failureCode));
  assert.equal(jobs.size, before + 1);
  assert.deepEqual(jobs.get(`J${jobs.size}`)!.rows.map((r) => r['silo_ref']).slice(0, 2), ['c2401', 'c2402'], 'carried on after the last record sent');
  assert.equal(jobs.get(`J${jobs.size}`)!.rows.length, 100);
  assert.deepEqual(done.progress, { read: 201, sent: 201, applied: 199, failed: 2, unknown: 0 });
});

test('a load into a system with only its ordinary writes; a waiting load stopped at once; refusals said before anything is asked', async () => {
  const made = await gateway.call(createBulkLoad, { body: { name: 'A few into the plain CRM', definition: {
    from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no', filters: [{ field: 'cust_no', op: 'gte', value: '002490' }] },
    to: { label: 'Plain CRM', connectionId: plain, object: 'customers' }, operation: 'create',
    mapping: [{ to: 'name', from: 'name' }, { to: 'email', from: 'email' }],
  } } }, keyed(root));
  const waiting = await until(made.id, (l) => l.status === 'awaiting_approval');
  assert.deepEqual([waiting.via, waiting.recordsCounted], ['writes', 11]);
  await approve(waiting);
  const done = await until(made.id, (l) => l.status === 'completed' || l.status === 'failed');
  assert.equal(done.status, 'completed', String(done.failureCode));
  assert.equal(done.progress.applied, 11);
  assert.equal(PLAIN.length, 11);

  const stopped = await gateway.call(createBulkLoad, { body: { name: 'Stopped', definition: ERP_DEFINITION() } }, keyed(root));
  await until(stopped.id, (l) => l.status === 'awaiting_approval');
  const cancelled = await gateway.call(cancelBulkLoad, { params: { loadId: stopped.id } }, cell.as(root));
  assert.equal(cancelled.status, 'cancelled');

  const upsert = { ...ERP_DEFINITION(), operation: 'upsert' as const };
  await assert.rejects(gateway.call(createBulkLoad, { body: { name: 'Upsert', definition: upsert } }, keyed(root)), { code: 'load.target_cannot_write' });
  const typo = ERP_DEFINITION();
  typo.mapping[1] = { to: 'nmae', from: 'name' };
  await assert.rejects(gateway.call(createBulkLoad, { body: { name: 'Typo', definition: typo } }, keyed(root)), { code: 'load.field_unknown' });
  await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('update connect.connections set writes_enabled = false where id = $1', [plain]));
  await assert.rejects(gateway.call(createBulkLoad, { body: { name: 'No writes', definition: {
    from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no' }, to: { label: 'Plain CRM', connectionId: plain, object: 'customers' },
    operation: 'create', mapping: [{ to: 'name', from: 'name' }],
  } } }, keyed(root)), { code: 'write.not_enabled' });
});

test('ENG-557: what a load created, withdrawn: counted, approved as one write, deleted from the new system through its own delete', async () => {
  const original = await gateway.call(getBulkLoad, { params: { loadId: missingLoadId } }, cell.as(root));
  assert.equal(original.created, 25, 'each record it created kept by the ERP\'s identifier');
  assert.equal(original.withdrawal, null);
  assert.equal(ERP.size, 2_500);
  const asked = await gateway.call(withdrawBulkLoad, { params: { loadId: missingLoadId } }, keyed(root));
  assert.deepEqual([asked.withdraws, asked.name, asked.status], [missingLoadId, 'Withdraw: The ones the ERP refused', 'counting']);
  await assert.rejects(gateway.call(withdrawBulkLoad, { params: { loadId: missingLoadId } }, keyed(root)), { code: 'load.already_withdrawn' });
  await assert.rejects(gateway.call(withdrawBulkLoad, { params: { loadId: jobLoadId } }, keyed(root)), { code: 'load.target_cannot_delete' },
    'the sales cloud does not delete: what was loaded there stays');

  const waiting = await until(asked.id, (l) => l.status === 'awaiting_approval');
  assert.equal(waiting.recordsCounted, 25, 'what its load created, not the source');
  const chain = await gateway.call(getChain, { params: { chainId: waiting.approvalChainId! } }, cell.as(approver));
  assert.deepEqual([chain.subjectKind, chain.riskClass], ['bulk_load', 'bulk']);
  assert.equal(ERP.size, 2_500, 'nothing is deleted before it is approved');
  await approve(waiting);
  const done = await until(asked.id, (l) => l.status === 'completed' || l.status === 'failed');
  assert.equal(done.status, 'completed', String(done.failureCode));
  assert.deepEqual(done.progress, { read: 25, sent: 25, applied: 25, failed: 0, unknown: 0 });
  assert.equal(ERP.size, 2_475);
  assert.equal(ERP.get('A-000100'), undefined, 'the records it created are gone');
  assert.ok(ERP.get('A-000001') !== undefined, 'the first load\'s records stay');
  const after = await gateway.call(getBulkLoad, { params: { loadId: missingLoadId } }, cell.as(root));
  assert.deepEqual(after.withdrawal, { id: asked.id, status: 'completed' });
  await assert.rejects(gateway.call(startBulkLoad, { params: { loadId: missingLoadId } }, cell.as(root)), { code: 'load.withdrawn' });
});

test('ENG-559: matched through the organisation model: a customer already in the ERP (by email) is updated there, or left as it is; a new one is created', async () => {
  // The organisation model: a customer is the same in the old CRM and the new ERP by their email.
  const branch = await gateway.call(openBranch, { body: { name: 'customers' } }, keyed(approver));
  const m = (connectionId: string, fieldPath: string) => ({ connectionId, sourceObject: 'customers', fieldPath });
  await gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'customer' }, body: {
    displayName: 'Customer', pluralName: 'Customers',
    contributingObjects: [{ connectionId: crm, sourceObject: 'customers', identifierFieldPath: 'id' }, { connectionId: erp, sourceObject: 'customers', identifierFieldPath: 'id' }],
    properties: [
      { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m(crm, 'name'), m(erp, 'name')] },
      { apiName: 'email', displayName: 'Email', dataType: 'string', mappings: [m(crm, 'email'), m(erp, 'email')] },
    ],
    title: 'name', matchKeys: [{ property: 'email', normalisation: 'value.trim()' }],
  } as never }, keyed(approver));
  const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Customers' } }, keyed(approver));
  await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
  await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));

  // One customer the ERP has never had; nine it has (loaded earlier, the same email).
  CRM.push({ id: 'c-new', cust_no: '009999', name: 'Customer New', email: 'new@x.test', balance: 1, status: 'O' });
  const definition = (found: 'update' | 'skip'): BulkLoadDefinitionInput => ({
    from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no',
      filters: [{ field: 'cust_no', op: 'gte', value: '002491' }, { field: 'email', op: 'ne', value: 'none' }] },
    to: { label: 'New ERP', connectionId: erp, object: 'customers' }, operation: 'create', match: { found },
    mapping: [{ to: 'legacy_id', template: 'A-{cust_no}' }, { to: 'name', template: 'Renamed {name}' }, { to: 'email', from: 'email' }],
  });
  const before = ERP.size;
  const run = async (found: 'update' | 'skip') => {
    const made = await gateway.call(createBulkLoad, { body: { name: `Matched, ${found}`, definition: definition(found) } }, keyed(root));
    const waiting = await until(made.id, (l) => l.status === 'awaiting_approval');
    assert.equal(waiting.recordsCounted, 10);
    await approve(waiting);
    const done = await until(made.id, (l) => l.status === 'completed' || l.status === 'failed');
    assert.equal(done.status, 'completed', String(done.failureCode));
    return done;
  };
  const updated = await run('update');
  assert.deepEqual(updated.matched, { indexed: before, updated: 9, skipped: 0 }, 'the ERP read and resolved as it started; the nine found there updated');
  assert.deepEqual(updated.progress, { read: 10, sent: 10, applied: 10, failed: 0, unknown: 0 });
  assert.equal(updated.created, 1, 'only the new one is kept as created: a withdrawal never deletes what was there before');
  assert.equal(ERP.size, before + 1);
  assert.equal(ERP.get('A-002491')?.['name'], 'Renamed Customer 2491', 'updated in place, not created again');
  assert.equal(ERP.get('A-009999')?.['email'], 'new@x.test');

  const skipped = await run('skip');
  assert.deepEqual(skipped.matched, { indexed: before + 1, updated: 0, skipped: 10 }, 'every one of them is there now');
  assert.equal(skipped.progress.applied, 0);
  assert.equal(ERP.size, before + 1);

  await assert.rejects(gateway.call(createBulkLoad, { body: { name: 'Nowhere to match', definition: {
    from: { label: 'Old CRM', connectionId: crm, object: 'customers', key: 'cust_no' }, to: { label: 'Plain CRM', connectionId: plain, object: 'customers' },
    operation: 'create', match: { found: 'skip' }, mapping: [{ to: 'name', from: 'name' }],
  } } }, keyed(root)), (e: { code?: string }) => e.code === 'load.no_shared_type' || e.code === 'write.not_enabled');
});
