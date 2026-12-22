// An alias function's body, read into tokens and written again through the SQL builder (ENG-694; D-15): what passes, how
// it is written, and what is refused in words.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { aliasBody } from '../../src/services/warehouse-schema/generator/aliasExpression.generator.ts';
import { render } from '../../src/utils/sqlBuilder.util.ts';

const written = (text: string, params = ['x']) => render(aliasBody(text, params), 'mysql');

describe('an alias function\'s body (ENG-694, D-15)', () => {
  test('one call, with its parameters, numbers, text, operators and further calls, written again from tokens', () => {
    assert.deepEqual(written('round(x * 1.2, 2)'), { text: 'round(`x` * 1.2,2)', values: [] });
    assert.equal(written("IF(x > 1, 'big', \"small\")").text, "if(`x` > 1,'big','small')");
    assert.equal(written('cast(x as varchar(10))').text, 'cast(`x` as varchar(10))');
    assert.equal(written(`concat('it''s', 'a"b')`).text, `concat('it''s','a"b')`, 'quotes doubled');
    assert.ok(!written('abs(x - -1)').text.includes('--'), 'two minus signs never meet as a comment');
  });

  test('refused in words: anything but one call, reading, names with dots, comments, semicolons, backticks, AI functions, unknown words', () => {
    const refused = (text: string, words: RegExp, params = ['x']) =>
      assert.throws(() => aliasBody(text, params), (e: { code?: string; message?: string }) => e.code === 'data_silo.function_body' && words.test(e.message ?? ''), text);
    refused('x + 1000', /one call of a function/);
    refused('abs(x) + 1', /one call of a function/);
    refused('round(x) x', /one call of a function/);
    refused('abs(x) abs(x)', /one call of a function/);
    refused('round(x', /never closed/);
    refused('round(x))', /never opened/);
    refused('abs((select max(a) from t))', /reads no table/);
    refused('other_db.fn(x)', /names no table or database/);
    refused('abs(t.x)', /names no table or database/);
    refused('abs(x) -- note', /comments/);
    refused('abs(x); drop database d', /semicolon/);
    refused('abs(`x`)', /backticks/);
    refused('ai_classify(x)', /AI functions are off/);
    refused('abs(y)', /y is not one of the function's parameters \(x\)/);
    refused("concat('open, x)", /not closed/);
    refused('abs(x) /* c */', /comments/);
    refused('abs(1.2.3)', /is not a number/);
    refused('abs(x) & 1', /& cannot be in/);
    refused(String.raw`concat(x, 'a\b')`, /cannot hold a backslash/);
  });
});
