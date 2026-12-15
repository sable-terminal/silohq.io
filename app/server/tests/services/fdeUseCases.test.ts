// The AI FDE as a use-case compiler (D325), end to end in a cell with a live system and an
// ontology, the model faked: a use case described in a person's words; the plan's names checked
// against the ontology (one it lacks is a gap); questions put to people and waited on, one passed
// to someone who knows and they told; the build refused until every required question is answered;
// pipelines drafted from the answers, run as the Application principal over every object of a
// type, a failing draft sent back once and dropped; a figure computed by the pipeline and put to
// a person; a figure said to be wrong sending it back to build again with what they said, and the
// figure's own value never reaching the model; confirmed, the pipeline proposed with the answers
// as its evidence; accepted, it is saved as the person who accepted it. And (D416) what people then do with it: an
// app that tracks it, previewed in Studio and proposed, and an Action that fixes it, checked as its own checks would
// take it: one whose system has not earned writes is reported with why, never proposed, and not sent back to the model.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import * as f from '../../src/contracts/fde-orchestrator/engagement.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import * as uc from '../../src/contracts/fde-orchestrator/useCase.contract.ts';
import { listNotifications } from '../../src/contracts/notify/notification.contract.ts';
import { getCron } from '../../src/contracts/scheduler/cron.contract.ts';
import { getApp } from '../../src/contracts/studio/app.contract.ts';
import { getPipeline } from '../../src/contracts/workspace/pipeline.contract.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import { openDatabases, type Databases } from '../../src/infra/postgres.infra.ts';
import { createServiceClient, type ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createFdeOrchestratorService } from '../../src/routes/fde-orchestrator/index.route.ts';
import { createSchedulerService } from '../../src/routes/scheduler/index.route.ts';
import { service as studioService } from '../../src/routes/studio/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { createOrchestrator } from '../../src/services/fde-orchestrator/orchestrator.service.ts';
import {
  checkPlan, resolveAction, resolveApp, resolveCron, resolveDraft, resolveModel, type ActionSource, type Unmodelled,
} from '../../src/services/fde-orchestrator/useCaseTasks.service.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { doc, quiet } from './connect.helper.ts';
import { EXTRA_ROWS, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let databases: Databases;
let services: ServiceClient;
let orchestrator: ReturnType<typeof createOrchestrator>;
let gateway: RecognitionCell['gateway'];
let engagementId = '';
let useCaseId = '';

const asRoot = () => r.cell.as(r.root);
const step = () => orchestrator.step(r.cell.org, engagementId);
const read = () => gateway.call(uc.getUseCase, { params: { useCaseId } }, asRoot());
const answer = (questionId: string, value: string | number | boolean, as = asRoot()) =>
  gateway.call(uc.answerUseCaseQuestion, { params: { questionId }, body: { answer: value } }, as);

const PLAN = {
  summary: 'Units ordered from each supplier, to plan restocking.',
  blocks: [
    { block: 'aggregate', purpose: 'total the units on orders by supplier', uses: ['order', 'order.units', 'order.supplier_id', 'order.margin'] },
    { block: 'code', purpose: 'each supplier\'s share of all units', uses: [] },
  ],
  gaps: [],
  questions: [
    { question: 'Which orders count towards a supplier\'s units?', purpose: 'Decides which orders are totalled.', answerKind: 'choice', options: ['Every order', 'Only delivered orders'], required: true },
    { question: 'Below how many units should a supplier be left out?', purpose: 'Leaves out small suppliers; default none.', answerKind: 'number', options: [], required: false },
  ],
};

const UNITS = {
  name: 'Units by supplier', purpose: 'Units ordered from each supplier and their share',
  inputs: [{ id: 'orders', objectType: 'order', properties: ['order_id', 'supplier_id', 'units'] }],
  steps: [
    { op: 'aggregate', by: ['supplier_id'], measures: [{ as: 'total_units', fn: 'sum', column: 'units' }] },
    { op: 'code', language: 'python', seconds: 10, source: 'def main(rows):\n    whole = sum(r["total_units"] for r in rows)\n    return [dict(r, share=r["total_units"] / whole) for r in rows]\n' },
    { op: 'sort', by: [{ column: 'supplier_id', direction: 'asc' }] },
  ],
  figures: [{ measure: 'the units ordered in all', fn: 'sum', column: 'total_units' }],
};
const BROKEN = { name: 'Margins', purpose: 'Margin by supplier', inputs: [{ id: 'orders', objectType: 'order', properties: ['margin'] }], steps: [], figures: [] };

before(async () => {
  r = await startRecognitionCell([
    { definition: createWorkspaceService(), name: 'workspace' },
    { definition: studioService, name: 'studio' },
    // ENG-610: a use case's Cron, created when its proposal is accepted (before the orchestrator, which calls it).
    { definition: createSchedulerService(), name: 'scheduler' },
    { definition: createFdeOrchestratorService({ schedule: false }), name: 'fde-orchestrator' },
  ]);
  gateway = r.gateway;
  // The AI FDE is Enterprise onboarding: a contract's entitlements, as in fde.test.ts.
  const operator = uuidv7();
  const contract = uuidv7();
  await r.cell.migrate.query(`insert into platform.operators (id, idp_subject, display_name, clearance, uk_resident) values ($1, $2, $2, 'sc', true)`, [operator, `op-${operator}`]);
  await r.cell.migrate.query(
    `insert into billing.contracts (id, organisation_id, status, platform_fee, seat_count, seat_rate, token_allocation, daily_token_limit,
       simulation_allocation, storage_included_bytes, capabilities, term_start, term_end, payment_terms, created_by)
     values ($1, $2, 'draft', 0, 10, 0, 1000, 40, 5, 0, '{sso}', current_date, current_date + 365, 'Net 30', $3)`, [contract, r.cell.org, operator]);
  await r.cell.migrate.query(`update billing.entitlements set effective_to = now() where organisation_id = $1 and effective_to is null`, [r.cell.org]);
  await r.cell.migrate.query(
    `insert into billing.entitlements (id, organisation_id, seats, tokens_per_seat_period, simulations_per_seat_period, daily_token_limit,
       storage_included_bytes, capabilities, source, contract_id, effective_from)
     values ($1, $2, 10, 1000, 5, 40, 0, '{sso,ai_connector_builder,nocode_connector_builder}', 'contract', $3, now())`, [uuidv7(), r.cell.org, contract]);
  const config = loadConfig({
    SILO_ENV: 'test', SILO_SERVICE: 'expression-evaluator', SILO_CELL_ID: CELL_ID, SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk',
    SILO_HOSTING: 'gke', SILO_BUILD_TARGET: 'commercial', HTTP_HOST: '127.0.0.1', HTTP_PORT: '0', PG_CONTROL_URL: r.cell.h.url('test_app'),
  });
  databases = openDatabases(config.postgres, 'fde-orchestrator', ['control']);
  services = createServiceClient({ caller: 'fde-orchestrator', http: { ...config.http,
    serviceUrls: Object.fromEntries(Object.entries(r.cell.ports).map(([n, p]) => [n, `http://127.0.0.1:${p}`])) } });
  orchestrator = createOrchestrator({ databases, services, logger: quiet, cellId: CELL_ID, providerPrice: { inputPerMillion: 3, outputPerMillion: 15 } });
  await r.cell.migrate.query('update billing.token_balances set purchased_remaining = 1000 where membership_id = $1', [r.root.membershipId]);
  const engagement = await gateway.call(f.startEngagement, {
    body: { name: 'Restocking', goals: 'Plan restocking from orders', engagementClass: 'enterprise', tokenBudget: 500, providerCostBudget: '25.00', rateLimits: { attemptsPerTask: 1 } },
  }, r.keyed(r.root));
  engagementId = engagement.id;
});

after(async () => {
  services?.close();
  await databases?.close();
  await r?.close();
});

describe('the AI FDE compiles a use case, asking people what it cannot know (D325)', () => {
  test('a plan\'s names are checked against the ontology, and a draft\'s inputs resolved by name', () => {
    const plan = checkPlan(PLAN as never, r.manifest);
    assert.deepEqual(plan.blocks[0]!.uses, ['order', 'order.units', 'order.supplier_id']);
    assert.deepEqual(plan.gaps.map((g) => g.what), ['order.margin']);
    const resolved = resolveDraft(UNITS as never, r.manifest);
    assert.ok('document' in resolved);
    assert.deepEqual(resolved.document.inputs[0]!.objectTypeId, r.type('order').id);
    assert.deepEqual('failure' in resolveDraft(BROKEN as never, r.manifest) && resolveDraft(BROKEN as never, r.manifest), { failure: 'the input orders reads margin, which order does not have' });
  });

  test('described in a person\'s words, it is read against the ontology and its questions put to them; nothing is built while one is open', async () => {
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'How many units has each supplier had ordered, and what share of all units is that? For restocking.' } }, r.keyed(r.root));
    useCaseId = described.id;
    assert.equal(described.status, 'compiling');
    const asked = r.modelRequests.length;
    r.modelReplies.push(PLAN);
    await step();
    const u = await read();
    assert.equal(u.status, 'asking', u.failure ?? '');
    assert.deepEqual(u.questions.map((q) => [q.phase, q.answerKind, q.required, q.askedOf]), [
      ['before_build', 'choice', true, r.root.membershipId], ['before_build', 'number', false, r.root.membershipId],
    ]);
    assert.deepEqual(u.plan!.gaps.map((g) => g.what), ['order.margin'], 'a name the ontology lacks is a gap, never assumed');
    const sent = r.modelRequests.slice(asked).map((m) => JSON.stringify(m.body));
    assert.equal(sent.length, 1);
    assert.ok(sent[0]!.includes('restocking') && !sent[0]!.includes('Acme') && !sent[0]!.includes('@x.test'), 'the words and the names, never a record value');
    await assert.rejects(gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot()), { code: 'fde.use_case_not_ready' });
  });

  test('a question passed to someone who knows: they are told, see it, and answer it; answers are of the question\'s kind', async () => {
    const [choice, number] = (await read()).questions;
    await gateway.call(uc.assignUseCaseQuestion, { params: { questionId: number!.id }, body: { membershipId: r.editor.membershipId } }, asRoot());
    const theirs = await gateway.call(uc.listMyUseCaseQuestions, {}, r.cell.as(r.editor));
    assert.deepEqual(theirs.questions.map((q) => q.id), [number!.id]);
    assert.match(theirs.questions[0]!.description, /restocking/);
    const told = await gateway.call(listNotifications, { query: {} }, r.cell.as(r.editor));
    assert.ok(told.notifications.some((n) => n.kind === 'use_case_question' && n.useCaseQuestionId === number!.id), 'told in the product');
    await assert.rejects(answer(choice!.id, 'Some orders'), { code: 'fde.answer_invalid' });
    await assert.rejects(answer(number!.id, 'a few', r.cell.as(r.editor)), { code: 'fde.answer_invalid' });
    await assert.rejects(answer(choice!.id, 'Every order', r.cell.as(r.viewer)), (e: { code?: string }) => e.code === 'fde.not_permitted' || e.code === 'gateway.forbidden' || e.code === 'policy.denied');
    await answer(number!.id, 0, r.cell.as(r.editor));
    const ready = await answer(choice!.id, 'Every order');
    assert.equal(ready.status, 'ready');
  });

  test('built from the answers: a draft that fails is sent back once and dropped; a figure the pipeline computes is put to a person', async () => {
    await gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push({ pipelines: [UNITS, BROKEN] }, { pipelines: [UNITS] });
    await step();
    const u = await read();
    assert.equal(u.status, 'confirming', u.failure ?? '');
    const sent = r.modelRequests.slice(asked).map((m) => JSON.stringify(m.body));
    assert.equal(sent.length, 2, 'the drafts, and once more with what failed');
    assert.ok(sent[0]!.includes('Every order'), 'the answers go with the build');
    assert.ok(sent[1]!.includes('margin, which order does not have'), 'why it failed goes back');
    assert.deepEqual(u.pieces.map((p) => [p.name, p.status, p.rows]), [['Units by supplier', 'verified', 3]]);
    const figure = u.questions.find((q) => q.phase === 'figure')!;
    assert.deepEqual(figure.figure, { pipeline: 'Units by supplier', measure: 'the units ordered in all', value: 14 });
    assert.match(figure.question, /as 14\. Is that right\?$/);
  });

  test('a figure said to be wrong: back to ready, and the next build hears what was said but never the figure', async () => {
    const figure = (await read()).questions.find((q) => q.phase === 'figure' && q.status === 'open')!;
    await assert.rejects(answer(figure.id, false), { code: 'fde.answer_invalid' }, 'a wrong figure is said in words');
    const back = await answer(figure.id, 'Leave out supplier s03: its order was cancelled');
    assert.equal(back.status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot());
    const asked = r.modelRequests.length;
    const corrected = { ...UNITS, steps: [{ op: 'filter', cel: "supplier_id != 's03'" }, ...UNITS.steps] };
    r.modelReplies.push({ pipelines: [corrected] });
    await step();
    const sent = JSON.stringify(r.modelRequests[asked]!.body);
    assert.ok(sent.includes('cancelled') && !sent.includes('as 14'), 'what the person said, never the value it was shown');
    const u = await read();
    assert.equal(u.status, 'confirming');
    const again = u.questions.find((q) => q.phase === 'figure' && q.status === 'open')!;
    assert.equal(again.figure!.value, 12);
  });

  test('confirmed: proposed with the answers as its evidence; accepted, it is saved as the person who accepted it', async () => {
    const again = (await read()).questions.find((q) => q.phase === 'figure' && q.status === 'open')!;
    assert.equal((await answer(again.id, true)).status, 'presenting');
    await step();
    const u = await read();
    assert.equal(u.status, 'presented', u.failure ?? '');
    const proposalId = u.pieces[0]!.proposalId!;
    const proposal = await gateway.call(f.getProposal, { params: { proposalId } }, asRoot());
    assert.deepEqual([proposal.kind, proposal.requiredPermission, proposal.stageNumber], ['use_case_pipeline', 'pipeline.save', 6]);
    assert.deepEqual(proposal.evidence.map((e) => e.type), ['organisation_statement', 'history']);
    assert.ok(!JSON.stringify(proposal.evidence).includes('cancelled'), 'the people\'s words stay in the use case: the evidence refers to them');
    assert.equal(u.pieces[0]!.proposalStatus, 'pending');
    const decided = await gateway.call(f.decideProposal, { params: { proposalId }, body: { decision: 'accept' } }, asRoot());
    assert.equal(decided.status, 'accepted');
    assert.equal((await read()).pieces[0]!.proposalStatus, 'accepted', 'ENG-561: where its proposal stands, read with the use case');
    const pipeline = await gateway.call(getPipeline, { params: { pipelineId: decided.appliedRef! } }, asRoot());
    assert.equal(pipeline.name, 'Units by supplier');
    assert.equal(pipeline.document.inputs[0]!.objectTypeId, r.type('order').id);
    assert.deepEqual(pipeline.document.steps.map((s) => s.op), ['filter', 'aggregate', 'code', 'sort']);
  });

  test('abandoned while it waits; one that is presented is decided through its proposals instead', async () => {
    await assert.rejects(gateway.call(uc.abandonUseCase, { params: { useCaseId } }, asRoot()), { code: 'fde.use_case_presented' });
    const other = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Which suppliers in the north have no orders at all this year?' } }, r.keyed(r.root));
    const gone = await gateway.call(uc.abandonUseCase, { params: { useCaseId: other.id } }, asRoot());
    assert.equal(gone.status, 'abandoned');
    await step();
    assert.equal((await gateway.call(uc.getUseCase, { params: { useCaseId: other.id } }, asRoot())).status, 'abandoned', 'its queued compile does nothing');
  });
});

