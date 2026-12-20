// The Warehouse store kept in a Data Silo (ENG-672; docs/siloDataSilo.doc.md), on the real engine:
// Apache Doris 4.2.0 with storage separated from compute (npm run datasilo:up; skipped when it is not
// running, as it needs about 7 GiB). Each operation of the store runs here, and the same operations
// run through Silo's BigQuery store over the BigQuery stand-in (warehouse.helper.ts): the two must
// give the same answers (WH-03), compared as values, since BigQuery renders some of them differently
// as text (a null, a timestamp's fraction).
import assert from 'node:assert/strict';
import { createConnection } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { createDataSiloEngine, createDorisAdapter, derivedPassword, type DorisAdapter } from '../../src/infra/doris.infra.ts';
import mysql from 'mysql2/promise';
import {
  dataSiloStore, decimalDigits, ensureEngineGuards, ensureOrganisationAccess, isoTimestamp, jsonOf, removeOrganisationAccess, vaultOf,
} from '../../src/services/warehouse-schema/dataSiloStore.service.ts';
import { bindValue, createGuard } from '../../src/services/warehouse-schema/generator/doris.generator.ts';
import {
  FIRST_OBSERVED_COLUMN, HASHES_COLUMN, HISTORY_COLUMNS, ID_COLUMN, LEDGER_COLUMNS, LEDGER_TABLE, LINEAGE_COLUMNS, LINK_COLUMNS, propertyColumns, type Column,
} from '../../src/services/warehouse-schema/generator/warehouse.generator.ts';
import { bigQueryStore, type WarehouseStore } from '../../src/services/warehouse-schema/store.service.ts';
import { createFakeBigQuery } from './warehouse.helper.ts';

const HOST = '127.0.0.1';
const PORT = Number(process.env['DATA_SILO_TEST_PORT'] ?? 59030);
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
    assert.equal(createGuard('silo_point_in_time').text,
      'create sql_block_rule `silo_point_in_time` properties ("sql" = "(?i)\\\\bfor\\\\s+(system_)?(time|version)\\\\s+as\\\\s+of\\\\b", "global" = "true", "enable" = "true")');
    assert.deepEqual(createGuard('silo_ai_functions').values, []);
  });
  test('an organisation user\'s password is derived from the cell\'s secret, never stored, and is a literal the builder accepts (ENG-676)', () => {
    const a = derivedPassword('cell-secret-of-at-least-32-characters', 'ds_aaaa');
    assert.equal(a, derivedPassword('cell-secret-of-at-least-32-characters', 'ds_aaaa'));
    assert.notEqual(a, derivedPassword('cell-secret-of-at-least-32-characters', 'ds_bbbb'));
    assert.match(a, /^[A-Za-z0-9_-]{32}$/);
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
    await fetch(`${S3}/${BUCKET}`, { method: 'PUT' });
    for (const [vault, prefix] of [[VAULT, 'org'], [OTHER_VAULT, 'other']] as const) {
      await doris.run({ text: `create storage vault if not exists ${vault} properties ("type" = "S3", "s3.endpoint" = "http://s3:8333", "s3.region" = "us-east-1",
        "s3.bucket" = "${BUCKET}", "s3.root.path" = "${prefix}", "s3.access_key" = "local", "s3.secret_key" = "local", "provider" = "S3", "use_path_style" = "true")`, values: [] });
    }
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
        await ensureOrganisationAccess(engine, org, { cpuPercent: 40, memoryPercent: 30 });
        await ensureOrganisationAccess(engine, org, { cpuPercent: 40, memoryPercent: 30 }); // kept current, never made twice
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

  test('purging drops every table Silo made in the organisation\'s database', async () => {
    assert.equal(await silo.dropAll(), 5);
    assert.equal(await silo.columns('site'), undefined);
  });
});
