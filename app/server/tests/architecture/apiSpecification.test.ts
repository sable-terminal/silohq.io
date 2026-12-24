// The published API (Developer Mode, ENG-724): the OpenAPI document generated from the route table is valid OpenAPI 3.1,
// lists every route a developer may call and no other, and v1 only grows: the committed snapshot
// (src/contracts/gateway/apiV1.snapshot.txt) is current, and nothing in the document breaks a caller written against it.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Validator } from '@seriousme/openapi-schema-validator';
import { z } from 'zod';
import { EVERY_TOKEN_ROUTES } from '../../src/contracts/gateway/developerScopes.contract.ts';
import { definePublicRoute } from '../../src/contracts/gateway/publicRoute.contract.ts';
import { PUBLIC_ROUTES } from '../../src/contracts/gateway/routeTable.contract.ts';
import { SIDE_ENDPOINTS } from '../../src/contracts/gateway/sideEndpoints.contract.ts';
import { ERROR_CODES } from '../../src/contracts/gateway/errorCodes.generated.ts';
import { API_SNAPSHOT_FILE, currentSurface } from '../../src/scripts/apiSnapshot.script.ts';
import {
  COMMON_ERROR_CODES, apiSurface, breakingChanges, openApiDocument, published, routeErrorCodes,
} from '../../src/services/gateway/openApi.service.ts';

const ORIGIN = 'https://silo.example';
const document = openApiDocument(PUBLIC_ROUTES, ORIGIN, SIDE_ENDPOINTS);
const TODAY = new Date().toISOString().slice(0, 10);

type Json = Record<string, any>;
const operations = (doc: Json): Json[] =>
  Object.values(doc['paths'] as Json).flatMap((item) => Object.values(item as Json) as Json[]);

test('the document is valid OpenAPI 3.1 and every reference in it resolves', async () => {
  const result = await new Validator().validate(document as never);
  assert.equal(result.valid, true, JSON.stringify(result.errors ?? []).slice(0, 2000));
  const unresolved: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (key === '$ref' && typeof inner === 'string') {
          const target = inner.replace(/^#\//, '').split('/').reduce<any>((at, part) => at?.[part], document);
          if (target === undefined) unresolved.push(inner);
        } else walk(inner);
      }
    }
  };
  walk(document);
  assert.deepEqual([...new Set(unresolved)], []);
});

test('it lists every route a developer may call, with its scope, and no browser-only route', () => {
  const ids = new Set(operations(document).map((op) => op['operationId'] as string));
  const missing = PUBLIC_ROUTES.filter((r) => published(r) && !ids.has(r.name)).map((r) => r.name);
  assert.deepEqual(missing, []);
  const leaked = PUBLIC_ROUTES.filter((r) => !published(r) && ids.has(r.name)).map((r) => r.name);
  assert.deepEqual(leaked, [], 'browser-only and webhook routes stay out');
  assert.ok(PUBLIC_ROUTES.some((r) => r.browserOnly && !r.apiClient), 'there are browser-only routes to leave out');
  for (const route of PUBLIC_ROUTES.filter((r) => published(r) && !r.apiClient)) {
    const op = operations(document).find((o) => o['operationId'] === route.name)!;
    if (EVERY_TOKEN_ROUTES.has(route.name)) {
      // A token asking who it is needs no scope (ENG-729).
      assert.deepEqual([op['x-silo-scope'], op['security']], [null, [{ oauth2: [] }, { bearer: [] }]], `${route.name} needs no scope`);
      continue;
    }
    assert.match(String(op['x-silo-scope']), /^[a-z_]+:(read|write)$/, `${route.name} names its scope`);
    assert.deepEqual(op['security'], [{ oauth2: [op['x-silo-scope']] }, { bearer: [op['x-silo-scope']] }]);
  }
  assert.deepEqual([...EVERY_TOKEN_ROUTES], ['readDeveloperIdentity'], 'only a token asking who it is goes without a scope');
  for (const name of ['oauthToken', 'oauthRevoke', 'oauthDeviceAuthorisation', 'oauthRegister', 'mcp', 'openApiDocument', 'errorCodes', 'downloadSdk', 'listCliBuilds', 'downloadCli']) {
    assert.ok(ids.has(name), `${name} is listed beside the route table`);
  }
});

test('a keyed route takes an Idempotency-Key; responses stay open and requests closed', () => {
  const keyed = PUBLIC_ROUTES.find((r) => published(r) && r.forwards?.idempotency === 'keyed')!;
  const op = operations(document).find((o) => o['operationId'] === keyed.name)!;
  assert.ok((op['parameters'] as Json[]).some((p) => p['$ref'] === '#/components/parameters/IdempotencyKey'));
  const schemas = (document['components'] as Json)['schemas'] as Json;
  const responses = Object.entries(schemas).filter(([name]) => name.endsWith('Response'));
  assert.ok(responses.length > 500);
  assert.ok(!JSON.stringify(responses).includes('"additionalProperties":false'), 'a response may gain fields');
  assert.ok(Object.entries(schemas).some(([name, s]) => name.endsWith('Body') && JSON.stringify(s).includes('"additionalProperties":false')));
});

test('every error code the document names is in the error code reference', () => {
  const reference = new Set(ERROR_CODES.map((e) => e.code));
  const named = new Set<string>([...COMMON_ERROR_CODES, ...PUBLIC_ROUTES.filter(published).flatMap(routeErrorCodes)]);
  assert.deepEqual([...named].filter((code) => !reference.has(code)), []);
});

