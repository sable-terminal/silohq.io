// Large masters (found by the 1 million-record run, ENG-651).
//
// ENG-658: a master larger than discovery reads (6,000 parts; 5,000 records are read) still has its links found: the
// values not among the records read are looked up in it by value, and the fingerprint index keeps its keys in full.
//
// ENG-659: two systems referring to one large master are not one kind of record.
//
// A supplier master of 1,800 suppliers. A calibration register and a shift rota each refer to suppliers by supplier_code,
// and as the master is large, no code repeats in either: a field named for an identity, distinct in every row read.
// Before, the rota was taken for the register's kind of record (its supplier codes held there), a join that changes an
// existing type, so the whole draft waited for a person and the rota got no types. Now the codes are told to be
// suppliers' keys, which both systems refer to: the rota gets its own type, linked to suppliers.
//
// ENG-659, part 3: a join Silo is confident of but which changes an existing type in a way only a person may approve
// (breaking) never costs the new system its types (D407). ENG-665: the waiting join names the type made for the records in
// the meantime, and confirming it retires that type in the same version, so each record feeds one type.
// Two systems keep the same customers under their own keys,
// matched by email: joining them adds a match key to the existing type. The new system's customers get a type of their
// own now, and the join waits for a person in a proposal of its own.
//
// ENG-657: making types as a background job, for a person who would otherwise wait on a button: the request returns the
// job at once, asking again while it runs returns the same job, and its result names how it ended.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import {
  approveProposal, confirmDecisions, deriveAndApply, getProposal, mergeProposal, rebaseBranch, startDeriveAndApply,
} from '../../src/contracts/ontology/proposal.contract.ts';
import { listRelationships } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const SUPPLIERS = Array.from({ length: 1_800 }, (_, i) => ({ supplier_code: `SUP${pad(i + 1, 4)}`, supplier_name: `Supplier ${i + 1}` }));
// Each a different supplier: the register's first 300, the rota's next 300 and 200 of the register's again.
const REGISTER = Array.from({ length: 300 }, (_, i) => ({ register_id: `CR-${pad(i + 1, 5)}`, supplier_code: SUPPLIERS[i]!.supplier_code, due_on: '2026-12-01' }));
const PARTS = Array.from({ length: 6_000 }, (_, i) => ({ part_no: `PT-${pad(i + 1, 5)}`, description: `Part ${i + 1}` }));
// Every tenth part, across the whole range: one order in six names a part past the first 5,000.
const ORDERS = Array.from({ length: 600 }, (_, i) => ({ order_no: `PO-${pad(i + 1, 5)}`, part_no: PARTS[i * 10]!.part_no, qty: 1 + (i % 7) }));
const STAFF = Array.from({ length: 40 }, (_, i) => ({ staff_no: `E${pad(i + 1, 4)}`, full_name: `Person ${i + 1}` }));
// The same 300 customers in two systems, each keyed its own way, the same email on each.
const CONTACTS = Array.from({ length: 300 }, (_, i) => ({ contact_id: `C-${pad(i + 1, 5)}`, email: `customer${i + 1}@example.org`, full_name: `Customer ${i + 1}` }));
const CUSTOMERS = Array.from({ length: 300 }, (_, i) => ({ customer_ref: `HD${pad(9000 - i, 6)}`, email: `customer${i + 1}@example.org`, tier: i % 3 === 0 ? 'gold' : 'standard' }));
const ROTA = Array.from({ length: 500 }, (_, i) => ({ shift_id: `SR-${pad(i + 1, 5)}`, supplier_code: SUPPLIERS[i < 200 ? i : 300 + i]!.supplier_code, hours: 8 }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string, type = 'string') => ({ name, type, nullable: false });

async function connect(slug: string, objects: unknown[], derive = true) {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return { id: connection.id, derived: derive ? await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root)) : undefined };
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/buying/suppliers': SUPPLIERS, '/quality/register': REGISTER, '/rota/shifts': ROTA, '/plm/parts': PARTS, '/sales/orders': ORDERS,
      '/crm/contacts': CONTACTS, '/support/customers': CUSTOMERS, '/hr/staff': STAFF } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('two systems referring to one large master (ENG-659)', () => {
  test('each keeps its own type, linked to the master; neither is taken for the other\'s kind of record', async () => {
    const buying = await connect('buying', [{ name: 'suppliers', identifier: ['supplier_code'], source: rest('/suppliers'), fields: [field('supplier_code'), field('supplier_name')] }]);
    assert.equal(buying.derived!.outcome, 'applied');
    const quality = await connect('quality', [{ name: 'register', identifier: ['register_id'], source: rest('/register'),
      fields: [field('register_id'), field('supplier_code'), field('due_on', 'date')] }]);
    assert.equal(quality.derived!.outcome, 'applied');
    const rota = await connect('rota', [{ name: 'shifts', identifier: ['shift_id'], source: rest('/shifts'),
      fields: [field('shift_id'), field('supplier_code'), field('hours', 'number')] }]);
    assert.equal(rota.derived!.outcome, 'applied', JSON.stringify(rota.derived).slice(0, 400));
    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const typeOf = (connectionId: string, object: string) => manifest.objectTypes.filter((t) => t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === object));
    const [shifts] = typeOf(rota.id, 'shifts');
    assert.ok(shifts !== undefined, 'the rota has a type');
    assert.deepEqual(shifts!.contributingObjects.map((c) => c.connectionId), [rota.id], 'a type of its own, not the register\'s');
    assert.deepEqual(typeOf(quality.id, 'register')[0]!.contributingObjects.map((c) => c.connectionId), [quality.id], 'the register\'s type is unchanged');
  });
});

