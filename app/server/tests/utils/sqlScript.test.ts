// A person's SQL read for where its statements end (ENG-687): as the Data Silo's engine reads it (checked on 4.2.0,
// 21 December 2026), so a second statement can never ride along with the first; and what it may not reach (ENG-696).
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { bindPersonBounds, createPersonBounds } from '../../src/services/warehouse-schema/generator/doris.generator.ts';
import { CLUSTER_VIEW, forBounds, INLINE_STORAGE, makesView, OUTSIDE_REACH, PERSON_BOUNDS_PATTERN, readScript, SESSION_HINT, statementKind, bindPlaceholders, placeholderOffsets } from '../../src/utils/sqlScript.util.ts';

describe('where a person\'s statements end (ENG-687)', () => {
  test('a semicolon ends a statement; a trailing one, whitespace and comments alone are left out', () => {
    assert.deepEqual(readScript('select 1').statements, ['select 1']);
    assert.deepEqual(readScript('select 1;  ').statements, ['select 1']);
    assert.deepEqual(readScript('select 1; select 2 ;').statements, ['select 1', 'select 2']);
    assert.deepEqual(readScript('  ;; -- nothing\n/* at all */ ').statements, []);
    assert.deepEqual(readScript('-- the total\nselect sum(x) from t').statements, ['-- the total\nselect sum(x) from t']);
  });

  test('a semicolon in a string or a quoted name is part of it: backslash escapes and doubled quotes, as the engine reads them', () => {
    assert.deepEqual(readScript(`select 'a;b'`).statements, [`select 'a;b'`]);
    assert.deepEqual(readScript(`select 'it''s; fine'`).statements.length, 1);
    assert.deepEqual(readScript(String.raw`select "a\";b"`).statements.length, 1);
    assert.deepEqual(readScript('select `a;b` from t').statements.length, 1);
    assert.deepEqual(readScript('select `a``;b` from t').statements.length, 1);
    // The engine reads \' as an escaped quote: the string runs on, and what follows it is one statement with it.
    assert.deepEqual(readScript(String.raw`select 'a\'; select 2; select 'b'`).statements.length, 1);
  });

  test('comments: -- with or without a space, /* */; # is not one; a semicolon inside a comment is flagged', () => {
    assert.deepEqual(readScript('select 1 --;select 2\n').semicolonInComment, true);
    assert.deepEqual(readScript('select 1 /* ; select 2 */').semicolonInComment, true);
    assert.deepEqual(readScript('select 1 -- fine\n').semicolonInComment, false);
    assert.deepEqual(readScript('select 1 #;select 2').statements.length, 2, 'the engine has no # comment: two statements');
    assert.deepEqual(readScript('select /*+ SET_VAR(a = 1) */ 1').statements.length, 1);
  });

  test('a hint that sets the session is recognised in any case and spacing', () => {
    assert.equal(SESSION_HINT.test('select /*+ SET_VAR(sql_select_limit = 5) */ 1'), true);
    assert.equal(SESSION_HINT.test('select /*+ set_var ( query_timeout=1 ) */ 1'), true);
    assert.equal(SESSION_HINT.test('select setvar(1)'), false);
  });
});

describe('the bounds of a person\'s own statements (ENG-696)', () => {
  const routes = [
    `select count(*) from s3("uri" = "s3://b/x", "format" = "csv")`,
    `select * from S3 ("uri" = "s3://b/x")`,
    `select * from hdfs("uri" = "hdfs://h:8020/x")`,
    `select * from http("uri" = "http://10.0.0.1/")`,
    `select * from file("uri" = "s3://b/x")`,
    `select * from local("file_path" = "x")`,
    `select * from frontends()`, `select * from backends()`,
    `select * from orders into outfile "s3://b/out/" format as csv`,
    `export table orders to "s3://b/x/"`,
    `load label db.l (data infile("s3://b/x") into table t) with s3 ("provider" = "S3")`,
    `select 1 from t where x = 's3.endpoint'`,
    `show frontends`, `show backends`, `show proc "/"`,
    `select * from information_schema.active_queries`,
  ];
  const allowed = [
    'select file_name, local_total, http_status from orders',
    'select * from local_orders',
    'select fs.amount from orders fs',
    'select backend, s3_path from imports',
    'show tables', 'show create table orders', 'show processlist',
  ];

  test('each way outside the organisation\'s databases is caught; ordinary names that only look alike are not', () => {
    const caught = (s: string) => OUTSIDE_REACH.test(s) || INLINE_STORAGE.test(s) || CLUSTER_VIEW.test(s);
    for (const s of routes) assert.equal(caught(s), true, s);
    for (const s of allowed) assert.equal(caught(s), false, s);
  });

  test('the engine\'s rule holds exactly the same patterns, each backslash written twice for the engine to unescape once', () => {
    const text = createPersonBounds().text;
    const held = /"sql" = "([^"]+)"/.exec(text)![1]!.replaceAll('\\\\', '\\');
    assert.equal(held, PERSON_BOUNDS_PATTERN);
    assert.match(text, /"global" = "false"/, 'bound to people only, never global');
    const engine = new RegExp(PERSON_BOUNDS_PATTERN.replace('(?i)', ''), 'i');
    for (const s of routes) assert.equal(engine.test(s), true, s);
    for (const s of allowed) assert.equal(engine.test(s), false, s);
    assert.equal(bindPersonBounds('dsp_x').text, "set property for 'dsp_x' 'sql_block_rules' = 'silo_person_bounds'");
  });
});

