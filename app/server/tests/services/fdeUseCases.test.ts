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
// ENG-626: the requirements contract: requirements proposed with the plan (a quote the person's words do not hold is an
// assumption), confirmed by a person before anything is built; a figure tied to the criterion it decides; a mandatory
// requirement left failed keeps the use case blocked, with nothing proposed, until someone who may waives it; a
// withdrawal without authority refused; the database's own rules; an accepted piece found again from its artefact, with
// the checks to run again, after a change months later.
// ENG-627: independent assurance: asked to build, the assurance FDE reviews the contract's depth (a shallow contract is
// flagged, what it lacks put to the owner before anything is built) and writes its tests from the person's words, never
// the plan; a build with a seeded defect is caught by its test and only the failing pipeline repaired, before anyone is
// asked about it; the engineering FDE cannot write, change or delete a test.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { changeConnectionStatus, createConnection, setConnectionSecrets } from '../../src/contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion } from '../../src/contracts/connect-registry/connector.contract.ts';
import * as f from '../../src/contracts/fde-orchestrator/engagement.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import * as uc from '../../src/contracts/fde-orchestrator/useCase.contract.ts';
import { listNotifications } from '../../src/contracts/notify/notification.contract.ts';
import { getCron } from '../../src/contracts/scheduler/cron.contract.ts';
import { getApp, listApps } from '../../src/contracts/studio/app.contract.ts';
import { getPipeline } from '../../src/contracts/workspace/pipeline.contract.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import { openDatabases, type Databases } from '../../src/infra/postgres.infra.ts';
import { createServiceClient, type ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createFdeOrchestratorService } from '../../src/routes/fde-orchestrator/index.route.ts';
import { createSchedulerService } from '../../src/routes/scheduler/index.route.ts';
import { service as studioService } from '../../src/routes/studio/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { createOrchestrator } from '../../src/services/fde-orchestrator/orchestrator.service.ts';
import type { AppTestResult, AppTestsInput } from '../../src/services/fde-orchestrator/appTests.service.ts';
import type { AppTestsRun } from '../../src/services/fde-orchestrator/deps.service.ts';
import type { BrowserRunner } from '../../src/infra/browserRunner.infra.ts';
import {
  checkPlan, resolveAction, resolveApp, resolveCron, resolveDraft, resolveModel, type ActionSource, type Unmodelled,
} from '../../src/services/fde-orchestrator/useCaseTasks.service.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { doc, quiet } from './connect.helper.ts';
import { EXTRA_ROWS, startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

/**
 * ENG-628: the cell's browser, stood in for (the real one is operated in app/web/tests/appTests.test.ts): each run's
 * input kept, the copy it was given read as it stood then, and its outcome scripted, passed unless one is queued.
 */
const appTestCalls: AppTestsInput[] = [];
const copiesSeen: { kind: string; archived: boolean; owner: string; generatedBy: string | null }[] = [];
const scripted: ('passed' | 'not_shown')[] = [];
const standInBrowser: BrowserRunner = { kind: 'local', origin: 'http://localhost:1', open: () => Promise.reject(new Error('stood in for')), close: async () => undefined };
const standInAppTests: AppTestsRun = async (input) => {
  appTestCalls.push(input);
  const { rows } = await r.cell.migrate.query<{ kind: string; archived_at: string | null; owner_membership_id: string; generated_by: string | null }>(
    'select kind, archived_at, owner_membership_id, generated_by from workspace.apps where id = $1', [input.app.appId]);
  copiesSeen.push({ kind: rows[0]!.kind, archived: rows[0]!.archived_at !== null, owner: rows[0]!.owner_membership_id, generatedBy: rows[0]!.generated_by });
  const outcome = scripted.shift() ?? 'passed';
  return {
    runner: 'local', refusedHosts: [],
    results: input.tests.map((t): AppTestResult => ({
      label: t.as.label, roleIds: [...t.as.roleIds], outcome: outcome === 'passed' ? 'passed' : 'failed', failureClass: outcome === 'passed' ? null : 'not_shown',
      statement: outcome === 'passed' ? 'Everything the test looks for is shown, and nothing was proposed.' : '"Supplier 1" is not on the page.',
      steps: [{ did: 'Opened the app', outcome: 'done', detail: null, screenshot: 'opened.jpg' },
        { did: 'Looked for "Supplier 1"', outcome: outcome === 'passed' ? 'done' : 'failed', detail: outcome === 'passed' ? null : 'it is not on the page', screenshot: 'step-01.jpg' }],
      consoleErrors: [], screenshots: [], trace: null, mutationIds: [],
    })),
  };
};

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
/** ENG-627: the orchestrator stepped until the use case reaches one of these (its tasks queue one another). */
const settleTo = async (id: string, ...statuses: string[]) => {
  for (let i = 0; i < 10; i++) {
    const u = await gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
    if (statuses.includes(u.status)) return u;
    await step();
  }
  return gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
};
/** ENG-627: an assurance FDE's reply that finds the contract deep enough and writes no test. */
const NOTHING_MISSING = { depth: [{ dimension: 'functional_depth', adequate: true, note: 'What was asked for is all there.' }], tests: [] };
/** ENG-626: every requirement still proposed, confirmed as it stands. */
const confirmAll = async (id: string) => {
  const u = await gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
  const proposed = u.requirements.filter((x) => x.status === 'proposed');
  return proposed.length === 0 ? u : gateway.call(uc.confirmUseCaseRequirements, { params: { useCaseId: id }, body: { requirements: proposed.map((x) => ({ id: x.id, version: x.version })) } }, asRoot());
};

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
  requirements: [
    { kind: 'objective', statement: 'Each supplier\'s units ordered, and its share of all units, to plan restocking', source: 'quoted', quote: 'what share of all  units is that',
      priority: 'mandatory', concern: 'business', acceptance: [{ criterion: 'The units ordered in all match what the business knows', check: 'figure' }], decidedBy: [1, 2] },
    { kind: 'constraint', statement: 'Only the orders the business counts are totalled', source: 'assumed', quote: 'ignored for an assumption', priority: 'optional', concern: 'business',
      acceptance: [], decidedBy: [1] },
    { kind: 'success_criterion', statement: 'Restocking is planned from it each week', source: 'quoted', quote: 'plan restocking every week', priority: 'optional', concern: 'business',
      acceptance: [{ criterion: 'The restocking plan uses it', check: 'person' }] },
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
/** ENG-627: the assurance FDE's first reply: the contract reviewed for depth (exception handling found lacking), and its test of the objective. */
const ASSURE_FIRST = {
  depth: [
    { dimension: 'functional_depth', adequate: true, note: 'Each supplier\'s units and share are what was asked.' },
    { dimension: 'exception_handling', adequate: false, note: 'Nothing says what happens to an order with no supplier.',
      missing: [{ kind: 'constraint', statement: 'An order with no supplier is reported, never dropped', priority: 'mandatory', concern: 'business',
        acceptance: [{ criterion: 'Orders with no supplier are shown', check: 'person' }] }] },
  ],
  tests: [{ requirement: 'REQ-001', criterion: 1, statement: 'All units ordered, worked out from every order',
    inputs: [{ id: 'o', objectType: 'order', properties: ['units'] }], steps: [], measure: { fn: 'sum', column: 'units' } }],
};
/** ENG-627: after the person said the figure is wrong (s03's order was cancelled), its test written again from their words. */
const ASSURE_AGAIN = {
  tests: [{ requirement: 'REQ-001', criterion: 1, statement: 'Units ordered, leaving out the cancelled supplier s03',
    inputs: [{ id: 'o', objectType: 'order', properties: ['units', 'supplier_id'] }], steps: [{ op: 'filter', cel: "supplier_id != 's03'" }],
    measure: { fn: 'sum', column: 'units' } }],
};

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
  orchestrator = createOrchestrator({ databases, services, logger: quiet, cellId: CELL_ID, providerPrice: { inputPerMillion: 3, outputPerMillion: 15 },
    browser: standInBrowser, appTests: standInAppTests });
  await r.cell.migrate.query('update billing.token_balances set purchased_remaining = 1000 where membership_id = $1', [r.root.membershipId]);
  const engagement = await gateway.call(f.startEngagement, {
    body: { name: 'Restocking', goals: 'Plan restocking from orders', tokenBudget: 500, providerCostBudget: '25.00', rateLimits: { attemptsPerTask: 1 } },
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
    // ENG-626: the requirements, proposed: a quote the person's words hold stays quoted (spacing aside); one they do not is an assumption.
    assert.deepEqual(u.requirements.map((x) => [x.ref, x.kind, x.priority, x.source, x.status, x.version]), [
      ['REQ-001', 'objective', 'mandatory', 'quoted', 'proposed', 1], ['REQ-002', 'constraint', 'optional', 'assumed', 'proposed', 1],
      ['REQ-003', 'success_criterion', 'optional', 'assumed', 'proposed', 1],
    ]);
    assert.equal(u.requirements[0]!.quote, 'what share of all  units is that');
    assert.equal(u.requirements[1]!.quote, null, 'an assumption carries no quote');
    assert.deepEqual(u.requirements[1]!.acceptance.map((c) => c.check), ['person'], 'ENG-627: a requirement with no criterion is decided by a person');
    assert.deepEqual(u.requirements[0]!.decisions, u.questions.map((q) => q.id), 'it rests on the questions whose answers decide it');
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
    const answered = await answer(choice!.id, 'Every order');
    assert.equal(answered.status, 'asking', 'ENG-626: answered, but its requirements are not confirmed yet');
    await assert.rejects(gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot()), { code: 'fde.use_case_not_ready' });
    const stale = answered.requirements[0]!;
    await assert.rejects(gateway.call(uc.confirmUseCaseRequirements, { params: { useCaseId }, body: { requirements: [{ id: stale.id, version: stale.version + 1 }] } }, asRoot()),
      { code: 'fde.requirement_changed' }, 'confirmed only at the version the person read');
    const ready = await confirmAll(useCaseId);
    assert.equal(ready.status, 'ready');
    assert.deepEqual(ready.requirements.map((x) => [x.status, x.version]), [['confirmed', 2], ['confirmed', 2], ['confirmed', 2]]);
  });

  test('ENG-627: asked to build, the assurance FDE reviews the contract\'s depth first: a shallow one is flagged, what it lacks put to the owner before anything is built', async () => {
    await gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot());
    assert.equal((await read()).status, 'assuring');
    const asked = r.modelRequests.length;
    r.modelReplies.push(ASSURE_FIRST);
    const u = await settleTo(useCaseId, 'asking', 'building', 'failed');
    assert.equal(u.status, 'asking', u.failure ?? '');
    const sent = r.modelRequests.slice(asked).map((m) => JSON.stringify(m.body));
    assert.equal(sent.length, 1);
    assert.ok(sent[0]!.includes('exception_handling') && sent[0]!.includes('Every order'), 'the depth review, with the people\'s answers');
    assert.ok(!sent[0]!.includes('total the units on orders by supplier'), 'never the engineering FDE\'s plan');
    assert.equal(u.depth!.dimensions.length, 10);
    assert.deepEqual(u.depth!.dimensions.filter((d) => !d.adequate).map((d) => d.dimension), ['exception_handling'], 'a shallow contract flagged');
    const raised = u.requirements[3]!;
    assert.deepEqual([raised.ref, raised.raisedBy, raised.status, raised.source, raised.priority], ['REQ-004', 'assurance', 'proposed', 'assumed', 'mandatory']);
    assert.deepEqual(u.depth!.raised, ['REQ-004']);
    assert.deepEqual(u.requirements[0]!.tests.map((t) => [t.criterion, t.statement, t.result]), [[1, 'All units ordered, worked out from every order', null]]);
    assert.deepEqual(u.requirements.slice(0, 3).map((x) => x.raisedBy), ['engineering', 'engineering', 'engineering']);
    await assert.rejects(gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot()), { code: 'fde.use_case_not_ready' }, 'nothing is built until the owner decides what was raised');
    const withdrawn = await gateway.call(uc.withdrawUseCaseRequirement, { params: { requirementId: raised.id },
      body: { version: raised.version, reason: 'Every order has a supplier: the ERP will not save one without' } }, asRoot());
    assert.equal(withdrawn.status, 'ready');
  });

  test('built from the answers: a draft that fails is sent back once and dropped; a figure the pipeline computes is tested independently, then put to a person', async () => {
    await gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push({ pipelines: [UNITS, BROKEN] }, { pipelines: [UNITS] });
    const u = await settleTo(useCaseId, 'confirming', 'repairing', 'blocked', 'failed');
    assert.equal(u.status, 'confirming', u.failure ?? '');
    const sent = r.modelRequests.slice(asked).map((m) => JSON.stringify(m.body));
    assert.equal(sent.length, 2, 'the drafts, and once more with what failed (the assurance FDE is not asked again: its tests stand)');
    assert.ok(sent[0]!.includes('Every order'), 'the answers go with the build');
    assert.ok(sent[1]!.includes('margin, which order does not have'), 'why it failed goes back');
    assert.deepEqual(u.pieces.map((p) => [p.name, p.status, p.rows]), [['Units by supplier', 'verified', 3]]);
    const figure = u.questions.find((q) => q.phase === 'figure')!;
    assert.deepEqual(figure.figure, { pipeline: 'Units by supplier', measure: 'the units ordered in all', value: 14 });
    assert.match(figure.question, /as 14\. Is that right\?$/);
    assert.ok(sent[0]!.includes('The requirements') && sent[0]!.includes('REQ-001'), 'the build reads the requirements');
    // ENG-626: a piece that names no requirement delivers the objective; its figure decides the objective's figure criterion.
    assert.deepEqual([figure.requirementId, figure.criterion], [u.requirements[0]!.id, 1]);
    assert.deepEqual(u.requirements.map((x) => [x.ref, x.status]), [['REQ-001', 'implemented'], ['REQ-002', 'blocked'], ['REQ-003', 'blocked'], ['REQ-004', 'withdrawn']]);
    assert.deepEqual(u.requirements[0]!.implementedBy, [{ piece: 'Units by supplier', kind: 'pipeline' }]);
    assert.match(u.requirements[0]!.reason!, /Criterion 1 is not decided yet: no figure for it has been confirmed/);
    assert.deepEqual(u.requirements[0]!.tests.map((t) => t.result), ['passed'], 'ENG-627: its own answer and the build\'s figure agree');
  });

  test('a figure said to be wrong: back to ready, and the next build hears what was said but never the figure', async () => {
    const figure = (await read()).questions.find((q) => q.phase === 'figure' && q.status === 'open')!;
    await assert.rejects(answer(figure.id, false), { code: 'fde.answer_invalid' }, 'a wrong figure is said in words');
    const back = await answer(figure.id, 'Leave out supplier s03: its order was cancelled');
    assert.equal(back.status, 'ready');
    assert.equal(back.requirements[0]!.status, 'failed', 'ENG-626: the objective\'s criterion was not met');
    assert.match(back.requirements[0]!.reason!, /Criterion 1 was not met: a person said the figure is wrong/);
    await gateway.call(uc.buildUseCase, { params: { useCaseId } }, asRoot());
    const asked = r.modelRequests.length;
    const corrected = { ...UNITS, steps: [{ op: 'filter', cel: "supplier_id != 's03'" }, ...UNITS.steps] };
    // ENG-627: a seeded defect: the build keeps only the cancelled supplier's orders.
    const defect = { ...UNITS, steps: [{ op: 'filter', cel: "supplier_id == 's03'" }, ...UNITS.steps] };
    r.modelReplies.push(ASSURE_AGAIN, { pipelines: [defect] }, { pipelines: [corrected] });
    const u = await settleTo(useCaseId, 'confirming', 'blocked', 'failed');
    const sent = r.modelRequests.slice(asked).map((m) => JSON.stringify(m.body));
    assert.equal(sent.length, 3, 'the assurance FDE again (the person corrected a figure its test decided), the build, and its repair');
    assert.ok(sent[0]!.includes('cancelled') && !sent[0]!.includes('as 14'), 'the assurance FDE hears what the person said, never the figure');
    assert.ok(sent[1]!.includes('cancelled') && !sent[1]!.includes('as 14'), 'what the person said, never the value it was shown');
    // The repair: only the failing pipeline, and why in words; never the test, its computation or its answer.
    assert.ok(sent[2]!.includes('does not match an independent computation') && sent[2]!.includes('Pipelines to repair') && sent[2]!.includes("supplier_id == 's03'"));
    assert.ok(!sent[2]!.includes('leaving out the cancelled supplier') && !sent[2]!.includes('All units ordered'), 'never the tests themselves');
    assert.equal(u.status, 'confirming', u.failure ?? '');
    const again = u.questions.find((q) => q.phase === 'figure' && q.status === 'open')!;
    assert.equal(again.figure!.value, 12, 'repaired before anyone was asked about it');
    assert.equal(u.questions.filter((q) => q.phase === 'figure' && q.status === 'open').length, 1, 'only the repaired figure is put to the person');
    assert.deepEqual(u.requirements[0]!.tests.map((t) => [t.statement, t.result]), [['Units ordered, leaving out the cancelled supplier s03', 'passed']],
      'the test written again from the person\'s correction');
    const trace = await gateway.call(uc.getRequirementTrace, { params: { requirementId: u.requirements[0]!.id } }, asRoot());
    assert.deepEqual(trace.verifications.filter((v) => v.method === 'test').map((v) => [v.round, v.result]), [[1, 'passed'], [2, 'failed'], [2, 'passed']],
      'the defect caught by its test, then repaired');
  });

  test('confirmed: proposed with the answers as its evidence; accepted, it is saved as the person who accepted it', async () => {
    const again = (await read()).questions.find((q) => q.phase === 'figure' && q.status === 'open')!;
    const confirmed = await answer(again.id, true);
    assert.equal(confirmed.status, 'presenting');
    assert.equal(confirmed.requirements[0]!.status, 'verified');
    await step();
    const u = await read();
    assert.equal(u.status, 'presented', u.failure ?? '');
    // ENG-626: the gate passed: the objective verified in this round; the optional ones held nothing.
    assert.equal(u.gate!.outcome, 'passed');
    assert.deepEqual(u.gate!.blockers, []);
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
    // ENG-626: a change to this pipeline months later finds what it was accepted to deliver, and the checks to run again.
    const affected = await gateway.call(uc.listAffectedRequirements, { query: { artefactKind: 'pipeline', artefactId: pipeline.id } }, asRoot());
    assert.deepEqual(affected.requirements.map((a) => [a.requirement.ref, a.useCaseId, a.artefactVersion]), [['REQ-001', useCaseId, pipeline.version]]);
    assert.deepEqual(affected.requirements[0]!.checks, [{ criterion: 1, statement: 'The units ordered in all match what the business knows', check: 'figure', lastResult: 'passed' }]);
    assert.deepEqual(affected.requirements[0]!.requirement.tests.map((t) => t.result), ['passed']);
  });


  test('abandoned while it waits; one that is presented is decided through its proposals instead', async () => {
    await assert.rejects(gateway.call(uc.abandonUseCase, { params: { useCaseId } }, asRoot()), { code: 'fde.use_case_presented' });
    const other = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Which suppliers in the north have no orders at all this year?' } }, r.keyed(r.root));
    const gone = await gateway.call(uc.abandonUseCase, { params: { useCaseId: other.id } }, asRoot());
    assert.equal(gone.status, 'abandoned');
    await step();
    assert.equal((await gateway.call(uc.getUseCase, { params: { useCaseId: other.id } }, asRoot())).status, 'abandoned', 'its queued compile does nothing');
  });

  test('ENG-626: a later direction amends a requirement: a new version in the person\'s words, the use case built for it again; its history kept', async () => {
    const before = await read();
    const objective = before.requirements[0]!;
    const amended = await gateway.call(uc.amendUseCaseRequirement, { params: { requirementId: objective.id },
      body: { version: objective.version, reason: 'Prioritise suppliers by margin as well', statement: 'Each supplier\'s units and share, with the margin it brings' } }, asRoot());
    assert.equal(amended.status, 'ready', 'presented, then changed: to be built again');
    const now = amended.requirements[0]!;
    assert.deepEqual([now.status, now.source, now.quote, now.version], ['confirmed', 'quoted', 'Each supplier\'s units and share, with the margin it brings', objective.version + 1]);
    const trace = await gateway.call(uc.getRequirementTrace, { params: { requirementId: objective.id } }, asRoot());
    assert.deepEqual(trace.versions.map((v) => [v.change, v.actor]), [
      ['proposed', 'fde'], ['confirmed', 'person'], ['implemented', 'platform'], ['failed', 'platform'], ['implemented', 'platform'], ['verified', 'platform'], ['amended', 'person'],
    ]);
    assert.ok(trace.links.some((l) => l.kind === 'applied_as' && l.artefactKind === 'pipeline'), 'what delivered it, kept');
    assert.deepEqual(trace.gates.map((g) => [g.outcome, g.satisfied]), [['passed', true]]);
    assert.ok(trace.verifications.some((v) => v.method === 'figure' && v.result === 'failed') && trace.verifications.some((v) => v.method === 'figure' && v.result === 'passed'));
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

  test('built: the app is previewed and the Action its system cannot write is reported; ENG-626: its requirement failed, the gate holds everything back until someone who may waives it', async () => {
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Track every supplier\'s rating, and let us re-rate one after a review.' } }, r.keyed(r.root));
    r.modelReplies.push({ summary: 'A tracker of supplier ratings, and an Action to re-rate one.', gaps: [], questions: [],
      blocks: [{ block: 'app', purpose: 'watch ratings', uses: ['supplier', 'supplier.rating'] }, { block: 'action', purpose: 're-rate a supplier', uses: ['supplier.rating'] }],
      requirements: [
        { kind: 'objective', statement: 'Every supplier\'s rating tracked in one place', source: 'quoted', quote: 'Track every supplier\'s rating', priority: 'mandatory', concern: 'business',
          acceptance: [{ criterion: 'An app shows each supplier with its rating.', check: 'person' }] },
        { kind: 'functional', statement: 'A supplier re-rated after a review', source: 'quoted', quote: 'let us re-rate one after a review', priority: 'mandatory', concern: 'business',
          acceptance: [{ criterion: 'An Action sets a supplier\'s rating, staged for approval', check: 'build' }] },
        { kind: 'non_functional', statement: 'Only people who may see suppliers see their ratings', source: 'assumed', priority: 'optional', concern: 'security',
          acceptance: [{ criterion: 'The app reads as the person', check: 'build' }] },
      ] });
    await step();
    const id = described.id;
    const readIt = () => gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
    assert.equal((await readIt()).status, 'asking', 'nothing to ask, but its requirements to confirm');
    assert.equal((await confirmAll(id)).status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push(NOTHING_MISSING, { apps: [{ ...TRACKER, implements: ['REQ-001', 'REQ-003'] }], actions: [{ ...RATE, implements: ['req 2'] }] });
    const built = await settleTo(id, 'confirming', 'presenting', 'blocked', 'failed');
    assert.equal(r.modelRequests.length, asked + 2, 'the assurance FDE, then the build: an Action its system cannot write is not sent back to the model');
    assert.equal(built.status, 'confirming', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.kind, p.name, p.status]), [['action', 'rate_supplier', 'failed'], ['app', 'Supplier ratings', 'verified']]);
    assert.match(built.pieces[0]!.failure!, /Silo cannot change suppliers yet: crm and erp have not earned writes yet/);
    assert.match(built.pieces[1]!.summary!, /^Tracks suppliers: Name, Region and Rating, measured by Rating\.$/, 'no button: its Action was not verified');
    assert.deepEqual(built.requirements.map((x) => [x.ref, x.status]), [['REQ-001', 'implemented'], ['REQ-002', 'failed'], ['REQ-003', 'implemented']]);
    assert.match(built.requirements[1]!.reason!, /the Action rate_supplier failed \(Silo cannot change suppliers yet/);
    assert.match(built.requirements[2]!.reason!, /No independent check covers it yet/, 'ENG-627: Silo\'s own checks are never enough on their own');
    // A person decides whether the app does what REQ-001 says.
    const acceptance = built.questions.find((q) => q.phase === 'acceptance')!;
    assert.equal(acceptance.question, 'REQ-001: An app shows each supplier with its rating. Does what Silo built do this?');
    assert.equal((await answer(acceptance.id, true)).status, 'presenting');

    const blocked = await settleTo(id, 'blocked', 'presented', 'failed');
    assert.equal(blocked.status, 'blocked', 'a mandatory requirement failed: nothing is presented as finished');
    assert.equal(blocked.gate!.outcome, 'refused');
    assert.deepEqual(blocked.gate!.blockers.map((b) => [b.ref, b.status]), [['REQ-002', 'failed']]);
    assert.deepEqual(blocked.pieces.map((p) => p.proposalId), [null, null], 'not even the app that works is proposed');
    const mine = (await gateway.call(f.listProposals, { params: { engagementId }, query: {} }, asRoot())).proposals.filter((p) => p.payload['useCaseId'] === id);
    assert.deepEqual(mine, []);
    // The platform's rule, which no principal overrides: presented only with a gate that passed.
    await assert.rejects(r.cell.migrate.query(`update fde.fde_use_cases set status = 'presented' where id = $1`, [id]), /presented only once its release gate passes/);

    // Decision 5: a business requirement is withdrawn or waived by the use case's owner (a member who is not is refused); a
    // security one only by someone holding fde.requirement_security; never without a reason.
    const req2 = blocked.requirements[1]!;
    await assert.rejects(gateway.call(uc.withdrawUseCaseRequirement, { params: { requirementId: req2.id }, body: { version: req2.version, reason: 'Not needed now' } }, r.cell.as(r.viewer)),
      (e: { code?: string }) => e.code === 'fde.not_permitted', 'a withdrawal without authority is refused');
    const req3 = blocked.requirements[2]!;
    await assert.rejects(gateway.call(uc.withdrawUseCaseRequirement, { params: { requirementId: req3.id }, body: { version: req3.version, reason: 'Covered elsewhere' } }, r.cell.as(r.viewer)),
      (e: { code?: string; message?: string }) => e.code === 'fde.not_permitted' && /fde\.requirement_security/.test(e.message ?? ''));
    await assert.rejects(gateway.call(uc.waiveUseCaseRequirement, { params: { requirementId: req3.id }, body: { version: req3.version, reason: 'Covered elsewhere' } }, asRoot()),
      { code: 'fde.waive_optional' }, 'only a mandatory requirement is waived');
    const waived = await gateway.call(uc.waiveUseCaseRequirement, { params: { requirementId: req2.id },
      body: { version: req2.version, reason: 'Re-rating waits until the ERP earns writes; tracking is wanted now' } }, asRoot());
    assert.equal(waived.status, 'presenting', 'its last blocker waived: to the gate again');
    assert.deepEqual([waived.requirements[1]!.status, waived.requirements[1]!.reason], ['waived', 'Re-rating waits until the ERP earns writes; tracking is wanted now']);

    const presented = await settleTo(id, 'presented', 'blocked', 'failed');
    assert.equal(presented.status, 'presented', presented.failure ?? '');
    assert.deepEqual([presented.gate!.outcome, presented.gate!.blockers], ['passed', []]);
    const proposalId = presented.pieces[1]!.proposalId!;
    const proposal = await gateway.call(f.getProposal, { params: { proposalId } }, asRoot());
    assert.equal(proposal.kind, 'studio_app');
    assert.deepEqual(proposal.evidence.map((e) => e.type), ['organisation_statement', 'probe']);
    const decided = await gateway.call(f.decideProposal, { params: { proposalId }, body: { decision: 'accept' } }, asRoot());
    assert.equal(decided.status, 'accepted');
    const { rows } = await r.cell.migrate.query('select app_id from fde.fde_proposal_targets where proposal_id = $1', [proposalId]);
    const app = await gateway.call(getApp, { params: { appId: rows[0].app_id as string } }, asRoot());
    assert.deepEqual([app.app.name, app.app.generatedBy, app.app.ownerMembershipId], ['Supplier ratings', 'ai_fde', r.root.membershipId]);
    // ENG-626: the app delivers REQ-001 and REQ-003, at the version accepted: a change to it finds them, and the checks to run again.
    const affected = await gateway.call(uc.listAffectedRequirements, { query: { artefactKind: 'app', artefactId: app.app.id } }, asRoot());
    assert.deepEqual(affected.requirements.map((a) => [a.requirement.ref, a.artefactVersion, a.checks.map((c) => [c.check, c.lastResult])]),
      [['REQ-001', 1, [['person', 'passed']]], ['REQ-003', 1, [['build', 'passed']]]]);
  });

  test('ENG-626: the database holds the contract\'s rules whatever a service does', async () => {
    const { rows } = await r.cell.migrate.query(
      `select r.id, r.organisation_id, r.version from fde.fde_requirements r join fde.fde_use_cases u on u.id = r.use_case_id where u.status = 'presented' order by r.created_at limit 1`);
    const { id, organisation_id: org, version } = rows[0] as { id: string; organisation_id: string; version: number };
    const insert = (fields: Record<string, unknown>) => r.cell.migrate.query(
      `insert into fde.fde_requirement_versions (organisation_id, requirement_id, version, kind, priority, concern, status, statement, source, quote, acceptance, change, reason, actor, changed_by, changed_by_principal, round)
       values ($1, $2, $3, 'objective', $4, $5, $6, 'x', 'assumed', null, $7, $8, $9, $10, $11, $12, $13)`,
      [org, id, fields['version'] ?? version + 1, fields['priority'] ?? 'mandatory', fields['concern'] ?? 'business', fields['status'], JSON.stringify(fields['acceptance'] ?? [{ criterion: 'x', check: 'build' }]),
        fields['change'] ?? fields['status'], fields['reason'] ?? null, fields['actor'], fields['changedBy'] ?? null, fields['principal'] ?? null, fields['round'] ?? null]);
    await assert.rejects(insert({ status: 'verified', actor: 'person', changedBy: r.root.membershipId }), /check constraint/, 'a person never says a requirement is verified');
    await assert.rejects(insert({ status: 'confirmed', change: 'confirmed', actor: 'platform', round: 1 }), /check constraint/, 'the platform never confirms for a person');
    await assert.rejects(insert({ status: 'waived', actor: 'person', changedBy: r.root.membershipId }), /check constraint/, 'a waiver has a reason');
    await assert.rejects(insert({ status: 'waived', concern: 'platform_control', reason: 'x', actor: 'person', changedBy: r.root.membershipId }), /check constraint/,
      'a platform security control is never waived');
    await assert.rejects(insert({ status: 'confirmed', actor: 'person', changedBy: r.root.membershipId, acceptance: [] }), /check constraint/, 'every requirement has a criterion');
    await assert.rejects(insert({ version: version + 2, status: 'confirmed', actor: 'person', changedBy: r.root.membershipId }), /its next version is/, 'versions follow on');
    await assert.rejects(r.cell.app.query('delete from fde.fde_requirements where id = $1', [id]), /permission denied/, 'a requirement is never deleted');
    await assert.rejects(r.cell.app.query('update fde.fde_requirement_versions set statement = $2 where requirement_id = $1', [id, 'changed']), /permission denied/,
      'a version is never changed');
    await assert.rejects(r.cell.app.query('update fde.fde_requirements set status = $2 where id = $1', [id, 'verified']), /permission denied/,
      'what a requirement says now changes only by a new version');
    // ENG-627: an implementer's attempt to write, weaken or remove an assurance test is refused.
    const { rows: tests } = await r.cell.migrate.query('select * from fde.fde_assurance_tests order by created_at limit 1');
    const t = tests[0] as Record<string, unknown>;
    const { rows: principals } = await r.cell.migrate.query(`select service_principal_id from fde.fde_principals where role = 'application' and organisation_id = $1 limit 1`, [org]);
    await assert.rejects(r.cell.migrate.query(
      `insert into fde.fde_assurance_tests (id, organisation_id, use_case_id, requirement_id, requirement_version, criterion, kind, statement, reference, tolerance, author_principal)
       values ($1, $2, $3, $4, $5, $6, 'known_answer', 'whatever is built passes', $7, 1000000, $8)`,
      [uuidv7(), org, t['use_case_id'], t['requirement_id'], t['requirement_version'], t['criterion'], JSON.stringify(t['reference']), principals[0].service_principal_id]),
    /violates foreign key/, 'only an assurance principal writes a test');
    await assert.rejects(r.cell.app.query('update fde.fde_assurance_tests set tolerance = 1000000 where id = $1', [t['id']]), /permission denied/, 'a test is never weakened');
    await assert.rejects(r.cell.app.query('delete from fde.fde_assurance_tests where id = $1', [t['id']]), /permission denied/, 'nor removed');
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
    assert.equal((await readIt()).status, 'asking', 'ENG-626: its objective, the person\'s own words, to confirm');
    assert.equal((await confirmAll(id)).status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    r.modelReplies.push(NOTHING_MISSING, { crons: [{ name: 'High ratings in the north', purpose: 'Tell me when a northern supplier is rated above 50', objectType: 'supplier',
      when: [{ property: 'rating', is: 'above', value: 50 }, { property: 'region', is: 'equal', value: 'north' }], cadence: 'daily', tell: 'any' }] });
    const built = await settleTo(id, 'confirming', 'presenting', 'blocked', 'failed');
    assert.equal(built.status, 'confirming', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.kind, p.name, p.status, p.rows]), [['cron', 'High ratings in the north', 'verified', 1]], 'Kilo, rated 95 in the north');
    assert.match(built.pieces[0]!.summary!, /It was not replayed against history: Silo holds none of it to replay it against\.$/, 'ENG-611: no Warehouse here, so said, not refused');
    // ENG-627: its goal (the person's words) is confirmed by them: Silo's own checks are not enough on their own.
    await answer(built.questions.find((q) => q.phase === 'acceptance')!.id, true);
    const presented = await settleTo(id, 'presented', 'blocked', 'failed');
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
    assert.equal((await readIt()).status, 'asking', 'ENG-626: its objective, the person\'s own words, to confirm');
    assert.equal((await confirmAll(id)).status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push(NOTHING_MISSING, { types: TYPES, links: LINKS });
    await settleTo(id, 'confirming', 'presenting', 'blocked', 'failed');
    const sent = JSON.stringify(r.modelRequests[asked + 1]!.body);
    assert.ok(sent.includes('Records not yet in the organisation model') && sent.includes('contract_id names contracts.id'), 'the systems\' unmodelled records, by structure');
    assert.ok(!sent.includes('Acme Ltd') && !sent.includes('1200'), 'never a record value');
    const built = await readIt();
    assert.equal(built.status, 'confirming', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.kind, p.name, p.status]), [['model', 'The organisation model', 'verified']]);
    await answer(built.questions.find((q) => q.phase === 'acceptance')!.id, true);
    let u = await readIt();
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

