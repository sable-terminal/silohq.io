// connector-builder (spec 16.3): the AI route, graded against hand-built connectors as spec 16.2
// orders ("catalogue connectors ... become the grading corpus against which the AI builder is
// measured").
//
// Two fake APIs, each with a hand-built reference manifest (tests/fixtures/connectors):
// - Ledger, built from its OpenAPI document, which is wrong in places (a field it never
//   returns, two it returns undocumented, a number documented as text): no model call.
// - Tasks, built from pasted documentation through the model gateway and a fake model
//   whose first draft puts the records in the wrong place and one object at the wrong
//   path: the probe corrects the first, and one more model round the second.
// Grading reads every page of every reference object through both connections and asks
// that the built connector return the same records, by identifier, with every reference
// field equal.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { recognise } from '../../src/services/connector-builder/documentation.service.ts';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, describe, test } from 'node:test';
import { readObject } from '../../src/contracts/connect-runtime/read.contract.ts';
import { createConnection, getConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion, getConnectorSetup, getManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { confirmBuild, draftConnector, getBuild, getConnectorDraft, previewBuild, probeBuild, rebuildConnection, repairSignIn, startConnectorDraft, type BuildView } from '../../src/contracts/connector-builder/build.contract.ts';
import { manifestSchema, type Manifest } from '../../src/contracts/connect/manifest.contract.ts';
import { getManifest as getOntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { getConformanceRun, startConformanceRun } from '../../src/contracts/conformance/conformance.contract.ts';
import { charge } from '../../src/contracts/metering/charge.contract.ts';
import { route } from '../../src/infra/http.infra.ts';
import { defineService } from '../../src/infra/service.infra.ts';
import { service as conformanceService } from '../../src/routes/conformance/index.route.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as builderService } from '../../src/routes/connector-builder/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as modelGatewayService } from '../../src/routes/model-gateway/index.route.ts';
import { service as inferenceService } from '../../src/routes/schema-inference/index.route.ts';
import { compileDraft, type Draft } from '../../src/services/connector-builder/draft.service.ts';
import { draftFromOpenApi, keyField, labelOf, parseOpenApi } from '../../src/services/connector-builder/openapi.service.ts';
import { withoutFailingOptions } from '../../src/services/connector-builder/builder.service.ts';
import { toWritten } from '../../src/services/connector-builder/writtenManifest.service.ts';
import { fullIssues } from '../../src/services/visual-builder/draft.service.ts';
import { compileExpression } from '../../src/services/expression-evaluator/evaluator.service.ts';
import { reconcileObject } from '../../src/services/connector-builder/reconcile.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures', 'connectors');
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');

// ----------------------------------------------------------------------------- the fake APIs

const CUSTOMERS = Array.from({ length: 12 }, (_, i) => ({
  id: `cus_${i + 1}`, name: `Customer ${i + 1}`, email: `c${i + 1}@ledger.example`, country: i % 3 === 0 ? 'FR' : 'GB',
  created: `2026-0${(i % 9) + 1}-0${(i % 7) + 1}T09:00:00Z`,
}));
const INVOICES = Array.from({ length: 9 }, (_, i) => ({
  id: 1000 + i, customer_id: `cus_${(i % 12) + 1}`, total: (i + 1) * 10.5, status: i % 2 === 0 ? 'paid' : 'open', issued: `2026-05-0${i + 1}`,
}));
const PROJECTS = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, name: `Apollo ${i + 1}`, archived: i === 6 }));
const TASKS = Array.from({ length: 8 }, (_, i) => ({ id: 50 + i, project_id: (i % 7) + 1, title: `Task ${i + 1}`, done: i % 3 === 0, due: `2026-06-1${i}` }));

function serve(handler: (req: IncomingMessage, url: URL) => [number, unknown] | [number, string, string]): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const [status, body, type] = handler(req, new URL(req.url!, 'http://x'));
    res.statusCode = status;
    // A page of documentation is text of its own type; everything else JSON.
    res.setHeader('content-type', type ?? 'application/json');
    res.end(type === undefined ? JSON.stringify(body) : body as string);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })));
}

const cursorPage = <T>(rows: readonly T[], url: URL, size: number): [number, unknown] => {
  const from = Number(url.searchParams.get('cursor') ?? 0);
  const next = from + size < rows.length ? String(from + size) : null;
  return [200, { data: rows.slice(from, from + size), meta: { next_cursor: next } }];
};

const numberedPage = <T>(rows: readonly T[], url: URL): [number, unknown] => {
  const size = Number(url.searchParams.get('per_page') ?? 3);
  const page = Number(url.searchParams.get('page') ?? 1);
  return [200, { items: rows.slice((page - 1) * size, page * size), page, total_pages: Math.ceil(rows.length / size) }];
};

// ----------------------------------------------------------------------------- the fake model

// D364: the model writes the manifest itself. The Tasks documentation the person pastes names its
// endpoints but not their shape, so the fake model first asks to read the reference page; its
// first manifest then fails a check, its second reads the projects' records from the wrong place
// and the tasks from a path the source does not know, and what reading it found corrects both.
const REFERENCE_PAGE = `<html><head><title>Tasks API reference</title></head><body>
<h1>TASKS REFERENCE</h1><p>Responses are objects: items holds the records; page and total_pages say where you are.</p>
<p>Tasks are listed at /api/tasks. Support: help@tasks.example</p></body></html>`;

// D368: a documentation site: a first page linking, through its menu, to two more in its section and one outside it.
const SITE: Record<string, string> = {
  '/docs/site/': `<html><head><title>Tasks docs</title></head><body><nav><a href="/docs/site/projects">Projects</a> <a href="tasks">Tasks</a>
<a href="/elsewhere/blog">Blog</a> <a href="https://other.example/x">Elsewhere</a> <a href="/guides/api-keys">API keys</a></nav><main><h1>TASKS REFERENCE</h1><p>Every request carries your API key in X-Api-Key.</p></main></body></html>`,
  '/docs/site/projects': '<html><head><title>Projects</title></head><body><main><h1>Projects</h1><p>GET /api/projects lists projects in items.</p></main></body></html>',
  '/docs/site/tasks': '<html><head><title>Tasks</title></head><body><main><h1>Tasks</h1><p>GET /api/tasks lists tasks in items.</p><a href="/docs/site/projects">Projects</a></main></body></html>',
  '/elsewhere/blog': '<html><head><title>Blog</title></head><body><main><p>Not documentation.</p></main></body></html>',
  // D371: the provider's setup page, outside the API's section, as providers keep them.
  '/guides/api-keys': '<html><head><title>Create an API key</title></head><body><main><h1>Create an API key</h1><p>Open "Settings", then "Developer", and click "New key".</p></main></body></html>',
};
const siteRead: string[] = [];

