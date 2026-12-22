// ENG-687 (Data Silo 13.1), without the engine: the organisation's database names, the roles each grant becomes, the
// engine's answers in plain words (one answer for anything beyond a person's access, the engine's own words kept only
// about their own SQL), the statements the generator renders, and one statement at a time.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AuthoredOutcome } from '../../src/infra/doris.infra.ts';
import {
  databasesRead, engineNameOf, mustBeOneStatement, outcomeOf, personUserOf, prefixOf, readRoleOf, refreshGroupOf, rolesHeld, shownEngineMessage, typeWords, writeRoleOf,
} from '../../src/services/warehouse-access/dataSilo.service.ts';
import { formatOf, separatorOf, typeOfValues } from '../../src/services/warehouse-access/dataSiloLoad.service.ts';
import {
  createOwnDatabase, grantRole, grantRoleRead, grantRoleWrite, killQuery, sessionLimits, showGrants,
} from '../../src/services/warehouse-schema/generator/doris.generator.ts';

const failed = (engineMessage: string): AuthoredOutcome => ({ ok: false, reason: 'failed', engineMessage });

describe('the organisation\'s own databases, named and granted (ENG-687)', () => {
  test('the prefix comes from the slug: lower case, underscores, at most 20 characters, a letter first, never "ds"', () => {
    assert.equal(prefixOf('ravensmere'), 'ravensmere');
    assert.equal(prefixOf('acme-ltd--uk'), 'acme_ltd_uk');
    assert.equal(prefixOf('9lives'), 'o9lives');
    assert.equal(prefixOf('a-very-long-organisation-slug'), 'a_very_long_organisa');
    assert.equal(prefixOf('a-very-long-organisatio-slug'), 'a_very_long_organisa');
    assert.equal(prefixOf('abcdefghijklmnopqrs-tuv'), 'abcdefghijklmnopqrs', 'never ending in an underscore');
    assert.equal(prefixOf('ds'), 'ds_org');
    assert.equal(engineNameOf('acme', 'sales'), 'acme_sales');
    assert.ok(engineNameOf(prefixOf('a'.repeat(63)), 'b'.repeat(40)).length <= 64, 'always within the engine\'s 64');
  });

  test('roles and users are named from identifiers, never from what people type', () => {
    const id = '0193a7f2-1c4b-7d6e-8f80-1234567890ab';
    assert.equal(readRoleOf(id), 'dsr_7d6e8f801234567890ab');
    assert.match(readRoleOf(id), /^dsr_[0-9a-f]{20}$/);
    assert.match(writeRoleOf(id), /^dsw_[0-9a-f]{20}$/);
    assert.match(personUserOf(id), /^dsp_[0-9a-f]{20}$/);
    assert.deepEqual([...rolesHeld([{ Roles: `${readRoleOf(id)},${writeRoleOf(id)},admin` }])].sort(), [readRoleOf(id), writeRoleOf(id)].sort(), 'only the Data Silo\'s roles');
    assert.deepEqual([...rolesHeld([{ Roles: '' }])], []);
  });

  test('the statements the generator renders: no "if not exists" for a database, quoted names, limits as quoted numbers', () => {
    assert.equal(createOwnDatabase('acme_sales', 'ds_vault').text, "create database `acme_sales` properties ('storage_vault_name' = 'ds_vault')");
    assert.equal(grantRoleRead('dsr_x', 'acme_sales').text, "grant select_priv, show_view_priv on `acme_sales`.* to role 'dsr_x'");
    assert.match(grantRoleWrite('dsw_x', 'acme_sales').text, /load_priv, alter_priv, create_priv, drop_priv on `acme_sales`\.\* to role 'dsw_x'$/);
    assert.equal(grantRole('dsr_x', 'dsp_y').text, "grant 'dsr_x' to 'dsp_y'@'%'");
    assert.equal(showGrants('dsp_y').text, "show grants for 'dsp_y'@'%'");
    assert.equal(killQuery('a1b2c3d4e5f6a7b8-9c8d7e6f5a4b3c2d').text, "kill query 'a1b2c3d4e5f6a7b8-9c8d7e6f5a4b3c2d'");
    assert.deepEqual(sessionLimits({ rows: 10_001, timeoutSeconds: 900 }).map((s) => s.text),
      ["set sql_select_limit = '10001'", "set query_timeout = '900'", "set enable_strict_cast = 'true'"]);
    assert.throws(() => killQuery('1; drop database x'), /letters, digits/);
    assert.throws(() => createOwnDatabase('acme_sales', "x' or 1"), /letters, digits/);
  });
});

