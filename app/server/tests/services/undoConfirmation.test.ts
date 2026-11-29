// Undo, said before it runs (D347): a change says whether it can be undone in its preview, its
// approval and its receipt; what cannot all be undone runs only once a person confirmed they
// understand: proposed only once its proposer confirms, approved only with the approver's
// confirmation, and executed only where someone has.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion, type VersionDefinitionInput } from '../../src/contracts/actions/actionType.contract.ts';
import { confirmMutationUndo, getMutation, getReceipt, proposeMutation, type MutationView } from '../../src/contracts/actions/mutation.contract.ts';
import { decideApproval } from '../../src/contracts/approvals/approval.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import type { Signed } from './connect.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
let gateway: ServiceClient;
let root: Signed;
let approver: Signed;
let forever: string;
let undoable: string;

const keyed = (who: Signed) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });

async function until(mutationId: string, done: (m: MutationView) => boolean): Promise<MutationView> {
  for (let i = 0; i < 100; i++) {
    const m = await gateway.call(getMutation, { params: { mutationId } }, wb.cell.as(root));
    if (done(m)) return m;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the mutation did not reach the expected state');
}

const setScore = (w: WritebackCell): VersionDefinitionInput => ({
  ontologyVersionId: w.ontologyVersionId, objectTypeId: w.contactTypeId, properties: ['score'],
  parameters: [{ name: 'new_score', type: 'integer', required: true }],
  rules: [{ kind: 'set_property', property: 'score', value: { parameter: 'new_score' } }],
  permittedConnections: [w.restConnection],
});
/** The contacts source declares no create, so a deleted contact cannot be recreated. */
const removeContact = (w: WritebackCell): VersionDefinitionInput => ({
  ontologyVersionId: w.ontologyVersionId, objectTypeId: w.contactTypeId, rules: [{ kind: 'delete_object' }], permittedConnections: [w.restConnection],
});

async function actionType(apiName: string, def: VersionDefinitionInput): Promise<string> {
  const type = await gateway.call(proposeActionType, { body: { apiName, displayName: apiName, owningScopeId: wb.cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(publishActionTypeVersion, { params: { actionTypeId: type.id }, body: def }, keyed(root));
  return type.id;
}

const propose = (actionTypeId: string, reference: string, score: number | undefined, confirm = false) => gateway.call(proposeMutation, {
  body: {
    actionTypeId, parameters: score === undefined ? {} : { new_score: score }, objects: [{ connectionId: wb.restConnection, reference }],
    ...(confirm ? { confirmIrreversible: true as const } : {}),
  },
}, keyed(root));

before(async () => {
  wb = await createWritebackCell({
    noCreate: true,
    start: async (cell) => {
      const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
      await cell.start(createActionsService(), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
      await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort) });
    },
  });
  gateway = wb.gateway;
  root = wb.root;
  approver = await wb.cell.member('approver@acme.example', 'Super admin');
  await wb.grant(approver.membershipId, wb.restConnection, 'read');
  await wb.enableWrites(wb.restConnection);
  forever = await actionType('remove_contact', removeContact(wb));
  undoable = await actionType('set_score', setScore(wb));
});

after(async () => {
  await wb?.close();
});

describe('undo, said before it runs (D347)', () => {
  test('a change that can be undone says so, and is proposed with nothing to confirm', async () => {
    const m = await propose(undoable, 'c1', 41);
    assert.equal(m.status, 'awaiting_approval');
    assert.deepEqual(m.undo, { status: 'possible', confirmRequired: false, confirmed: false });
    assert.deepEqual(m.preview!.undo, { status: 'possible', confirm: false, reasons: [], until: null });
  });

  test('one that cannot be undone waits, previewed, for its proposer: nothing requested, the reason in words', async () => {
    const m = await propose(forever, 'c3', undefined);
    assert.equal(m.status, 'previewed');
    assert.equal(m.chain, null, 'no approval is requested yet');
    assert.deepEqual(m.undo, { status: 'impossible', confirmRequired: true, confirmed: false });
    assert.deepEqual(m.preview!.undo!.reasons.map((r) => [r.code, r.level]), [['no_create', 'impossible']]);
    assert.match(m.preview!.undo!.reasons[0]!.text, /cannot be recreated: the connection declares no create/);
    assert.ok(wb.contacts.has('c3'), 'nothing was written');

    // Only its proposer confirms, and only the preview they saw.
    await assert.rejects(gateway.call(confirmMutationUndo, { params: { mutationId: m.id }, body: { diffHash: m.diffHash! } }, wb.cell.as(approver)),
      { code: 'mutation.not_proposer' });
    await assert.rejects(gateway.call(confirmMutationUndo, { params: { mutationId: m.id }, body: { diffHash: '0'.repeat(64) } }, wb.cell.as(root)),
      { code: 'mutation.diff_mismatch' });
    const proposed = await gateway.call(confirmMutationUndo, { params: { mutationId: m.id }, body: { diffHash: m.diffHash! } }, wb.cell.as(root));
    assert.equal(proposed.status, 'awaiting_approval');
    assert.deepEqual(proposed.undo, { status: 'impossible', confirmRequired: true, confirmed: true });

    // The approver confirms too: without it the approval is refused; with it, it runs, and the step records it.
    await assert.rejects(gateway.call(decideApproval, { params: { chainId: proposed.chain!.id }, body: { decision: 'approved', diffHash: m.diffHash! } }, wb.cell.as(approver)),
      { code: 'approval.undo_unconfirmed' });
    await gateway.call(decideApproval, { params: { chainId: proposed.chain!.id }, body: { decision: 'approved', diffHash: m.diffHash!, confirmIrreversible: true } }, wb.cell.as(approver));
    const done = await until(m.id, (x) => x.completedAt !== null);
    assert.equal(done.status, 'completed');
    assert.equal(wb.contacts.has('c3'), false);
    const { rows } = await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
      `select s.undo_confirmed, m.undo_confirmed_by from action.approval_steps s join action.approval_chains c on c.id = s.chain_id
         join action.mutations m on m.id = c.mutation_id where m.id = $1`, [m.id]));
    assert.deepEqual(rows, [{ undo_confirmed: true, undo_confirmed_by: root.membershipId }]);

    // The receipt says it can no longer be undone, with the reason.
    const receipt = await gateway.call(getReceipt, { params: { receiptId: done.receiptId! } }, wb.cell.as(root));
    assert.equal(receipt.undo.status, 'impossible');
    assert.deepEqual(receipt.undo.reasons.map((r) => r.code), ['no_create']);
    // Each confirmation is in the audit trail.
    const events = (await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
      `select payload->'detail'->>'by' as by from platform.outbox where organisation_id = $1 and payload->>'event' = 'undo_confirmed'
         and payload->'resource'->>'id' = $2`, [wb.cell.org, m.id]))).rows;
    assert.deepEqual(events.map((e) => e.by), ['proposer']);
  });

  test('confirmed as it is proposed, it goes straight to approval; a receipt of one that can be undone says until when', async () => {
    const m = await propose(forever, 'c4', undefined, true);
    assert.equal(m.status, 'awaiting_approval');
    assert.equal(m.undo.confirmed, true);

    const ok = await propose(undoable, 'c5', 13);
    await gateway.call(decideApproval, { params: { chainId: ok.chain!.id }, body: { decision: 'approved', diffHash: ok.diffHash! } }, wb.cell.as(approver));
    const done = await until(ok.id, (x) => x.completedAt !== null);
    const receipt = await gateway.call(getReceipt, { params: { receiptId: done.receiptId! } }, wb.cell.as(root));
    assert.equal(receipt.undo.status, 'possible');
    assert.equal(receipt.undo.until, receipt.retentionUntil);
  });
});
