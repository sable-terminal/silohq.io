// C.H.A.O.S stage 12 (ENG-649): more proven without a person, with no weaker evidence, on synthetic systems.
//
// A people system and a buying system. Orders name people under three roles (raised_by, approved_by, owner); visitors'
// badges are numbered like staff; a legacy timesheet writes its project as PRJ_CD. The values prove every one of them
// holds; only the names can say what they mean. PRJ_CD is an abbreviation of the project's key: its name says it, so it
// is fact with no one asked. The roles and the badges wait on a person's word, asked once for each name: one answer
// decides every field under it, and only the links the person was shown.

import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import { getManifest, type OntologyManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { deriveAndApply } from '../../src/contracts/ontology/proposal.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { answerRelationshipQuestion, getRelationship, listRelationshipQuestions, listRelationships, listStandingAnswers, standRoutes, withdrawStandingAnswer, type PatternView } from '../../src/contracts/ontology/relationshipMap.contract.ts';
import { listNotifications } from '../../src/contracts/notify/notification.contract.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { service as executorService } from '../../src/routes/executor/index.route.ts';
import { createOntologyService } from '../../src/routes/ontology/index.route.ts';
import { service as plannerService } from '../../src/routes/planner/index.route.ts';
import { service as pushdownService } from '../../src/routes/pushdown-compiler/index.route.ts';
import { service as resolutionService } from '../../src/routes/resolution/index.route.ts';
import { routeEndsOf } from '../../src/services/planner/routeEnds.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { createConnectCell, doc, type ConnectCell, type Signed } from './connect.helper.ts';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
const person = (i: number) => `E${pad(i, 6)}`;
const PEOPLE = Array.from({ length: 300 }, (_, i) => ({ employee_id: person(i + 1), full_name: `Person ${i + 1}` }));
const PROJECTS = Array.from({ length: 60 }, (_, i) => ({ project_code: `PRJ-${pad(i + 1, 4)}`, project_name: `Project ${i + 1}` }));
const ORDERS = Array.from({ length: 400 }, (_, i) => ({
  order_no: `PO-${pad(i + 1, 5)}`, raised_by: person(((i * 7) % 300) + 1), approved_by: person(((i * 13) % 40) + 1), owner: person(((i * 3) % 300) + 1),
}));
// Visitors' badges are numbered from one, like staff: a coincidence the values cannot tell from a link.
const VISITORS = Array.from({ length: 200 }, (_, i) => ({ visit_no: `V-${pad(i + 1, 5)}`, badge_no: person((i % 80) + 1) }));
// D-53: two systems connected later, each with an owner (a person) and one with a field no answer stands for.
const TICKETS = Array.from({ length: 120 }, (_, i) => ({ ticket_no: `T-${pad(i + 1, 5)}`, owner: person(((i * 5) % 300) + 1), handled_by: person(((i * 17) % 300) + 1) }));
const ASSETS = Array.from({ length: 90 }, (_, i) => ({ asset_tag: `A-${pad(i + 1, 5)}`, owner: person(((i * 11) % 300) + 1) }));
const TIMESHEETS = Array.from({ length: 300 }, (_, i) => ({ SHEET_NO: `TS-${pad(i + 1, 5)}`, PRJ_CD: PROJECTS[(i * 11) % 60]!.project_code, HRS: 7 }));

let api: Server;
let cell: ConnectCell;
let gateway: ServiceClient;
let root: Signed;
let manifest: OntologyManifest;
const systems: Record<string, string> = {};
const keyed = (who: Signed) => ({ ...cell.as(who), idempotencyKey: uuidv7() });
const rest = (p: string) => ({ kind: 'rest', request: { method: 'GET', path: p, query: {} }, records: { jsonata: '$' } });
const field = (name: string, type = 'string') => ({ name, type, nullable: false });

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
const routesOf = (holderField?: string) => manifest.linkTypes.flatMap((l) => l.routes.filter((r) => holderField === undefined || r.foreignKeyField === holderField)
  .map((r) => routeEndsOf(manifest, l, r)).filter((e) => e !== undefined));
/** Each found link tested against its records, as the background tests would (not a task: nothing needed it yet). */
async function proveAll(): Promise<void> {
  manifest = await gateway.call(getManifest, { query: {} }, cell.as(root));
  await cell.client('compile').call(standRoutes, { body: { routes: routesOf() as never, validate: true } }, cell.as(root));
}
const questions = async (who: Signed = root) => (await gateway.call(listRelationshipQuestions, {}, cell.as(who))).questions;

before(async () => {
  api = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== 'Bearer tok_valid') { res.statusCode = 401; res.end('{}'); return; }
    const rows = ({
      '/people/employees': PEOPLE, '/projects/projects': PROJECTS, '/buying/orders': ORDERS, '/front/visitors': VISITORS, '/legacy/TIMESHEETS': TIMESHEETS,
      '/service/tickets': TICKETS, '/estates/assets': ASSETS,
    } as Record<string, unknown>)[req.url!.split('?')[0]!];
    if (rows === undefined) { res.statusCode = 404; res.end('{}'); return; }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  cell = await createConnectCell();
  await cell.start(createConnectRuntimeService(), 'connect-runtime', 'test_app');
  await cell.start(pushdownService, 'pushdown-compiler', 'test_app');
  // Notify first: a service learns the addresses of those started before it, and the ontology tells a standing answer's maker.
  await cell.start(createNotifyService({ mailer: { async send() {}, close() {} } }), 'notify', 'test_app', {
    SMTP_HOST: '127.0.0.1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'https://app.example',
  });
  await cell.start(createOntologyService({ relationshipTests: false }), 'ontology', 'test_app');
  await cell.start(resolutionService, 'resolution', 'test_app');
  await cell.start(plannerService, 'planner', 'test_app');
  await cell.start(executorService, 'executor', 'test_app');
  gateway = cell.client('gateway');
  root = await cell.signIn('root@acme.example');
  systems['people'] = await connect('people', [{ name: 'employees', identifier: ['employee_id'], source: rest('/employees'), fields: [field('employee_id'), field('full_name')] }]);
  systems['projects'] = await connect('projects', [{ name: 'projects', identifier: ['project_code'], source: rest('/projects'), fields: [field('project_code'), field('project_name')] }]);
  systems['buying'] = await connect('buying', [{ name: 'orders', identifier: ['order_no'], source: rest('/orders'), fields: [field('order_no'), field('raised_by'), field('approved_by'), field('owner')] }]);
  systems['front'] = await connect('front', [{ name: 'visitors', identifier: ['visit_no'], source: rest('/visitors'), fields: [field('visit_no'), field('badge_no')] }]);
  systems['legacy'] = await connect('legacy', [{ name: 'timesheets', identifier: ['sheet_no'], source: rest('/TIMESHEETS'),
    fields: [{ ...field('sheet_no'), path: 'SHEET_NO' }, { ...field('prj_cd'), path: 'PRJ_CD' }, { ...field('hrs', 'number'), path: 'HRS' }] }]);
  await proveAll();
});