const PAGING = { next: { cel: 'response.body.page < response.body.total_pages ? {"query": {"page": string(int(response.body.page) + 1)}} : stop()' }, maxPages: 100 };
const taskManifest = (o: { projectsRecords: string; tasksPath: string }) => manifestSchema.parse({
  schemaVersion: '1', identity: { name: 'Tasks', provider: 'Example', version: '0.1.0' },
  // The person gave the base URL; the model's own guess is replaced by it.
  transport: { viaAgent: false, baseUrl: 'https://tasks.example' },
  protocol: { kind: 'rest' },
  auth: { strategy: 'api_key', fields: [{ name: 'api_key', kind: 'secret', label: 'API key', role: 'api_key', location: 'header', key: 'X-Api-Key' }] },
  objects: [
    {
      name: 'projects', identifier: ['id'], fields: [{ name: 'id', type: 'integer' }, { name: 'name', type: 'string' }, { name: 'archived', type: 'boolean' }],
      source: { kind: 'rest', request: { method: 'GET', path: '/api/projects', query: { per_page: '3' } }, records: { jsonata: o.projectsRecords }, paging: PAGING },
    },
    {
      name: 'tasks', identifier: ['id'],
      fields: [
        { name: 'id', type: 'integer' }, { name: 'project_id', type: 'integer' }, { name: 'title', type: 'string' }, { name: 'done', type: 'boolean' }, { name: 'due', type: 'date' },
      ],
      source: { kind: 'rest', request: { method: 'GET', path: o.tasksPath, query: { per_page: '3' } }, records: { jsonata: 'items' }, paging: PAGING },
      relationships: [{ field: 'project_id', targetObject: 'projects', targetField: 'id', kind: 'foreign_key' }],
    },
  ],
});
// The model writes in its typed form (D364): what toWritten gives for a manifest.
const WRONG = toWritten(taskManifest({ projectsRecords: 'data', tasksPath: '/api/task-list' }));
const INVALID = { ...WRONG, objects: [WRONG.objects[0]!, { ...WRONG.objects[1]!, request: { ...WRONG.objects[1]!.request, path: '/api/tasks/{vars.project}' } }] };
const FIXED = toWritten(taskManifest({ projectsRecords: 'items', tasksPath: '/api/tasks' }));
/** D367: what the person does outside Silo first, as the model wrote it from the reference page. */
const GUIDE = {
  steps: [{ title: 'Create an API key', detail: 'In Settings, API, create a key with read access; Silo calls back at {silo.redirectUri}.', url: 'https://tasks.example/settings/api' },
    { title: 'Copy the key', detail: 'Copy it and give it to Silo.', url: 'not a page' }],
  source: null,
};

/** The fake model's answer to a request, by what the request shows of the build so far. */
function modelAnswer(body: string): unknown {
  // D371: the steps at the provider, written from its setup page and citing it.
  if (body.includes('Write the steps outside Silo')) {
    return { steps: [{ title: 'Create an API key', detail: 'Open "Settings", then "Developer", and click "New key".', url: `${tasks.url}/guides/api-keys` },
      { title: 'Remembered', detail: 'A step citing a page it was not given keeps no address.', url: 'https://elsewhere.example/old-console' }], source: `${tasks.url}/guides/api-keys`, missing: null };
  }
  const answer = (manifest: unknown, guide: object | null = null) => ({ manifest, maker: 'Example Tasks Ltd', connectGuides: guide === null ? [] : [{ way: 'sign_in', ...guide }], read: [], cannot: [] });
  // D431: a refused sign-in, corrected from the documentation: the header the key goes in.
  if (body.includes('What the system said when signing in')) {
    return answer({ ...FIXED, auth: FIXED.auth.map((a) => ({ ...a, fields: a.fields.map((f) => ({ ...f, key: 'X-Tasks-Key' })) })) });
  }
  if (body.includes('What Silo found when it read it')) return answer(FIXED);
  if (body.includes('The checks it failed')) return answer(WRONG, GUIDE);
  if (body.includes('TASKS REFERENCE')) return answer(INVALID);
  if (body.includes('Nothing here can be connected')) return { manifest: null, maker: null, connectGuides: [], read: [], cannot: [{ what: 'a streaming socket', why: 'its records arrive only over a WebSocket' }] };
  return { manifest: null, maker: null, connectGuides: [], read: [`${tasks.url}/docs/reference`], cannot: [] };
}

let ledger: { server: Server; url: string };
let tasks: { server: Server; url: string };
let withholdTasks = false;
let model: { server: Server; url: string };
const modelRequests: string[] = [];
const charges: unknown[] = [];
let cell: ConnectCell;
let root: Signed;

before(async () => {
  ledger = await serve((req, url) => {
    // Its own description, public, where a service usually publishes it (16.3 input 3).
    if (url.pathname === '/openapi.json') return [200, JSON.parse(fixture('ledger.openapi.json'))];
    if (url.pathname === '/docs/spec') return [200, JSON.parse(fixture('ledger.openapi.json'))];
    if (url.pathname === '/docs/missing') return [404, { error: 'not found' }];
    if (req.headers.authorization !== 'Bearer tok_ledger') return [401, { error: 'unauthorised' }];
    if (url.pathname === '/v2/customers') return cursorPage(CUSTOMERS, url, 5);
    if (url.pathname === '/v2/invoices') {
      const status = url.searchParams.get('status');
      return cursorPage(status === null ? INVOICES : INVOICES.filter((i) => i.status === status), url, 4);
    }
    return [404, { error: 'not found' }];
  });
  tasks = await serve((req, url) => {
    // Its reference documentation, public.
    if (url.pathname === '/docs/reference') return [200, REFERENCE_PAGE, 'text/html'];
    if (SITE[url.pathname] !== undefined) {
      siteRead.push(url.pathname);
      return [200, SITE[url.pathname]!, 'text/html'];
    }
    // The key as written, or in the header D431's correction sends it in.
    if (req.headers['x-api-key'] !== 'key_tasks' && req.headers['x-tasks-key'] !== 'key_tasks') return [401, { error: 'unauthorised' }];
    // D434: a scope the system withholds from this app, as HubSpot says it.
    if (withholdTasks && url.pathname === '/api/tasks') {
      return [403, { status: 'error', message: 'This app hasn\'t been granted all required scopes to make this call.', requiredGranularScopes: ['tasks.read'] }];
    }
    if (url.pathname === '/api/projects') return numberedPage(PROJECTS, url);
    if (url.pathname === '/api/tasks') return numberedPage(TASKS, url);
    return [404, { error: 'not found' }];
  });
  const modelServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      modelRequests.push(body);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        model: 'open-weights-test', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(modelAnswer(body)) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 400, completion_tokens: 300 },
      }));
    });
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  model = { server: modelServer, url: `http://127.0.0.1:${(modelServer.address() as AddressInfo).port}` };
  const routes = path.join(mkdtempSync(path.join(tmpdir(), 'silo-builder-')), 'routes.json');
  writeFileSync(routes, JSON.stringify([{
    role: 'connector_generation', provider: 'self_hosted', endpoint: model.url, model: 'open-weights-test', region: 'uk-lon-1',
    zeroRetention: true, maxOutputTokens: 8192,
  }]));

  // Metering stands in as a fake under its own name: what matters here is that generation is
  // charged once, keyed, and naming the manifest it bought.
  const fakeMetering = defineService({
    name: 'metering',
    needs: { redis: ['data'] },
    create: () => ({
      routes: [route(charge, {
        async handle({ body }) {
          charges.push(body);
          return { charged: true as const, transactionId: String(charges.length), operation: body.operation, pool: 'tokens' as const, weight: '6', source: 'allowance' as const };
        },
        resultRef: () => uuidv7(),
        async replay() {
          return { charged: true as const, transactionId: '1', operation: 'connector_generation' as const, pool: 'tokens' as const, weight: '6', source: 'allowance' as const };
        },
      })],
    }),
  });

  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(conformanceService, 'conformance', 'test_app');
  await cell.start(inferenceService, 'schema-inference', 'test_app');
  await cell.start(modelGatewayService, 'model-gateway', 'test_model_gateway' as 'test_app', { MODEL_ROUTES_FILE: routes });
  await cell.start(fakeMetering, 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: 'nats://127.0.0.1:1' });
  // D379: a confirmed build's objects become object types at once.
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(builderService, 'connector-builder', 'test_app');
  root = await cell.signIn('root@acme.example');
});

after(async () => {
  await cell?.close();
  for (const s of [ledger, tasks, model]) s?.server.close();
});

// ----------------------------------------------------------------------------- helpers