describe('from a use case to an app that tracks it and Actions that fix it (D416)', () => {
  const supplier = () => r.manifest.objectTypes.find((t) => t.apiName === 'supplier')!;
  const source = (writesEnabled: boolean, update = true): ActionSource => ({
    connection: { id: supplier().contributingObjects[0]!.connectionId, writesEnabled }, protocol: 'rest', name: 'Acme ERP', owningScopeId: r.cell.scopes['engineering']!,
    object: { name: supplier().contributingObjects[0]!.sourceObject, identifier: ['id'], fields: ['id', 'name', 'reg_no', 'rating', 'email', 'region'].map((n) => ({ name: n })),
      ...(update ? { writes: { update: { method: 'PATCH', path: '/v1/suppliers/{identifier}' }, risk: 'data', custom: [] } } : {}) } as never,
  });
  const RATE = { name: 'rate_supplier', displayName: 'Rate supplier', purpose: 'Record a supplier\'s rating after a review', objectType: 'supplier',
    sets: [{ property: 'rating', from: 'person' as const }, { property: 'region', from: 'fixed' as const, value: 'under review' }], tell: true };
  const TRACKER = { name: 'Supplier ratings', purpose: 'Watch every supplier\'s rating', objectType: 'supplier', columns: ['region', 'rating'], measure: 'rating', action: 'rate_supplier' };

  test('an Action is checked as its own checks would take it: a system that has not earned writes is said, and is not the model\'s to correct', () => {
    const notYet = resolveAction(RATE, r.manifest, [source(false)]);
    assert.ok('failure' in notYet && !notYet.fixable);
    assert.match(notYet.failure, /Acme ERP has not earned writes yet/);
    const noUpdate = resolveAction(RATE, r.manifest, [source(true, false)]);
    assert.ok('failure' in noUpdate && /does not take updates/.test(noUpdate.failure));

    const ok = resolveAction(RATE, r.manifest, [source(true)]);
    assert.ok(!('failure' in ok), JSON.stringify(ok));
    const definition = ok.payload['definition'] as { rules: unknown[]; parameters: { name: string; type: string }[]; sideEffects: { kind: string }[]; permittedConnections: string[] };
    assert.deepEqual(definition.rules, [
      { kind: 'set_property', property: 'rating', value: { parameter: 'rating' } }, { kind: 'set_property', property: 'region', value: { cel: '"under review"' } },
    ]);
    assert.deepEqual(definition.parameters.map((p) => [p.name, p.type]), [['rating', 'integer']]);
    assert.deepEqual(definition.sideEffects.map((e) => e.kind), ['notification'], 'the people concerned are told');
    assert.deepEqual(definition.permittedConnections, [supplier().contributingObjects[0]!.connectionId]);
    assert.match(ok.summary, /^Sets Rating to what the person gives and Region to under review on suppliers, staged for approval/);

    const wrong = (sets: unknown) => resolveAction({ ...RATE, sets } as never, r.manifest, [source(true)]);
    assert.deepEqual(wrong([{ property: 'rating', from: 'fixed', value: 'high' }]), { failure: 'rating is a number, so its value is a number', fixable: true });
    assert.deepEqual(wrong([{ property: 'colour', from: 'person' }]), { failure: 'the Action rate_supplier sets colour, which supplier does not have', fixable: true });
    assert.ok('failure' in wrong([{ property: 'id', from: 'person' }]), 'never the key that identifies the record');
  });

  test('an app is a monitor over the type: its title first, its columns, a numeric measure', () => {
    const app = resolveApp(TRACKER, r.manifest);
    assert.ok(!('failure' in app));
    const bindings = app.bindings as { properties: string[]; measurePropertyId: string };
    assert.equal(bindings.properties[0], supplier().titlePropertyIdentityId);
    assert.equal(bindings.measurePropertyId, supplier().properties.find((p) => p.apiName === 'rating')!.identityId);
    assert.ok('failure' in resolveApp({ ...TRACKER, measure: 'region' }, r.manifest), 'a measure is a number');
  });

  test('built: the app is previewed and proposed straight away (no figure to check); the Action its system cannot write is reported; accepted, the app is the person\'s', async () => {
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Track every supplier\'s rating, and let us re-rate one after a review.' } }, r.keyed(r.root));
    r.modelReplies.push({ summary: 'A tracker of supplier ratings, and an Action to re-rate one.', gaps: [], questions: [],
      blocks: [{ block: 'app', purpose: 'watch ratings', uses: ['supplier', 'supplier.rating'] }, { block: 'action', purpose: 're-rate a supplier', uses: ['supplier.rating'] }] });
    await step();
    const id = described.id;
    const readIt = () => gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
    assert.equal((await readIt()).status, 'ready', 'nothing to ask');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push({ apps: [TRACKER], actions: [RATE] });
    await step();
    assert.equal(r.modelRequests.length, asked + 1, 'an Action its system cannot write is not sent back to the model');
    const built = await readIt();
    assert.equal(built.status, 'presenting', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.kind, p.name, p.status]), [['action', 'rate_supplier', 'failed'], ['app', 'Supplier ratings', 'verified']]);
    assert.match(built.pieces[0]!.failure!, /Silo cannot change suppliers yet: crm and erp have not earned writes yet/);
    assert.match(built.pieces[1]!.summary!, /^Tracks suppliers: Name, Region and Rating, measured by Rating\.$/, 'no button: its Action was not verified');

    await step();
    const presented = await readIt();
    assert.equal(presented.status, 'presented', presented.failure ?? '');
    const proposalId = presented.pieces[1]!.proposalId!;
    const proposal = await gateway.call(f.getProposal, { params: { proposalId } }, asRoot());
    assert.equal(proposal.kind, 'studio_app');
    assert.deepEqual(proposal.evidence.map((e) => e.type), ['organisation_statement', 'probe']);
    const decided = await gateway.call(f.decideProposal, { params: { proposalId }, body: { decision: 'accept' } }, asRoot());
    assert.equal(decided.status, 'accepted');
    const { rows } = await r.cell.migrate.query('select app_id from fde.fde_proposal_targets where proposal_id = $1', [proposalId]);
    const app = await gateway.call(getApp, { params: { appId: rows[0].app_id as string } }, asRoot());
    assert.deepEqual([app.app.name, app.app.generatedBy, app.app.ownerMembershipId], ['Supplier ratings', 'ai_fde', r.root.membershipId]);
  });

  test('ENG-610: a Cron that tells people, written by Silo from the draft\'s conditions, counted against the data now, proposed notify-only; accepted, it is the person\'s', () => {
    const cron = (when: unknown) => resolveCron({ name: 'Watch', purpose: 'Tell me', objectType: 'supplier', when, cadence: 'daily', tell: 'any' } as never, r.manifest);
    const ok = cron([{ property: 'rating', is: 'above', value: 50 }, { property: 'region', is: 'equal', value: 'north' }]);
    assert.ok(!('failure' in ok), JSON.stringify(ok));
    assert.equal(ok.definition.predicate.cel, 'object.rating > 50 && object.region == "north"');
    assert.equal(ok.filter, 'rating > 50 && region == "north"');
    assert.equal(ok.schedule, '0 7 * * *');
    assert.deepEqual(ok.condition, { kind: 'result', operator: 'returned_rows' });
    assert.match(ok.summary, /^Every morning, looks for suppliers where rating is above 50 and region is north, and tells you when there are any\. It never changes a record\.$/);
    assert.match((cron([{ property: 'region', is: 'above', value: 'north' }]) as { failure: string }).failure, /not a number or a date/);
    assert.match((cron([{ property: 'rating', is: 'above', value: 'high' }]) as { failure: string }).failure, /is a number/);
    assert.match((cron([{ property: 'colour', is: 'equal', value: 'red' }]) as { failure: string }).failure, /which supplier does not have/);
  });

  test('ENG-610: built, the Cron is counted against the data now and proposed straight away; accepted, a notify-only Cron the person owns watches its set', async () => {
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Tell me each morning when a supplier in the north is rated above 50.' } }, r.keyed(r.root));
    r.modelReplies.push({ summary: 'A daily watch on high ratings in the north.', gaps: [], questions: [],
      blocks: [{ block: 'cron', purpose: 'tell me when one is rated above 50', uses: ['supplier', 'supplier.rating', 'supplier.region'] }] });
    await step();
    const id = described.id;
    const readIt = () => gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
    assert.equal((await readIt()).status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    r.modelReplies.push({ crons: [{ name: 'High ratings in the north', purpose: 'Tell me when a northern supplier is rated above 50', objectType: 'supplier',
      when: [{ property: 'rating', is: 'above', value: 50 }, { property: 'region', is: 'equal', value: 'north' }], cadence: 'daily', tell: 'any' }] });
    await step();
    const built = await readIt();
    assert.equal(built.status, 'presenting', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.kind, p.name, p.status, p.rows]), [['cron', 'High ratings in the north', 'verified', 1]], 'Kilo, rated 95 in the north');
    assert.match(built.pieces[0]!.summary!, /It was not replayed against history: Silo holds none of it to replay it against\.$/, 'ENG-611: no Warehouse here, so said, not refused');
    await step();
    const presented = await readIt();
    assert.equal(presented.status, 'presented', presented.failure ?? '');
    const proposalId = presented.pieces[0]!.proposalId!;
    const proposal = await gateway.call(f.getProposal, { params: { proposalId } }, asRoot());
    assert.deepEqual([proposal.kind, proposal.requiredPermission], ['cron_notify', 'automation.create']);
    assert.equal((proposal.payload['objectSet'] as { predicate: { cel: string } }).predicate.cel, 'object.rating > 50 && object.region == "north"');
    assert.match(JSON.stringify(proposal.evidence), /1 suppliers match its conditions now; notify only/);
    assert.ok(proposal.evidence.some((e) => e.type === 'history' && String(e['detail']).startsWith('not replayed')));
    assert.equal(proposal.verification['replay'], 'unavailable');
    const decided = await gateway.call(f.decideProposal, { params: { proposalId }, body: { decision: 'accept' } }, asRoot());
    assert.equal(decided.status, 'accepted');
    const { rows } = await r.cell.migrate.query('select automation_id from fde.fde_proposal_targets where proposal_id = $1', [proposalId]);
    const made = await gateway.call(getCron, { params: { cronId: rows[0].automation_id as string } }, asRoot());
    assert.deepEqual([made.name, made.ownerMembershipId, made.actions.map((a) => a.kind)], ['High ratings in the north', r.root.membershipId, ['notify']]);
    assert.deepEqual([made.schedule, made.savedViewId, made.condition?.kind], ['0 7 * * *', null, 'result'], 'every morning, over the set it watches (no saved view)');
    assert.ok(made.connectionIds.length > 0, 'the systems it reads, so a halted one pauses it');
  });
});

