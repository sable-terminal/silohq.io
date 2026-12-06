// Metric conditions on Crons (D423): "tell me when it goes off target". A metric is defined once on the ontology with a
// target; a Cron with no question watches it, worked out as the Cron at each run. went_off_target holds when the metric
// is off its target now and was not at the run before (the first run: when it is off); off_target holds at every run
// it is off. A Cron naming a metric the owner cannot use, or one with no target, is refused; one with no question
// notifies or escalates, never reports or acts.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { putMetric } from '../../src/contracts/ontology/element.contract.ts';
import { getManifest } from '../../src/contracts/ontology/manifest.contract.ts';
import { approveProposal, mergeProposal, openBranch, submitProposal } from '../../src/contracts/ontology/proposal.contract.ts';
import { measureMetrics } from '../../src/contracts/compile/compile.contract.ts';
import { removeMyCalculation, removeMyMetric, saveMyCalculation, saveMyMetric } from '../../src/contracts/compile/personalModel.contract.ts';
import { createCron, getCron, listCronRuns, runCronNow } from '../../src/contracts/scheduler/cron.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createSchedulerService } from '../../src/routes/scheduler/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';

let r: RecognitionCell;
const ids: Record<string, string> = {};
const keyed = () => ({ ...r.cell.as(r.root), idempotencyKey: uuidv7() });

