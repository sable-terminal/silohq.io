// The capability registry (ENG-622), in a cell with live systems, an ontology and the AI FDE (its model faked):
// - each family of Silo's own blocks run through the registry gives exactly what its own engine gives (pipeline steps of
//   the data and mathematical families, CEL conditions and calculations, code, reading objects, a code function of the
//   organisation's model); what does not fit a block's contract is refused before it runs, and every run is recorded;
// - a composition is checked where its blocks connect: one whose types do not meet, or whose steps reach further than it
//   declares, is refused before anything runs; one that fits is published and runs step by step;
// - a developer's block is published only when its tests pass, versioned, found by what it does, used as a pipeline's
//   step, and offered to the AI FDE, which plans with it and builds a pipeline that uses it.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import * as f from '../../src/contracts/fde-orchestrator/engagement.contract.ts';
import * as uc from '../../src/contracts/fde-orchestrator/useCase.contract.ts';
import { putFunction } from '../../src/contracts/ontology/element.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import * as pl from '../../src/contracts/workspace/pipeline.contract.ts';
import * as rg from '../../src/contracts/workspace/registry.contract.ts';
import { loadConfig } from '../../src/config/index.config.ts';
import { openDatabases, type Databases } from '../../src/infra/postgres.infra.ts';
import { createServiceClient, type ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createFdeOrchestratorService } from '../../src/routes/fde-orchestrator/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { compileCel } from '../../src/services/expression-evaluator/cel.service.ts';
import { createOrchestrator } from '../../src/services/fde-orchestrator/orchestrator.service.ts';
import { runStepsWith, type Step, type Table } from '../../src/services/workspace/pipelineEngine.service.ts';
import { compile } from '../../src/services/workspace/pipelines.service.ts';
import { runSandboxed } from '../../src/utils/sandbox.util.ts';
import { solverFor } from '../../src/utils/solver.util.ts';
import { CELL_ID } from '../db/fixtures.helper.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { quiet } from './connect.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
let databases: Databases;
let services: ServiceClient;
let orchestrator: ReturnType<typeof createOrchestrator>;
let engagementId = '';

const asRoot = () => r.cell.as(r.root);
const run = (ref: string, inputs: Record<string, unknown>, params?: Record<string, unknown>) =>
  r.gateway.call(rg.runBlock, { params: { ref }, body: { inputs, ...(params === undefined ? {} : { params }) } }, asRoot());

const ORDERS: Table = { columns: ['supplier', 'units', 'day'], rows: [['a', 3, '2027-01-04'], ['b', 5, '2027-01-05'], ['a', 2, '2027-01-12'], ['c', 4, '2027-01-04']] };
const SUPPLIERS: Table = { columns: ['code', 'name'], rows: [['a', 'Acme'], ['b', 'Brill']] };

/** What the pipeline engine itself makes of the step: the same engine, the same CEL and tools as a pipeline's. */
async function direct(step: Record<string, unknown>, other?: Table): Promise<Table> {
  const parsed = pl.pipelineStep.parse(step) as Step;
  const tables = new Map<string, Table>([['table', ORDERS], ...(other === undefined ? [] : [['other', other] as const])]);
  return runStepsWith(tables, 'table', [parsed], compile, { solve: await solverFor([parsed]), code: runSandboxed });
}

const SHARE = 'def main(input):\n    rows = input["table"]\n    whole = sum(r["total_units"] for r in rows)\n    return {"table": [dict(r, share=r["total_units"] / whole) for r in rows]}\n';
const tablePort = (name: string) => ({ name, type: { kind: 'table' as const } });
const CODE_CONTRACT = {
  workload: 'function' as const, inputs: [tablePort('table')], outputs: [tablePort('table')], params: null, capabilities: { reads: [], proposes: [], writes: [] },
  limits: { timeMs: 10_000, memoryBytes: 256 << 20, outputBytes: 64 << 20 }, deterministic: true, backend: 'webassembly' as const, language: 'python' as const, guarantees: [], failures: [],
};
const shareBlock = (expectShare: number) => ({
  name: 'units_share', title: 'Share of all units', purpose: 'Each row\'s share of all units: total_units over the sum of total_units.', family: 'mathematical' as const,
  contract: CODE_CONTRACT, body: { kind: 'code' as const, language: 'python' as const, source: SHARE },
  tests: [{ name: 'a quarter and three quarters', inputs: { table: [{ total_units: 1 }, { total_units: 3 }] }, expect: { table: [{ total_units: 1, share: expectShare }, { total_units: 3, share: 0.75 }] } }],
});

