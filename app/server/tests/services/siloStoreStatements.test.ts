// D326: the statements of a Silo kept in a customer's own database or warehouse, as the SQL engine
// generates them for each dialect (services/connect-runtime/protocols/sql/store.protocol.ts): names
// quoted, values bound and cast, statements kept within every dialect's limits.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { StoreColumn, StoreOperation } from '../../src/contracts/connect-runtime/siloStore.contract.ts';
import { keptColumnOf, keptTableOf } from '../../src/contracts/import-loader/load.contract.ts';
import { TypedValue } from '../../src/services/connect-runtime/protocols/sql/write.protocol.ts';
import { checkReadBack, STORE_DIALECTS, storeStatements } from '../../src/services/connect-runtime/protocols/sql/store.protocol.ts';

const COLUMNS: StoreColumn[] = [
  { name: '_row_ref', type: 'string', required: true },
  { name: '_received_at', type: 'timestamp', required: true },
  { name: 'amount', type: 'decimal', required: false },
  { name: 'units', type: 'integer', required: false },
  { name: 'paid', type: 'boolean', required: false },
  { name: 'due', type: 'date', required: false },
  { name: 'extra', type: 'json', required: false },
];
const ROW = ['r1', '2026-12-14T10:00:00.123Z', '12.50', 3, true, '2026-12-31', { a: 1 }];
const FILE = '0193b3a0-0000-7000-8000-000000000001';
const AT = '2026-12-14T10:00:00.000Z';

const run = (dialect: (typeof STORE_DIALECTS)[number], op: StoreOperation) => storeStatements(dialect, 'silo_copies', op);

