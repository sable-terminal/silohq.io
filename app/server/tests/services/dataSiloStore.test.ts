// The Warehouse store kept in a Data Silo (ENG-672; docs/siloDataSilo.doc.md), on the real engine:
// Apache Doris 4.2.0 with storage separated from compute (npm run datasilo:up; skipped when it is not
// running, as it needs about 7 GiB). Each operation of the store runs here, and the same operations
// run through Silo's BigQuery store over the BigQuery stand-in (warehouse.helper.ts): the two must
// give the same answers (WH-03), compared as values, since BigQuery renders some of them differently
// as text (a null, a timestamp's fraction).
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { createDataSiloEngine, createDorisAdapter, derivedPassword, streamLoad, type DorisAdapter, type DorisLoad } from '../../src/infra/doris.infra.ts';
import mysql from 'mysql2/promise';
import {
  dataSiloStore, decimalDigits, ensureEngineGuards, ensureOrganisationAccess, groupFor, isoTimestamp, jsonOf, loadLines, planOf, removeOrganisationAccess, vaultOf,
} from '../../src/services/warehouse-schema/dataSiloStore.service.ts';
import { bindValue, createGuard } from '../../src/services/warehouse-schema/generator/doris.generator.ts';
import {
  FIRST_OBSERVED_COLUMN, HASHES_COLUMN, HISTORY_COLUMNS, ID_COLUMN, LEDGER_COLUMNS, LEDGER_TABLE, LINEAGE_COLUMNS, LINK_COLUMNS, propertyColumns, type Column,
} from '../../src/services/warehouse-schema/generator/warehouse.generator.ts';
import { bigQueryStore, type WarehouseStore } from '../../src/services/warehouse-schema/store.service.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
/** The frontend's HTTP port, for bulk loads; the backend registers 127.0.0.1:58040 as its public endpoint. */
const HTTP_PORT = Number(process.env['DATA_SILO_TEST_HTTP_PORT'] ?? 58030);
const S3 = process.env['DATA_SILO_TEST_S3'] ?? 'http://127.0.0.1:58333';

const reachable = await new Promise<boolean>((resolve) => {
  const socket = createConnection({ host: HOST, port: PORT }, () => { socket.end(); resolve(true); });
  socket.on('error', () => resolve(false));
  socket.setTimeout(1_500, () => { socket.destroy(); resolve(false); });
});

// ----------------------------------------------------------------------------- pure renderings

describe('values to and from the Data Silo, as BigQuery binds and renders them', () => {
  test('a NUMERIC binds as digits and reads back without trailing zeros', () => {
    assert.equal(bindValue(12.5, 'NUMERIC'), '12.500000000');
    assert.equal(bindValue('0.1234567895', 'NUMERIC'), '0.123456790');
    assert.equal(decimalDigits('12.500000000'), '12.5');
    assert.equal(decimalDigits('3.000000000'), '3');
    assert.equal(decimalDigits('-0.000000000'), '0');
  });
  test('a TIMESTAMP binds as UTC to the microsecond and reads back as ISO text', () => {
    assert.equal(bindValue('2026-01-02T03:04:05.678Z', 'TIMESTAMP'), '2026-01-02 03:04:05.678000');
    assert.equal(bindValue('2026-01-02T04:04:05+01:00', 'TIMESTAMP'), '2026-01-02 03:04:05.000000');
    assert.equal(isoTimestamp('2026-01-02 03:04:05.678000'), '2026-01-02T03:04:05.678Z');
    assert.equal(isoTimestamp('2026-01-02 03:04:05.000000'), '2026-01-02T03:04:05Z');
  });
  test('JSON text, lists, flags and nulls render as TO_JSON_STRING does', () => {
    assert.equal(jsonOf({ b: 1, a: 'q"x' }, 'JSON'), '{"b":1,"a":"q\\"x"}');
    assert.equal(jsonOf(['a', 'd"e'], 'ARRAY<STRING>'), '["a","d\\"e"]');
    assert.equal(jsonOf('Alpha', 'JSON'), '"Alpha"', 'a JSON string the client parsed');
    assert.equal(jsonOf('{"b":1}', 'JSON', true), '{"b":1}', 'JSON the statement cast to text');
    assert.equal(jsonOf(1, 'BOOL'), 'true');
    assert.equal(jsonOf(null, 'STRING'), 'null');
    assert.equal(jsonOf('He said "hi"', 'STRING'), '"He said \\"hi\\""');
  });
  test('the engine\'s guards are constant patterns, each backslash written twice for the engine to unescape once (ENG-675)', () => {
    // ENG-690 (D-12): the clause only straight after a table named in full in an organisation's Iceberg catalog.
    assert.equal(createGuard('silo_point_in_time').text,
      'create sql_block_rule `silo_point_in_time` properties ("sql" = "(?i)(?<!\\\\bice_[a-z0-9_]{1,63}`?\\\\.`?[a-z0-9_]{1,63}`?\\\\.`?[a-z0-9_]{1,63}`?\\\\s{1,8})'
      + '(?<!\\\\b`ice_[a-z0-9_]{1,63}`?\\\\.`?[a-z0-9_]{1,63}`?\\\\.`?[a-z0-9_]{1,63}`?\\\\s{1,8})\\\\bfor\\\\s+(system_)?(time|version)\\\\s+as\\\\s+of\\\\b", "global" = "true", "enable" = "true")');
    assert.deepEqual(createGuard('silo_ai_functions').values, []);
  });
  test('an organisation user\'s password is derived from the cell\'s secret, never stored, and is a literal the builder accepts (ENG-676)', () => {
    const a = derivedPassword('cell-secret-of-at-least-32-characters', 'ds_aaaa');
    assert.equal(a, derivedPassword('cell-secret-of-at-least-32-characters', 'ds_aaaa'));
    assert.notEqual(a, derivedPassword('cell-secret-of-at-least-32-characters', 'ds_bbbb'));
    assert.match(a, /^[A-Za-z0-9_-]{32}$/);
  });
  test('a bulk load carries one line per row, each value as the engine reads it for its column (ENG-679)', () => {
    const columns: Column[] = [ID_COLUMN, { name: 'note', type: 'STRING' }, { name: 'doc', type: 'JSON' }, { name: 'on', type: 'BOOL' }, { name: 'n', type: 'NUMERIC' }];
    const lines = loadLines(columns, [
      { silo_object_id: 'a', note: 'two\nlines "quoted" ✓ 😀', doc: '"just a string"', on: true, n: 12.5 },
      { silo_object_id: 'b', note: null, doc: '{"k":[1,2]}', on: false, n: null },
    ]).split('\n');
    assert.equal(lines.length, 2, 'a line break in a value never starts a line');
    assert.deepEqual(JSON.parse(lines[0]!), { silo_object_id: 'a', note: 'two\nlines "quoted" ✓ 😀', doc: '"just a string"', on: true, n: '12.500000000' },
      'a JSON value goes as its text, for the engine to parse as cast(? as JSON) does');
    assert.deepEqual(JSON.parse(lines[1]!), { silo_object_id: 'b', note: null, doc: '{"k":[1,2]}', on: false, n: null });
  });
  test('a bulk load naming a table or column it cannot carry is refused before anything is sent (ENG-679)', async () => {
    const options = { host: '127.0.0.1', port: 1, httpPort: 1, user: 'u', password: 'p' };
    const load: DorisLoad = { database: 'ds_a', table: 'site', columns: ['silo_object_id'], lines: '{}', rows: 1 };
    await assert.rejects(streamLoad(options, { ...load, table: 'site/../x' }), { code: 'data_silo.load_name' });
    await assert.rejects(streamLoad(options, { ...load, columns: ['a,b'] }), { code: 'data_silo.load_name' });
    await assert.rejects(streamLoad(options, { ...load, database: 'ds a' }), { code: 'data_silo.load_name' });
  });
  test('the vault a table was made in is read from the engine\'s own text of it', () => {
    assert.equal(vaultOf('PROPERTIES (\n"storage_vault_name" = "org_vault",\n"x" = "y")'), 'org_vault');
    assert.equal(vaultOf('PROPERTIES ("x" = "y")'), undefined);
  });
});

