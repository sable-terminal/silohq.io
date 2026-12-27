// ENG-788, ENG-794: what a link's field name means, read by Silo's AI, used only where the link's records could have
// contradicted it, and put right by a person in one press.
//
// A people system, a buying system, a requests desk, a front desk and an estates register. Every reference's values are
// a person's key, so every link holds; only the names say what they mean. The background tests prove the values, then
// how each link's records behave is read, then Silo's AI is asked what each name means, sent the names only (never a
// value). A stand-in model answers as a careful reader would: approved_by surely names the approver, an asset's owner
// surely its owner, raised_by perhaps (not sure), and a visitor's badge_no not a person at all.
//
// People are hired and leave, numbered at random, so on any day most are not employed: orders, which are dated, could
// show whether their approvers were employed when they approved. Most were (some orders name someone else in error), not
// enough for the dates alone to settle it, enough not to contradict it: the AI's reading is used. The assets register
// keeps no dates, so nothing could check that owner means a person: however sure the AI is, it waits for a person, ready
// to confirm in one press. What the AI read is listed for anyone who may confirm the model to say Right or Wrong; Wrong
// stops the links being used at once.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { runPlan } from '../../src/contracts/executor/result.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { answerRelationshipQuestion, listRelationshipQuestions, listRelationships, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as modelGatewayService } from '../../src/routes/model-gateway/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';
import { asSchemaSays } from './modelReply.helper.ts';

/** mulberry32: the same records every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const r = seeded(794);
const pad = (n: number, w: number) => String(n).padStart(w, '0');
const person = (i: number) => `E${pad(i, 6)}`;
const date = (d: number) => new Date(Date.UTC(2020, 0, 1) + d * 86_400_000).toISOString().slice(0, 10);
// 300 people, each employed for a year or so at some time in six years, numbered at random.
const LIVES = Array.from({ length: 300 }, () => { const from = Math.floor(r() * 2_000); return { from, to: from + 250 + Math.floor(r() * 250) }; });
const PEOPLE = LIVES.map((l, i) => ({ employee_id: person(i + 1), full_name: `Person ${i + 1}`, hired_on: date(l.from), left_on: date(l.to) }));
const employed = (d: number) => LIVES.map((l, i) => ({ l, i })).filter(({ l }) => l.from <= d && d <= l.to).map(({ i }) => person(i + 1));
// Orders approved by someone employed that day, but for one in eight naming someone else in error.
const ORDERS = Array.from({ length: 600 }, (_, i) => {
  const d = 200 + Math.floor(r() * 2_000);
  const live = employed(d);
  return { order_no: `PO-${pad(i + 1, 5)}`, raised_on: date(d), approved_by: r() < 0.875 && live.length > 0 ? live[Math.floor(r() * live.length)]! : person(1 + Math.floor(r() * 300)) };
});
const REQUESTS = Array.from({ length: 400 }, (_, i) => ({ request_no: `RQ-${pad(i + 1, 5)}`, raised_by: person(((i * 7) % 300) + 1) }));
// Visitors' badges are numbered from one, like staff: a coincidence the values cannot tell from a link.
const VISITORS = Array.from({ length: 200 }, (_, i) => ({ visit_no: `V-${pad(i + 1, 5)}`, badge_no: person((i % 80) + 1) }));
const ASSETS = Array.from({ length: 90 }, (_, i) => ({ asset_tag: `A-${pad(i + 1, 5)}`, owner: person(((i * 11) % 300) + 1) }));

/** How the stand-in reads each name: as a careful reader would, from the name and the kind of record holding it. */
const READINGS: Record<string, { names: boolean; sure: boolean; role: string; reasons: string }> = {
  approved_by: { names: true, sure: true, role: 'approver', reasons: 'approved_by names the person who approved the order.' },
  raised_by: { names: true, sure: false, role: 'requester', reasons: 'Raised by is usually a person, but could be a system or a team.' },
  badge_no: { names: false, sure: false, role: 'visitor badge', reasons: 'A visitor\'s badge number is the badge given to the visitor, not a member of staff.' },
  owner: { names: true, sure: true, role: 'owner', reasons: 'An asset\'s owner is the person responsible for it.' },
};

