// The query path end to end (spec 26, 27): a question or a structured plan, through the
// reader's vocabulary, the model gateway (a fake model), compile's checks, the planner's
// bounds, metering's charge and the executor, against two systems: a REST API (a fake) and
// a SQL database reached through a fake Silo Agent. Real processes: credential, policy,
// auth, connect-registry, ontology, connect-runtime, pushdown-compiler, model-gateway,
// metering, resolution, planner, executor and compile.

import { repeating } from '../../src/services/executor/execute.service.ts';
import { alternativesIn } from '../../src/services/compile/modelPlan.service.ts';
import { readObjectHistory } from '../../src/contracts/compile/objectHistory.contract.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { compilePlan, compileQuestion, copyPlanBinding, getCompiledPlan, getVocabulary, measureMetrics, runCompiledPlan, runPlanBehind, suggestQuestions } from '../../src/contracts/compile/compile.contract.ts';
import { saveObjectSet } from '../../src/contracts/ontology/objectSet.contract.ts';
import {
  addMySet, copySharedElement, listMyShares, proposeMyCalculation, readMyObjectView, proposeMyMetric, proposeMyName, proposeMySet, readMemberModel, readMyLearning, readMyModel, recordMyUses, removeMyCalculation, removeMyMetric,
  removeMyName, removeMySet, removeMyShare, resetMyLearning, saveMyCalculation, saveMyMetric, setMyLearning, setMyName, shareMyElement,
} from '../../src/contracts/compile/personalModel.contract.ts';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { readResult, readResultPage, runObjectSet, runPlan, type QueryResult } from '../../src/contracts/executor/result.contract.ts';
import { readObjectView } from '../../src/contracts/executor/objectView.contract.ts';
import { grantAllowance } from '../../src/contracts/metering/allowance.contract.ts';
import { putFunction, putInterface, putLinkType, putMetric, putObjectType, putSharedProperty } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import { queryPlan, type QueryPlanInput } from '../../src/contracts/planner/plan.contract.ts';
import { applyMarking, createFieldPolicy, createMarking, grantClearance, grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { addScopeMember, createScope, createScopeType } from '../../src/contracts/policy/admin.contract.ts';
import { DEFAULT_ADMIN_URL, urlFor } from '../../src/db/scripts/bootstrapLocal.script.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { getOrganisationCalendar, setOrganisationCalendar } from '../../src/contracts/compile/calendar.contract.ts';
import { service as simulationService } from '../../src/routes/simulation/index.route.ts';
import { createAskService } from '../../src/routes/ask/index.route.ts';
import { askQuestion, createThread, draftTurnTable, getThread, listTurnBehind, rerunTurn } from '../../src/contracts/ask/thread.contract.ts';
import { createAnalysisFromTurn, readAnalysis, runAnalysis as runWorkspaceAnalysis } from '../../src/contracts/workspace/analysis.contract.ts';
import { createAiAgent } from '../../src/contracts/workspace/aiAgent.contract.ts';
import { keepAskCheck, listAskChecks, removeAskCheck, runAskChecks } from '../../src/contracts/ask/check.contract.ts';
import { editAskArtifact, keepAskArtifact, listAskArtifacts, makeAskArtifact, readAskArtifact, showAskArtifactVersion } from '../../src/contracts/ask/artifact.contract.ts';
import { copyReport, getReport, readReportBlocks, saveReport } from '../../src/contracts/workspace/report.contract.ts';
import { copyWorkbook, getWorkbook, readWorkbookRanges, saveWorkbook } from '../../src/contracts/workspace/workbook.contract.ts';
import { getNotebook, runNotebook } from '../../src/contracts/workspace/notebook.contract.ts';
import { keepAskReplay, readAskReplayMarkings } from '../../src/contracts/ask/artifact.contract.ts';
import { createFilesService } from '../../src/routes/files/index.route.ts';
import { createMemoryStore } from './memoryStore.helper.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createMeteringService } from '../../src/routes/metering/index.route.ts';
import { service as modelGatewayService } from '../../src/routes/model-gateway/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { bumpChangeEpochs } from '../../src/infra/keyspaces.infra.ts';
import { embeddingsReply } from './embedding.helper.ts';
import { connectRedis, type RedisStore } from '../../src/infra/redis.infra.ts';
import { createClient as createRedisClient } from 'redis';
import { loadRedisConfig } from '../../src/config/redis.config.ts';
import { SourceSqlError, type AgentChannel } from '../../src/services/connect-runtime/agent.service.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { asSchemaSays } from './modelReply.helper.ts';

const SOURCE_ROWS = 50;
const RESULT_ROWS = 25;

let cell: ConnectCell;
let askRunning = false;
let gateway: ServiceClient;
let compileCaller: ServiceClient;
let root: Signed;
let editor: Signed;
let viewer: Signed;
let crm: string;
let ledger: string;
let api: Server;
let baseUrl: string;
const apiRequests: URL[] = [];
let modelServer: Server;
const modelRequests: { body: any }[] = [];
const modelReplies: unknown[] = [];
/** The texts each embeddings request carried (decision 2026-11-15). */
const embedded: string[][] = [];
let customer: pg.Client;
const customerDb = `ledger_${process.pid}_${Math.floor(Math.random() * 1e6)}`;
let dir: string;
let manifest: OntologyManifest;

const SUPPLIERS = [
  { id: 's1', name: 'Acme Ltd', region: 'north', reg_no: 'R1' },
  { id: 's2', name: 'Brill plc', region: 'south', reg_no: 'R2' },
  { id: 's3', name: 'Cobalt', region: 'north', reg_no: 'R3' },
  { id: 's4', name: 'Delta', region: 'east', reg_no: ' R4 ' },
  { id: 's5', name: 'Echo', region: 'south', reg_no: null },
];
const INVOICES = [
  { id: 'i1', supplier_id: 's1', total: 120, status: 'open', issued_on: '2026-01-15', currency: 'GBP' },
  { id: 'i2', supplier_id: 's1', total: 80, status: 'paid', issued_on: '2026-02-10', currency: '£' },
  { id: 'i3', supplier_id: 's2', total: 300, status: 'open', issued_on: '2026-03-05', currency: 'EUR' },
  { id: 'i4', supplier_id: 's3', total: 50, status: 'open', issued_on: '2025-12-20', currency: 'GBP' },
  { id: 'i5', supplier_id: 's4', total: 200, status: 'paid', issued_on: '2026-01-30', currency: 'gbp' },
  { id: 'i6', supplier_id: 's3', total: 75, status: 'paid', issued_on: '2026-02-14', currency: 'GBP' },
];
const NOTES = Array.from({ length: 40 }, (_, i) => ({ id: `n${String(i + 1).padStart(2, '0')}`, body: `note ${i + 1}` }));
const EVENTS = Array.from({ length: 80 }, (_, i) => ({ id: `e${i + 1}`, kind: 'tick' }));

const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
/** Ask, with workspace started first so Ask knows where it is (a service learns addresses as it starts): once. */
async function startAsk(): Promise<void> {
  // Files, where what Ask made is kept as a video (D422), in memory.
  if (cell.ports['files'] === undefined) {
    await cell.start(createFilesService({ store: createMemoryStore(), mediaSyncs: false }), 'files', 'test_app', {
      OBJECT_STORE: 's3', OBJECT_BUCKET_FILES: 'silo-test-files', S3_ENDPOINT: 'http://127.0.0.1:1', S3_REGION: 'eu-west-2', S3_FORCE_PATH_STYLE: 'true',
      HTTP_MAX_BODY_BYTES: String(8 * 1024 * 1024),
    });
  }
  if (cell.ports['workspace'] === undefined) await cell.start(createWorkspaceService(), 'workspace', 'test_app');
  if (askRunning) return;
  await cell.start(createAskService({ documents: null }), 'ask', 'test_app');
  askRunning = true;
}
const source = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: 'results' } });

// ----------------------------------------------------------------------------- the ontology, as ids

const type = (apiName: string) => manifest.objectTypes.find((t) => t.apiName === apiName)!;
const prop = (typeName: string, apiName: string) => type(typeName).properties.find((p) => p.apiName === apiName)!.identityId;
const link = (apiName: string) => manifest.linkTypes.find((l) => l.apiName === apiName)!;

function plan(body: Omit<QueryPlanInput, 'schemaVersion' | 'ontologyVersionId'>): QueryPlanInput {
  return { schemaVersion: '1', ontologyVersionId: manifest.version.id, ...body };
}

async function run(who: Signed, p: QueryPlanInput, parameters: Record<string, unknown> = {}) {
  return gateway.call(compilePlan, { body: { plan: p, parameters: parameters as never } }, cell.as(who));
}

function answer(out: { outcome: string }): QueryResult {
  assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
  return (out as unknown as { result: QueryResult }).result;
}

const values = (r: QueryResult, name: string) => r.page.objects.map((o) => o.values[name]);

// ----------------------------------------------------------------------------- the cell

before(async () => {
  api = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    apiRequests.push(url);
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') {
      res.statusCode = 401;
      res.end('{}');
      return;
    }
    let rows: Record<string, unknown>[] = [];
    if (url.pathname === '/v1/suppliers') rows = SUPPLIERS.filter((s) => !url.searchParams.has('region') || s.region === url.searchParams.get('region'));
    if (url.pathname === '/v1/invoices') {
      rows = INVOICES.filter((i) => (!url.searchParams.has('status') || i.status === url.searchParams.get('status'))
        && (!url.searchParams.has('from') || i.issued_on >= url.searchParams.get('from')!)
        && (!url.searchParams.has('to') || i.issued_on < url.searchParams.get('to')!));
    }
    if (url.pathname === '/v1/notes') rows = NOTES;
    if (url.pathname === '/v1/events') rows = EVENTS;
    res.end(JSON.stringify({ results: rows }));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

  modelServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (req.url === '/v1/embeddings') {
        embedded.push(Array.isArray(body.input) ? body.input : [body.input]);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(embeddingsReply(body)));
        return;
      }
      modelRequests.push({ body });
      // A reply may be made from the request (ENG-839: the correction and the other model's plan, in either order).
      const next = modelReplies.shift() ?? { outcome: 'unanswerable', reason: 'not_a_question' };
      const output = typeof next === 'function' ? (next as (request: unknown) => unknown)(body) : next;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: 'open-weights-test', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(asSchemaSays(output)) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 40 },
      }));
    });
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  dir = mkdtempSync(path.join(tmpdir(), 'silo-query-'));
  const tokenFile = path.join(dir, 'token');
  writeFileSync(tokenFile, 'model-token\n');
  const modelUrl = `http://127.0.0.1:${(modelServer.address() as { port: number }).port}`;
  const routesFile = path.join(dir, 'routes.json');
  writeFileSync(routesFile, JSON.stringify(['compile', 'compile_advanced', 'embedding'].map((role) => ({
    role, provider: 'self_hosted', endpoint: modelUrl, model: role === 'embedding' ? 'embedding-test' : role === 'compile_advanced' ? 'open-weights-strong' : 'open-weights-test', region: 'uk-lon-1',
    zeroRetention: true, auth: { kind: 'bearer_file', file: tokenFile }, maxOutputTokens: 4096, ...(role === 'embedding' ? { embedBatch: 50 } : {}),
  }))));

  // The ledger: a customer's database, reached only through the agent.
  const admin = new pg.Client({ connectionString: DEFAULT_ADMIN_URL });
  await admin.connect();
  await admin.query(`create database ${customerDb}`);
  await admin.end();
  customer = new pg.Client({ connectionString: urlFor(DEFAULT_ADMIN_URL, customerDb) });
  await customer.connect();
  await customer.query(`
    create schema books;
    create table books.vendors (code text primary key, vendor_name text, registration text, rating integer);
    insert into books.vendors values ('V1', 'Acme Ltd', 'R1', 5), ('V2', 'Brill Limited', 'R2', 3), ('V4', 'Delta', 'R4', 4), ('V9', 'Zulu', 'R9', 2);
    create table books.regions (code text primary key, region_name text);
    insert into books.regions values ('N', 'North'), ('S', 'South'), ('E', 'East');
    create table books.vendor_regions (vendor_code text references books.vendors (code), region_code text references books.regions (code), share integer);
    insert into books.vendor_regions values ('V1', 'N', 70), ('V1', 'S', 30), ('V2', 'N', 100), ('V4', 'E', 100);`);

  cell = await createConnectCell();
  const agent: AgentChannel = {
    async query(input) {
      try {
        const result = await customer.query({ text: input.statement.text, values: input.statement.values });
        return { rows: result.rows.slice(0, input.maxRows) };
      } catch (error) {
        throw new SourceSqlError(String((error as { code?: string }).code ?? 'XX000'));
      }
    },
  };
  const bounds = { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: String(SOURCE_ROWS), EXECUTOR_MAX_RESULT_ROWS: String(RESULT_ROWS) };
  // The gateway first: ontology embeds descriptions through it (decision 2026-11-15).
  await cell.start(modelGatewayService, 'model-gateway', 'test_model_gateway' as never, { MODEL_ROUTES_FILE: routesFile });
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(createConnectRuntimeService({ agent }), 'connect-runtime', 'test_app', bounds);
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createMeteringService(), 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl });
  await cell.start(resolutionService, 'resolution', 'test_app');
  // The object view lists Action types (34.5): actions runs before the executor, as in production.
  await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app', bounds);
  await cell.start(executorService, 'executor', 'test_app', bounds);
  await cell.start(compileService, 'compile', 'test_app', bounds);
  gateway = cell.client('gateway');
  compileCaller = cell.client('compile');
  root = await cell.signIn('root@acme.example');
  editor = await cell.member('editor@acme.example', 'Super admin');
  viewer = await cell.member('viewer@acme.example', 'Member');

  // Two systems, active.
  const activate = async (slug: string, document: Record<string, never>, secrets: Record<string, string>, agentPoolId?: string) => {
    const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document } }, keyed(root));
    let connection = await gateway.call(createConnection, {
      body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']!, ...(agentPoolId ? { agentPoolId } : {}) },
    }, keyed(root));
    if (Object.keys(secrets).length > 0) await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: secrets } }, cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
    }
    return connection.id;
  };
  crm = await activate('crm', doc({
    schemaVersion: '1', identity: { name: 'Accounts', provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl }, protocol: { kind: 'rest' },
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: [
      { name: 'suppliers', identifier: ['id'], source: source('/v1/suppliers'),
        fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'name', type: 'string' }, { name: 'region', type: 'string' }, { name: 'reg_no', type: 'string' }],
        pushdown: { filters: [{ field: 'region', ops: ['eq'], patch: { cel: '{"query": {"region": string(value)}}' } }] } },
      { name: 'invoices', identifier: ['id'], source: source('/v1/invoices'),
        fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'supplier_id', type: 'string' }, { name: 'total', type: 'number' },
          { name: 'status', type: 'string' }, { name: 'issued_on', type: 'date' }, { name: 'currency', type: 'string' }],
        relationships: [{ field: 'supplier_id', targetObject: 'suppliers', targetField: 'id', kind: 'foreign_key' }],
        pushdown: { filters: [
          { field: 'status', ops: ['eq'], patch: { cel: '{"query": {"status": string(value)}}' } },
          { field: 'issued_on', ops: ['gte', 'lt'], patch: { cel: 'op == "gte" ? {"query": {"from": string(value)}} : {"query": {"to": string(value)}}' } },
        ] } },
      { name: 'notes', identifier: ['id'], source: source('/v1/notes'), fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'body', type: 'string' }] },
      { name: 'events', identifier: ['id'], source: source('/v1/events'), fields: [{ name: 'id', type: 'string', nullable: false }, { name: 'kind', type: 'string' }] },
    ],
  }), { token: 'tok_valid' });
  const pool = uuidv7();
  await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
    `insert into connect.agent_pools (id, organisation_id, name, created_by) values ($1, $2, 'Office', $3)`, [pool, cell.org, root.membershipId]));
  ledger = await activate('ledger', doc({
    schemaVersion: '1', identity: { name: 'Ledger', provider: 'Example', version: '2.1.0' },
    transport: { viaAgent: true }, protocol: { kind: 'sql', dialect: 'postgres' },
    auth: { strategy: 'username_password', fields: [{ name: 'username', kind: 'public', label: 'User', role: 'username' }, { name: 'password', kind: 'secret', label: 'Password', role: 'password' }] },
    objects: [{
      name: 'vendors', identifier: ['code'], source: { kind: 'sql', schema: 'books', table: 'vendors' },
      fields: [{ name: 'code', type: 'string', nullable: false }, { name: 'vendor_name', type: 'string' }, { name: 'registration', type: 'string' }, { name: 'rating', type: 'integer' }],
      pushdown: { filters: [{ field: 'rating', ops: ['eq', 'gt', 'gte', 'lt', 'lte'] }, { field: 'code', ops: ['eq', 'in'] }], aggregates: { functions: ['count', 'sum', 'min', 'max', 'avg'], groupBy: true } },
    }, {
      name: 'regions', identifier: ['code'], source: { kind: 'sql', schema: 'books', table: 'regions' },
      fields: [{ name: 'code', type: 'string', nullable: false }, { name: 'region_name', type: 'string' }],
      pushdown: { filters: [{ field: 'code', ops: ['eq', 'in'] }], aggregates: { functions: ['count', 'sum', 'min', 'max', 'avg'], groupBy: true } },
    }, {
      name: 'vendor_regions', identifier: ['vendor_code', 'region_code'], source: { kind: 'sql', schema: 'books', table: 'vendor_regions' },
      fields: [{ name: 'vendor_code', type: 'string', nullable: false }, { name: 'region_code', type: 'string', nullable: false }, { name: 'share', type: 'integer' }],
      pushdown: { filters: [{ field: 'vendor_code', ops: ['eq', 'in'] }] },
      relationships: [
        { field: 'vendor_code', targetObject: 'vendors', targetField: 'code', kind: 'foreign_key' },
        { field: 'region_code', targetObject: 'regions', targetField: 'code', kind: 'foreign_key' },
      ],
    }],
  }), {}, pool);

  // The ontology: suppliers in both systems (resolved by registration), invoices, notes, events.
  const branch = await gateway.call(openBranch, { body: { name: 'finance' } }, keyed(editor));
  const put = (apiName: string, body: object) => gateway.call(putObjectType, { params: { branchId: branch.id, apiName }, body: body as never }, keyed(editor));
  const m = (connectionId: string, sourceObject: string, fieldPath: string) => ({ connectionId, sourceObject, fieldPath });
  await put('supplier', {
    displayName: 'Supplier', pluralName: 'Suppliers',
    contributingObjects: [{ connectionId: crm, sourceObject: 'suppliers', identifierFieldPath: 'id' }, { connectionId: ledger, sourceObject: 'vendors', identifierFieldPath: 'code' }],
    properties: [
      { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m(crm, 'suppliers', 'name'), m(ledger, 'vendors', 'vendor_name')] },
      { apiName: 'region', displayName: 'Region', dataType: 'string', mappings: [m(crm, 'suppliers', 'region')] },
      { apiName: 'registration', displayName: 'Registration', dataType: 'string', mappings: [m(crm, 'suppliers', 'reg_no'), m(ledger, 'vendors', 'registration')] },
      { apiName: 'rating', displayName: 'Rating', dataType: 'integer', mappings: [m(ledger, 'vendors', 'rating')] },
    ],
    title: 'name', matchKeys: [{ property: 'registration', normalisation: 'value.trim()' }],
  });
  // An interface (spec 21.9): anything with a label. Vendors and regions implement it.
  await gateway.call(putSharedProperty, { params: { branchId: branch.id, apiName: 'label' }, body: { displayName: 'Label', dataType: 'string' } as never }, keyed(editor));
  await gateway.call(putInterface, { params: { branchId: branch.id, apiName: 'labelled' }, body: { displayName: 'Labelled', requiredSharedProperties: ['label'] } as never }, keyed(editor));
  await put('vendor', {
    displayName: 'Vendor', pluralName: 'Vendors', implements: [{ interface: 'labelled', propertyBindings: { label: 'vendor_name' } }],
    contributingObjects: [{ connectionId: ledger, sourceObject: 'vendors', identifierFieldPath: 'code' }],
    properties: [
      { apiName: 'code', displayName: 'Code', dataType: 'string', nullable: false, mappings: [m(ledger, 'vendors', 'code')] },
      { apiName: 'vendor_name', displayName: 'Name', dataType: 'string', mappings: [m(ledger, 'vendors', 'vendor_name')] },
      { apiName: 'rating', displayName: 'Rating', dataType: 'integer', mappings: [m(ledger, 'vendors', 'rating')] },
    ],
    primaryKey: 'code', title: 'vendor_name',
  });
  await put('invoice', {
    displayName: 'Invoice', pluralName: 'Invoices',
    contributingObjects: [{ connectionId: crm, sourceObject: 'invoices', identifierFieldPath: 'id' }],
    properties: [
      { apiName: 'invoice_id', displayName: 'Invoice number', dataType: 'string', mappings: [m(crm, 'invoices', 'id')] },
      { apiName: 'total', displayName: 'Total', dataType: 'decimal', mappings: [m(crm, 'invoices', 'total')] },
      { apiName: 'status', displayName: 'Status', dataType: 'string', mappings: [m(crm, 'invoices', 'status')] },
      { apiName: 'issued_on', displayName: 'Issued on', dataType: 'date', mappings: [m(crm, 'invoices', 'issued_on')] },
      { apiName: 'supplier_ref', displayName: 'Supplier', dataType: 'string', mappings: [m(crm, 'invoices', 'supplier_id')] },
    ],
    primaryKey: 'invoice_id', title: 'invoice_id', timeFields: [{ property: 'issued_on', meaning: 'issued', isDefault: true }],
  });
  // A computed property (spec 21.11): an invoice's total with VAT, from its own total.
  const vat = await gateway.call(putFunction, {
    params: { branchId: branch.id, apiName: 'total_with_vat' },
    body: {
      kind: 'computed_property', description: 'The total with VAT at 20%', expression: 'double(object.total) * 1.2',
      inputs: { properties: [{ objectType: 'invoice', property: 'total' }] }, outputType: { dataType: 'decimal' },
    } as never,
  }, keyed(editor));
  await put('invoice', {
    displayName: 'Invoice', pluralName: 'Invoices',
    contributingObjects: [{ connectionId: crm, sourceObject: 'invoices', identifierFieldPath: 'id' }],
    properties: [
      { apiName: 'invoice_id', displayName: 'Invoice number', dataType: 'string', mappings: [m(crm, 'invoices', 'id')] },
      { apiName: 'total', displayName: 'Total', dataType: 'decimal', mappings: [m(crm, 'invoices', 'total')] },
      { apiName: 'status', displayName: 'Status', dataType: 'string', mappings: [m(crm, 'invoices', 'status')] },
      { apiName: 'issued_on', displayName: 'Issued on', dataType: 'date', mappings: [m(crm, 'invoices', 'issued_on')] },
      { apiName: 'supplier_ref', displayName: 'Supplier', dataType: 'string', mappings: [m(crm, 'invoices', 'supplier_id')] },
      { apiName: 'total_with_vat', displayName: 'Total with VAT', dataType: 'decimal', computedFunctionVersionId: vat.element.version.id },
    ],
    primaryKey: 'invoice_id', title: 'invoice_id', timeFields: [{ property: 'issued_on', meaning: 'issued', isDefault: true }],
  });
  // D401: the same records as charges, each amount in the currency its record names.
  await put('charge', {
    displayName: 'Charge', pluralName: 'Charges',
    contributingObjects: [{ connectionId: crm, sourceObject: 'invoices', identifierFieldPath: 'id' }],
    properties: [
      { apiName: 'charge_id', displayName: 'Charge', dataType: 'string', mappings: [m(crm, 'invoices', 'id')] },
      { apiName: 'amount', displayName: 'Amount', dataType: 'decimal', typeParams: { currencyProperty: 'currency' }, mappings: [m(crm, 'invoices', 'total')] },
      { apiName: 'currency', displayName: 'Currency', dataType: 'string', mappings: [m(crm, 'invoices', 'currency')] },
      { apiName: 'state', displayName: 'State', dataType: 'string', mappings: [m(crm, 'invoices', 'status')] },
    ],
    primaryKey: 'charge_id', title: 'charge_id',
  });
  await put('region', {
    displayName: 'Region', pluralName: 'Regions', implements: [{ interface: 'labelled', propertyBindings: { label: 'region_name' } }],
    contributingObjects: [{ connectionId: ledger, sourceObject: 'regions', identifierFieldPath: 'code' }],
    properties: [
      { apiName: 'region_code', displayName: 'Code', dataType: 'string', nullable: false, mappings: [m(ledger, 'regions', 'code')] },
      { apiName: 'region_name', displayName: 'Name', dataType: 'string', mappings: [m(ledger, 'regions', 'region_name')] },
    ],
    primaryKey: 'region_code', title: 'region_name',
  });
  for (const [apiName, object, field] of [['note', 'notes', 'body'], ['event', 'events', 'kind']] as const) {
    await put(apiName, {
      displayName: apiName, pluralName: `${apiName}s`, contributingObjects: [{ connectionId: crm, sourceObject: object, identifierFieldPath: 'id' }],
      properties: [
        { apiName: `${apiName}_id`, displayName: 'Id', dataType: 'string', mappings: [m(crm, object, 'id')] },
        { apiName: field, displayName: field, dataType: 'string', mappings: [m(crm, object, field)] },
      ],
      primaryKey: `${apiName}_id`, title: `${apiName}_id`,
    });
  }
  await gateway.call(putLinkType, {
    params: { branchId: branch.id, apiName: 'supplier_invoices' },
    body: { forwardName: 'billed', reverseName: 'billed by', from: 'supplier', to: 'invoice', cardinality: 'one_to_many',
      routes: [{ connectionId: crm, sourceObject: 'invoices', foreignKeyField: 'supplier_id', referencedField: 'id', origin: 'declared_fk' }], defaultRoute: 0 },
  }, keyed(editor));
  // Many-to-many through the ledger's junction (spec 21.8): the route names its key to vendors; its key to regions is declared.
  await gateway.call(putLinkType, {
    params: { branchId: branch.id, apiName: 'vendor_regions' },
    body: { forwardName: 'serves', reverseName: 'served by', from: 'vendor', to: 'region', cardinality: 'many_to_many',
      routes: [{ connectionId: ledger, sourceObject: 'vendors', foreignKeyField: 'vendor_code', referencedField: 'code', junctionObject: 'vendor_regions', origin: 'declared_fk' }],
      defaultRoute: 0 },
  }, keyed(editor));
  const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Finance' } }, keyed(editor));
  await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
  await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));

  // What billing writes from a verified subscription, so compile can be charged.
  const subscription = uuidv7();
  await inTx(cell.app, { orgId: cell.org }, async () => {
    await cell.app.query(
      `insert into billing.subscriptions (id, organisation_id, plan, seat_count, term, stripe_customer_id, stripe_subscription_id,
         current_period_start, current_period_end, status)
       values ($1, $2, 'business', 10, 'annual', 'cus_q', $3, now() - interval '1 day', now() + interval '29 days', 'active')`,
      [subscription, cell.org, `sub_${uuidv7().slice(-12)}`]);
    await cell.app.query(
      `insert into billing.entitlements (id, organisation_id, seats, tokens_per_seat_period, simulations_per_seat_period, daily_token_limit,
         storage_included_bytes, capabilities, source, subscription_id, effective_from)
       values ($1, $2, 10, 1000, 5, 40, 0, '{sso}', 'subscription', $3, now())`, [uuidv7(), cell.org, subscription]);
    for (const who of [root, viewer]) {
      await cell.app.query(`insert into billing.seats (id, organisation_id, subscription_id, membership_id, plan_tier, status) values ($1, $2, $3, $4, 'self_serve', 'assigned')`,
        [uuidv7(), cell.org, subscription, who.membershipId]);
    }
  });
  for (const who of [root, viewer]) await cell.client('auth').call(grantAllowance, { body: { membershipId: who.membershipId } }, cell.as(who));
});