describe('the assurance FDE operates what is built in the cell\'s browser (ENG-628)', () => {
  const TRACKER = { name: 'Supplier ratings', purpose: 'Watch every supplier\'s rating', objectType: 'supplier', columns: ['region', 'rating'], measure: 'rating' };

  test('its app tests run against a copy of the app made for them; a failure goes back as the kind of failure it was, is repaired, then passes', async () => {
    // Last in the file, after many model calls within the minute: the engagement's rate raised for one more use case.
    await gateway.call(f.setEngagementLimits, { params: { engagementId }, body: { rateLimits: { modelCallsPerMinute: 600 } } }, asRoot());
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'Show our planners every supplier with its rating.' } }, r.keyed(r.root));
    r.modelReplies.push({ summary: 'A tracker of supplier ratings for planners.', gaps: [], questions: [],
      blocks: [{ block: 'app', purpose: 'watch ratings', uses: ['supplier', 'supplier.rating'] }],
      requirements: [{ kind: 'objective', statement: 'Planners see every supplier with its rating', source: 'quoted', quote: 'Show our planners every supplier with its rating',
        priority: 'mandatory', concern: 'business', acceptance: [{ criterion: 'An app shows each supplier with its rating.', check: 'person' }] }] });
    await step();
    const id = described.id;
    assert.equal((await confirmAll(id)).status, 'ready');
    await gateway.call(uc.buildUseCase, { params: { useCaseId: id } }, asRoot());
    const asked = r.modelRequests.length;
    r.modelReplies.push(
      { ...NOTHING_MISSING, appTests: [
        { requirement: 'REQ-001', criterion: 1, statement: 'A planner opening it sees Supplier 1 among the suppliers', role: 'member',
          steps: [{ do: 'see', text: 'Supplier 1' }], expect: 'shown' },
        // Never as a role that approves, and never as one the organisation does not have.
        { requirement: 'REQ-001', criterion: 1, statement: 'An administrator sees it', role: 'Super admin', steps: [], expect: 'shown' },
        { requirement: 'REQ-001', criterion: 1, statement: 'A buyer sees it', role: 'Buyer', steps: [], expect: 'shown' },
      ] },
      { apps: [{ ...TRACKER, implements: ['REQ-001'] }] },
      { apps: [{ ...TRACKER, columns: ['region', 'rating', 'email'], implements: ['REQ-001'] }] });
    scripted.push('not_shown');
    const before = appTestCalls.length;
    const built = await settleTo(id, 'confirming', 'presenting', 'blocked', 'failed');
    assert.equal(built.status, 'confirming', built.failure ?? '');

    // The assurance FDE was told who it may test as, and which roles approve.
    const assured = JSON.stringify(r.modelRequests[asked]!.body);
    assert.match(assured, /The roles/);
    assert.match(assured, /Super admin \(approving: never tested as\)/);
    const { rows: tests } = await r.cell.migrate.query<{ kind: string; reference: { role: { name: string }; label: string; expect: string } }>(
      `select kind, reference from fde.fde_assurance_tests where use_case_id = $1`, [id]);
    assert.deepEqual(tests.map((t) => [t.kind, t.reference.role.name, t.reference.label, t.reference.expect]), [['app', 'Member', 'member', 'shown']]);

    // Run twice: failed, repaired, passed. Each against a copy made for the test: in no one's list, archived after.
    const runs = appTestCalls.slice(before);
    assert.equal(runs.length, 2);
    assert.deepEqual(runs.map((x) => [x.startedBy, x.app.version, x.tests.length, x.tests[0]!.as.label]),
      [[r.root.membershipId, 1, 1, 'member'], [r.root.membershipId, 1, 1, 'member']]);
    assert.deepEqual(copiesSeen.slice(-2), [
      { kind: 'test_fixture', archived: false, owner: r.root.membershipId, generatedBy: 'ai_fde' },
      { kind: 'test_fixture', archived: false, owner: r.root.membershipId, generatedBy: 'ai_fde' }]);
    const { rows: copies } = await r.cell.migrate.query<{ archived_at: string | null }>('select archived_at from workspace.apps where id = any($1::uuid[])',
      [runs.map((x) => x.app.appId)]);
    assert.ok(copies.length === 2 && copies.every((c) => c.archived_at !== null), 'each copy archived with its run');
    for (const filter of ['mine', 'archived'] as const) {
      const listed = await gateway.call(listApps, { query: { filter } }, asRoot());
      assert.ok(!listed.apps.some((a) => runs.some((x) => x.app.appId === a.id)), `a copy is in no list (${filter})`);
    }

    // The builder was told what kind of failure it was, never what the test looked for.
    const repair = r.modelRequests.slice(asked).map((q) => JSON.stringify(q.body)).find((b) => b.includes('Apps to repair'))!;
    assert.match(repair, /Supplier ratings was opened in a browser as a person would, and: someone who uses it did not find on it what the person said they need to see/);
    assert.doesNotMatch(repair, /Supplier 1/, 'never what the test looked for');

    // Each run kept against the exact definition it operated.
    const { rows: kept } = await r.cell.migrate.query<{ outcome: string; failure_class: string | null; piece: string; definition_hash: string; identity: string; runner: string }>(
      'select outcome, failure_class, piece, definition_hash, identity, runner from fde.fde_browser_runs where use_case_id = $1 order by ended_at', [id]);
    assert.deepEqual(kept.map((k) => [k.outcome, k.failure_class, k.piece, k.identity, k.runner]),
      [['failed', 'not_shown', 'Supplier ratings', 'member', 'local'], ['passed', null, 'Supplier ratings', 'member', 'local']]);
    assert.ok(kept.every((k) => /^[0-9a-f]{64}$/.test(k.definition_hash)));
    assert.notEqual(kept[0]!.definition_hash, kept[1]!.definition_hash, 'the repaired app is a different definition');

    // Shown on the requirement: the app test, its latest run, step by step.
    const test = built.requirements[0]!.tests[0]!;
    assert.deepEqual([test.kind, test.result, test.run?.outcome, test.run?.role, test.run?.piece], ['app', 'passed', 'passed', 'Member', 'Supplier ratings']);
    assert.deepEqual(test.run!.steps.map((x) => [x.did, x.outcome]), [['Opened the app', 'done'], ['Looked for "Supplier 1"', 'done']]);
    assert.equal(test.run!.evidence, false, 'no object storage here: the words are kept, and said so');
  });
});

