// The SQL page's script, split into statements (ENG-687): sent one at a time, in order, each as it was written. A
// semicolon in a string, a quoted name or a comment does not end one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitStatements } from '../src/utils/sqlScript.util.ts';

test('a script splits at semicolons outside strings, names and comments; empty statements are left out', () => {
  assert.deepEqual(splitStatements('select 1'), ['select 1']);
  assert.deepEqual(splitStatements('create table t (k int);\ninsert into t values (1);\nselect * from t;'),
    ['create table t (k int)', 'insert into t values (1)', 'select * from t']);
  assert.deepEqual(splitStatements(`select 'a;b'; select "c;d"; select \`e;f\` from x`), [`select 'a;b'`, `select "c;d"`, 'select `e;f` from x']);
  assert.deepEqual(splitStatements(`select 'it''s'; select 'a\\';b'`), [`select 'it''s'`, `select 'a\\';b'`]);
  assert.deepEqual(splitStatements('-- first;\nselect 1; /* second; */ select 2;;  '), ['-- first;\nselect 1', '/* second; */ select 2']);
  assert.deepEqual(splitStatements('  ; -- nothing\n'), []);
});