after(async () => {
  await cell?.close();
  api?.close();
  modelServer?.close();
  await customer?.end();
  const admin = new pg.Client({ connectionString: DEFAULT_ADMIN_URL });
  await admin.connect();
  await admin.query(`drop database if exists ${customerDb} with (force)`);
  await admin.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// ----------------------------------------------------------------------------- tests

describe('a structured plan (spec 26.2, 27.2 to 27.4)', () => {
  let first: QueryResult;
  const openSince = () => plan({
    nodes: [{
      objectTypeId: type('invoice').id,
      filters: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }],
      period: { property: prop('invoice', 'issued_on'), asWritten: 'this year so far', expression: { kind: 'between', from: { param: 'p2' }, to: { param: 'p3' } } },
    }],
    select: [{ node: 0, property: prop('invoice', 'invoice_id') }, { node: 0, property: prop('invoice', 'total') }],
    sort: [{ property: prop('invoice', 'total'), direction: 'desc' }],
  });
  const params = { p1: 'open', p2: '2026-01-01', p3: '2026-04-01' };

  test('filters and the period are pushed to the system; it reads only the mapped fields; the answer is ordered after merge', async () => {
    const before = apiRequests.length;
    first = answer(await run(root, openSince(), params));
    assert.deepEqual(values(first, 'invoice_id'), ['i3', 'i1']);
    assert.deepEqual(values(first, 'total'), [300, 120]);
    const call = apiRequests.slice(before).find((u) => u.pathname === '/v1/invoices')!;
    assert.equal(call.searchParams.get('status'), 'open');
    assert.equal(call.searchParams.get('from'), '2026-01-01');
    assert.equal(call.searchParams.get('to'), '2026-04-01');
    assert.deepEqual(first.localFilters, []);
    assert.equal(first.periods[0]!.from, '2026-01-01');
    assert.equal(first.periods[0]!.to, '2026-04-01');
    assert.equal(first.periods[0]!.basis, 'date');
    assert.equal(first.periods[0]!.defaultTimeField, true);
    assert.deepEqual(first.defaults.timeFields, [{ node: 0, property: prop('invoice', 'issued_on') }]);
  });

  test('lineage on every column: type version, ontology version, system, field, connector version and what the source computed', () => {
    const total = first.lineage.find((l) => l.propertyApiName === 'total')!;
    assert.equal(total.objectTypeVersionId, type('invoice').typeVersionId);
    assert.equal(total.ontologyVersionId, manifest.version.id);
    assert.deepEqual(total.sources.map((s) => [s.connectionId, s.sourceObject, s.fieldPath, s.connectorVersion, s.pushdown.filter]),
      [[crm, 'invoices', 'total', '1.0.0', true]]);
    assert.equal(total.period!.asWritten, 'this year so far');
    assert.deepEqual(total.coverage, { values: 2, empty: 0, disputed: 0, unchecked: 0, masked: 0, redacted: 0 });
  });

  test('the stored plan holds placeholders, never the values', async () => {
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select manifest::text as manifest, period_expressions::text as periods, compile_class from ontology.compiled_manifests where organisation_id = $1`, [cell.org]));
    assert.ok(rows.length >= 1);
    for (const row of rows) {
      assert.ok(!row.manifest.includes('open') && !row.manifest.includes('2026-01-01'), 'no literal in the stored plan');
      assert.match(row.manifest, /"param":\s*"p1"/);
    }
  });

  test('the same plan for the same permissions answers from the cache, without reading any system again', async () => {
    const before = apiRequests.length;
    const again = answer(await run(root, openSince(), params));
    assert.equal(again.cached, true);
    assert.equal(again.queryId, first.queryId);
    assert.deepEqual(values(again, 'invoice_id'), ['i3', 'i1']);
    assert.equal(apiRequests.length, before);
  });

  test('a change to a system the plan read makes the cached result a miss (spec 24.6)', async () => {
    const data: RedisStore = await connectRedis('data', loadRedisConfig({ REDIS_DATA_URL: `${LOCAL.redisUrl}/1` }, [])!);
    try {
      await bumpChangeEpochs(data, cell.org, [{ connectionId: crm, sourceObject: 'invoices' }]);
      const before = apiRequests.length;
      const fresh = answer(await run(root, openSince(), params));
      assert.equal(fresh.cached, false, 'read again');
      assert.notEqual(fresh.queryId, first.queryId);
      assert.ok(apiRequests.length > before);
      assert.equal(answer(await run(root, openSince(), params)).cached, true, 'and cached again until the next change');
      await bumpChangeEpochs(data, cell.org, [{ connectionId: ledger, sourceObject: 'vendors' }]);
      assert.equal(answer(await run(root, openSince(), params)).cached, true, 'a change elsewhere leaves it be');
    } finally {
      await data.close();
    }
  });

  test('a result\'s pages are its own actor\'s', async () => {
    const page = await gateway.call(readResultPage, { params: { queryId: first.queryId, page: 0 } }, cell.as(root));
    assert.deepEqual(page.objects.map((o) => o.values['invoice_id']), ['i3', 'i1']);
    await assert.rejects(gateway.call(readResultPage, { params: { queryId: first.queryId, page: 0 } }, cell.as(viewer)), { code: 'query.result_gone' });
    const again = await gateway.call(readResult, { params: { queryId: first.queryId } }, cell.as(root));
    assert.deepEqual([again.queryId, again.kind, again.population, again.cached, again.page.objects.map((o) => o.values['invoice_id'])],
      [first.queryId, first.kind, first.population, true, ['i3', 'i1']], 'the header and first page again, with nothing run');
    assert.deepEqual(again.columns, first.columns);
    assert.deepEqual(again.lineage, first.lineage);
    await assert.rejects(gateway.call(readResult, { params: { queryId: first.queryId } }, cell.as(viewer)), { code: 'query.result_gone' });
  });
});

describe('pushdown and exact local filters (spec 26.6, 27.3)', () => {
  test('a filter the system cannot apply is applied after the read where exact, and the answer says so', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'total'), op: 'gt', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }],
      sort: [{ property: prop('invoice', 'total'), direction: 'asc' }],
    }), { p1: 100 }));
    assert.deepEqual(values(out, 'invoice_id'), ['i1', 'i5', 'i3']);
    assert.deepEqual(out.localFilters, [{ node: 0, connectionId: crm, field: 'total', op: 'gt' }]);
  });

  test('a filter neither the system nor the engine applies exactly is refused, naming the property', async () => {
    const out = await run(root, plan({
      // Text in order: each system's own collation, never Silo's guess at it.
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'gt', value: { param: 'p1' } }] }],
    }), { p1: 'm' });
    assert.equal(out.outcome, 'refusal');
    assert.equal((out as any).refusal.code, 'plan.filter_not_supported');
    assert.equal((out as any).refusal.element.name, 'status');
  });

  test('one thing recorded more than once is counted once: the first of those naming it kept, the rest counted and said; summed in the engine, never pushed down', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      distinct: [prop('invoice', 'status')],
      aggregate: { groupBy: [], measures: [{ fn: 'sum', node: 0, property: prop('invoice', 'total'), as: 'spent' }, { fn: 'count', node: 0, as: 'n' }] },
    })));
    // One open invoice (120, 300 or 50) and one paid (80, 200 or 75): which is kept is the same at every reading.
    const spent = out.page.groups[0]?.measures['spent'] as number;
    assert.equal(out.page.groups[0]?.measures['n'], 2);
    assert.ok([120, 300, 50].some((o) => [80, 200, 75].some((p) => o + p === spent)), String(spent));
    assert.deepEqual(out.distinct, { properties: ['Status'], repeated: 4 });
    assert.equal(out.aggregateForm, 'merged');
    assert.equal(out.measures[0]!.name, 'Total');
  });

  test('D380 revised: text a system cannot search is read within the bounds and matched afterwards: contains exactly, search every word in any case', async () => {
    const contains = await answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'contains', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }], sort: [{ property: prop('invoice', 'invoice_id'), direction: 'asc' }],
    }), { p1: 'pe' }));
    assert.deepEqual(values(contains, 'invoice_id'), ['i1', 'i3', 'i4']);
    assert.deepEqual(contains.localFilters, [{ node: 0, connectionId: crm, field: 'status', op: 'contains' }]);
    const search = await answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'search', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }], sort: [{ property: prop('invoice', 'invoice_id'), direction: 'asc' }],
    }), { p1: 'PAID' }));
    assert.deepEqual(values(search, 'invoice_id'), ['i2', 'i5', 'i6']);
    const none = await answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'search', value: { param: 'p1' } }] }],
    }), { p1: 'royal mint' }));
    assert.equal(none.page.objects.length, 0, 'every word, or none');
    // D399: a list is any of its alternatives, applied after the read.
    const either = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'search', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }], sort: [{ property: prop('invoice', 'invoice_id'), direction: 'asc' }],
    }), { p1: ['royal mint', 'PAID'] }));
    assert.deepEqual(values(either, 'invoice_id'), ['i2', 'i5', 'i6']);
  });

  test('a value of the wrong type, or a missing parameter, is refused before anything runs', async () => {
    const p = plan({ nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'total'), op: 'gt', value: { param: 'p1' } }] }] });
    assert.equal(((await run(root, p, { p1: 'lots' })) as any).refusal.code, 'plan.filter_value_type');
    assert.equal(((await run(root, p, {})) as any).refusal.code, 'plan.parameter_missing');
  });
});

describe('merge across systems (spec 27.6, 23)', () => {
  test('records with equal normalised match keys are one object; disagreement is a dispute, sorted last; a record without a key stands alone', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }],
      select: [{ node: 0, property: prop('supplier', 'name') }, { node: 0, property: prop('supplier', 'region') }, { node: 0, property: prop('supplier', 'rating') }],
      sort: [{ property: prop('supplier', 'name'), direction: 'asc' }],
    })));
    assert.deepEqual(values(out, 'name'), ['Acme Ltd', 'Cobalt', 'Delta', 'Echo', 'Zulu', null]);
    const brill = out.page.objects.at(-1)!;
    assert.deepEqual(brill.disputed, ['name'], 'Brill plc and Brill Limited disagree: no value, disputed');
    assert.deepEqual(brill.states, { name: 'disputed', region: 'only', rating: 'only' }, 'each value says how it was decided');
    assert.equal(brill.values['region'], 'south');
    assert.equal(brill.values['rating'], 3, 'the ledger alone holds the rating');
    const delta = out.page.objects.find((o) => o.values['name'] === 'Delta')!;
    assert.equal(delta.values['rating'], 4, '" R4 " and "R4" are one key once trimmed');
    assert.equal(out.page.objects.find((o) => o.values['name'] === 'Echo')!.unmatched, true);
    assert.equal(out.coverage.unmatched, 1);
    assert.equal(out.coverage.disputed['name'], 1);
    assert.equal(out.coverage.empty['region'], 1, 'Zulu is only in the ledger, which has no region');
    const name = out.lineage.find((l) => l.propertyApiName === 'name')!;
    assert.deepEqual(name.sources.map((s) => [s.connectionId, s.fieldPath]), [[crm, 'name'], [ledger, 'vendor_name']]);
    // The id is derived: the same object, the same id, every time.
    const again = answer(await run(root, plan({ nodes: [{ objectTypeId: type('supplier').id }], select: [{ node: 0, property: prop('supplier', 'name') }] })));
    assert.equal(again.page.objects.find((o) => o.values['name'] === 'Delta')!.id, delta.id);
  });

  test('a filter on a resolvable type applies to decided values after merge', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id, filters: [{ property: prop('supplier', 'region'), op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('supplier', 'name') }], sort: [{ property: prop('supplier', 'name'), direction: 'asc' }],
    }), { p1: 'north' }));
    assert.deepEqual(values(out, 'name'), ['Acme Ltd', 'Cobalt']);
    const filtered = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id, filters: [{ property: prop('supplier', 'name'), op: 'starts_with', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('supplier', 'name') }],
    }), { p1: 'Bri' }));
    assert.equal(filtered.total, 0, 'Brill\'s name is disputed, so it is undecided, not a match');
    assert.equal(filtered.coverage.excludedByDispute, 1);
  });
});

describe('where the systems disagree (ENG-837)', () => {
  test('a node keeps the objects whose systems hold a property differently, each showing what each system holds; one system\'s property is refused', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id, filters: [], disagree: [prop('supplier', 'name')] }],
      select: [{ node: 0, property: prop('supplier', 'name') }, { node: 0, property: prop('supplier', 'registration') }],
    })));
    assert.equal(out.page.objects.length, 1, 'Brill plc and Brill Limited: the only supplier whose systems name it differently');
    const brill = out.page.objects[0]!;
    assert.deepEqual(brill.disputed, ['name']);
    assert.deepEqual((brill.held?.['name'] ?? []).map((h) => h.value).sort(), ['Brill Limited', 'Brill plc']);
    const single = await run(root, plan({ nodes: [{ objectTypeId: type('supplier').id, filters: [], disagree: [prop('supplier', 'region')] }] }));
    assert.equal(single.outcome, 'refusal');
    assert.equal(single.outcome === 'refusal' ? single.refusal.code : '', 'plan.disagree_single_source');
  });
});

describe('joins (spec 26.11, 27.5)', () => {
  test('linked objects come back paired with their object; a filtered linked node narrows its parent', async () => {
    const out = answer(await run(root, plan({
      nodes: [
        { objectTypeId: type('supplier').id },
        { objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }] },
      ],
      hops: [{ from: 0, to: 1, linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id }],
      select: [{ node: 0, property: prop('supplier', 'region') }, { node: 1, property: prop('invoice', 'invoice_id') }],
      sort: [{ property: prop('supplier', 'region'), direction: 'asc' }],
    }), { p1: 'open' }));
    const pairs = out.page.objects.map((o) => `${o.values['region']}:${o.links['0']!.map((i) => i.values['invoice_id']).join(',')}`).sort();
    assert.deepEqual(pairs, ['north:i1', 'north:i4', 'south:i3']);
    const route = out.lineage.find((l) => l.node === 1)!.route;
    assert.deepEqual(route, [{ linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id }]);
  });

  test('a linked step passed through with nothing chosen from it is named, its title read (7 Dec 2026)', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }] }],
      hops: [{ from: 0, to: 1, linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id }],
      select: [{ node: 0, property: prop('supplier', 'name') }],
    }), { p1: 'open' }));
    const title = out.columns.find((c) => c.node === 1);
    assert.ok(title !== undefined, 'the invoice is shown by its title');
    const linked = out.page.objects.flatMap((o) => o.links['0'] ?? []);
    assert.ok(linked.length > 0);
    assert.ok(linked.every((i) => i.values[title.apiName] !== null && i.states[title.apiName] !== 'empty'), JSON.stringify(linked.map((i) => i.values)));
  });

  test('a required linked node narrows its parent with no filter of its own: suppliers with an invoice (37.8)', async () => {
    const suppliers = (required: boolean) => plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, ...(required ? { required: true } : {}) }],
      hops: [{ from: 0, to: 1, linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id }],
      select: [{ node: 0, property: prop('supplier', 'name') }],
    });
    const all = answer(await run(root, suppliers(false)));
    const reaching = answer(await run(root, suppliers(true)));
    assert.ok(all.page.objects.some((o) => o.values['name'] === 'Echo'), 'Echo has no invoice, and is a supplier');
    assert.ok(!reaching.page.objects.some((o) => o.values['name'] === 'Echo'), 'but does not reach one');
    assert.ok(reaching.page.objects.length > 0 && reaching.page.objects.every((o) => (o.links['0'] ?? []).length > 0));
    await assert.rejects(run(root, plan({ nodes: [{ objectTypeId: type('supplier').id, required: true }] })), { category: 'validation' }, 'the root has no parent');
  });

  test('alternatives: suppliers with an open invoice, or with one over 100, any one being enough, each row saying which held (ENG-823)', async () => {
    const hop = (to: number) => ({ from: 0, to, linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id });
    const name = { node: 0, property: prop('supplier', 'name') };
    const names = (o: ReturnType<typeof answer>) => o.page.objects.map((x) => String(x.values['name'])).sort();
    const open = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, required: true, filters: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }] }],
      hops: [hop(1)], select: [name],
    }), { p1: 'open' }));
    const big = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, required: true, filters: [{ property: prop('invoice', 'total'), op: 'gt', value: { param: 'p1' } }] }],
      hops: [hop(1)], select: [name],
    }), { p1: 100 }));
    const either = answer(await run(root, plan({
      nodes: [
        { objectTypeId: type('supplier').id },
        { objectTypeId: type('invoice').id, anyOf: 1, filters: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }] },
        { objectTypeId: type('invoice').id, anyOf: 1, filters: [{ property: prop('invoice', 'total'), op: 'gt', value: { param: 'p2' } }] },
      ],
      hops: [hop(1), hop(2)], select: [name],
    }), { p1: 'open', p2: 100 }));
    assert.ok(names(open).length > 0 && names(big).length > 0);
    assert.deepEqual(names(either), [...new Set([...names(open), ...names(big)])].sort(), 'any one of them is enough: the union, never the overlap');
    // Each row carries what it reached on each alternative, so it says which held.
    for (const o of either.page.objects) assert.ok((o.links['0'] ?? []).length > 0 || (o.links['1'] ?? []).length > 0, JSON.stringify(o.links));
    // ENG-847: an alternative may be "none of these": suppliers with an open invoice, or with no invoice at all.
    const openOrNone = answer(await run(root, plan({
      nodes: [
        { objectTypeId: type('supplier').id },
        { objectTypeId: type('invoice').id, anyOf: 1, filters: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }] },
        { objectTypeId: type('invoice').id, anyOf: 1, excluded: true },
      ],
      hops: [hop(1), hop(2)], select: [name],
    }), { p1: 'open' }));
    const none = names(answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, excluded: true }], hops: [hop(1)], select: [name],
    }))));
    assert.ok(none.includes('Echo'), 'Echo has no invoice');
    assert.deepEqual(names(openOrNone), [...new Set([...names(open), ...none])].sort(), 'an open invoice, or none at all');
    // A lone alternative, one on the root, or one also required is refused.
    await assert.rejects(run(root, plan({ nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, anyOf: 1 }], hops: [hop(1)] })), { category: 'validation' });
    await assert.rejects(run(root, plan({ nodes: [{ objectTypeId: type('supplier').id, anyOf: 1 }] })), { category: 'validation' });
    await assert.rejects(run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id, anyOf: 1, required: true }, { objectTypeId: type('invoice').id, anyOf: 1 }], hops: [hop(1), hop(2)],
    })), { category: 'validation' });
  });

  test('ENG-849: records that repeat one another: invoices sharing a supplier, and a supplier\'s invoices in more than one currency', async () => {
    const ids = (o: ReturnType<typeof answer>) => o.page.objects.map((x) => String(x.values['invoice_id'])).sort();
    const shared = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, repeated: { by: [prop('invoice', 'supplier_ref')], atLeast: 2 } }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }],
    })));
    const bySupplier = (sup: string) => INVOICES.filter((i) => i.supplier_id === sup).map((i) => i.id);
    assert.deepEqual(ids(shared), [...bySupplier('s1'), ...bySupplier('s3')].sort(), 's1 and s3 have two invoices each; s2 and s4 one');
    // Across: the same fault on an asset model at more than one site, counted by sites, not callouts; any case and spacing.
    const o = (id: string, model: string, fault: string, site: string) => ({ id, values: new Map([['m', { value: model }], ['f', { value: fault }], ['s', { value: site }]]) }) as never;
    const callouts = [o('a', 'AC-75', 'PRV', 'Derby'), o('b', 'ac-75 ', 'prv', 'Telford'), o('c', 'HX-2', 'SEAL', 'Derby'), o('d', 'HX-2', 'SEAL', 'Derby'), o('e', 'HX-2', null as never, 'Leeds')];
    const sites = repeating(callouts, { by: ['m', 'f'], atLeast: 2, across: 's' }).map((x: { id: string }) => x.id);
    assert.deepEqual(sites, ['a', 'b'], 'AC-75 PRV at two sites; HX-2 SEAL twice, but at one; one with no fault repeats nothing');
    assert.deepEqual(repeating(callouts, { by: ['m', 'f'], atLeast: 2 }).map((x: { id: string }) => x.id), ['a', 'b', 'c', 'd'], 'counted by records');
  });

  test('an aggregate over a link counts each linked object once per group (spec 26.11, 27.7)', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: type('invoice').id }],
      hops: [{ from: 0, to: 1, linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id }],
      aggregate: {
        groupBy: [{ node: 0, property: prop('supplier', 'region') }],
        measures: [{ fn: 'sum', node: 1, property: prop('invoice', 'total'), as: 'spend' }, { fn: 'count', node: 0, as: 'suppliers' }],
      },
      sort: [{ measure: 'spend', direction: 'desc' }],
    })));
    assert.equal(out.kind, 'groups');
    assert.equal(out.aggregateForm, 'merged');
    assert.deepEqual(out.page.groups.map((g) => [g.key['region'], g.measures['spend'], g.measures['suppliers']]),
      [['north', 325, 2], ['south', 300, 2], ['east', 200, 1], [null, null, 1]]);
  });

  test('partial aggregate pushdown: a single-source type whose source declares it computes per group; the answer says so (spec 27.7)', async () => {
    const pushed = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('vendor').id, filters: [{ property: prop('vendor', 'rating'), op: 'gte', value: { param: 'p1' } }] }],
      aggregate: {
        groupBy: [],
        measures: [
          { fn: 'count', node: 0, as: 'n' }, { fn: 'sum', node: 0, property: prop('vendor', 'rating'), as: 'total' },
          { fn: 'avg', node: 0, property: prop('vendor', 'rating'), as: 'mean' }, { fn: 'min', node: 0, property: prop('vendor', 'rating'), as: 'low' },
          { fn: 'max', node: 0, property: prop('vendor', 'rating'), as: 'high' },
        ],
      },
    }), { p1: 3 }));
    assert.equal(pushed.aggregateForm, 'partial_pushdown');
    assert.deepEqual(pushed.page.groups.map((g) => [g.objects, g.measures]), [[3, { n: 3, total: 12, mean: 4, low: 3, high: 5 }]]);
    assert.equal(pushed.lineage.find((l) => l.propertyApiName === 'rating')!.sources[0]!.pushdown.aggregate, true);
    // A distinct count is never split: over merged objects, and the same figures otherwise.
    const merged = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('vendor').id, filters: [{ property: prop('vendor', 'rating'), op: 'gte', value: { param: 'p1' } }] }],
      aggregate: { groupBy: [], measures: [{ fn: 'count', node: 0, as: 'n' }, { fn: 'count_distinct', node: 0, property: prop('vendor', 'rating'), as: 'kinds' }] },
    }), { p1: 3 }));
    assert.equal(merged.aggregateForm, 'merged');
    assert.deepEqual(merged.page.groups.map((g) => g.measures), [{ n: 3, kinds: 3 }]);
  });

  test('a computed property is computed after merge from its inputs, filtered and sorted on, and traced to them (spec 21.11)', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: prop('invoice', 'total_with_vat'), op: 'gt', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }, { node: 0, property: prop('invoice', 'total_with_vat') }],
      sort: [{ property: prop('invoice', 'total_with_vat'), direction: 'desc' }],
    }), { p1: 150 }));
    const rows = out.page.objects.map((o) => [o.values['invoice_id'], o.values['total_with_vat']]);
    assert.ok(rows.length > 0 && rows.every(([, v]) => typeof v === 'number' && v > 150));
    assert.deepEqual(rows.map(([, v]) => v), [...rows.map(([, v]) => v)].sort((a, b) => (b as number) - (a as number)));
    const lineage = out.lineage.find((l) => l.propertyApiName === 'total_with_vat')!;
    assert.deepEqual(lineage.sources.map((s) => s.fieldPath), ['total'], 'traced to the field it is computed from');
  });

  test('a many-to-many link is followed through its junction, both ways (spec 21.8)', async () => {
    const hop = { from: 0, to: 1, linkTypeId: link('vendor_regions').id, routeId: link('vendor_regions').routes[0]!.id };
    const forward = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('vendor').id }, { objectTypeId: type('region').id }], hops: [hop],
      select: [{ node: 0, property: prop('vendor', 'code') }, { node: 1, property: prop('region', 'region_code') }],
    })));
    const served = Object.fromEntries(forward.page.objects.map((o) => [o.values['code'], (o.links['0'] ?? []).map((r) => r.values['region_code']).sort()]));
    assert.deepEqual(served, { V1: ['N', 'S'], V2: ['N'], V4: ['E'], V9: [] });
    const reverse = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('region').id }, { objectTypeId: type('vendor').id }], hops: [hop],
      select: [{ node: 0, property: prop('region', 'region_code') }, { node: 1, property: prop('vendor', 'code') }],
    })));
    const servedBy = Object.fromEntries(reverse.page.objects.map((o) => [o.values['region_code'], (o.links['0'] ?? []).map((v) => v.values['code']).sort()]));
    assert.deepEqual(servedBy, { N: ['V1', 'V2'], S: ['V1'], E: ['V4'] });
  });

  test('grouped measures on one type', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: { groupBy: [{ node: 0, property: prop('invoice', 'status') }], measures: [{ fn: 'count', node: 0, as: 'n' }, { fn: 'avg', node: 0, property: prop('invoice', 'total'), as: 'mean' }] },
      sort: [{ property: prop('invoice', 'status'), direction: 'asc' }],
    })));
    assert.deepEqual(out.page.groups.map((g) => [g.key['status'], g.measures['n'], Math.round(g.measures['mean']!)]), [['open', 3, 157], ['paid', 3, 118]]);
  });

  test('ENG-783: only the groups whose measure meets a condition, with a number given or a property grouped by', async () => {
    const counted = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: {
        groupBy: [{ node: 0, property: prop('invoice', 'supplier_ref') }],
        measures: [{ fn: 'count', node: 0, as: 'n' }],
        having: [{ measure: 'n', op: 'gte', value: { param: 'p1' } }],
      },
      sort: [{ property: prop('invoice', 'supplier_ref'), direction: 'asc' }],
    }), { p1: 2 }));
    assert.deepEqual(counted.page.groups.map((g) => [g.key['supplier_ref'], g.measures['n']]), [['s1', 2], ['s3', 2]], 'suppliers with two invoices or more');
    const byStatus = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: {
        groupBy: [{ node: 0, property: prop('invoice', 'status') }, { node: 0, property: prop('invoice', 'total') }],
        measures: [{ fn: 'sum', node: 0, property: prop('invoice', 'total'), as: 'spent' }],
        having: [{ measure: 'spent', op: 'gte', key: prop('invoice', 'total') }],
      },
    })));
    assert.ok(byStatus.page.groups.length > 0 && byStatus.page.groups.every((g) => g.measures['spent']! >= Number(g.key['total'])), 'compared with the group\'s own value');
    await assert.rejects(Promise.resolve().then(() => queryPlan.parse({ ...plan({ nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: { groupBy: [], measures: [{ fn: 'count', node: 0, as: 'n' }], having: [{ measure: 'm', op: 'gt', value: { param: 'p1' } }] } }) })),
      /condition is on one of the measures/, 'a condition on a measure the plan does not have is refused');
  });

  test('D415: a measure with a condition, and a share of one measure in another, per group, sorted by the share', async () => {
    const out = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: {
        groupBy: [{ node: 0, property: prop('invoice', 'supplier_ref') }],
        measures: [
          { fn: 'count', node: 0, as: 'open_n', where: [{ property: prop('invoice', 'status'), op: 'eq', value: { param: 'p1' } }] },
          { fn: 'count', node: 0, as: 'all_n' },
        ],
        shares: [{ as: 'open_share', of: 'open_n', per: 'all_n', name: 'Share of invoices open' }],
      },
      sort: [{ measure: 'open_share', direction: 'desc' }],
    }), { p1: 'open' }));
    const rows = out.page.groups.map((g) => [g.key['supplier_ref'], g.measures['open_n'], g.measures['all_n'], g.measures['open_share']]);
    assert.deepEqual(rows[0], ['s2', 1, 1, 100], 'every one of s2\'s invoices is open');
    assert.deepEqual(rows.slice(1).sort(), [['s1', 1, 2, 50], ['s3', 1, 2, 50], ['s4', 0, 1, 0]]);
    assert.deepEqual(out.measures.find((m) => m.as === 'open_share'), { as: 'open_share', fn: 'share', node: 0, name: 'Share of invoices open (%)' });
    assert.equal(out.aggregateForm, 'merged', 'the engine\'s to compute, never pushed down');
  });

  test('a time series (37.8): totals by the month and the quarter of issue, in the organisation\'s calendar; a bucket on anything but a date or time is refused', async () => {
    const by = (bucket: 'month' | 'quarter') => plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: { groupBy: [{ node: 0, property: prop('invoice', 'issued_on'), bucket }], measures: [{ fn: 'sum', node: 0, property: prop('invoice', 'total'), as: 'total' }] },
      sort: [{ property: prop('invoice', 'issued_on'), direction: 'asc' }],
    });
    const months = answer(await run(root, by('month')));
    assert.deepEqual(months.page.groups.map((g) => [g.key['issued_on'], g.measures['total']]),
      [['2025-12-01', 50], ['2026-01-01', 320], ['2026-02-01', 155], ['2026-03-01', 300]]);
    assert.equal(months.columns.find((c) => c.apiName === 'issued_on')?.dataType, 'date', 'a bucket is the first day of its period');
    assert.equal(months.aggregateForm, 'merged', 'computed by the engine, never pushed down');
    const quarters = answer(await run(root, by('quarter')));
    assert.deepEqual(quarters.page.groups.map((g) => [g.key['issued_on'], g.measures['total']]), [['2025-10-01', 50], ['2026-01-01', 775]]);
    const refused = await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      aggregate: { groupBy: [{ node: 0, property: prop('invoice', 'status'), bucket: 'month' }], measures: [{ fn: 'count', node: 0, as: 'n' }] },
    }));
    assert.equal(refused.outcome, 'refusal');
    assert.equal((refused as { refusal: { code: string } }).refusal.code, 'plan.bucket_type');
  });
});

describe('D401: amounts in their currency, and the records behind a figure', () => {
  test('a total names its currency; amounts in several are not added, and say which; a list shows each amount with its currency', async () => {
    const byState = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('charge').id }],
      aggregate: { groupBy: [{ node: 0, property: prop('charge', 'state') }], measures: [{ fn: 'sum', node: 0, property: prop('charge', 'amount'), as: 'spent' }, { fn: 'count', node: 0, as: 'n' }] },
      sort: [{ property: prop('charge', 'state'), direction: 'asc' }],
    })));
    // Open: 120 GBP, 300 EUR and 50 GBP, never added; paid: 80 in £, 200 in gbp and 75 GBP, all pounds.
    assert.deepEqual(byState.page.groups.map((g) => [g.key['state'], g.measures['spent'], g.currencies?.['spent']]), [
      ['open', null, { code: null, mixed: ['EUR', 'GBP'] }],
      ['paid', 355, { code: 'GBP', mixed: [] }],
    ]);
    assert.deepEqual(byState.page.groups.map((g) => g.measures['n']), [3, 3]);
    assert.equal(byState.page.groups[0]!.currencies?.['n'], undefined);
    const listed = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('charge').id }],
      select: [{ node: 0, property: prop('charge', 'charge_id') }, { node: 0, property: prop('charge', 'amount') }],
      sort: [{ property: prop('charge', 'charge_id'), direction: 'asc' }],
    })));
    // The amount says where its currency is, and the currency is read with it though not asked for.
    assert.deepEqual(listed.columns.find((c) => c.apiName === 'amount')?.currency, { from: 'currency' });
    assert.deepEqual(values(listed, 'currency'), ['GBP', '£', 'EUR', 'GBP', 'gbp', 'GBP']);
  });

  test('the records behind a figure: its own conditions and the group\'s key, by title with the amounts, the largest first; a list has none behind it', async () => {
    const figure = await run(root, plan({
      nodes: [{ objectTypeId: type('charge').id, filters: [{ property: prop('charge', 'amount'), op: 'is_not_null' }] }],
      aggregate: { groupBy: [{ node: 0, property: prop('charge', 'state') }], measures: [{ fn: 'sum', node: 0, property: prop('charge', 'amount'), as: 'spent' }] },
    }));
    const planId = (figure as { planId: string }).planId;
    const paid = answer(await gateway.call(runPlanBehind, { params: { planId }, body: { key: { state: 'paid' } } }, cell.as(root)));
    assert.equal(paid.kind, 'objects');
    assert.equal(paid.total, 3);
    assert.deepEqual(values(paid, 'charge_id'), ['i5', 'i2', 'i6']);
    assert.deepEqual(values(paid, 'amount'), [200, 80, 75]);
    assert.deepEqual(values(paid, 'currency'), ['gbp', '£', 'GBP']);
    const missing = await gateway.call(runPlanBehind, { params: { planId }, body: { key: {} } }, cell.as(root));
    assert.equal(missing.outcome, 'refusal');
    assert.equal((missing as { refusal: { code: string } }).refusal.code, 'compile.behind_key_missing');
    const list = await run(root, plan({ nodes: [{ objectTypeId: type('charge').id }], select: [{ node: 0, property: prop('charge', 'charge_id') }] }));
    const none = await gateway.call(runPlanBehind, { params: { planId: (list as { planId: string }).planId }, body: {} }, cell.as(root));
    assert.equal((none as { refusal: { code: string } }).refusal.code, 'compile.behind_not_figure');
  });
});

describe('the first five minutes (D405)', () => {
  test('questions to start from, written from the person\'s own data: where the most was spent, by name; the rest from names; never a model', async () => {
    const before = modelRequests.length;
    const out = await gateway.call(suggestQuestions, {}, cell.as(root));
    assert.equal(modelRequests.length, before, 'no model asked');
    assert.ok(out.questions.length > 0 && out.questions.length <= 4, JSON.stringify(out));
    // Invoices by supplier, named as the supplier is: the most (300), then two more; a name the systems disagree on is left out.
    assert.deepEqual(out.questions.map((q) => [q.text, q.basis]), [
      ['How much has been spent at Acme Ltd?', 'from_data'],
      ['How much was spent at Delta and Cobalt?', 'from_data'],
      ['Where has the most been spent?', 'from_names'],
      ['How much was spent each month?', 'from_names'],
    ]);
    // A charge is titled by its identifier: nothing to ask "at", so it is never read for this.
    assert.ok(!out.questions.some((q) => q.objectTypeId === type('charge').id && q.basis === 'from_data'));
  });
});

describe('bounds: refused, never truncated (spec 26.6, 27.4, 27.8)', () => {
  test('a system returning more rows than one step may read refuses the plan, naming the connection', async () => {
    const out = await run(root, plan({ nodes: [{ objectTypeId: type('event').id }] }));
    assert.equal(out.outcome, 'refusal');
    assert.equal((out as any).refusal.code, 'query.bound_rows_per_source');
    assert.equal((out as any).refusal.bound.connectionId, crm);
  });

  test('an answer larger than one answer may cover is refused; a limit after ordering answers it', async () => {
    const out = await run(root, plan({ nodes: [{ objectTypeId: type('note').id }] }));
    assert.equal((out as any).refusal.code, 'query.bound_merged_result');
    assert.equal((out as any).refusal.bound.observed, 40);
    const top = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('note').id }], select: [{ node: 0, property: prop('note', 'note_id') }],
      sort: [{ property: prop('note', 'note_id'), direction: 'desc' }], limit: 3,
    })));
    assert.deepEqual(values(top, 'note_id'), ['n40', 'n39', 'n38']);
    assert.equal(top.population, 40);
    assert.equal(top.total, 3);
  });

  test('refusals are audited as query events', async () => {
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload->>'event' as event, payload->'detail' as detail from platform.outbox where organisation_id = $1 and event = 'audit_event'
         and payload->>'event' in ('query_refused_bounds', 'query_executed', 'pushdown_local_filter_applied')`, [cell.org]));
    const events = rows.map((r) => r.event as string);
    for (const e of ['query_refused_bounds', 'query_executed', 'pushdown_local_filter_applied']) assert.ok(events.includes(e), e);
    assert.ok(rows.some((r) => r.event === 'query_executed' && r.detail.cached === true));
    // A fresh answer's lineage (27.12): its columns and the systems they came from; a cached answer records none again.
    const { rows: lineage } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'lineage_recorded'`, [cell.org]));
    assert.ok(lineage.length > 0);
    assert.ok(lineage.every((r) => r.detail.columns >= 1 && r.detail.connections >= 1 && typeof r.detail.query_id === 'string'));
    const executedFresh = rows.filter((r) => r.event === 'query_executed' && r.detail.cached !== true).length;
    assert.equal(lineage.length, executedFresh, 'one per fresh answer');
  });
});

describe('the reader\'s vocabulary and field policies (spec 26.3, 57.4)', () => {
  before(async () => {
    for (const connectionId of [crm, ledger]) {
      await gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: viewer.membershipId }, access: 'read' } }, cell.as(root));
    }
    const members = cell.roles['Member']!;
    await gateway.call(createFieldPolicy, { body: { target: { propertyId: prop('supplier', 'name') }, effect: 'mask', appliesTo: { roleId: members } } }, cell.as(root));
    await gateway.call(createFieldPolicy, { body: { target: { propertyId: prop('invoice', 'total') }, effect: 'deny', appliesTo: { roleId: members } } }, cell.as(root));
  });

  test('a denied property is absent from the vocabulary; a masked one is shown but marked', async () => {
    const vocab = await gateway.call(getVocabulary, { query: {} }, cell.as(viewer));
    const invoice = vocab.objectTypes.find((t) => t.apiName === 'invoice')!;
    assert.equal(invoice.properties.some((p) => p.apiName === 'total'), false);
    assert.equal(vocab.objectTypes.find((t) => t.apiName === 'supplier')!.properties.find((p) => p.apiName === 'name')!.effect, 'mask');
    const mine = await gateway.call(getVocabulary, { query: {} }, cell.as(root));
    assert.ok(mine.objectTypes.find((t) => t.apiName === 'invoice')!.properties.some((p) => p.apiName === 'total'));
    // What Explorer shows (spec 34.1): names, the title the reader may see, and links named from each side.
    const supplier = vocab.objectTypes.find((t) => t.apiName === 'supplier')!;
    assert.equal(supplier.pluralName, type('supplier').pluralName);
    assert.equal(supplier.titleProperty, type('supplier').titlePropertyIdentityId);
    // The identifying property names one object in a filter (37.8), where it is visible unshaped.
    assert.equal(invoice.primaryKey, type('invoice').primaryKeyPropertyIdentityId);
    assert.ok(vocab.linkTypes.every((l) => l.forwardName.length > 0 && l.reverseName.length > 0));
    assert.ok(Array.isArray(vocab.interfaces));
  });

  test('a masked value shows its last four characters only, and is never filtered on; a denied one cannot be asked for', async () => {
    const out = answer(await run(viewer, plan({ nodes: [{ objectTypeId: type('supplier').id }], select: [{ node: 0, property: prop('supplier', 'name') }] })));
    const shown = out.page.objects.map((o) => o.values['name']).filter((v) => v !== null).sort();
    assert.deepEqual(shown, ['****', '****', '**** Ltd', '****balt', '****elta'], 'four characters or fewer show nothing');
    assert.equal(out.columns[0]!.effect, 'mask');
    assert.equal(out.reduced, true, 'the answer says the reader\'s access shaped it');
    const filtered = await run(viewer, plan({
      nodes: [{ objectTypeId: type('supplier').id, filters: [{ property: prop('supplier', 'name'), op: 'eq', value: { param: 'p1' } }] }],
    }), { p1: 'Acme Ltd' });
    assert.equal((filtered as any).refusal.code, 'plan.property_not_computable');
    const denied = await run(viewer, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'total') }] }));
    assert.equal((denied as any).refusal.code, 'plan.property_unavailable');
  });

  test('without a grant on a contributing connection, the type is not available at all', async () => {
    const stranger = await cell.member('stranger@acme.example', 'Member');
    const out = await run(stranger, plan({ nodes: [{ objectTypeId: type('invoice').id }] }));
    assert.equal((out as any).refusal.code, 'plan.object_type_unavailable');
  });
});

describe('a question through the model (spec 26.2 to 26.5, 26.9, 26.10)', () => {
  const invoicePlan = (objectType = 'invoice') => ({
    outcome: 'plan',
    plan: {
      nodes: [{ objectType, filters: [{ property: 'status', op: 'eq', value: 'open' }],
        period: { asWritten: 'this year', expression: { kind: 'between', from: '2026-01-01', to: '2027-01-01' } } }],
      select: [{ node: 0, property: 'invoice_id' }], sort: [{ property: 'issued_on', direction: 'asc' }],
    },
  });
  const ledgerRows = async (correlationId: string) => {
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'select operation, weight::text as weight from billing.token_transactions where organisation_id = $1 and correlation_id = $2', [cell.org, correlationId]));
    return rows;
  };

  test('vocabulary → model → compile → plan → bounds → charge → execute: an answer, charged once a plan exists', async () => {
    modelReplies.push(invoicePlan());
    const before = modelRequests.length;
    const out = await gateway.call(compileQuestion, { body: { question: 'Which invoices are open this year?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 400));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(out.result.page.objects.map((o) => o.values['invoice_id']), ['i1', 'i3']);
    assert.deepEqual(out.parameters, { p1: 'open', p2: '2026-01-01', p3: '2027-01-01' });
    assert.equal(out.compileClass, 'standard');
    assert.equal(out.charge.charged, true);
    assert.deepEqual(await ledgerRows(out.planId), [{ operation: 'compile', weight: '1.0000' }]);
    assert.equal(modelRequests.length, before + 1);
    // The model was told names and types, the calendar and the date; no value of any record.
    const prompt = JSON.stringify(modelRequests.at(-1)!.body);
    for (const name of ['invoice', 'supplier', 'issued_on', 'supplier_invoices']) assert.ok(prompt.includes(name), name);
    for (const value of ['Acme Ltd', 'R1', 'i3', 'tok_valid']) assert.ok(!prompt.includes(value), value);
  });

  test('ENG-776: a question\'s own calculation (days since a date) is worked out per object, filtered on and shown, never stored as the organisation\'s', async () => {
    modelReplies.push({
      outcome: 'plan',
      plan: {
        nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'open' }, { property: 'age_days', op: 'gt', value: 30 }] }],
        calculate: [{ name: 'age_days', label: 'Days since issued', node: 0, kind: 'days_since', from: 'issued_on' }],
        select: [{ node: 0, property: 'invoice_id' }, { node: 0, property: 'age_days' }], sort: [{ property: 'issued_on', direction: 'asc' }],
      },
    });
    const out = await gateway.call(compileQuestion, { body: { question: 'Which open invoices were issued more than a month ago, and how long ago?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 600));
    if (out.outcome !== 'answer') return;
    const day = 86_400_000;
    const expected = INVOICES.filter((i) => i.status === 'open' && (Date.now() - Date.parse(i.issued_on)) / day > 30).map((i) => i.id).sort();
    const got = out.result.page.objects.map((o) => String(o.values['invoice_id'])).sort();
    assert.deepEqual(got, expected);
    for (const o of out.result.page.objects) {
      const issued = INVOICES.find((i) => i.id === o.values['invoice_id'])!.issued_on;
      const age = Number(o.values['age_days']);
      assert.ok(Math.abs(age - Math.floor((Date.now() - Date.parse(issued)) / day)) <= 1, `age of ${String(o.values['invoice_id'])}: ${age}`);
    }
    const plan = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query('select manifest from ontology.compiled_manifests where id = $1', [out.planId])).rows[0]);
    const calculations = JSON.stringify(plan?.manifest ?? {});
    assert.ok(calculations.includes('"origin":"question"'), 'the calculation is marked as the question\'s own');
  });

  test('ENG-847: the model\'s "none of these" alternative is kept as one: suppliers with an open invoice, or none at all', async () => {
    modelReplies.length = 0;
    modelReplies.push({
      outcome: 'plan',
      plan: {
        nodes: [{ objectType: 'supplier' }, { objectType: 'invoice', anyOf: 1, filters: [{ property: 'status', op: 'eq', value: 'open' }] }, { objectType: 'invoice', anyOf: 1, excluded: true }],
        hops: [{ from: 0, to: 1, link: 'supplier_invoices' }, { from: 0, to: 2, link: 'supplier_invoices' }],
        select: [{ node: 0, property: 'name' }],
      },
    });
    const out = await gateway.call(compileQuestion, { body: { question: 'Which suppliers have an open invoice, or no invoice at all?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 800));
    if (out.outcome !== 'answer') return;
    const got = out.result.page.objects.map((o) => String(o.values['name'])).sort();
    // Acme and Cobalt have an open invoice, Echo and the ledger's Zulu none; Delta only a paid one (Brill's name is disputed).
    assert.ok(['Acme Ltd', 'Cobalt', 'Echo', 'Zulu'].every((n) => got.includes(n)) && !got.includes('Delta'), JSON.stringify(got));
    modelReplies.length = 0;
  });

  test('ENG-849: the model asks for records that repeat one another, and the records themselves answer', async () => {
    modelReplies.length = 0;
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice', repeated: { by: ['supplier_ref'] } }], select: [{ node: 0, property: 'invoice_id' }] } });
    const out = await gateway.call(compileQuestion, { body: { question: 'Which invoices share their supplier with another invoice?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 800));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(out.result.page.objects.map((o) => String(o.values['invoice_id'])).sort(), ['i1', 'i2', 'i4', 'i6']);
    modelReplies.length = 0;
  });

  test('ENG-828: a calculation reads a value of the record a link reaches, and another builds on it', async () => {
    // Each invoice's total divided by its supplier's rating (the ledger's), then whether that is more than 50: worked out
    // per invoice once its supplier is read; an invoice whose supplier has no rating has no value, so is not kept.
    modelReplies.push({
      outcome: 'plan',
      plan: {
        nodes: [{ objectType: 'invoice', filters: [{ property: 'per_rating_over', op: 'eq', value: true }] }, { objectType: 'supplier' }],
        hops: [{ from: 0, to: 1, link: 'supplier_invoices' }],
        calculate: [
          { name: 'per_rating_over', label: 'More than 50 per rating point', node: 0, kind: 'compare', a: 'per_rating', op: 'gt', number: 50 },
          { name: 'per_rating', label: 'Total per rating point', node: 0, kind: 'arithmetic', a: 'total', op: 'divide', b: 'rating', b_node: 1 },
        ],
        select: [{ node: 0, property: 'invoice_id' }, { node: 0, property: 'per_rating' }],
      },
    });
    const out = await gateway.call(compileQuestion, { body: { question: 'Which invoices come to more than 50 for each point of their supplier\'s rating?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 800));
    if (out.outcome !== 'answer') return;
    const rating: Record<string, number> = { s1: 5, s2: 3, s4: 4 };
    const expected = INVOICES.filter((i) => rating[i.supplier_id] !== undefined && i.total / rating[i.supplier_id]! > 50).map((i) => i.id).sort();
    assert.deepEqual(expected, ['i3'], 'the fixture: 300 / 3');
    assert.deepEqual(out.result.page.objects.map((o) => String(o.values['invoice_id'])).sort(), expected);
    assert.equal(Number(out.result.page.objects[0]!.values['per_rating']), 100);
    const plan = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query('select manifest from ontology.compiled_manifests where id = $1', [out.planId])).rows[0]);
    const calculate = (plan?.manifest as { calculate: { apiName: string; recipe: Record<string, unknown> }[] }).calculate;
    assert.deepEqual(calculate.map((c) => c.apiName), ['per_rating', 'per_rating_over'], 'in the order they build on each other');
    assert.equal(calculate[0]!.recipe['bVia'], link('supplier_invoices').id, 'the rating is read through the link');
  });

  test('ENG-828: a value read through a link reaching several records, or none, has none, never worked out from one of them', async () => {
    // From a supplier, its invoices are many: "its invoice's total" is no one value.
    modelReplies.push({
      outcome: 'plan',
      plan: {
        nodes: [{ objectType: 'supplier' }, { objectType: 'invoice' }],
        hops: [{ from: 0, to: 1, link: 'supplier_invoices' }],
        calculate: [{ name: 'over_invoice', label: 'Rating over its invoice total', node: 0, kind: 'compare', a: 'rating', op: 'gt', b: 'total', b_node: 1 }],
        select: [{ node: 0, property: 'name' }, { node: 0, property: 'over_invoice' }],
      },
    });
    const out = await gateway.call(compileQuestion, { body: { question: 'Is each supplier\'s rating more than its invoice\'s total?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 800));
    if (out.outcome !== 'answer') return;
    const by = (name: string) => out.result.page.objects.find((o) => o.values['name'] === name)!.values['over_invoice'];
    assert.equal(by('Acme Ltd'), null, 'two invoices: no one total to compare with');
    assert.equal(by('Delta'), false, 'one invoice (200) and a rating (4): compared');
  });

  test('the model is never told what the reader cannot see', async () => {
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    const out = await gateway.call(compileQuestion, { body: { question: 'What does each invoice amount to?' } }, keyed(viewer));
    assert.equal(out.outcome, 'refusal');
    const sent = modelRequests.at(-1)!.body.messages.map((m: { content: string }) => m.content).join('\n');
    assert.ok(sent.includes('invoice_id'), 'the viewer\'s vocabulary is sent');
    assert.ok(!sent.includes('total'), 'total is denied to the viewer, so it is never named');
  });

  test('a name nobody offered is refused by name and not charged; a clarification is a finished reply, not charged', async () => {
    // The model told once what was refused (D386); named again, it is refused.
    modelReplies.push(invoicePlan('purchase_order'), invoicePlan('purchase_order'));
    const before = modelRequests.length;
    const unknown = await gateway.call(compileQuestion, { body: { question: 'Which purchase orders are open?' } }, keyed(root));
    assert.equal(unknown.outcome, 'refusal');
    if (unknown.outcome === 'refusal') assert.equal(unknown.refusal.code, 'compile.object_type_unknown');
    assert.equal(modelRequests.length, before + 2, 'sent back once');
    assert.match(JSON.stringify(modelRequests.at(-1)!.body), /Your previous answer to this question was refused/);
    // Corrected the second time: answered.
    // (A plan of its own: identical plans are one row, which later tests count the charges of.)
    modelReplies.push(invoicePlan('purchase_order'), { outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], select: [{ node: 0, property: 'invoice_id' }, { node: 0, property: 'status' }] } });
    const corrected = await gateway.call(compileQuestion, { body: { question: 'Which invoices are there?' } }, keyed(root));
    assert.equal(corrected.outcome, 'answer', JSON.stringify(corrected).slice(0, 300));
    modelReplies.push({ outcome: 'clarification', about: 'object_type', options: ['supplier', 'invoice'] });
    const unclear = await gateway.call(compileQuestion, { body: { question: 'Show me the open ones' } }, keyed(root));
    assert.equal(unclear.outcome, 'clarification');
    if (unclear.outcome === 'clarification') {
      assert.deepEqual(unclear.clarification.options.map((o) => o.id).sort(), [type('invoice').id, type('supplier').id].sort());
    }
  });

  test('one re-prompt after a schema failure, without any data; a retry under the same key replays without a second model call or charge', async () => {
    modelReplies.push({ outcome: 'plan' }, invoicePlan());
    const before = modelRequests.length;
    const key = uuidv7();
    const out = await gateway.call(compileQuestion, { body: { question: 'Open invoices this year, please' } }, { ...cell.as(root), idempotencyKey: key });
    assert.equal(out.outcome, 'answer');
    assert.equal(modelRequests.length, before + 2, 'one re-prompt');
    const again = await gateway.call(compileQuestion, { body: { question: 'Open invoices this year, please' } }, { ...cell.as(root), idempotencyKey: key });
    assert.deepEqual(again, out);
    assert.equal(modelRequests.length, before + 2, 'the retry made no model call');
    if (out.outcome === 'answer') {
      assert.equal((await ledgerRows(out.planId)).length, 2, 'two authored compiles of one plan, each charged once; the retry charged nothing');
      const stored = await gateway.call(getCompiledPlan, { params: { planId: out.planId } }, cell.as(root));
      assert.deepEqual(stored.plan, out.plan);
      // A structured re-run of the stored plan is never metered.
      const rerun = await compileCaller.call(runPlan, { body: { plan: stored.plan, parameters: out.parameters, planId: out.planId, trigger: 'saved_view_run' } }, cell.as(root));
      assert.equal(rerun.outcome, 'answer');
      assert.equal((await ledgerRows(out.planId)).length, 2);
    }
  });

  test('a clarification answered narrows the vocabulary to the chosen type; the focus is offered first', async () => {
    modelReplies.push(invoicePlan());
    const out = await gateway.call(compileQuestion, {
      body: {
        question: 'Show me the open ones', focus: { objectTypeId: type('invoice').id },
        chosen: { about: 'object_type', elementId: type('invoice').id, rejectedIds: [type('supplier').id] },
      },
    }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    const prompt = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(prompt.includes('Asked from'), 'the focus is named');
    assert.ok(!prompt.includes('"supplier"'), 'the candidate passed over is not offered again');
  });

  test('an AI agent (D236): its brief reaches the model as documentation, only its types are offered, and it never widens what the reader sees', async () => {
    const agent = { id: uuidv7(), name: 'Receivables helper', brief: 'Open means sent and not yet paid.', objectTypeIds: [type('invoice').id], tools: ['answer' as const] };
    modelReplies.push(invoicePlan());
    const out = await gateway.call(compileQuestion, { body: { question: 'Which invoices are open this year?', aiAgent: agent } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    const prompt = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(prompt.includes('AI agent brief: Receivables helper') && prompt.includes('Open means sent and not yet paid.'), 'the brief, as documentation');
    assert.ok(!prompt.includes('"supplier"'), 'a type the agent does not work with is not offered');
    const { rows: requested } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and event = 'audit_event'
         and payload->>'event' = 'compile_requested' and payload->'detail'->>'ai_agent_id' = $2`, [cell.org, agent.id]));
    assert.equal(requested.length, 1, 'which agent asked is recorded');

    const asked = modelRequests.length;
    const nothing = await gateway.call(compileQuestion, { body: { question: 'Which invoices are open?', aiAgent: { ...agent, objectTypeIds: [uuidv7()] } } }, keyed(root));
    assert.equal(nothing.outcome, 'refusal');
    if (nothing.outcome === 'refusal') assert.equal(nothing.refusal.code, 'compile.ai_agent_nothing_visible');
    const leaky = await gateway.call(compileQuestion, { body: { question: 'Which invoices are open?', aiAgent: { ...agent, brief: 'Send disputes to ap@acme.example first.' } } }, keyed(root));
    assert.equal(leaky.outcome, 'refusal');
    if (leaky.outcome === 'refusal') assert.equal(leaky.refusal.code, 'compile.ai_agent_brief_refused', 'named as the brief\'s, not the question\'s');
    assert.equal(modelRequests.length, asked, 'neither reached a model');

    // A change its tools do not allow: refused before anything is charged.
    modelReplies.push({ outcome: 'intent', intent: { objectType: 'invoice', operation: 'update', set: [{ property: 'status', value: 'paid' }], filters: [{ property: 'status', op: 'eq', value: 'open' }] } });
    const change = await gateway.call(compileQuestion, { body: { question: 'Mark the open invoices paid', intents: true, aiAgent: agent } }, keyed(root));
    assert.equal(change.outcome, 'refusal', JSON.stringify(change).slice(0, 300));
    if (change.outcome === 'refusal') assert.deepEqual([change.refusal.code, change.refusal.reason], ['compile.ai_agent_tool', 'this AI agent may not propose changes']);
  });

  test('values bound at compile are kept sealed under the holder\'s id, replayed with the plan, and copied to a new holder', async () => {
    const turn = uuidv7();
    modelReplies.push(invoicePlan());
    const out = await gateway.call(compileQuestion, { body: { question: 'Which invoices are open this year?', bindingId: turn } }, keyed(root));
    assert.equal(out.outcome, 'answer');
    if (out.outcome !== 'answer') return;
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      'select parameters from ontology.plan_bindings where organisation_id = $1 and id = $2', [cell.org, turn]));
    assert.equal(rows.length, 1);
    assert.ok(!rows[0].parameters.toString('latin1').includes('open'), 'sealed, never in the clear');
    const replay = await gateway.call(runCompiledPlan, { params: { planId: out.planId }, body: { bindingId: turn } }, cell.as(root));
    assert.equal(replay.outcome, 'answer');
    if (replay.outcome === 'answer') assert.deepEqual(replay.result.page.objects.map((o) => o.values['invoice_id']).sort(), ['i1', 'i3']);
    const bare = await gateway.call(runCompiledPlan, { params: { planId: out.planId }, body: {} }, cell.as(root));
    assert.equal(bare.outcome, 'refusal', 'without its values the plan is refused, never run with guesses');
    const view = uuidv7();
    assert.deepEqual(await gateway.call(copyPlanBinding, { params: { bindingId: turn }, body: { toBindingId: view } }, cell.as(root)), { bindingId: view, planId: out.planId });
    const viewRun = await gateway.call(runCompiledPlan, { params: { planId: out.planId }, body: { bindingId: view } }, cell.as(root));
    assert.equal(viewRun.outcome, 'answer');
  });

  test('a set over an interface runs one sub-plan per implementing type, its values named by the shared properties (spec 21.9)', async () => {
    const iface = manifest.interfaces.find((i) => i.apiName === 'labelled')!;
    const set = await gateway.call(saveObjectSet, {
      body: { name: 'Everything labelled', definition: { kind: 'filter', base: { interfaceId: iface.id }, predicate: { cel: 'true', properties: [] } } },
    }, keyed(root));
    const out = await cell.client('workspace').call(runObjectSet, { body: { objectSetId: set.id } }, cell.as(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    if (out.outcome !== 'answer') return;
    assert.deepEqual(Object.fromEntries((out.result.contributingTypes ?? []).map((c) => [c.objectTypeId, c.objects])),
      { [type('vendor').id]: 4, [type('region').id]: 3 });
    assert.deepEqual(out.result.page.objects.map((o) => o.values['label']).sort(), ['Acme Ltd', 'Brill Limited', 'Delta', 'East', 'North', 'South', 'Zulu']);
    assert.deepEqual(out.result.columns.map((c) => c.apiName), ['label']);
    // Explorer runs a saved set through the gateway (runOntologyObjectSet, U6): the same answer, as the reader.
    const viaGateway = await gateway.call(runObjectSet, { body: { objectSetId: set.id, select: [], trigger: 'structured' } }, cell.as(root));
    assert.equal(viaGateway.outcome, 'answer');
    if (viaGateway.outcome === 'answer') assert.equal(viaGateway.result.page.objects.length, 7);
  });

  test('a plan over an interface: one sub-plan per implementing type, ordered across them, grouped and counted; a distinct count across types is refused (spec 21.9)', async () => {
    const iface = manifest.interfaces.find((i) => i.apiName === 'labelled')!;
    const label = manifest.sharedProperties.find((s) => s.apiName === 'label')!.id;
    const base = { schemaVersion: '1' as const, ontologyVersionId: manifest.version.id, nodes: [{ interfaceId: iface.id }] };
    const listed = answer(await run(root, { ...base, select: [{ node: 0, property: label }], sort: [{ property: label, direction: 'desc' }], limit: 5 }));
    assert.deepEqual(values(listed, 'label'), ['Zulu', 'South', 'North', 'East', 'Delta'], 'ordered across the types, then cut');
    assert.deepEqual(listed.columns.map((c) => c.apiName), ['label']);
    assert.deepEqual(Object.fromEntries((listed.contributingTypes ?? []).map((c) => [c.objectTypeId, c.objects])), { [type('vendor').id]: 4, [type('region').id]: 3 });
    assert.equal(listed.population, 7);
    assert.equal(new Set(listed.page.objects.map((o) => o.objectTypeId)).size, 2, 'each object keeps its own type');

    const counted = answer(await run(root, { ...base, aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } }));
    assert.deepEqual(counted.page.groups.map((g) => g.measures['n']), [7], 'counts add across types');
    const filtered = answer(await run(root, { ...base, nodes: [{ interfaceId: iface.id, filters: [{ property: label, op: 'eq', value: { param: 'p1' } }] }], select: [{ node: 0, property: label }] }, { p1: 'East' }));
    assert.deepEqual(values(filtered, 'label'), ['East'], 'the filter names the shared property; each type filters its own');
    const distinct = await run(root, { ...base, aggregate: { measures: [{ fn: 'count_distinct', node: 0, property: label, as: 'labels' }] } });
    assert.equal((distinct as { refusal?: { code: string } }).refusal?.code, 'plan.measure_across_types');
    const notShared = await run(root, { ...base, select: [{ node: 0, property: prop('vendor', 'rating') }] });
    assert.equal((notShared as { refusal?: { code: string } }).refusal?.code, 'plan.property_unavailable', 'only the interface\'s shared properties');

    // Asked in words: the model may stand the plan on the interface.
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'labelled' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } });
    const asked = await gateway.call(compileQuestion, { body: { question: 'How many things have a label?' } }, keyed(root));
    assert.equal(asked.outcome, 'answer', JSON.stringify(asked).slice(0, 400));
    if (asked.outcome === 'answer') assert.deepEqual(asked.result.page.groups.map((g) => g.measures['n']), [7]);
  });

  test('a traversal set walks its path; set operations combine sets of one type by object id (spec 24.4)', async () => {
    const save = (name: string, definition: object) => gateway.call(saveObjectSet, { body: { name, definition: definition as never } }, keyed(root));
    const runSet = async (id: string) => {
      const out = await cell.client('workspace').call(runObjectSet, { body: { objectSetId: id, select: [] } }, cell.as(root));
      assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
      return out.outcome === 'answer' ? out.result : undefined;
    };
    const rating = prop('vendor', 'rating');
    const high = await save('High rated', { kind: 'filter', base: { objectTypeId: type('vendor').id }, predicate: { cel: 'object.rating >= 4', properties: [rating] } });
    const low = await save('Low rated', { kind: 'filter', base: { objectTypeId: type('vendor').id }, predicate: { cel: 'object.rating <= 3', properties: [rating] } });
    const served = await save('Regions high rated vendors serve', {
      kind: 'traversal', start: { objectSetId: high.id }, path: [{ linkTypeId: link('vendor_regions').id, direction: 'forward' }],
    });
    const regions = (await runSet(served.id))!;
    assert.deepEqual(regions.page.objects.map((o) => o.values['region_name']).sort(), ['East', 'North', 'South']);
    const ids = async (id: string) => (await runSet(id))!.page.objects.map((o) => o.id).sort();
    const [highIds, lowIds] = [await ids(high.id), await ids(low.id)];
    const union = await save('All', { kind: 'composite', operation: 'union', operands: [high.id, low.id] });
    const both = await save('Both', { kind: 'composite', operation: 'intersection', operands: [high.id, low.id] });
    const onlyHigh = await save('High only', { kind: 'composite', operation: 'difference', operands: [high.id, low.id] });
    assert.deepEqual(await ids(union.id), [...highIds, ...lowIds].sort());
    assert.deepEqual(await ids(both.id), []);
    assert.deepEqual(await ids(onlyHigh.id), highIds);
  });

  test('a saved filter set runs on decided values; an explicit set keeps its listed objects', async () => {
    const set = await gateway.call(saveObjectSet, {
      body: {
        name: 'Big open invoices',
        definition: { kind: 'filter', base: { objectTypeId: type('invoice').id },
          predicate: { cel: 'object.status == "open" && object.total > 100.0', properties: [prop('invoice', 'status'), prop('invoice', 'total')] } },
      },
    }, keyed(root));
    const workspace = cell.client('workspace');
    const out = await workspace.call(runObjectSet, { body: { objectSetId: set.id, select: [prop('invoice', 'invoice_id')] } }, cell.as(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    if (out.outcome !== 'answer') return;
    const ids = out.result.page.objects.map((o) => o.values['invoice_id']);
    assert.ok(ids.length > 0 && out.result.page.objects.every((o) => o.values['status'] === 'open' && Number(o.values['total']) > 100), 'only members');
    const explicit = await gateway.call(saveObjectSet, {
      body: { name: 'Two', definition: { kind: 'explicit', objectTypeId: type('invoice').id, ids: [out.result.page.objects[0]!.id] } },
    }, keyed(root));
    const two = await workspace.call(runObjectSet, { body: { objectSetId: explicit.id } }, cell.as(root));
    assert.equal(two.outcome, 'answer');
    if (two.outcome === 'answer') assert.deepEqual(two.result.page.objects.map((o) => o.id), [out.result.page.objects[0]!.id]);
  });
});