let api: Server;
let modelServer: Server;
let dir: string;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const modelRequests: string[] = [];
// ENG-799: the model is down for its first requests, past what the gateway's own retries (three tries a call) ride out,
// so the first passes' readings fail.
let downFor = 9;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string, type = 'string', nullable = false) => ({ name, type, nullable });

async function connect(slug: string, objects: unknown[]): Promise<string> {
  const connector = await gateway.call(createConnector, { body: { slug, name: slug, provider: 'Example', sourceRoute: 'visual' } }, keyed(root));
  await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
    schemaVersion: '1', identity: { name: slug, provider: 'Example', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}/${slug}` }, protocol: { kind: 'rest' }, params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] }, objects,
  }) } }, keyed(root));
  let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: slug, owningScopeId: cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, cell.as(root));
  for (const move of ['probe', 'confirm', 'activate'] as const) {
    if (move === 'confirm') await cell.passConformance(connection.id);
    connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, cell.as(root));
  }
  assert.equal((await gateway.call(deriveAndApply, { body: { connectionId: connection.id } }, keyed(root))).outcome, 'applied');
  return connection.id;
}

const patterns = async (): Promise<PatternView[]> => (await gateway.call(listRelationships, { query: { limit: 500 } }, cell.as(root))).patterns;
const patternOf = async (holderField: string) => (await patterns()).find((p) => p.holder.field === holderField)!;
const asked = async () => gateway.call(listRelationshipQuestions, {}, cell.as(root));
type Asked = Awaited<ReturnType<typeof asked>>;

/** Orders and who approved them: across the approved_by link, whatever stands on it now. */
async function approvers() {
  const manifest: OntologyManifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
  const typeOf = (object: string) => manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.sourceObject === object))!;
  const prop = (object: string, name: string) => typeOf(object).properties.find((p) => p.apiName === name)!.identityId;
  const link = manifest.linkTypes.find((l) => l.routes.some((r) => r.foreignKeyField === 'approved_by'))!;
  return cell.client('compile').call(runPlan, {
    body: {
      plan: {
        schemaVersion: '1', ontologyVersionId: manifest.version.id,
        nodes: [{ objectTypeId: typeOf('orders').id, filters: [{ property: prop('orders', 'order_no'), op: 'in', value: { param: 'p0' } }] }, { objectTypeId: typeOf('employees').id, filters: [] }],
        hops: [{ from: 0, to: 1, linkTypeId: link.id, routeId: link.routes.find((r) => r.foreignKeyField === 'approved_by')!.id }],
        select: [{ node: 0, property: prop('orders', 'order_no') }, { node: 1, property: prop('employees', 'full_name') }], sort: [],
      },
      parameters: { p0: ['PO-00001', 'PO-00002'] }, trigger: 'structured', useCache: true,
    },
  }, cell.as(root));
}
const namedIn = (groups: Asked['read'], name: string) => groups.flatMap((g) => g.names).find((n) => n.name === name);

/** Waits for the background tests, then the AI's reading, to have reached every name. */
async function settled(): Promise<void> {
  const until = Date.now() + 90_000;
  for (;;) {
    const r = await asked();
    const all = [...r.questions, ...r.read].flatMap((g) => g.names);
    if (Object.keys(READINGS).every((name) => all.find((n) => n.name === name)?.ai !== undefined)) return;
    if (Date.now() > until) assert.fail(`the AI's readings did not arrive: ${JSON.stringify(all.map((n) => [n.name, n.ai]))}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/people/employees': PEOPLE, '/buying/orders': ORDERS, '/desk/requests': REQUESTS, '/front/visitors': VISITORS, '/estates/assets': ASSETS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  // The stand-in model: reads the numbered names it is sent and judges each as READINGS says.
  modelServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (downFor > 0) {
        downFor -= 1;
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"unavailable"}}');
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      modelRequests.push(text);
      const judgements = [...JSON.parse(text).messages.map((m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
        .matchAll(/(\d+)\. a field named \\?"([a-z_]+)\\?"/g)].map((m) => ({ index: Number(m[1]), ...(READINGS[m[2]!] ?? { names: false, sure: false, role: 'unknown', reasons: 'Not known.' }) }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        model: 'open-weights-test', choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(asSchemaSays({ judgements })) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 40 },
      }));
    });
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  dir = mkdtempSync(path.join(tmpdir(), 'silo-ai-meaning-'));
  const tokenFile = path.join(dir, 'token');
  writeFileSync(tokenFile, 'model-token\n');
  const routesFile = path.join(dir, 'routes.json');
  writeFileSync(routesFile, JSON.stringify([{
    role: 'compile_advanced', provider: 'self_hosted', endpoint: `http://127.0.0.1:${(modelServer.address() as AddressInfo).port}`, model: 'open-weights-test',
    region: 'uk-lon-1', zeroRetention: true, auth: { kind: 'bearer_file', file: tokenFile }, maxOutputTokens: 4096,
  }]));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  // The model gateway before the ontology: a service learns the addresses of those started before it.
  await cell.start(modelGatewayService, 'model-gateway', 'test_model_gateway' as never, { MODEL_ROUTES_FILE: routesFile });
  await cell.start(createOntologyService({ readingsRetryMs: [300, 300, 300, 300, 300, 300] }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  await connect('people', [{ name: 'employees', identifier: ['employee_id'], source: rest('/employees'),
    fields: [field('employee_id'), field('full_name'), field('hired_on', 'date'), field('left_on', 'date', true)] }]);
  await connect('buying', [{ name: 'orders', identifier: ['order_no'], source: rest('/orders'), fields: [field('order_no'), field('raised_on', 'date'), field('approved_by')] }]);
  await connect('desk', [{ name: 'requests', identifier: ['request_no'], source: rest('/requests'), fields: [field('request_no'), field('raised_by')] }]);
  await connect('front', [{ name: 'visitors', identifier: ['visit_no'], source: rest('/visitors'), fields: [field('visit_no'), field('badge_no')] }]);
  await connect('estates', [{ name: 'assets', identifier: ['asset_tag'], source: rest('/assets'), fields: [field('asset_tag'), field('owner')] }]);
  await settled();
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
  await new Promise<void>((resolve) => modelServer?.close(() => resolve()));
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
});