describe('from a use case to the object types and links it needs (ENG-612)', () => {
  // A contracts system the organisation model does not read yet: contracts, and their lines (keyed to their contract).
  EXTRA_ROWS['/v1/contracts'] = [{ id: 'k1', supplier_name: 'Acme Ltd', value: 1200, signed: '2026-01-04' }, { id: 'k2', supplier_name: 'Brill plc', value: 800, signed: '2026-02-11' }];
  EXTRA_ROWS['/v1/contract_lines'] = [{ id: 'l1', contract_id: 'k1', amount: 700 }, { id: 'l2', contract_id: 'k1', amount: 500 }, { id: 'l3', contract_id: 'k2', amount: 800 }];
  let contracts = '';
  const TYPES = [
    { apiName: 'contract', displayName: 'Contract', pluralName: 'Contracts', system: 'contracts', records: 'contracts',
      properties: [{ apiName: 'supplier_name', displayName: 'Supplier', field: 'supplier_name' }, { apiName: 'value', displayName: 'Value', field: 'value' }, { apiName: 'signed', displayName: 'Signed', field: 'signed' }],
      title: 'supplier_name' },
    { apiName: 'contract_line', displayName: 'Contract line', pluralName: 'Contract lines', system: 'contracts', records: 'contract_lines',
      properties: [{ apiName: 'line_id', displayName: 'Line', field: 'id' }, { apiName: 'amount', displayName: 'Amount', field: 'amount' }], title: 'line_id' },
  ];
  const LINKS = [{ apiName: 'contract_lines', one: 'contract', many: 'contract_line', key: 'contract_id', forwardName: 'Lines', reverseName: 'Contract' }];

  before(async () => {
    const rest = (path: string) => ({ kind: 'rest', request: { method: 'GET', path, query: {} }, records: { jsonata: 'results' } });
    const fld = (name: string, type = 'string') => ({ name, type, nullable: true });
    const connector = await gateway.call(createConnector, { body: { slug: 'contracts', name: 'contracts', provider: 'Example', sourceRoute: 'visual' } }, r.keyed(r.root));
    await gateway.call(createManifestVersion, { params: { connectorId: connector.id }, body: { document: doc({
      schemaVersion: '1', identity: { name: 'contracts', provider: 'Example', version: '1.0.0' }, transport: { viaAgent: false, baseUrl: r.apiUrl }, protocol: { kind: 'rest' }, params: [],
      auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
      objects: [
        { name: 'contracts', identifier: ['id'], source: rest('/v1/contracts'), fields: [fld('id'), fld('supplier_name'), fld('value', 'number'), fld('signed', 'date')] },
        { name: 'contract_lines', identifier: ['id'], source: rest('/v1/contract_lines'), fields: [fld('id'), fld('contract_id'), fld('amount', 'number')],
          relationships: [{ field: 'contract_id', targetObject: 'contracts', targetField: 'id', kind: 'foreign_key' }] },
      ],
    }) } }, r.keyed(r.root));
    let connection = await gateway.call(createConnection, { body: { connectorId: connector.id, name: 'contracts', owningScopeId: r.cell.scopes['engineering']! } }, r.keyed(r.root));
    await gateway.call(setConnectionSecrets, { params: { connectionId: connection.id }, body: { values: { token: 'tok_valid' } } }, r.cell.as(r.root));
    for (const move of ['probe', 'confirm', 'activate'] as const) {
      if (move === 'confirm') await r.cell.passConformance(connection.id);
      connection = await gateway.call(changeConnectionStatus, { params: { connectionId: connection.id }, body: { move, version: connection.version } }, r.cell.as(r.root));
    }
    contracts = connection.id;
  });

  test('drafted types and links checked as the model and the systems are (pure): new types, real fields, data types from the fields, links only by declared keys', () => {
    const unmodelled: Unmodelled[] = [
      { connectionId: contracts, system: 'contracts', records: 'contracts', identifier: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'supplier_name', type: 'string' }, { name: 'value', type: 'number' }, { name: 'signed', type: 'date' }], keys: [] },
      { connectionId: contracts, system: 'contracts', records: 'contract_lines', identifier: ['id'], fields: [{ name: 'id', type: 'string' }, { name: 'contract_id', type: 'string' }, { name: 'amount', type: 'number' }],
        keys: [{ field: 'contract_id', records: 'contracts', references: 'id' }] },
    ];
    const ok = resolveModel(TYPES, LINKS, r.manifest, unmodelled);
    assert.ok(!('failure' in ok), JSON.stringify(ok));
    const contract = ok.types[0]!.body as { properties: { apiName: string; dataType: string }[]; primaryKey: string; contributingObjects: unknown[] };
    assert.deepEqual(contract.properties.map((p) => [p.apiName, p.dataType]), [['contract_id', 'string'], ['supplier_name', 'string'], ['value', 'decimal'], ['signed', 'date']],
      'the identifier added as its key; data types from the fields, never the model');
    assert.equal(contract.primaryKey, 'contract_id');
    assert.deepEqual((ok.types[1]!.body as { primaryKey: string }).primaryKey, 'line_id', 'a drafted property already reading the identifier is the key');
    assert.deepEqual((ok.links[0]!.body as { from: string; to: string; routes: { foreignKeyField: string; referencedField: string; origin: string }[] }).routes[0],
      { connectionId: contracts, sourceObject: 'contract_lines', foreignKeyField: 'contract_id', referencedField: 'id', origin: 'declared_fk' });
    assert.match(ok.summary, /^Adds Contracts \(contracts's contracts\) and Contract lines \(contracts's contract_lines\) to the organisation model, linking contract to its contract lines\./);
    const fail = (types: unknown, links: unknown = []) => (resolveModel(types as never, links as never, r.manifest, unmodelled) as { failure: string }).failure;
    assert.match(fail([{ ...TYPES[0], apiName: 'supplier' }]), /already in the organisation model/);
    assert.match(fail([{ ...TYPES[0], records: 'suppliers' }]), /has no records suppliers/);
    assert.match(fail([{ ...TYPES[0], properties: [{ apiName: 'x', displayName: 'X', field: 'nope' }], title: 'x' }]), /no field nope/);
    assert.match(fail(TYPES, [{ ...LINKS[0], key: 'amount' }]), /declare no key amount/);
  });

  test('built, the model change is checked; presented, the Ontology principal puts it on a branch and proposes it; accepted, it is in the model', async () => {
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Track the value of each supplier\'s contracts, line by line.' } }, r.keyed(r.root));
    const id = described.id;
    const readIt = () => gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
    r.modelReplies.push({ summary: 'Contracts and their lines, by supplier.', gaps: [{ what: 'contract', why: 'not in the organisation model yet' }], questions: [],
      blocks: [{ block: 'aggregate', purpose: 'contract value by supplier', uses: [] }] });
    await step();
    assert.equal((await readIt()).status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push({ types: TYPES, links: LINKS });
    await step();
    const sent = JSON.stringify(r.modelRequests[asked]!.body);
    assert.ok(sent.includes('Records not yet in the organisation model') && sent.includes('contract_id names contracts.id'), 'the systems\' unmodelled records, by structure');
    assert.ok(!sent.includes('Acme Ltd') && !sent.includes('1200'), 'never a record value');
    const built = await readIt();
    assert.equal(built.status, 'presenting', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.kind, p.name, p.status]), [['model', 'The organisation model', 'verified']]);
    let u = built;
    for (let i = 0; i < 4 && u.status !== 'presented'; i++) {
      await step();
      u = await readIt();
    }
    assert.equal(u.status, 'presented', u.failure ?? '');
    assert.ok(u.pieces[0]!.proposalId !== null, 'the model piece knows its first proposal');
    const mine = (await gateway.call(f.listProposals, { params: { engagementId }, query: {} }, asRoot())).proposals.filter((p) => p.payload['useCaseId'] === id);
    assert.deepEqual(mine.map((p) => [p.kind, p.requiredPermission]).sort(),
      [['link_type', 'ontology.confirm'], ['object_type', 'ontology.confirm'], ['object_type', 'ontology.confirm']], 'proposed by the Ontology principal, through derivation');
    assert.equal((await gateway.call(getManifest, { query: {} }, asRoot())).objectTypes.some((t) => t.properties.some((p) => p.apiName === 'supplier_name')), false,
      'nothing in the model before it is accepted');
    for (const p of [...mine.filter((x) => x.kind === 'object_type'), ...mine.filter((x) => x.kind === 'link_type')]) {
      const decided = await gateway.call(f.decideProposal, { params: { proposalId: p.id }, body: { decision: 'accept' } }, asRoot());
      assert.equal(decided.status, 'accepted', p.kind);
    }
    const manifest = await gateway.call(getManifest, { query: {} }, asRoot());
    const contract = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === contracts && c.sourceObject === 'contracts'))!;
    assert.ok(contract !== undefined, 'contracts are a type now');
    assert.deepEqual(contract.properties.map((p) => [p.apiName, p.dataType]).sort(), [['contract_id', 'string'], ['signed', 'date'], ['supplier_name', 'string'], ['value', 'decimal']],
      'as the use case drafted it, corrected from the derivation');
    assert.equal(contract.properties.find((p) => p.identityId === contract.titlePropertyIdentityId)?.apiName, 'supplier_name');
    const line = manifest.objectTypes.find((t) => t.contributingObjects.some((c) => c.connectionId === contracts && c.sourceObject === 'contract_lines'))!;
    assert.ok(manifest.linkTypes.some((l) => l.fromTypeId === contract.id && l.toTypeId === line.id), 'a contract linked to its lines');
  });
});

