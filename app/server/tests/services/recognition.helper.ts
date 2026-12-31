// Shared by the recognition and simulation tests: a cell with the query path (ontology,
// connect-runtime, pushdown-compiler, planner, executor), model-gateway against a fake
// model, metering, notify, and recognition or simulation, over a fake REST API holding two
// systems (crm and erp) whose suppliers resolve by registration, plus orders, deliveries,
// notes and events in crm.

import type { SiloStoreChannel } from '../../src/services/connect-runtime/siloStore.service.ts';
import type { SeriesStoreChannel } from '../../src/services/connect-runtime/seriesStore.service.ts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { grantAllowance } from '../../src/contracts/metering/allowance.contract.ts';
import { putLinkType, putObjectType } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import type { ServiceDefinition } from '../../src/infra/service.infra.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createMeteringService } from '../../src/routes/metering/index.route.ts';
import { service as modelGatewayService } from '../../src/routes/model-gateway/index.route.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import { service as ontologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import type { ServiceName } from '../../src/config/service.config.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { createConnectCell, doc, type CellKeys, type ConnectCell, type EmailedLink, type Signed } from './connect.helper.ts';
import { asSchemaSays } from './modelReply.helper.ts';

export const SUPPLIERS = [
  // id, name, registration, rating, email, region
  { id: 's01', name: 'Acme Ltd', reg_no: 'R01', rating: 10, email: 'a@x.test', region: 'north' },
  { id: 's02', name: 'Brill plc', reg_no: 'R02', rating: 11, email: 'b@x.test', region: 'south' },
  { id: 's03', name: 'Cobalt', reg_no: 'R03', rating: 12, email: 'c@x.test', region: 'north' },
  { id: 's04', name: 'Delta', reg_no: 'R04', rating: 10, email: 'd@x.test', region: 'east' },
  { id: 's05', name: 'Echo', reg_no: 'R05', rating: 11, email: 'e@x.test', region: 'south' },
  { id: 's06', name: 'Foxtrot', reg_no: 'R06', rating: 12, email: 'f@x.test', region: 'north' },
  { id: 's07', name: 'Golf', reg_no: 'R07', rating: 10, email: 'g@x.test', region: 'west' },
  { id: 's08', name: 'Hotel', reg_no: 'R08', rating: 11, email: 'h@x.test', region: 'west' },
  { id: 's09', name: 'India', reg_no: 'R09', rating: 12, email: 'shared@x.test', region: 'east' },
  { id: 's10', name: 'Juliet', reg_no: 'R10', rating: 10, email: 'shared@x.test', region: 'south' },
  { id: 's11', name: 'Kilo', reg_no: 'R11', rating: 95, email: null, region: 'north' },
  { id: 's12', name: 'Lima', reg_no: null, rating: 11, email: 'l@x.test', region: 'east' },
];
/** The erp's names differ from crm's for the first five: five disagreements on name. */
export const VENDORS = SUPPLIERS.filter((s) => s.reg_no !== null).map((s, i) => ({
  code: `V${s.id.slice(1)}`, vendor_name: i < 5 ? `${s.name} (erp)` : s.name, registration: s.reg_no,
}));
export const ORDERS = [
  { id: 'o1', supplier_id: 's01', units: 4 }, { id: 'o2', supplier_id: 's01', units: 3 }, { id: 'o3', supplier_id: 's02', units: 5 },
  { id: 'o4', supplier_id: 's03', units: 2 },
];
export const DELIVERIES = [{ id: 'd1', order_id: 'o1' }, { id: 'd2', order_id: 'o1' }, { id: 'd3', order_id: 'o3' }];
export const NOTES = [{ id: 'n1', order_id: 'o1' }];
export const EVENTS = Array.from({ length: 80 }, (_, i) => ({ id: `e${i + 1}`, kind: 'tick' }));
/** More resources a test adds to the fake API before the cell starts (a list to screen against, D307), by path. */
export const EXTRA_ROWS: Record<string, unknown[]> = {};
/** ENG-839: a model reply that never comes: the stand-in drops the connection, as a model not reached would. */
export const DROP_CONNECTION = Symbol('drop the connection');