before(async () => {
  r = await startRecognitionCell([
    { definition: createWorkspaceService(), name: 'workspace' },
    { definition: createFdeOrchestratorService({ schedule: false }), name: 'fde-orchestrator' },
  ]);
  // The AI FDE is Enterprise onboarding: a contract's entitlements, as in fdeUseCases.test.ts.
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
  const engagement = await r.gateway.call(f.startEngagement, {
    body: { name: 'Restocking', goals: 'Plan restocking from orders', engagementClass: 'enterprise', tokenBudget: 500, providerCostBudget: '25.00', rateLimits: { attemptsPerTask: 1 } },
  }, r.keyed(r.root));
  engagementId = engagement.id;
});

after(async () => {
  services?.close();
  await databases?.close();
  await r?.close();
});

describe('Silo\'s own blocks, through the registry (ENG-622)', () => {
  test('every pipeline step is a block, with its options as its settings; widgets, libraries, Cron pieces and scenarios are found too', async () => {
    const { blocks } = await r.gateway.call(rg.searchBlocks, { query: { origin: 'native' } }, asRoot());
    const refs = new Set(blocks.map((b) => b.ref));
    for (const op of ['filter', 'compute', 'select', 'join', 'aggregate', 'dedupe', 'sort', 'limit', 'unnest', 'union', 'traverse', 'extract']) assert.ok(refs.has(`silo.data.${op}`), op);
    for (const op of ['series', 'window', 'as_of_join', 'optimise']) assert.ok(refs.has(`silo.mathematical.${op}`), op);
    assert.ok(refs.has('silo.logic.code') && refs.has('silo.logic.condition') && refs.has('silo.mathematical.calculate') && refs.has('silo.integration.read_objects'));
    assert.ok(refs.has('silo.application.object_table') && refs.has('silo.logic.cron_metric') && refs.has('silo.process.cron_notify') && refs.has('silo.process.scenario'));
    const filter = blocks.find((b) => b.ref === 'silo.data.filter')!;
    assert.deepEqual(Object.keys((filter.contract.params as { properties: object }).properties), ['cel']);
    const libraries = await r.gateway.call(rg.searchBlocks, { query: { origin: 'library' } }, asRoot());
    assert.ok(libraries.blocks.some((b) => b.ref === 'silo.mathematical.scipy' && !b.runnable && b.contract.backend === 'container'));
    const joins = await r.gateway.call(rg.searchBlocks, { query: { q: 'join', input: 'table' } }, asRoot());
    assert.deepEqual(joins.blocks.map((b) => b.ref).sort(), ['silo.data.join', 'silo.mathematical.as_of_join']);
  });

  test('each family gives exactly what its own engine gives: steps, conditions and calculations, and code', async () => {
    const cases: [string, Record<string, unknown>, Table?][] = [
      ['silo.data.filter', { cel: 'units > 2' }],
      ['silo.data.aggregate', { by: ['supplier'], measures: [{ as: 'units', fn: 'sum', column: 'units' }] }],
      ['silo.data.join', { on: [['supplier', 'code']], kind: 'left' }, SUPPLIERS],
      ['silo.mathematical.window', { partition: ['supplier'], order: [{ column: 'day', direction: 'asc' }], functions: [{ as: 'running', fn: 'running_sum', column: 'units' }] }],
      ['silo.mathematical.series', { from: 'day', to: 'day', period: 'week', as: 'week' }],
      ['silo.mathematical.optimise', { as: 'pick', type: 'binary', objective: { sense: 'maximise', coefficient: 'units' }, constraints: [{ name: 'two', op: '<=', rhs: '2' }] }],
      ['silo.logic.code', { language: 'python', source: 'def main(rows):\n    return [r for r in rows if r["units"] % 2 == 1]\n' }],
    ];
    for (const [ref, params, other] of cases) {
      const op = ref.split('.')[2]!;
      const out = await run(ref, { table: ORDERS, ...(other === undefined ? {} : { other }) }, params);
      assert.equal(out.outcome, 'ok', `${ref}: ${out.failure}`);
      assert.deepEqual(out.outputs['table'], await direct({ op, ...params, ...(other === undefined ? {} : { input: 'other' }) }, other), ref);
    }
    const values = { units: 5, limit: 4 };
    const condition = await run('silo.logic.condition', { values }, { cel: 'units > limit' });
    assert.deepEqual([condition.outcome, condition.outputs['result']], ['ok', compileCel('units > limit', { units: 'dyn', limit: 'dyn' }).evaluate(values, { steps: 10_000, timeMs: 5 })]);
    const calculated = await run('silo.mathematical.calculate', { values }, { cel: 'units * 2 + limit' });
    assert.deepEqual([calculated.outcome, calculated.outputs['value']], ['ok', 14]);
  });

  test('reading objects gives what a pipeline reads, as the person; a code function of the model runs as the model runs it', async () => {
    const order = r.type('order');
    const propertyIds = ['supplier_id', 'units'].map((p) => order.properties.find((x) => x.apiName === p)!.identityId);
    const read = await run('silo.integration.read_objects', {}, { objectTypeId: order.id, propertyIds });
    assert.equal(read.outcome, 'ok', read.failure ?? '');
    const saved = await r.gateway.call(pl.createPipeline, { body: { name: 'Orders as read', document: { schemaVersion: '1', inputs: [{ id: 'objects', objectTypeId: order.id, propertyIds, limit: 10_000 }], steps: [] } } }, r.keyed(r.root));
    const previewed = await r.gateway.call(pl.previewPipeline, { params: { pipelineId: saved.id }, body: {} }, asRoot());
    const table = read.outputs['table'] as Table;
    assert.deepEqual(table.columns, previewed.columns);
    assert.deepEqual([...table.rows].map((x) => JSON.stringify(x)).sort(), [...previewed.rows].map((x) => JSON.stringify(x)).sort());
    assert.ok(table.rows.length > 0);

    const branch = await r.gateway.call(openBranch, { body: { name: 'a code function' } }, r.keyed(r.editor));
    const source = 'def main(items):\n    return [item["object"]["units"] * 2 for item in items]\n';
    await r.gateway.call(putFunction, { params: { branchId: branch.id, apiName: 'doubled_units' }, body: {
      kind: 'code', language: 'python', expression: source, inputs: { properties: [{ objectType: 'order', property: 'units' }] }, outputType: { dataType: 'integer' },
    } as never }, r.keyed(r.editor));
    const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Doubled units' } }, r.keyed(r.editor));
    await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, asRoot());
    await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, r.keyed(r.root));
    const items = [{ object: { units: 3 }, params: {} }, { object: { units: 7 }, params: {} }];
    const doubled = await run('fn.doubled_units', { items });
    const own = await runSandboxed('python', source, items);
    assert.deepEqual([doubled.outcome, doubled.outputs['values']], ['ok', own.ok ? own.value : 'failed']);
    assert.equal(doubled.trace.backend, 'webassembly');
  });

  test('what does not fit a block\'s contract is refused before it runs; a block that runs elsewhere says where; every run is recorded', async () => {
    const wrong = await run('silo.data.filter', { table: 5 }, { cel: 'true' });
    assert.equal(wrong.outcome, 'refused');
    assert.match(wrong.failure!, /^table is not a table/);
    const settings = await run('silo.data.filter', { table: ORDERS }, { cel: 7 });
    assert.equal(settings.outcome, 'refused');
    const chart = await run('silo.application.chart', {});
    assert.deepEqual([chart.outcome, chart.failure], ['refused', 'silo.application.chart runs only in an app: placed on a page in Studio and shown in the person\'s browser']);
    const failing = await run('silo.data.filter', { table: ORDERS }, { cel: 'nothing > 1' });
    assert.deepEqual([failing.outcome, failing.failure], ['failed', 'the condition does not compile: the CEL expression does not type check'], 'a column it names that the table lacks fails it');
    const filter = await r.gateway.call(rg.getBlock, { params: { ref: 'silo.data.filter' } }, asRoot());
    assert.ok(filter.runs.length >= 3);
    assert.ok(filter.runs.some((x) => x.outcome === 'ok') && filter.runs.some((x) => x.outcome === 'refused'));
    const [events] = await Promise.all([r.cell.migrate.query(`select count(*)::int as n from platform.outbox where organisation_id = $1 and payload->>'event' = 'block_run'`, [r.cell.org])]);
    assert.ok((events.rows[0] as { n: number }).n >= 3, 'each run audited');
  });
});