const gateway = () => cell.client('gateway');

async function settled(connectionId: string, who: Signed): Promise<BuildView> {
  for (let i = 0; i < 1_200; i++) {
    const view = await gateway().call(getBuild, { params: { connectionId } }, cell.as(who));
    if (!view.running && view.stage !== 'parse') return view;
    await sleep(100);
  }
  throw new Error('the build did not settle');
}

/** A reference connector from its fixture, as a hand-built one would be, with its secret. */
async function reference(file: string, baseUrl: string, secrets: Record<string, string>): Promise<{ connectionId: string; manifest: Manifest }> {
  const document = JSON.parse(fixture(file).replaceAll('{baseUrl}', baseUrl)) as Record<string, unknown>;
  const key = () => ({ ...cell.as(root), idempotencyKey: uuidv7() });
  const connector = await gateway().call(createConnector, { body: { slug: `ref-${uuidv7().slice(-12)}`, name: 'Reference', provider: 'Example', sourceRoute: 'visual' } }, key());
  await gateway().call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc(document) } }, key());
  const connection = await gateway().call(createConnection, { body: { connectorId: connector.id, name: 'Reference', owningScopeId: cell.scopes['engineering']! } }, key());
  await gateway().call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: secrets } }, cell.as(root));
  return { connectionId: connection.id, manifest: manifestSchema.parse(document) };
}

async function currentManifest(connectionId: string, who: Signed): Promise<Manifest> {
  const connection = await gateway().call(getConnection, { params: { connectionId } }, cell.as(who));
  const version = await gateway().call(getManifestVersion, { params: { connectorId: connection.connectorId, versionId: connection.manifestId } }, cell.as(who));
  return manifestSchema.parse(version.document);
}

/** Every reference object's records through both connections: the same records, every reference field equal. */
async function grade(ref: { connectionId: string; manifest: Manifest }, builtConnectionId: string, who: Signed)
  : Promise<{ objects: number; matched: number; fields: number; equalFields: number; mismatches: string[] }> {
  const built = await currentManifest(builtConnectionId, who);
  const read = async (connectionId: string, object: string, as: Signed) => (await cell.client('executor').call(readObject, {
    body: { connectionId, reason: 'probe', step: { object } },
  }, cell.as(as))).rows;
  let matched = 0;
  let fields = 0;
  let equalFields = 0;
  const mismatches: string[] = [];
  for (const object of ref.manifest.objects) {
    if (object.source.kind !== 'rest') continue;
    const sourcePath = object.source.request.path;
    const twin = built.objects.find((o) => o.source.kind === 'rest' && o.source.request.path === sourcePath);
    if (twin === undefined) {
      mismatches.push(`${object.name}: not built`);
      continue;
    }
    const want = await read(ref.connectionId, object.name, root);
    const got = await read(builtConnectionId, twin.name, who);
    const id = object.identifier[0]!;
    const twinId = twin.fields.find((f) => (f.path ?? f.name) === (object.fields.find((x) => x.name === id)!.path ?? id))!.name;
    const byId = new Map(got.map((r) => [String(r[twinId]), r]));
    if (got.length !== want.length || want.some((r) => !byId.has(String(r[id])))) {
      mismatches.push(`${object.name}: ${got.length} records, wanted ${want.length}`);
      continue;
    }
    matched += 1;
    for (const field of object.fields) {
      fields += 1;
      const twinField = twin.fields.find((f) => (f.path ?? f.name) === (field.path ?? field.name));
      const equal = twinField !== undefined && want.every((r) => JSON.stringify(byId.get(String(r[id]))![twinField.name]) === JSON.stringify(r[field.name]));
      if (equal) equalFields += 1;
      else mismatches.push(`${object.name}.${field.name}`);
    }
  }
  return { objects: ref.manifest.objects.length, matched, fields, equalFields, mismatches };
}

const noValuesIn = async (connectionId: string, values: readonly string[]) => {
  const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    'select coalesce(findings::text, \'\') || coalesce(errors::text, \'\') as kept from connect.probe_runs where connection_id = $1', [connectionId]));
  const kept = rows.map((r) => r.kept as string).join('\n');
  for (const value of values) assert.equal(kept.includes(value), false, `the build keeps no record value (${value})`);
};

// ----------------------------------------------------------------------------- tests