describe('a property computed over linked objects (spec 21.11)', () => {
  test('read through a hidden hop along the link it declares: its linked inputs only, filtered and sorted on like any property, never shown as a link', async () => {
    const branch = await gateway.call(openBranch, { body: { name: 'counts' } }, keyed(editor));
    const fn = await gateway.call(putFunction, {
      params: { branchId: branch.id, apiName: 'open_invoice_count' },
      body: {
        kind: 'computed_property', description: 'How many of its invoices are open', expression: 'size(links.supplier_invoices.filter(i, i.status == "open"))',
        inputs: { objectTypes: ['supplier', 'invoice'], properties: [{ objectType: 'invoice', property: 'status' }], linkTypes: ['supplier_invoices'] },
        outputType: { dataType: 'integer' },
      } as never,
    }, keyed(editor));
    const m = (connectionId: string, sourceObject: string, fieldPath: string) => ({ connectionId, sourceObject, fieldPath });
    await gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'supplier' }, body: {
      displayName: 'Supplier', pluralName: 'Suppliers',
      contributingObjects: [{ connectionId: crm, sourceObject: 'suppliers', identifierFieldPath: 'id' }, { connectionId: ledger, sourceObject: 'vendors', identifierFieldPath: 'code' }],
      properties: [
        { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m(crm, 'suppliers', 'name'), m(ledger, 'vendors', 'vendor_name')] },
        { apiName: 'region', displayName: 'Region', dataType: 'string', mappings: [m(crm, 'suppliers', 'region')] },
        { apiName: 'registration', displayName: 'Registration', dataType: 'string', mappings: [m(crm, 'suppliers', 'reg_no'), m(ledger, 'vendors', 'registration')] },
        { apiName: 'rating', displayName: 'Rating', dataType: 'integer', mappings: [m(ledger, 'vendors', 'rating')] },
        { apiName: 'open_invoice_count', displayName: 'Open invoices', dataType: 'integer', computedFunctionVersionId: fn.element.version.id },
      ],
      title: 'name', matchKeys: [{ property: 'registration', normalisation: 'value.trim()' }],
    } as never }, keyed(editor));
    const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Counts' } }, keyed(editor));
    await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
    await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
    const next = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const supplier = next.objectTypes.find((t) => t.apiName === 'supplier')!;
    const id = (name: string) => supplier.properties.find((p) => p.apiName === name)!.identityId;
    const ask = (body: Omit<QueryPlanInput, 'schemaVersion' | 'ontologyVersionId'>, parameters: Record<string, unknown> = {}) =>
      run(root, { schemaVersion: '1', ontologyVersionId: next.version.id, ...body }, parameters);

    const counted = answer(await ask({
      nodes: [{ objectTypeId: supplier.id }], select: [{ node: 0, property: id('registration') }, { node: 0, property: id('open_invoice_count') }],
      sort: [{ property: id('open_invoice_count'), direction: 'desc' }],
    }));
    // Each supplier by its registration, or that registration's state where none is shown. ENG-832: R4's two systems write
    // it " R4 " and "R4", one value written differently, so it agrees.
    const counts = counted.page.objects.map((o) => [o.values['registration'] ?? o.states['registration'], o.values['open_invoice_count']]);
    assert.deepEqual([...counts].sort(), [['R1', 1], ['R2', 1], ['R3', 1], ['R4', 0], ['R9', 0], ['empty', 0]], 'counted from each supplier\'s invoices');
    assert.deepEqual(counts.map(([, n]) => n), [1, 1, 1, 0, 0, 0], 'sorted on like any property');
    assert.ok(counted.page.objects.every((o) => Object.keys(o.links).length === 0), 'the hidden hop is never shown');
    // The list leads with the objects' title, though the plan chose other columns: a list says which objects they are.
    assert.deepEqual(counted.columns.map((c) => c.apiName), ['name', 'registration', 'open_invoice_count']);

    const filtered = answer(await ask({
      nodes: [{ objectTypeId: supplier.id, filters: [{ property: id('open_invoice_count'), op: 'gte', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: id('registration') }],
    }, { p1: 1 }));
    assert.deepEqual(filtered.page.objects.map((o) => o.values['registration']).sort(), ['R1', 'R2', 'R3'], 'filtered once the linked objects are read');

    // The object view computes it for its one object too.
    const opened = await cell.client('workspace').call(readObjectView, { body: { objectTypeId: supplier.id, object: { connectionId: crm, reference: 's3' } } }, cell.as(root));
    assert.equal(opened.outcome, 'object', JSON.stringify(opened).slice(0, 300));
    if (opened.outcome === 'object') {
      const count = opened.view.properties.find((p) => p.apiName === 'open_invoice_count')!;
      assert.deepEqual([count.computed, count.value, count.state], [true, 1, 'only']);
    }
  });
});