describe('composing blocks (ENG-622)', () => {
  test('a composition whose types do not meet is refused before anything runs, saying where', async () => {
    const checked = await r.gateway.call(rg.checkComposition, { body: {
      inputs: [{ name: 'limit', type: { kind: 'value', type: 'number' } }],
      body: { kind: 'composite', steps: [{ block: 'silo.data.join', params: { on: [['a', 'b']], kind: 'inner' }, inputs: { table: 'input.limit', other: 'step2.table' } }], outputs: { table: 'step1.table' } },
    } }, asRoot());
    assert.equal(checked.ok, false);
    assert.deepEqual(checked.problems.map((p) => [p.step, p.port]), [[1, 'table'], [1, 'other']]);
    assert.match(checked.problems[0]!.problem, /a number cannot go where a table is taken/);
    assert.match(checked.problems[1]!.problem, /step2\.table is not an output of an earlier step/);

    const before = await r.cell.migrate.query(`select count(*)::int as n from workspace.block_runs where organisation_id = $1`, [r.cell.org]);
    await assert.rejects(r.gateway.call(rg.publishBlock, { body: {
      name: 'mismatched', title: 'Mismatched', purpose: 'Joins a number', family: 'data', tests: [],
      contract: { ...CODE_CONTRACT, inputs: [{ name: 'limit', type: { kind: 'value', type: 'number' } }], language: null, backend: 'engine', deterministic: true },
      body: { kind: 'composite', steps: [{ block: 'silo.data.limit', params: { rows: 1 }, inputs: { table: 'input.limit' } }], outputs: { table: 'step1.table' } },
    } }, r.keyed(r.root)), { code: 'workspace.block_composition' });
    const after = await r.cell.migrate.query(`select count(*)::int as n from workspace.block_runs where organisation_id = $1`, [r.cell.org]);
    assert.equal((after.rows[0] as { n: number }).n, (before.rows[0] as { n: number }).n, 'nothing ran');
    const found = await r.gateway.call(rg.searchBlocks, { query: { q: 'mismatched' } }, asRoot());
    assert.equal(found.blocks.length, 0, 'nothing was kept');
  });

  test('a composite reaches no further than its contract says; one that fits is published and runs step by step', async () => {
    const order = r.type('order');
    const propertyIds = ['supplier_id', 'units'].map((p) => order.properties.find((x) => x.apiName === p)!.identityId);
    const body = {
      kind: 'composite' as const,
      steps: [
        { block: 'silo.integration.read_objects', params: { objectTypeId: order.id, propertyIds }, inputs: {} },
        { block: 'silo.data.aggregate', params: { by: ['supplier_id'], measures: [{ as: 'total_units', fn: 'sum', column: 'units' }] }, inputs: { table: 'step1.table' } },
        { block: 'silo.data.sort', params: { by: [{ column: 'supplier_id', direction: 'asc' }] }, inputs: { table: 'step2.table' } },
      ],
      outputs: { table: 'step3.table' },
    };
    const contract = { ...CODE_CONTRACT, inputs: [], language: null, backend: 'engine' as const, deterministic: false };
    await assert.rejects(r.gateway.call(rg.publishBlock, { body: { name: 'units_by_supplier', title: 'Units by supplier', purpose: 'Units ordered from each supplier', family: 'data', tests: [], contract, body } }, r.keyed(r.root)),
      (e: Error & { code?: string }) => e.code === 'workspace.block_composition' && /read objects, systems, which its contract does not declare/.test(e.message));
    const published = await r.gateway.call(rg.publishBlock, { body: {
      name: 'units_by_supplier', title: 'Units by supplier', purpose: 'Units ordered from each supplier', family: 'data', tests: [],
      contract: { ...contract, capabilities: { reads: ['objects', 'systems'], proposes: [], writes: [] } }, body,
    } }, r.keyed(r.root));
    assert.deepEqual([published.origin, published.version, published.contract.backend], ['composite', 1, 'engine']);
    const ran = await run('units_by_supplier', {});
    assert.equal(ran.outcome, 'ok', ran.failure ?? '');
    assert.deepEqual(ran.trace.steps.map((s) => [s.block, s.outcome]), [['silo.integration.read_objects', 'ok'], ['silo.data.aggregate', 'ok'], ['silo.data.sort', 'ok']]);
    assert.deepEqual((ran.outputs['table'] as Table).columns, ['supplier_id', 'total_units']);
  });
});

