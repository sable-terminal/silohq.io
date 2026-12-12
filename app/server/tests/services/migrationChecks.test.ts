// Migration checks end to end (D436): a fictional merger, two old customer systems moving into one new one, each a
// connection to a fake system that sorts, filters by key and pages as its manifest declares. A check counts and adds
// up each side (Silo adding up, as these systems cannot), reads each side page by page in key order (the larger old
// system across two pages), and finds what did not arrive, what arrived from nowhere, what arrived different (after an
// old system's codes are mapped) and keys shared within a system. It keeps identifiers and field names, never values;
// a difference's values are read live as the person asking. A person who cannot read every system cannot see, run or
// make the check.
// Real processes: credential, policy, auth, connect-registry, connect-runtime and resolution (its job worker).

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import {
  createMigrationCheck, deleteMigrationCheck, getMigrationCheck, getMigrationCheckRun, listMigrationCheckDifferences, listMigrationChecks,
  readMigrationCheckDifference, runMigrationCheck, updateMigrationCheck, type MigrationCheckDefinitionInput, type MigrationCheckRunView,
} from '../../src/contracts/resolution/migrationCheck.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { comparable, keyText, PAGE } from '../../src/services/resolution/migrationChecks.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

// ----------------------------------------------------------------------------- the systems

type Rec = Record<string, string | number | null | undefined>;
const pad = (n: number) => String(n).padStart(6, '0');

// Company A's CRM: 12,000 customers (more than a page), and two with no customer number.
const A: Rec[] = [
  ...Array.from({ length: 12_000 }, (_, k) => {
    const i = k + 1;
    return { id: `a${i}`, cust_no: pad(i), name: `Customer ${i}`, balance: (i % 500) + 0.25, currency: i % 3 === 0 ? 'EUR' : 'GBP', status: i % 2 === 1 ? 'O' : 'C' };
  }),
  { id: 'a-nokey-1', cust_no: null, name: 'Walk-in', balance: 1, currency: 'GBP', status: 'O' },
  { id: 'a-nokey-2', cust_no: null, name: 'Walk-in 2', balance: 1, currency: 'GBP', status: 'O' },
];
// Company B's ledger: 30 accounts, sterling written STG, and account 007 entered twice.
const B: Rec[] = [
  ...Array.from({ length: 30 }, (_, k) => ({ ref: `b${k + 1}`, acct: String(k + 1).padStart(3, '0'), title: `Account ${k + 1}`, amount: 10, ccy: 'STG', state: 'O' })),
  { ref: 'b-dup', acct: '007', title: 'Account 7', amount: 10, ccy: 'STG', state: 'O' },
];
const MISSING = new Set(['000100', '005000', '011999']);
// The new ERP: every customer moved, with the old key in legacy_id, except three; two from nowhere; four arrived different.
const NEW: Rec[] = [
  ...A.filter((r) => r.cust_no !== null && !MISSING.has(r.cust_no as string)).map((r, k) => ({
    id: `n${k + 1}`, legacy_id: `A-${r.cust_no}`, name: r.name,
    balance: r.cust_no === '000010' || r.cust_no === '000020' ? (r.balance as number) + 1 : r.balance,
    currency: r.currency, status: r.cust_no === '000030' ? 'Open' : r.status === 'O' ? 'Open' : 'Closed',
  })),
  ...B.filter((r) => r.ref !== 'b-dup').map((r) => ({
    id: `nb${r.acct}`, legacy_id: `B-${r.acct}`, name: r.title, balance: r.acct === '002' ? 9.5 : r.amount, currency: 'GBP', status: 'Open',
  })),
  { id: 'nx1', legacy_id: 'X-1', name: 'Opened after go-live', balance: 5, currency: 'GBP', status: 'Open' },
  { id: 'nx2', legacy_id: 'X-2', name: 'Opened after go-live 2', balance: 5, currency: 'GBP', status: 'Open' },
];
// An archive of 16,000 records that neither filters, sorts nor pages: more than the engine's bound (15,000 here) to read.
const ARCHIVE: Rec[] = Array.from({ length: 16_000 }, (_, k) => ({ code: pad(k + 1), note: 'old' }));
const SYSTEMS: Record<string, { rows: Rec[]; key: string }> = {
  '/a/customers': { rows: A, key: 'cust_no' }, '/b/accounts': { rows: B, key: 'acct' }, '/erp/customers': { rows: NEW, key: 'legacy_id' },
  '/archive/records': { rows: ARCHIVE, key: 'code' },
};
const BOUND = 15_000;
const asked: { path: string; query: Record<string, string> }[] = [];