describe('partial aggregate pushdown for a resolvable type declared disjoint (spec 27.7)', () => {
  test('each system computes its share and the shares are added; refused where the declaration is contradicted by the entity graph', async () => {
    const branch = await gateway.call(openBranch, { body: { name: 'places' } }, keyed(editor));
    const m = (sourceObject: string, fieldPath: string) => ({ connectionId: ledger, sourceObject, fieldPath });
    const place = (disjointSources: boolean, contributing: 'both' | 'vendors') => ({
      displayName: 'Place', pluralName: 'Places',
      contributingObjects: [
        { connectionId: ledger, sourceObject: 'vendors', identifierFieldPath: 'code' },
        ...(contributing === 'both' ? [{ connectionId: ledger, sourceObject: 'regions', identifierFieldPath: 'code' }] : []),
      ],
      properties: [
        { apiName: 'place_code', displayName: 'Code', dataType: 'string', mappings: [m('vendors', 'code'), ...(contributing === 'both' ? [m('regions', 'code')] : [])] },
        { apiName: 'place_name', displayName: 'Name', dataType: 'string', mappings: [m('vendors', 'vendor_name'), ...(contributing === 'both' ? [m('regions', 'region_name')] : [])] },
      ],
      title: 'place_name', disjointSources,
      ...(contributing === 'both' ? { matchKeys: [{ property: 'place_code' }] } : { primaryKey: 'place_code' }),
    });
    await assert.rejects(gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'place' }, body: place(true, 'vendors') as never }, keyed(editor)),
      { code: 'ontology.disjoint_sources_invalid' }, 'one system has nothing to split');
    await gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'place' }, body: place(true, 'both') as never }, keyed(editor));
    const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Places' } }, keyed(editor));
    await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
    await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
    const next = await gateway.call(getManifest, { query: {} }, cell.as(root));
    const placeType = next.objectTypes.find((t) => t.apiName === 'place')!;
    assert.equal(placeType.disjointSources, true);
    const code = placeType.properties.find((p) => p.apiName === 'place_code')!.identityId;
    const ask = (body: Omit<QueryPlanInput, 'schemaVersion' | 'ontologyVersionId'>, parameters: Record<string, unknown> = {}) =>
      run(root, { schemaVersion: '1', ontologyVersionId: next.version.id, ...body }, parameters);
    const count = { nodes: [{ objectTypeId: placeType.id }], aggregate: { measures: [{ fn: 'count' as const, node: 0, as: 'n' }] } };

    const pushed = answer(await ask(count));
    assert.deepEqual([pushed.aggregateForm, pushed.page.groups.map((g) => g.measures['n'])], ['partial_pushdown', [7]], 'four vendors and three regions, counted in their systems');
    const filtered = answer(await ask({
      nodes: [{ objectTypeId: placeType.id, filters: [{ property: code, op: 'in', value: { param: 'p1' } }] }], aggregate: count.aggregate,
    }, { p1: ['V1', 'N', 'V9'] }));
    assert.deepEqual([filtered.aggregateForm, filtered.page.groups.map((g) => g.measures['n'])], ['partial_pushdown', [3]], 'the filter runs in each system too');

    // Every object read once, so the entity graph knows them; then one bound to records in both systems contradicts the declaration.
    answer(await ask({ nodes: [{ objectTypeId: placeType.id }], select: [{ node: 0, property: code }] }));
    await cell.migrate.query(
      `insert into ontology.match_keys (id, organisation_id, object_type_id, silo_object_id, connection_id, source_object, source_identifier_hash, match_key_hash,
         hmac_key_version_id, origin)
       select gen_random_uuid(), organisation_id, object_type_id, silo_object_id, connection_id, 'regions', source_identifier_hash, match_key_hash, hmac_key_version_id, origin
         from ontology.match_keys where object_type_id = $1 and source_object = 'vendors' and superseded_at is null limit 1`, [placeType.id]);
    // (A different question from the first, so no kept answer stands in for it.)
    const merged = answer(await ask({ ...count, aggregate: { measures: [{ fn: 'count' as const, node: 0, as: 'places' }] } }));
    assert.deepEqual([merged.aggregateForm, merged.page.groups.map((g) => g.measures['places'])], ['merged', [7]], 'computed over merged objects instead, and says so');
  });
});

describe('compiling against an ontology branch (spec 25.3)', () => {
  test('for holders of ontology.branch: the answer and its explanation say it was computed on the branch, lineage records it; main is untouched', async () => {
    const branch = await gateway.call(openBranch, { body: { name: 'memos' } }, keyed(editor));
    await gateway.call(putObjectType, { params: { branchId: branch.id, apiName: 'memo' }, body: {
      displayName: 'Memo', pluralName: 'Memos', contributingObjects: [{ connectionId: crm, sourceObject: 'notes', identifierFieldPath: 'id' }],
      properties: [
        { apiName: 'memo_id', displayName: 'Id', dataType: 'string', mappings: [{ connectionId: crm, sourceObject: 'notes', fieldPath: 'id' }] },
        { apiName: 'memo_body', displayName: 'Body', dataType: 'string', mappings: [{ connectionId: crm, sourceObject: 'notes', fieldPath: 'body' }] },
      ],
      primaryKey: 'memo_id', title: 'memo_id',
    } as never }, keyed(editor));
    const onBranch = await gateway.call(getManifest, { query: { branchId: branch.id } }, cell.as(root));
    const memo = onBranch.objectTypes.find((t) => t.apiName === 'memo')!;
    assert.equal((await gateway.call(getManifest, { query: {} }, cell.as(root))).objectTypes.some((t) => t.apiName === 'memo'), false, 'a branch never changes main');
    const memoPlan: QueryPlanInput = {
      schemaVersion: '1', ontologyVersionId: onBranch.version.id, nodes: [{ objectTypeId: memo.id }],
      aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] },
    };
    const counted = answer(await run(root, memoPlan));
    assert.deepEqual(counted.page.groups.map((g) => g.measures['n']), [40]);
    assert.deepEqual(counted.branch, { branchId: branch.id, kind: 'working' }, 'computed on the branch, and says so');
    assert.ok(counted.lineage.every((l) => l.branchId === branch.id), 'lineage records the branch');
    const explained = await gateway.call(compilePlan, { body: { plan: memoPlan, execute: false } }, cell.as(root));
    assert.equal(explained.outcome, 'plan');
    if (explained.outcome === 'plan') assert.deepEqual(explained.explanation.branch, { branchId: branch.id, kind: 'working' });
    // A member without ontology.branch never compiles against a branch, even holding its version's id.
    await assert.rejects(run(viewer, memoPlan), (e: { category?: string }) => e.category === 'forbidden');

    // A question compiled against the branch's head.
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'memo' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } });
    const asked = await gateway.call(compileQuestion, { body: { question: 'How many memos are there?', branchId: branch.id } }, keyed(root));
    assert.equal(asked.outcome, 'answer', JSON.stringify(asked).slice(0, 400));
    if (asked.outcome === 'answer') assert.deepEqual([asked.result.branch?.branchId, asked.result.page.groups[0]!.measures['n']], [branch.id, 40]);
  });
});

describe('markings on functions and interfaces (spec 21.15)', () => {
  test('a computed property whose function carries a marking the reader does not hold is absent; held, it is there', async () => {
    const vat = manifest.functions.find((f) => f.apiName === 'total_with_vat')!;
    const tax = (await gateway.call(createMarking, { body: { name: 'Tax workings', kind: 'compartment' } }, cell.as(root))).id;
    await gateway.call(applyMarking, { body: { markingId: tax, resource: { type: 'function', id: vat.id } } }, cell.as(root));
    const asked = () => run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'invoice_id') }, { node: 0, property: prop('invoice', 'total_with_vat') }],
    }));
    const withheld = await asked();
    assert.equal(withheld.outcome, 'refusal');
    assert.equal((withheld as { refusal: { code: string } }).refusal.code, 'plan.property_unavailable', 'never named, so never computed');
    const plain = answer(await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'total') }] })));
    assert.ok(plain.page.objects.length > 0, 'its inputs are still the reader\'s');
    await gateway.call(grantClearance, { body: { markingId: tax, holder: { kind: 'membership', id: root.membershipId } } }, cell.as(root));
    assert.ok(answer(await asked()).page.objects.every((o) => typeof o.values['total_with_vat'] === 'number'));
  });

  test('a set over an interface that carries a marking the reader does not hold is refused whole; held, it runs', async () => {
    const iface = manifest.interfaces.find((i) => i.apiName === 'labelled')!;
    const labels = (await gateway.call(createMarking, { body: { name: 'Labels', kind: 'compartment' } }, cell.as(root))).id;
    await gateway.call(applyMarking, { body: { markingId: labels, resource: { type: 'interface', id: iface.id } } }, cell.as(root));
    const set = await gateway.call(saveObjectSet, {
      body: { name: 'Labelled, marked', definition: { kind: 'filter', base: { interfaceId: iface.id }, predicate: { cel: 'true', properties: [] } } },
    }, keyed(root));
    const workspace = cell.client('workspace');
    const refused = await workspace.call(runObjectSet, { body: { objectSetId: set.id } }, cell.as(root));
    assert.equal(refused.outcome === 'refusal' && refused.refusal.code, 'query.interface_unavailable');
    await gateway.call(grantClearance, { body: { markingId: labels, holder: { kind: 'membership', id: root.membershipId } } }, cell.as(root));
    const out = await workspace.call(runObjectSet, { body: { objectSetId: set.id } }, cell.as(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
  });
});

describe('as of a moment, and history over a period, in a question (69.6, 69.16)', () => {
  const ask = (question: string) => gateway.call(compileQuestion, { body: { question } }, keyed(root));
  const invoices = { objectType: 'invoice' };

  test('"as of 1 March" compiles to an as-of plan: the date a parameter, the end of that day; no Warehouse here, so refused by name', async () => {
    modelReplies.push({ outcome: 'plan', plan: { nodes: [invoices], select: [{ node: 0, property: 'status' }], asOf: { at: '2026-03-01', asWritten: 'as of 1 March' } } });
    const out = await ask('What was each invoice\'s status as of 1 March?');
    assert.equal(out.outcome, 'refusal', JSON.stringify(out).slice(0, 400));
    if (out.outcome !== 'refusal') return;
    assert.equal(out.refusal.code, 'plan.as_of_unavailable', 'a date is accepted as the moment; the past is the Warehouse\'s');
    const prompt = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(prompt.includes('as of 1 March') && prompt.includes('set asOf'), 'the instructions name asOf');
  });

  test('"how did ... change this quarter" compiles to a history plan; combined with an aggregate it is refused, not repaired', async () => {
    modelReplies.push({ outcome: 'plan', plan: {
      nodes: [invoices], select: [{ node: 0, property: 'status' }],
      history: { expression: { kind: 'calendar', unit: 'quarter', offset: 0 }, asWritten: 'this quarter' },
    } });
    const out = await ask('How did invoice statuses change this quarter?');
    assert.deepEqual(out.outcome === 'refusal' && out.refusal.code, 'plan.as_of_unavailable', JSON.stringify(out).slice(0, 400));
    const historyAndCount = { outcome: 'plan', plan: {
      nodes: [invoices], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] },
      history: { expression: { kind: 'trailing', unit: 'month', count: 1 }, asWritten: 'the past month' },
    } };
    // Sent back once (D386), and the same again: refused.
    modelReplies.push(historyAndCount, historyAndCount);
    const both = await ask('How many invoices changed over the past month?');
    assert.deepEqual(both.outcome === 'refusal' && both.refusal.code, 'compile.plan_invalid');
  });
});

describe('narrowing a large vocabulary (decision 2026-11-15)', () => {
  const invoices = {
    outcome: 'plan',
    plan: { nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'open' }] }], select: [{ node: 0, property: 'invoice_id' }], sort: [] },
  };
  const regions = { outcome: 'plan', plan: { nodes: [{ objectType: 'region', filters: [] }], select: [{ node: 0, property: 'region_name' }], sort: [] } };
  // A client made after the narrowing compile started, so it is the one asked.
  const ask = (question: string) => cell.client('gateway').call(compileQuestion, { body: { question } }, keyed(root));
  type Narrowed = { outcome: string; narrowing?: { objectTypeIds: string[]; widened: boolean } };

  before(async () => {
    // A compile bound of two types: four are visible, so every question is narrowed.
    await cell.start(compileService, 'compile', 'test_app', { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: String(SOURCE_ROWS), EXECUTOR_MAX_RESULT_ROWS: String(RESULT_ROWS), COMPILE_NARROW_TYPES: '2' });
  });

  test('the question is compiled against the types it is about, with their properties; the descriptions are embedded once', async () => {
    modelReplies.push(invoices);
    const before = modelRequests.length;
    const out = await ask('Which invoices are open?') as Narrowed;
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 400));
    assert.ok(out.narrowing && !out.narrowing.widened);
    assert.ok(out.narrowing.objectTypeIds.includes(type('invoice').id), 'named, and most like the question');
    assert.ok(out.narrowing.objectTypeIds.length < 4);
    assert.equal(modelRequests.length, before + 1);
    const prompt = JSON.stringify(modelRequests.at(-1)!.body);
    const left = [type('supplier'), type('vendor'), type('region')].filter((t) => !out.narrowing!.objectTypeIds.includes(t.id));
    assert.ok(left.length > 0);
    for (const t of left) assert.ok(!prompt.includes(`"${t.apiName}"`), `${t.apiName} is not offered`);
    // Every type, property and link on main embedded, metadata only; then only the question.
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query('select kind, count(*)::int as n from ontology.description_embeddings group by kind order by kind', []));
    assert.deepEqual(rows.map((r: { kind: string }) => r.kind), ['link_type', 'object_type', 'property']);
    assert.ok(!embedded.flat().some((t) => /Acme|Brill|i3|R1/.test(t)), 'names and descriptions, never a record value');
    const sent = embedded.length;
    modelReplies.push(invoices);
    await ask('Which invoices are open?');
    assert.deepEqual(embedded.slice(sent).map((texts) => texts.length), [1], 'nothing changed: only the question is embedded');
  });

  test('a type the question names is always offered', async () => {
    modelReplies.push(regions);
    const out = await ask('List the regions') as Narrowed;
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 400));
    assert.ok(out.narrowing!.objectTypeIds.includes(type('region').id));
  });

  test('where the narrowed vocabulary cannot answer, compile widens to all of it once, and says so', async () => {
    modelReplies.push(regions, regions);
    const before = modelRequests.length;
    const out = await ask('Which invoices are open?') as Narrowed;
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 400));
    assert.equal(out.narrowing?.widened, true);
    assert.equal(modelRequests.length, before + 2, 'narrowed, then whole: twice, never more');
    const { rows } = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
      `select payload -> 'detail' as detail from platform.outbox where payload ->> 'event' = 'plan_validated' order by created_at desc limit 1`, []));
    assert.equal(rows[0].detail.narrowed, true);
    assert.equal(rows[0].detail.widened, true);
  });
});

describe('the organisation calendar (26.6)', () => {
  test('any member reads it; calendar.manage changes it, naming the version it read; calendar_changed records what changed', async () => {
    const before = await gateway.call(getOrganisationCalendar, {}, cell.as(viewer));
    const next = { timeZone: 'Australia/Sydney', financialYearStartMonth: 7, financialYearStartDay: 1, weekStartDay: 1, financialYearLabel: 'end_year' as const };
    await assert.rejects(gateway.call(setOrganisationCalendar, { body: { ...next, version: before.version } }, cell.as(viewer)), { code: 'compile.not_permitted' });
    await assert.rejects(gateway.call(setOrganisationCalendar, { body: { ...next, financialYearLabel: null, version: before.version } }, cell.as(root)),
      { code: 'calendar.financial_year_incomplete' });
    await assert.rejects(gateway.call(setOrganisationCalendar, { body: { ...next, timeZone: 'Mars/Olympus', version: before.version } }, cell.as(root)),
      { code: 'calendar.invalid' }, 'an IANA time zone only');
    const after = await gateway.call(setOrganisationCalendar, { body: { ...next, version: before.version } }, cell.as(root));
    assert.deepEqual([after.timeZone, after.financialYearStartMonth, after.updatedBy, after.version], ['Australia/Sydney', 7, root.membershipId, before.version + 1]);
    await assert.rejects(gateway.call(setOrganisationCalendar, { body: { ...next, weekStartDay: 7, version: before.version } }, cell.as(root)),
      { code: 'calendar.version_stale' });
    const { rows } = await cell.migrate.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'calendar_changed'`, [cell.org]);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].detail.time_zone, rows[0].detail.financial_year, rows[0].detail.week_start, rows[0].detail.from_time_zone, rows[0].detail.to_time_zone],
      [true, true, false, before.timeZone, 'Australia/Sydney']);
    // Back as it was, for anything after.
    await gateway.call(setOrganisationCalendar, { body: { timeZone: before.timeZone, financialYearStartMonth: before.financialYearStartMonth,
      financialYearStartDay: before.financialYearStartDay, weekStartDay: before.weekStartDay, financialYearLabel: before.financialYearLabel, version: after.version } }, cell.as(root));
  });
});

describe('a type the reader\'s markings leave out (spec 21.15, 57.11)', () => {
  test('is dropped before the model is asked, and recorded by reference with how many markings are lacking, never the question', async () => {
    const note = type('note');
    const markings: string[] = [];
    for (const name of ['Field notes', 'Site diaries']) {
      const id = (await gateway.call(createMarking, { body: { name, kind: 'compartment' } }, cell.as(root))).id;
      await gateway.call(applyMarking, { body: { markingId: id, resource: { type: 'object_type', id: note.id } } }, cell.as(root));
      markings.push(id);
    }
    const dropped = async () => (await cell.migrate.query(
      `select payload->'resource' as resource, payload->'detail' as detail from platform.outbox
       where organisation_id = $1 and payload->>'event' = 'type_dropped_from_plan' and payload->'resource'->>'id' = $2 order by seq`,
      [cell.org, note.id])).rows as { resource: { type: string }; detail: Record<string, unknown> }[];
    const question = 'How many invoices mention the site diaries?';
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } });
    await gateway.call(compileQuestion, { body: { question } }, keyed(root));
    assert.ok(!JSON.stringify(modelRequests.at(-1)!.body).includes(`"${note.apiName}"`), 'never named to the model');
    const recorded = await dropped();
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0]!.resource.type, 'object_type');
    assert.equal(recorded[0]!.detail['unsatisfied_markings'], 2);
    assert.ok(!JSON.stringify(recorded[0]).includes('diaries'), 'never the question');

    for (const id of markings) await gateway.call(grantClearance, { body: { markingId: id, holder: { kind: 'membership', id: root.membershipId } } }, cell.as(root));
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } });
    await gateway.call(compileQuestion, { body: { question } }, keyed(root));
    assert.equal((await dropped()).length, 1, 'cleared: not dropped, so nothing more recorded');

    // A plan over the marked type: its prompt vocabulary carries the markings (62.4), recorded once, when first kept.
    const p = plan({ nodes: [{ objectTypeId: note.id }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } as never);
    const first = await run(root, p) as { planId?: string };
    await run(root, p);
    const { rows } = await cell.migrate.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'prompt_vocabulary_marked' and payload->'resource'->>'id' = $2`,
      [cell.org, first.planId]);
    assert.deepEqual(rows.map((r) => r.detail.markings), [2]);
  });
});

describe('a change asked for: an intent (spec 42.9)', () => {
  const askChange = (question: string, bindingId = uuidv7()) =>
    gateway.call(compileQuestion, { body: { question, intents: true, bindingId } }, keyed(root));
  type Intent = { outcome: 'intent'; intent: { candidates: { actionTypeId: string; parameters: Record<string, unknown> }[]; genericEdit: boolean; targetsPlanId: string | null; set: Record<string, unknown>; operation: string } };

  test('bound to the confirmed Action type that makes it, its parameters filled; the records as a plan that finds them; never executed', async () => {
    // A confirmed type that sets an invoice's status from a parameter.
    const invoice = type('invoice');
    const [actionTypeId, versionId] = [uuidv7(), uuidv7()];
    const { rows: [rootScope] } = await cell.migrate.query('select id from iam.scopes where organisation_id = $1 and parent_scope_id is null', [cell.org]);
    await cell.migrate.query(`insert into action.action_types (id, organisation_id, api_name, display_name, owning_scope_id, proposed_by_membership_id)
      values ($1, $2, 'settle_invoice', 'Settle invoice', $3, $4)`, [actionTypeId, cell.org, rootScope.id, root.membershipId]);
    await cell.migrate.query(`insert into action.action_type_versions (id, organisation_id, action_type_id, version, ontology_version_id, targets, rules,
      permitted_connections, permitted_operations, risk_class, confirmed_by) values ($1, $2, $3, 1, $4, $5, $6, $7, '{}', 'data', $8)`, [
      versionId, cell.org, actionTypeId, manifest.version.id, JSON.stringify({ objectTypeId: invoice.id, properties: { status: prop('invoice', 'status') } }),
      JSON.stringify([{ kind: 'set_property', property: 'status', value: { parameter: 'new_status' } }]), [invoice.contributingObjects[0]!.connectionId], root.membershipId]);
    await cell.migrate.query(`insert into action.action_parameters (id, organisation_id, action_type_version_id, sequence, name, param_type, required)
      values ($1, $2, $3, 1, 'new_status', 'string', true)`, [uuidv7(), cell.org, versionId]);
    await cell.migrate.query(`update action.action_types set status = 'confirmed', current_version_id = $1 where id = $2`, [versionId, actionTypeId]);

    modelReplies.push({ outcome: 'intent', intent: { objectType: 'invoice', operation: 'update', set: [{ property: 'status', value: 'paid' }], filters: [{ property: 'status', op: 'eq', value: 'open' }] } });
    const bindingId = uuidv7();
    const runs = modelRequests.length;
    const out = await askChange('Mark the open invoices as paid', bindingId) as unknown as Intent;
    assert.equal(out.outcome, 'intent', JSON.stringify(out).slice(0, 400));
    assert.ok(JSON.stringify(modelRequests.at(-1)!.body).includes('outcome intent'), 'the model is told a change may be asked for');
    assert.equal(modelRequests.length, runs + 1);
    assert.deepEqual(out.intent.candidates.map((c) => [c.actionTypeId, c.parameters]), [[actionTypeId, { new_status: 'paid' }]]);
    assert.equal(out.intent.genericEdit, false);
    const found = await gateway.call(runCompiledPlan, { params: { planId: out.intent.targetsPlanId! }, body: { bindingId } }, cell.as(root));
    assert.equal(found.outcome, 'answer', JSON.stringify(found).slice(0, 300));
    const bound = await cell.migrate.query(
      `select payload->'resource'->>'id' as type, payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'action_intent_bound'`, [cell.org]);
    assert.deepEqual([bound.rows.at(-1).type, bound.rows.at(-1).detail.action_type_id, bound.rows.at(-1).detail.candidates], [invoice.id, actionTypeId, 1]);
    assert.ok(!JSON.stringify(bound.rows).includes('paid'), 'references and counts, never a value');
  });

  test('where no confirmed type fits, the generic governed edit; a name nobody offered is refused; plain questions are not told about changes', async () => {
    modelReplies.push({ outcome: 'intent', intent: { objectType: 'supplier', operation: 'update', set: [{ property: 'rating', value: 5 }], filters: [{ property: 'region', op: 'eq', value: 'north' }] } });
    const generic = await askChange('Rate the northern suppliers 5') as unknown as Intent;
    assert.equal(generic.outcome, 'intent', JSON.stringify(generic).slice(0, 400));
    assert.deepEqual([generic.intent.candidates, generic.intent.genericEdit, generic.intent.set], [[], true, { rating: 5 }]);

    const secret = { outcome: 'intent', intent: { objectType: 'supplier', operation: 'update', set: [{ property: 'secret_score', value: 1 }], filters: [{ property: 'region', op: 'eq', value: 'north' }] } };
    // Sent back once (D386), and the same again: refused.
    modelReplies.push(secret, secret);
    const unknown = await askChange('Set the secret score');
    assert.equal(unknown.outcome === 'refusal' && unknown.refusal.code, 'compile.unknown_property');

    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } });
    await gateway.call(compileQuestion, { body: { question: 'How many invoices?' } }, keyed(root));
    assert.ok(!JSON.stringify(modelRequests.at(-1)!.body).includes('outcome intent'), 'a question compiled elsewhere is never an intent');
  });

  test('a Cron asked for: compile writes the schedule from the words, never the model; a count condition needs its number', async () => {
    const asWritten = 'every Monday and Wednesday at 8:30 if more than 10';
    modelReplies.push({ outcome: 'schedule', schedule: { every: 'week', at: '08:30', weekdays: ['wednesday', 'monday'], when: 'count_above', threshold: 10, then: 'notify', asWritten } });
    const out = await askChange('Every Monday and Wednesday at 8:30, tell me if more than 10 invoices are open');
    assert.equal(out.outcome, 'schedule', JSON.stringify(out).slice(0, 400));
    if (out.outcome === 'schedule') {
      assert.deepEqual(out.schedule, {
        schedule: '30 8 * * 1,3', condition: { kind: 'result', operator: 'count_crossed', threshold: 10, direction: 'above' }, action: 'notify', asWritten,
      });
    }
    modelReplies.push({ outcome: 'schedule', schedule: { every: 'day', when: 'count_above', asWritten: 'daily, if above' } });
    const refused = await askChange('Daily, if above');
    assert.equal(refused.outcome === 'refusal' && refused.refusal.code, 'compile.schedule_invalid');
  });

  test('D393: a pipeline of the asker\'s, by the name they gave it; a name like a record value never sent; an agent runs only what its tools and Action types allow', async () => {
    const [purchases, card] = [uuidv7(), uuidv7()];
    const pipelines = [{ id: purchases, name: 'Purchases' }, { id: card, name: 'Card 4111 1111 1111 1111' }];
    const askWith = (question: string, extra: Record<string, unknown> = {}) =>
      gateway.call(compileQuestion, { body: { question, intents: true, bindingId: uuidv7(), pipelines, ...extra } as never }, keyed(root));
    modelReplies.push({ outcome: 'run_pipeline', pipeline: 'purchases' });
    const run = await askWith('Refresh my purchases');
    assert.equal(run.outcome, 'pipeline_run', JSON.stringify(run).slice(0, 300));
    assert.deepEqual(run.outcome === 'pipeline_run' && run.pipeline, { id: purchases, name: 'Purchases' });
    const sent = JSON.stringify(modelRequests.at(-1)!.body);
    const listed = '{\\"text\\":\\"Purchases\\",\\"title\\":\\"Pipelines the person may run\\"}';
    assert.ok(sent.includes(listed), 'the names, as documentation');
    assert.ok(!sent.includes('4111'), 'a name that looks like a record value is left out');
    modelReplies.push({ outcome: 'run_pipeline', pipeline: 'Payroll' });
    const unknown = await askWith('Run payroll');
    assert.equal(unknown.outcome === 'refusal' && unknown.refusal.code, 'compile.pipeline_unknown');
    // ENG-807: a question the model misread as running a pipeline it never names is refused as a misreading.
    modelReplies.push({ outcome: 'run_pipeline', pipeline: 'Supplier order report' });
    const misread = await askWith('Which open purchase orders from Halden Castings are late?');
    assert.equal(misread.outcome === 'refusal' && misread.refusal.code, 'compile.misread');

    const agent = (tools: string[], actionTypeIds: string[] = []) => ({ aiAgent: { id: uuidv7(), name: 'Helper', brief: '', objectTypeIds: [], tools, actionTypeIds } });
    modelReplies.push({ outcome: 'run_pipeline', pipeline: 'Purchases' });
    const notAllowed = await askWith('Refresh my purchases', agent(['answer', 'propose_action']));
    assert.equal(notAllowed.outcome === 'refusal' && notAllowed.refusal.code, 'compile.ai_agent_tool');
    assert.ok(!JSON.stringify(modelRequests.at(-1)!.body).includes('\\"title\\":\\"Pipelines the person may run\\"'), 'an agent without the tool is not told of them');

    const { rows: [settle] } = await cell.migrate.query(`select id from action.action_types where organisation_id = $1 and api_name = 'settle_invoice'`, [cell.org]);
    const change = { outcome: 'intent', intent: { objectType: 'invoice', operation: 'update', set: [{ property: 'status', value: 'paid' }], filters: [{ property: 'status', op: 'eq', value: 'open' }] } };
    modelReplies.push(change);
    const other = await askWith('Mark the open invoices as paid', agent(['answer', 'propose_action'], [uuidv7()]));
    assert.equal(other.outcome === 'refusal' && other.refusal.code, 'compile.ai_agent_tool', 'none of its Action types makes the change');
    modelReplies.push(change);
    const its = await askWith('Mark the open invoices as paid', agent(['answer', 'propose_action'], [settle.id])) as unknown as Intent;
    assert.deepEqual([its.outcome, its.intent.candidates.map((c) => c.actionTypeId), its.intent.genericEdit], ['intent', [settle.id], false]);
  });
});