describe('a master larger than discovery reads (ENG-658)', () => {
  test('its links are found: the values not among the records read are looked up in it', async () => {
    const plm = await connect('plm', [{ name: 'parts', identifier: ['part_no'], source: rest('/parts'), fields: [field('part_no'), field('description')] }]);
    assert.equal(plm.derived!.outcome, 'applied');
    const sales = await connect('sales', [{ name: 'orders', identifier: ['order_no'], source: rest('/orders'),
      fields: [field('order_no'), field('part_no'), field('qty', 'number')] }]);
    assert.equal(sales.derived!.outcome, 'applied');
    const found = (await gateway.call(listRelationships, { query: { connectionId: sales.id, limit: 500 } }, cell.as(root))).patterns
      .find((p) => p.holder.object === 'orders' && p.holder.field === 'part_no' && p.target.connectionId === plm.id);
    assert.ok(found !== undefined, 'orders.part_no is found to name parts, though a sixth of them lie past the records read');
    assert.equal(found!.target.field, 'part_no');
    // The fingerprint index too, which reaches systems past D408's thirty: the parts' keys read again alone, in full, so
    // every part the orders name is among them, not only those in the first 5,000 read.
    const sql = (text: string, values: unknown[] = []) => inTx(cell.app, { orgId: cell.org }, () => cell.app.query(text, values));
    const [keys] = (await sql(`select distinct_count, whole from ontology.field_fingerprint_sets
      where connection_id = $1 and source_object = 'parts' and field = 'part_no'`, [plm.id])).rows;
    assert.deepEqual(keys, { distinct_count: 6_000, whole: true }, 'every part number indexed');
    const [held] = (await sql(`select count(distinct h.fingerprint)::int as n from ontology.field_fingerprints h
      join ontology.field_fingerprints t on t.fingerprint = h.fingerprint and t.connection_id = $2 and t.source_object = 'parts' and t.field = 'part_no' and t.is_key
      where h.connection_id = $1 and h.source_object = 'orders' and h.field = 'part_no'`, [sales.id, plm.id])).rows;
    assert.equal(held.n, 600, 'each of the 600 parts the orders name is among the indexed keys');
  });
});