after(async () => {
  await cell?.close();
  await new Promise<void>((resolve) => api?.close(() => resolve()));
});

describe('more proven without a person (stage 12)', () => {
  test('a legacy abbreviation of the key it holds is fact with no one asked: its name says what it means', async () => {
    const prj = await patternOf('prj_cd');
    assert.deepEqual([prj.state, prj.meaning.says, prj.meaning.authority, prj.meaning.established, prj.meaning.role], ['validated', 'target', 'names', true, 'project']);
  });

  test('links whose values hold but whose names do not say what they mean are asked about once for each name, a kind of record at a time', async () => {
    const qs = await questions();
    assert.equal(qs.length, 1, JSON.stringify(qs));
    const [q] = qs;
    assert.deepEqual([q!.target.object, q!.target.field], ['employees', 'employee_id']);
    assert.deepEqual(q!.names.map((n) => n.name).sort(), ['approved_by', 'badge_no', 'owner', 'raised_by']);
    for (const n of q!.names) assert.equal(n.links.length, 1, n.name);
    // Every one tested and holding; none used as fact yet.
    for (const n of q!.names) {
      const p = await patternOf(n.name);
      assert.deepEqual([p.state, p.meaning.established], ['validated', false], n.name);
    }
  });

  test('a name a task needed is asked first (operational relevance); nothing else is chased', async () => {
    // A task follows approved_by: the engine stands the route on use and refuses it for its meaning.
    const [standing] = (await cell.client('executor').call(standRoutes, { body: { routes: routesOf('approved_by') as never, validate: false } }, cell.as(root))).routes;
    assert.deepEqual([standing!.usable, standing!.refusal?.outcome], [false, 'meaning']);
    const [q] = await questions();
    assert.equal(q!.names[0]!.name, 'approved_by', JSON.stringify(q!.names.map((n) => n.name)));
    assert.ok(q!.names[0]!.wantedAt !== null);
    for (const n of q!.names.slice(1)) assert.deepEqual([n.wantedAt, n.needed], [null, false], n.name);
  });

  test('one answer decides every field under a name, in the answering person\'s name; only those shown, and only while still asked', async () => {
    const [q] = await questions();
    const raised = q!.names.find((n) => n.name === 'raised_by')!;
    const badge = q!.names.find((n) => n.name === 'badge_no')!;
    // A link not under this name is skipped, not decided: the answer is about the name.
    const yes = await gateway.call(answerRelationshipQuestion, { body: {
      target: q!.target, name: 'raised_by', answer: 'yes', patternIds: [...raised.links.map((l) => l.patternId), badge.links[0]!.patternId], meaning: 'who raised it',
    } }, cell.as(root));
    assert.deepEqual(yes, { decided: 1, skipped: 1, standingAnswerId: null });
    const confirmed = await patternOf('raised_by');
    assert.deepEqual([confirmed.state, confirmed.meaning.authority, confirmed.meaning.established, confirmed.meaning.words], ['confirmed', 'person', true, 'who raised it']);
    assert.equal((await patternOf('badge_no')).state, 'validated', 'the badges were not decided by an answer about raised_by');
    // No: the badges are rejected, and used by nothing.
    assert.deepEqual(await gateway.call(answerRelationshipQuestion, { body: {
      target: q!.target, name: 'badge_no', answer: 'no', patternIds: badge.links.map((l) => l.patternId),
    } }, cell.as(root)), { decided: 1, skipped: 0, standingAnswerId: null });
    assert.equal((await patternOf('badge_no')).state, 'rejected');
    // Answered twice, the second finds nothing still asked.
    assert.deepEqual(await gateway.call(answerRelationshipQuestion, { body: {
      target: q!.target, name: 'raised_by', answer: 'no', patternIds: raised.links.map((l) => l.patternId),
    } }, cell.as(root)), { decided: 0, skipped: 1, standingAnswerId: null });
    assert.equal((await patternOf('raised_by')).state, 'confirmed');
    // What is left to ask.
    assert.deepEqual((await questions())[0]!.names.map((n) => n.name).sort(), ['approved_by', 'owner']);
  });

  test('anyone who sees the model sees the questions about links between systems they may read; only a person who may confirm it answers', async () => {
    // Stage 9: one who may not read the systems sees none of their links, only how many were withheld.
    const outsider = await cell.member('outsider@acme.example', 'Member');
    const seen = await gateway.call(listRelationshipQuestions, {}, cell.as(outsider));
    assert.deepEqual([seen.questions.length, seen.withheld], [0, 2]);
    const member = await cell.member('member@acme.example', 'Member');
    for (const slug of ['people', 'buying']) {
      await gateway.call(grantConnection, { body: { connectionId: systems[slug]!, grantee: { kind: 'membership', id: member.membershipId }, access: 'read' } }, keyed(root));
    }
    const [q] = await questions(member);
    assert.deepEqual(q!.names.map((n) => n.name).sort(), ['approved_by', 'owner']);
    const owner = q!.names.find((n) => n.name === 'owner')!;
    await assert.rejects(gateway.call(answerRelationshipQuestion, { body: { target: q!.target, name: 'owner', answer: 'yes', patternIds: owner.links.map((l) => l.patternId) } }, cell.as(member)),
      { category: 'forbidden' });
    assert.equal((await patternOf('owner')).state, 'validated');
  });

  test('D-53: an answer let stand decides fields of that name in a system connected later, in its maker\'s name; withdrawn, the next is asked', async () => {
    const [q] = await questions();
    const owner = q!.names.find((n) => n.name === 'owner')!;
    // Chosen by the person: the answer stands for later systems too. Never by default (the answers above made none).
    const made = await gateway.call(answerRelationshipQuestion, { body: {
      target: q!.target, name: 'owner', answer: 'yes', patternIds: owner.links.map((l) => l.patternId), meaning: 'who owns it', standing: true,
    } }, cell.as(root));
    assert.equal(made.decided, 1);
    assert.ok(made.standingAnswerId !== null);
    const [listed] = (await gateway.call(listStandingAnswers, {}, cell.as(root))).answers;
    assert.deepEqual([listed!.name, listed!.answer, listed!.meaning, listed!.decidedBy, listed!.uses], ['owner', 'yes', 'who owns it', root.membershipId, 0]);
    // A service desk connected later: its owner is proven against the people system and decided under the answer, in
    // the maker's name; its handled_by, which no answer stands for, is asked.
    systems['service'] = await connect('service', [{ name: 'tickets', identifier: ['ticket_no'], source: rest('/tickets'),
      fields: [field('ticket_no'), field('owner'), field('handled_by')] }]);
    await proveAll();
    const ticketOwner = (await patterns()).find((p) => p.holder.connectionId === systems['service'] && p.holder.field === 'owner')!;
    assert.deepEqual([ticketOwner.state, ticketOwner.meaning.established, ticketOwner.meaning.words], ['confirmed', true, 'who owns it']);
    const { pattern } = await gateway.call(getRelationship, { params: { patternId: ticketOwner.id } }, cell.as(root));
    assert.match(pattern.statement ?? '', new RegExp(`under a standing answer \\(${made.standingAnswerId}\\) for every field named owner holding employees\\.employee_id`));
    assert.equal((await patterns()).find((p) => p.holder.connectionId === systems['service'] && p.holder.field === 'handled_by')!.state, 'validated');
    assert.ok((await questions())[0]!.names.some((n) => n.name === 'handled_by'), 'handled_by is asked');
    // Counted, and its maker told.
    assert.equal((await gateway.call(listStandingAnswers, {}, cell.as(root))).answers[0]!.uses, 1);
    const told = (await gateway.call(listNotifications, { query: { limit: 50 } }, cell.as(root))).notifications.filter((n) => n.kind === 'standing_answer_used');
    assert.equal(told.length, 1);
    // A member who may not confirm the model cannot withdraw another's answer; its maker can.
    const member = await cell.member('viewer@acme.example', 'Member');
    await assert.rejects(gateway.call(withdrawStandingAnswer, { params: { answerId: made.standingAnswerId! } }, cell.as(member)), { category: 'forbidden' });
    await gateway.call(withdrawStandingAnswer, { params: { answerId: made.standingAnswerId! } }, cell.as(root));
    assert.deepEqual((await gateway.call(listStandingAnswers, {}, cell.as(root))).answers, []);
    // Withdrawn: the next system's owner is asked, and what the answer decided stays.
    systems['estates'] = await connect('estates', [{ name: 'assets', identifier: ['asset_tag'], source: rest('/assets'), fields: [field('asset_tag'), field('owner')] }]);
    await proveAll();
    assert.equal((await patterns()).find((p) => p.holder.connectionId === systems['estates'] && p.holder.field === 'owner')!.state, 'validated');
    assert.equal((await patterns()).find((p) => p.holder.connectionId === systems['buying'] && p.holder.field === 'owner')!.state, 'confirmed');
    assert.equal((await patterns()).find((p) => p.id === ticketOwner.id)!.state, 'confirmed');
  });
});