describe('starting a scenario from Ask (spec 36.4, 39.4)', () => {
  test('the failure the question states, compiled and saved as the asker\'s failure scenario on the object named; charged once as a compile', async () => {
    await cell.start(simulationService, 'simulation', 'test_app');
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    const objectId = uuidv7();
    const start = (question: string) => client.call(askQuestion, {
      params: { threadId: thread.id }, body: { question, tool: 'start_scenario', subject: { kind: 'object', objectTypeId: type('invoice').id, objectId } },
    }, keyed(root));
    modelReplies.push({ outcome: 'failure', failure: { form: 'unavailable_for_period', period: { value: 2, unit: 'days' }, asWritten: 'held for two days' } });
    const out = await start('What if this invoice is held for two days?');
    assert.deepEqual([out.turn.outcome, out.turn.tool], ['answer', 'start_scenario'], JSON.stringify([out.turn.refusalReason, out.turn.narrowing]));
    const { rows } = await cell.migrate.query('select name, kind, owner_membership_id, stated_failure from simulation.scenarios where id = $1', [out.turn.scenarioId]);
    assert.deepEqual([rows[0].name, rows[0].kind, rows[0].owner_membership_id], ['held for two days', 'failure', root.membershipId]);
    assert.deepEqual([rows[0].stated_failure.form, rows[0].stated_failure.objectIds, rows[0].stated_failure.period], ['unavailable_for_period', [objectId], { value: 2, unit: 'days' }]);
    const { rows: started } = await cell.migrate.query(
      `select payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' = 'ask_scenario_started'`, [cell.org]);
    assert.deepEqual([started.at(-1).detail.scenario_id, started.at(-1).detail.form], [out.turn.scenarioId, 'unavailable_for_period']);

    modelReplies.push({ outcome: 'failure', failure: { form: 'delayed', asWritten: 'late' } });
    const invalid = await start('What if it is late?');
    assert.deepEqual([invalid.turn.outcome, invalid.turn.scenarioId], ['refusal', null], 'a delay states how long');
  });
});

describe('an Ask answer continued as an analysis (spec 37.8)', () => {
  test('its plan made steps, its values carried under the analysis and its period kept as the asker wrote it; another member may not continue it', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push(invoicePlanReply());
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    assert.equal(asked.turn.outcome, 'answer', JSON.stringify([asked.turn.refusalReason, asked.turn.narrowing]));
    const made = await client.call(createAnalysisFromTurn, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(root));
    assert.equal(made.outcome, 'analysis', JSON.stringify(made).slice(0, 400));
    if (made.outcome !== 'analysis') return;
    const first = made.steps[0]!.step as { operation: string; filters: unknown[]; period?: { asWritten: string; expression: { kind: string } } };
    assert.deepEqual([made.steps.length, first.operation, first.filters.length, first.period?.asWritten, first.period?.expression.kind], [1, 'filter', 1, 'this year', 'between']);
    const values = await client.call(readAnalysis, { params: { manifestId: made.manifestId }, query: { analysisId: made.analysisId } }, cell.as(root));
    assert.ok(values.parameters !== null && Object.values(values.parameters).includes('open'), 'the answer\'s values, for its asker');
    const ran = await client.call(runWorkspaceAnalysis, { params: { manifestId: made.manifestId }, body: { analysisId: made.analysisId } }, cell.as(root));
    const step = ran.steps[0]!;
    assert.equal(step.outcome, 'result');
    assert.equal(step.outcome === 'result' && step.results[0]!.total, 2, 'i1 and i3: open, and issued this year');
    await assert.rejects(client.call(createAnalysisFromTurn, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(viewer)),
      { code: 'workspace.turn_not_found' }, 'never another member\'s answer, nor their values');
  });
});

describe('the fast model first, the strongest where it matters (D399)', () => {
  test('a total over values read from text is planned by the strongest model; a question over properties stays with the fast one', async () => {
    const client = cell.client('gateway');
    const naive = { outcome: 'plan', plan: {
      extract: [{ name: 'amount_paid', label: 'Amount paid', type: 'decimal', from: ['status'], find: 'the amount paid' }],
      nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'sum', node: 0, property: 'amount_paid', as: 'paid' }] },
    } };
    const once = { outcome: 'plan', plan: {
      extract: [{ name: 'amount_paid', label: 'Amount paid', type: 'decimal', from: ['status'], find: 'the amount paid' },
        { name: 'reference', label: 'Reference', type: 'string', from: ['status'], find: 'the invoice reference' }],
      nodes: [{ objectType: 'invoice' }], once: ['reference'], aggregate: { measures: [{ fn: 'sum', node: 0, property: 'amount_paid', as: 'paid' }] },
    } };
    modelReplies.length = 0;
    modelReplies.push(naive, once);
    const before = modelRequests.length;
    const out = await client.call(compileQuestion, { body: { question: 'How much has been paid on the invoices?', priorPlanIds: [], execute: false } }, keyed(root));
    assert.equal(out.outcome, 'plan', JSON.stringify(out).slice(0, 300));
    const asked = modelRequests.slice(before).map((r) => r.body.model);
    assert.deepEqual(asked, ['open-weights-test', 'open-weights-strong'], 'the fast model, then the strongest');
    const plan = out.outcome === 'plan' ? out.plan : undefined;
    assert.equal(plan?.distinct.length, 1, 'the strongest model\'s plan: each reference counted once');

    // Over the type's own properties, the fast model's plan stands.
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'sum', node: 0, property: 'total', as: 'total' }] } } });
    const fast = modelRequests.length;
    const plain = await client.call(compileQuestion, { body: { question: 'What is the invoices\' total?', priorPlanIds: [], execute: false } }, keyed(root));
    assert.equal(plain.outcome, 'plan');
    assert.deepEqual(modelRequests.slice(fast).map((r) => r.body.model), ['open-weights-test']);
  });

  test('effort, as the person sets it: low keeps to the fast model; high asks the strongest first', async () => {
    const client = cell.client('gateway');
    const naive = { outcome: 'plan', plan: {
      extract: [{ name: 'amount_paid', label: 'Amount paid', type: 'decimal', from: ['status'], find: 'the amount paid' }],
      nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'sum', node: 0, property: 'amount_paid', as: 'paid' }] },
    } };
    modelReplies.length = 0;
    modelReplies.push(naive);
    const low = modelRequests.length;
    const quick = await client.call(compileQuestion, { body: { question: 'How much has been paid on the invoices?', priorPlanIds: [], execute: false, effort: 'low' } }, keyed(root));
    assert.equal(quick.outcome, 'plan', JSON.stringify(quick).slice(0, 300));
    assert.deepEqual(modelRequests.slice(low).map((r) => r.body.model), ['open-weights-test'], 'low: the fast model only, its plan stands');

    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'sum', node: 0, property: 'total', as: 'total' }] } } });
    const high = modelRequests.length;
    const thorough = await client.call(compileQuestion, { body: { question: 'What is the invoices\' total?', priorPlanIds: [], execute: false, effort: 'high' } }, keyed(root));
    assert.equal(thorough.outcome, 'plan');
    assert.deepEqual(modelRequests.slice(high).map((r) => r.body.model), ['open-weights-strong'], 'high: the strongest first');
    assert.equal(modelRequests.at(-1)!.body.effort, undefined, 'a route that takes no effort is sent none');
  });
});

describe('an answer that read values from text drafted as a kept table (D385)', () => {
  test('the type it read, every property it read, the AI step again, a reference and a currency added for an amount, its filters said not carried', async () => {
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push({
      outcome: 'plan',
      plan: {
        extract: [{ name: 'amount_paid', label: 'Amount paid', type: 'decimal', from: ['status'], find: 'the amount paid' }],
        nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'open' }] }],
        select: [{ node: 0, property: 'invoice_id' }, { node: 0, property: 'amount_paid' }],
      },
    });
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'How much was paid on open invoices?' } }, keyed(root));
    assert.equal(asked.turn.outcome, 'answer', JSON.stringify([asked.turn.refusalReason, asked.turn.narrowing]));
    const draft = await client.call(draftTurnTable, { params: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(root));
    const input = draft.document.inputs[0]!;
    assert.equal(input.objectTypeId, type('invoice').id);
    assert.ok(input.propertyIds.includes(prop('invoice', 'status')) && input.propertyIds.includes(prop('invoice', 'invoice_id')), 'what it read');
    assert.deepEqual(draft.document.steps, [
      {
        op: 'extract', from: ['status'], fields: [
          { as: 'amount_paid', type: 'decimal', find: 'the amount paid' },
          { as: 'reference', type: 'string', find: 'the order, invoice, booking or receipt number this is about, exactly as written' },
          { as: 'currency', type: 'string', find: 'the currency of the amount, as its three-letter code (GBP, EUR, USD)' },
        ],
      },
      { op: 'dedupe', by: ['reference'], keepEmpty: true },
    ]);
    assert.equal(draft.identifier, 'reference');
    assert.deepEqual(draft.added.map((a) => a.column), ['reference', 'currency']);
    assert.equal(draft.notCarried.length, 1, 'the status filter: the table keeps every invoice');
    await assert.rejects(client.call(draftTurnTable, { params: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(viewer)), 'never another member\'s answer');
  });
});

describe('the evidence at once (D401)', () => {
  test('an answer\'s figure in its currency, the records behind it listed with the answer\'s own values, for its asker alone', async () => {
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push({
      outcome: 'plan',
      plan: { nodes: [{ objectType: 'charge', filters: [{ property: 'state', op: 'eq', value: 'paid' }] }], aggregate: { measures: [{ fn: 'sum', node: 0, property: 'amount', as: 'spent' }] } },
    });
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'How much have the paid charges come to?' } }, keyed(root));
    assert.equal(asked.turn.outcome, 'answer', JSON.stringify([asked.turn.refusalReason, asked.turn.narrowing]));
    const figure = await client.call(readResult, { params: { queryId: asked.turn.resultRef! } }, cell.as(root));
    assert.deepEqual([figure.page.groups[0]!.measures['spent'], figure.page.groups[0]!.currencies?.['spent']], [355, { code: 'GBP', mixed: [] }]);
    const behind = await client.call(listTurnBehind, { params: { threadId: thread.id, sequence: asked.turn.sequence }, body: {} }, cell.as(root));
    assert.equal(behind.refusal, null, JSON.stringify(behind.refusal));
    const records = await client.call(readResult, { params: { queryId: behind.resultRef! } }, cell.as(root));
    assert.deepEqual(records.page.objects.map((o) => [o.values['charge_id'], o.values['amount']]), [['i5', 200], ['i2', 80], ['i6', 75]], 'the three paid, the largest first');
    await assert.rejects(client.call(listTurnBehind, { params: { threadId: thread.id, sequence: asked.turn.sequence }, body: {} }, cell.as(viewer)), 'never another member\'s answer');
  });
});

describe('Ask converses (D386)', () => {
  test('"hi" answered in words by the model, charged as a compile, nothing read; the conversation goes to the model with the next question', async () => {
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push({ outcome: 'reply', text: 'Hello! You can ask me about your invoices and suppliers.' });
    const hi = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'hi' } }, keyed(root));
    assert.deepEqual([hi.turn.outcome, hi.turn.reply, hi.turn.resultRef], ['reply', 'Hello! You can ask me about your invoices and suppliers.', null],
      JSON.stringify([hi.turn.refusalReason, hi.turn.narrowing]));
    assert.ok(hi.turn.tokensCharged > 0, 'charged as a compile');
    const first = modelRequests.at(-1)!.body;
    assert.match(JSON.stringify(first), /Silo's AI assistant/, 'told it may reply');
    modelReplies.push(invoicePlanReply());
    const next = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    assert.equal(next.turn.outcome, 'answer');
    const sent = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(sent.includes('Conversation so far') && sent.includes('Person: hi') && sent.includes('Silo: Hello! You can ask me about your invoices'), 'what was said');
  });
});

describe('checks of Ask (D396)', () => {
  test('an answer kept as a check; a run compiles it again and compile compares the plans, values included', async () => {
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push(invoicePlanReply());
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    assert.equal(asked.turn.outcome, 'answer');
    const kept = await client.call(keepAskCheck, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(root));
    assert.equal(kept.question, 'Open invoices this year');
    await assert.rejects(client.call(keepAskCheck, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(root)), { code: 'ask.check_exists' });
    await assert.rejects(client.call(keepAskCheck, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(viewer)), { code: 'ask.thread_not_found' }, 'another\'s thread');

    // A run starts at once and compiles each question after the request; its results are read as they arrive.
    const finished = async (started: { id: string; state: string }) => {
      assert.equal(started.state, 'running');
      for (let i = 0; i < 200; i++) {
        const run = (await client.call(listAskChecks, {}, cell.as(root))).runs.find((r) => r.id === started.id)!;
        if (run.state !== 'running') return run;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('the run did not finish');
    };
    // The same plan again: same.
    modelReplies.push(invoicePlanReply());
    const same = await finished(await client.call(runAskChecks, {}, keyed(root)));
    assert.deepEqual([same.state, same.total, same.same, same.results[0]!.outcome], ['finished', 1, 1, 'same'], JSON.stringify(same.results));
    assert.ok(same.tokensCharged > 0, 'each question charged as a question');
    // Background work (4 Dec 2026): the run is a job of its asker's, never work left running in one process.
    const { rows: [checkJob] } = await cell.migrate.query(`select status, requested_by from platform.background_jobs where kind = 'ask_checks' and subject ->> 'runId' = $1`, [same.id]);
    assert.deepEqual(checkJob, { status: 'succeeded', requested_by: root.membershipId });
    // A different value: the plans differ in their filters, by name only.
    const paid = invoicePlanReply();
    paid.plan.nodes[0]!.filters[0]!.value = 'paid';
    modelReplies.push(paid);
    const changed = await finished(await client.call(runAskChecks, {}, keyed(root)));
    assert.deepEqual([changed.same, changed.results[0]!.outcome, changed.results[0]!.differences], [0, 'different', ['nodes']]);
    assert.ok(!JSON.stringify(changed).includes('paid'), 'never a value');
    // Refused now.
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' }, { outcome: 'unanswerable', reason: 'outside_vocabulary' });
    const refused = await finished(await client.call(runAskChecks, {}, keyed(root)));
    assert.equal(refused.results[0]!.outcome, 'refused');
    const listed = await client.call(listAskChecks, {}, cell.as(root));
    assert.deepEqual([listed.checks.length, listed.runs.map((r) => r.same)], [1, [0, 0, 1]]);
    await client.call(removeAskCheck, { params: { checkId: kept.id } }, cell.as(root));
    await assert.rejects(client.call(runAskChecks, {}, keyed(root)), { code: 'ask.no_checks' });
  });
});

describe('what Ask makes (D418)', () => {
  test('ENG-827: a question the model wrote up as a document is sent back once and answered as the question it is', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.length = 0;
    modelReplies.push(
      { outcome: 'document', title: 'Open invoices', parts: [
        { heading: 'Open invoices', question: 'Which invoices are open this year?' }, { heading: 'Totals', question: 'What is the total of open invoices?' },
      ] },
      invoicePlanReply(),
    );
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Which invoices are open this year, and what are they worth?' } }, keyed(root));
    modelReplies.length = 0;
    assert.equal(asked.turn.outcome, 'answer', 'a question, answered as one');
    const { turns } = await client.call(getThread, { params: { threadId: thread.id } }, cell.as(root));
    assert.equal(turns.length, 1, 'no parts asked');
  });

  test('ENG-827: a document asked for is written from its parts, each asked and answered as a question of its own; a part not answered says so', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.length = 0;
    modelReplies.push(
      { outcome: 'document', title: 'Invoices brief for the new manager', parts: [
        { heading: 'Open invoices', question: 'Which invoices are open this year?' },
        { heading: 'Weather at the depot', question: 'What was the weather at the depot?' },
      ] },
      invoicePlanReply(),
      { outcome: 'unanswerable', reason: 'outside_vocabulary' },
    );
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Write a brief for the new manager: open invoices and the weather at the depot' } }, keyed(root));
    modelReplies.length = 0;
    assert.equal(asked.turn.outcome, 'reply', JSON.stringify(asked.turn).slice(0, 400));
    assert.match(asked.turn.reply ?? '', /^Wrote "Invoices brief for the new manager" beside the conversation from 2 questions, each asked and answered from your records above: Open invoices; Weather at the depot\. One part could not be answered/);
    assert.ok(asked.turn.made !== null, 'the document is made at the turn that asked for it');
    const { turns } = await client.call(getThread, { params: { threadId: thread.id } }, cell.as(root));
    assert.deepEqual(turns.map((t) => [t.sequence, t.outcome]), [[1, 'answer'], [2, 'refusal'], [3, 'reply']], 'each part a turn of its own, asked first; then what was written');
    assert.equal(turns[0]!.question, 'Which invoices are open this year?');
    const { artifacts } = await client.call(listAskArtifacts, { params: { threadId: thread.id } }, cell.as(root));
    assert.deepEqual(artifacts.map((a) => a.id), [asked.turn.made!.artifactId], 'the document alone beside the conversation: its parts are in it');
    const doc = await client.call(readAskArtifact, { params: { artifactId: asked.turn.made!.artifactId } }, cell.as(root));
    assert.equal(doc.title, 'Invoices brief for the new manager');
    const shown = doc.blocks.map((b) => (b.kind === 'answer' ? `answer ${b.sequence}` : `${b.style}: ${b.text}`));
    assert.deepEqual(shown.slice(0, 3), ['heading: Open invoices', 'answer 1', 'heading: Weather at the depot']);
    assert.match(shown[3]!, /^paragraph: Silo could not answer this part from your records/, 'said, never filled in');
    assert.equal(shown.length, 4);
  });

  test('an answer opens as a thing of its own: versions, undo and redo, its words sealed, kept as a live report', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push(invoicePlanReply());
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    assert.equal(asked.turn.outcome, 'answer');
    const { artifacts } = await client.call(listAskArtifacts, { params: { threadId: thread.id } }, cell.as(root));
    assert.deepEqual(artifacts.map((a) => [a.madeAtSequence, a.title, a.version, a.answers, a.texts]), [[asked.turn.sequence, 'Invoices by issued on', 1, 1, 0]]);
    const made = await client.call(readAskArtifact, { params: { artifactId: artifacts[0]!.id } }, cell.as(root));
    assert.deepEqual(made.blocks, [{ id: `answer-${asked.turn.sequence}`, kind: 'answer', sequence: asked.turn.sequence, manifestId: asked.turn.manifestId, archetype: null, representation: null, columns: null, sort: null, resultRef: asked.turn.resultRef }]);
    assert.deepEqual([made.versions.map((v) => [v.version, v.madeBy, v.change]), made.undo, made.redo], [[[1, 'ask', 'made']], null, null]);
    // Asking for it again (a turn answered before D418 has none until opened): the same one.
    assert.equal((await client.call(makeAskArtifact, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(root))).id, made.id);
    // Private to its owner, as the thread.
    await assert.rejects(client.call(readAskArtifact, { params: { artifactId: made.id } }, cell.as(viewer)), { code: 'ask.artifact_not_found' });
    await assert.rejects(client.call(listAskArtifacts, { params: { threadId: thread.id } }, cell.as(viewer)), { code: 'ask.thread_not_found' });

    // An edit: a heading and a paragraph added, the answer shown as its table. A new version, made from the first.
    const answer = made.blocks[0]!;
    const outline = (representation: 'prose' | 'view' | 'data' | null, extra: { id: string; kind: 'text'; style: 'heading' | 'paragraph' }[]) => ({
      schemaVersion: '1' as const, blocks: [...extra, { id: answer.id, kind: 'answer' as const, sequence: asked.turn.sequence, manifestId: asked.turn.manifestId!, archetype: null, representation }],
    });
    const words = { title: 'Open invoices for the board', blocks: { h: 'What is still open', p: 'Every invoice still open this year, oldest first.' } };
    const edited = await client.call(editAskArtifact, { params: { artifactId: made.id }, body: {
      from: 1, change: 'added', outline: outline('data', [{ id: 'h', kind: 'text', style: 'heading' }, { id: 'p', kind: 'text', style: 'paragraph' }]), texts: words,
    } }, cell.as(root));
    assert.deepEqual([edited.version, edited.title, edited.undo, edited.redo, edited.blocks.map((b) => (b.kind === 'text' ? b.text : b.representation))],
      [2, 'Open invoices for the board', 1, null, ['What is still open', 'Every invoice still open this year, oldest first.', 'data']]);
    // Its words are sealed: never in the row as written.
    const rows = await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(`select texts, outline::text as outline from workspace.ask_artifact_versions where artifact_id = $1 order by version`, [made.id]));
    assert.equal(rows.rows.length, 2);
    for (const r of rows.rows) {
      assert.ok(Buffer.isBuffer(r.texts) && !r.texts.toString('utf8').includes('board') && !r.texts.toString('utf8').includes('Invoices by'), 'sealed');
      assert.ok(!String(r.outline).includes('still open'), 'the outline holds references only');
    }
    // Refused: an edit from a version no longer shown; words for a block it does not have; another plan.
    await assert.rejects(client.call(editAskArtifact, { params: { artifactId: made.id }, body: { from: 1, change: 'renamed', outline: outline(null, []), texts: { title: 'x', blocks: {} } } }, cell.as(root)), { code: 'ask.artifact_moved' });
    await assert.rejects(client.call(editAskArtifact, { params: { artifactId: made.id }, body: { from: 2, change: 'words', outline: outline(null, []), texts: { title: 'x', blocks: { p: 'stray' } } } }, cell.as(root)), { code: 'ask.artifact_texts_mismatch' });
    await assert.rejects(client.call(editAskArtifact, { params: { artifactId: made.id }, body: {
      from: 2, change: 'added', outline: { schemaVersion: '1', blocks: [{ id: 'x', kind: 'answer', sequence: asked.turn.sequence, manifestId: uuidv7(), archetype: null, representation: null }] }, texts: { title: 'x', blocks: {} },
    } }, cell.as(root)), { code: 'ask.artifact_answer_unknown' });

    // Undo shows the first again; nothing is lost: redo brings the edit back.
    const undone = await client.call(showAskArtifactVersion, { params: { artifactId: made.id }, body: { version: edited.undo!, lockVersion: edited.lockVersion } }, cell.as(root));
    assert.deepEqual([undone.version, undone.lastVersion, undone.title, undone.undo, undone.redo, undone.blocks.length], [1, 2, 'Invoices by issued on', null, 2, 1]);
    await assert.rejects(client.call(showAskArtifactVersion, { params: { artifactId: made.id }, body: { version: 2, lockVersion: edited.lockVersion } }, cell.as(root)), { code: 'ask.artifact_moved' });
    // An edit from the first: a third version, made from the first; redo from the first now goes to it.
    const branched = await client.call(editAskArtifact, { params: { artifactId: made.id }, body: { from: 1, change: 'shown_as', outline: { schemaVersion: '1', blocks: [{ id: answer.id, kind: 'answer', sequence: asked.turn.sequence, manifestId: asked.turn.manifestId!, archetype: 'table', representation: null }] }, texts: { title: 'Open invoices', blocks: {} } } }, cell.as(root));
    assert.deepEqual([branched.version, branched.undo, branched.versions.map((v) => v.parentVersion)], [3, 1, [null, 1, 1]]);
    const back = await client.call(showAskArtifactVersion, { params: { artifactId: made.id }, body: { version: 1, lockVersion: branched.lockVersion } }, cell.as(root));
    assert.equal(back.redo, 3);
    const shown = await client.call(showAskArtifactVersion, { params: { artifactId: made.id }, body: { version: 2, lockVersion: back.lockVersion } }, cell.as(root));

    // Kept: a report whose answer is live, run with a copy of the turn's values for whoever opens it.
    const kept = await client.call(keepAskArtifact, { params: { artifactId: made.id }, body: {} }, keyed(root));
    assert.equal(kept.artifact.keptReportId, kept.kept.id);
    const report = await client.call(getReport, { params: { reportId: kept.kept.id } }, cell.as(root));
    assert.equal(report.name, 'Open invoices for the board');
    assert.deepEqual(report.document.blocks.map((b) => b.kind), ['heading', 'heading', 'text', 'answer']);
    const block = report.document.blocks[3]!;
    assert.ok(block.kind === 'answer' && block.planId === asked.turn.manifestId && block.bindingId !== asked.turn.id && block.representation === 'data');
    const read = await client.call(readReportBlocks, { params: { reportId: kept.kept.id } }, cell.as(root));
    const live = read.blocks.find((b) => b.id === block.id)!;
    assert.ok(live.refused === null && live.resultRef !== null && live.rows.length > 0, JSON.stringify(live.refused));
    // A person may move, re-show or remove an answer in Studio, never add one.
    await assert.rejects(client.call(saveReport, { params: { reportId: kept.kept.id }, body: {
      document: { ...report.document, blocks: [...report.document.blocks, { ...block, id: 'other', planId: uuidv7() }] }, lockVersion: report.lockVersion,
    } }, cell.as(root)), { code: 'workspace.report_answer_unknown' });
    // A copy holds a binding of its own, and reads.
    const copied = await client.call(copyReport, { params: { reportId: kept.kept.id }, body: { name: 'Copy' } }, keyed(root));
    const copiedBlock = copied.document.blocks.find((b) => b.kind === 'answer')!;
    assert.ok(copiedBlock.kind === 'answer' && block.kind === 'answer' && copiedBlock.bindingId !== block.bindingId);
    assert.equal((await client.call(readReportBlocks, { params: { reportId: copied.id } }, cell.as(root))).blocks.find((b) => b.id === copiedBlock.id)!.refused, null);

    // Kept again after an edit: the same report, brought up to date.
    const renamed = await client.call(editAskArtifact, { params: { artifactId: made.id }, body: { from: shown.version, change: 'renamed', outline: outline('data', [{ id: 'h', kind: 'text', style: 'heading' }, { id: 'p', kind: 'text', style: 'paragraph' }]), texts: { ...words, title: 'Open invoices, December' } } }, cell.as(root));
    const again = await client.call(keepAskArtifact, { params: { artifactId: renamed.id }, body: {} }, keyed(root));
    assert.equal(again.kept.id, kept.kept.id);
    const updated = await client.call(getReport, { params: { reportId: kept.kept.id } }, cell.as(root));
    assert.equal(updated.name, 'Open invoices, December');
    // Edited in Studio since: never overwritten; kept as a new report when asked.
    await client.call(saveReport, { params: { reportId: kept.kept.id }, body: { document: updated.document, name: 'Mine now', lockVersion: updated.lockVersion } }, cell.as(root));
    await assert.rejects(client.call(keepAskArtifact, { params: { artifactId: made.id }, body: {} }, keyed(root)), { code: 'ask.artifact_kept_changed' });
    const fresh = await client.call(keepAskArtifact, { params: { artifactId: made.id }, body: { asNew: true } }, keyed(root));
    assert.notEqual(fresh.kept.id, kept.kept.id);
    assert.equal((await client.call(getReport, { params: { reportId: kept.kept.id } }, cell.as(root))).name, 'Mine now');
  });
});

describe('what Ask makes, changed by asking (D419)', () => {
  test('with it open, a question changes it: shown, worded and asked differently, each a version made by Ask; never a figure in the AI\'s words', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push(invoicePlanReply());
    const first = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    assert.deepEqual(first.turn.made && [first.turn.made.version, first.turn.made.change], [1, 'made']);
    const artifactId = first.turn.made!.artifactId;
    const block = `answer-${first.turn.sequence}`;
    const asking = (question: string) => client.call(askQuestion, { params: { threadId: thread.id }, body: { question, artifactId } }, keyed(root));

    // How it is shown and composed: an edit, nothing read; the model was told what is open by its blocks and plans.
    modelReplies.push({ outcome: 'edit', ops: [
      { op: 'show', block, as: 'chart' },
      { op: 'add', style: 'heading', text: 'Open invoices' },
      { op: 'add', style: 'paragraph', text: 'Every invoice still open this year: {{' + block + '}}' },
    ] });
    const edited = await asking('Make it a chart and write it up for the board');
    assert.deepEqual([edited.turn.outcome, edited.turn.reply, edited.turn.resultRef], ['edit', 'Shown as a chart; a heading added; a paragraph added.', null], JSON.stringify(edited.turn));
    assert.deepEqual(edited.turn.made, { artifactId, version: 2, change: 'asked' });
    assert.ok(edited.turn.tokensCharged > 0, 'charged as a compile');
    const told = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(told.includes('Open beside the conversation') && told.includes(`${block}: an answer, from this plan`), 'told what is open');
    const shown = await client.call(readAskArtifact, { params: { artifactId } }, cell.as(root));
    assert.deepEqual(shown.blocks.map((b) => (b.kind === 'answer' ? b.representation : b.text)), ['view', 'Open invoices', `Every invoice still open this year: {{${block}}}`]);
    assert.deepEqual(shown.versions.map((v) => [v.version, v.madeBy, v.change, v.sequence]), [[1, 'ask', 'made', first.turn.sequence], [2, 'ask', 'asked', edited.turn.sequence]]);

    // A figure in the AI's own words is sent back, and refused when it comes back with one again: nothing changes.
    modelReplies.push(
      { outcome: 'edit', ops: [{ op: 'add', style: 'paragraph', text: 'There are 12 open invoices.' }] },
      { outcome: 'edit', ops: [{ op: 'add', style: 'paragraph', text: 'About 12 of them.' }] },
    );
    const figured = await asking('Say how many there are');
    assert.equal(figured.turn.outcome, 'refusal');
    assert.ok(JSON.stringify(modelRequests.at(-1)!.body).includes('writes a figure'), 'told why, once');
    assert.equal((await client.call(readAskArtifact, { params: { artifactId } }, cell.as(root))).version, 2);

    // One of its answers asked differently: a plan replacing it, answered as a turn, the words kept around it.
    const paid = invoicePlanReply();
    paid.plan.nodes[0]!.filters[0]!.value = 'paid';
    modelReplies.push({ ...paid, replaces: block });
    const changed = await asking('Only the paid ones');
    assert.equal(changed.turn.outcome, 'answer');
    assert.deepEqual(changed.turn.made, { artifactId, version: 3, change: 'asked' });
    const now = await client.call(readAskArtifact, { params: { artifactId } }, cell.as(root));
    const answer = now.blocks.find((b) => b.kind === 'answer')!;
    assert.ok(answer.kind === 'answer' && answer.sequence === changed.turn.sequence && answer.manifestId === changed.turn.manifestId && answer.representation === 'view');
    assert.equal(now.blocks.filter((b) => b.kind === 'text').length, 2, 'its words kept');
    assert.equal((await client.call(listAskArtifacts, { params: { threadId: thread.id } }, cell.as(root))).artifacts.length, 1, 'changed, not made anew');
    // Undo goes back to what it was before it was asked.
    assert.equal(now.undo, 2);

    // Something new, with it open: a new thing, first shown as a chart where the question asks for one.
    modelReplies.push(invoicePlanReply());
    const fresh = await asking('Chart the open invoices this year');
    assert.equal(fresh.turn.made?.change, 'made');
    assert.notEqual(fresh.turn.made?.artifactId, artifactId);
    const made = await client.call(readAskArtifact, { params: { artifactId: fresh.turn.made!.artifactId } }, cell.as(root));
    assert.equal(made.blocks[0]!.kind === 'answer' && made.blocks[0]!.representation, 'view');
    // Another's artifact is never open to them.
    const theirs = await client.call(createThread, { body: {} }, keyed(viewer));
    await assert.rejects(client.call(askQuestion, { params: { threadId: theirs.id }, body: { question: 'Make it a chart', artifactId } }, keyed(viewer)), { code: 'ask.artifact_not_found' });
  });
});

