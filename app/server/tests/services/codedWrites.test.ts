// Writes through a code map (D409, D416): an older system keeps an order's status coded O, H and C, which Silo reads as
// open, on hold and closed. An Action is written in the ontology's words: its criteria read the meaning ("open"), and
// the value it sets ("on hold") is written to the system as its code (H), never as the words. A code given as it is
// stays itself; a revert puts back the code that was there.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion, type VersionDefinitionInput } from '../../src/contracts/actions/actionType.contract.ts';
import { getMutation, proposeMutation, type MutationView } from '../../src/contracts/actions/mutation.contract.ts';
import { decideApproval } from '../../src/contracts/approvals/approval.contract.ts';
import { requestRevert } from '../../src/contracts/revert/revert.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { service as revertService } from '../../src/routes/revert/index.route.ts';
import { readThroughCodes, writtenThroughCodes } from '../../src/services/actions/propose.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import type { Signed } from './connect.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
let gateway: ServiceClient;
let root: Signed;
let approver: Signed;
const keyed = (who: Signed) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });
const rows = (m: MutationView) => m.preview!.rows.map((r) => `${r.field}:${JSON.stringify(r.prior)}->${JSON.stringify(r.proposed)}`);
const statusOf = async (id: number) => (await wb.customer.query('select status from sales.orders where id = $1', [id])).rows[0]!.status as string;

async function until(mutationId: string): Promise<MutationView> {
  for (let i = 0; i < 100; i++) {
    const m = await gateway.call(getMutation, { params: { mutationId } }, wb.cell.as(root));
    if (m.completedAt !== null) return m;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the mutation did not finish');
}

async function approveAndRun(m: MutationView): Promise<MutationView> {
  await gateway.call(decideApproval, { params: { chainId: m.chain!.id }, body: { decision: 'approved', diffHash: m.diffHash! } }, wb.cell.as(approver));
  const done = await until(m.id);
  assert.match(done.status, /^completed/, JSON.stringify(done).slice(0, 400));
  return done;
}

async function define(apiName: string, def: Omit<VersionDefinitionInput, 'ontologyVersionId' | 'objectTypeId' | 'permittedConnections'>): Promise<string> {
  const type = await gateway.call(proposeActionType, { body: { apiName, displayName: apiName, owningScopeId: wb.cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(publishActionTypeVersion, { params: { actionTypeId: type.id }, body: {
    ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.orderTypeId, permittedConnections: [wb.sqlConnection], ...def,
  } }, keyed(root));
  return type.id;
}

const propose = (actionTypeId: string, reference: string, parameters: Record<string, unknown> = {}) =>
  gateway.call(proposeMutation, { body: { actionTypeId, parameters, objects: [{ connectionId: wb.sqlConnection, reference }] } as never }, keyed(root));

before(async () => {
  wb = await createWritebackCell({
    coded: true,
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
  await wb.grant(approver.membershipId, wb.sqlConnection, 'read');
  await wb.enableWrites(wb.sqlConnection);
});

after(async () => {
  await wb?.close();
});

describe('codes, both ways (pure)', () => {
  test('read as their meanings, written back as their codes; a code given, or a value with no code, is sent as it is', () => {
    const status = { O: 'open', H: 'on hold', C: 'closed' };
    assert.equal(readThroughCodes(status, 'enum', 'H'), 'on hold');
    assert.equal(readThroughCodes(status, 'enum', 'X'), 'X', 'a code nobody has named stays itself');
    assert.equal(writtenThroughCodes(status, 'on hold'), 'H');
    assert.equal(writtenThroughCodes(status, 'C'), 'C');
    assert.equal(writtenThroughCodes(status, 'cancelled'), 'cancelled');
    const flag = { Y: 'true', N: 'false' };
    assert.equal(readThroughCodes(flag, 'boolean', 'Y'), true);
    assert.equal(writtenThroughCodes(flag, false), 'N');
    assert.equal(writtenThroughCodes(null, 'on hold'), 'on hold');
  });
});

describe('an Action over a coded status (D409, D416)', () => {
  test('"put on hold": its criteria read the meaning, the system is written H, and a revert puts back O', async () => {
    const hold = await define('put_on_hold', {
      properties: ['status'], rules: [{ kind: 'set_property', property: 'status', value: { cel: "'on hold'" } }],
      submissionCriteria: "object.status == 'open'",
    });
    const proposed = await propose(hold, '4');
    assert.deepEqual(rows(proposed), ['status:"O"->"H"'], 'the system\'s own values, before and after');
    const done = await approveAndRun(proposed);
    assert.equal(await statusOf(4), 'H');
    const again = await propose(hold, '4');
    assert.deepEqual([again.status, again.refusedStage], ['refused', 'resolve'], 'on hold now: no longer open');
    assert.match(again.refusalReason!, /submission criteria/);

    const revert = await gateway.call(requestRevert, { body: { receiptId: done.receiptId! } }, keyed(root));
    assert.deepEqual(rows(revert.mutation), ['status:"H"->"O"']);
    await approveAndRun(revert.mutation);
    assert.equal(await statusOf(4), 'O');
  });

  test('a status given as a parameter: its meaning is written as the code; a code given as it is stays itself', async () => {
    const set = await define('set_status', {
      properties: ['status'], parameters: [{ name: 'status', type: 'string', required: true }],
      rules: [{ kind: 'set_property', property: 'status', value: { parameter: 'status' } }],
    });
    await approveAndRun(await propose(set, '5', { status: 'closed' }));
    assert.equal(await statusOf(5), 'C');
    await approveAndRun(await propose(set, '6', { status: 'H' }));
    assert.equal(await statusOf(6), 'H');
  });
});