describe('a confident join that changes an existing type (ENG-659, part 3)', () => {
  test('the new system gets its own type now, and the join waits for a person', async () => {
    const crm = await connect('crm', [{ name: 'contacts', identifier: ['contact_id'], source: rest('/contacts'),
      fields: [field('contact_id'), field('email'), field('full_name')] }]);
    assert.equal(crm.derived!.outcome, 'applied');
    const support = await connect('support', [{ name: 'customers', identifier: ['customer_ref'], source: rest('/customers'),
      fields: [field('customer_ref'), field('email'), field('tier')] }]);
    assert.equal(support.derived!.outcome, 'applied', JSON.stringify(support.derived).slice(0, 400));
    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const typeOf = (connectionId: string, object: string) => manifest.objectTypes.filter((t) => t.contributingObjects.some((c) => c.connectionId === connectionId && c.sourceObject === object));
    const customers = typeOf(support.id, 'customers');
    assert.equal(customers.length, 1, 'the customers have a type');
    assert.deepEqual(customers[0]!.contributingObjects.map((c) => c.connectionId), [support.id], 'a type of their own for now');
    const contacts = typeOf(crm.id, 'contacts')[0]!;
    assert.deepEqual(contacts.contributingObjects.map((c) => c.connectionId), [crm.id], 'the existing type is unchanged');
    // The join is not lost: it waits, undecided, for a person who may approve a breaking change.
    assert.equal(support.derived!.outcome === 'applied' && typeof support.derived!.followUpProposalId, 'string', 'what waits has a proposal of its own');
    const waiting = await gateway.call(getProposal, { params: { proposalId: (support.derived as { followUpProposalId: string }).followUpProposalId } }, cell.as(root));
    const join = waiting.decisions.find((d) => d.kind === 'object_type' && d.apiName === contacts.apiName
      && d.definition.contributingObjects.some((c) => c.connectionId === support.id && c.sourceObject === 'customers'));
    assert.ok(join !== undefined, 'the join to the existing type is kept for a person');
    assert.equal(join!.status, 'undecided');
    assert.ok(join!.confidence >= 0.85, 'it was confident: held back for what it changes, not for doubt');

    // ENG-665: it names the type made for the customers in the meantime, which confirming it retires, and what is built on it.
    const own = customers[0]!;
    assert.deepEqual(join!.kind === 'object_type' ? join!.replaces?.map((r) => [r.objectTypeId, r.displayName, r.dependants]) : undefined,
      [[own.id, own.displayName, 0]]);
    // A person who may approve a breaking change brings it up to date with the model (the first proposal merged after it
    // was opened), confirms it, and it is merged: each customer feeds one type.
    await gateway.call(rebaseBranch, { params: { branchId: waiting.branchId }, body: {} }, keyed(root));
    const decided = await gateway.call(confirmDecisions, { params: { proposalId: waiting.id }, body: { decisions: [{ decisionId: join!.id, action: 'accept' }] } }, keyed(root));
    if (decided.proposal.status !== 'approved') {
      await gateway.call(approveProposal, { params: { proposalId: waiting.id }, body: { permission: 'ontology.manage' } }, cell.as(root));
    }
    await gateway.call(mergeProposal, { params: { proposalId: waiting.id } }, keyed(root));
    const after = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const feeding = after.objectTypes.filter((t) => t.status !== 'retired'
      && t.contributingObjects.some((c) => c.connectionId === support.id && c.sourceObject === 'customers'));
    assert.deepEqual(feeding.map((t) => t.id), [contacts.id], 'the customers feed the joined type alone');
    const interim = after.objectTypes.find((t) => t.id === own.id);
    assert.ok(interim === undefined || interim.status === 'retired', 'the type made in the meantime is retired');
    const [retired] = (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'element_retired'
        and payload->'resource'->>'id' = $2`, [cell.org, own.id]))).rows;
    assert.equal(retired?.detail.replaced_by, contacts.id, 'its retirement is recorded, naming the type that replaced it');
  });
});

describe('making types as a background job (ENG-657)', () => {
  test('the request returns the job; asking again while it runs returns it; its result says how it ended', async () => {
    const hr = await connect('hr', [{ name: 'staff', identifier: ['staff_no'], source: rest('/staff'), fields: [field('staff_no'), field('full_name')] }], false);
    const { job } = await gateway.call(startDeriveAndApply, { body: { connectionId: hr.id } }, cell.as(root));
    assert.equal(job.kind, 'ontology_types');
    assert.deepEqual(job.subject, { connectionId: hr.id });
    const again = await gateway.call(startDeriveAndApply, { body: { connectionId: hr.id } }, cell.as(root));
    const sql = (text: string, values: unknown[] = []) => inTx(cell.app, { orgId: cell.org }, () => cell.app.query(text, values));
    if (again.job.id !== job.id) {
      // Only where the first had already ended: never two at once for one connection.
      const [first] = (await sql('select status from platform.background_jobs where id = $1', [job.id])).rows;
      assert.notEqual(first.status, 'queued');
      assert.notEqual(first.status, 'running');
    }
    let done: { status: string; result: Record<string, unknown> | null; requested_by: string } | undefined;
    for (let i = 0; i < 600 && done === undefined; i++) {
      const [row] = (await sql('select status, result, requested_by from platform.background_jobs where id = $1', [job.id])).rows;
      if (row.status !== 'queued' && row.status !== 'running') done = row;
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(done?.status, 'succeeded', JSON.stringify(done));
    assert.equal(done!.requested_by, root.membershipId, 'run as the person who asked');
    assert.equal(done!.result?.['outcome'], 'applied');
    assert.equal(typeof done!.result?.['proposalId'], 'string');
    const manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    assert.ok(manifest.objectTypes.some((t) => t.contributingObjects.some((c) => c.connectionId === hr.id && c.sourceObject === 'staff')), 'the staff are a type');
    // Nothing left to make: a second job says so.
    const last = await gateway.call(startDeriveAndApply, { body: { connectionId: hr.id } }, cell.as(root));
    let ended: Record<string, unknown> | null | undefined;
    for (let i = 0; i < 300 && ended === undefined; i++) {
      const [row] = (await sql('select status, result from platform.background_jobs where id = $1', [last.job.id])).rows;
      if (row.status === 'succeeded') ended = row.result;
      else if (row.status !== 'queued' && row.status !== 'running') assert.fail(JSON.stringify(row));
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.deepEqual(ended, { connectionId: hr.id, outcome: 'nothing_new' });
  });
});