describe('a developer\'s block, found and used (ENG-622)', () => {
  test('published only when its tests pass; versioned; found by what it does', async () => {
    await assert.rejects(r.gateway.call(rg.publishBlock, { body: shareBlock(0.3) }, r.keyed(r.root)),
      (e: Error & { code?: string }) => e.code === 'workspace.block_tests_failed' && /a quarter and three quarters: table not as expected/.test(e.message));
    const published = await r.gateway.call(rg.publishBlock, { body: shareBlock(0.25) }, r.keyed(r.root));
    assert.deepEqual([published.origin, published.version, published.tests, published.lastTest?.passed, published.lastTest?.total], ['developer', 1, 1, 1, 1]);
    assert.deepEqual([published.contract.backend, published.contract.language], ['webassembly', 'python']);
    const found = await r.gateway.call(rg.searchBlocks, { query: { q: 'share of all units' } }, asRoot());
    assert.deepEqual(found.blocks.map((b) => b.ref), ['units_share']);
    const { name: _name, ...version } = shareBlock(0.25);
    await assert.rejects(r.gateway.call(rg.publishBlockVersion, { params: { ref: 'units_share' }, body: { ...version, expectedVersion: 2 } }, r.keyed(r.root)), { code: 'workspace.block_stale' });
    const second = await r.gateway.call(rg.publishBlockVersion, { params: { ref: 'units_share' }, body: { ...version, title: 'Share of all units (v2)', expectedVersion: 1 } }, r.keyed(r.root));
    assert.equal(second.version, 2);
    const read = await r.gateway.call(rg.getBlock, { params: { ref: 'units_share' } }, asRoot());
    assert.deepEqual(read.versions.map((v) => v.version), [2, 1]);
    const tested = await r.gateway.call(rg.testBlock, { params: { ref: 'units_share' }, body: { version: 1 } }, asRoot());
    assert.deepEqual([tested.version, tested.passed, tested.total], [1, 1, 1], JSON.stringify(tested.cases));
  });

  test('a pipeline uses it as a step, as the person', async () => {
    const order = r.type('order');
    const propertyIds = ['supplier_id', 'units'].map((p) => order.properties.find((x) => x.apiName === p)!.identityId);
    const steps = [
      { op: 'aggregate' as const, by: ['supplier_id'], measures: [{ as: 'total_units', fn: 'sum' as const, column: 'units' }] },
      { op: 'block' as const, block: 'units_share' },
      { op: 'sort' as const, by: [{ column: 'supplier_id', direction: 'asc' as const }] },
    ];
    const saved = await r.gateway.call(pl.createPipeline, { body: { name: 'Shares', document: { schemaVersion: '1', inputs: [{ id: 'orders', objectTypeId: order.id, propertyIds, limit: 10_000 }], steps } } }, r.keyed(r.root));
    const out = await r.gateway.call(pl.previewPipeline, { params: { pipelineId: saved.id }, body: {} }, asRoot());
    assert.equal(out.failedStep, null, out.failedStep?.message ?? '');
    assert.deepEqual(out.columns, ['supplier_id', 'total_units', 'share']);
    const whole = out.rows.reduce((n, row) => n + Number(row[1]), 0);
    for (const row of out.rows) assert.equal(row[2], Number(row[1]) / whole);
    const unknown = await r.gateway.call(pl.previewPipeline, { params: { pipelineId: saved.id }, body: { document: { schemaVersion: '1', inputs: [{ id: 'orders', objectTypeId: order.id, propertyIds, limit: 10_000 }], steps: [{ op: 'block', block: 'no_such_block' }] } } }, asRoot());
    assert.deepEqual(unknown.failedStep, { step: 1, message: 'there is no block no_such_block' });
  });

  test('the AI FDE is offered it, plans with it and builds a pipeline that uses it', async () => {
    const step = () => orchestrator.step(r.cell.org, engagementId);
    const described = await r.gateway.call(uc.describeUseCase, { params: { engagementId }, body: { description: 'What share of all units does each supplier have?' } }, r.keyed(r.root));
    const asked = r.modelRequests.length;
    r.modelReplies.push({
      summary: 'Each supplier\'s share of all units.', gaps: [], questions: [],
      blocks: [
        { block: 'aggregate', purpose: 'total units by supplier', uses: ['order', 'order.units', 'order.supplier_id'] },
        { block: 'block', purpose: 'each supplier\'s share, by the organisation\'s own block', uses: ['units_share'] },
      ],
    });
    await step();
    const readIt = () => r.gateway.call(uc.getUseCase, { params: { useCaseId: described.id } }, asRoot());
    const planned = await readIt();
    assert.equal(planned.status, 'asking', planned.failure ?? '');
    // ENG-626: what it must do, confirmed before it is built.
    const confirmed = await r.gateway.call(uc.confirmUseCaseRequirements, { params: { useCaseId: described.id },
      body: { requirements: planned.requirements.map((x) => ({ id: x.id, version: x.version })) } }, asRoot());
    assert.equal(confirmed.status, 'ready');
    assert.deepEqual(planned.plan!.blocks[1]!.uses, ['units_share'], 'a registered block is a name the plan may use');
    assert.deepEqual(planned.plan!.gaps, []);
    const compileSent = JSON.stringify(r.modelRequests[asked]!.body);
    assert.ok(compileSent.includes('The organisation\'s registered blocks') && compileSent.includes('units_share'), 'offered to the AI FDE');
    assert.ok(!compileSent.includes('silo.data.filter'), 'only the organisation\'s own blocks are listed; Silo\'s are its steps already');

    await r.gateway.call(uc.buildUseCase, { params: { useCaseId: described.id } }, asRoot());
    // ENG-627: the assurance FDE first (it finds nothing missing and writes no test), then the build.
    r.modelReplies.push({ depth: [{ dimension: 'functional_depth', adequate: true, note: 'Each supplier\'s share is what was asked.' }], tests: [] });
    r.modelReplies.push({ pipelines: [{
      name: 'Supplier shares', purpose: 'Each supplier\'s share of all units',
      inputs: [{ id: 'orders', objectType: 'order', properties: ['supplier_id', 'units'] }],
      steps: [
        { op: 'aggregate', by: ['supplier_id'], measures: [{ as: 'total_units', fn: 'sum', column: 'units' }] },
        { op: 'block', block: 'units_share' },
      ],
      figures: [],
    }] });
    let built = await readIt();
    for (let i = 0; i < 6 && ['assuring', 'building', 'verifying'].includes(built.status); i++) {
      await step();
      built = await readIt();
    }
    assert.notEqual(built.status, 'failed', built.failure ?? '');
    assert.deepEqual(built.pieces.map((p) => [p.name, p.status]), [['Supplier shares', 'verified']]);
    const buildSent = JSON.stringify(r.modelRequests.at(-1)!.body);
    assert.ok(buildSent.includes('units_share'), 'the build is offered it too');
  });
});
