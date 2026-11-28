// Predictions as Cron triggers (D305): a Cron's condition may be a published model's predictions
// over its object set (a class predicted at a probability, or a score past a threshold), made as
// the Cron (the model as its owner may use it, the objects read under the Cron's access) and held
// for the run only. Where it holds, the Cron's mutate actions act on the objects the model
// flagged, never on all its set returned. Another principal cannot predict this way.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion } from '../../src/contracts/actions/actionType.contract.ts';
import { getMutation } from '../../src/contracts/actions/mutation.contract.ts';
import { saveObjectSet } from '../../src/contracts/ontology/objectSet.contract.ts';
import { createCron, listCronRuns, runCronNow, type CronRunView } from '../../src/contracts/scheduler/cron.contract.ts';
import { createMlModel, predictMlModel, predictMlModelForCron, publishMlModelVersion, trainMlModel } from '../../src/contracts/workspace/mlModel.contract.ts';
import { INVOICES, createFilesCell, invoiceType, until, type FilesCell } from './scheduler.helper.ts';

let f: FilesCell;
let setId = '';
let modelId = '';
let closeInvoice = '';

const runs = async (cronId: string): Promise<CronRunView[]> => (await f.gateway.call(listCronRuns, { params: { cronId }, query: {} }, f.cell.as(f.root))).runs;
async function ranOnce(cronId: string): Promise<CronRunView> {
  await f.gateway.call(runCronNow, { params: { cronId } }, f.cell.as(f.root));
  return until('the run', async () => {
    const [run] = await runs(cronId);
    return run !== undefined && run.status !== 'running' ? run : undefined;
  });
}
const cron = (name: string, condition: Record<string, unknown>, subject: Record<string, unknown> = { objectSetId: setId }) => f.gateway.call(createCron, { body: {
  name, subject, trigger: { schedule: '0 7 * * *' }, condition, actions: [{ kind: 'mutate', actionTypeId: closeInvoice, mode: 'propose' }],
} as never }, f.keyed(f.root));

before(async () => {
  f = await createFilesCell({ writes: true });
  // Eighty more invoices: paid when small, open when large.
  for (let i = 0; i < 80; i++) {
    const total = 20 + ((i * 37) % 280);
    INVOICES.push({ id: `i${100 + i}`, customer: ['Acme Ltd', 'Brill, plc', 'Cobalt', 'Delta'][i % 4]!, total, status: total < 150 ? 'paid' : 'open' });
  }
  setId = (await f.gateway.call(saveObjectSet, {
    body: { name: 'All invoices', definition: { kind: 'filter', base: { objectTypeId: invoiceType(f.manifest) }, predicate: { cel: 'true', properties: [] } } },
  }, f.keyed(f.root))).id;
  const model = await f.gateway.call(createMlModel, { body: {
    name: 'Will it stay open?', task: 'classification', objectSetId: setId, featurePropertyIds: [f.prop('total'), f.prop('customer')], labelPropertyId: f.prop('status'),
  } }, f.keyed(f.root));
  modelId = model.id;
  const version = await f.gateway.call(trainMlModel, { params: { mlModelId: modelId } }, f.keyed(f.root));
  assert.equal(version.status, 'trained', version.failure ?? '');
  await f.gateway.call(publishMlModelVersion, { params: { mlModelId: modelId, versionId: version.id } }, f.cell.as(f.root));
  const type = await f.gateway.call(proposeActionType, { body: { apiName: 'close_invoice', displayName: 'Close invoice', owningScopeId: f.cell.scopes['engineering']! } },
    f.keyed(f.root));
  await f.gateway.call(publishActionTypeVersion, { params: { actionTypeId: type.id }, body: {
    ontologyVersionId: f.manifest.version.id, objectTypeId: invoiceType(f.manifest), properties: ['status'],
    rules: [{ kind: 'set_property', property: 'status', value: { cel: '"closed"' } }], permittedConnections: [f.crm],
  } }, f.keyed(f.root));
  closeInvoice = type.id;
});

after(async () => {
  await f?.close();
});

describe('predictions as Cron triggers (D305)', () => {
  test('a prediction condition scores an object set, so a Cron over a saved question cannot have one; the label and threshold fit the operator', async () => {
    const view = (await f.view(f.root, {
      nodes: [{ objectTypeId: invoiceType(f.manifest), filters: [] }], select: [{ node: 0, property: f.prop('invoice_id') }],
    }, 'Invoices')).viewId;
    await assert.rejects(cron('Over a question', { kind: 'prediction', operator: 'class_predicted', mlModelId: modelId, label: 'open' }, { savedViewId: view }),
      { code: 'scheduler.prediction_needs_set' });
    await assert.rejects(cron('No label', { kind: 'prediction', operator: 'class_predicted', mlModelId: modelId }), { code: 'contract.request_invalid' });
    await assert.rejects(cron('Probability on a score', { kind: 'prediction', operator: 'score_above', mlModelId: modelId, threshold: 1, minProbability: 0.5 }),
      { code: 'contract.request_invalid' });
  });

  test('where the model predicts the class, the Cron proposes its Action on the objects it flagged, and only those', async () => {
    const scored = await f.gateway.call(predictMlModel, { params: { mlModelId: modelId }, body: { objectSetId: setId, limit: 500 } }, f.cell.as(f.root));
    const open = scored.predictions.filter((p) => p.value === 'open' && (p.probability ?? 0) >= 0.6);
    assert.ok(open.length > 0 && open.length < scored.predictions.length, 'some, not all, predicted open');

    const flagging = await cron('Close what will stay open', { kind: 'prediction', operator: 'class_predicted', mlModelId: modelId, label: 'open', minProbability: 0.6 });
    const run = await ranOnce(flagging.id);
    assert.equal(run.status, 'completed', JSON.stringify(run));
    const action = run.actions.find((a) => a.kind === 'mutate')!;
    assert.equal(action.outcome, 'proposed');
    const mutation = await until('the mutation', async () => {
      const m = await f.gateway.call(getMutation, { params: { mutationId: action.mutationId! } }, f.cell.as(f.root));
      return m.status === 'awaiting_approval' ? m : undefined;
    });
    assert.equal(mutation.rowCount, open.length, 'one record for each object the model flagged');

    const never = await cron('A class it never predicts', { kind: 'prediction', operator: 'class_predicted', mlModelId: modelId, label: 'disputed' });
    const quiet = await ranOnce(never.id);
    assert.deepEqual([quiet.conditionOutcome, quiet.actions.length], ['not_met', 0]);
  });

  test('only a Cron predicts this way, as its own principal', async () => {
    await assert.rejects(f.cell.client('scheduler').call(predictMlModelForCron, { params: { mlModelId: modelId }, body: { objectSetId: setId } }, f.cell.as(f.root)),
      { code: 'workspace.ml_model_cron_only' });
  });
});