export interface RecognitionCell {
  cell: ConnectCell;
  gateway: ServiceClient;
  root: Signed;
  editor: Signed;
  viewer: Signed;
  crm: string;
  erp: string;
  /** The fake API's base URL (bearer tok_valid). */
  apiUrl: string;
  manifest: OntologyManifest;
  modelRequests: { body: any }[];
  modelReplies: unknown[];
  /** Make a path of the fake API answer 503. */
  failing: Set<string>;
  type(apiName: string): OntologyManifest['objectTypes'][number];
  prop(typeName: string, apiName: string): string;
  link(apiName: string): OntologyManifest['linkTypes'][number];
  keyed(who: Signed): ReturnType<ConnectCell['as']>;
  /** D389: the texts each embedding request carried. */
  embedRequests: string[][];
  close(): Promise<void>;
}

/** D389: the stand-in's embedding: each word of three letters or more counted at a place of its own, the vector made unit length. */
export function wordVector(text: string): number[] {
  const v = new Array<number>(1536).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []) {
    let h = 0;
    for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) % 1536;
    v[h]! += 1;
  }
  const norm = Math.sqrt(v.reduce((n, x) => n + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export async function startRecognitionCell(services: {
  definition: ServiceDefinition; name: ServiceName; /** Its database role, where not the app's (audit's, the relay's). */ role?: string;
  /** A service's settings; or, where they name the cell's own databases (a migration login), made from the cell as it starts. */
  env?: Record<string, string> | ((cell: ConnectCell) => Record<string, string>);
}[],
  options: {
    siloStore?: SiloStoreChannel; seriesStore?: SeriesStoreChannel; executorEnv?: Record<string, string>; extraRoutes?: Record<string, unknown>[];
    /** The model gateway's own settings beside its routes: a metadata host for a Vertex AI route, a longer request bound (npm run try). */
    modelGatewayEnv?: Record<string, string>;
    /** Fixed service ports from here, so every service knows every other (createConnectCell portBase; npm run try). */
    portBase?: number;
    /**
     * npm run try keeps its data: databases that outlive the run and the secrets they need (createConnectCell keep, keys),
     * and the fake systems on a fixed port, as crm's and erp's connections name it. Reused, acme is found as an earlier
     * run left it, not made again.
     */
    keep?: { name: string; reuse: boolean }; keys?: CellKeys; apiPort?: number;
    /**
     * The executor's and runtime's row bounds: the tests' small ones unless given. npm run try gives a
     * cell's own (none): a mailbox's first page of 100 threads ran past the tests' 50 and Gmail's threads were dropped.
     */
    bounds?: Record<string, string>;
    /** Roles the stand-in model also answers, beside recognition, extraction and the AI FDE (compile's, for Studio's drafting). */
    standInRoles?: string[];
    /** D389: an embedding route on the stand-in model (vectors of the text's words). */
    embeddings?: boolean;
    /** ENG-760: each link auth would have emailed (createConnectCell onEmailed; npm run try shows them). */
    onEmailed?: (email: EmailedLink) => void;
    /** ENG-783: connect-runtime's own settings beyond the bounds (npm run try: the Silo Agent's endpoint). */
    connectRuntimeEnv?: Record<string, string>;
    /** ENG-852: settings every service is given (npm run try: SILO_APP_ORIGIN, the address its links take a person to). */
    deployment?: Record<string, string>;
    /** ENG-782: services auth calls, started before it (billing, in npm run try with its stand-in provider). */
    early?: Parameters<typeof createConnectCell>[0] extends infer O ? O extends { early?: infer E } ? E : never : never;
  } = {}): Promise<RecognitionCell> {
  const failing = new Set<string>();
  const api: Server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    if (failing.has(url.pathname)) { res.statusCode = 503; res.end('{}'); return; }
    const rows: Record<string, unknown[]> = {
      '/v1/suppliers': SUPPLIERS, '/v1/vendors': VENDORS, '/v1/orders': ORDERS, '/v1/deliveries': DELIVERIES, '/v1/notes': NOTES, '/v1/events': EVENTS,
      ...EXTRA_ROWS,
    };
    // The orders resource takes ids (comma-separated), as its manifest declares: a read by key.
    const ids = url.searchParams.get('ids')?.split(',');
    const found = (rows[url.pathname] ?? []) as { id: string }[];
    res.end(JSON.stringify({ results: ids === undefined ? found : found.filter((r) => ids.includes(String(r.id))) }));
  });
  await new Promise<void>((resolve) => api.listen(options.apiPort ?? 0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${(api.address() as { port: number }).port}`;

  const modelRequests: { body: any }[] = [];
  const embedRequests: string[][] = [];
  const modelReplies: unknown[] = [];
  const modelServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      // D389: embeddings, where asked: a vector of the text's words, so texts sharing words are near.
      if (req.url === '/v1/embeddings') {
        const texts = (Array.isArray(body.input) ? body.input : [body.input]) as string[];
        embedRequests.push(texts);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: texts.map((t, index) => ({ index, embedding: wordVector(t) })), model: 'embedding-test', usage: { prompt_tokens: texts.length * 10 } }));
        return;
      }
      modelRequests.push({ body });
      // A reply may be made from the request (D381: values read from the records it was sent).
      const next = modelReplies.shift();
      // ENG-839: the model not reached (its connection dropped before any reply).
      if (next === DROP_CONNECTION) {
        req.socket.destroy();
        return;
      }
      const output = typeof next === 'function' ? (next as (request: unknown) => unknown)(body) : next ?? { ranking: [] };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: 'open-weights-test', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(asSchemaSays(output)) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 40 },
      }));
    });
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  const dir = mkdtempSync(path.join(tmpdir(), 'silo-recognition-'));
  const tokenFile = path.join(dir, 'token');
  writeFileSync(tokenFile, 'model-token\n');
  const routesFile = path.join(dir, 'routes.json');
  // The stand-in model answers each role a caller does not route itself (npm run try routes extraction to Gemini, D381).
  const routed = new Set((options.extraRoutes ?? []).map((r) => r['role']));
  writeFileSync(routesFile, JSON.stringify([...['recognition', 'document_extraction', 'fde', ...(options.standInRoles ?? [])].filter((role) => !routed.has(role)).map((role) => ({
    role, provider: 'self_hosted', endpoint: `http://127.0.0.1:${(modelServer.address() as { port: number }).port}`, model: 'open-weights-test',
    region: 'uk-lon-1', zeroRetention: true, auth: { kind: 'bearer_file', file: tokenFile }, maxOutputTokens: 4096,
  })), ...(options.embeddings === true && !routed.has('embedding') ? [{
    role: 'embedding', provider: 'self_hosted', endpoint: `http://127.0.0.1:${(modelServer.address() as { port: number }).port}`, model: 'embedding-test',
    region: 'uk-lon-1', zeroRetention: true, auth: { kind: 'bearer_file', file: tokenFile }, dimensions: 1536, embedBatch: 50,
  }] : []), ...(options.extraRoutes ?? [])]));

  const cell = await createConnectCell({
    ...(options.portBase === undefined ? {} : { portBase: options.portBase }),
    ...(options.keep === undefined ? {} : { keep: options.keep }), ...(options.keys === undefined ? {} : { keys: options.keys }),
    ...(options.onEmailed === undefined ? {} : { onEmailed: options.onEmailed }),
    ...(options.early === undefined ? {} : { early: options.early }),
    ...(options.deployment === undefined ? {} : { deployment: options.deployment }),
  });
  const bounds = options.bounds ?? { EXECUTOR_MAX_ROWS_PER_SOURCE_STEP: '50', EXECUTOR_MAX_RESULT_ROWS: '1000' };
  await cell.start(ontologyService, 'ontology', 'test_app');
  await cell.start(createConnectRuntimeService({
    ...(options.siloStore === undefined ? {} : { siloStore: options.siloStore }), ...(options.seriesStore === undefined ? {} : { seriesStore: options.seriesStore }),
  }), 'connect-runtime', 'test_app', { ...bounds, ...options.connectRuntimeEnv });
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(modelGatewayService, 'model-gateway', 'test_model_gateway' as never, { MODEL_ROUTES_FILE: routesFile, ...options.modelGatewayEnv });
  await cell.start(createMeteringService(), 'metering', 'test_app', { DURABLE_BUS: 'jetstream', NATS_DURABLE_URL: LOCAL.natsUrl });
  await cell.start(createNotifyService(), 'notify', 'test_app', { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://app.test/' });
  // The executor resolves objects of a type held in two systems through the entity graph.
  await cell.start(resolutionService, 'resolution', 'test_app');
  // The object view lists the Action types targeting an object (34.5): actions runs before the executor, as in production.
  await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app', bounds);
  // A service learns the addresses of those started before it: executorEnv names one started later.
  await cell.start(executorService, 'executor', 'test_app', { ...bounds, ...options.executorEnv });
  for (const s of services) await cell.start(s.definition, s.name, (s.role ?? 'test_app') as 'test_app', typeof s.env === 'function' ? s.env(cell) : s.env);
  const gateway = cell.client('gateway');
  const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
  const type = (apiName: string) => manifest.objectTypes.find((t) => t.apiName === apiName)!;
  const made = (root: Signed, editor: Signed, viewer: Signed, crm: string, erp: string, manifest: OntologyManifest): RecognitionCell => ({
    cell, gateway, root, editor, viewer, crm, erp, apiUrl: baseUrl, manifest, modelRequests, modelReplies, embedRequests, failing, keyed,
    type,
    prop: (typeName, apiName) => type(typeName).properties.find((p) => p.apiName === apiName)!.identityId,
    link: (apiName) => manifest.linkTypes.find((l) => l.apiName === apiName)!,
    async close() {
      await cell.close();
      api.close();
      modelServer.close();
      rmSync(dir, { recursive: true, force: true });
    },
  });
  let manifest: OntologyManifest;

  if (cell.h.reused) {
    // As an earlier run left it: acme's three people signed in again (one whose password has been
    // changed is not, and is not needed: they only made what is already here), its two systems found by name.
    const signedIn = async (email: string): Promise<Signed> => cell.signIn(email).catch(() => ({ membershipId: '', sessionId: '', mfa: '' }));
    const root = await signedIn('root@acme.example');
    const named = async (name: string) => (await inTx(cell.app, { orgId: cell.org }, () =>
      cell.app.query<{ id: string }>('select id from connect.connections where name = $1 order by created_at limit 1', [name]))).rows[0]?.id ?? '';
    manifest = root.sessionId === '' ? { objectTypes: [], linkTypes: [] } as unknown as OntologyManifest : await gateway.call(getManifest, { query: {} }, cell.as(root));
    return made(root, await signedIn('editor@acme.example'), await signedIn('viewer@acme.example'), await named('crm'), await named('erp'), manifest);
  }

  const root = await cell.signIn('root@acme.example');
  const editor = await cell.member('editor@acme.example', 'Super admin');
  const viewer = await cell.member('viewer@acme.example', 'Member');
  const source = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: 'results' } });
  const field = (name: string, type = 'string', nullable = true) => ({ name, type, nullable });

  const activate = async (slug: string, objects: unknown[]) => {
    const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
    await gateway.call(createManifestVersion, {
      params: { connectorId: connector.id },
      body: {
        document: doc({
          schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl },
          protocol: { kind: 'rest' }, auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
        }),
      },
    }, keyed(root));
    let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
    }
    return connection.id;
  };
  const crm = await activate('crm', [
    { name: 'suppliers', identifier: ['id'], source: source('/v1/suppliers'),
      fields: [field('id', 'string', false), field('name'), field('reg_no'), field('rating', 'integer'), field('email'), field('region')] },
    { name: 'orders', identifier: ['id'], source: source('/v1/orders'), fields: [field('id', 'string', false), field('supplier_id'), field('units', 'integer')],
      relationships: [{ field: 'supplier_id', targetObject: 'suppliers', targetField: 'id', kind: 'foreign_key' }],
      pushdown: { filters: [{ field: 'id', ops: ['eq', 'in'], patch: { cel: 'op == "in" ? {"query": {"ids": value.join(",")}} : {"query": {"ids": string(value)}}' } }] } },
    { name: 'deliveries', identifier: ['id'], source: source('/v1/deliveries'), fields: [field('id', 'string', false), field('order_id')],
      relationships: [{ field: 'order_id', targetObject: 'orders', targetField: 'id', kind: 'foreign_key' }] },
    { name: 'notes', identifier: ['id'], source: source('/v1/notes'), fields: [field('id', 'string', false), field('order_id')],
      relationships: [{ field: 'order_id', targetObject: 'orders', targetField: 'id', kind: 'foreign_key' }] },
    { name: 'events', identifier: ['id'], source: source('/v1/events'), fields: [field('id', 'string', false), field('kind')] },
  ]);
  const erp = await activate('erp', [
    { name: 'vendors', identifier: ['code'], source: source('/v1/vendors'), fields: [field('code', 'string', false), field('vendor_name'), field('registration')] },
  ]);

  const branch = await gateway.call(openBranch, { body: { name: 'estate' } }, keyed(editor));
  const put = (apiName: string, body: object) => gateway.call(putObjectType, { params: { branchId: branch.id, apiName }, body: body as never }, keyed(editor));
  const m = (connectionId: string, sourceObject: string, fieldPath: string) => ({ connectionId, sourceObject, fieldPath });
  await put('supplier', {
    displayName: 'Supplier', pluralName: 'Suppliers',
    contributingObjects: [{ connectionId: crm, sourceObject: 'suppliers', identifierFieldPath: 'id' }, { connectionId: erp, sourceObject: 'vendors', identifierFieldPath: 'code' }],
    properties: [
      { apiName: 'name', displayName: 'Name', dataType: 'string', mappings: [m(crm, 'suppliers', 'name'), m(erp, 'vendors', 'vendor_name')] },
      { apiName: 'registration', displayName: 'Registration', dataType: 'string', mappings: [m(crm, 'suppliers', 'reg_no'), m(erp, 'vendors', 'registration')] },
      { apiName: 'rating', displayName: 'Rating', dataType: 'integer', mappings: [m(crm, 'suppliers', 'rating')] },
      { apiName: 'email', displayName: 'Email', dataType: 'string', mappings: [m(crm, 'suppliers', 'email')] },
      { apiName: 'region', displayName: 'Region', dataType: 'string', mappings: [m(crm, 'suppliers', 'region')] },
    ],
    title: 'name', matchKeys: [{ property: 'registration', normalisation: 'value.trim()' }],
  });
  // Named as people call them (Delivery, Deliveries; Supplier for supplier_id), as the derivation names what it proposes.
  for (const [apiName, object, extra, display, plural, extraName] of [['order', 'orders', 'supplier_id', 'Order', 'Orders', 'Supplier'],
    ['delivery', 'deliveries', 'order_id', 'Delivery', 'Deliveries', 'Order'], ['note', 'notes', 'order_id', 'Note', 'Notes', 'Order']] as const) {
    await put(apiName, {
      displayName: display, pluralName: plural, contributingObjects: [{ connectionId: crm, sourceObject: object, identifierFieldPath: 'id' }],
      properties: [
        { apiName: `${apiName}_id`, displayName: 'Reference', dataType: 'string', mappings: [m(crm, object, 'id')] },
        { apiName: extra, displayName: extraName, dataType: 'string', mappings: [m(crm, object, extra)] },
        ...(apiName === 'order' ? [{ apiName: 'units', displayName: 'Units', dataType: 'integer', mappings: [m(crm, 'orders', 'units')] }] : []),
      ],
      primaryKey: `${apiName}_id`, title: `${apiName}_id`,
    });
  }
  await put('event', {
    displayName: 'Event', pluralName: 'Events', contributingObjects: [{ connectionId: crm, sourceObject: 'events', identifierFieldPath: 'id' }],
    properties: [{ apiName: 'event_id', displayName: 'Id', dataType: 'string', mappings: [m(crm, 'events', 'id')] },
      { apiName: 'kind', displayName: 'Kind', dataType: 'string', mappings: [m(crm, 'events', 'kind')] }],
    primaryKey: 'event_id', title: 'event_id',
  });
  // Named as people say them: a supplier's orders, an order's supplier.
  const linkType = (apiName: string, from: string, to: string, sourceObject: string, fk: string, forwardName: string, reverseName: string) => gateway.call(putLinkType, {
    params: { branchId: branch.id, apiName },
    body: { forwardName, reverseName, from, to, cardinality: 'one_to_many',
      routes: [{ connectionId: crm, sourceObject, foreignKeyField: fk, referencedField: 'id', origin: 'declared_fk' }], defaultRoute: 0 },
  }, keyed(editor));
  await linkType('supplier_orders', 'supplier', 'order', 'orders', 'supplier_id', 'Orders', 'Supplier');
  await linkType('order_deliveries', 'order', 'delivery', 'deliveries', 'order_id', 'Deliveries', 'Order');
  await linkType('order_notes', 'order', 'note', 'notes', 'order_id', 'Notes', 'Order');
  const proposal = await gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Estate' } }, keyed(editor));
  await gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, cell.as(root));
  await gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed(root));
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));

  // What billing writes from a verified subscription, so simulations can be charged.
  const subscription = uuidv7();
  await inTx(cell.app, { orgId: cell.org }, async () => {
    await cell.app.query(
      `insert into billing.subscriptions (id, organisation_id, plan, seat_count, term, stripe_customer_id, stripe_subscription_id,
         current_period_start, current_period_end, status)
       values ($1, $2, 'business', 10, 'annual', 'cus_r', $3, now() - interval '1 day', now() + interval '29 days', 'active')`,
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
  // A first allowance is prorated to what is left of the calendar month. Tests count on the
  // whole of it, whatever the date they run on.
  await inTx(cell.app, { orgId: cell.org }, async () => {
    await cell.app.query(`update billing.token_allowances set tokens_granted = 1000 where organisation_id = $1`, [cell.org]);
    await cell.app.query(`update billing.simulation_allowances set simulations_granted = 5 where organisation_id = $1`, [cell.org]);
  });

  return made(root, editor, viewer, crm, erp, manifest);
}

/**
 * D399: forgets what Silo's AI read from texts in this organisation (the gateway keeps it while results are kept), so a
 * test counting what is sent to the model starts from nothing read.
 */
export async function forgetAiReads(organisationId: string): Promise<void> {
  const { createClient } = await import('redis');
  const client = createClient({ url: `${LOCAL.redisUrl}/1` });
  await client.connect();
  try {
    for await (const keys of client.scanIterator({ MATCH: `res:{${organisationId}}:airead:*`, COUNT: 500 })) {
      const batch = Array.isArray(keys) ? keys : [keys];
      if (batch.length > 0) await client.del(batch);
    }
  } finally {
    await client.quit();
  }
}
