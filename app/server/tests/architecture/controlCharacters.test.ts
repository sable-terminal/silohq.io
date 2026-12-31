// No source file holds a control character (ENG-848). A pattern written with \b inside a script that read it as a
// backspace kept 0x08 in the Data Silo's error patterns, so "access denied" and "unknown table" were never recognised;
// the same slipped into Ask's alternatives check (ENG-847) before it was caught. Tabs and line ends are allowed.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadFailure } from '../../src/infra/doris.infra.ts';
import { all } from './source.helper.ts';

test('no source file holds a control character other than a tab or a line end', () => {
  // eslint-disable-next-line no-control-regex
  const offenders = all.filter((f) => /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(f.source)).map((f) => f.file);
  assert.deepEqual(offenders, []);
});

test('the Data Silo\'s refusals are recognised by their words (ENG-848)', () => {
  assert.equal(loadFailure({ Message: 'errCode = 2, detailMessage = Access denied for user silo_reader' }, 200).code, 'data_silo.denied');
  assert.equal(loadFailure({ msg: 'no privilege to load into this table' }, 200).code, 'data_silo.denied');
  assert.equal(loadFailure({ Message: 'Unknown table orders' }, 200).code, 'data_silo.not_found');
  assert.equal(loadFailure({ Message: 'table orders does not exist' }, 200).code, 'data_silo.not_found');
  assert.equal(loadFailure({ Message: 'something else went wrong' }, 500).code, 'data_silo.failed');
});
