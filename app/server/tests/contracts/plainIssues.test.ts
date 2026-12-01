// A request at fault is told what to fix in plain words (the UI walkthrough, 2026-12-01): each
// rule a field broke is said as a person reads it beside the field, never Zod's own wording; a
// schema's own message is kept as written.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { issuesOf } from '../../src/middleware/validate.middleware.ts';

const said = (schema: z.ZodType, value: unknown) => Object.fromEntries(issuesOf('body', schema.safeParse(value).error!).map((i) => [i.path, i.message]));

test('each rule broken is said in plain words', () => {
  const schema = z.strictObject({
    name: z.string().min(1).max(5), email: z.email(), id: z.uuid(), n: z.int().min(2), kind: z.enum(['a', 'b']), site: z.url(),
    list: z.array(z.string()).min(2), code: z.string().max(3), domain: z.string().regex(/^x$/, 'must be a domain name'),
  });
  assert.deepEqual(said(schema, { name: '', email: 'nope', id: 'x', n: 1.5, kind: 'c', site: 'foo', list: [], code: 'abcdef', domain: 'y', extra: 1 }), {
    'body.name': 'is required',
    'body.email': 'must be an email address, such as name@example.com',
    'body.id': 'is not a valid reference',
    'body.n': 'must be a whole number',
    'body.kind': 'must be one of: a, b',
    'body.site': 'must be a web address, such as https://example.com',
    'body.list': 'needs at least 2 items',
    'body.code': 'may have at most 3 characters',
    'body.domain': 'must be a domain name',
    'body': 'has a field Silo does not know: extra',
  });
  assert.deepEqual(said(z.strictObject({ name: z.string(), age: z.number().max(10) }), { age: 11 }), { 'body.name': 'is required', 'body.age': 'must be at most 10' });
});

test('no message keeps Zod\'s wording', () => {
  const schema = z.strictObject({ a: z.string().min(3), b: z.number().gt(0), c: z.boolean(), d: z.union([z.string(), z.number()]), e: z.iso.datetime() });
  for (const message of Object.values(said(schema, { a: 'x', b: 0, c: 'yes', d: true, e: 'soon' }))) {
    assert.doesNotMatch(message, /Invalid|Too (small|big)|expected|received/, message);
  }
});