// ----------------------------------------------------------------------------- on the engine

const VAULT = 'silo_test_vault';
const OTHER_VAULT = 'silo_test_other_vault';
const BUCKET = 'silo-data-silo-test';

/** The two storage vaults the tests make tables in, made where missing. */
async function ensureVaults(doris: DorisAdapter): Promise<void> {
  await fetch(`${S3}/${BUCKET}`, { method: 'PUT' });
  for (const [vault, prefix] of [[VAULT, 'org'], [OTHER_VAULT, 'other']] as const) {
    await doris.run({ text: `create storage vault if not exists ${vault} properties ("type" = "S3", "s3.endpoint" = "http://s3:8333", "s3.region" = "us-east-1",
      "s3.bucket" = "${BUCKET}", "s3.root.path" = "${prefix}", "s3.access_key" = "local", "s3.secret_key" = "local", "provider" = "S3", "use_path_style" = "true")`, values: [] });
  }
}

const CURRENT: Column[] = [
  ID_COLUMN,
  ...propertyColumns('name', 'STRING'), ...propertyColumns('region', 'STRING'), ...propertyColumns('amount', 'NUMERIC'),
  ...propertyColumns('active', 'BOOL'), ...propertyColumns('opened', 'DATE'), ...propertyColumns('seen', 'TIMESTAMP'), ...propertyColumns('doc', 'JSON'),
  FIRST_OBSERVED_COLUMN, HASHES_COLUMN, ...LINEAGE_COLUMNS,
];
const ASSET: Column[] = [ID_COLUMN, ...propertyColumns('cost', 'NUMERIC'), FIRST_OBSERVED_COLUMN, HASHES_COLUMN, ...LINEAGE_COLUMNS];

const lineage = { _connection_ids: ['c1'], _connector_versions: ['v1'], _ontology_version: 'o1', _observed_at: '2026-01-01T00:00:00.000Z' };
const site = (id: string, name: string | null, region: string | null, amount: unknown, extra: Record<string, unknown> = {}) => ({
  silo_object_id: id, name, name__disputed: false, name__sources: 1, region, region__disputed: false, region__sources: 1,
  amount, amount__disputed: false, amount__sources: 1, active: true, active__disputed: false, active__sources: 1,
  opened: '2025-06-30', opened__disputed: false, opened__sources: 1, seen: '2026-01-02T03:04:05.678Z', seen__disputed: false, seen__sources: 1,
  doc: '{"floors":3,"note":"has \\"quotes\\""}', doc__disputed: false, doc__sources: 1,
  _first_observed_at: '2026-01-01T00:00:00.000Z', _hashes: '{"name":"h1"}', ...lineage, ...extra,
});
const SITES = [
  site('s1', 'Alpha "North"', 'north', 12.5),
  site('s2', 'Beta, with comma', 'south', '3.10', { amount__disputed: false }),
  site('s3', null, 'north', null, { region__disputed: false, name__disputed: true }),
  site('s4', 'Delta', null, 40, { region__disputed: true, _first_observed_at: '2026-03-01T00:00:00.000Z' }),
];