describe('one statement at a time, and no session hints (ENG-687)', () => {
  test('a script, a semicolon in a comment, a SET_VAR hint and nothing at all are refused; one statement passes', () => {
    assert.doesNotThrow(() => mustBeOneStatement('select 1;'));
    assert.doesNotThrow(() => mustBeOneStatement(`select 'a;b' -- the total\n`));
    assert.throws(() => mustBeOneStatement('set sql_select_limit = 0; select 1'), { code: 'data_silo.one_statement' });
    assert.throws(() => mustBeOneStatement('select 1 /* ; */'), { code: 'data_silo.semicolon_in_comment' });
    assert.throws(() => mustBeOneStatement('select /*+ SET_VAR(query_timeout = 99999) */ 1'), { code: 'data_silo.session_hint' });
    assert.throws(() => mustBeOneStatement(' -- nothing\n'), { code: 'data_silo.statement_empty' });
  });

  test('nothing outside the organisation\'s databases (ENG-696): storage, requests and the engine\'s machines are refused in plain words', () => {
    assert.throws(() => mustBeOneStatement('select * from s3("uri" = "s3://b/x")'), { code: 'data_silo.outside_reach' });
    assert.throws(() => mustBeOneStatement('select * from http("uri" = "http://169.254.169.254/")'), { code: 'data_silo.outside_reach' });
    assert.throws(() => mustBeOneStatement('select * from orders into outfile "s3://b/x/"'), { code: 'data_silo.inline_storage' });
    assert.throws(() => mustBeOneStatement('export table orders to "s3://b/x/"'), { code: 'data_silo.statement_kind' });
    assert.throws(() => mustBeOneStatement('show backends'), { code: 'data_silo.statement_kind' });
    assert.throws(() => mustBeOneStatement('select * from information_schema.active_queries'), { code: 'data_silo.cluster_view' });
    assert.throws(() => mustBeOneStatement('select * from `s3`/**/("uri" = "s3://b/x")'), { code: 'data_silo.outside_reach' });
    assert.doesNotThrow(() => mustBeOneStatement('select file_name from imports'));
  });
});

