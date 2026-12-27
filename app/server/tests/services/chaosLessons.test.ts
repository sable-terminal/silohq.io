// ENG-800: C.H.A.O.S learns from a few answers and applies what it learned to the rest.
//
// A people system; a buying system whose orders name the person who approved them (approved_by) and who raised them
// (raised_by); a front desk whose visits give a badge numbered like staff (badge_no, which names no person) and the host
// under the people system's own key name (employee_id, a person). Every value of every reference is a person's key, so
// every link holds; nothing keeps a date, so nothing in the records can check a name. Silo asks a few questions first.
// A Yes teaches it fields of that name holding that key, and a system connected later with the same name is read so with
// no one asked; a No teaches it the front desk holds look-alike codes, so its other unchecked names wait for a person; an
// answer about some of a name's fields teaches nothing about the name; a lesson forgotten is undone.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { answerRelationshipQuestion, forgetRelationshipLesson, listRelationshipQuestions, listRelationships, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const person = (i: number) => `E${pad(i, 6)}`;
const PEOPLE = Array.from({ length: 300 }, (_, i) => ({ employee_id: person(i + 1), full_name: `Person ${i + 1}` }));
const ORDERS = Array.from({ length: 400 }, (_, i) => ({ order_no: `PO-${pad(i + 1, 5)}`, approved_by: person(((i * 13) % 40) + 1), raised_by: person(((i * 7) % 300) + 1) }));
const VISITS = Array.from({ length: 200 }, (_, i) => ({ visit_no: `V-${pad(i + 1, 5)}`, badge_no: person((i % 80) + 1), employee_id: person(((i * 11) % 300) + 1) }));
const TICKETS = Array.from({ length: 150 }, (_, i) => ({ ticket_no: `T-${pad(i + 1, 5)}`, approved_by: person(((i * 17) % 60) + 1) }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string) => ({ name, type: 'string', nullable: false });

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
const patternIn = async (object: string, holderField: string) => (await patterns()).find((p) => p.holder.object === object && p.holder.field === holderField);
const asked = async () => gateway.call(listRelationshipQuestions, {}, cell.as(root));
type Asked = Awaited<ReturnType<typeof asked>>;
const namedIn = (groups: Asked['questions'], name: string) => groups.flatMap((g) => g.names.map((n) => ({ q: g, n }))).find((x) => x.n.name === name);

/** Waits until the condition holds, or fails saying what it waited for. */
async function until(what: string, ok: () => Promise<boolean>, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (await ok()) return;
    if (Date.now() > end) assert.fail(`waited for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}
const validated = (object: string, field: string) => async () => (await patternIn(object, field))?.state === 'validated';
const outboxCount = async (event: string) => inTx(cell.app, { orgId: cell.org }, async () => (await cell.app.query(
  `select count(*)::int as n from platform.outbox where organisation_id = $1 and event = 'audit_event' and payload->>'event' = $2`, [cell.org, event])).rows[0]!.n as number);

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({ '/people/employees': PEOPLE, '/buying/orders': ORDERS, '/front/visits': VISITS, '/service/tickets': TICKETS } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  await cell.start(createOntologyService(), 'ontology', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  await connect('people', [{ name: 'employees', identifier: ['employee_id'], source: rest('/employees'), fields: [field('employee_id'), field('full_name')] }]);
  await connect('buying', [{ name: 'orders', identifier: ['order_no'], source: rest('/orders'), fields: [field('order_no'), field('approved_by'), field('raised_by')] }]);
  await connect('front', [{ name: 'visits', identifier: ['visit_no'], source: rest('/visits'), fields: [field('visit_no'), field('badge_no'), field('employee_id')] }]);
  for (const [o, f] of [['orders', 'approved_by'], ['orders', 'raised_by'], ['visits', 'badge_no'], ['visits', 'employee_id']] as const) await until(`${o}.${f} validated`, validated(o, f));
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('C.H.A.O.S learns from a few answers (ENG-800)', () => {
  test('Silo asks a few questions first: those it could not check, deciding the most; never more than five', async () => {
    const r = await asked();
    const ranked = [...r.questions, ...r.read].flatMap((g) => g.names).filter((n) => n.ask !== undefined);
    assert.ok(ranked.length >= 1 && ranked.length <= 5, JSON.stringify(ranked.map((n) => [n.name, n.ask])));
    assert.deepEqual([...new Set(ranked.map((n) => n.ask))].sort(), ranked.map((_, i) => i + 1), 'ranked from 1');
    // The front desk's employee_id is named for the people system's key: used, with nothing to check it, so asked about.
    assert.ok(ranked.some((n) => n.name === 'employee_id'), JSON.stringify(ranked.map((n) => n.name)));
  });

  test('a Yes decides the fields asked about and teaches Silo the name for that kind of record', async () => {
    const x = namedIn((await asked()).questions, 'approved_by')!;
    const out = await gateway.call(answerRelationshipQuestion, { body: { target: x.q.target, name: 'approved_by', answer: 'yes', meaning: 'approver', patternIds: x.n.links.map((l) => l.patternId) } }, keyed(root));
    assert.equal(out.decided, 1);
    assert.equal((await patternIn('orders', 'approved_by'))!.meaning.authority, 'person');
    const lessons = (await asked()).lessons;
    assert.deepEqual(lessons.filter((l) => l.kind === 'name').map((l) => [l.name, l.answer, l.meaning]), [['approved_by', 'yes', 'approver']]);
  });

  test('a No teaches Silo the system holds look-alike codes: its other names nothing could check wait for a person', async () => {
    assert.equal((await patternIn('visits', 'employee_id'))!.meaning.authority, 'names', 'before: its name settles it');
    const x = namedIn((await asked()).questions, 'badge_no')!;
    await gateway.call(answerRelationshipQuestion, { body: { target: x.q.target, name: 'badge_no', answer: 'no', patternIds: x.n.links.map((l) => l.patternId) } }, keyed(root));
    assert.equal((await patternIn('visits', 'badge_no'))!.state, 'rejected');
    const host = (await patternIn('visits', 'employee_id'))!;
    assert.equal(host.meaning.established, false, 'after: it waits, ready to confirm');
    const r = await asked();
    assert.ok(namedIn(r.questions, 'employee_id') !== undefined, 'asked about now');
    assert.ok(r.lessons.some((l) => l.kind === 'system' && l.holderConnectionId === host.holder.connectionId));
    assert.ok(r.lessons.some((l) => l.kind === 'name' && l.name === 'badge_no' && l.answer === 'no'));
  });

  test('an answer about some of a name\'s fields decides those and teaches nothing about the name', async () => {
    const x = namedIn((await asked()).questions, 'raised_by')!;
    await gateway.call(answerRelationshipQuestion, { body: { target: x.q.target, name: 'raised_by', answer: 'yes', patternIds: [x.n.links[0]!.patternId], learn: false } }, keyed(root));
    assert.equal((await patternIn('orders', 'raised_by'))!.state, 'confirmed');
    assert.equal((await asked()).lessons.filter((l) => l.name === 'raised_by').length, 0);
  });

  test('a system connected later is read by what Silo learned, with no one asked, listed and one press to undo', async () => {
    await connect('service', [{ name: 'tickets', identifier: ['ticket_no'], source: rest('/tickets'), fields: [field('ticket_no'), field('approved_by')] }]);
    await until('the tickets\' approver learned', async () => (await patternIn('tickets', 'approved_by'))?.meaning.authority === 'learned');
    const p = (await patternIn('tickets', 'approved_by'))!;
    assert.deepEqual([p.state, p.meaning.established, p.meaning.role], ['validated', true, 'approver']);
    const listed = namedIn((await asked()).read, 'approved_by');
    assert.equal(listed?.n.basis, 'learned');
    assert.ok((await outboxCount('relationship_lesson_applied')) >= 1);
  });

  test('a lesson forgotten is undone: the links it settled are read afresh', async () => {
    const lesson = (await asked()).lessons.find((l) => l.kind === 'name' && l.name === 'approved_by')!;
    const out = await gateway.call(forgetRelationshipLesson, { params: { lessonId: lesson.id } }, keyed(root));
    assert.ok(out.released >= 1);
    const p = (await patternIn('tickets', 'approved_by'))!;
    assert.equal(p.meaning.established, false, 'it waits again');
    assert.equal((await patternIn('orders', 'approved_by'))!.state, 'confirmed', 'the person\'s own answer stands');
    assert.equal((await asked()).lessons.some((l) => l.id === lesson.id), false);
    assert.ok((await outboxCount('relationship_lesson_learned')) >= 3);
    assert.equal(await outboxCount('relationship_lesson_forgotten'), 1);
  });
});