/**
 * A value as a reader means it: JSON text parsed, a timestamp as its instant, BigQuery's null text as
 * null, a number written as text as the number. The stand-in echoes a value as it was bound (a NUMERIC
 * bound as '3.10' comes back as "3.10", where BigQuery and the Data Silo give 3.1), so numbers are
 * compared as numbers.
 */
function meant(value: unknown): unknown {
  if (value === null || value === undefined || value === 'null') return null;
  if (typeof value === 'string') {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) return Date.parse(value);
    if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
    try {
      return meant(JSON.parse(value) as unknown);
    } catch { return value; }
  }
  if (typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, meant(v)]));
  return value;
}
const rows = (list: readonly Record<string, unknown>[] | undefined) => (list ?? []).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, meant(v)])));
const byId = (list: Record<string, unknown>[]) => [...list].sort((a, b) => String(a['silo_object_id']).localeCompare(String(b['silo_object_id'])));

describe('a Warehouse kept in a Data Silo, on the engine (ENG-672)', { skip: reachable ? false : `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` }, () => {
  let doris: DorisAdapter;
  let database: string;
  let silo: WarehouseStore;
  let bq: WarehouseStore;

  before(async () => {
    doris = createDorisAdapter({ host: HOST, port: PORT, user: 'root', password: '' });
    await ensureVaults(doris);
    database = `silo_test_${Date.now()}`;
    await doris.run({ text: `create database ${database} properties ("storage_vault_name" = "${VAULT}")`, values: [] });
    silo = dataSiloStore(doris, { database, vault: VAULT });
    bq = bigQueryStore(createFakeBigQuery(), { projectId: 'silo-test', dataset: 'wh' }, { organisation: 'org', service: 'test', purpose: 'warehouse_sync' });
  });
  after(async () => {
    if (database !== undefined) await doris.run({ text: `drop database if exists ${database} force`, values: [] });
    await doris?.close();
  });

  /** The same operation on both stores. */
  const both = async <T>(op: (s: WarehouseStore) => Promise<T>): Promise<[T, T]> => [await op(silo), await op(bq)];

  test('a table is made in the organisation\'s vault, keyed as the Warehouse keys it, and its columns read back with their Warehouse types', async () => {
    await both((s) => s.createTable('site', CURRENT));
    await both((s) => s.createTable('site__history', HISTORY_COLUMNS));
    await both((s) => s.createTable('site__asset', LINK_COLUMNS));
    await both((s) => s.createTable('asset', ASSET));
    await both((s) => s.createTable(LEDGER_TABLE, LEDGER_COLUMNS));
    const text = String(Object.values((await doris.run({ text: `show create table ${database}.site`, values: [] })).rows[0]!)[1]);
    assert.match(text, /UNIQUE KEY\(`silo_object_id`\)/);
    assert.equal(vaultOf(text), VAULT);
    const history = String(Object.values((await doris.run({ text: `show create table ${database}.site__history`, values: [] })).rows[0]!)[1]);
    assert.match(history, /DUPLICATE KEY\(`silo_object_id`\)/);
    const types = await silo.columns('site');
    assert.equal(types?.get('amount'), 'NUMERIC');
    assert.equal(types?.get('seen'), 'TIMESTAMP');
    assert.equal(types?.get('_connection_ids'), 'ARRAY<STRING>');
    assert.equal(types?.get('active__disputed'), 'BOOL');
    assert.equal(await silo.columns('no_such_table'), undefined);
  });

  test('a table the engine would keep outside the organisation\'s vault is removed and refused', async () => {
    const wrong = dataSiloStore(doris, { database, vault: OTHER_VAULT });
    await assert.rejects(wrong.createTable('stray', CURRENT), (e: { code?: string }) => e.code === 'data_silo.wrong_vault');
    assert.equal(await silo.columns('stray'), undefined, 'and the table is gone');
  });

  test('current rows merge by id: the first observation is kept and columns a write does not name are left; reads match BigQuery\'s (WH-03)', async () => {
    await both((s) => s.mergeCurrent('site', CURRENT, SITES));
    // A later write names only the name: the rest, and the first observation, stay.
    const later = [{ silo_object_id: 's1', name: 'Alpha renamed', _first_observed_at: '2030-01-01T00:00:00.000Z' }];
    await both((s) => s.mergeCurrent('site', [ID_COLUMN, { name: 'name', type: 'STRING' }, FIRST_OBSERVED_COLUMN], later));
    const ids = ['s1', 's2', 's3', 's4', 'missing'];
    const [a, b] = await both((s) => s.readCurrent('site', ['name', 'amount', 'active', 'opened', 'seen', 'doc', '_connection_ids'], ids));
    assert.deepEqual(byId(rows(a.rows)), byId(rows(b.rows)));
    const s1 = a.rows.find((r) => r['silo_object_id'] === 's1')!;
    assert.equal(s1['name'], '"Alpha renamed"');
    assert.equal(s1['amount'], '12.5');
    assert.equal(s1['seen'], '"2026-01-02T03:04:05.678Z"');
    assert.equal(s1['doc'], '{"floors":3,"note":"has \\"quotes\\""}');
    assert.equal(s1['_connection_ids'], '["c1"]');
    assert.equal(a.rows.find((r) => r['silo_object_id'] === 's3')!['name'], 'null');
    const [n1, n2] = await both((s) => s.countRows('site'));
    assert.equal(n1.n, 4);
    assert.equal(n1.n, n2.n);
    const [k1, k2] = await both((s) => s.presentKeys('site', ids));
    assert.deepEqual([...k1].sort(), [...k2].sort());
  });

  test('an as-of read leaves out objects first observed later, and matches BigQuery\'s', async () => {
    const [a, b] = await both((s) => s.readAsOfCurrent('site', ['name', 'region'], '2026-02-01T00:00:00.000Z', 10));
    assert.deepEqual(rows(a), rows(b));
    assert.deepEqual(a.map((r) => r['silo_object_id']), ['s1', 's2', 's3'], 's4 was first observed in March');
    assert.equal(a[2]!['name__disputed'], true);
  });

  test('history: the first change after an instant, the changes in a period, and the sweep before a cutoff', async () => {
    const change = (id: string, property: string, previous: string | null, next: string, at: string) => ({
      silo_object_id: id, property, previous_value: previous, new_value: next, observed_at: at, connection_ids: ['c1'], _ontology_version: 'o1',
    });
    const history = [
      change('s1', 'name', '"Alpha"', '"Alpha 2"', '2026-01-10T00:00:00.000Z'),
      change('s1', 'name', '"Alpha 2"', '"Alpha renamed"', '2026-02-10T00:00:00.000Z'),
      change('s2', 'amount', '3.1', '4', '2026-01-20T00:00:00.000Z'),
      change('s2', 'name', null, '"Beta"', '2025-12-01T00:00:00.000Z'),
    ];
    await both((s) => s.insertHistory('site__history', history));
    const [a1, b1] = await both((s) => s.changesAfter('site__history', ['name', 'amount'], '2026-01-01T00:00:00.000Z', ['s1', 's2']));
    const key = (r: Record<string, unknown>) => `${String(r['silo_object_id'])}/${String(r['property'])}`;
    assert.deepEqual(rows(a1).sort((x, y) => key(x).localeCompare(key(y))), rows(b1).sort((x, y) => key(x).localeCompare(key(y))));
    assert.equal(a1!.find((r) => key(r) === 's1/name')!['previous_value'], '"Alpha"');
    const [a2, b2] = await both((s) => s.changesBetween('site__history', ['name', 'amount'], '2026-01-01T00:00:00.000Z', '2026-03-01T00:00:00.000Z', ['s1', 's2'], 10));
    assert.deepEqual(rows(a2), rows(b2));
    assert.equal(a2.length, 3);
    const [d1, d2] = await both((s) => s.deleteHistoryBefore('site__history', '2026-01-01T00:00:00.000Z'));
    assert.equal(d1, 1, 'the engine reports no count for this delete, so the store counts first');
    assert.equal(d1, d2);
  });

  test('aggregates with the engine\'s dispute rules, and across a link, match BigQuery\'s', async () => {
    const assets = [
      { silo_object_id: 'a1', cost: 100, cost__disputed: false, cost__sources: 1, _first_observed_at: '2026-01-01T00:00:00.000Z', _hashes: '{}', ...lineage },
      { silo_object_id: 'a2', cost: '250.25', cost__disputed: false, cost__sources: 1, _first_observed_at: '2026-01-01T00:00:00.000Z', _hashes: '{}', ...lineage },
      { silo_object_id: 'a3', cost: null, cost__disputed: false, cost__sources: 1, _first_observed_at: '2026-01-01T00:00:00.000Z', _hashes: '{}', ...lineage },
    ];
    await both((s) => s.mergeCurrent('asset', ASSET, assets));
    const links = [['s1', 'a1'], ['s1', 'a2'], ['s2', 'a2'], ['s3', 'a3']].map(([from, to]) => ({ from_object_id: from, to_object_id: to, ...lineage }));
    await both((s) => s.replaceLinks('site__asset', links, 2));
    // count_distinct is checked on the Data Silo alone: the stand-in does not answer it.
    const distinct = await silo.aggregateCurrent('site', { groupBy: ['region'], measures: [{ fn: 'count_distinct', column: 'name' }], filters: [], counted: [], limit: 10 });
    assert.equal(distinct!.find((r) => r['_k0'] === '"north"')!['_m0'], 1, 'one name among north\'s sites (the other has none)');
    const input = {
      groupBy: ['region'],
      measures: [{ fn: 'count' as const, column: null }, { fn: 'sum' as const, column: 'amount' }, { fn: 'max' as const, column: 'seen' }],
      filters: [{ column: 'active', type: 'BOOL' as const, op: 'eq' as const, value: true }],
      counted: ['name'],
      limit: 10,
    };
    const [a, b] = await both((s) => s.aggregateCurrent('site', input));
    assert.deepEqual(rows(a), rows(b));
    assert.deepEqual(a!.map((r) => r['_state']), ['key', 'ok', 'ok'], 's4\'s region is disputed: left out of the groups and counted');
    const north = a!.find((r) => r['_k0'] === '"north"')!;
    assert.equal(north['_rows'], 2);
    assert.equal(north['_m1'], '12.5');
    const across = { linkTable: 'site__asset', targetTable: 'asset', reverse: false, measures: [{ fn: 'count' as const, column: null }, { fn: 'sum' as const, column: 'cost' }] };
    // Across the link, checked against the values themselves: the stand-in sums numbers bound as text by
    // joining them ('100' + '250.25') and writes 0 where BigQuery's left join leaves a group without
    // linked objects null (which the read service reads as 0).
    const c = await silo.aggregateCurrent('site', { ...input, measures: [{ fn: 'count', column: null }] }, across);
    assert.deepEqual(c!.map((r) => [r['_state'], r['_k0'], r['_rows'], r['_l0'], r['_l1_all'], r['_l1_n'], r['_l1']]), [
      ['key', 'null', 1, null, null, null, 'null'],
      ['ok', '"north"', 2, 3, 3, 2, '350.25'],
      ['ok', '"south"', 1, 1, 1, 1, '250.25'],
    ], 'north\'s sites link to a1, a2 and a3, each counted once for the group; a3 has no cost');
  });

  test('the Action ledger takes each row once, and a receipt purge clears its values', async () => {
    const entry = (id: string, receipt: string) => ({
      ledger_id: id, organisation_id: 'org', mutation_id: `m-${id}`, receipt_id: receipt, commit_id: null, action_type: 'edit', generic_edit: true,
      risk_class: 'low', object_type: 'site', object_id: 's1', connection_id: 'c1', operation: 'update', fields: ['name'],
      prior_values: '{"name":"Alpha"}', new_values: '{"name":"Alpha renamed"}', proposer: 'p1', approvers: [], self_approved: false,
      origin: 'person', outcome: 'succeeded', reverts_mutation_id: null, proposed_at: null, executed_at: '2026-02-10T00:00:00.000Z', _marking_ids: [],
    });
    const [added1, added2] = await both((s) => s.mergeLedger([entry('l1', 'r1'), entry('l2', 'r2')]));
    assert.equal(added1, 2);
    assert.equal(added1, added2);
    const [again] = await both((s) => s.mergeLedger([entry('l1', 'r1')]));
    assert.equal(again, 0, 'a repeated write adds nothing');
    const [cleared1, cleared2] = await both((s) => s.clearLedgerValues('prior_values', ['r1']));
    assert.equal(cleared1, 1);
    assert.equal(cleared1, cleared2);
  });

  test('a read of a table as it was at an earlier point is refused before it reaches the engine', async () => {
    await assert.rejects(doris.run({ text: `select * from ${database}.site for time as of '2000-01-01 00:00:00'`, values: [] }),
      (e: { code?: string }) => e.code === 'data_silo.point_in_time_unsupported');
    await assert.rejects(doris.run({ text: `select * from ${database}.site FOR  VERSION AS OF 1`, values: [] }),
      (e: { code?: string }) => e.code === 'data_silo.point_in_time_unsupported');
  });

  test('the engine itself refuses a point-in-time read and an AI function, whoever sends it, around Silo\'s adapter (ENG-675)', async () => {
    await ensureEngineGuards(doris);
    await ensureEngineGuards(doris); // kept current, never made twice
    const direct = await mysql.createConnection({ host: HOST, port: PORT, user: 'root', password: '' });
    try {
      await assert.rejects(direct.query(`select * from ${database}.site for time as of '2000-01-01 00:00:00'`), /sql block rule: silo_point_in_time/);
      await assert.rejects(direct.query(`select * from ${database}.site FOR  VERSION AS OF 1`), /sql block rule: silo_point_in_time/);
      await assert.rejects(direct.query(`select ai_generate('hello')`), /sql block rule: silo_ai_functions/);
      await assert.rejects(direct.query(`select embed('hello')`), /sql block rule: silo_ai_functions/);
      const [rows] = await direct.query(`select count(*) as n from ${database}.site`);
      assert.equal(Number((rows as { n: unknown }[])[0]!.n), 4, 'an ordinary read is untouched');
      const [bound] = await direct.execute('select ? as v', ['for time as of']);
      assert.deepEqual(bound, [{ v: 'for time as of' }], 'a bound value is not statement text');
    } finally {
      await direct.end();
    }
  });

  test('columns are added and dropped; links are replaced; a table is emptied with its count', async () => {
    await silo.addColumns('site', [{ name: 'extra', type: 'STRING' }, { name: 'name', type: 'STRING' }]);
    assert.equal((await silo.columns('site'))?.get('extra'), 'STRING');
    await silo.dropColumns('site', ['extra', 'never_there']);
    assert.equal((await silo.columns('site'))?.has('extra'), false);
    assert.equal(await silo.truncate('site__asset'), 4);
    assert.equal((await silo.countRows('site__asset')).n, 0);
  });

  test('each organisation runs as its own engine user, which the engine keeps in its own database and vault (ENG-676)', async () => {
    const engine = createDataSiloEngine({ host: HOST, port: PORT, user: 'root', password: '', userKey: 'local-only-key-for-the-data-silo-users-0001', computeGroup: 'default_compute_group' });
    const a = { database: `${database}_a`, vault: VAULT };
    const b = { database: `${database}_b`, vault: OTHER_VAULT };
    try {
      for (const org of [a, b]) {
        await doris.run({ text: `create database ${org.database} properties ("storage_vault_name" = "${org.vault}")`, values: [] });
        // Not a shared cell: each organisation in a group of its own (D-20).
        await ensureOrganisationAccess(engine, org, org.database);
        await ensureOrganisationAccess(engine, org, org.database); // kept current, never made twice
      }
      const storeA = dataSiloStore(engine.forOrganisation(a.database), a);
      const storeB = dataSiloStore(engine.forOrganisation(b.database), b);
      await storeA.createTable('site', CURRENT);
      await storeB.createTable('site', CURRENT);
      await storeA.mergeCurrent('site', CURRENT, SITES.slice(0, 2));
      assert.equal((await storeA.countRows('site')).n, 2);
      assert.equal((await storeB.countRows('site')).n, 0);
      // Around Silo's store, as organisation A's user: the engine refuses B's database and vault.
      const asA = engine.forOrganisation(a.database);
      await assert.rejects(asA.run({ text: `select count(*) as n from ${b.database}.site`, values: [] }), (e: { code?: string }) => e.code === 'data_silo.denied' || e.code === 'data_silo.not_found');
      await assert.rejects(asA.run({ text: `create table ${b.database}.x (k int) duplicate key(k) distributed by hash(k) buckets 1`, values: [] }), { code: 'data_silo.denied' });
      await assert.rejects(asA.run({ text: `create table ${a.database}.x (k int) duplicate key(k) distributed by hash(k) buckets 1 properties ('storage_vault_name' = '${OTHER_VAULT}')`, values: [] }),
        { code: 'data_silo.denied' });
      await assert.rejects(asA.run({ text: `create database ${database}_sneaky`, values: [] }), { code: 'data_silo.denied' });
      const limits = (await doris.run({ text: `show property for '${a.database}' like 'default_workload_group'`, values: [] })).rows;
      assert.equal(limits[0]?.['Value'], a.database, 'its own workload group by default');
      // Purged: the user and its workload group go with the database.
      await doris.run({ text: `drop database ${a.database} force`, values: [] });
      await removeOrganisationAccess(engine, a);
      const gone = createDorisAdapter({ host: HOST, port: PORT, user: a.database, password: engine.passwordOf(a.database) });
      await assert.rejects(gone.run({ text: 'select 1', values: [] }), { code: 'data_silo.denied' });
      await gone.close();
    } finally {
      for (const org of [a, b]) {
        await doris.run({ text: `drop database if exists ${org.database} force`, values: [] });
        await removeOrganisationAccess(engine, org).catch(() => undefined);
      }
      await engine.close();
    }
  });

  test('in a shared cell organisations share their plan\'s workload group; the engine\'s limit is raised to Silo\'s most, and no group is made past it (ENG-692, D-20)', async () => {
    const before = Number((await doris.run({ text: `admin show frontend config like 'workload_group_max_num'`, values: [] })).rows[0]!['Value']);
    const groupsNow = (await doris.run({ text: 'select name from information_schema.workload_groups', values: [] })).rows.length;
    // The engine's limit low, as after a frontend restart with a small fe.conf; Silo's most above it.
    await doris.run({ text: `admin set all frontends config ("workload_group_max_num" = "${groupsNow + 1}")`, values: [] });
    const engine = createDataSiloEngine({
      host: HOST, port: PORT, user: 'root', password: '', userKey: 'local-only-key-for-the-data-silo-users-0001', computeGroup: 'default_compute_group',
      placement: { shared: true, maxGroups: groupsNow + 2 },
    });
    const a = { database: `${database}_sa`, vault: VAULT };
    const b = { database: `${database}_sb`, vault: VAULT };
    const c = { database: `${database}_sc`, vault: VAULT };
    const pilot = groupFor(engine.placement, { database: a.database, ownGroup: false, plan: planOf(undefined) });
    try {
      assert.equal(pilot, 'ds_plan_pilot');
      for (const org of [a, b]) {
        await doris.run({ text: `create database ${org.database} properties ("storage_vault_name" = "${org.vault}")`, values: [] });
        await ensureOrganisationAccess(engine, org, groupFor(engine.placement, { database: org.database, ownGroup: false, plan: 'pilot' }));
        const set = (await doris.run({ text: `show property for '${org.database}' like 'default_workload_group'`, values: [] })).rows;
        assert.equal(set[0]?.['Value'], pilot, 'its plan\'s group, shared');
      }
      const limit = Number((await doris.run({ text: `admin show frontend config like 'workload_group_max_num'`, values: [] })).rows[0]!['Value']);
      assert.equal(limit, groupsNow + 3, 'raised to one past Silo\'s most, which the engine needs to make the last');
      // One more group than Silo's most is refused, in words.
      await doris.run({ text: `create database ${c.database} properties ("storage_vault_name" = "${c.vault}")`, values: [] });
      await ensureOrganisationAccess(engine, c, c.database);
      await assert.rejects(ensureOrganisationAccess(engine, { database: `${database}_sd`, vault: VAULT }, `${database}_sd`), { code: 'data_silo.groups_full' });
    } finally {
      for (const org of [a, b, c]) {
        await doris.run({ text: `drop database if exists ${org.database} force`, values: [] });
        await removeOrganisationAccess(engine, org).catch(() => undefined);
      }
      await doris.run({ text: `drop user if exists '${database}_sd'@'%'`, values: [] }).catch(() => undefined);
      await doris.run({ text: `drop workload group if exists ${pilot} for default_compute_group`, values: [] }).catch(() => undefined);
      await doris.run({ text: `admin set all frontends config ("workload_group_max_num" = "${before}")`, values: [] });
      await engine.close();
    }
  });

  test('purging drops every table Silo made in the organisation\'s database', async () => {
    assert.equal(await silo.dropAll(), 5);
    assert.equal(await silo.columns('site'), undefined);
  });
});