describe('the engine\'s answers, in plain words (ENG-687)', () => {
  test('what exists beyond a person\'s access gets one answer, without the engine\'s words', () => {
    const beyond = [
      'Table [payroll] does not exist in database [other_org].(line 1, pos 14)',
      "Permission denied: user ['dsp_x'@'%'] does not have privilege for [priv predicate: OR, Admin_priv,Select_priv] command on [internal].[other].[payroll].[salary]",
      'Database [nope] does not exist.(line 1, pos 14)',
      "Access denied for user 'dsp_x' to database 'other_ops'",
    ];
    const answers = beyond.map((m) => outcomeOf(failed(m), 900));
    assert.equal(new Set(answers.map((a) => JSON.stringify(a))).size, 1);
    assert.deepEqual(answers[0], { status: 'failed', failureCode: 'data_silo.sql.not_found', failureMessage: 'There is no such database, table or column, or you have not been given access to it.' });
    for (const m of beyond) assert.equal(shownEngineMessage({ ok: false, reason: 'failed', engineMessage: m }), null, m);
  });

  test('writing with read access, the guards, another vault and the engine\'s own settings each say what to do', () => {
    const code = (m: string) => (outcomeOf(failed(m), 900) as { failureCode: string }).failureCode;
    assert.equal(code("LOAD command denied to user 'dsp_x'@'1.2.3.4' for table 'acme_sales.orders'"), 'data_silo.sql.write_denied');
    assert.equal(code('Access denied; you need (at least one of) the (CREATE) privilege(s) for this operation'), 'data_silo.sql.write_denied');
    assert.equal(code('sql match regex sql block rule: silo_point_in_time'), 'data_silo.sql.point_in_time');
    assert.equal(code('sql match regex sql block rule: silo_ai_functions'), 'data_silo.sql.ai_functions');
    assert.equal(code("USAGE denied to user 'dsp_x'@'1.2.3.4' for storage vault 'silo_test_vault'"), 'data_silo.sql.vault');
    assert.equal(code('Access denied; you need (at least one of) the (ADMIN) privilege(s) for this operation'), 'data_silo.sql.not_allowed');
    assert.equal(code('Access denied; you need all  [Grant_priv, Select_priv] privilege(s) for this operation'), 'data_silo.sql.not_allowed');
  });

  test('the engine\'s own refusal of what is outside, and a value that is not its column\'s type (ENG-696)', () => {
    const code = (m: string) => (outcomeOf(failed(m), 900) as { failureCode: string }).failureCode;
    assert.equal(code('sql match regex sql block rule: silo_person_bounds'), 'data_silo.sql.outside');
    assert.equal(code("abc can't cast to decimal in strict mode."), 'data_silo.sql.invalid_value');
    assert.equal(shownEngineMessage({ ok: false, reason: 'failed', engineMessage: "abc can't cast to decimal in strict mode." }), "abc can't cast to decimal in strict mode.",
      'their own value, kept for them');
  });

  test('about the person\'s own SQL, the engine\'s words are kept; cancelled and timed out are said so', () => {
    const syntax = "mismatched input 'selec' expecting {<EOF>, ';', '(', 'ADMIN'}";
    assert.deepEqual(outcomeOf(failed(syntax), 900), { status: 'failed', failureCode: 'data_silo.sql.syntax', failureMessage: 'The statement could not be read as SQL.' });
    assert.equal(shownEngineMessage({ ok: false, reason: 'failed', engineMessage: syntax }), syntax);
    assert.equal((outcomeOf(failed("Unknown column 'nocol' in 'table list' in PROJECT clause"), 900) as { failureCode: string }).failureCode, 'data_silo.sql.unknown_column');
    assert.deepEqual(outcomeOf({ ok: false, reason: 'cancelled', engineMessage: null }, 900), { status: 'cancelled' });
    assert.deepEqual(outcomeOf({ ok: false, reason: 'timeout', engineMessage: null }, 900),
      { status: 'failed', failureCode: 'data_silo.sql.timeout', failureMessage: 'The statement ran longer than 15 minutes and was stopped.' });
  });

  test('what the engine does not have is said with what to write instead (ENG-694)', () => {
    const code = (m: string) => (outcomeOf(failed(m), 900) as { failureCode: string }).failureCode;
    assert.equal(code('merge into command only support MOW unique key olapTable'), 'data_silo.sql.unique_key_only');
    assert.equal(code('Only unique table could be updated.'), 'data_silo.sql.unique_key_only');
    assert.equal(code("Can not found function 'st_buffer'"), 'data_silo.sql.no_function');
    assert.equal(shownEngineMessage({ ok: false, reason: 'failed', engineMessage: "Can not found function 'st_buffer'" }), "Can not found function 'st_buffer'");
  });

  test('a column\'s type as people write it', () => {
    assert.equal(typeWords('decimalv3(12, 2)'), 'decimal(12, 2)');
    assert.equal(typeWords('datetimev2(6)'), 'datetime(6)');
    assert.equal(typeWords('datev2'), 'date');
    assert.equal(typeWords('varchar(20)'), 'varchar(20)');
  });

  test('rows and changes are counted apart', () => {
    assert.deepEqual(outcomeOf({ ok: true, columns: [{ name: 'n', type: 'LONGLONG' }], rows: [['1'], ['2']], affectedRows: null, truncated: false }, 900),
      { status: 'succeeded', rowsReturned: 2, rowsAffected: null, truncated: false });
    assert.deepEqual(outcomeOf({ ok: true, columns: [], rows: [], affectedRows: 3, truncated: false }, 900),
      { status: 'succeeded', rowsReturned: null, rowsAffected: 3, truncated: false });
  });
});