let api: Server;
let apiUrl: string;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let viewer: Signed;
let crmA: string;
let ledgerB: string;
let erp: string;
let archive: string;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });

/** A system's object: its key filtered (from a key, present or not, equal) and sorted by the system; a page size; equality on its identifier. */
function objectFor(name: string, path: string, identifier: string, key: string, fields: { name: string; type: string }[]) {
  return {
    name, identifier: [identifier],
    source: { kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: 'results' } },
    fields,
    pushdown: {
      filters: [
        { field: key, ops: ['gte', 'is_not_null', 'is_null', 'eq'],
          patch: { cel: 'op == "gte" ? {"query": {"from": string(value)}} : op == "is_not_null" ? {"query": {"keyed": "yes"}} : op == "is_null" ? {"query": {"keyed": "no"}} : {"query": {"key": string(value)}}' } },
        { field: identifier, ops: ['eq'], patch: { cel: '{"query": {"id": string(value)}}' } },
      ],
      sort: [{ field: key, patch: { cel: '{"query": {"sort": direction}}' }, directions: ['asc'] }],
      limit: { patch: { cel: '{"query": {"limit": string(limit)}}' } },
    },
  };
}

async function activeConnection(slug: string, object: Record<string, unknown>): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: apiUrl }, protocol: { kind: 'rest' },
    params: [], auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects: [object],
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  return connection.id;
}

const DEFINITION = (): MigrationCheckDefinitionInput => ({
  from: [
    { label: 'Company A CRM', connectionId: crmA, object: 'customers', key: 'cust_no', keyPrefix: 'A-' },
    { label: 'Company B ledger', connectionId: ledgerB, object: 'accounts', key: 'acct', keyPrefix: 'B-' },
  ],
  to: { label: 'New ERP', connectionId: erp, object: 'customers', key: 'legacy_id' },
  totals: [{ label: 'Balance', from: ['balance', 'amount'], to: 'balance' }],
  groupBy: { label: 'Currency', from: ['currency', 'ccy'], to: 'currency', map: { STG: 'GBP' } },
  compare: [
    { label: 'Balance', from: ['balance', 'amount'], to: 'balance', as: 'number', places: 2 },
    { label: 'Status', from: ['status', 'state'], to: 'status', as: 'text', map: { O: 'Open', C: 'Closed' } },
    { label: 'Name', from: ['name', 'title'], to: 'name', as: 'text' },
  ],
});

async function finished(runId: string): Promise<MigrationCheckRunView> {
  const deadline = Date.now() + 120_000;
  for (;;) {
    const run = await gateway.call(getMigrationCheckRun, { params: { runId } }, cell.as(root));
    if (run.status !== 'queued' && run.status !== 'running') return run;
    if (Date.now() > deadline) assert.fail(`the run did not finish (${run.status}, ${run.stage})`);
    await sleep(200);
  }
}

