// A person's SQL read for where its statements end (ENG-687): as the Data Silo's engine reads it (checked on 4.2.0,
// 21 December 2026), so a second statement can never ride along with the first.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readScript, SESSION_HINT } from '../../src/utils/sqlScript.util.ts';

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