describe('a file\'s format and its columns\' types, read for a load (ENG-688)', () => {
  test('the format from the name, then the first bytes; a CSV\'s separator from its first line, outside quotes', () => {
    assert.deepEqual(formatOf('x.parquet', Buffer.from('PAR1')), { format: 'parquet' });
    assert.deepEqual(formatOf('x.bin', Buffer.from('PAR1....')), { format: 'parquet' });
    assert.deepEqual(formatOf('x.jsonl', Buffer.from('{"a":1}')), { format: 'json', layout: 'lines' });
    assert.deepEqual(formatOf('x.json', Buffer.from(' [{"a":1}]')), { format: 'json', layout: 'array' });
    assert.deepEqual(formatOf('x.csv', Buffer.from('a;b;c\n1;2;3')), { format: 'csv', separator: ';', header: true });
    assert.deepEqual(formatOf('x.csv', Buffer.from('a,b\n'), { format: 'csv', separator: '\t', header: false }), { format: 'csv', separator: '\t', header: false });
    assert.equal(separatorOf('"a,b";c;d\n'), ';');
    assert.equal(separatorOf('a\tb\tc'), '\t');
    assert.equal(separatorOf('single'), ',');
  });

  test('a column\'s type is the narrowest all its values fit; blanks fit any; text where none does', () => {
    assert.equal(typeOfValues(['1', '-20', '']), 'integer');
    assert.equal(typeOfValues(['1', '2.50']), 'decimal');
    assert.equal(typeOfValues(['1e3', '2.5']), 'double');
    assert.equal(typeOfValues(['true', 'FALSE']), 'boolean');
    assert.equal(typeOfValues(['2026-12-01']), 'date');
    assert.equal(typeOfValues(['2026-12-01 10:00:00', '2026-12-01T10:00:00.123']), 'timestamp');
    assert.equal(typeOfValues(['{"a":1}', '[1]']), 'json');
    assert.equal(typeOfValues(['1', 'x']), 'string');
    assert.equal(typeOfValues([null, '']), 'string');
    assert.equal(typeOfValues(['12345678901234567890']), 'decimal', 'beyond a whole number\'s range');
  });

  test('what a view reads, from the engine\'s own definition: every table and column named in full (ENG-697)', () => {
    assert.deepEqual(databasesRead('select `internal`.`acme_sales`.`orders`.`id` from `internal`.`acme_sales`.`orders`'), ['internal.acme_sales']);
    assert.deepEqual(databasesRead('select `internal`.`ledger`.`s`.`who`, `internal`.`ledger`.`s`.`pay` from `internal`.`ledger`.`salaries` `s` join `internal`.`acme_sales`.`local` `l` on `internal`.`acme_sales`.`l`.`who` = `internal`.`ledger`.`s`.`who`'),
      ['internal.ledger', 'internal.acme_sales'], 'each alias named with its own table\'s database');
    assert.deepEqual(databasesRead('select `ice`.`db`.`t`.`k` from `ice`.`db`.`t`'), ['ice.db'], 'another catalog is another database');
    assert.deepEqual(databasesRead('select `internal`.`a``b`.`t`.`k` from `internal`.`a``b`.`t`'), ['internal.a`b']);
    assert.deepEqual(databasesRead('select 1'), []);
  });

  test('the group a materialised view refreshes in, from the engine\'s list of its properties (ENG-699)', () => {
    assert.equal(refreshGroupOf('{workload_group=ds_7ebf8ec892bc911f39de}'), 'ds_7ebf8ec892bc911f39de');
    assert.equal(refreshGroupOf('{replication_num=1, workload_group=normal, grace_period=0}'), 'normal');
    assert.equal(refreshGroupOf('{workload_group=}'), undefined, 'cleared');
    assert.equal(refreshGroupOf('{}'), undefined, 'never named');
    assert.equal(refreshGroupOf('{my_workload_group=x}'), undefined, 'only the property itself');
  });
});