describe('what a link\'s name means, read by Silo\'s AI (ENG-788, ENG-794)', () => {
  const behaviourOf = async (id: string) => (await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
    `select meaning->'behaviour' as b from ontology.relationship_patterns where id = $1`, [id])).rows[0]?.b)) as { verdict: string; checked?: boolean } | null;

  test('a reading the AI is sure of, which the records could have contradicted and did not, is used, its authority the AI', async () => {
    const approved = await patternOf('approved_by');
    assert.deepEqual(await behaviourOf(approved.id).then((b) => [b?.verdict, b?.checked]), ['insufficient', true], 'the dates could tell, and neither settled nor contradicted it');
    assert.equal(approved.state, 'validated');
    assert.equal(approved.meaning.authority, 'ai');
    assert.equal(approved.meaning.established, true);
    assert.equal(approved.meaning.role, 'approver');
    const { read, questions } = await asked();
    const listed = namedIn(read, 'approved_by');
    assert.ok(listed !== undefined, 'approved_by is listed under what Silo settled');
    assert.deepEqual({ names: listed.ai?.names, sure: listed.ai?.sure, role: listed.ai?.role }, { names: true, sure: true, role: 'approver' });
    assert.equal(namedIn(questions, 'approved_by'), undefined, 'and is not asked about');
  });

  test('ENG-794: however sure the AI is, where nothing in the records could check it, it waits for a person, ready to confirm', async () => {
    const owner = await patternOf('owner');
    assert.equal(owner.meaning.established, false, 'not used on the AI\'s word alone');
    assert.notEqual(owner.meaning.authority, 'ai');
    const { questions, read } = await asked();
    assert.equal(namedIn(read, 'owner'), undefined);
    assert.deepEqual(namedIn(questions, 'owner')?.ai, { names: true, sure: true, role: 'owner', reasons: READINGS['owner']!.reasons }, 'asked, with the AI\'s reading to confirm');
  });

  test('a reading the AI is not sure of, and one it reads as not naming the record, wait for a person, the reading shown', async () => {
    const { questions, read } = await asked();
    for (const name of ['raised_by', 'badge_no']) {
      const p = await patternOf(name);
      assert.equal(p.meaning.established, false, `${name} is not used as fact`);
      assert.notEqual(p.meaning.authority, 'ai');
      assert.equal(namedIn(read, name), undefined);
    }
    assert.deepEqual(namedIn(questions, 'raised_by')?.ai, { names: true, sure: false, role: READINGS['raised_by']!.role, reasons: READINGS['raised_by']!.reasons });
    assert.equal(namedIn(questions, 'badge_no')?.ai?.names, false);
  });

  test('ENG-799: a reading the model could not make (it was down) is made by a pass asked for later, with no new connection', async () => {
    assert.equal(downFor, 0, 'the model was down for the first calls');
    const followUps = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select status, session_id from platform.background_jobs where kind = 'relationship_tests' and subject->>'readings' = 'true'`)).rows);
    assert.ok(followUps.length >= 1, 'a follow-up pass was asked for');
    assert.ok(followUps.some((j) => j.status === 'succeeded'), JSON.stringify(followUps));
    assert.ok(followUps.every((j) => j.session_id === null), 'outside the session: it may run after its asker has signed out');
  });

  test('the model is sent the names and kinds of record only: never a value', () => {
    assert.ok(modelRequests.length >= 1);
    const sent = modelRequests.join('\n');
    assert.match(sent, /approved_by/);
    for (const value of [person(1), person(13), 'PO-00001', 'V-00001', 'A-00001', 'Person 1', PEOPLE[0]!.hired_on]) assert.ok(!sent.includes(value), `${value} was not sent`);
  });

  test('each reading is recorded as evidence and audited', async () => {
    const approved = await patternOf('approved_by');
    const evidence = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select kind, outcome, method, statement from ontology.relationship_evidence where pattern_id = $1 and kind = 'ai'`, [approved.id])).rows);
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0]!.outcome, 'supports');
    assert.equal(evidence[0]!.method, 'ai_meaning');
    const raised = await patternOf('raised_by');
    const unsure = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select outcome from ontology.relationship_evidence where pattern_id = $1 and kind = 'ai'`, [raised.id])).rows);
    assert.deepEqual(unsure.map((e) => e.outcome), ['insufficient']);
    const audited = await inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
      `select count(*)::int as n from platform.outbox where organisation_id = $1 and event = 'audit_event' and payload->>'event' = 'relationship_meaning_read'`, [cell.org])).rows[0]!.n as number);
    assert.ok(audited >= 1);
  });

  test('an answer across a link the AI read says so, naming the link a person may say is wrong from the answer', async () => {
    const out = await approvers();
    assert.equal(out.outcome, 'answer', JSON.stringify(out).slice(0, 400));
    if (out.outcome !== 'answer') return;
    const hop = (out.result.lineage.find((l) => l.node === 1)!).route[0]!;
    assert.equal(hop.meaning?.authority, 'ai');
    assert.equal(hop.meaning?.role, 'approver');
    assert.equal(hop.patternId, (await patternOf('approved_by')).id);
  });

  test('a person says a reading is wrong in one press: its links are no longer used, and it is not read again', async () => {
    const { read } = await asked();
    const group = read.find((g) => g.names.some((n) => n.name === 'approved_by'))!;
    const named = group.names.find((n) => n.name === 'approved_by')!;
    const r = await gateway.call(answerRelationshipQuestion, { body: { target: group.target, name: named.name, answer: 'no', patternIds: named.links.map((l) => l.patternId) } }, keyed(root));
    assert.equal(r.decided, named.links.length);
    const p = await patternOf('approved_by');
    assert.equal(p.state, 'rejected');
    assert.equal(p.meaning.established, false);
    assert.equal(namedIn((await asked()).read, 'approved_by'), undefined);
    // At once: the same question, which was kept, is refused across the link rather than answered from what was kept.
    const again = await approvers();
    assert.equal(again.outcome, 'refusal', JSON.stringify(again).slice(0, 400));
  });

  test('a person confirms a reading that waited in one press: the link is confirmed in their name, with the AI\'s role', async () => {
    const { questions } = await asked();
    const group = questions.find((g) => g.names.some((n) => n.name === 'owner'))!;
    const named = group.names.find((n) => n.name === 'owner')!;
    await gateway.call(answerRelationshipQuestion, {
      body: { target: group.target, name: named.name, answer: 'yes', meaning: named.ai!.role, patternIds: named.links.map((l) => l.patternId) },
    }, keyed(root));
    const p = await patternOf('owner');
    assert.equal(p.state, 'confirmed');
    assert.equal(p.meaning.authority, 'person');
    assert.equal(p.meaning.role, 'owner');
  });
});
