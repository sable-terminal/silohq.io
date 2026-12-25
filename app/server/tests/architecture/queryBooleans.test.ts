// A yes or no in a query string is text: "false" is a non-empty string, so z.coerce.boolean() reads it as true. That
// once made the pipelines list show only archived pipelines (ENG-563). Contracts read query booleans with z.stringbool(),
// which reads "false" and "0" as false.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { all, scan } from './source.helper.ts';

test('no contract reads a boolean with z.coerce.boolean(), which takes "false" for true', async () => {
  const offenders = all.filter((f) => f.file.startsWith('contracts/') && /z\.coerce\.boolean\(/.test(scan(f.source).blank)).map((f) => f.file);
  assert.deepEqual(offenders, []);
  assert.equal(z.stringbool().parse('false'), false, 'z.stringbool() reads the text false as false');
  assert.equal(z.coerce.boolean().parse('false'), true, 'as z.coerce.boolean() does not');
});