before(async () => {
  api = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const system = SYSTEMS[url.pathname];
    if (system === undefined) { res.statusCode = 404; res.end('{}'); return; }
    const q = Object.fromEntries(url.searchParams);
    asked.push({ path: url.pathname, query: q });
    let rows = system.rows;
    const keyOf = (r: Rec) => r[system.key] as string | null;
    if (q['keyed'] === 'yes') rows = rows.filter((r) => keyOf(r) !== null);
    if (q['keyed'] === 'no') rows = rows.filter((r) => keyOf(r) === null);
    if (q['from'] !== undefined) rows = rows.filter((r) => keyOf(r) !== null && keyOf(r)! >= q['from']!);
    if (q['key'] !== undefined) rows = rows.filter((r) => keyOf(r) === q['key']);
    if (q['id'] !== undefined) rows = rows.filter((r) => Object.values(r)[0] === q['id']);
    if (q['sort'] === 'asc') rows = [...rows].sort((x, y) => (keyOf(x) ?? '￿').localeCompare(keyOf(y) ?? '￿'));
    if (q['limit'] !== undefined) rows = rows.slice(0, Number(q['limit']));
    res.end(JSON.stringify({ results: rows }));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app', { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: String(BOUND) });
  await cell.start(resolutionService, 'resolution', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  viewer = await cell.member('viewer@acme.example', 'Member');

  crmA = await activeConnection('crm-a', objectFor('customers', '/a/customers', 'id', 'cust_no', [
    { name: 'id', type: 'string' }, { name: 'cust_no', type: 'string' }, { name: 'name', type: 'string' }, { name: 'balance', type: 'number' },
    { name: 'currency', type: 'string' }, { name: 'status', type: 'string' }]));
  ledgerB = await activeConnection('ledger-b', objectFor('accounts', '/b/accounts', 'ref', 'acct', [
    { name: 'ref', type: 'string' }, { name: 'acct', type: 'string' }, { name: 'title', type: 'string' }, { name: 'amount', type: 'number' },
    { name: 'ccy', type: 'string' }, { name: 'state', type: 'string' }]));
  erp = await activeConnection('erp', objectFor('customers', '/erp/customers', 'id', 'legacy_id', [
    { name: 'id', type: 'string' }, { name: 'legacy_id', type: 'string' }, { name: 'name', type: 'string' }, { name: 'balance', type: 'number' },
    { name: 'currency', type: 'string' }, { name: 'status', type: 'string' }]));
  archive = await activeConnection('archive', {
    name: 'records', identifier: ['code'],
    source: { kind: 'rest', request: { method: 'GET', path: '/archive/records', query: {} }, records: { jsonata: 'results' } },
    fields: [{ name: 'code', type: 'string' }, { name: 'note', type: 'string' }],
  });
});

after(async () => {
  await cell?.close();
  api?.close();
});

test('keys and values as a check compares them', () => {
  assert.equal(keyText(' 1042 ', 'A-', false), 'A-1042');
  assert.equal(keyText('Ab', '', true), 'ab');
  assert.equal(keyText('  ', 'A-', false), undefined, 'a blank key is no key');
  assert.equal(comparable(' Acme   Ltd ', 'text', 2), 'acme ltd');
  assert.equal(comparable(100, 'number', 2), comparable('100.00', 'number', 2));
  assert.equal(comparable('1,250.5', 'number', 2), '1250.50');
  assert.equal(comparable('2026-03-01T09:00:00Z', 'date', 0), '2026-03-01');
  assert.equal(comparable('Y', 'boolean', 0), comparable(true, 'boolean', 0));
  assert.equal(comparable('O', 'text', 0, { O: 'Open' }), 'open', 'an old code as the new system writes it');
  assert.equal(comparable(null, 'text', 0), null);
});

test('a check of a fictional merger: counts and totals per currency, then what did not arrive, what arrived from nowhere, and what arrived different', async () => {
  const check = await gateway.call(createMigrationCheck, { body: { name: 'Customers into the new ERP', definition: DEFINITION() } }, keyed(root));
  assert.equal(check.lastRun, null);
  const started = await gateway.call(runMigrationCheck, { params: { checkId: check.id } }, keyed(root));
  assert.equal(started.status, 'queued');
  await assert.rejects(gateway.call(runMigrationCheck, { params: { checkId: check.id } }, keyed(root)), { code: 'migration.already_running' });
  const run = await finished(started.id);
  assert.equal(run.status, 'completed', JSON.stringify(run.failureCode));
  const r = run.result!;

  // Each side counted (by Silo: these systems cannot add up), and the totals the old systems and the new one hold.
  const [a, b, n] = r.sides;
  assert.deepEqual([a!.side, b!.side, n!.side], [0, 1, -1]);
  assert.deepEqual([a!.counted.records, b!.counted.records, n!.counted.records], [A.length, B.length, NEW.length]);
  assert.deepEqual(r.sides.map((s) => s.counted.by), ['silo', 'silo', 'silo']);
  const sum = (rows: Rec[], f: string) => rows.reduce((t, x) => t + (x[f] as number), 0);
  assert.deepEqual(r.records, { old: A.length + B.length, new: NEW.length });
  assert.equal(r.totals[0]!.label, 'Balance');
  assert.ok(Math.abs(r.totals[0]!.old! - (sum(A, 'balance') + sum(B, 'amount'))) < 1e-6);
  assert.ok(Math.abs(r.totals[0]!.new! - sum(NEW, 'balance')) < 1e-6);
  // Per currency, B's STG read as the new system's GBP.
  const gbp = r.groups!.find((g) => g.value === 'GBP')!;
  const eur = r.groups!.find((g) => g.value === 'EUR')!;
  assert.equal(gbp.old.records, A.filter((x) => x.currency === 'GBP').length + B.length);
  assert.equal(eur.old.records, A.filter((x) => x.currency === 'EUR').length);
  assert.equal(gbp.new.records, NEW.filter((x) => x.currency === 'GBP').length);
  assert.ok(!r.groups!.some((g) => g.value === 'STG'), 'no group in an old system\'s own code');

  // Read whole, the larger system across pages asked from the last key read.
  assert.deepEqual(r.sides.map((s) => s.read.whole), [true, true, true]);
  assert.equal(a!.read.records, 12_000);
  assert.equal(a!.read.withoutKey, 2);
  assert.ok(asked.filter((x) => x.path === '/a/customers' && x.query['sort'] === 'asc' && x.query['limit'] === String(PAGE)).length >= 2, 'paged');
  assert.ok(asked.some((x) => x.path === '/a/customers' && x.query['from'] === pad(PAGE)), 'the second page from the last key of the first');
  assert.equal(b!.read.duplicates, 2, 'account 007 twice');

  assert.equal(r.compared, true);
  assert.deepEqual(r.differences, { onlyOld: 3, onlyNew: 2, different: 4, duplicate: 2, byField: [3, 1, 0] });
  assert.equal(run.differencesFound, 11);
  assert.equal(run.differencesKept, 11);

  // What it keeps: identifiers and field names, the different first.
  const { differences, next } = await gateway.call(listMigrationCheckDifferences, { params: { runId: run.id }, query: { after: -1, limit: 100 } }, cell.as(root));
  assert.equal(next, null);
  assert.deepEqual(differences.filter((d) => d.kind === 'different').map((d) => [d.side, d.identifier, d.matched, d.fields]), [
    [0, 'a10', NEW.find((x) => x.legacy_id === 'A-000010')!.id, ['Balance']],
    [0, 'a20', NEW.find((x) => x.legacy_id === 'A-000020')!.id, ['Balance']],
    [0, 'a30', NEW.find((x) => x.legacy_id === 'A-000030')!.id, ['Status']],
    [1, 'b2', 'nb002', ['Balance']],
  ]);
  assert.deepEqual(differences.filter((d) => d.kind === 'only_old').map((d) => d.identifier), ['a100', 'a11999', 'a5000']);
  assert.deepEqual(differences.filter((d) => d.kind === 'only_new').map((d) => d.identifier), ['nx1', 'nx2']);
  assert.deepEqual(differences.filter((d) => d.kind === 'duplicate').map((d) => [d.side, d.identifier]).sort(), [[1, 'b-dup'], [1, 'b7']]);
  const only = await gateway.call(listMigrationCheckDifferences, { params: { runId: run.id }, query: { kind: 'only_new', after: -1, limit: 100 } }, cell.as(root));
  assert.deepEqual(only.differences.map((d) => d.kind), ['only_new', 'only_new']);

  // Nothing a run held while it worked is left; no value is kept anywhere.
  const left = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('select count(*)::int as n from ontology.migration_check_keys'));
  assert.equal(left.rows[0].n, 0);
  const kept = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    `select string_agg(identifier || coalesce(matched, '') || array_to_string(fields, ','), '|') as t from ontology.migration_check_differences`));
  assert.ok(!/Customer 10\b|11\.25|Closed/.test(kept.rows[0].t as string), 'identifiers and field names only');

  // Its values, read now from both systems, as the person asking.
  const balance = differences.find((d) => d.kind === 'different' && d.identifier === 'a10')!;
  const values = await gateway.call(readMigrationCheckDifference, { params: { runId: run.id, seq: balance.seq } }, cell.as(root));
  assert.deepEqual(values.records.map((x) => [x.label, x.found, x.key, x.values.find((v) => v.label === 'Balance')!.value]), [
    ['Company A CRM', true, '000010', '10.25'],
    ['New ERP', true, 'A-000010', '11.25'],
  ]);
  const missing = differences.find((d) => d.kind === 'only_old' && d.identifier === 'a100')!;
  const gone = await gateway.call(readMigrationCheckDifference, { params: { runId: run.id, seq: missing.seq } }, cell.as(root));
  assert.deepEqual(gone.records.map((x) => [x.label, x.found]), [['Company A CRM', true], ['New ERP', false]], 'looked for where it would be, by its key');

  const again = await gateway.call(getMigrationCheck, { params: { checkId: check.id } }, cell.as(root));
  assert.equal(again.lastRun?.id, run.id);
  const events = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    `select payload->>'event' as event, payload->'detail' as detail from platform.outbox where organisation_id = $1 and event = 'audit_event'
      and payload->>'event' like 'migration_check%' order by created_at, id`, [cell.org]));
  assert.deepEqual(events.rows.map((e) => e.event), ['migration_check_created', 'migration_check_run_started', 'migration_check_run_completed']);
  assert.ok(!JSON.stringify(events.rows).includes('000010'), 'no identifier in the audit trail');
});