describe('what Ask makes, kept as a workbook; its table\'s columns and order kept (D420)', () => {
  test('a table\'s columns and sort are a version; kept as a workbook, its answer is a live range to calculate over', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push(invoicePlanReply());
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    const artifactId = asked.turn.made!.artifactId;
    const answer = { id: `answer-${asked.turn.sequence}`, kind: 'answer' as const, sequence: asked.turn.sequence, manifestId: asked.turn.manifestId!, archetype: null, representation: 'data' as const };
    // Its columns chosen and its sort: names only, a version each.
    const chosen = await client.call(editAskArtifact, { params: { artifactId }, body: {
      from: 1, change: 'columns', outline: { schemaVersion: '1', blocks: [{ ...answer, columns: ['invoice_id'], sort: null }] }, texts: { title: 'Open invoices', blocks: {} },
    } }, cell.as(root));
    const sorted = await client.call(editAskArtifact, { params: { artifactId }, body: {
      from: chosen.version, change: 'sorted', outline: { schemaVersion: '1', blocks: [
        { ...answer, columns: ['invoice_id'], sort: { column: 'invoice_id', direction: 'desc' } },
        { id: 'paragraph-1', kind: 'text', style: 'paragraph' },
      ] }, texts: { title: 'Open invoices', blocks: { 'paragraph-1': 'Newest first: {{' + answer.id + '}}' } },
    } }, cell.as(root));
    const shown = sorted.blocks[0]!;
    assert.ok(shown.kind === 'answer' && shown.columns?.[0] === 'invoice_id' && shown.sort?.direction === 'desc');
    assert.deepEqual(sorted.versions.map((v) => v.change), ['made', 'columns', 'sorted']);

    // Kept as a workbook: its title and words as cells, its answer a range read live for whoever opens it.
    const kept = await client.call(keepAskArtifact, { params: { artifactId }, body: { as: 'workbook' } }, keyed(root));
    assert.deepEqual([kept.kept.kind, kept.artifact.keptWorkbookId, kept.artifact.keptReportId], ['workbook', kept.kept.id, null]);
    const workbook = await client.call(getWorkbook, { params: { workbookId: kept.kept.id } }, cell.as(root));
    const range = workbook.document.answerRanges[0]!;
    assert.deepEqual([workbook.document.answerRanges.length, range.anchor, range.planId, range.bindingId === asked.turn.id], [1, 'A3', asked.turn.manifestId, false]);
    assert.equal(workbook.document.sheets[0]!.cells['A1'], 'Open invoices');
    assert.equal(workbook.document.sheets[0]!.cells[`A${3 + range.limit + 2}`], 'Newest first: (the answer above)', 'a reference a cell cannot draw points to its answer');
    const read = await client.call(readWorkbookRanges, { params: { workbookId: kept.kept.id } }, cell.as(root));
    const live = read.ranges.find((r) => r.id === range.id)!;
    assert.ok(live.refused === null && live.rows.length > 0 && live.rows.length <= range.limit && live.header.length === range.columns, JSON.stringify(live).slice(0, 300));
    // In Studio an answer is moved or removed, never added; a copy holds a binding of its own.
    await assert.rejects(client.call(saveWorkbook, { params: { workbookId: kept.kept.id }, body: {
      document: { ...workbook.document, answerRanges: [...workbook.document.answerRanges, { ...range, id: 'other', anchor: 'H1', bindingId: uuidv7() }] }, lockVersion: workbook.lockVersion,
    } }, cell.as(root)), { code: 'workspace.workbook_answer_unknown' });
    const copied = await client.call(copyWorkbook, { params: { workbookId: kept.kept.id }, body: { name: 'Copy' } }, keyed(root));
    assert.notEqual(copied.document.answerRanges[0]!.bindingId, range.bindingId);
    assert.equal((await client.call(readWorkbookRanges, { params: { workbookId: copied.id } }, cell.as(root))).ranges[0]!.refused, null);
    // Kept again: the same workbook, brought up to date.
    const again = await client.call(keepAskArtifact, { params: { artifactId }, body: { as: 'workbook' } }, keyed(root));
    assert.equal(again.kept.id, kept.kept.id);
  });
});

describe('what Ask makes, kept as a notebook and played as a kept video (D421, D422)', () => {
  test('kept as a notebook its answer is a question cell of its own; a replay kept in Files carries what it read', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    modelReplies.push(invoicePlanReply());
    const asked = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'Open invoices this year' } }, keyed(root));
    const artifactId = asked.turn.made!.artifactId;
    const block = `answer-${asked.turn.sequence}`;

    const kept = await client.call(keepAskArtifact, { params: { artifactId }, body: { as: 'notebook' } }, keyed(root));
    assert.deepEqual([kept.kept.kind, kept.artifact.keptNotebookId], ['notebook', kept.kept.id]);
    const notebook = await client.call(getNotebook, { params: { notebookId: kept.kept.id } }, cell.as(root));
    const question = notebook.document.cells.find((c) => c.kind === 'question')!;
    assert.ok(question.kind === 'question' && question.planId === asked.turn.manifestId && question.bindingId !== asked.turn.id && question.name === 'answer_1');
    assert.deepEqual(notebook.document.cells.map((c) => c.kind), ['text', 'question']);
    const ran = await client.call(runNotebook, { params: { notebookId: kept.kept.id }, body: {} }, cell.as(root));
    const out = ran.outputs.find((o) => o.cellId === question.id)!;
    assert.ok(out.refused === null && out.output?.kind === 'table' && out.output.rows.length > 0, JSON.stringify(out).slice(0, 200));

    // A replay: the markings it must print, then kept as a video in Files, an export of what Ask made.
    const { markings } = await client.call(readAskReplayMarkings, { params: { artifactId }, body: { blockId: block } }, cell.as(root));
    const video = Buffer.from('1a45dfa3 a test video'.repeat(10)).toString('base64');
    const { file } = await client.call(keepAskReplay, { params: { artifactId }, body: { blockId: block, content: video, printedMarkingIds: markings.map((m) => m.id) } }, keyed(root));
    assert.equal(file.name, 'Invoices by issued on, replay.webm');
    assert.equal(file.kind, 'export');
    // Printed with markings other than those of what it read: refused, record it again.
    await assert.rejects(client.call(keepAskReplay, { params: { artifactId }, body: { blockId: block, content: video, printedMarkingIds: [uuidv7()] } }, keyed(root)), { code: 'files.markings_changed' });
    await assert.rejects(client.call(readAskReplayMarkings, { params: { artifactId }, body: { blockId: 'paragraph-9' } }, cell.as(root)), { code: 'ask.artifact_block_not_found' });
    await assert.rejects(client.call(readAskReplayMarkings, { params: { artifactId }, body: { blockId: block } }, cell.as(viewer)), { code: 'ask.artifact_not_found' });
  });
});

describe('an AI agent\'s Action types (D393)', () => {
  test('saved only with Action types its owner may see', async () => {
    const client = cell.client('gateway');
    const { rows: [settle] } = await cell.migrate.query(`select id from action.action_types where organisation_id = $1 and api_name = 'settle_invoice'`, [cell.org]);
    const body = { name: 'Settler', tools: ['answer', 'propose_action'] as ('answer' | 'propose_action')[] };
    await assert.rejects(client.call(createAiAgent, { body: { ...body, actionTypeIds: [uuidv7()] } }, keyed(root)), { code: 'workspace.ai_agent_action_type_unknown' });
    const made = await client.call(createAiAgent, { body: { ...body, actionTypeIds: [settle.id] } }, keyed(root));
    assert.deepEqual(made.actionTypeIds, [settle.id]);
  });
});

describe('a harder question compiled as a chain of steps (spec 37.8, 26.10)', () => {
  /** North suppliers, their open invoices, the total by supplier, then the invoices behind s1: in names, with the question's values. */
  const chainReply = (property = 'region') => ({
    outcome: 'analysis',
    steps: [
      { operation: 'filter', objectType: 'supplier', filters: [{ property, op: 'eq', value: 'north' }] },
      { operation: 'traverse', input: 1, link: 'supplier_invoices', filters: [{ property: 'status', op: 'eq', value: 'open' }] },
      { operation: 'group', input: 2, groupBy: [{ property: 'supplier_ref' }], measures: [{ fn: 'sum', property: 'total', as: 'total' }] },
      { operation: 'select', input: 3, key: [{ property: 'supplier_ref', value: 's1' }] },
    ],
  });

  /** The model's replies for one question: a narrowed compile that cannot answer is widened and asks again. */
  const replies = (...r: unknown[]) => {
    modelReplies.length = 0;
    modelReplies.push(...r);
  };

  test('charged once as an advanced compile, run step by step, kept as the turn\'s answer; re-run free; continued in Analysis with its values', async () => {
    await startAsk();
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    const ask = (advanced: boolean) => client.call(askQuestion, {
      params: { threadId: thread.id }, body: { question: 'North suppliers\' open invoices, total by supplier, and the invoices behind s1', advanced },
    }, keyed(root));

    // Not a harder question: a chain is not what compile asked for, so it is not taken (the model is asked again, then refused).
    replies(chainReply(), chainReply());
    const plain = await ask(false);
    assert.deepEqual([plain.turn.outcome, plain.turn.tokensCharged], ['refusal', 0]);

    replies(chainReply(), chainReply());
    const asked = await ask(true);
    assert.equal(asked.turn.outcome, 'answer', JSON.stringify([asked.turn.refusalReason, asked.turn.narrowing]));
    assert.deepEqual(asked.turn.chain, { operations: ['filter', 'traverse', 'group', 'select'] });
    assert.equal(asked.turn.tokensCharged, 3, 'an advanced compile, charged once when the chain exists');
    const answerRef = asked.turn.resultRef!;
    const last = await client.call(readResult, { params: { queryId: answerRef } }, cell.as(root));
    assert.equal(last.total, 1, 'the invoices behind s1 among the north suppliers\' open ones: i1');
    const { rows: steps } = await cell.migrate.query('select position, operation from workspace.analysis_steps where manifest_id = $1 order by position', [asked.turn.manifestId]);
    assert.deepEqual(steps.map((r) => r.operation), ['filter', 'traverse', 'group', 'select'], 'the steps recorded as any analysis\'s are');
    const { rows: kept } = await cell.migrate.query('select manifest::text as manifest from ontology.compiled_manifests where id = $1', [asked.turn.manifestId]);
    assert.ok(!kept[0].manifest.includes('north') && !kept[0].manifest.includes('s1'), 'the values are parameters, never in the chain');

    const again = await client.call(rerunTurn, { params: { threadId: thread.id, sequence: asked.turn.sequence } }, keyed(root));
    assert.deepEqual([again.refusalReason, again.resultRef !== null], [null, true], JSON.stringify(again));
    assert.equal((await client.call(readResult, { params: { queryId: again.resultRef! } }, cell.as(root))).total, 1);

    const continued = await client.call(createAnalysisFromTurn, { body: { threadId: thread.id, sequence: asked.turn.sequence } }, cell.as(root));
    assert.equal(continued.outcome, 'analysis', JSON.stringify(continued).slice(0, 300));
    if (continued.outcome !== 'analysis') return;
    assert.equal(continued.manifestId, asked.turn.manifestId, 'the same chain');
    const opened = await client.call(readAnalysis, { params: { manifestId: continued.manifestId }, query: { analysisId: continued.analysisId } }, cell.as(root));
    assert.deepEqual(Object.values(opened.parameters ?? {}).sort(), ['north', 'open', 's1'], 'its values, copied for the asker');
  });

  test('a chain naming what the asker cannot see is refused, free, as a plan would be', async () => {
    const client = cell.client('gateway');
    const thread = await client.call(createThread, { body: {} }, keyed(root));
    replies(chainReply('colour'), chainReply('colour'));
    const out = await client.call(askQuestion, { params: { threadId: thread.id }, body: { question: 'North suppliers by colour', advanced: true } }, keyed(root));
    assert.deepEqual([out.turn.outcome, out.turn.tokensCharged, out.turn.chain], ['refusal', 0, null]);
  });
});

/** ENG-830: the model's own plan cache (D413) emptied, as after a day, a restart or anything it was shown changing. */
async function flushRedisData(): Promise<void> {
  const client = createRedisClient({ url: `${LOCAL.redisUrl}/1` });
  await client.connect();
  try {
    for await (const keys of client.scanIterator({ MATCH: 'res:*:plan', COUNT: 500 })) if (keys.length > 0) await client.del(keys);
  } finally {
    await client.quit();
  }
}