describe('parse, in memory', () => {
  test('ENG-783: records keyed by a code, number or reference are drafted with it, the one named for them first', () => {
    const fields = (...names: string[]) => names.map((name) => ({ name, schema: { type: 'string' } as Record<string, unknown> }));
    assert.equal(keyField('carriers', fields('carrier_code', 'name', 'mode')), 'carrier_code');
    assert.equal(keyField('shipments', fields('customer_ref', 'carrier_code', 'shipment_no', 'status')), 'shipment_no', 'its own, not a reference to another');
    assert.equal(keyField('invoices', fields('invoiceNumber', 'customerRef', 'amount')), 'invoiceNumber', 'camel case');
    assert.equal(keyField('vehicles', fields('reg', 'depot_code', 'mileage')), 'reg');
    assert.equal(keyField('products', fields('sku', 'name', 'unit_cost')), 'sku');
    assert.equal(keyField('customers', fields('account_no', 'company', 'sector')), 'account_no', 'the first key-like field where none is named for them');
    assert.equal(keyField('notes', [{ name: 'body', schema: { type: 'string' } }, { name: 'slug', schema: { type: 'string', description: 'Unique for each note' } }]), 'slug',
      'one the document says is unique');
    assert.equal(keyField('notes', fields('body', 'author')), null, 'nothing key-like: none');
    assert.equal(keyField('events', fields('code', 'when')), null, 'a bare code names nothing in particular');
    assert.equal(keyField('countries', fields('code', 'name')), null, 'not even where it may be the key: the probe and a person decide');
  });

  test('D371: an optional part that still fails its checks is left out, not the connector; anything else is not touched', () => {
    const doc = {
      objects: [
        { name: 'a', pushdown: { filters: [{ field: 'x' }, { field: 'gone' }], sort: [] }, relationships: [{ field: 'y' }] },
        { name: 'b', pushdown: { filters: [{ field: 'z' }] }, relationships: [] },
      ],
      errors: { classify: [{ when: 'ok' }, { when: 'refused' }] },
    };
    const removed = withoutFailingOptions(doc, [
      'document.objects.0.pushdown.filters.1.field', 'objects.0.relationships.0.targetObject', 'document.errors.classify.1.when', 'document.objects.1.source.request.path',
    ]);
    assert.equal(removed, 3);
    assert.deepEqual(doc.objects[0]!.pushdown.filters, [{ field: 'x' }]);
    assert.deepEqual(doc.objects[0]!.relationships, []);
    assert.deepEqual(doc.errors.classify, [{ when: 'ok' }]);
    assert.deepEqual(doc.objects[1]!.pushdown.filters, [{ field: 'z' }], 'a required part (its request) is never removed: that connector is refused');
  });

  test('an object is labelled by what it lists, as people call it, not by its operation\'s summary (D370)', () => {
    assert.deepEqual(['List customers', 'Get all invoices', 'Retrieve a list of orders.', 'Customers', '', 7].map(labelOf),
      ['Customers', 'Invoices', 'Orders', 'Customers', null, null]);
  });

  const openapi = (paths: object, extra: object = {}) => JSON.stringify({ openapi: '3.0.3', info: { title: 'x', version: '1' }, paths, ...extra });
  const list = (props: object, envelope?: object) => ({
    get: {
      parameters: [], responses: { 200: { description: 'ok', content: { 'application/json': { schema: envelope ?? { type: 'array', items: { type: 'object', properties: props } } } } } },
    },
  });

  test('paging from query parameters and the envelope: page with its count, offset with its size', () => {
    const { draft } = draftFromOpenApi(parseOpenApi(openapi({
      '/a': { get: { ...list({}).get, parameters: [{ name: 'page', in: 'query' }, { name: 'per_page', in: 'query' }],
        responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: {
          results: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } } } }, total_pages: { type: 'integer' } } } } } } } } },
      '/b': { get: { ...list({}).get, parameters: [{ name: 'offset', in: 'query' }, { name: 'limit', in: 'query' }],
        responses: list({ code: { type: 'string' }, when: { type: 'string', format: 'date' } }).get.responses } },
    })));
    assert.deepEqual(draft.objects.map((o) => [o.name, o.recordsPath, o.paging.style, o.paging.path, o.identifier]),
      [['a', 'results', 'page', 'total_pages', 'id'], ['b', null, 'offset', null, null]]);
    assert.equal(draft.objects[1]!.fields.find((f) => f.name === 'when')!.type, 'date');
  });

  test('writes as the description declares them: create on the list, update and delete on the record, its parameter the identifier (walkthrough, 6 Dec 2026)', async () => {
    const { draft } = draftFromOpenApi(parseOpenApi(openapi({
      '/v1/orders': { ...list({ ref: { type: 'string' }, orderId: { type: 'string' }, status: { type: 'string' } }), post: { responses: {} } },
      '/v1/orders/{orderId}': { get: { responses: {} }, patch: { responses: {} }, delete: { responses: {} } },
      '/v1/notes': list({ id: { type: 'string' } }),
    })));
    const [orders, notes] = draft.objects;
    assert.equal(orders!.identifier, 'orderId', 'the record path\'s parameter tells records apart, not the first field ending in id');
    assert.deepEqual(orders!.writes, {
      create: { path: '/v1/orders' }, update: { method: 'PATCH', path: '/v1/orders/{identifier}' }, updateFull: null, delete: { path: '/v1/orders/{identifier}' },
    });
    assert.equal(notes!.writes, undefined, 'a list with no write declared reads only');

    const { document, notes: compileNotes } = compileDraft(draft, { name: 'Shop', provider: 'Example', version: '0.1.0' }, 'https://shop.example');
    assert.deepEqual(compileNotes, []);
    const { manifest, issues } = fullIssues(document);
    assert.deepEqual(issues, []);
    const writes = manifest!.objects[0]!.writes!;
    assert.deepEqual([writes.create?.request?.method, writes.update?.request?.path, writes.delete?.request?.method, writes.bounds.maxRows],
      ['POST', '/v1/orders/{identifier}', 'DELETE', 100]);
    assert.equal(manifest!.objects[1]!.writes, undefined);
    // Silo read orderId as order_id: the body puts each value back under the system's own key, and sends only what was written.
    const body = await compileExpression('write.body', 'jsonata', writes.update!.body!.jsonata)
      .evaluate({ input: { status: 'shipped', order_id: 'O-1' }, identifier: 'O-1', params: {} }, new Date());
    assert.deepEqual(body, { status: 'shipped', orderId: 'O-1' });
    const one = await compileExpression('write.body', 'jsonata', writes.update!.body!.jsonata)
      .evaluate({ input: { status: 'packed' }, identifier: 'O-1', params: {} }, new Date());
    assert.deepEqual(one, { status: 'packed' });
    assert.equal(writes.delete!.body, undefined, 'a delete sends no body');
  });

  test('a reference seen in every record read is kept as a reference to confirm; one seen in some is not (walkthrough, 6 Dec 2026)', () => {
    const field = (name: string) => ({ name, path: name, type: 'string' as const, nullable: false, format: null, confidence: 1,
      evidence: { sampled: 6, present: 6, nulls: 0, distinct: 6, types: { string: 6 } } });
    const observed = (name: string, fields: string[], relationships: { field: string; targetObject: string; targetField: string; checked: number; matched: number }[]) => ({
      name, object: name, recordsPath: 'data', table: null, sampled: 6, identifier: { fields: [fields[0]!], confidence: 1, evidence: { unique: 6, nonNull: 6 } },
      fields: fields.map(field), paging: [], declared: [], typeMismatches: 0,
      // As records-mode inference labels what it sees: foreign_key, never declared.
      relationships: relationships.map((r) => ({ field: r.field, targetObject: r.targetObject, targetField: r.targetField, kind: 'foreign_key' as const, confidence: r.matched / r.checked,
        evidence: { declared: false, checked: r.checked, matched: r.matched } })),
    });
    const documented = (name: string, fields: string[]): Draft['objects'][number] => ({
      name, label: null, path: `/v1/${name}`, recordsPath: 'data', identifier: fields[0]!, fields: fields.map((f) => ({ name: f, path: f, type: 'string' })),
      paging: { style: 'none', param: null, path: null, sizeParam: null, size: null }, filters: [],
    });
    const orders = reconcileObject(documented('orders', ['order_id', 'customer_id', 'rep_id']), observed('orders', ['order_id', 'customer_id', 'rep_id'], [
      { field: 'customer_id', targetObject: 'customers', targetField: 'customer_id', checked: 6, matched: 6 },
      { field: 'rep_id', targetObject: 'customers', targetField: 'customer_id', checked: 6, matched: 2 },
    ])).object!;
    assert.deepEqual(orders.relationships, [{ field: 'customer_id', targetObject: 'customers', targetField: 'customer_id' }]);
    const customers = reconcileObject(documented('customers', ['customer_id', 'name']), observed('customers', ['customer_id', 'name'], [])).object!;
    const { document, notes } = compileDraft({ baseUrl: 'https://shop.example', auth: { strategy: 'none', location: null, key: null, prefix: null }, objects: [orders, customers] },
      { name: 'Shop', provider: 'Example', version: '0.1.0' }, undefined);
    assert.deepEqual(notes, []);
    const { manifest, issues } = fullIssues(document);
    assert.deepEqual(issues, []);
    assert.deepEqual(manifest!.objects[0]!.relationships, [{ field: 'customer_id', targetObject: 'customers', targetField: 'customer_id', kind: 'reference' }],
      'a reference, which derivation proposes as a link for a person to confirm');
    const alone = compileDraft({ baseUrl: 'https://shop.example', auth: { strategy: 'none', location: null, key: null, prefix: null }, objects: [orders] },
      { name: 'Shop', provider: 'Example', version: '0.1.0' }, undefined);
    assert.deepEqual([alone.document.objects[0]!.relationships, alone.notes.map((n) => n.note)], [[], ['reference_unusable']], 'its target left out, so is the reference');
  });

  test('an unsupported scheme is noted, a document with no list is refused, aliases are refused', () => {
    const { draft, notes } = draftFromOpenApi(parseOpenApi(openapi({ '/a': list({ id: { type: 'string' } }) }, {
      components: { securitySchemes: { o: { type: 'oauth2' } } }, security: [{ o: [] }],
    })));
    assert.equal(draft.auth.strategy, 'none');
    assert.deepEqual(notes, ['auth_scheme_unsupported:oauth2']);
    assert.throws(() => draftFromOpenApi(parseOpenApi(openapi({ '/a/{id}': list({ id: { type: 'string' } }) }))), { code: 'build.openapi_no_objects' });
    assert.throws(() => parseOpenApi('openapi: 3.0.3\na: &x {b: 1}\nc: *x\n'), { code: 'build.openapi_unreadable' });
    assert.throws(() => parseOpenApi('{"not": "openapi"}'), { code: 'build.openapi_unreadable' });
  });

  test('the compile writes every expression; an unusable path or field is left out and noted', () => {
    const draft: Draft = {
      baseUrl: 'https://api.example/', auth: { strategy: 'basic', location: null, key: null, prefix: null },
      objects: [
        { name: 'Orders', label: null, path: '/v1/orders', recordsPath: 'data.items', identifier: 'orderId',
          fields: [{ name: 'orderId', path: 'orderId', type: 'string' }, { name: 'bad', path: 'a..b', type: 'string' }],
          paging: { style: 'cursor', param: 'after', path: 'paging.next', sizeParam: null, size: null }, filters: [{ field: 'orderId', param: 'id' }] },
        { name: 'escape', label: null, path: '/../etc', recordsPath: null, identifier: 'id', fields: [{ name: 'id', path: 'id', type: 'string' }],
          paging: { style: 'none', param: null, path: null, sizeParam: null, size: null }, filters: [] },
      ],
    };
    const { document, notes, names } = compileDraft(draft, { name: 'X', provider: 'Example', version: '0.1.0' }, undefined);
    assert.deepEqual(names, ['orders', null]);
    assert.deepEqual(notes.map((n) => n.note).sort(), ['field_path_unusable:bad', 'path_unusable']);
    assert.equal(document.transport.baseUrl, 'https://api.example');
    const { manifest, issues } = fullIssues(document);
    assert.deepEqual(issues, []);
    assert.deepEqual(manifest!.objects[0]!.identifier, ['order_id']);
    assert.equal(manifest!.objects[0]!.source.kind === 'rest' && manifest!.objects[0]!.source.records.jsonata, 'data.items');
    assert.deepEqual(manifest!.auth.fields.map((f) => [f.name, f.kind]), [['username', 'public'], ['password', 'secret']]);
  });
});