// ----------------------------------------------------------------------------- bulk loads (ENG-679)

describe('bulk loads into a Data Silo give the same rows as statements (ENG-679, ENG-683)', { skip: reachable ? false : `no Data Silo engine on ${HOST}:${PORT} (npm run datasilo:up)` }, () => {
  let doris: DorisAdapter;
  let loader: DorisAdapter;
  let plainRef: { database: string; vault: string };
  let bulkRef: { database: string; vault: string };
  /** Statements only: the adapter has no HTTP port. */
  let plain: WarehouseStore;
  /** Every write a bulk load, three rows to a load, so each spans several. */
  let fast: WarehouseStore;
  const loads: string[] = [];

  const glyphs = 'Café ✓ 日本 😀 𠀀';
  const SITES_AND_GLYPHS = [...SITES, site('s5', glyphs, 'east', '0.000000001')];

  before(async () => {
    doris = createDorisAdapter({ host: HOST, port: PORT, user: 'root', password: '' });
    await ensureVaults(doris);
    const real = createDorisAdapter({ host: HOST, port: PORT, user: 'root', password: '', httpPort: HTTP_PORT, loadRedirect: 'public' });
    loader = { run: (s, o) => real.run(s, o), load: async (r) => { loads.push(r.table); await real.load!(r); }, close: () => real.close() };
    const base = `silo_bulk_${Date.now()}`;
    plainRef = { database: `${base}_plain`, vault: VAULT };
    bulkRef = { database: `${base}_bulk`, vault: VAULT };
    for (const ref of [plainRef, bulkRef]) await doris.run({ text: `create database ${ref.database} properties ("storage_vault_name" = "${VAULT}")`, values: [] });
    plain = dataSiloStore(doris, plainRef);
    fast = dataSiloStore(loader, bulkRef, { bulkRows: 1, rowsPerLoad: 3 });
    for (const store of [plain, fast]) {
      await store.createTable('site', CURRENT);
      await store.createTable('site__history', HISTORY_COLUMNS);
      await store.createTable('site__asset', LINK_COLUMNS);
      await store.createTable(LEDGER_TABLE, LEDGER_COLUMNS);
    }
  });
  after(async () => {
    for (const ref of [plainRef, bulkRef]) if (ref !== undefined) await doris.run({ text: `drop database if exists ${ref.database} force`, values: [] });
    await doris?.close();
    await loader?.close();
  });

  const both = async <T>(op: (s: WarehouseStore) => Promise<T>): Promise<[T, T]> => [await op(plain), await op(fast)];
  const tablesIn = async (ref: { database: string }) => (await doris.run({ text: `show tables from ${ref.database}`, values: [] })).rows.map((r) => String(Object.values(r)[0]));

  test('text outside the Basic Multilingual Plane reads back as it was written, by either path (ENG-683)', async () => {
    await both((s) => s.mergeCurrent('site', CURRENT, SITES_AND_GLYPHS));
    const [a, b] = await both((s) => s.readCurrent('site', ['name'], ['s5']));
    assert.equal(a.rows[0]!['name'], JSON.stringify(glyphs));
    assert.equal(b.rows[0]!['name'], JSON.stringify(glyphs));
  });

  test('current rows merged through a staging table keep the statement path\'s rules: the first observation kept, columns not named left', async () => {
    loads.length = 0;
    const later = [
      { silo_object_id: 's1', name: 'Alpha renamed', _first_observed_at: '2030-01-01T00:00:00.000Z' },
      { silo_object_id: 's9', name: 'New one', _first_observed_at: '2030-01-01T00:00:00.000Z' },
    ];
    await both((s) => s.mergeCurrent('site', [ID_COLUMN, { name: 'name', type: 'STRING' }, FIRST_OBSERVED_COLUMN], later));
    assert.equal(loads.length, 1);
    assert.match(loads[0]!, /^silo_stage_[0-9a-f]{16}$/, 'merged through a staging table');
    const ids = ['s1', 's2', 's3', 's4', 's5', 's9'];
    const columns = ['name', 'region', 'amount', 'active', 'opened', 'seen', 'doc', '_connection_ids', '_first_observed_at'];
    const [a, b] = await both((s) => s.readCurrent('site', columns, ids));
    assert.deepEqual(byId(a.rows), byId(b.rows), 'the same rows, value for value');
    const s1 = b.rows.find((r) => r['silo_object_id'] === 's1')!;
    assert.equal(s1['name'], '"Alpha renamed"');
    assert.equal(s1['region'], '"north"', 'a column the write did not name is left');
    assert.equal(s1['_first_observed_at'], '"2026-01-01T00:00:00Z"', 'the first observation is kept');
    assert.equal(b.rows.find((r) => r['silo_object_id'] === 's9')!['_first_observed_at'], '"2030-01-01T00:00:00Z"');
    assert.deepEqual((await tablesIn(bulkRef)).filter((t) => t.startsWith('silo_stage_')), [], 'the staging table is gone');
  });

  test('history and links are appended by bulk loads, a load per three rows, and read back as the statement path\'s', async () => {
    loads.length = 0;
    const change = (id: string, property: string, previous: string | null, next: string, at: string) => ({
      silo_object_id: id, property, previous_value: previous, new_value: next, observed_at: at, connection_ids: ['c1'], _ontology_version: 'o1',
    });
    const history = [
      change('s1', 'name', '"Alpha"', '"Alpha 2"', '2026-01-10T00:00:00.000Z'),
      change('s1', 'name', '"Alpha 2"', '"Alpha renamed"', '2026-02-10T00:00:00.123456Z'),
      change('s2', 'amount', '3.1', '4', '2026-01-20T00:00:00.000Z'),
      change('s2', 'name', null, '"Beta"', '2025-12-01T00:00:00.000Z'),
      change('s5', 'name', '"x"', JSON.stringify(glyphs), '2026-01-21T00:00:00.000Z'),
    ];
    await both((s) => s.insertHistory('site__history', history));
    assert.deepEqual(loads, ['site__history', 'site__history'], 'five rows, three to a load');
    const [a, b] = await both((s) => s.changesBetween('site__history', ['name', 'amount'], '2025-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', ['s1', 's2', 's5'], 10));
    assert.deepEqual(a, b);
    assert.equal(b.length, 5);
    const links = [['s1', 'a1'], ['s1', 'a2'], ['s2', 'a2'], ['s3', 'a3']].map(([from, to]) => ({ from_object_id: from, to_object_id: to, ...lineage }));
    await both((s) => s.replaceLinks('site__asset', links, 2));
    await both((s) => s.replaceLinks('site__asset', links, 2));
    const [n1, n2] = await both((s) => s.countRows('site__asset'));
    assert.equal(n1.n, 4, 'replaced, not added to');
    assert.equal(n2.n, 4);
  });

  test('the Action ledger takes each row once through a staging table, and says how many it added', async () => {
    const entry = (id: string) => ({
      ledger_id: id, organisation_id: 'org', mutation_id: `m-${id}`, receipt_id: `r-${id}`, commit_id: null, action_type: 'edit', generic_edit: true,
      risk_class: 'low', object_type: 'site', object_id: 's1', connection_id: 'c1', operation: 'update', fields: ['name'],
      prior_values: '{"name":"Alpha"}', new_values: '{"name":"Alpha renamed"}', proposer: 'p1', approvers: [], self_approved: false,
      origin: 'person', outcome: 'succeeded', reverts_mutation_id: null, proposed_at: null, executed_at: '2026-02-10T00:00:00.000Z', _marking_ids: [],
    });
    const [a1, b1] = await both((s) => s.mergeLedger(['l1', 'l2', 'l3', 'l4'].map(entry)));
    assert.equal(a1, 4);
    assert.equal(b1, 4);
    const [a2, b2] = await both((s) => s.mergeLedger(['l1', 'l5'].map(entry)));
    assert.equal(a2, 1, 'l1 was there already');
    assert.equal(b2, 1);
  });

  test('JSON text that is not JSON is refused before either path sends it, where the engine would keep a null (ENG-684)', async () => {
    const row = (doc: string) => ({ silo_object_id: 's2', doc, doc__disputed: false, doc__sources: 1, _first_observed_at: '2026-01-01T00:00:00.000Z' });
    const columns = [ID_COLUMN, ...propertyColumns('doc', 'JSON'), FIRST_OBSERVED_COLUMN];
    for (const text of ['not json', 'nul', 'hello', '{broken', 'true x']) {
      await assert.rejects(plain.mergeCurrent('site', columns, [row(text)]), { code: 'data_silo.invalid' }, `statements refuse ${text}`);
      await assert.rejects(fast.mergeCurrent('site', columns, [row(text)]), { code: 'data_silo.invalid' }, `bulk refuses ${text}`);
    }
    const [a, b] = await both((s) => s.readCurrent('site', ['doc'], ['s2']));
    assert.deepEqual(a.rows, b.rows);
    assert.equal(b.rows[0]!['doc'], '{"floors":3,"note":"has \\"quotes\\""}', 'the row as it was');
    assert.deepEqual((await tablesIn(bulkRef)).filter((t) => t.startsWith('silo_stage_')), [], 'no staging table stays');
  });

  test('a value the engine cannot read as its column\'s type fails the whole load: nothing lands and no staging table stays', async () => {
    const before = (await fast.countRows('site__history')).n;
    const good = { silo_object_id: 's1', property: 'name', previous_value: null, new_value: '"fine"', observed_at: '2026-03-01T00:00:00.000Z', connection_ids: ['c1'], _ontology_version: 'o1' };
    const bad = { ...good, observed_at: 'yesterday' };
    await assert.rejects(fast.insertHistory('site__history', [good, bad]), { code: 'data_silo.invalid' });
    assert.equal((await fast.countRows('site__history')).n, before, 'not even the good row');
    await assert.rejects(fast.mergeCurrent('site', [ID_COLUMN, ...propertyColumns('opened', 'DATE'), FIRST_OBSERVED_COLUMN],
      [{ silo_object_id: 's1', opened: '2026-13-45', opened__disputed: false, opened__sources: 1, _first_observed_at: '2026-01-01T00:00:00.000Z' }]), { code: 'data_silo.invalid' });
    const [row] = (await fast.readCurrent('site', ['opened'], ['s1'])).rows;
    assert.equal(row!['opened'], '"2025-06-30"', 'the row as it was');
    assert.deepEqual((await tablesIn(bulkRef)).filter((t) => t.startsWith('silo_stage_')), []);
  });

  test('a staging table the engine would keep outside the organisation\'s vault is removed and refused', async () => {
    const wrong = dataSiloStore(loader, { database: bulkRef.database, vault: OTHER_VAULT }, { bulkRows: 1 });
    await assert.rejects(wrong.mergeCurrent('site', CURRENT, SITES.slice(0, 1)), { code: 'data_silo.wrong_vault' });
    assert.deepEqual((await tablesIn(bulkRef)).filter((t) => t.startsWith('silo_stage_')), []);
  });
});