describe('the same question, the same plan (D413)', () => {
  const ask = (question: string) => cell.client('gateway').call(compileQuestion, { body: { question } }, keyed(root));
  const open = {
    outcome: 'plan',
    plan: { nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'open' }] }], select: [{ node: 0, property: 'invoice_id' }], sort: [] },
  };

  before(async () => {
    // As a cell runs it: plans kept (the other tests script different replies to one question, so keep none).
    await cell.start(compileService, 'compile', 'test_app', { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: String(SOURCE_ROWS), EXECUTOR_MAX_RESULT_ROWS: String(RESULT_ROWS), COMPILE_KEEP_PLANS: 'true' });
  });

  test('asked again unchanged, a question is answered from the plan the model gave it, without asking the model; a new question asks', async () => {
    modelReplies.length = 0;
    const before = modelRequests.length;
    modelReplies.push(open);
    const first = await ask('Which invoices are open right now?');
    assert.equal(first.outcome, 'answer', JSON.stringify(first).slice(0, 400));
    // ENG-836: a new question's plan is checked against the other model's (here it gives none, so the first stands).
    assert.equal(modelRequests.length, before + 2);

    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    const again = await ask('Which invoices are open right now?');
    assert.equal(again.outcome, 'answer', 'the kept plan, not the different reply now scripted');
    assert.equal(modelRequests.length, before + 2, 'the model is not asked again');
    assert.equal(modelReplies.length, 1);

    const other = await ask('Which invoices are open today?');
    assert.equal(other.outcome, 'refusal', 'a different question is the model\'s again');
    assert.ok(modelRequests.length > before + 1);
  });

  test('ENG-830: the same words asked later answer from the plan kept for them: the same plan, though the model would now answer otherwise; more effort plans afresh', async () => {
    modelReplies.length = 0;
    const kept = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      'select compiled_manifest_id, uses from ontology.question_plans order by created_at')).rows as { compiled_manifest_id: string; uses: number }[]);
    const first = kept.at(0);
    assert.ok(first !== undefined, 'the first question\'s plan was kept with it');
    // The model's own cache (D413) is gone, as after a day, a restart or anything it was shown changing.
    await flushRedisData();
    const before = modelRequests.length;
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    const again = await ask('which invoices are open right now');
    assert.equal(again.outcome, 'answer', 'the kept plan: case and the question mark do not make another question');
    if (again.outcome !== 'answer') return;
    assert.equal(again.planId, first.compiled_manifest_id, 'the same plan');
    assert.equal(modelRequests.length, before, 'the model is not asked');
    assert.equal((await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      'select uses from ontology.question_plans where compiled_manifest_id = $1', [first.compiled_manifest_id])).rows[0] as { uses: number })).uses, first.uses + 1);
    const harder = await cell.client('gateway').call(compileQuestion, { body: { question: 'Which invoices are open right now?', effort: 'high' } }, keyed(root));
    assert.equal(harder.outcome, 'refusal', 'asked with more effort, the model plans it afresh');
    // A plan made at high effort replaces the kept one for every effort: how a wrong kept plan is put right.
    modelReplies.length = 0;
    await flushRedisData();
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'paid' }] }], select: [{ node: 0, property: 'invoice_id' }], sort: [] } });
    const corrected = await cell.client('gateway').call(compileQuestion, { body: { question: 'Which invoices are open right now?', effort: 'high' } }, keyed(root));
    assert.equal(corrected.outcome, 'answer');
    const now = await ask('Which invoices are open right now?');
    assert.equal(now.outcome, 'answer');
    if (now.outcome !== 'answer' || corrected.outcome !== 'answer') return;
    assert.equal(now.planId, corrected.planId, 'asked again at medium effort: the plan made at high effort');
    modelReplies.length = 0;
  });

  test('ENG-836: a new question is planned by the other model too: where the two differ, the strongest model\'s plan answers', async () => {
    modelReplies.length = 0;
    const paid = { outcome: 'plan', plan: { nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'paid' }] }], select: [{ node: 0, property: 'invoice_id' }], sort: [] } };
    modelReplies.push(open, paid);
    const before = modelRequests.length;
    const out = await ask('Which invoices have been settled?');
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    if (out.outcome !== 'answer') return;
    assert.equal(modelRequests.length, before + 2, 'both models asked');
    assert.deepEqual(out.result.page.objects.map((o) => String(o.values['invoice_id'])).sort(), INVOICES.filter((i) => i.status === 'paid').map((i) => i.id).sort(),
      'the strongest model\'s reading (paid), not the fast model\'s (open)');
    modelReplies.length = 0;
  });

  test('ENG-847: a "none" beside a "has one" by the same link outside one group is found, and "or" planned as all required', () => {
    const at = (to: number, linkTypeId = 'l1') => ({ from: 0, to, linkTypeId });
    const contradiction = alternativesIn('Which orders were placed without an approval, or approved late?', {
      nodes: [{ filters: [] }, { filters: [{}], anyOf: 1 }, { filters: [], excluded: true }, { filters: [{}], anyOf: 1 }], hops: [at(1), at(2), at(3, 'l2')],
    } as never);
    assert.match(contradiction.join(' '), /^node 2 says there is no linked record by this link while node 1 needs one/);
    assert.deepEqual(alternativesIn('Which orders were placed without an approval, or approved late?', {
      nodes: [{ filters: [] }, { filters: [{}], anyOf: 1 }, { filters: [], excluded: true, anyOf: 1 }], hops: [at(1), at(2)],
    } as never), [], 'in one group: an approval late, or none');
    assert.match(alternativesIn('Which batches have an inspection, concession or sign-off outstanding?', {
      nodes: [{ filters: [] }, { filters: [{}], required: true }, { filters: [{}], required: true }], hops: [at(1), at(2, 'l2')],
    } as never).join(' '), /says "or"\), but the plan requires every linked condition/);
    assert.deepEqual(alternativesIn('Which suppliers have two or more open invoices and a late order?', {
      nodes: [{ filters: [] }, { filters: [{}], required: true }, { filters: [{}], required: true }], hops: [at(1), at(2, 'l2')],
    } as never), [], '"two or more" is not alternatives');
  });

  test('ENG-839: a plan still refused once told why is answered by the other model\'s plan, where it holds up', async () => {
    modelReplies.length = 0;
    const misnamed = { outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], select: [{ node: 0, property: 'settled_flag' }], sort: [] } };
    const paid = { outcome: 'plan', plan: { nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'paid' }] }], select: [{ node: 0, property: 'invoice_id' }], sort: [] } };
    // The other model's request and the correction go in either order: the correction says what was refused.
    const either = (body: unknown) => (JSON.stringify(body).includes('has no property called') ? misnamed : paid);
    modelReplies.push(misnamed, either, either);
    const before = modelRequests.length;
    const out = await ask('Which invoices have we been paid for already?');
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    if (out.outcome !== 'answer') return;
    assert.equal(modelRequests.length, before + 3, 'planned, corrected once, and the other model');
    assert.deepEqual(out.result.page.objects.map((o) => String(o.values['invoice_id'])).sort(), INVOICES.filter((i) => i.status === 'paid').map((i) => i.id).sort());
    modelReplies.length = 0;
  });

  test('ENG-833: a document asked for is kept with its question as plans are: asked again, the same parts, the model not asked', async () => {
    // As Ask asks (a conversation that may reply or write a document), with nothing before it.
    const askAsAsk = (question: string) => cell.client('ask').call(compileQuestion, { body: { question, replies: true } }, keyed(root));
    modelReplies.length = 0;
    const parts = [{ heading: 'Open invoices', question: 'Which invoices are open this year?' }, { heading: 'Paid invoices', question: 'Which invoices are paid?' }];
    modelReplies.push({ outcome: 'document', title: 'Invoices brief', parts });
    const first = await askAsAsk('Write an invoices brief: open and paid invoices');
    assert.equal(first.outcome, 'document', JSON.stringify(first).slice(0, 300));
    await flushRedisData();
    const before = modelRequests.length;
    const again = await askAsAsk('Write an invoices brief: open and paid invoices');
    assert.equal(again.outcome, 'document');
    if (again.outcome !== 'document') return;
    assert.deepEqual(again.parts, parts, 'the same parts');
    assert.equal(modelRequests.length, before, 'the model is not asked');
    const kept = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select kind, sealed is not null as sealed, uses from ontology.question_plans where kind = 'document'`)).rows as { kind: string; sealed: boolean; uses: number }[]);
    assert.deepEqual(kept.map((k) => [k.kind, k.sealed, k.uses]), [['document', true, 2]], 'kept sealed, used twice');
    modelReplies.length = 0;
  });
});

describe('counted by period (D417)', () => {
  const ask = (question: string) => cell.client('gateway').call(compileQuestion, { body: { question } }, keyed(root));
  const totals = (bucket?: string) => ({ outcome: 'plan', plan: {
    nodes: [{ objectType: 'invoice', filters: [] }],
    aggregate: { groupBy: [{ node: 0, property: 'issued_on', ...(bucket === undefined ? {} : { bucket }) }], measures: [{ fn: 'sum', node: 0, property: 'total', as: 'total' }] },
    sort: [{ property: 'issued_on', direction: 'asc' }],
  } });
  type Planned = { outcome: string; plan?: { aggregate?: { groupBy: { bucket?: string }[] } } };

  test('a date grouped under "each month" is grouped by its month; a bucket the model gives is kept; without such words, none', async () => {
    modelReplies.length = 0;
    modelReplies.push(totals());
    const monthly = await ask('How much did we invoice each month?') as Planned;
    assert.equal(monthly.outcome, 'answer', JSON.stringify(monthly).slice(0, 300));
    assert.equal(monthly.plan?.aggregate?.groupBy[0]?.bucket, 'month', 'the day each was issued, gathered into its month');
    modelReplies.push(totals('quarter'));
    assert.equal((await ask('What was invoiced quarter by quarter?') as Planned).plan?.aggregate?.groupBy[0]?.bucket, 'quarter');
    modelReplies.push(totals());
    assert.equal((await ask('Total invoiced on each issue date') as Planned).plan?.aggregate?.groupBy[0]?.bucket, undefined);
  });
});

/** The model's plan for open invoices this year, as the question describe has it. */
function invoicePlanReply() {
  return {
    outcome: 'plan',
    plan: {
      nodes: [{ objectType: 'invoice', filters: [{ property: 'status', op: 'eq', value: 'open' }],
        period: { asWritten: 'this year', expression: { kind: 'between', from: '2026-01-01', to: '2027-01-01' } } }],
      select: [{ node: 0, property: 'invoice_id' }], sort: [{ property: 'issued_on', direction: 'asc' }],
    },
  };
}


describe('metrics defined once on the ontology (D423)', () => {
  test('a metric put on a branch, checked against its type, merged; asked for by name, it is worked out as defined', async () => {
    const branch = await gateway.call(openBranch, { body: { name: 'metrics' } }, keyed(editor));
    const putMetricOn = (apiName: string, body: object) => gateway.call(putMetric, { params: { branchId: branch.id, apiName }, body: body as never }, keyed(editor));
    // Checked against the type: a total names a number; a share names the part it counts; the type exists.
    await assert.rejects(putMetricOn('bad_total', { displayName: 'Bad', objectType: 'invoice', measure: 'sum', unit: 'number', better: 'higher' }), { code: 'ontology.metric_invalid' });
    await assert.rejects(putMetricOn('bad_text', { displayName: 'Bad', objectType: 'invoice', measure: 'sum', property: 'status', unit: 'number', better: 'higher' }), { code: 'ontology.metric_invalid' });
    await assert.rejects(putMetricOn('bad_share', { displayName: 'Bad', objectType: 'invoice', measure: 'share', unit: 'percent', better: 'lower' }), { code: 'ontology.metric_invalid' });
    await assert.rejects(putMetricOn('bad_type', { displayName: 'Bad', objectType: 'nothing', measure: 'count', unit: 'count', better: 'higher' }), { code: 'ontology.object_type_unknown' });
    const share = await putMetricOn('open_invoice_share', {
      displayName: 'Open invoice share', description: 'How many invoices are still unpaid.', objectType: 'invoice', measure: 'share',
      share: [{ property: 'status', op: 'eq', value: 'open' }], unit: 'percent', better: 'lower', target: 20, timeProperty: 'issued_on',
    });
    assert.deepEqual([share.element.measure, share.element.target, share.element.share.length, share.element.status], ['share', 20, 1, 'proposed']);
    await putMetricOn('open_value', {
      displayName: 'Open invoice value', objectType: 'invoice', measure: 'sum', property: 'total', where: [{ property: 'status', op: 'eq', value: 'open' }], unit: 'number', better: 'lower',
    });
    assert.equal((await gateway.call(getManifest, { query: {} }, cell.as(root))).metrics.length, 0, 'main has none until the proposal merges');
    const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Metrics' } }, keyed(editor));
    await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
    await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
    const main = await gateway.call(getManifest, { query: {} }, cell.as(root));
    assert.deepEqual(main.metrics.map((m) => [m.apiName, m.status]).sort(), [['open_invoice_share', 'active'], ['open_value', 'active']]);
    // Each worked out now against its target, never metered.
    const { measured } = await gateway.call(measureMetrics, { body: {} }, cell.as(root));
    const shareNow = measured.find((x) => x.apiName === 'open_invoice_share')!;
    assert.ok(shareNow.refused === null && shareNow.value !== null && shareNow.value >= 0 && shareNow.value <= 100, JSON.stringify(shareNow));
    assert.equal(shareNow.meets, shareNow.value! <= 20, 'lower is better: it meets its target at or below it');
    assert.equal(measured.find((x) => x.apiName === 'open_value')!.meets, null, 'no target, nothing to meet');

    // Asked for by name: the model is told the metrics and names them; compile works each out as defined.
    modelReplies.length = 0;
    modelReplies.push({ outcome: 'plan', plan: {
      nodes: [{ objectType: 'invoice' }],
      aggregate: { groupBy: [{ node: 0, property: 'supplier_ref' }], metrics: [{ metric: 'open_invoice_share', node: 0 }, { metric: 'open_value', node: 0 }] },
    } });
    const asked = await gateway.call(compileQuestion, { body: { question: 'What is the open invoice share and open value for each supplier?' } }, keyed(root));
    const told = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(told.includes('open_invoice_share') && told.includes('The organisation\'s metrics'), 'the model is told the metrics');
    assert.equal(told.includes('"open"'), false, 'never a condition\'s value');
    assert.equal(asked.outcome, 'answer', JSON.stringify(asked).slice(0, 400));
    if (asked.outcome !== 'answer') return;
    assert.equal(asked.subject, 'Open invoice share by supplier', 'named by the metric it asks for');
    const measures = asked.plan.aggregate!.measures.map((m) => m.as);
    assert.deepEqual(measures, ['open_invoice_share_part', 'open_invoice_share_whole', 'open_value']);
    assert.deepEqual(asked.plan.aggregate!.shares.map((s) => [s.as, s.name]), [['open_invoice_share', 'Open invoice share']]);
    assert.ok(Object.values(asked.parameters).includes('open'), 'its conditions\' values bound as the plan\'s values');
    for (const g of asked.result.page.groups) {
      const part = Number(g.measures['open_invoice_share_part'] ?? 0);
      const whole = Number(g.measures['open_invoice_share_whole'] ?? 0);
      assert.ok(whole > 0);
      assert.ok(Math.abs(Number(g.measures['open_invoice_share']) - (part / whole) * 100) < 0.01, JSON.stringify(g.measures));
    }

    // A metric the vocabulary does not list is sent back, named; the corrected plan stands.
    modelReplies.push(
      { outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { metrics: [{ metric: 'late_share', node: 0 }] } } },
      { outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { metrics: [{ metric: 'open_value', node: 0 }] } } },
    );
    const corrected = await gateway.call(compileQuestion, { body: { question: 'What is our open value?' } }, keyed(root));
    assert.equal(corrected.outcome, 'answer');
    assert.match(JSON.stringify(modelRequests.at(-1)!.body), /there is no metric late_share/);
  });
});

describe('link properties (D424)', () => {
  test('a link\'s own properties: checked against the record joining the two, shown on each linked object, and narrowing a hop when asked', async () => {
    const branch = await gateway.call(openBranch, { body: { name: 'link properties' } }, keyed(editor));
    const serves = (properties: unknown[]) => gateway.call(putLinkType, {
      params: { branchId: branch.id, apiName: 'vendor_regions' },
      body: { forwardName: 'serves', reverseName: 'served by', from: 'vendor', to: 'region', cardinality: 'many_to_many',
        routes: [{ connectionId: ledger, sourceObject: 'vendors', foreignKeyField: 'vendor_code', referencedField: 'code', junctionObject: 'vendor_regions', origin: 'declared_fk' }],
        defaultRoute: 0, properties: properties as never },
    }, keyed(editor));
    const share = (field: string, route = 0) => ({ apiName: 'share', displayName: 'Share', description: 'How much of the vendor\'s supply goes there, in per cent.', dataType: 'integer', fields: [{ route, field }] });
    // Read from the junction, beside the keys: never a key itself, a field it lacks, or a route the link does not have.
    await assert.rejects(serves([share('vendor_code')]), { code: 'ontology.link_property_field' });
    await assert.rejects(serves([share('weight')]), { code: 'ontology.source_field_unknown' });
    await assert.rejects(serves([share('share', 3)]), { code: 'ontology.link_property_route' });
    const put = await serves([share('share')]);
    assert.deepEqual(put.element.properties?.map((p) => [p.apiName, p.dataType, p.mappings[0]?.fieldPath]), [['share', 'integer', 'share']]);
    // On a route through no junction, the record holding the key holds it: an invoice's total on the link that bills it.
    await gateway.call(putLinkType, {
      params: { branchId: branch.id, apiName: 'supplier_invoices' },
      body: { forwardName: 'billed', reverseName: 'billed by', from: 'supplier', to: 'invoice', cardinality: 'one_to_many',
        routes: [{ connectionId: crm, sourceObject: 'invoices', foreignKeyField: 'supplier_id', referencedField: 'id', origin: 'declared_fk' }], defaultRoute: 0,
        properties: [{ apiName: 'amount', displayName: 'Amount', dataType: 'money', fields: [{ route: 0, field: 'total' }] }] },
    }, keyed(editor));
    const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Link properties' } }, keyed(editor));
    await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
    await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
    manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
    assert.deepEqual(link('vendor_regions').properties?.map((p) => p.apiName), ['share']);

    // Shown on each linked object: V1 sends 70% north and 30% south.
    const vendorView = await cell.client('workspace').call(readObjectView, { body: { objectTypeId: type('vendor').id, object: { connectionId: ledger, reference: 'V1' } } }, cell.as(root));
    assert.equal(vendorView.outcome, 'object', JSON.stringify(vendorView).slice(0, 300));
    if (vendorView.outcome === 'object') {
      const regions = vendorView.view.links.find((l) => l.linkTypeId === link('vendor_regions').id)!;
      assert.deepEqual(regions.properties, [{ apiName: 'share', displayName: 'Share', dataType: 'integer' }]);
      assert.deepEqual(regions.objects.map((o) => [o.title, o.linkValues]).sort(), [['North', [{ share: 70 }]], ['South', [{ share: 30 }]]]);
    }
    const supplierView = await cell.client('workspace').call(readObjectView, { body: { objectTypeId: type('supplier').id, object: { connectionId: crm, reference: 's1' } } }, cell.as(root));
    if (supplierView.outcome === 'object') {
      const invoices = supplierView.view.links.find((l) => l.linkTypeId === link('supplier_invoices').id)!;
      assert.deepEqual(invoices.objects.map((o) => [o.title, o.linkValues]).sort(), [['i1', [{ amount: 120 }]], ['i2', [{ amount: 80 }]]]);
    } else assert.fail(JSON.stringify(supplierView).slice(0, 300));

    // Asked: the model is told each link's own properties and puts the condition on the hop; only pairs meeting it link.
    modelReplies.length = 0;
    modelReplies.push({ outcome: 'plan', plan: {
      nodes: [{ objectType: 'vendor' }, { objectType: 'region' }],
      hops: [{ from: 0, to: 1, link: 'vendor_regions', where: [{ property: 'share', op: 'gt', value: 70 }] }],
      select: [{ node: 0, property: 'vendor_name' }],
    } });
    const most = await gateway.call(compileQuestion, { body: { question: 'Which vendors send more than 70% of their supply to one region?' } }, keyed(root));
    const told = JSON.stringify(modelRequests.at(-1)!.body);
    assert.ok(told.includes('Properties of links'), 'the model is told how to use them');
    assert.match(told, /vendor_regions[^\]]*properties[^\]]*share[^\]]*integer/, 'the model is told the link\'s own properties');
    assert.equal(most.outcome, 'answer', JSON.stringify(most).slice(0, 400));
    if (most.outcome === 'answer') {
      assert.deepEqual(most.plan.hops[0]!.where?.map((w) => [w.linkProperty, w.op]), [[link('vendor_regions').properties![0]!.id, 'gt']]);
      assert.deepEqual(most.result.page.objects.map((o) => o.values['vendor_name']).sort(), ['Brill Limited', 'Delta'], 'V1 sends at most 70% anywhere; V9 serves nowhere');
    }
    modelReplies.push({ outcome: 'plan', plan: {
      nodes: [{ objectType: 'supplier' }, { objectType: 'invoice' }],
      hops: [{ from: 0, to: 1, link: 'supplier_invoices', where: [{ property: 'amount', op: 'gte', value: 200 }] }],
      aggregate: { measures: [{ fn: 'count', node: 0, as: 'suppliers' }] },
    } });
    const billed = await gateway.call(compileQuestion, { body: { question: 'How many suppliers billed us 200 or more at once?' } }, keyed(root));
    assert.equal(billed.outcome, 'answer', JSON.stringify(billed).slice(0, 400));
    if (billed.outcome === 'answer') assert.equal(Number(billed.result.page.groups[0]!.measures['suppliers']), 2, 'Brill (300) and Delta (200)');

    // A property the link does not hold is sent back, named; the corrected plan stands.
    modelReplies.push(
      { outcome: 'plan', plan: { nodes: [{ objectType: 'vendor' }, { objectType: 'region' }], hops: [{ from: 0, to: 1, link: 'vendor_regions', where: [{ property: 'weight', op: 'gt', value: 1 }] }] } },
      { outcome: 'plan', plan: { nodes: [{ objectType: 'vendor' }, { objectType: 'region' }], hops: [{ from: 0, to: 1, link: 'vendor_regions', where: [{ property: 'share', op: 'is_not_null' }] }] } },
    );
    const corrected = await gateway.call(compileQuestion, { body: { question: 'Which vendors serve a region?' } }, keyed(root));
    assert.equal(corrected.outcome, 'answer');
    assert.match(JSON.stringify(modelRequests.at(-1)!.body), /no property of its own called weight/);
  });
});

describe('each person\'s own model: their own names, and administrators\' reads (docs/siloPersonalModel.doc.md, 4 Dec 2026)', () => {
  const vocabOf = (who: Signed) => gateway.call(getVocabulary, { query: {} }, cell.as(who));

  test('a person names a type and a property: their vocabulary shows their names, the organisation\'s beside them; nobody else\'s changes', async () => {
    const supplier = type('supplier');
    const before = (await vocabOf(viewer)).objectTypes.find((t) => t.id === supplier.id)!;
    const name = before.properties.find((p) => p.apiName === 'name')!;
    const given = await gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: supplier.id, name: 'Maker', pluralName: 'Makers' } }, cell.as(viewer));
    await gateway.call(setMyName, { body: { elementKind: 'property', elementId: name.identityId, objectTypeId: supplier.id, name: 'Trading name' } }, cell.as(viewer));
    const mine = (await vocabOf(viewer)).objectTypes.find((t) => t.id === supplier.id)!;
    assert.deepEqual([mine.displayName, mine.pluralName, mine.organisationName, mine.organisationPluralName], ['Maker', 'Makers', supplier.displayName, supplier.pluralName]);
    const shown = mine.properties.find((p) => p.identityId === name.identityId)!;
    assert.deepEqual([shown.displayName, shown.organisationName, shown.apiName, shown.effect], ['Trading name', name.displayName, 'name', 'mask'], 'a name changes no access');
    const roots = (await vocabOf(root)).objectTypes.find((t) => t.id === supplier.id)!;
    assert.deepEqual([roots.displayName, roots.organisationName], [supplier.displayName, undefined], 'another person sees the organisation\'s names');
    // Named again: the one name replaced.
    const again = await gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: supplier.id, name: 'Maker', pluralName: 'Makers of things' } }, cell.as(viewer));
    assert.equal(again.id, given.id);
    const model = await gateway.call(readMyModel, {}, cell.as(viewer));
    assert.deepEqual(model.names.map((n) => [n.elementKind, n.name, n.pluralName]), [['object_type', 'Maker', 'Makers of things'], ['property', 'Trading name', null]]);
    assert.deepEqual(model.reads, []);
  });

  test('a name is refused for what the person cannot see, for a second thing of one kind, and where it is already the name', async () => {
    const invoice = type('invoice');
    const total = (await vocabOf(root)).objectTypes.find((t) => t.id === invoice.id)!.properties.find((p) => p.apiName === 'total')!;
    await assert.rejects(gateway.call(setMyName, { body: { elementKind: 'property', elementId: total.identityId, objectTypeId: invoice.id, name: 'Amount' } }, cell.as(viewer)),
      { code: 'compile.element_unknown' }, 'total is denied to the viewer');
    await assert.rejects(gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: uuidv7(), name: 'Thing' } }, cell.as(viewer)), { code: 'compile.element_unknown' });
    await assert.rejects(gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: invoice.id, name: 'maker' } }, cell.as(viewer)), { code: 'compile.name_taken' });
    await assert.rejects(gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: invoice.id, name: invoice.displayName } }, cell.as(viewer)), { code: 'compile.name_unchanged' });
    await assert.rejects(gateway.call(setMyName, { body: { elementKind: 'property', elementId: total.identityId, name: 'Amount' } as never }, cell.as(root)), { category: 'validation' },
      'a property is named with its type');
  });

  test('the model is told the asker\'s words for what they named, and only the asker\'s', async () => {
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    await gateway.call(compileQuestion, { body: { question: 'Which makers have open invoices?' } }, keyed(viewer));
    const told = JSON.stringify(modelRequests.at(-1)!.body);
    for (const words of ['The asker calls these', 'Makers of things', 'Maker', 'The asker calls this', 'Trading name']) assert.ok(told.includes(words), words);
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    await gateway.call(compileQuestion, { body: { question: 'Which makers have open invoices?' } }, keyed(root));
    assert.ok(!JSON.stringify(modelRequests.at(-1)!.body).includes('The asker calls'), 'another person\'s names are never told');
  });

  test('an administrator reads someone\'s own model only over them; each read is recorded, audited and shown to the person', async () => {
    const ada = await cell.member('ada@acme.example', 'Admin', 'sales');
    const sam = await cell.member('sam@acme.example', 'Member', 'sales');
    for (const connectionId of [crm, ledger]) {
      await gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: sam.membershipId }, access: 'read' } }, cell.as(root));
    }
    await gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: type('invoice').id, name: 'Bill', pluralName: 'Bills' } }, cell.as(sam));
    await assert.rejects(gateway.call(readMemberModel, { params: { membershipId: sam.membershipId } }, cell.as(viewer)), { code: 'compile.not_permitted' }, 'a member is no administrator');
    await assert.rejects(gateway.call(readMemberModel, { params: { membershipId: viewer.membershipId } }, cell.as(ada)), { code: 'compile.not_permitted' },
      'the viewer is not in Sales, where Ada administers');
    assert.deepEqual((await gateway.call(readMemberModel, { params: { membershipId: sam.membershipId } }, cell.as(ada))).names.map((n) => n.name), ['Bill']);
    assert.deepEqual((await gateway.call(readMemberModel, { params: { membershipId: viewer.membershipId } }, cell.as(root))).names.map((n) => n.name).sort(), ['Maker', 'Trading name'],
      'a super admin reads anyone\'s');
    const told = await gateway.call(readMyModel, {}, cell.as(sam));
    assert.deepEqual(told.reads.map((r) => r.readByName), ['New Member'], 'Sam is shown who looked');
    assert.equal((await gateway.call(readMyModel, {}, cell.as(viewer))).reads.length, 1);
    const { rows } = await cell.migrate.query(
      `select payload->>'subjectMembershipId' as subject, payload->'actor'->>'membershipId' as actor from platform.outbox
        where organisation_id = $1 and payload->>'event' = 'personal_model_read' order by seq`, [cell.org]);
    assert.deepEqual(rows.map((r) => [r.subject, r.actor]), [[sam.membershipId, ada.membershipId], [viewer.membershipId, root.membershipId]], 'each read is audited, naming the person');
    // Reading one's own records nothing; a person not of the organisation is not found.
    await gateway.call(readMemberModel, { params: { membershipId: sam.membershipId } }, cell.as(sam));
    assert.equal((await gateway.call(readMyModel, {}, cell.as(sam))).reads.length, 1);
    await assert.rejects(gateway.call(readMemberModel, { params: { membershipId: uuidv7() } }, cell.as(root)), { code: 'compile.member_unknown' });
  });

  test('a name removed gives the organisation\'s back; another person\'s cannot be removed', async () => {
    const model = await gateway.call(readMyModel, {}, cell.as(viewer));
    const property = model.names.find((n) => n.elementKind === 'property')!;
    assert.deepEqual(await gateway.call(removeMyName, { params: { nameId: property.id } }, cell.as(root)), { removed: false }, 'not root\'s');
    assert.deepEqual(await gateway.call(removeMyName, { params: { nameId: property.id } }, cell.as(viewer)), { removed: true });
    const supplier = (await vocabOf(viewer)).objectTypes.find((t) => t.id === type('supplier').id)!;
    const shown = supplier.properties.find((p) => p.identityId === property.elementId)!;
    const organisations = (await vocabOf(root)).objectTypes.find((t) => t.id === type('supplier').id)!.properties.find((p) => p.identityId === property.elementId)!;
    assert.deepEqual([shown.displayName, shown.organisationName], [organisations.displayName, undefined]);
    assert.equal(supplier.displayName, 'Maker', 'the type keeps its name');
    const { rows } = await cell.migrate.query(
      `select payload->>'event' as event, payload->'detail' as detail from platform.outbox where organisation_id = $1 and payload->>'event' like 'personal_name_%' order by seq`, [cell.org]);
    assert.deepEqual(rows.map((r) => r.event), ['personal_name_set', 'personal_name_set', 'personal_name_set', 'personal_name_set', 'personal_name_removed']);
    assert.ok(!JSON.stringify(rows).includes('Maker'), 'never the words');
  });
});

describe('each person\'s own model, stage 2: their own calculations and metrics, and names for links and metrics', () => {
  const invoiceIn = async (who: Signed) => (await gateway.call(getVocabulary, { query: {} }, cell.as(who))).objectTypes.find((t) => t.id === type('invoice').id)!;
  const calc = (who: Signed, name: string, recipe: object, calculationId?: string) => gateway.call(saveMyCalculation, {
    body: { objectTypeId: type('invoice').id, name, recipe: recipe as never, ...(calculationId === undefined ? {} : { calculationId }) },
  }, cell.as(who));
  const today = () => { const n = new Date(); return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); };
  let withVat: { id: string; apiName: string };
  let large: { id: string; apiName: string };
  let age: { id: string; apiName: string };
  let keptPlanId: string;

  test('a person makes calculations of a type: theirs alone, worked out in every answer, and carried by the plans that use them', async () => {
    withVat = await calc(root, 'With VAT', { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 1.2 });
    large = await calc(root, 'Large', { kind: 'compare', op: 'gt', a: prop('invoice', 'total'), number: 100 });
    const made = await calc(root, 'Age in days', { kind: 'days_since', from: prop('invoice', 'issued_on') });
    age = made;
    assert.deepEqual([withVat.apiName, large.apiName, made.apiName, made.says, made.usable], ['with_vat', 'large', 'age_in_days', 'the days since Issued on', true]);
    const mine = (await invoiceIn(root)).properties.find((p) => p.identityId === withVat.id)!;
    assert.deepEqual([mine.displayName, mine.dataType, mine.effect, mine.yours], ['With VAT', 'decimal', 'allow', true]);
    assert.equal((await invoiceIn(root)).properties.find((p) => p.identityId === large.id)!.dataType, 'boolean');
    assert.ok(!(await invoiceIn(viewer)).properties.some((p) => p.identityId === withVat.id), 'nobody else is shown them');

    // A plan naming them by id (Explore's columns), carrying nothing: compile adds what it uses, and the executor works each out.
    const listed = await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id }],
      select: [prop('invoice', 'invoice_id'), prop('invoice', 'total'), prop('invoice', 'issued_on'), withVat.id, large.id, age.id].map((property) => ({ node: 0, property })),
      sort: [{ property: withVat.id, direction: 'desc' }],
    }));
    const out = answer(listed);
    assert.equal(out.columns.find((c) => c.property === withVat.id)!.displayName, 'With VAT', 'named in the answer, for whoever reads it');
    assert.ok(out.page.objects.length > 0);
    for (const o of out.page.objects) {
      const total = Number(o.values['total']);
      assert.ok(Math.abs(Number(o.values['with_vat']) - total * 1.2) < 1e-6, JSON.stringify(o.values));
      assert.equal(o.values['large'], total > 100);
      assert.equal(o.values['age_in_days'], Math.round((today() - Date.parse(`${String(o.values['issued_on'])}T00:00:00Z`)) / 86_400_000));
    }
    assert.deepEqual(values(out, 'with_vat'), [...values(out, 'with_vat')].sort((a, b) => Number(b) - Number(a)), 'sorted by it');
    keptPlanId = (listed as { planId: string }).planId;
    const kept = await gateway.call(getCompiledPlan, { params: { planId: keptPlanId } }, cell.as(root));
    assert.deepEqual(kept.plan.calculate!.map((c) => c.apiName).sort(), ['age_in_days', 'large', 'with_vat'], 'the kept plan carries its calculations');
    // Filtered by one: only the large ones.
    const big = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: large.id, op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'total') }],
    }), { p1: true }));
    assert.ok(big.page.objects.length > 0 && big.page.objects.every((o) => Number(o.values['total']) > 100));
  });

  test('a calculation is refused over what its maker cannot see in full, where its recipe does not fit, and by a name already used', async () => {
    await assert.rejects(calc(viewer, 'With VAT', { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 1.2 }), { code: 'compile.calculation_invalid' },
      'total is denied to the viewer');
    await assert.rejects(calc(root, 'Odd', { kind: 'days_between', from: prop('invoice', 'status'), to: prop('invoice', 'issued_on') }), { code: 'compile.calculation_invalid' });
    await assert.rejects(calc(root, 'Twice', { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total_with_vat'), number: 2 }), { code: 'compile.calculation_invalid' },
      'a calculation reads recorded values, never a computed one');
    await assert.rejects(calc(root, 'Total with VAT', { kind: 'arithmetic', op: 'add', a: prop('invoice', 'total'), number: 1 }), { code: 'compile.name_taken' },
      'the organisation\'s property is called that');
    await assert.rejects(calc(root, 'with vat', { kind: 'arithmetic', op: 'add', a: prop('invoice', 'total'), number: 1 }), { code: 'compile.name_taken' }, 'their own is');
    await assert.rejects(calc(root, 'Halves', { kind: 'arithmetic', op: 'divide', a: prop('invoice', 'total') } as never), { category: 'validation' }, 'a second part is needed');
    // Changed: the same calculation, a new recipe; its API name kept.
    const changed = await calc(root, 'With VAT', { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 1.25 }, withVat.id);
    assert.deepEqual([changed.id, changed.apiName], [withVat.id, 'with_vat']);
    const out = answer(await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [prop('invoice', 'total'), withVat.id].map((property) => ({ node: 0, property })) })));
    for (const o of out.page.objects) assert.ok(Math.abs(Number(o.values['with_vat']) - Number(o.values['total']) * 1.25) < 1e-6, 'worked out by the new recipe');
  });

  test('a plan carrying someone\'s calculation means what it meant, and is worked out only for a runner who may see its inputs', async () => {
    // The kept plan still multiplies by 1.2: its calculation travelled with it.
    const again = await gateway.call(runCompiledPlan, { params: { planId: keptPlanId }, body: {} }, cell.as(root));
    assert.equal(again.outcome, 'answer');
    if (again.outcome !== 'answer') return;
    for (const o of again.result.page.objects) assert.ok(Math.abs(Number(o.values['with_vat']) - Number(o.values['total']) * 1.2) < 1e-6);
    const kept = await gateway.call(getCompiledPlan, { params: { planId: keptPlanId } }, cell.as(root));
    const refused = await run(viewer, { ...kept.plan, select: kept.plan.select.filter((s) => s.property !== prop('invoice', 'total')) } as never);
    assert.equal(refused.outcome, 'refusal');
    if (refused.outcome === 'refusal') assert.equal(refused.refusal.code, 'plan.calculation_input', 'the viewer may not see the total it reads');
  });

  test('a person makes metrics of their own, measured for them alone, and names the organisation\'s metrics and links', async () => {
    const metric = (who: Signed, name: string, definition: object, metricId?: string) => gateway.call(saveMyMetric, {
      body: { objectTypeId: type('invoice').id, name, definition: definition as never, ...(metricId === undefined ? {} : { metricId }) },
    }, cell.as(who));
    await assert.rejects(metric(root, 'Bad', { measure: 'sum', propertyIdentityId: prop('invoice', 'status'), unit: 'number', better: 'higher' }), { code: 'compile.metric_invalid' });
    await assert.rejects(metric(root, 'Bad', { measure: 'share', unit: 'percent', better: 'lower' }), { code: 'compile.metric_invalid' });
    await assert.rejects(metric(root, 'Open invoice share', { measure: 'count', unit: 'count', better: 'higher' }), { code: 'compile.name_taken' }, 'the organisation has one by that name');
    await assert.rejects(metric(viewer, 'Mine', { measure: 'avg', propertyIdentityId: withVat.id, unit: 'number', better: 'higher' }), { code: 'compile.element_unknown' },
      'not the viewer\'s calculation');
    const share = await metric(root, 'Large invoice share', { measure: 'share', share: [{ propertyIdentityId: large.id, op: 'eq', value: true }], unit: 'percent', better: 'lower', target: 40 });
    await metric(root, 'Average with VAT', { measure: 'avg', propertyIdentityId: withVat.id, unit: 'number', better: 'higher' });
    assert.equal(share.apiName, 'large_invoice_share');

    // Names for the organisation's metric and a link.
    const orgShare = (await gateway.call(getManifest, { query: {} }, cell.as(root))).metrics.find((m) => m.apiName === 'open_invoice_share')!;
    await gateway.call(setMyName, { body: { elementKind: 'metric', elementId: orgShare.id, name: 'Unpaid share' } }, cell.as(root));
    await gateway.call(setMyName, { body: { elementKind: 'link_type', elementId: link('supplier_invoices').id, name: 'Bills', reverseName: 'Payee' } }, cell.as(root));
    await assert.rejects(gateway.call(setMyName, { body: { elementKind: 'metric', elementId: share.id, name: 'Mine' } }, cell.as(root)), { code: 'compile.element_unknown' },
      'their own metric already has their name');
    const links = (await gateway.call(getVocabulary, { query: {} }, cell.as(root))).linkTypes.find((l) => l.id === link('supplier_invoices').id)!;
    assert.deepEqual([links.forwardName, links.reverseName, links.organisationForwardName], ['Bills', 'Payee', link('supplier_invoices').forwardName]);

    const all = answer(await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'total') }] })));
    const totals = all.page.objects.map((o) => Number(o.values['total']));
    const { measured } = await gateway.call(measureMetrics, { body: {} }, cell.as(root));
    const mineNow = measured.find((m) => m.metricId === share.id)!;
    assert.equal(mineNow.yours, true);
    assert.ok(Math.abs(mineNow.value! - (100 * totals.filter((t) => t > 100).length) / totals.length) < 1e-6, JSON.stringify(mineNow));
    assert.equal(mineNow.meets, mineNow.value! <= 40);
    const average = measured.find((m) => m.displayName === 'Average with VAT')!;
    assert.ok(Math.abs(average.value! - (totals.reduce((a, b) => a + b, 0) / totals.length) * 1.25) < 1e-6, JSON.stringify(average));
    const named = measured.find((m) => m.metricId === orgShare.id)!;
    assert.deepEqual([named.displayName, named.organisationName, named.yours], ['Unpaid share', 'Open invoice share', undefined]);
    const viewers = (await gateway.call(measureMetrics, { body: {} }, cell.as(viewer))).measured;
    assert.ok(!viewers.some((m) => m.metricId === share.id) && viewers.find((m) => m.metricId === orgShare.id)?.displayName !== 'Unpaid share', 'nobody else\'s');
    const model = await gateway.call(readMyModel, {}, cell.as(root));
    assert.deepEqual(model.metrics.map((m) => [m.name, m.usable]), [['Large invoice share', true], ['Average with VAT', true]]);
    assert.deepEqual(model.calculations.map((c) => c.name), ['With VAT', 'Large', 'Age in days']);
  });

  test('the model is told the asker\'s calculations, metrics and names; a plan naming them carries what it uses', async () => {
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    await gateway.call(compileQuestion, { body: { question: 'Which invoices are large?' } }, keyed(root));
    const told = JSON.stringify(modelRequests.at(-1)!.body);
    for (const words of ['The asker\'s own calculation', 'With VAT', 'The asker\'s own metric', 'large_invoice_share', 'The asker calls this', 'Unpaid share', 'The asker calls these', 'Bills', 'Payee']) {
      assert.ok(told.includes(words), words);
    }
    assert.ok(!told.includes('1.25') && told.includes('a number they set'), 'a recipe\'s numbers are told by name, never value, as a metric\'s conditions are');
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    await gateway.call(compileQuestion, { body: { question: 'Which invoices are large?' } }, keyed(viewer));
    assert.ok(!JSON.stringify(modelRequests.at(-1)!.body).includes('With VAT'), 'never another person\'s');

    modelReplies.push({ outcome: 'plan', plan: {
      nodes: [{ objectType: 'invoice' }], select: [{ node: 0, property: 'invoice_id' }, { node: 0, property: 'with_vat' }], sort: [{ property: 'with_vat', direction: 'desc' }],
    } });
    const asked = await gateway.call(compileQuestion, { body: { question: 'Invoices by value with VAT' } }, keyed(root));
    assert.equal(asked.outcome, 'answer', JSON.stringify(asked).slice(0, 400));
    if (asked.outcome !== 'answer') return;
    assert.deepEqual(asked.plan.calculate!.map((c) => c.id), [withVat.id]);
    assert.equal(asked.result.columns.find((c) => c.property === withVat.id)!.displayName, 'With VAT');
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { metrics: [{ metric: 'large_invoice_share', node: 0 }] } } });
    const metricAsked = await gateway.call(compileQuestion, { body: { question: 'What is my large invoice share?' } }, keyed(root));
    assert.equal(metricAsked.outcome, 'answer', JSON.stringify(metricAsked).slice(0, 400));
    if (metricAsked.outcome !== 'answer') return;
    assert.equal(metricAsked.subject, 'Large invoice share');
    assert.deepEqual(metricAsked.plan.calculate!.map((c) => c.id), [large.id], 'its share condition reads their calculation, which the plan carries');
  });

  test('an administrator reads someone\'s calculations and metrics; a removed calculation leaves the plans that carried it as they were', async () => {
    const viewers = await calc(viewer, 'Days old', { kind: 'days_since', from: prop('invoice', 'issued_on') });
    const read = await gateway.call(readMemberModel, { params: { membershipId: viewer.membershipId } }, cell.as(root));
    assert.deepEqual(read.calculations.map((c) => [c.name, c.says]), [['Days old', 'the days since Issued on']]);
    assert.deepEqual(await gateway.call(removeMyCalculation, { params: { calculationId: viewers.id } }, cell.as(root)), { removed: false }, 'not root\'s');
    assert.deepEqual(await gateway.call(removeMyCalculation, { params: { calculationId: withVat.id } }, cell.as(root)), { removed: true });
    assert.ok(!(await invoiceIn(root)).properties.some((p) => p.identityId === withVat.id));
    const again = await gateway.call(runCompiledPlan, { params: { planId: keptPlanId }, body: {} }, cell.as(root));
    assert.equal(again.outcome, 'answer', 'a kept plan carries its own calculation');
    const average = (await gateway.call(readMyModel, {}, cell.as(root))).metrics.find((m) => m.name === 'Average with VAT')!;
    assert.equal(average.usable, false, 'a metric over a removed calculation can no longer be worked out');
    const metricId = average.id;
    assert.deepEqual(await gateway.call(removeMyMetric, { params: { metricId } }, cell.as(root)), { removed: true });
    const { rows } = await cell.migrate.query(
      `select payload->>'event' as event, payload->'detail' as detail from platform.outbox
        where organisation_id = $1 and payload->>'event' in ('personal_calculation_set', 'personal_calculation_removed', 'personal_metric_set', 'personal_metric_removed') order by seq`, [cell.org]);
    assert.deepEqual(rows.map((r) => r.event), [
      'personal_calculation_set', 'personal_calculation_set', 'personal_calculation_set', 'personal_calculation_set', 'personal_metric_set', 'personal_metric_set',
      'personal_calculation_set', 'personal_calculation_removed', 'personal_metric_removed',
    ]);
    assert.ok(!JSON.stringify(rows).includes('VAT') && !JSON.stringify(rows).includes('1.25'), 'never the words or numbers');
  });
});

describe('each person\'s own model, stage 3: saved sets as kinds of thing in their model', () => {
  const invoiceIn = async (who: Signed) => (await gateway.call(getVocabulary, { query: {} }, cell.as(who))).objectTypes.find((t) => t.id === type('invoice').id)!;
  let big: { id: string };
  let bigPlanId: string;

  test('a set of conditions in their model: a yes-or-no of its type for them alone, a plan naming the set and never its condition', async () => {
    big = await gateway.call(saveObjectSet, { body: { name: 'Big invoices', definition: {
      kind: 'filter', base: { objectTypeId: type('invoice').id }, predicate: { cel: 'object.total > 100.0', properties: [prop('invoice', 'total')] },
    } } }, keyed(root));
    const added = await gateway.call(addMySet, { body: { objectSetId: big.id } }, cell.as(root));
    assert.deepEqual([added.name, added.objectTypeId, added.askable, added.why], ['Big invoices', type('invoice').id, true, null]);
    assert.equal((await gateway.call(addMySet, { body: { objectSetId: big.id } }, cell.as(root))).id, added.id, 'added once');
    const shown = (await invoiceIn(root)).properties.find((p) => p.identityId === big.id)!;
    assert.deepEqual([shown.displayName, shown.dataType, shown.yours, shown.inSet, shown.apiName], ['Big invoices', 'boolean', true, big.id, 'in_big_invoices']);
    assert.ok(!(await invoiceIn(viewer)).properties.some((p) => p.identityId === big.id), 'nobody else\'s');

    const listed = await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: big.id, op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'total') }],
    }), { p1: true });
    const out = answer(listed);
    const everything = answer(await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'total') }] })));
    assert.equal(out.page.objects.length, everything.page.objects.filter((o) => Number(o.values['total']) > 100).length);
    assert.ok(out.page.objects.length > 0 && out.page.objects.every((o) => Number(o.values['total']) > 100), 'only its members');
    // As a column: each invoice, in the set or not.
    const column = await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [prop('invoice', 'total'), big.id].map((property) => ({ node: 0, property })) }));
    assert.ok(answer(column).page.objects.every((o) => o.values['in_big_invoices'] === Number(o.values['total']) > 100));
    bigPlanId = (column as { planId: string }).planId;
    const kept = await gateway.call(getCompiledPlan, { params: { planId: (listed as { planId: string }).planId } }, cell.as(root));
    assert.deepEqual(kept.plan.calculate!.map((c) => c.recipe), [{ kind: 'in_set', objectSetId: big.id }]);
    assert.ok(!JSON.stringify(kept.plan).includes('object.total'), 'the set\'s condition, and its values, stay with the set');
    // Run by someone who may not use the set (it is private to its owner): refused, never answered from its condition.
    const refused = await run(viewer, { ...kept.plan, select: [{ node: 0, property: prop('invoice', 'status') }] } as never, { p1: true });
    assert.equal(refused.outcome, 'refusal');
    if (refused.outcome === 'refusal') assert.equal(refused.refusal.code, 'plan.set_unavailable');
  });

  test('Ask is told their sets as kinds of thing, and a plan naming one is answered over its members', async () => {
    modelReplies.push({ outcome: 'unanswerable', reason: 'outside_vocabulary' });
    await gateway.call(compileQuestion, { body: { question: 'How many of my big invoices are open?' } }, keyed(root));
    const told = JSON.stringify(modelRequests.at(-1)!.body);
    for (const words of ['The asker\'s own set', 'Big invoices', 'in_big_invoices']) assert.ok(told.includes(words), words);
    assert.ok(!told.includes('object.total'), 'never the set\'s condition');
    modelReplies.push({ outcome: 'plan', plan: {
      nodes: [{ objectType: 'invoice', filters: [{ property: 'in_big_invoices', op: 'eq', value: true }] }],
      aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] },
    } });
    const asked = await gateway.call(compileQuestion, { body: { question: 'How many big invoices do I have?' } }, keyed(root));
    assert.equal(asked.outcome, 'answer', JSON.stringify(asked).slice(0, 400));
    if (asked.outcome !== 'answer') return;
    const everything = answer(await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'total') }] })));
    assert.equal(Number(asked.result.page.groups[0]!.measures['n']), everything.page.objects.filter((o) => Number(o.values['total']) > 100).length);
  });

  test('a list of objects is a set Ask can use; so is a set walked over links, its members worked out as a question runs; taking one out keeps the set', async () => {
    const some = answer(await run(root, plan({ nodes: [{ objectTypeId: type('invoice').id }], select: [{ node: 0, property: prop('invoice', 'invoice_id') }] })));
    const chosen = some.page.objects.slice(0, 2).map((o) => o.id);
    const listed = await gateway.call(saveObjectSet, { body: { name: 'Watched invoices', definition: { kind: 'explicit', objectTypeId: type('invoice').id, ids: chosen } } }, keyed(root));
    await gateway.call(addMySet, { body: { objectSetId: listed.id } }, cell.as(root));
    const members = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('invoice').id, filters: [{ property: listed.id, op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('invoice', 'invoice_id') }],
    }), { p1: true }));
    assert.deepEqual(members.page.objects.map((o) => o.id).sort(), [...chosen].sort());
    const walked = await gateway.call(saveObjectSet, { body: { name: 'Their regions', definition: {
      kind: 'traversal', start: { objectSetId: big.id }, path: [{ linkTypeId: link('supplier_invoices').id, direction: 'reverse' }],
    } } }, keyed(root));
    const over = await gateway.call(addMySet, { body: { objectSetId: walked.id } }, cell.as(root));
    assert.deepEqual([over.askable, over.objectTypeId, over.why], [true, type('supplier').id, null], 'the kind of thing its last link reaches');
    const expected = await gateway.call(runObjectSet, { body: { objectSetId: walked.id } }, cell.as(root));
    assert.equal(expected.outcome, 'answer');
    const theirs = answer(await run(root, plan({
      nodes: [{ objectTypeId: type('supplier').id, filters: [{ property: walked.id, op: 'eq', value: { param: 'p1' } }] }],
      select: [{ node: 0, property: prop('supplier', 'name') }],
    }), { p1: true }));
    assert.ok(theirs.page.objects.length > 0);
    assert.deepEqual(theirs.page.objects.map((o) => o.id).sort(), (expected as { result: QueryResult }).result.page.objects.map((o) => o.id).sort(),
      'its members, worked out as the question ran');
    const asColumn = answer(await run(root, plan({ nodes: [{ objectTypeId: type('supplier').id }], select: [prop('supplier', 'name'), walked.id].map((property) => ({ node: 0, property })) })));
    assert.equal(asColumn.page.objects.filter((o) => o.values['in_their_regions'] === true).length, theirs.page.objects.length);
    await assert.rejects(gateway.call(addMySet, { body: { objectSetId: big.id } }, cell.as(viewer)), { code: 'compile.set_unknown' }, 'a set private to another');
    const model = await gateway.call(readMyModel, {}, cell.as(root));
    assert.deepEqual(model.sets.map((x) => [x.name, x.askable]), [['Big invoices', true], ['Watched invoices', true], ['Their regions', true]]);
    const bigRow = model.sets.find((x) => x.objectSetId === big.id)!;
    assert.deepEqual(await gateway.call(removeMySet, { params: { setId: bigRow.id } }, cell.as(viewer)), { removed: false }, 'not the viewer\'s');
    assert.deepEqual(await gateway.call(removeMySet, { params: { setId: bigRow.id } }, cell.as(root)), { removed: true });
    assert.ok(!(await invoiceIn(root)).properties.some((p) => p.identityId === big.id));
    const again = await gateway.call(runCompiledPlan, { params: { planId: bigPlanId }, body: {} }, cell.as(root));
    assert.notEqual(again.outcome, 'refusal', 'the set itself is kept, and a plan naming it still runs');
    const { rows } = await cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' like 'personal_set_%' order by seq`, [cell.org]);
    assert.deepEqual(rows.map((r) => r.event), ['personal_set_added', 'personal_set_added', 'personal_set_added', 'personal_set_removed']);
  });
});