test('a system that cannot be read whole is said, and then nothing is called missing', async () => {
  const check = await gateway.call(createMigrationCheck, { body: { name: 'The archive', definition: {
    from: [{ label: 'Archive', connectionId: archive, object: 'records', key: 'code', keyPrefix: 'A-' }],
    to: { label: 'New ERP', connectionId: erp, object: 'customers', key: 'legacy_id' },
  } } }, keyed(root));
  const run = await finished((await gateway.call(runMigrationCheck, { params: { checkId: check.id } }, keyed(root))).id);
  assert.equal(run.status, 'completed', JSON.stringify(run.failureCode));
  const [old, erpSide] = run.result!.sides;
  // It cannot count, filter, sort or page, and holds more than the engine reads at once: refused, said, never a part.
  assert.equal(old!.counted.records, null);
  assert.ok(old!.counted.refused !== null);
  assert.equal(old!.read.whole, false);
  assert.ok(old!.read.refused !== null);
  assert.equal(erpSide!.read.whole, true);
  assert.equal(run.result!.records.old, null);
  assert.equal(run.result!.compared, false);
  assert.deepEqual(run.result!.differences, { onlyOld: 0, onlyNew: 0, different: 0, duplicate: 0, byField: [] });
  assert.equal(run.differencesFound, 0);
});

