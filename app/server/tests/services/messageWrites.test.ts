// Actions write through every engine (D348): an OData service (SAP's business partners) and an
// HL7 v2 receiver, which had write engines verified through conformance but no Action could reach.
// OData is written, read back, verified and reverted three-way like REST; an HL7 message has no
// state, so nothing is read before or after it: it is verified by the receiver's acknowledgement,
// and undone only by its inverse message, which the undo statement says leaves the original standing.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion, type VersionDefinitionInput } from '../../src/contracts/actions/actionType.contract.ts';
import { getMutation, getReceipt, proposeMutation, type MutationView } from '../../src/contracts/actions/mutation.contract.ts';
import { decideApproval } from '../../src/contracts/approvals/approval.contract.ts';
import { requestRevert } from '../../src/contracts/revert/revert.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { service as revertService } from '../../src/routes/revert/index.route.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import type { Signed } from './connect.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
let gateway: ServiceClient;
let root: Signed;
let approver: Signed;

const keyed = (who: Signed) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });

async function actionType(apiName: string, def: VersionDefinitionInput): Promise<string> {
  const type = await gateway.call(proposeActionType, { body: { apiName, displayName: apiName, owningScopeId: wb.cell.scopes['engineering']! } }, keyed(root));
  const published = await gateway.call(publishActionTypeVersion, { params: { actionTypeId: type.id }, body: def }, keyed(root));
  assert.equal(published.status, 'confirmed');
  return type.id;
}

async function approveAndRun(m: MutationView): Promise<MutationView> {
  await gateway.call(decideApproval, {
    params: { chainId: m.chain!.id }, body: { decision: 'approved', diffHash: m.diffHash!, ...(m.undo.confirmRequired ? { confirmIrreversible: true as const } : {}) },
  }, wb.cell.as(approver));
  for (let i = 0; i < 100; i++) {
    const done = await gateway.call(getMutation, { params: { mutationId: m.id } }, wb.cell.as(root));
    if (done.completedAt !== null) return done;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the mutation did not finish');
}

before(async () => {
  wb = await createWritebackCell({
    protocols: true,
    start: async (cell) => {
      const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
      await cell.start(createActionsService(), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
      await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort) });
      await cell.start(revertService, 'revert', 'test_app');
    },
  });
  gateway = wb.gateway;
  root = wb.root;
  approver = await wb.cell.member('approver@acme.example', 'Super admin');
  for (const connection of [wb.odataConnection!, wb.hl7Connection!, wb.emailConnection!]) {
    await wb.grant(approver.membershipId, connection, 'read');
    await wb.enableWrites(connection);
  }
});

after(async () => {
  await wb?.close();
});