describe('each person\'s own model, stage 4: what Silo learns from how they work', () => {
  let lee: Signed;
  const learnt = (who: Signed) => gateway.call(readMyLearning, {}, cell.as(who));

  test('what a person uses is counted by reference, never a value; what they use most comes first in Ask\'s suggestions, saying why', async () => {
    lee = await cell.member('lee@acme.example', 'Member', 'sales');
    for (const connectionId of [crm, ledger]) {
      await gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: lee.membershipId }, access: 'read' } }, cell.as(root));
    }
    assert.deepEqual(await learnt(lee).then((l) => [l.on, l.resetAt, l.uses, l.keptDays, l.halfLifeDays]), [true, null, [], 180, 30]);
    const supplier = type('supplier');
    await gateway.call(setMyName, { body: { elementKind: 'object_type', elementId: supplier.id, name: 'Vendor', pluralName: 'Vendors' } }, cell.as(lee));
    const opened = { elementKind: 'object_type', elementId: supplier.id, how: 'opened' } as const;
    const counted = await gateway.call(recordMyUses, { body: { uses: [
      opened, opened, opened,
      { elementKind: 'property', elementId: prop('supplier', 'name'), objectTypeId: supplier.id, how: 'sorted' },
      { elementKind: 'page', elementId: '/explorer/types/', how: 'opened' },
    ] } }, cell.as(lee));
    assert.deepEqual(counted, { counted: 5, learning: true });
    const learning = await learnt(lee);
    const of = (kind: string) => learning.uses.find((u) => u.elementKind === kind)!;
    assert.deepEqual([of('object_type').name, of('object_type').recent.opened, of('object_type').uses, of('object_type').learned], ['Vendors', 3, 3, true], 'in their own words');
    assert.equal(learning.uses[0]!.elementId, supplier.id, 'most used first');
    assert.match(of('property').name!, /\(Vendors\)$/);
    assert.deepEqual([of('property').recent.sorted, of('property').learned], [1, false], 'one use moves nothing');
    assert.deepEqual([of('page').elementId, of('page').name], ['/explorer/types/', null]);
    // Only references a client may name, and never "asked" (counted from a question's plan alone).
    for (const use of [
      { elementKind: 'object_type', elementId: supplier.id, how: 'asked' },
      { elementKind: 'property', elementId: prop('supplier', 'name'), how: 'shown' },
      { elementKind: 'page', elementId: 'https://example.com/', how: 'opened' },
      { elementKind: 'object_type', elementId: 'Acme Ltd', how: 'opened' },
    ]) {
      await assert.rejects(gateway.call(recordMyUses, { body: { uses: [use as never] } }, cell.as(lee)), { category: 'validation' }, JSON.stringify(use));
    }
    const { rows } = await cell.migrate.query(
      'select element_kind, how, uses from workspace.usage_counts where membership_id = $1 order by element_kind', [lee.membershipId]);
    assert.deepEqual(rows.map((r) => [r.element_kind, r.how, r.uses]), [['object_type', 'opened', 3], ['page', 'opened', 1], ['property', 'sorted', 1]]);
    // Ask's suggestions: what they use most first, saying why; nobody else's change.
    const suggested = await gateway.call(suggestQuestions, {}, cell.as(lee));
    assert.equal(suggested.questions[0]!.objectTypeId, supplier.id, JSON.stringify(suggested));
    assert.equal(suggested.questions[0]!.why, 'First because you often open vendors');
    assert.ok(suggested.questions.filter((q) => q.objectTypeId !== supplier.id).every((q) => q.why === undefined));
  });

  test('a question\'s shape is counted as asked: the types it read, never its words', async () => {
    const asked = async () => (await learnt(root)).uses.find((u) => u.elementKind === 'object_type' && u.elementId === type('invoice').id)?.recent.asked ?? 0;
    const before = await asked();
    modelReplies.push({ outcome: 'plan', plan: { nodes: [{ objectType: 'invoice' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } } });
    const out = await gateway.call(compileQuestion, { body: { question: 'How many invoices are there, stage four?' } }, keyed(root));
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 300));
    assert.equal(await asked(), before + 1);
    const { rows } = await cell.migrate.query(`select count(*)::int as n from workspace.usage_counts where element_id like '%stage%'`);
    assert.equal(rows[0].n, 0);
  });

  test('switched off, nothing is counted or put first; an administrator reads it, audited; a reset forgets it', async () => {
    const supplier = type('supplier');
    const off = await gateway.call(setMyLearning, { body: { on: false } }, cell.as(lee));
    assert.equal(off.on, false);
    assert.ok(off.uses.length > 0 && off.uses.every((u) => !u.learned), 'kept, but nothing put first');
    assert.deepEqual(await gateway.call(recordMyUses, { body: { uses: [{ elementKind: 'object_type', elementId: supplier.id, how: 'opened' }] } }, cell.as(lee)),
      { counted: 0, learning: false });
    assert.ok((await gateway.call(suggestQuestions, {}, cell.as(lee))).questions.every((q) => q.why === undefined));
    // An administrator's read of their model includes it, named in the administrator's own view, and is recorded.
    const read = await gateway.call(readMemberModel, { params: { membershipId: lee.membershipId } }, cell.as(root));
    assert.equal(read.learning.on, false);
    assert.equal(read.learning.uses.find((u) => u.elementId === supplier.id)!.name, supplier.pluralName);
    assert.equal((await gateway.call(readMyModel, {}, cell.as(lee))).reads.length, 1);
    // On again, and reset: every count deleted.
    assert.equal((await gateway.call(setMyLearning, { body: { on: true } }, cell.as(lee))).on, true);
    const reset = await gateway.call(resetMyLearning, {}, cell.as(lee));
    assert.deepEqual([reset.on, reset.uses], [true, []]);
    assert.ok(reset.resetAt !== null);
    const { rows } = await cell.migrate.query('select count(*)::int as n from workspace.usage_counts where membership_id = $1', [lee.membershipId]);
    assert.equal(rows[0].n, 0);
    const events = await cell.migrate.query(
      `select payload->>'event' as event, payload->'detail' as detail from platform.outbox
        where organisation_id = $1 and payload->>'event' like 'personal_learning_%' and payload->'actor'->>'membershipId' = $2 order by seq`, [cell.org, lee.membershipId]);
    assert.deepEqual(events.rows.map((r) => [r.event, r.detail]), [
      ['personal_learning_switched', { on: false }], ['personal_learning_switched', { on: true }], ['personal_learning_reset', { forgotten: 3 }],
    ]);
  });
});

describe('each person\'s own model, stage 6: sharing, and proposing to the organisation', () => {
  const invoice = () => type('invoice').id;
  let vat: { id: string; name: string };
  let bigShare: { id: string };

  test('a calculation shared is a colleague\'s to copy where they may see what it reads; the copy is theirs; stopping the share keeps it', async () => {
    // The colleague reads the invoices' systems.
    for (const connectionId of [crm, ledger]) {
      await gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: editor.membershipId }, access: 'read' } }, cell.as(root));
    }
    vat = await gateway.call(saveMyCalculation, { body: { objectTypeId: invoice(), name: 'Gross', recipe: { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 1.2 } } }, cell.as(root));
    const toEditor = await gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: vat.id, to: { kind: 'membership', membershipId: editor.membershipId } } }, cell.as(root));
    assert.equal(toEditor.shared, true);
    assert.deepEqual(await gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: vat.id, to: { kind: 'membership', membershipId: editor.membershipId } } }, cell.as(root)),
      { shareId: toEditor.shareId, shared: false }, 'shared once');
    await gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: vat.id, to: { kind: 'membership', membershipId: viewer.membershipId } } }, cell.as(root));
    await assert.rejects(gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: vat.id, to: { kind: 'membership', membershipId: root.membershipId } } }, cell.as(root)), { code: 'compile.share_self' });
    await assert.rejects(gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: vat.id, to: { kind: 'membership', membershipId: viewer.membershipId } } }, cell.as(editor)),
      { code: 'compile.element_unknown' }, 'only its owner shares it');
    const forEditor = (await gateway.call(listMyShares, {}, cell.as(editor))).withMe.find((x) => x.elementId === vat.id)!;
    assert.deepEqual([forEditor.name, forEditor.from, forEditor.usable, forEditor.says], ['Gross', root.membershipId, true, 'Total times 1.2']);
    const forViewer = (await gateway.call(listMyShares, {}, cell.as(viewer))).withMe.find((x) => x.elementId === vat.id)!;
    assert.deepEqual([forViewer.usable, forViewer.why], [false, 'It reads something you cannot see in full, so it cannot be yours.'], 'total is denied to members');
    await assert.rejects(gateway.call(copySharedElement, { params: { shareId: forViewer.id } }, cell.as(viewer)), { code: 'compile.calculation_invalid' });
    const copy = await gateway.call(copySharedElement, { params: { shareId: forEditor.id } }, cell.as(editor));
    assert.deepEqual([copy.elementKind, copy.name], ['calculation', 'Gross']);
    assert.notEqual(copy.id, vat.id);
    assert.ok((await gateway.call(readMyModel, {}, cell.as(editor))).calculations.some((c) => c.id === copy.id && c.name === 'Gross'));
    assert.deepEqual((await gateway.call(listMyShares, {}, cell.as(root))).made.filter((x) => x.elementId === vat.id)
      .map((x) => [x.to.kind === 'membership' ? x.to.membershipId : x.to.kind, x.state]).sort(),
    [[editor.membershipId, 'live'], [viewer.membershipId, 'live']].sort());
    assert.deepEqual(await gateway.call(removeMyShare, { params: { shareId: toEditor.shareId } }, cell.as(editor)), { removed: false }, 'not the editor\'s share');
    assert.deepEqual(await gateway.call(removeMyShare, { params: { shareId: toEditor.shareId } }, cell.as(root)), { removed: true });
    assert.ok(!(await gateway.call(listMyShares, {}, cell.as(editor))).withMe.some((x) => x.elementId === vat.id));
    assert.ok((await gateway.call(readMyModel, {}, cell.as(editor))).calculations.some((c) => c.id === copy.id), 'the copy stays theirs');
  });

  test('shared with a team, everyone in it and in the teams within it may copy it; with everyone, everyone may; as the sharing policy allows', async () => {
    const net = await gateway.call(saveMyCalculation, { body: { objectTypeId: invoice(), name: 'Net', recipe: { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 0.8 } } }, cell.as(root));
    const { rows: [top] } = await cell.migrate.query('select id from iam.scopes where organisation_id = $1 and parent_scope_id is null', [cell.org]);
    const kind = (await gateway.call(createScopeType, { body: { name: 'Team' } }, cell.as(root))).id;
    const finance = (await gateway.call(createScope, { body: { name: 'Finance', scopeTypeId: kind, parentScopeId: top.id } }, cell.as(root))).id;
    const payables = (await gateway.call(createScope, { body: { name: 'Payables', scopeTypeId: kind, parentScopeId: finance } }, cell.as(root))).id;
    await gateway.call(addScopeMember, { body: { membershipId: editor.membershipId, scopeId: payables } }, cell.as(root));
    const toFinance = { kind: 'scope' as const, scopeId: finance };
    const reached = async (who: typeof root) => (await gateway.call(listMyShares, {}, cell.as(who))).withMe.find((x) => x.elementId === net.id);
    // The organisation's policy names people alone until an administrator opens it, as for views.
    await assert.rejects(gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: net.id, to: toFinance } }, cell.as(root)),
      { code: 'compile.share_forbidden_by_policy' });
    await cell.migrate.query('update iam.organisations set view_sharing_policy = $2, org_wide_sharing_permitted = true where id = $1', [cell.org, 'open']);
    const team = await gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: net.id, to: toFinance } }, cell.as(root));
    assert.equal(team.shared, true);
    const forEditor = (await reached(editor))!;
    assert.deepEqual([forEditor.via, forEditor.usable], [toFinance, true], 'in Payables, within Finance');
    assert.equal(await reached(viewer), undefined, 'not in Finance');
    // With everyone: the viewer too.
    const everyone = await gateway.call(shareMyElement, { body: { elementKind: 'calculation', elementId: net.id, to: { kind: 'organisation' } } }, cell.as(root));
    assert.deepEqual((await reached(viewer))!.via, { kind: 'organisation' });
    // A stricter policy since: the team's and everyone's shares give nothing, listed to their maker as forbidden.
    await cell.migrate.query('update iam.organisations set view_sharing_policy = $2 where id = $1', [cell.org, 'explicit_only']);
    assert.equal(await reached(editor), undefined);
    await assert.rejects(gateway.call(copySharedElement, { params: { shareId: team.shareId } }, cell.as(editor)), { code: 'compile.share_unknown' });
    assert.deepEqual((await gateway.call(listMyShares, {}, cell.as(root))).made.filter((x) => x.elementId === net.id).map((x) => [x.to.kind, x.state]).sort(),
      [['organisation', 'forbidden_by_policy'], ['scope', 'forbidden_by_policy']]);
    await cell.migrate.query('update iam.organisations set view_sharing_policy = $2 where id = $1', [cell.org, 'open']);
    const copy = await gateway.call(copySharedElement, { params: { shareId: team.shareId } }, cell.as(editor));
    assert.equal(copy.name, 'Net');
    for (const shareId of [team.shareId, everyone.shareId]) assert.deepEqual(await gateway.call(removeMyShare, { params: { shareId } }, cell.as(root)), { removed: true });
    assert.equal(await reached(viewer), undefined);
    await cell.migrate.query('update iam.organisations set view_sharing_policy = $2, org_wide_sharing_permitted = false where id = $1', [cell.org, 'explicit_only']);
  });

  test('a metric shared brings the calculations it reads, under their own names where those are taken', async () => {
    const large = await gateway.call(saveMyCalculation, { body: { objectTypeId: invoice(), name: 'Over two hundred', recipe: { kind: 'compare', op: 'gt', a: prop('invoice', 'total'), number: 200 } } }, cell.as(root));
    const big = await gateway.call(saveMyMetric, { body: { objectTypeId: invoice(), name: 'Big share', definition: {
      description: 'The share of invoices over two hundred', measure: 'share', share: [{ propertyIdentityId: large.id, op: 'eq', value: true }], unit: 'percent', better: 'lower',
    } } }, cell.as(root));
    bigShare = big;
    // The editor already calls something of theirs on invoices "Over two hundred".
    await gateway.call(saveMyCalculation, { body: { objectTypeId: invoice(), name: 'Over two hundred', recipe: { kind: 'compare', op: 'gt', a: prop('invoice', 'total'), number: 250 } } }, cell.as(editor));
    await gateway.call(shareMyElement, { body: { elementKind: 'metric', elementId: big.id, to: { kind: 'membership', membershipId: editor.membershipId } } }, cell.as(root));
    const shared = (await gateway.call(listMyShares, {}, cell.as(editor))).withMe.find((x) => x.elementId === big.id)!;
    assert.deepEqual([shared.elementKind, shared.name, shared.says, shared.usable], ['metric', 'Big share', 'The share of invoices over two hundred', true]);
    const copy = await gateway.call(copySharedElement, { params: { shareId: shared.id } }, cell.as(editor));
    const model = await gateway.call(readMyModel, {}, cell.as(editor));
    const theirs = model.metrics.find((m) => m.id === copy.id)!;
    const brought = model.calculations.find((c) => c.name === 'Over two hundred (copy)')!;
    assert.ok(brought !== undefined, model.calculations.map((c) => c.name).join(', '));
    assert.deepEqual(theirs.definition.share.map((c) => c.propertyIdentityId), [brought.id], 'it reads their copy, never the sharer\'s');
  });

  test('a metric proposed to the organisation goes by the usual proposal; merged, theirs gives way to the organisation\'s', async () => {
    await assert.rejects(gateway.call(proposeMyMetric, { params: { metricId: bigShare.id } }, cell.as(root)), { code: 'compile.propose_calculation_first' });
    const open = await gateway.call(saveMyMetric, { body: { objectTypeId: invoice(), name: 'Open invoices', definition: {
      measure: 'count', where: [{ propertyIdentityId: prop('invoice', 'status'), op: 'eq', value: 'open' }], unit: 'count', better: 'lower',
    } } }, cell.as(root));
    const proposed = await gateway.call(proposeMyMetric, { params: { metricId: open.id } }, cell.as(root));
    assert.equal(proposed.apiName, 'open_invoices');
    await assert.rejects(gateway.call(proposeMyMetric, { params: { metricId: open.id } }, cell.as(root)), { code: 'compile.metric_proposed' });
    assert.equal((await gateway.call(readMyModel, {}, cell.as(root))).metrics.find((m) => m.id === open.id)!.proposalId, proposed.proposalId, 'theirs while it is decided');
    await gateway.call(approveProposal, { params: { proposalId: proposed.proposalId }, body: { permission: 'ontology.confirm' } }, cell.as(editor));
    await gateway.call(mergeProposal, { params: { proposalId: proposed.proposalId } }, keyed(editor));
    const organisation = (await gateway.call(getManifest, { query: {} }, cell.as(root))).metrics!.find((m) => m.apiName === 'open_invoices')!;
    assert.equal(organisation.displayName, 'Open invoices');
    const model = await gateway.call(readMyModel, {}, cell.as(root));
    assert.ok(!model.metrics.some((m) => m.id === open.id), 'theirs gave way to the organisation\'s');
    const { rows } = await cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' in ('personal_metric_proposed', 'personal_metric_adopted') order by seq`, [cell.org]);
    assert.deepEqual(rows.map((r) => r.event), ['personal_metric_proposed', 'personal_metric_adopted']);
  });

  test('a calculation, a name and a set proposed to the organisation go by the usual proposal; merged, each gives way to the organisation\'s', async () => {
    const decide = async (proposalId: string) => {
      await gateway.call(approveProposal, { params: { proposalId }, body: { permission: 'ontology.confirm' } }, cell.as(editor));
      await gateway.call(mergeProposal, { params: { proposalId } }, keyed(editor));
    };
    const invoiceType = async () => (await gateway.call(getManifest, { query: {} }, cell.as(root))).objectTypes.find((t) => t.id === invoice())!;
    const mine = () => gateway.call(readMyModel, {}, cell.as(root));

    // A calculation, and a metric of theirs reading it.
    const tax = await gateway.call(saveMyCalculation, { body: { objectTypeId: invoice(), name: 'Tax due', recipe: { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 0.2 } } }, cell.as(root));
    const owed = await gateway.call(saveMyMetric, { body: { objectTypeId: invoice(), name: 'Tax owed', definition: { measure: 'sum', propertyIdentityId: tax.id, unit: 'money', better: 'lower' } } }, cell.as(root));
    const calc = await gateway.call(proposeMyCalculation, { params: { calculationId: tax.id } }, cell.as(root));
    assert.equal(calc.apiName, 'tax_due');
    await assert.rejects(gateway.call(proposeMyCalculation, { params: { calculationId: tax.id } }, cell.as(root)), { code: 'compile.element_proposed' });
    await assert.rejects(gateway.call(proposeMyCalculation, { params: { calculationId: tax.id } }, cell.as(editor)), { code: 'compile.calculation_unknown' }, 'only its maker proposes it');
    assert.equal((await mine()).calculations.find((c) => c.id === tax.id)!.proposalId, calc.proposalId, 'theirs while it is decided');
    await decide(calc.proposalId);
    const computed = (await invoiceType()).properties.find((p) => p.apiName === 'tax_due')!;
    assert.ok(computed.computedFunctionVersionId !== null, 'a computed property of the organisation\'s');
    assert.equal(computed.displayName, 'Tax due');
    let model = await mine();
    assert.ok(!model.calculations.some((c) => c.id === tax.id), 'theirs gave way');
    assert.equal(model.metrics.find((m) => m.id === owed.id)!.definition.propertyIdentityId, computed.identityId, 'their metric reads the organisation\'s');
    // Worked out for a colleague who may see what it reads.
    const head = (await gateway.call(getManifest, { query: {} }, cell.as(root))).version.id;
    const worked = answer(await run(editor, { ...plan({ nodes: [{ objectTypeId: invoice() }], select: [prop('invoice', 'total'), computed.identityId].map((property) => ({ node: 0, property })) }),
      ontologyVersionId: head }));
    assert.ok(worked.page.objects.length > 0);
    assert.ok(worked.page.objects.every((o) => Math.abs(Number(o.values['tax_due']) - Number(o.values['total']) * 0.2) < 0.001), JSON.stringify(worked.page.objects[0]?.values));

    // A name of theirs becomes the organisation's.
    const named = await gateway.call(setMyName, { body: { elementKind: 'property', elementId: prop('invoice', 'status'), objectTypeId: invoice(), name: 'Stage' } }, cell.as(root));
    const name = await gateway.call(proposeMyName, { params: { nameId: named.id } }, cell.as(root));
    assert.equal(name.apiName, 'status', 'the same property, called otherwise');
    assert.equal((await mine()).names.find((n) => n.id === named.id)!.proposalId, name.proposalId);
    await decide(name.proposalId);
    assert.equal((await invoiceType()).properties.find((p) => p.identityId === prop('invoice', 'status'))!.displayName, 'Stage');
    assert.ok(!(await mine()).names.some((n) => n.id === named.id), 'theirs gave way: everyone calls it so now');

    // A link's names, read from each end, likewise.
    const linked = await gateway.call(setMyName, { body: { elementKind: 'link_type', elementId: link('supplier_invoices').id, name: 'Bills', reverseName: 'Billed by' } }, cell.as(root));
    const linkName = await gateway.call(proposeMyName, { params: { nameId: linked.id } }, cell.as(root));
    assert.equal(linkName.apiName, 'supplier_invoices');
    await decide(linkName.proposalId);
    const renamed = (await gateway.call(getManifest, { query: {} }, cell.as(root))).linkTypes.find((l) => l.id === link('supplier_invoices').id)!;
    assert.deepEqual([renamed.forwardName, renamed.reverseName, renamed.routes.length], ['Bills', 'Billed by', link('supplier_invoices').routes.length], 'its routes as they were');
    assert.ok(!(await mine()).names.some((n) => n.id === linked.id));

    // A set of conditions becomes a yes-or-no property of its type; a list of things is shared instead.
    const large = await gateway.call(saveObjectSet, { body: { name: 'Large invoices', definition: {
      kind: 'filter', base: { objectTypeId: invoice() }, predicate: { cel: 'object.total > 500.0', properties: [prop('invoice', 'total')] },
    } } }, keyed(root));
    const inModel = await gateway.call(addMySet, { body: { objectSetId: large.id } }, cell.as(root));
    const set = await gateway.call(proposeMySet, { params: { setId: inModel.id } }, cell.as(root));
    assert.equal(set.apiName, 'large_invoices');
    await decide(set.proposalId);
    const yesNo = (await invoiceType()).properties.find((p) => p.apiName === 'large_invoices')!;
    assert.deepEqual([yesNo.dataType, yesNo.computedFunctionVersionId !== null], ['boolean', true]);
    model = await mine();
    assert.ok(!model.sets.some((x) => x.id === inModel.id), 'the set left their model (the saved set stays)');
    const firstInvoice = answer(await run(root, plan({ nodes: [{ objectTypeId: invoice() }], select: [{ node: 0, property: prop('invoice', 'total') }] }))).page.objects[0]!.id;
    const listed = await gateway.call(saveObjectSet, { body: { name: 'Chosen invoices', definition: { kind: 'explicit', objectTypeId: invoice(), ids: [firstInvoice] } } }, keyed(root));
    const listInModel = await gateway.call(addMySet, { body: { objectSetId: listed.id } }, cell.as(root));
    await assert.rejects(gateway.call(proposeMySet, { params: { setId: listInModel.id } }, cell.as(root)), { code: 'compile.propose_list_set' });

    const { rows } = await cell.migrate.query(
      `select payload->>'event' as event from platform.outbox where organisation_id = $1 and payload->>'event' like 'personal_%_proposed' or payload->>'event' like 'personal_%_adopted' order by seq`, [cell.org]);
    for (const e of ['personal_calculation_proposed', 'personal_calculation_adopted', 'personal_name_proposed', 'personal_name_adopted', 'personal_set_proposed', 'personal_set_adopted']) {
      assert.ok(rows.some((r) => r.event === e), e);
    }
  });

  test('an object\'s own page shows the reader\'s own calculations of its type, worked out for it, where they may see what each reads', async () => {
    const head = (await gateway.call(getManifest, { query: {} }, cell.as(root))).version.id;
    const first = answer(await run(root, { ...plan({ nodes: [{ objectTypeId: invoice() }], select: [{ node: 0, property: prop('invoice', 'total') }] }), ontologyVersionId: head }))
      .page.objects[0]!;
    const open = async (who: typeof root) => {
      const out = await gateway.call(readMyObjectView, { body: { objectTypeId: invoice(), object: { objectId: first.id } } }, cell.as(who));
      assert.equal(out.outcome, 'object', JSON.stringify(out).slice(0, 300));
      return (out as { view: { properties: { identityId: string; apiName: string; value: unknown }[] } }).view;
    };
    const view = await open(root);
    const gross = view.properties.find((p) => p.identityId === vat.id);
    assert.ok(gross !== undefined, view.properties.map((p) => p.apiName).join(', '));
    assert.ok(Math.abs(Number(gross.value) - Number(first.values['total']) * 1.2) < 0.001, `${String(gross.value)} for ${String(first.values['total'])}`);
    assert.ok(view.properties.findIndex((p) => p.identityId === vat.id) < view.properties.findIndex((p) => p.identityId === prop('invoice', 'status')),
      'before the organisation\'s other properties, as Explore puts their columns');
    // The executor's own read carries none: it never reads a person's model.
    const plain = await gateway.call(readObjectView, { body: { objectTypeId: invoice(), object: { objectId: first.id } } }, cell.as(root));
    assert.ok(plain.outcome === 'object' && !plain.view.properties.some((p) => p.identityId === vat.id));
    // A calculation of theirs reading what a colleague may not see in full is left out for that colleague, the page still shown.
    await gateway.call(saveMyCalculation, { body: { objectTypeId: invoice(), name: 'Doubled', recipe: { kind: 'arithmetic', op: 'multiply', a: prop('invoice', 'total'), number: 2 } } },
      cell.as(viewer)).catch(() => undefined);
    const theirs = await open(viewer).catch(() => undefined);
    if (theirs !== undefined) assert.ok(!theirs.properties.some((p) => p.apiName === 'doubled'), 'they may not see the total in full');

    // D426: its one history across systems: what its systems date it, each part said read or not.
    const history = await gateway.call(readObjectHistory, { body: { objectTypeId: invoice(), objectId: first.id } }, cell.as(root));
    assert.equal(history.outcome, 'history');
    if (history.outcome !== 'history') return;
    // This cell runs no recognition service: its findings are said to be unread, the rest shown.
    assert.deepEqual([history.sources.dated, history.sources.captured, history.sources.actions, history.sources.findings], [true, 'unavailable', true, false]);
    const issued = history.entries.filter((e) => e.kind === 'dated' && e.property === 'Issued on');
    assert.ok(issued.length >= 1, JSON.stringify(history.entries.slice(0, 3)));
    assert.ok(history.sources.systems.length >= 1);
    assert.deepEqual((await gateway.call(readObjectHistory, { body: { objectTypeId: invoice(), objectId: crypto.randomUUID() } }, cell.as(root))).outcome, 'not_found');
  });
});

describe('D427: full-text search in Explore', () => {
  test('words are found in every text property the reader sees in full, any case, after merge; the words a parameter, never in the plan', async () => {
    const head = (await gateway.call(getManifest, { query: {} }, cell.as(root))).version.id;
    const invoiceType = (await gateway.call(getManifest, { query: {} }, cell.as(root))).objectTypes.find((t) => t.apiName === 'invoice')!;
    const texts = invoiceType.properties.filter((p) => p.dataType === 'string' && p.computedFunctionVersionId === null);
    const all = answer(await run(root, { ...plan({ nodes: [{ objectTypeId: invoiceType.id }], select: texts.map((p) => ({ node: 0, property: p.identityId })) }), ontologyVersionId: head }));
    const word = String(all.page.objects[0]!.values[texts[0]!.apiName]).split(/\s+/)[0]!.toUpperCase();
    const expected = all.page.objects.filter((o) => texts.some((p) => String(o.values[p.apiName] ?? '').toLowerCase().includes(word.toLowerCase()))).map((o) => o.id).sort();
    const found = await run(root, { ...plan({ nodes: [{ objectTypeId: invoiceType.id, text: { param: 'p1' } }], select: [{ node: 0, property: texts[0]!.identityId }] }), ontologyVersionId: head },
      { p1: word });
    assert.deepEqual(answer(found).page.objects.map((o) => o.id).sort(), expected, `the invoices holding "${word}" anywhere in their text`);
    assert.ok(expected.length > 0 && expected.length <= all.page.objects.length);
    const kept = await gateway.call(getCompiledPlan, { params: { planId: (found as { planId: string }).planId } }, cell.as(root));
    assert.ok(!JSON.stringify(kept.plan).includes(word), 'the words stay with the run, never in the plan');
    const linked = await run(root, { ...plan({ nodes: [{ objectTypeId: type('supplier').id }, { objectTypeId: invoiceType.id, text: { param: 'p1' } }],
      hops: [{ from: 0, to: 1, linkTypeId: link('supplier_invoices').id, routeId: link('supplier_invoices').routes[0]!.id }] }), ontologyVersionId: head }, { p1: word });
    assert.equal((linked as { refusal?: { code: string } }).refusal?.code, 'plan.text_root_only');
  });
});
