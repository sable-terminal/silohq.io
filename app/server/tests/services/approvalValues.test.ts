// Approval by value (D303): an approval policy may carry a CEL condition over the mutation's
// values (its parameters, each record's values before and after by property, its row count and
// risk class) and applies only where it holds. The actions service evaluates it at preview and
// keeps only which policies it evaluated and which held; the approver reads the condition that
// made the policy apply. A condition that cannot be evaluated holds, and a policy not evaluated
// (a newer version since the preview) applies, so neither ever weakens the approval needed.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion } from '../../src/contracts/actions/actionType.contract.ts';
import { proposeMutation } from '../../src/contracts/actions/mutation.contract.ts';
import { createApprovalPolicy, getChain, supersedeApprovalPolicy } from '../../src/contracts/approvals/approval.contract.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { conditionHolds } from '../../src/services/actions/valueConditions.service.ts';
import { resolvePolicies, type PolicyRow } from '../../src/services/approvals/resolution.service.ts';
import { uuidv7 } from '../db/harness.helper.ts';
import type { Signed } from './connect.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
let gateway: ServiceClient;
let root: Signed;
let setScore = '';

const keyed = (who: Signed) => ({ ...wb.cell.as(who), idempotencyKey: uuidv7() });
const propose = (score: number, reference = 'c1') =>
  gateway.call(proposeMutation, { body: { actionTypeId: setScore, parameters: { score }, objects: [{ connectionId: wb.restConnection, reference }] } }, keyed(root));
const chainOf = async (score: number) => {
  const proposed = await propose(score);
  return gateway.call(getChain, { params: { chainId: proposed.chain!.id } }, wb.cell.as(root));
};

before(async () => {
  wb = await createWritebackCell({
    start: async (cell) => {
      const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
      await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app', { HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}` });
      await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort) });
    },
  });
  gateway = wb.gateway;
  root = wb.root;
  await wb.enableWrites(wb.restConnection);
  const type = await gateway.call(proposeActionType, { body: { apiName: 'set_score_to', displayName: 'Set score to', owningScopeId: wb.cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(publishActionTypeVersion, {
    params: { actionTypeId: type.id },
    body: {
      ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.contactTypeId, properties: ['score'],
      parameters: [{ name: 'score', type: 'integer', required: true }],
      rules: [{ kind: 'set_property', property: 'score', value: { parameter: 'score' } }], permittedConnections: [wb.restConnection],
    },
  }, keyed(root));
  setScore = type.id;
});

after(async () => {
  await wb?.close();
});

describe('approval by value (D303)', () => {
  test('a condition that is not CEL over the mutation\'s values is refused when the policy is set', async () => {
    await assert.rejects(gateway.call(createApprovalPolicy, { body: {
      connectionId: wb.restConnection, approvalsRequired: 2, valueCondition: 'targets.exists(t,',
    } }, wb.cell.as(root)), { code: 'approval_policy.condition_invalid' });
  });

  test('the policy applies where its condition holds over the values written, and the approver reads why', async () => {
    const condition = 'targets.exists(t, t.after.score > 50)';
    const policy = await gateway.call(createApprovalPolicy, { body: {
      connectionId: wb.restConnection, approvalsRequired: 2, valueCondition: condition,
    } }, wb.cell.as(root));
    assert.equal(policy.valueCondition, condition);

    const small = await chainOf(10);
    assert.equal(small.approvalsRequired, 1, 'under the value: the default, one approver');
    assert.deepEqual(small.valueConditions, []);
    assert.deepEqual(small.conditions.map((c) => c.sources), [['default']]);

    const large = await chainOf(80);
    assert.equal(large.approvalsRequired, 2, 'over the value: the policy\'s two');
    assert.deepEqual(large.valueConditions, [{ policyId: policy.id, condition, evaluated: true }]);
    assert.deepEqual(large.conditions.map((c) => c.sources), [[policy.id]]);

    // The values before count too: lowering a score from over 50 still writes a value over nothing; a rule on before reads the record now.
    const fromBefore = await gateway.call(supersedeApprovalPolicy, { params: { policyId: policy.id }, body: {
      connectionId: wb.restConnection, approvalsRequired: 2, valueCondition: 'targets.exists(t, t.after.score < t.before.score)',
    } }, wb.cell.as(root));
    assert.equal((await chainOf(0)).approvalsRequired, 2, 'a decrease meets the condition over before and after');
    const unchanged = await gateway.call(supersedeApprovalPolicy, { params: { policyId: fromBefore.id }, body: {
      connectionId: wb.restConnection, approvalsRequired: 2, valueCondition: 'rows > 5 && params.score > 1000',
    } }, wb.cell.as(root));
    assert.equal((await chainOf(70)).approvalsRequired, 1, 'rows and params read too: neither holds');

    // A condition over a property the records do not have cannot be evaluated: it holds.
    await gateway.call(supersedeApprovalPolicy, { params: { policyId: unchanged.id }, body: {
      connectionId: wb.restConnection, approvalsRequired: 2, valueCondition: 'targets.exists(t, t.after.no_such_property > 1)',
    } }, wb.cell.as(root));
    assert.equal((await chainOf(5)).approvalsRequired, 2, 'an error never weakens the approval');
  });

  test('a condition is evaluated over values only in memory, and an error or a policy not evaluated applies', () => {
    const bounds = { steps: 10_000, timeMs: 10 };
    const facts = { params: { score: 80 }, rows: 1, risk: 'data' as const, targets: [{ before: { score: 10 }, after: { score: 80 } }] };
    assert.equal(conditionHolds('targets.exists(t, t.after.score > 50)', facts, bounds), true);
    assert.equal(conditionHolds('targets.all(t, t.after.score <= 50)', facts, bounds), false);
    assert.equal(conditionHolds('targets.exists(t, t.after.missing == 1)', facts, bounds), true, 'an error holds');
    assert.equal(conditionHolds('1', facts, bounds), true, 'only false fails to hold');

    const policy: PolicyRow = {
      id: uuidv7(), connectionId: 'c', scopeId: null, approvalsRequired: 3, approverQualification: 'any_permitted', qualifyingRoleId: null,
      requiresAdmin: false, selfApprovalPermitted: false, sequential: false, rowThreshold: null, riskClassCondition: null, markingCondition: null,
      valueCondition: 'params.x > 1', expiryHours: 24,
    };
    const resolve = (evaluated: string[], met: string[]) => resolvePolicies({
      connections: [{ id: 'c', owningScopeId: 's' }], policies: [policy], floors: [], rowCount: 1, riskClass: 'data',
      valueConditions: { evaluated: new Set(evaluated), met: new Set(met) },
    }).conditions.map((c) => c.count);
    assert.deepEqual(resolve([policy.id], []), [1], 'evaluated and not held: the default');
    assert.deepEqual(resolve([policy.id], [policy.id]), [3], 'held: the policy');
    assert.deepEqual(resolve([], []), [3], 'not evaluated (a newer version since the preview): the policy applies');
  });
});