describe('Actions write through every engine (D348)', () => {
  test('OData: a partner\'s rating proposed with its prior state read, PATCHed, read back, verified and reverted three-way', async () => {
    const rate = await actionType('rate_partner', {
      ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.partnerTypeId!, properties: ['rating'],
      parameters: [{ name: 'rating', type: 'integer', required: true }], rules: [{ kind: 'set_property', property: 'rating', value: { parameter: 'rating' } }],
      permittedConnections: [wb.odataConnection!],
    });
    const m = await gateway.call(proposeMutation, {
      body: { actionTypeId: rate, parameters: { rating: 9 }, objects: [{ connectionId: wb.odataConnection!, reference: '1002' }] },
    }, keyed(root));
    assert.equal(m.status, 'awaiting_approval', m.refusalReason ?? '');
    assert.deepEqual(m.preview!.rows.map((r) => [r.field, r.prior, r.proposed]), [['rating', 2, 9]]);
    assert.equal(m.undo.status, 'possible');
    const done = await approveAndRun(m);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.verification, { verified: 1, diverged: 0, failed: 0 });
    assert.equal(wb.partners.get('1002')!.Rating, 9);

    const revert = await gateway.call(requestRevert, { body: { receiptId: done.receiptId! } }, keyed(root));
    assert.deepEqual(revert.mutation.preview!.rows.map((r) => [r.field, r.prior, r.proposed]), [['rating', 9, 2]]);
    assert.equal((await approveAndRun(revert.mutation)).status, 'completed');
    assert.equal(wb.partners.get('1002')!.Rating, 2);
  });

  test('HL7 v2: a booking message sent with nothing read, on its grant, verified by its acknowledgement; undone only by its cancel message', async () => {
    const book = await actionType('book_theatre', {
      ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.bookingTypeId!,
      parameters: [{ name: 'starts', type: 'string', required: true }, { name: 'nhs_number', type: 'string', required: true }, { name: 'theatre', type: 'string', required: true }],
      rules: [{ kind: 'invoke_custom', customAction: 'book', inputs: { starts: { parameter: 'starts' }, nhs_number: { parameter: 'nhs_number' }, theatre: { parameter: 'theatre' } } }],
      revertBehaviour: 'compensating', permittedConnections: [wb.hl7Connection!],
    });
    const m = await gateway.call(proposeMutation, {
      body: { actionTypeId: book, parameters: { starts: '202612011400', nhs_number: '9434765919', theatre: 'THEATRE1' }, objects: [{ connectionId: wb.hl7Connection!, reference: 'APPT-1' }] },
    }, keyed(root));
    assert.equal(m.status, 'awaiting_approval', m.refusalReason ?? '');
    // Only partly undoable: the cancel message is sent, the booking message still stands with the theatres system.
    assert.equal(m.undo.status, 'partial');
    assert.deepEqual(m.preview!.undo!.reasons.map((r) => r.code), ['message_inverse']);
    assert.match(m.preview!.undo!.reasons[0]!.text, /Undo sends Cancel the booking for 1 message; the original still stands/);

    const done = await approveAndRun(m);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.verification, { verified: 1, diverged: 0, failed: 0 });
    const sent = wb.agentMllp.sent.at(-1)!;
    assert.equal(sent.granted, true, 'sent only on a grant signed for it');
    assert.match(sent.message, /SIU\^S12/);
    assert.match(sent.message, /APPT-1/);
    assert.match(sent.message, /9434765919/);
    const receipt = await gateway.call(getReceipt, { params: { receiptId: done.receiptId! } }, wb.cell.as(root));
    assert.match(String(receipt.document!['acknowledgement']), /receiving system's acknowledgement/);

    // A rejection is the outcome: failed, never verified.
    wb.agentMllp.replies.push('AE');
    const rejected = await approveAndRun(await gateway.call(proposeMutation, {
      body: { actionTypeId: book, parameters: { starts: '202612011500', nhs_number: '0000000000', theatre: 'THEATRE2' }, objects: [{ connectionId: wb.hl7Connection!, reference: 'APPT-2' }] },
    }, keyed(root)));
    assert.equal(rejected.status, 'failed');

    // The revert sends the cancel message and reads nothing.
    const sentBefore = wb.agentMllp.sent.length;
    const revert = await gateway.call(requestRevert, { body: { receiptId: done.receiptId! } }, keyed(root));
    assert.deepEqual(revert.mutation.preview!.rows.map((r) => [r.operation, r.customAction]), [['custom', 'cancel']]);
    assert.equal((await approveAndRun(revert.mutation)).status, 'completed');
    assert.equal(wb.agentMllp.sent.length, sentBefore + 1);
    assert.match(wb.agentMllp.sent.at(-1)!.message, /SIU\^S15/);
  });

  test('email (D351): sent through the cell\'s mail relay to the addresses its manifest names, verified by the relay taking it; it cannot be undone', async () => {
    const collect = await actionType('request_collection', {
      ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.shipmentTypeId!,
      parameters: [{ name: 'weight_kg', type: 'decimal', required: true }],
      rules: [{ kind: 'invoke_custom', customAction: 'request_collection', inputs: { weight_kg: { parameter: 'weight_kg' } } }],
      permittedConnections: [wb.emailConnection!],
    });
    const m = await gateway.call(proposeMutation, {
      body: { actionTypeId: collect, parameters: { weight_kg: 12.5 }, objects: [{ connectionId: wb.emailConnection!, reference: 'SO-77' }], confirmIrreversible: true },
    }, keyed(root));
    assert.equal(m.status, 'awaiting_approval', m.refusalReason ?? '');
    assert.deepEqual(m.undo, { status: 'impossible', confirmRequired: true, confirmed: true });
    assert.deepEqual(m.preview!.undo!.reasons.map((r) => r.code), ['message_sent']);
    const done = await approveAndRun(m);
    assert.equal(done.status, 'completed');
    assert.deepEqual(done.verification, { verified: 1, diverged: 0, failed: 0 });
    const sent = wb.mail.at(-1)!;
    assert.deepEqual([sent.to, sent.subject, sent.text], ['bookings@shipper.example', 'Collection for SO-77', 'Please collect order SO-77, 12.5 kg.']);
    const receipt = await gateway.call(getReceipt, { params: { receiptId: done.receiptId! } }, wb.cell.as(root));
    assert.match(String(receipt.document!['acknowledgement']), /mail relay taking it/);
    // Nothing to undo with: no message reverses it.
    await assert.rejects(gateway.call(requestRevert, { body: { receiptId: done.receiptId! } }, keyed(root)), { code: 'revert.compensating_undeclared' });
  });
});