async function until<T>(what: string, check: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

const watch = (name: string, condition: Record<string, unknown>, actions: unknown[] = [{ kind: 'notify' }]) => r.gateway.call(createCron, {
  body: { name, trigger: { schedule: '0 6 * * *' }, condition: condition as never, actions: actions as never },
}, keyed());

/** Runs the Cron now and waits for the run: its condition's outcome and what its actions did. */
async function runNow(cronId: string): Promise<{ outcome: string | null; actions: string[] }> {
  const before = (await r.gateway.call(listCronRuns, { params: { cronId }, query: {} }, r.cell.as(r.root))).runs.length;
  await r.gateway.call(runCronNow, { params: { cronId } }, r.cell.as(r.root));
  const runs = await until('the run', async () => {
    const all = (await r.gateway.call(listCronRuns, { params: { cronId }, query: {} }, r.cell.as(r.root))).runs;
    return all.length > before && all[0]!.status !== 'running' ? all : undefined;
  });
  assert.equal(runs[0]!.status, 'completed', JSON.stringify(runs[0]));
  return { outcome: runs[0]!.conditionOutcome, actions: runs[0]!.actions.map((a) => a.outcome) };
}

before(async () => {
  r = await startRecognitionCell([
    { definition: compileService, name: 'compile' },
    { definition: createSchedulerService(), name: 'scheduler', env: { SCHEDULER_TICK_MS: '150' } },
  ]);
  // Two metrics on suppliers: four of twelve rate 12 or more (a third, against at least half: off target); every one
  // is rated (all, against at least half: on target); and one with no target.
  const branch = await r.gateway.call(openBranch, { body: { name: 'metrics' } }, keyed());
  const put = (apiName: string, body: object) => r.gateway.call(putMetric, { params: { branchId: branch.id, apiName }, body: body as never }, keyed());
  await put('well_rated_share', {
    displayName: 'Well rated share', objectType: 'supplier', measure: 'share', share: [{ property: 'rating', op: 'gte', value: 12 }],
    unit: 'percent', better: 'higher', target: 50,
  });
  await put('rated_share', {
    displayName: 'Rated share', objectType: 'supplier', measure: 'share', share: [{ property: 'rating', op: 'is_not_null' }],
    unit: 'percent', better: 'higher', target: 50,
  });
  await put('supplier_count', { displayName: 'Suppliers', objectType: 'supplier', measure: 'count', unit: 'count', better: 'higher' });
  const proposal = await r.gateway.call(submitProposal, { params: { branchId: branch.id }, body: { title: 'Metrics' } }, keyed());
  await r.gateway.call(approveProposal, { params: { proposalId: proposal.id }, body: { permission: 'ontology.confirm' } }, r.cell.as(r.root));
  await r.gateway.call(mergeProposal, { params: { proposalId: proposal.id } }, keyed());
  for (const m of (await r.gateway.call(getManifest, { query: {} }, r.cell.as(r.root))).metrics) ids[m.apiName] = m.id;
});

after(async () => {
  await r?.close();
});

describe('metric conditions on Crons (D423)', () => {
  test('worked out as the Cron at each run: went off target once, off target at every run, on target never', async () => {
    const { measured } = await r.gateway.call(measureMetrics, { body: {} }, r.cell.as(r.root));
    const byName = Object.fromEntries(measured.map((m) => [m.apiName, m]));
    assert.equal(byName['well_rated_share']!.meets, false, JSON.stringify(byName['well_rated_share']));
    assert.equal(byName['rated_share']!.meets, true, JSON.stringify(byName['rated_share']));
    assert.deepEqual([byName['well_rated_share']!.displayName, byName['well_rated_share']!.unit, byName['well_rated_share']!.better], ['Well rated share', 'percent', 'higher']);

    const went = await watch('Well rated share off target', { kind: 'metric', operator: 'went_off_target', metricId: ids['well_rated_share'] });
    assert.equal(went.savedViewId, null, 'no question: the metric is what it reads');
    assert.deepEqual([went.condition?.kind, went.condition?.operator, went.condition?.target], ['metric', 'went_off_target', { metricId: ids['well_rated_share'] }]);
    assert.deepEqual(await runNow(went.id), { outcome: 'met', actions: ['delivered'] }, 'the first run finds it off target');
    assert.equal((await runNow(went.id)).outcome, 'not_met', 'still off, not newly: said once');

    const off = await watch('Well rated share while off', { kind: 'metric', operator: 'off_target', metricId: ids['well_rated_share'] });
    assert.equal((await runNow(off.id)).outcome, 'met');
    assert.equal((await runNow(off.id)).outcome, 'met', 'off target at every run it is off');

    const on = await watch('Rated share off target', { kind: 'metric', operator: 'went_off_target', metricId: ids['rated_share'] });
    assert.deepEqual(await runNow(on.id), { outcome: 'not_met', actions: [] });
    assert.equal((await r.gateway.call(getCron, { params: { cronId: on.id } }, r.cell.as(r.root))).status, 'active');
  });

  test('their own metric (their own model): carried by the Cron as it was set, worked out as the Cron, never shown', async () => {
    const supplier = r.type('supplier').id;
    const highly = await r.gateway.call(saveMyCalculation, {
      body: { objectTypeId: supplier, name: 'Rated highly', recipe: { kind: 'compare', op: 'gte', a: r.prop('supplier', 'rating'), number: 12 } },
    }, r.cell.as(r.root));
    const mine = await r.gateway.call(saveMyMetric, { body: { objectTypeId: supplier, name: 'My highly rated share', definition: {
      measure: 'share', share: [{ propertyIdentityId: highly.id, op: 'eq', value: true }], unit: 'percent', better: 'higher', target: 50,
    } } }, r.cell.as(r.root));
    const cron = await watch('Mine while off', { kind: 'metric', operator: 'off_target', metricId: mine.id });
    assert.deepEqual(cron.condition?.target, { metricId: mine.id, yours: true }, 'what it carries stays with its runs');
    assert.equal((await runNow(cron.id)).outcome, 'met', 'a third against at least half: off target');
    // Removed from their model since: the Cron watches it as it was set.
    await r.gateway.call(removeMyMetric, { params: { metricId: mine.id } }, r.cell.as(r.root));
    await r.gateway.call(removeMyCalculation, { params: { calculationId: highly.id } }, r.cell.as(r.root));
    assert.equal((await runNow(cron.id)).outcome, 'met', 'means what it meant');
  });

  test('refused: a metric the owner cannot use, one with no target, and acting with no question', async () => {
    await assert.rejects(watch('Nothing', { kind: 'metric', operator: 'off_target', metricId: uuidv7() }), { code: 'scheduler.metric_unavailable' });
    await assert.rejects(watch('Count', { kind: 'metric', operator: 'off_target', metricId: ids['supplier_count'] }), { code: 'scheduler.metric_no_target' });
    await assert.rejects(watch('Report', { kind: 'metric', operator: 'off_target', metricId: ids['well_rated_share'] }, [{ kind: 'report' }]),
      { code: 'scheduler.finding_only_actions' });
  });
});