test('only someone who may read every system sees, runs or makes a check; only its maker changes or deletes it', async () => {
  const check = await gateway.call(createMigrationCheck, { body: { name: 'Root only', definition: DEFINITION() } }, keyed(root));
  // The viewer holds migration.check (a member) but no grant on these systems.
  assert.deepEqual((await gateway.call(listMigrationChecks, {}, cell.as(viewer))).checks.map((c) => c.id), []);
  await assert.rejects(gateway.call(getMigrationCheck, { params: { checkId: check.id } }, cell.as(viewer)), { code: 'migration.not_found' });
  await assert.rejects(gateway.call(runMigrationCheck, { params: { checkId: check.id } }, keyed(viewer)), { code: 'migration.not_found' });
  await assert.rejects(gateway.call(createMigrationCheck, { body: { name: 'Mine', definition: DEFINITION() } }, keyed(viewer)),
    { code: 'migration.connection_access_required' });

  // A field or object that is not there is said when the check is saved, not when it runs.
  const wrong = DEFINITION();
  wrong.compare![0] = { ...wrong.compare![0]!, to: 'balanse' };
  await assert.rejects(gateway.call(createMigrationCheck, { body: { name: 'Typo', definition: wrong } }, keyed(root)), { code: 'migration.field_unknown' });
  const text = DEFINITION();
  text.totals![0] = { ...text.totals![0]!, to: 'name' };
  await assert.rejects(gateway.call(createMigrationCheck, { body: { name: 'Adding names', definition: text } }, keyed(root)), { code: 'migration.total_not_number' });

  // Someone else who may read every system sees and runs it, but does not change it.
  const colleague = await cell.member('colleague@acme.example', 'Member');
  for (const connectionId of [crmA, ledgerB, erp]) {
    await gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: colleague.membershipId }, access: 'read' } }, keyed(root));
  }
  assert.equal((await gateway.call(getMigrationCheck, { params: { checkId: check.id } }, cell.as(colleague))).name, 'Root only');
  await assert.rejects(gateway.call(updateMigrationCheck, { params: { checkId: check.id }, body: { name: 'Taken', definition: DEFINITION(), version: check.version } },
    cell.as(colleague)), { code: 'migration.not_yours' });
  await assert.rejects(gateway.call(deleteMigrationCheck, { params: { checkId: check.id } }, cell.as(colleague)), { code: 'migration.not_yours' });
  const renamed = await gateway.call(updateMigrationCheck, { params: { checkId: check.id }, body: { name: 'Renamed', definition: DEFINITION(), version: check.version } },
    cell.as(root));
  assert.deepEqual([renamed.name, renamed.version], ['Renamed', 2]);
  await assert.rejects(gateway.call(updateMigrationCheck, { params: { checkId: check.id }, body: { name: 'Stale', definition: DEFINITION(), version: 1 } },
    cell.as(root)), { code: 'migration.version_conflict' });
  await gateway.call(deleteMigrationCheck, { params: { checkId: check.id } }, cell.as(root));
  await assert.rejects(gateway.call(getMigrationCheck, { params: { checkId: check.id } }, cell.as(root)), { code: 'migration.not_found' });
});