test('the v1 snapshot is current, and nothing breaks a caller written against it', async () => {
  const recorded = await readFile(API_SNAPSHOT_FILE, 'utf8');
  const current = currentSurface();
  assert.deepEqual(breakingChanges(recorded, current, TODAY), [], 'a breaking change to v1 of the API');
  assert.ok(recorded === current, 'record the additions: node src/scripts/apiSnapshot.script.ts in app/server');
});

test('a breaking change is caught: a removed field, a new required input, a narrowed input, a removed route', () => {
  const before = [
    'op GET /api/v1/things listThings 200 model:read',
    '  query.kind string enum=a|b',
    '  response object!',
    '    things array!',
    '      [] object!',
    '        id string:uuid!',
    '        name string!',
    'op POST /api/v1/things createThing 201 model:write',
    '  body object!',
    '    name string!',
    '    note string?',
    '  response object!',
    '    id string:uuid!',
    'op DELETE /api/v1/old removeOld 204 model:write sunset=2020-01-01',
    'op DELETE /api/v1/later removeLater 204 model:write sunset=2999-01-01',
    '',
  ].join('\n');
  assert.deepEqual(breakingChanges(before, before, TODAY), []);
  const added = before
    .replace('        name string!\n', '        name string!\n        colour string\n')
    .replace('    note string?\n', '    note string?\n    tag string\n');
  assert.deepEqual(breakingChanges(before, added, TODAY), [], 'adding a response field or an optional input breaks nothing');

  const after = before
    .replace('        name string!\n', '')
    .replace('  query.kind string enum=a|b', '  query.kind string enum=a')
    .replace('    note string?\n', '    note string\n    owner string:uuid!\n')
    .replace('op DELETE /api/v1/old removeOld 204 model:write sunset=2020-01-01\n', '')
    .replace('op DELETE /api/v1/later removeLater 204 model:write sunset=2999-01-01\n', '');
  assert.deepEqual(breakingChanges(before, after, TODAY), [
    'GET /api/v1/things: query.kind no longer takes b',
    'GET /api/v1/things: response.things[].name was removed',
    'POST /api/v1/things: body.note no longer takes null',
    'POST /api/v1/things: body.owner is new and required',
    'DELETE /api/v1/later (removeLater) was removed before its sunset, 2999-01-01',
  ]);
});

test('the snapshot of the live document catches a field removed from a real route', () => {
  const surface = currentSurface();
  const blocks = surface.split(/\n(?=op )/);
  const block = blocks.find((b) => b.startsWith('op GET ') && /\n {2}response object!\n {4}[A-Za-z]+ [^\n]*!/.test(b))!;
  const field = /\n {2}response object!\n {4}([A-Za-z]+) /.exec(block)![1]!;
  const removed = surface.replace(block, block.replace(new RegExp(`\\n {4}${field} [^\\n]*`), ''));
  const key = block.split('\n')[0]!.split(' ').slice(1, 3).join(' ');
  assert.ok(breakingChanges(surface, removed, TODAY).includes(`${key}: response.${field} was removed`));
});

test('a route is deprecated with a sunset at least twelve months on, and the document marks it', () => {
  const own = PUBLIC_ROUTES.find((r) => r.ownRecords && r.method === 'GET' && !r.browserOnly)!;
  const base = {
    method: 'GET', session: 'complete', response: z.object({ ok: z.boolean() }), ownRecords: true, forwards: own.forwards,
    call: () => ({}), reply: () => ({ ok: true }),
  } as const;
  assert.throws(() => definePublicRoute({ ...base, name: 'probeTooSoon', path: '/probe/too-soon', deprecated: { since: '2027-01-01', sunset: '2027-06-01' } } as never),
    /at least twelve months/);
  assert.throws(() => definePublicRoute({ ...base, name: 'probeBadDate', path: '/probe/bad-date', deprecated: { since: '1 Jan 2027', sunset: '2028-06-01' } } as never),
    /YYYY-MM-DD/);
  const marked = definePublicRoute({ ...base, name: 'probeDeprecated', path: '/probe/deprecated', deprecated: { since: '2027-01-01', sunset: '2028-01-01', successor: own.name } } as never);
  const doc = openApiDocument([...PUBLIC_ROUTES, marked], ORIGIN, SIDE_ENDPOINTS);
  const op = operations(doc).find((o) => o['operationId'] === 'probeDeprecated')!;
  assert.equal(op['deprecated'], true);
  assert.deepEqual(op['x-silo-deprecation'], { since: '2027-01-01', sunset: '2028-01-01', successor: own.name, successorPath: own.path.replace(/:([A-Za-z0-9]+)/g, '{$1}') });
  assert.match(apiSurface(doc), /op GET \/api\/v1\/probe\/deprecated probeDeprecated 200 [a-z_]+:read sunset=2028-01-01/);
  const later = apiSurface(openApiDocument(PUBLIC_ROUTES, ORIGIN, SIDE_ENDPOINTS));
  assert.deepEqual(breakingChanges(apiSurface(doc), later, '2028-01-02'), [], 'a deprecated route may go once its sunset has passed');
  assert.equal(breakingChanges(apiSurface(doc), later, '2027-12-31').length, 1, 'but not before');
});