describe('the kinds of statement Silo runs for a person (ENG-696)', () => {
  test('queries, changes, their own tables\' definitions and descriptions; comments, backticks and brackets first change nothing', () => {
    for (const [text, kind] of [
      ['select 1', 'query'], ['  with t as (select 1) select * from t', 'query'], ['(select 1) union (select 2)', 'query'],
      ['insert into orders values (1)', 'change'], ['update orders set x = 1', 'change'], ['delete from orders', 'change'],
      ['merge into a using b on a.k = b.k when matched then update set v = b.v', 'change'],
      ['create table t (k int)', 'definition'], ['create materialized view mv as select 1', 'definition'], ['alter table t add column x int', 'definition'],
      ['drop view v', 'definition'], ['truncate table t', 'definition'], ['recover table t', 'definition'],
      ['desc orders', 'description'], ['explain select 1', 'description'], ['show tables', 'description'], ['show full columns from t', 'description'],
      ['show create table t', 'description'], ['refresh materialized view mv auto', 'definition'], ['pause materialized view job on mv', 'definition'],
      ['resume materialized view job on mv', 'definition'], ['create materialized view mv build immediate refresh auto on commit as select 1', 'definition'],
      ['/* note */ SELECT 1', 'query'], ['-- note\nselect 1', 'query'], ['/*+ SET_VAR(a = 1) */ select 1', 'query'],
    ] as const) assert.equal(statementKind(text), kind, text);
  });

  test('anything else is none: loads, exports, copies, sessions, transactions, administration, and the engine\'s own machines', () => {
    for (const text of [
      'export table orders to "s3://b/x/"', 'load label db.l (data infile("s3://b/x") into table t) with resource "r"', 'copy into t from @stage',
      'set enable_strict_cast = false', 'use other_db', 'begin', 'commit', 'rollback', 'kill query 1', 'grant select_priv on *.* to x',
      'admin set frontend config ("a" = "b")', 'show frontends', 'show backends', 'show proc "/"', 'show grants', 'show load', 'show export',
      'create database x', 'create resource r', 'create catalog c', 'backup snapshot db.s to r', 'refresh catalog c', 'install plugin from "x"',
      'switch other', 'create user x', 'create job j on schedule every 1 minute do select 1', '/* select 1 */ export table t to "s3://b"',
    ]) assert.equal(statementKind(text), undefined, text);
  });

  test('a statement that makes or changes a view or materialised view is known, so what it reads is checked (ENG-697)', () => {
    for (const text of [
      'create view v as select 1', 'CREATE  VIEW `v` AS select 1', '/* x */ alter view v as select 2', 'create view if not exists v as select 1',
      'create materialized view mv build immediate refresh auto on manual distributed by random buckets 1 as select 1',
      'alter materialized view mv replace with materialized view mv2', '-- note\ncreate\nview v as select 1',
    ]) assert.equal(makesView(text), true, text);
    for (const text of ['create table t as select * from v', 'drop view v', 'drop materialized view mv', 'select * from v', 'refresh materialized view mv auto', 'show create view v']) {
      assert.equal(makesView(text), false, text);
    }
  });

  test('the bounds read the statement without its comments and backticks, so they cannot be disguised', () => {
    const caught = (s: string) => { const b = forBounds(s); return OUTSIDE_REACH.test(b) || INLINE_STORAGE.test(b) || CLUSTER_VIEW.test(b); };
    for (const text of [
      'select * from s3 /* note */ ("uri" = "s3://b/x")', 'select * from `s3`("uri" = "s3://b/x")', 'select * from s3-- note\n("uri" = "s3://b/x")',
      'select * from t into/**/outfile "s3://b/x"', 'select * from `http`("uri" = "http://10.0.0.1/")', 'select * from S3\n(\n"uri" = "x")',
    ]) assert.equal(caught(text), true, text);
  });
});

describe('a tool\'s prepared statement (ENG-716)', () => {
  test('placeholders are the ? outside quoted text, quoted names and comments, as the engine reads them', () => {
    const text = "select ?, 'a?b', \"c?\", `d?`, 'it''s ?', 'x\\'?' -- note ?\n# also ?\n, /* and ? */ ? from t where a = ?";
    assert.equal(placeholderOffsets(text).length, 3);
    assert.equal(placeholderOffsets('select 1--?').length, 1, '-- without a space after is not a comment in MySQL');
    assert.equal(placeholderOffsets('select ? where ? > ?').length, 3);
  });

  test('each value is written as the engine reads one, so no value can end its quotes or add a clause', () => {
    assert.equal(bindPlaceholders('select ? as a, ? as b, ? as c, ? as d, ? as e', [1, -2.5, 9007199254740993n, true, null]),
      'select 1 as a, -2.5 as b, 9007199254740993 as c, TRUE as d, NULL as e');
    assert.equal(bindPlaceholders("select ? where name = 'it?'", ["x' or '1'='1"]), "select 'x'' or ''1''=''1' where name = 'it?'");
    assert.equal(bindPlaceholders('select ?', ['back\\slash \\\' quote']), "select 'back\\\\slash \\\\'' quote'");
    assert.equal(bindPlaceholders('select ?', [Buffer.from([0, 255])]), "select X'00ff'");
    assert.equal(bindPlaceholders('select ?', ['nul\u0000here']), `select X'${Buffer.from('nul\u0000here').toString('hex')}'`);
    assert.equal(bindPlaceholders('select ?', [{ decimal: '-12.50' }]), 'select -12.50');
    assert.throws(() => bindPlaceholders('select ?', [{ decimal: '1; drop table t' }]), /decimal/);
    assert.throws(() => bindPlaceholders('select ?', [Number.NaN]), /finite/);
    assert.throws(() => bindPlaceholders('select ?, ?', [1]), /2 placeholders and 1 values/);
  });
});