describe('a kept Silo\'s statements (D326)', () => {
  test('a table is made with each dialect\'s types, system columns not null', () => {
    const create: StoreOperation = { op: 'create_table', table: 'silo_abc_invoices', columns: COLUMNS };
    assert.equal(run('postgres', create)[0]!.text,
      'create table if not exists "silo_copies"."silo_abc_invoices" ("_row_ref" text not null, "_received_at" timestamptz not null, "amount" numeric(38,9), '
      + '"units" bigint, "paid" boolean, "due" date, "extra" jsonb)');
    assert.match(run('sqlserver', create)[0]!.text, /^create table \[silo_copies\]\.\[silo_abc_invoices\] \(\[_row_ref\] nvarchar\(max\) not null, \[_received_at\] datetimeoffset\(6\) not null/);
    assert.match(run('oracle', create)[0]!.text, /^create table "silo_copies"\."silo_abc_invoices" \("_row_ref" varchar2\(4000\) not null.*"paid" number\(1\).*"extra" clob\)$/);
    assert.match(run('mysql', create)[0]!.text, /`_received_at` datetime\(6\) not null.*`extra` json\)$/);
    assert.match(run('snowflake', create)[0]!.text, /"_received_at" timestamp_tz not null.*"extra" variant\)$/);
    assert.match(run('databricks', create)[0]!.text, /`amount` decimal\(38,9\).*`extra` string\)$/);
    assert.match(run('bigquery', create)[0]!.text, /`_received_at` TIMESTAMP not null.*`extra` JSON\)$/);
    for (const d of STORE_DIALECTS) assert.deepEqual(run(d, create)[0]!.values, [], `${d}: no values in a table's definition`);
  });

  test('values are bound and cast as their columns; nothing of a value reaches the text', () => {
    const insert: StoreOperation = { op: 'insert_rows', table: 't', columns: COLUMNS, rows: [ROW as never] };
    const pg = run('postgres', insert);
    assert.equal(pg.length, 1);
    assert.equal(pg[0]!.text, 'insert into "silo_copies"."t" ("_row_ref", "_received_at", "amount", "units", "paid", "due", "extra") values '
      + '($1, cast($2 as timestamptz), cast($3 as numeric(38,9)), cast($4 as bigint), $5, cast($6 as date), cast($7 as jsonb))');
    assert.deepEqual(pg[0]!.values, ['r1', '2026-12-14T10:00:00.123000Z', '12.50', '3', true, '2026-12-31', '{"a":1}']);
    // MySQL keeps an instant as its UTC wall clock, and casts a whole number as SIGNED.
    const my = run('mysql', insert)[0]!;
    assert.match(my.text, /cast\(\? as signed\)/);
    assert.equal(my.values[1], '2026-12-14 10:00:00.123000');
    // Oracle: numbers read with an explicit decimal point, booleans as 1 or 0, dates and instants by format.
    const ora = run('oracle', insert)[0]!;
    assert.match(ora.text, /^insert all into "silo_copies"\."t" \(.*\) values \(:1, to_timestamp_tz\(:2, 'YYYY-MM-DD"T"HH24:MI:SS\.FF6TZH:TZM'\), to_number\(:3, '9+\.9+', 'NLS_NUMERIC_CHARACTERS=''\.,'''\), to_number\(:4\), :5, to_date\(:6, 'YYYY-MM-DD'\), :7\) select 1 from dual$/);
    assert.equal(ora.values[1], '2026-12-14T10:00:00.123000+00:00');
    assert.equal(ora.values[4], 1);
    // A statement API binds typed values.
    const bq = run('bigquery', insert)[0]!;
    assert.match(bq.text, /cast\(@p3 as NUMERIC\).*parse_json\(@p7\)/);
    assert.ok(bq.values.every((v) => v instanceof TypedValue));
    assert.deepEqual(bq.values.map((v) => (v as TypedValue).type), ['string', 'date-time', 'string', 'integer', 'boolean', 'date', 'string']);
    // Snowflake evaluates no function in an INSERT's VALUES: the rows are selected from VALUES and converted there.
    const sf = run('snowflake', insert)[0]!;
    assert.match(sf.text, /^insert into "silo_copies"\."t" \(.*\) select "COLUMN1", cast\("COLUMN2" as timestamp_tz\), cast\("COLUMN3" as number\(38,9\)\).*parse_json\("COLUMN7"\) from values \(\?, \?, \?, \?, \?, \?, \?\)$/);
    for (const d of STORE_DIALECTS) {
      const text = run(d, insert).map((s) => s.text).join(' ');
      assert.ok(!text.includes('r1') && !text.includes('12.50') && !text.includes('2026'), `${d}: a value in the text`);
    }
  });

  test('a value that is not of its column\'s type is refused by column, never echoed', () => {
    for (const [i, bad] of [[2, 'twelve'], [3, 1.5], [4, 'yes'], [5, '31/12/2026'], [1, 'yesterday']] as const) {
      const row = [...ROW];
      row[i] = bad;
      assert.throws(() => run('postgres', { op: 'insert_rows', table: 't', columns: COLUMNS, rows: [row as never] }), (error: Error & { code?: string; details?: { column?: string } }) => {
        assert.equal(error.code, 'silo_store.value_type');
        assert.equal(error.details?.column, COLUMNS[i]!.name);
        assert.ok(!error.message.includes(String(bad)));
        return true;
      });
    }
  });

  test('statements stay within every dialect\'s limits', () => {
    const rows = Array.from({ length: 1_200 }, (_, i) => [`r${i}`, AT, '1', 1, false, '2026-01-01', null]);
    const insert: StoreOperation = { op: 'insert_rows', table: 't', columns: COLUMNS, rows: rows as never };
    // SQL Server takes 2,100 values and 1,000 rows a statement; Databricks is kept to 1,000 values.
    for (const [d, most] of [['sqlserver', 2_000], ['databricks', 1_000], ['postgres', 30_000], ['oracle', 10_000]] as const) {
      const statements = run(d, insert);
      assert.ok(statements.every((s) => s.values.length <= most), `${d}: values per statement`);
    }
    assert.equal(run('postgres', insert).length, 2, 'Postgres: 1,000 rows an insert');
    assert.equal(run('sqlserver', insert).length, 5, 'SQL Server: 285 rows of 7 values in 2,000');
    // Row references 900 to a list (Oracle takes 1,000 in an IN list).
    const refs = Array.from({ length: 2_000 }, (_, i) => `r${i}`);
    const replace = run('oracle', { op: 'delete_file_rows', table: 't', fileId: FILE, receivedAt: AT, replacing: { definitionVersion: 2, rowRefs: refs } });
    assert.equal(replace.length, 4, 'the other versions, then three lists of row references');
    assert.match(replace[0]!.text, /"_definition_version" <> to_number\(:3\)$/);
    assert.equal(run('sqlserver', { op: 'set_certain', table: 't', column: 'amount__method', fileId: FILE, receivedAt: AT, rowRefs: refs }).length, 3);
  });

  test('a file\'s rows, rows past retention, a confirmed value, columns added and a table dropped', () => {
    assert.equal(run('postgres', { op: 'delete_file_rows', table: 't', fileId: FILE, receivedAt: AT })[0]!.text,
      'delete from "silo_copies"."t" where "_received_at" = cast($1 as timestamptz) and "_file_id" = $2');
    assert.equal(run('postgres', { op: 'delete_received_before', table: 't', before: AT })[0]!.text,
      'delete from "silo_copies"."t" where "_received_at" < cast($1 as timestamptz)');
    const certain = run('postgres', { op: 'set_certain', table: 't', column: 'amount__method', fileId: FILE, receivedAt: AT, rowRefs: ['a', 'b'] })[0]!;
    assert.equal(certain.text, 'update "silo_copies"."t" set "amount__method" = $1 where "_received_at" = cast($2 as timestamptz) and "_file_id" = $3 and "_row_ref" in ($4, $5)');
    assert.deepEqual(certain.values, ['certain', '2026-12-14T10:00:00.000000Z', FILE, 'a', 'b']);
    const add: StoreOperation = { op: 'add_columns', table: 't', columns: [{ name: 'a', type: 'string', required: true }, { name: 'b', type: 'integer', required: false }] };
    assert.equal(run('postgres', add)[0]!.text, 'alter table "silo_copies"."t" add column "a" text, add column "b" bigint');
    assert.equal(run('oracle', add)[0]!.text, 'alter table "silo_copies"."t" add ("a" varchar2(4000), "b" number(19))');
    assert.equal(run('sqlserver', add)[0]!.text, 'alter table [silo_copies].[t] add [a] nvarchar(max), [b] bigint');
    assert.equal(run('databricks', add)[0]!.text, 'alter table `silo_copies`.`t` add columns (`a` string, `b` bigint)');
    assert.equal(run('snowflake', add)[0]!.text, 'alter table "silo_copies"."t" add column "a" varchar, "b" number(19,0)');
    assert.equal(run('oracle', { op: 'drop_table', table: 't' })[0]!.text, 'drop table "silo_copies"."t" purge');
    assert.equal(run('mysql', { op: 'drop_table', table: 't' })[0]!.text, 'drop table if exists `silo_copies`.`t`');
    assert.equal(checkReadBack('postgres', 'silo_copies', 't', 'x').text, 'select "_row_ref" as "row_ref", "value" as "value" from "silo_copies"."t" where "_row_ref" = $1');
  });

  test('names Silo makes fit every dialect, and Siloes in one schema never meet', () => {
    const a = '0193b3a0-0000-7000-8000-0000000000aa';
    const b = '0193b3a0-0000-7000-8000-0000000000bb';
    assert.equal(keptTableOf(a, 'obj__invoices'), 'silo_0000000000aa_invoices');
    assert.notEqual(keptTableOf(a, 'obj__invoices'), keptTableOf(b, 'obj__invoices'));
    const long = keptTableOf(a, `obj__${'x'.repeat(59)}`);
    assert.equal(long.length, 60);
    assert.match(long, /^silo_0000000000aa_x+_[0-9a-f]{8}$/);
    assert.equal(keptColumnOf('amount'), 'amount');
    const method = keptColumnOf(`${'f'.repeat(60)}__extraction_id`);
    assert.equal(method.length, 60);
    assert.notEqual(method, keptColumnOf(`${'f'.repeat(60)}__method`));
  });
});