/** The Ledger build, once verified: read again in D378. */
let ledgerBuild: BuildView | undefined;

describe('from an OpenAPI document, without a model (Ledger)', () => {
  let build: BuildView;

  test('parse compiles the document into a draft connector and a sandbox; nothing is generated, nothing charged', async () => {
    const key = uuidv7();
    build = await gateway().call(draftConnector, {
      body: {
        name: 'Ledger', slug: 'ledger', provider: 'Example', baseUrl: ledger.url,
        documentation: { kind: 'openapi', text: fixture('ledger.openapi.json') },
        sandbox: { name: 'Ledger sandbox', owningScopeId: cell.scopes['engineering']! },
      },
    }, { ...cell.as(root), idempotencyKey: key });
    assert.equal(build.stage, 'parse');
    assert.equal(build.status, 'completed');
    assert.equal(build.manifest.version, '0.1.0-draft.1');
    assert.equal(build.connectionStatus, 'draft');
    const parse = build.stages[0]!.findings as { model: boolean; charged: boolean; objects: number };
    assert.deepEqual([parse.model, parse.charged, parse.objects], [false, false, 2], 'the path with a parameter is not a list');
    assert.equal(charges.length, 0);
    const again = await gateway().call(draftConnector, {
      body: {
        name: 'Ledger', slug: 'ledger', provider: 'Example', baseUrl: ledger.url,
        documentation: { kind: 'openapi', text: fixture('ledger.openapi.json') },
        sandbox: { name: 'Ledger sandbox', owningScopeId: cell.scopes['engineering']! },
      },
    }, { ...cell.as(root), idempotencyKey: key });
    assert.equal(again.connectionId, build.connectionId, 'a retry drafts nothing new');
  });

  test('probe, reconcile, conform and propose run to the end; the probe is the source of truth', async () => {
    await gateway().call(setConnectionSecrets, { params: { connectionId: build.connectionId }, body: { values: { token: 'tok_ledger' } } }, cell.as(root));
    const started = await gateway().call(probeBuild, { params: { connectionId: build.connectionId } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.equal(started.running, true);
    // A job (background work, 4 Dec 2026): a second probe while it is still to finish is refused.
    await assert.rejects(gateway().call(probeBuild, { params: { connectionId: build.connectionId } }, { ...cell.as(root), idempotencyKey: uuidv7() }),
      { code: 'build.running' });
    build = await settled(build.connectionId, root);
    assert.deepEqual(build.stages.map((s) => `${s.stage}:${s.status}`), [
      'parse:completed', 'probe:completed', 'reconcile:completed', 'conform:completed', 'propose_mapping:completed',
    ]);
    const reconcile = build.stages.find((s) => s.stage === 'reconcile')!.findings as { objects: { object: string; documentedOnly: string[]; typeChanged: string[]; observedOnly: number }[] };
    const customers = reconcile.objects.find((o) => o.object === 'customers')!;
    assert.deepEqual(customers.documentedOnly, ['phone'], 'documented, never returned: dropped');
    assert.equal(customers.observedOnly, 2, 'returned, undocumented: email and country kept');
    assert.deepEqual(reconcile.objects.find((o) => o.object === 'invoices')!.typeChanged, ['total']);
    assert.deepEqual(build.proposals.map((p) => [p.object, p.objectType]), [['customers', 'Customer'], ['invoices', 'Invoice']]);
    assert.deepEqual(build.proposals[1]!.links.map((l) => [l.field, l.targetObject, l.targetField]), [['customer_id', 'customers', 'id']]);
    assert.ok(build.conformanceRunId);
    await noValuesIn(build.connectionId, ['@ledger.example', 'Customer 1', '10.5']);
  });

  test('graded against the hand-built Ledger connector: the same records, every field equal', async () => {
    const result = await grade(await reference('ledger.reference.json', ledger.url, { token: 'tok_ledger' }), build.connectionId, root);
    assert.deepEqual(result.mismatches, []);
    assert.deepEqual([result.matched, result.equalFields], [result.objects, result.fields]);
    const built = await currentManifest(build.connectionId, root);
    assert.deepEqual(built.objects.find((o) => o.name === 'invoices')!.pushdown.filters.map((f) => f.field), ['status'], 'the documented filter survives conformance');
  });

  test('stopped at its tests, the build carries on once a later run of the same version passes', async () => {
    const { manifestId } = await gateway().call(getConnection, { params: { connectionId: build.connectionId } }, cell.as(root));
    // As a run that failed leaves the build (the UI walkthrough: Gmail's first run met a rate limit; run again, they passed).
    await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `insert into connect.probe_runs (id, organisation_id, connection_id, manifest_id, stage, status, completed_at, findings, errors)
       values ($1, $2, $3, $4, 'conform', 'failed', now(), '{"failedClasses": ["read"]}', '{"code": "build.conformance_failed"}')`,
      [uuidv7(), cell.org, build.connectionId, manifestId]));
    const stopped = await gateway().call(getBuild, { params: { connectionId: build.connectionId } }, cell.as(root));
    assert.deepEqual([stopped.stage, stopped.status, stopped.running], ['conform', 'failed', false], 'no later run yet: it stays stopped');

    const started = await gateway().call(startConformanceRun, { body: { connectionId: build.connectionId, trigger: 'manual' } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    for (let i = 0; i < 600 && (await gateway().call(getConformanceRun, { params: { runId: started.id } }, cell.as(root))).status === 'running'; i++) await sleep(100);
    build = await settled(build.connectionId, root);
    assert.deepEqual(build.stages.slice(-2).map((s) => `${s.stage}:${s.status}`), ['conform:completed', 'propose_mapping:completed']);
    assert.equal(build.conformanceRunId, started.id, 'the run that passed is the build\'s');
    assert.deepEqual(build.proposals.map((p) => [p.object, p.objectType]), [['customers', 'Customer'], ['invoices', 'Invoice']]);
  });

  test('the person previews their records, confirms (with a correction) and the connection is verified', async () => {
    const preview = await gateway().call(previewBuild, { params: { connectionId: build.connectionId }, body: { object: 'customers', limit: 3 } }, cell.as(root));
    assert.equal(preview.rows.length, 3);
    assert.equal(preview.rows[0]!['email'], 'c1@ledger.example');
    const confirmed = await gateway().call(confirmBuild, {
      params: { connectionId: build.connectionId },
      body: { decisions: [{ object: 'customers', accept: true, objectType: 'Client' }, { object: 'invoices', accept: true }] },
    }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.equal(confirmed.connectionStatus, 'verified');
    ledgerBuild = confirmed;
    // D379: confirmed, its objects are object types at once, applied as the person who confirmed it.
    const verified = confirmed.stages.at(-1)!;
    assert.deepEqual((verified.findings as { types: { outcome: string } }).types.outcome, 'applied', JSON.stringify(verified.findings));
    const model = await gateway().call(getOntologyManifest, { query: {} }, cell.as(root));
    assert.ok(model.objectTypes.some((t) => t.contributingObjects.some((c) => c.connectionId === build.connectionId && c.sourceObject === 'customers')), 'customers are a type');
    // Called as the person said when they confirmed it, not as Silo first proposed.
    const customers = model.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === build.connectionId && c.sourceObject === 'customers'))!;
    assert.deepEqual([customers.displayName, customers.pluralName], ['Client', 'Clients']);
    assert.ok(model.objectTypes.some((t) => t.contributingObjects.some((c) => c.connectionId === build.connectionId && c.sourceObject === 'invoices')), 'invoices are a type');
    assert.deepEqual(confirmed.stages.slice(-2).map((s) => `${s.stage}:${s.status}`), ['confirm:completed', 'verify:completed']);
    const connection = await gateway().call(getConnection, { params: { connectionId: build.connectionId } }, cell.as(root));
    assert.deepEqual([connection.trustTier, connection.writesEnabled], ['private', false]);
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload->'actor'->>'membershipId' as by, payload->'detail'->>'object_type' as type from platform.outbox
       where organisation_id = $1 and payload->>'event' = 'mapping_confirmed' and payload->'resource'->>'id' = $2
       order by payload->'detail'->>'object'`, [cell.org, build.connectionId]));
    assert.deepEqual(rows.map((r) => [r.by, r.type]), [[root.membershipId, 'Client'], [root.membershipId, 'Invoice']], 'mapping_confirmed names who decided');
  });
});

describe('D378: a connection in use, read again', () => {
  test('its connector is built again as a candidate, read and tested while it stays in use, then it moves to it in one step', async () => {
    const before = await gateway().call(getConnection, { params: { connectionId: ledgerBuild!.connectionId } }, cell.as(root));
    assert.equal(before.status, 'verified');
    const started = await gateway().call(rebuildConnection, { params: { connectionId: before.id } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    assert.equal(started.running, true);
    // While it is read again the connection keeps its status and the version it serves.
    const during = await gateway().call(getConnection, { params: { connectionId: before.id } }, cell.as(root));
    assert.deepEqual([during.status, during.manifestId], ['verified', before.manifestId]);
    const built = await settled(before.id, root);
    const verify = [...built.stages].reverse().find((s) => s.stage === 'verify')!;
    assert.deepEqual([verify.status, (verify.findings as { rebuilt?: boolean }).rebuilt], ['completed', true]);
    const after = await gateway().call(getConnection, { params: { connectionId: before.id } }, cell.as(root));
    assert.equal(after.status, 'verified', 'still in use');
    assert.notEqual(after.manifestId, before.manifestId, 'on the version its tests passed');
    assert.equal(after.manifestId, (verify.findings as { toManifestId: string }).toManifestId);
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload->'detail'->>'conformance_run_id' as run from platform.outbox where organisation_id = $1 and payload->>'event' = 'connection_version_changed'
         and payload->'resource'->>'id' = $2 and payload->'detail' ? 'conformance_run_id'`, [cell.org, before.id]));
    assert.equal(rows.length, 1, 'the switch names the test run that allowed it');
    assert.equal((verify.findings as { types: { outcome: string } }).types.outcome, 'nothing_new', 'every object it reads is a type already: none drafted twice');
  });

});