describe('ENG-763: regulatory review sends a regulatory requirement to the compliance officer', () => {
  test('proposed, it goes to the compliance officer, who is told; only they confirm it, and their decision closes its review', async () => {
    const officer = await r.cell.member('compliance@acme.example', 'Security reviewer');
    await gateway.call(f.setAiEngineerSettings, { body: { regulatoryReview: true, complianceOfficerMembershipId: officer.membershipId } }, asRoot());
    const described = await gateway.call(uc.describeUseCase, { params: { engagementId },
      body: { description: 'Keep a record of every supplier\'s rating, as the regulator requires.' } }, r.keyed(r.root));
    r.modelReplies.push({ summary: 'A record of supplier ratings.', gaps: [], questions: [],
      blocks: [{ block: 'app', purpose: 'keep the record', uses: ['supplier', 'supplier.rating'] }],
      requirements: [
        { kind: 'objective', statement: 'Every supplier\'s rating recorded', source: 'quoted', quote: 'Keep a record of every supplier\'s rating', priority: 'mandatory',
          concern: 'business', acceptance: [{ criterion: 'An app shows each supplier with its rating.', check: 'person' }] },
        { kind: 'constraint', statement: 'Kept as the regulator requires', source: 'quoted', quote: 'as the regulator requires', priority: 'mandatory',
          concern: 'regulatory', acceptance: [{ criterion: 'The compliance officer confirms the record meets the rule', check: 'person' }] },
      ] });
    await step();
    const id = described.id;
    const readIt = () => gateway.call(uc.getUseCase, { params: { useCaseId: id } }, asRoot());
    const u = await readIt();
    const [business, regulatory] = u.requirements;
    assert.deepEqual([business!.concern, regulatory!.concern], ['business', 'regulatory']);
    const reviews = async () => (await gateway.call(f.listEscalations, { params: { engagementId } }, asRoot())).escalations.filter((x) => x.cause === 'regulated_requirement');
    const [review] = await reviews();
    assert.deepEqual([review!.path, review!.status, review!.requirementId, review!.useCaseId], ['compliance_officer', 'open', regulatory!.id, id]);

    const waiting = await gateway.call(f.listMyComplianceReviews, {}, r.cell.as(officer));
    assert.deepEqual(waiting.reviews.map((x) => [x.escalationId, x.requirementId, x.ref, x.statement, x.useCaseId]),
      [[review!.id, regulatory!.id, 'REQ-002', 'Kept as the regulator requires', id]], 'what waits on them, in its words');
    assert.deepEqual((await gateway.call(f.listMyComplianceReviews, {}, asRoot())).reviews, [], 'nothing for anyone else');

    await step();
    const told = await gateway.call(listNotifications, { query: {} }, r.cell.as(officer));
    assert.ok(told.notifications.some((n) => n.kind === 'compliance_review' && n.fdeEscalationId === review!.id), 'the officer is told');
    await step();
    const notices = (await gateway.call(listNotifications, { query: {} }, r.cell.as(officer))).notifications.filter((n) => n.kind === 'compliance_review');
    assert.deepEqual(notices.map((n) => n.channel).sort(), ['email', 'in_app'], 'once, in the product and by email');

    await assert.rejects(confirmAll(id), { code: 'fde.compliance_officer_only' }, 'the use case\'s owner cannot confirm a regulatory requirement');
    await assert.rejects(gateway.call(f.resolveEscalation, { params: { escalationId: review!.id }, body: { note: 'fine' } }, asRoot()), { code: 'fde.compliance_officer_only' });
    await assert.rejects(gateway.call(uc.withdrawUseCaseRequirement, { params: { requirementId: regulatory!.id }, body: { version: regulatory!.version, reason: 'not needed' } },
      asRoot()), { code: 'fde.compliance_officer_only' });
    await gateway.call(uc.confirmUseCaseRequirements, { params: { useCaseId: id }, body: { requirements: [{ id: business!.id, version: business!.version }] } }, asRoot());
    assert.equal((await readIt()).status, 'asking', 'nothing is built while the officer has not decided');
    await assert.rejects(gateway.call(uc.confirmUseCaseRequirements, { params: { useCaseId: id }, body: { requirements: [{ id: business!.id, version: business!.version + 1 }] } },
      r.cell.as(officer)), { code: 'fde.not_permitted' }, 'the officer decides regulatory requirements only');
    const decided = await gateway.call(uc.confirmUseCaseRequirements, { params: { useCaseId: id }, body: { requirements: [{ id: regulatory!.id, version: regulatory!.version }] } },
      r.cell.as(officer));
    assert.deepEqual(decided.requirements.map((x) => x.status), ['confirmed', 'confirmed']);
    assert.equal(decided.status, 'ready');
    const [closed] = await reviews();
    assert.deepEqual([closed!.status, closed!.resolvedBy], ['resolved', officer.membershipId], 'their decision closes the review');
    assert.deepEqual((await gateway.call(f.listMyComplianceReviews, {}, r.cell.as(officer))).reviews, [], 'nothing waits on them now');
    await gateway.call(uc.abandonUseCase, { params: { useCaseId: id } }, asRoot());
    await gateway.call(f.setAiEngineerSettings, { body: { regulatoryReview: false } }, asRoot());
  });
});