describe('from pasted documentation, the model writing the manifest (Tasks; D364)', () => {
  let member: Signed;
  let build: BuildView;

  test('a system that cannot be connected is refused at parse, saying what it needs and why', async () => {
    member = await cell.member('builder@acme.example', 'Member', 'platform');
    await assert.rejects(gateway().call(draftConnector, {
      body: {
        name: 'Ticker', slug: 'ticker', provider: 'Example', baseUrl: tasks.url,
        documentation: { kind: 'text', title: 'Ticker API', text: 'Nothing here can be connected: prices stream over a WebSocket.' },
        sandbox: { name: 'Ticker sandbox', owningScopeId: cell.scopes['platform']! },
      },
    }, { ...cell.as(member), idempotencyKey: uuidv7() }), (e: { code?: string; message?: string }) =>
      e.code === 'build.cannot_connect' && (e.message ?? '').includes('a streaming socket'));
  });

  test('the model asks for the reference page, its manifest failing a check is corrected, and generation is charged once', async () => {
    const key = uuidv7();
    const body = {
      name: 'Tasks', slug: 'tasks', provider: 'Example', baseUrl: tasks.url,
      documentation: { kind: 'text' as const, title: 'Tasks API', text: `${fixture('tasks.docs.md')}\nSupport: help@tasks.example` },
      sandbox: { name: 'Tasks sandbox', owningScopeId: cell.scopes['platform']! },
    };
    const before = modelRequests.length;
    build = await gateway().call(draftConnector, { body }, { ...cell.as(member), idempotencyKey: key });
    const parse = build.stages[0]!.findings as { model: boolean; charged: boolean; written: { read: { url: string; outcome: string }[]; checkRounds: number; hosts: string[] } };
    assert.deepEqual([parse.model, parse.charged], [true, true]);
    assert.deepEqual(parse.written.read, [{ url: `${tasks.url}/docs/reference`, outcome: 'read' }], 'the page the model asked for, read by the cell');
    assert.equal(parse.written.checkRounds, 1, 'the manifest naming a value no step reads went back once');
    assert.deepEqual(parse.written.hosts, [tasks.url], 'the person\'s base URL, not the model\'s guess');
    assert.equal(modelRequests.length - before, 3, 'asked to read, then wrote, then corrected');
    const setup = await gateway().call(getConnectorSetup, { params: { connectorId: build.connectorId }, query: { manifestId: build.manifest.id } }, cell.as(member));
    assert.deepEqual(setup.guide, {
      steps: [
        { title: 'Create an API key', detail: 'In Settings, API, create a key with read access; Silo calls back at {silo.redirectUri}.', url: 'https://tasks.example/settings/api' },
        { title: 'Copy the key', detail: 'Copy it and give it to Silo.', url: null },
      ],
      source: null,
    }, 'the connect guide (D367), an address that is not a page left out');
    assert.equal(setup.signIn, null, 'an API key: no application to register');
    assert.deepEqual(charges.map((c) => (c as { operation: string }).operation), ['connector_generation']);
    assert.equal((charges[0] as { connectorManifestId: string }).connectorManifestId, build.manifest.id, 'the charge names the manifest it bought');
    const requests = modelRequests.length;
    const again = await gateway().call(draftConnector, { body }, { ...cell.as(member), idempotencyKey: key });
    assert.equal(again.connectionId, build.connectionId);
    assert.equal(modelRequests.length, requests);
    assert.equal(charges.length, 1);
  });

  test('example values in documentation are set aside: the model is sent a word for each, never the value', () => {
    assert.equal(modelRequests.some((r) => r.includes('help@tasks.example')), false);
    assert.ok(modelRequests.some((r) => r.includes('‹email›')));
  });

  test('reading it finds the records in the wrong place and a path the source does not know; one correction round fixes both', async () => {
    await gateway().call(setConnectionSecrets, { params: { connectionId: build.connectionId }, body: { values: { api_key: 'key_tasks' } } }, cell.as(member));
    await gateway().call(probeBuild, { params: { connectionId: build.connectionId } }, { ...cell.as(member), idempotencyKey: uuidv7() });
    build = await settled(build.connectionId, member);
    assert.deepEqual(build.stages.map((s) => `${s.stage}:${s.status}`), [
      'parse:completed', 'probe:completed', 'probe:completed', 'probe:completed', 'reconcile:completed', 'conform:completed', 'propose_mapping:completed',
    ], 'three probes: the written manifest, the raw read of what failed, the corrected manifest');
    const first = build.stages[1]!.findings as { empty: string[]; dropped: { object: string; reason: string; status?: number }[] };
    assert.deepEqual(first.empty, ['projects']);
    assert.deepEqual(first.dropped, [{ object: 'tasks', reason: 'source.not_found', status: 404 }]);
    const raw = build.stages[2]!.findings as { objects: { object: string; recordsPath: string }[] };
    assert.deepEqual(raw.objects.map((o) => [o.object, o.recordsPath]), [['projects', 'items']], 'the raw read finds where the records sit (the tasks path is still unknown)');
    const told = modelRequests.find((r) => r.includes('What Silo found when it read it'))!;
    assert.ok(told.includes('records sit at items'), 'the model is told where the records sit');
    const reconcile = build.stages.find((s) => s.stage === 'reconcile')!.findings as { rounds: number; dropped: unknown[] };
    assert.deepEqual([reconcile.rounds, reconcile.dropped], [1, []]);
    assert.equal((await currentManifest(build.connectionId, member)).connectGuide?.steps.length, 2, 'the correction keeps the guide its answer did not repeat');
    assert.equal(charges.length, 1, 'the correction is the same generation');
    const result = await grade(await reference('tasks.reference.json', tasks.url, { api_key: 'key_tasks' }), build.connectionId, member);
    assert.deepEqual(result.mismatches, []);
    assert.deepEqual([result.matched, result.equalFields], [result.objects, result.fields]);
    assert.deepEqual(build.proposals.find((p) => p.object === 'tasks')!.links.map((l) => [l.field, l.targetObject]), [['project_id', 'projects']]);
  });

  test('no record value ever reached the model or the build record', async () => {
    assert.ok(modelRequests.length >= 2);
    for (const value of ['Apollo', 'Task 1', '2026-06-1', 'key_tasks']) {
      assert.equal(modelRequests.some((r) => r.includes(value)), false, `the model never saw ${value}`);
    }
    await noValuesIn(build.connectionId, ['Apollo', 'Task 1']);
  });

  test('the member confirms, but verifying needs connector.verify: the build waits at verify', async () => {
    const out = await gateway().call(confirmBuild, {
      params: { connectionId: build.connectionId }, body: { decisions: [{ object: 'projects', accept: true }, { object: 'tasks', accept: false }] },
    }, { ...cell.as(member), idempotencyKey: uuidv7() });
    assert.deepEqual(out.stages.slice(-2).map((s) => `${s.stage}:${s.status}`), ['confirm:completed', 'verify:failed']);
    assert.equal(out.connectionStatus, 'probing');
    assert.deepEqual((out.stages.at(-2)!.findings as { rejected: string[] }).rejected, ['tasks']);
  });

  test('someone else\'s build is theirs: refused without connection.manage where it is owned', async () => {
    const other = await cell.member('other@acme.example', 'Member', 'sales');
    await assert.rejects(gateway().call(getBuild, { params: { connectionId: build.connectionId } }, cell.as(other)), { code: 'build.not_permitted' });
  });

  test('D431: a sign-in refused for the connector\'s fault is corrected from its documentation; the person\'s is said back to them', async () => {
    const person = await gateway().call(repairSignIn, { params: { connectionId: build.connectionId }, body: { said: 'The user denied the request.', source: 'person' } },
      cell.as(member));
    assert.equal(person.outcome, 'person');
    assert.match(person.fix ?? '', /allow it/);
    const before = await currentManifest(build.connectionId, member);
    const asked = modelRequests.length;
    const out = await gateway().call(repairSignIn, {
      params: { connectionId: build.connectionId }, body: { said: 'The scope tasks.read is no longer available: send the key as X-Tasks-Key.', source: 'person' },
    }, cell.as(member));
    assert.deepEqual(out, { outcome: 'repairing', fix: null, withheld: [] });
    let after = before;
    for (let i = 0; i < 600 && JSON.stringify(after.auth) === JSON.stringify(before.auth); i++) {
      await sleep(100);
      after = await currentManifest(build.connectionId, member);
    }
    assert.equal(after.auth.fields[0]?.key, 'X-Tasks-Key', 'how it signs in is corrected');
    assert.deepEqual(after.objects, before.objects, 'nothing else changes');
    assert.ok(modelRequests.slice(asked).some((r) => r.includes('What the system said when signing in') && r.includes('The scope tasks.read is no longer available')),
      'the writer is told what the system said');
    const view = await gateway().call(getBuild, { params: { connectionId: build.connectionId } }, cell.as(member));
    const last = view.stages.at(-1)!;
    assert.deepEqual([last.stage, last.status, (last.errors as { code: string }).code], ['probe', 'failed', 'build.sign_in_corrected']);
    assert.deepEqual((last.findings as { signIn: { changes: string[] } }).signIn.changes, ['it asks for corrected keys']);
  });

  test('D434: what needs a scope the connection connects without is left out by its read and named, never sent to be corrected', async () => {
    // The person chose to connect without tasks.read, which the system withholds (kept as setConnectionScopesLeftOut keeps it).
    await cell.migrate.query(`update connect.connections set scopes_left_out = '{tasks.read}', scopes_left_out_set_by = $2, scopes_left_out_set_at = now() where id = $1`,
      [build.connectionId, member.membershipId]);
    withholdTasks = true;
    try {
      const asked = modelRequests.length;
      const stages = (await gateway().call(getBuild, { params: { connectionId: build.connectionId } }, cell.as(member))).stages.length;
      await gateway().call(probeBuild, { params: { connectionId: build.connectionId } }, { ...cell.as(member), idempotencyKey: uuidv7() });
      const view = await settled(build.connectionId, member);
      const probe = view.stages.slice(stages).find((s) => s.stage === 'probe')!;
      assert.equal(probe.status, 'completed', JSON.stringify(probe.errors));
      assert.deepEqual((probe.findings as { dropped: { object: string; reason: string; scopes?: string[] }[] }).dropped.map((d) => [d.object, d.reason, d.scopes]),
        [['tasks', 'scope_left_out', ['tasks.read']]]);
      assert.equal(modelRequests.slice(asked).some((r) => r.includes('What Silo found when it read it') || r.includes('What the system said when signing in')), false,
        'neither the connector nor its sign-in is corrected for it');
      assert.deepEqual((await currentManifest(build.connectionId, member)).objects.map((o) => o.name), ['projects'], 'left out of what it reads');
    } finally {
      withholdTasks = false;
    }
  });

  test('D368: from an address, every page of its section is read and the connector written in the background, each step said; the maker as the documentation names it', async () => {
    const { draftId } = await gateway().call(startConnectorDraft, { body: {
      name: 'Tasks', slug: 'tasks-site', baseUrl: tasks.url, documentation: { kind: 'url', url: `${tasks.url}/docs/site/` },
      sandbox: { name: 'Tasks site sandbox', owningScopeId: cell.scopes['platform']! },
    } }, { ...cell.as(member), idempotencyKey: uuidv7() });
    let d = await gateway().call(getConnectorDraft, { params: { draftId } }, cell.as(member));
    for (let i = 0; i < 600 && d.status === 'writing'; i++) {
      await sleep(100);
      d = await gateway().call(getConnectorDraft, { params: { draftId } }, cell.as(member));
    }
    assert.equal(d.status, 'done', JSON.stringify(d.error));
    const said = d.lines.map((l) => l.text);
    assert.ok(said.includes(`Its section, ${tasks.url}/docs/site/, links 2 more pages: reading every one`), said.join(' | '));
    assert.ok(said.includes('Read 3 pages of its documentation'));
    assert.ok(said.some((t) => t.startsWith('It fails a check; asking for a correction')), 'the correction is said as it happens');
    assert.ok(said.some((t) => t.startsWith('Written: projects, tasks; it signs in by api key')));
    assert.deepEqual([...new Set(siteRead)].sort(), ['/docs/site/', '/docs/site/projects', '/docs/site/tasks', '/guides/api-keys'],
      'its section, and its setup page outside it (D371); never the blog');
    // D371: the steps at the provider are written from its setup page, each citing the page it comes from.
    assert.ok(said.some((t) => t.startsWith('Wrote 2 steps you take at Example Tasks Ltd, each from its setup pages')), said.join(' | '));
    const guide = (await currentManifest(d.connectionId!, member)).connectGuide!;
    // A step keeps an address only of a page it was given, and only an https one (this stand-in is http, so neither does); the source is that page.
    assert.deepEqual(guide.steps.map((g) => [g.title, g.url ?? null]), [['Create an API key', null], ['Remembered', null]]);
    assert.equal(guide.source, `${tasks.url}/guides/api-keys`);
    const built = await gateway().call(getBuild, { params: { connectionId: d.connectionId! } }, cell.as(member));
    const parse = built.stages[0]!.findings as { written: { section: unknown } };
    assert.deepEqual(parse.written.section, { address: `${tasks.url}/docs/site/`, pages: 3, whole: true });
    assert.equal((await currentManifest(d.connectionId!, member)).identity.provider, 'Example Tasks Ltd', 'no maker given: the documentation\'s');
    const other = await cell.member('another@acme.example', 'Member', 'platform');
    await assert.rejects(gateway().call(getConnectorDraft, { params: { draftId } }, cell.as(other)), { code: 'build.draft_not_found' });
    // Background work (4 Dec 2026): a durable job, the member's, finished with its connection; what was asked for kept beside it.
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select j.kind, j.status, j.requested_by, j.result, r.documentation_kind, r.documentation
         from connect.connector_draft_requests r join platform.background_jobs j on j.id = r.background_job_id where r.id = $1`, [draftId]));
    assert.equal(rows[0].kind, 'connector_draft');
    assert.equal(rows[0].status, 'succeeded');
    assert.equal(rows[0].requested_by, member.membershipId);
    assert.deepEqual(rows[0].result, { draftId, connectionId: d.connectionId });
    assert.deepEqual([rows[0].documentation_kind, rows[0].documentation], ['url', `${tasks.url}/docs/site/`]);
    // Documentation the model does not read is drafted in the request, never kept for a job.
    await assert.rejects(gateway().call(startConnectorDraft, { body: {
      name: 'Mail', slug: 'mail-drafted', documentation: { kind: 'email', samples: ['From: a@example.com\n\nOrder 1 shipped'] },
      sandbox: { name: 'Mail sandbox', owningScopeId: cell.scopes['platform']! },
    } }, { ...cell.as(member), idempotencyKey: uuidv7() }), { code: 'build.draft_kind' });
  });
});

describe('from an address (16.3 inputs 1 to 3)', () => {
  const sandbox = () => ({ name: 'Ledger by address', owningScopeId: cell.scopes['engineering']! });
  test('a specification URL is read by the cell and drafted as the specification it is, without a model', async () => {
    const build = await gateway().call(draftConnector, { body: {
      name: 'Ledger by URL', slug: 'ledger-by-url', provider: 'Example', baseUrl: ledger.url, documentation: { kind: 'url', url: `${ledger.url}/docs/spec` }, sandbox: sandbox(),
    } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const parse = build.stages[0]!.findings as { source: string; model: boolean; objects: number; fetched: { input: string; url: string } };
    assert.deepEqual([parse.source, parse.model, parse.objects, parse.fetched.input, parse.fetched.url], ['openapi', false, 2, 'url', `${ledger.url}/docs/spec`]);
    await assert.rejects(gateway().call(draftConnector, { body: {
      name: 'Nothing', slug: 'nothing-there', provider: 'Example', documentation: { kind: 'url', url: `${ledger.url}/docs/missing` }, sandbox: sandbox(),
    } }, { ...cell.as(root), idempotencyKey: uuidv7() }), { code: 'build.document_absent' });
  });

  test('a base URL alone: its well-known description addresses are tried, and the first found is drafted', async () => {
    const build = await gateway().call(draftConnector, { body: {
      name: 'Ledger by base', slug: 'ledger-by-base', provider: 'Example', baseUrl: ledger.url, documentation: { kind: 'base_url' }, sandbox: sandbox(),
    } }, { ...cell.as(root), idempotencyKey: uuidv7() });
    const parse = build.stages[0]!.findings as { source: string; objects: number; fetched: { input: string; url: string } };
    assert.deepEqual([parse.source, parse.objects, parse.fetched.input, parse.fetched.url], ['openapi', 2, 'base_url', `${ledger.url}/openapi.json`]);
    await assert.rejects(gateway().call(draftConnector, { body: {
      name: 'Tasks by base', slug: 'tasks-by-base', provider: 'Example', baseUrl: tasks.url, documentation: { kind: 'base_url' }, sandbox: sandbox(),
    } }, { ...cell.as(root), idempotencyKey: uuidv7() }), { code: 'build.parse_no_description' }, 'nothing published: the person gives documentation');
  });

  test('what a document is, from what it says: specifications compiled, documentation for people as text', () => {
    assert.equal(recognise('{"openapi":"3.0.0","paths":{}}', 'application/json', 'https://x.example/a').documentation.kind, 'openapi');
    assert.equal(recognise('swagger: "2.0"\npaths: {}', 'application/yaml', 'https://x.example/a').documentation.kind, 'openapi');
    assert.equal(recognise('<?xml version="1.0"?><edmx:Edmx Version="4.0"></edmx:Edmx>', 'application/xml', 'https://x.example/$metadata').documentation.kind, 'odata');
    assert.equal(recognise('<wsdl:definitions xmlns:wsdl="http://schemas.xmlsoap.org/wsdl/"></wsdl:definitions>', 'text/xml', 'https://x.example/?wsdl').documentation.kind, 'wsdl');
    assert.equal(recognise('{"data":{"__schema":{"types":[]}}}', 'application/json', 'https://x.example/g').documentation.kind, 'graphql');
    assert.equal(recognise('type Query { orders: [Order] }', 'text/plain', 'https://x.example/g').documentation.kind, 'graphql');
    const page = recognise('<html><head><title>Orders API</title><script>evil()</script></head><body><h1>Orders</h1><p>GET /orders lists orders.</p></body></html>',
      'text/html', 'https://x.example/docs');
    assert.ok(page.documentation.kind === 'text' && page.documentation.title === 'Orders API' && page.documentation.text.includes('GET /orders lists orders.')
      && !page.documentation.text.includes('evil'), JSON.stringify(page));
    assert.equal(recognise('x'.repeat(30_000), 'text/plain', 'https://x.example/doc.txt').truncated, true);
  });
});
