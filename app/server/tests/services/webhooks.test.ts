// Webhooks (Developer Mode DM6, ENG-727; docs/siloDeveloperMode.doc.md 2.8): a person with the Developer role makes their
// own webhook over the published event catalogue; each delivery is signed, retried, dead-lettered and redelivered; an
// event the owner may not see is withheld, not sent, and sent once they may; a test ping answers with what the endpoint
// said; a rotated secret is shredded; a service account may own one, and is checked as itself. The endpoint is a fake
// egress, so the test sees exactly what would be sent.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { proposeActionType, publishActionTypeVersion } from '../../src/contracts/actions/actionType.contract.ts';
import { getMutation, proposeMutation, type MutationView } from '../../src/contracts/actions/mutation.contract.ts';
import {
  createWebhook, deleteWebhook, getWebhook, getWebhookEventDelivery, listWebhookEventDeliveries, listWebhookEvents, listWebhooks,
  redeliverWebhookEvent, rotateWebhookSigningSecret, setWebhookStatus, testWebhook, updateWebhook,
} from '../../src/contracts/actions/webhook.contract.ts';
import { decideApproval } from '../../src/contracts/approvals/approval.contract.ts';
import { grantRole, reinstateMember, revokeRole, suspendMember } from '../../src/contracts/policy/admin.contract.ts';
import {
  createServicePrincipal, grantConnection, grantPrincipalRole, revokeConnectionGrant, revokeServicePrincipal,
} from '../../src/contracts/policy/governance.contract.ts';
import type { EgressRequest, EgressResult } from '../../src/infra/egress.infra.ts';
import type { ServiceClient } from '../../src/infra/serviceClient.infra.ts';
import { createActionsService } from '../../src/routes/actions/index.route.ts';
import { service as approvalsService } from '../../src/routes/approvals/index.route.ts';
import { createNotifyService } from '../../src/routes/notify/index.route.ts';
import type { ActionEventDelivery } from '../../src/services/notify/actionEvents.service.ts';
import { isAppError } from '../../src/utils/errors.util.ts';
import { inTx, uuidv7 } from '../db/harness.helper.ts';
import type { Signed } from './connect.helper.ts';
import { createWritebackCell, freePort, type WritebackCell } from './writeback.helper.ts';

let wb: WritebackCell;
let gateway: ServiceClient;
let root: Signed;
let approver: Signed;
let dev: Signed;
let otherDev: Signed;
let plain: Signed;
let delivery: ActionEventDelivery;
let setScore = '';
let devGrant = '';
const sent: EgressRequest[] = [];
const replies: number[] = [];
const keyed = (who: Signed, key = uuidv7()) => ({ ...wb.cell.as(who), idempotencyKey: key });

const egress = {
  async send(request: EgressRequest): Promise<EgressResult> {
    sent.push(request);
    return { status: replies.shift() ?? 200, headers: {}, setCookies: [], body: Buffer.alloc(0) };
  },
};

async function refused(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert.ok(isAppError(error), String(error));
    assert.equal(error.code, code, error.message);
    return;
  }
  throw new assert.AssertionError({ message: `expected ${code}` });
}

async function developerNamed(email: string): Promise<Signed> {
  const who = await wb.cell.member(email, 'Member', 'engineering');
  await gateway.call(grantRole, { body: { membershipId: who.membershipId, roleId: wb.cell.roles['Developer']!, scopeId: wb.cell.scopes['engineering']! } },
    wb.cell.as(root));
  return who;
}

/** The bus message the relay would publish for one of a mutation's outbox rows, as notify receives it. */
async function busMessage(mutationId: string, event: 'action_executed' | 'mutation_stage', stage?: string) {
  const { rows } = await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
    `select id, organisation_id, correlation_id, created_at, payload from platform.outbox
     where event = $1 and payload->>'mutationId' = $2 and ($3::text is null or payload->>'stage' = $3) order by created_at`,
    [event, mutationId, stage ?? null]));
  assert.equal(rows.length, 1, `one ${event} ${stage ?? ''} for the mutation`);
  const row = rows[0]!;
  const envelope = { organisationId: row.organisation_id, occurredAt: new Date(row.created_at).toISOString(), correlationId: row.correlation_id, payload: row.payload };
  return { eventId: row.id as string, name: event, version: 1, data: Buffer.from(JSON.stringify(envelope)) };
}

/** A change proposed and approved, waiting until it ran; each stage's and the execution's events offered to notify. */
async function changed(score: number, reference: string, offer = true): Promise<{ mutation: MutationView; offered: number }> {
  const m = await gateway.call(proposeMutation, { body: { actionTypeId: setScore, parameters: { score }, objects: [{ connectionId: wb.restConnection, reference }] } }, keyed(root));
  assert.equal(m.status, 'awaiting_approval', `the change waits for approval (${m.status}, ${m.refusalReason ?? ''})`);
  let offered = offer ? await delivery.intake(await busMessage(m.id, 'mutation_stage', 'awaiting_approval')) : 0;
  await gateway.call(decideApproval, { params: { chainId: m.chain!.id }, body: { decision: 'approved', diffHash: m.diffHash! } }, wb.cell.as(approver));
  for (let i = 0; i < 100; i++) {
    const done = await gateway.call(getMutation, { params: { mutationId: m.id } }, wb.cell.as(root));
    if (done.completedAt !== null) {
      if (offer) {
        offered += await delivery.intake(await busMessage(m.id, 'mutation_stage', 'approved'));
        offered += await delivery.intake(await busMessage(m.id, 'action_executed'));
      }
      return { mutation: done, offered };
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('the mutation did not finish');
}

const verifies = (request: EgressRequest, secret: string): boolean =>
  request.headers['silo-signature'] === `v1=${createHmac('sha256', secret).update(`${request.headers['silo-timestamp']}.${String(request.body)}`).digest('hex')}`;

before(async () => {
  wb = await createWritebackCell({
    start: async (cell) => {
      const [actionsPort, approvalsPort] = [await freePort(), await freePort()];
      await cell.start(createNotifyService({ egress, sweep: false, onActionEvents: (d) => { delivery = d; } }), 'notify', 'test_app',
        { SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_TLS: 'none', NOTIFY_LINK_BASE_URL: 'http://app.test/', SERVICE_URL_ACTIONS: `http://127.0.0.1:${actionsPort}` });
      // Actions judges a webhook's address as a cell does, never a private one (ENG-736); deliveries go to the stand-in egress.
      await cell.start(createActionsService({ sweep: false }), 'actions', 'test_app', {
        HTTP_PORT: String(actionsPort), SERVICE_URL_APPROVALS: `http://127.0.0.1:${approvalsPort}`, CONNECT_EGRESS_ALLOW_PRIVATE: 'false',
      });
      await cell.start(approvalsService, 'approvals', 'test_app', { HTTP_PORT: String(approvalsPort) });
    },
  });
  gateway = wb.gateway;
  root = wb.root;
  approver = await wb.cell.member('approver@acme.example', 'Super admin');
  await wb.grant(approver.membershipId, wb.restConnection, 'read');
  dev = await developerNamed('dev@acme.example');
  otherDev = await developerNamed('other.dev@acme.example');
  plain = await wb.cell.member('plain@acme.example', 'Member', 'engineering');
  devGrant = (await gateway.call(grantConnection, { body: { connectionId: wb.restConnection, grantee: { kind: 'membership', id: dev.membershipId }, access: 'read' } },
    wb.cell.as(root))).id;
  await wb.enableWrites(wb.restConnection);
  const type = await gateway.call(proposeActionType, { body: { apiName: 'set_score', displayName: 'Set score', owningScopeId: wb.cell.scopes['engineering']! } }, keyed(root));
  await gateway.call(publishActionTypeVersion, { params: { actionTypeId: type.id }, body: {
    ontologyVersionId: wb.ontologyVersionId, objectTypeId: wb.contactTypeId, properties: ['score'],
    parameters: [{ name: 'score', type: 'integer', required: true }], rules: [{ kind: 'set_property', property: 'score', value: { parameter: 'score' } }],
    permittedConnections: [wb.restConnection],
  } }, keyed(root));
  setScore = type.id;
});

after(async () => {
  await wb?.close();
});

describe('webhooks (Developer Mode DM6, ENG-727)', () => {
  let webhookId = '';
  let secret = '';
  let version = 0;

  test('the catalogue lists each event a webhook may choose, with the filters that apply to it', async () => {
    const { events } = await gateway.call(listWebhookEvents, {}, wb.cell.as(plain));
    assert.deepEqual(events.map((e) => e.name), [
      'action.executed', 'mutation.awaiting_approval', 'mutation.approved', 'mutation.rejected', 'mutation.expired', 'mutation.failed', 'mutation.revert_requested',
    ]);
    assert.ok(events[0]!.filters.includes('outcomes'));
    assert.ok(!events[1]!.filters.includes('outcomes'), 'a change waiting for approval has no outcome yet');
    assert.ok(events.every((e) => e.label.length > 0 && e.description.length > 0 && e.version === 1));
  });

  test('someone with the Developer role makes their own; the secret is shown once; nobody else learns it exists', async () => {
    const body = {
      name: 'Change feed', endpointUrl: 'https://hooks.example/dev', events: ['action.executed', 'mutation.awaiting_approval', 'mutation.approved'] as const,
    };
    await refused(gateway.call(createWebhook, { body: { ...body, events: [...body.events] } }, keyed(plain)), 'webhook.not_permitted');
    await refused(gateway.call(createWebhook, { body: { ...body, endpointUrl: 'http://hooks.example/dev', events: [...body.events] } }, keyed(dev)),
      'contract.request_invalid');
    await refused(gateway.call(createWebhook, { body: { ...body, events: ['action.executed', 'action.executed'] } }, keyed(dev)), 'contract.request_invalid');
    const key = uuidv7();
    const made = await gateway.call(createWebhook, { body: { ...body, events: [...body.events] } }, keyed(dev, key));
    assert.ok(made.secret !== null && made.secret.length >= 40);
    assert.deepEqual(made.webhook.owner, { kind: 'person', membershipId: dev.membershipId });
    assert.deepEqual([made.webhook.status, made.webhook.lastDelivery, made.webhook.mayManage], ['active', null, true]);
    const again = await gateway.call(createWebhook, { body: { ...body, events: [...body.events] } }, keyed(dev, key));
    assert.deepEqual([again.webhook.id, again.secret], [made.webhook.id, null], 'a repeat of the keyed request does not show the secret again');
    webhookId = made.webhook.id;
    secret = made.secret!;
    version = made.webhook.version;

    assert.deepEqual((await gateway.call(listWebhooks, { query: {} }, wb.cell.as(otherDev))).webhooks, []);
    await refused(gateway.call(getWebhook, { params: { webhookId } }, wb.cell.as(otherDev)), 'webhook.not_found');
    await refused(gateway.call(listWebhooks, { query: { every: 'true' } }, wb.cell.as(otherDev)), 'webhook.not_permitted');
    assert.deepEqual((await gateway.call(listWebhooks, { query: {} }, wb.cell.as(dev))).webhooks.map((w) => w.id), [webhookId]);
    assert.ok((await gateway.call(listWebhooks, { query: { every: 'true' } }, wb.cell.as(root))).webhooks.some((w) => w.id === webhookId),
      'those who manage everyone\'s see it');
  });

  test('a change waiting, approved and run is delivered three times, each signed, named and with identifiers only', async () => {
    const before = sent.length;
    const { mutation, offered } = await changed(77, 'c1');
    assert.equal(offered, 3);
    assert.equal(await delivery.intake(await busMessage(mutation.id, 'action_executed')), 0, 'a redelivered event adds nothing');
    assert.equal(await delivery.intake(await busMessage(mutation.id, 'mutation_stage', 'previewed')), 0, 'a stage not in the catalogue is not offered');
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 3, retried: 0, deadLettered: 0, withheld: 0 });

    const posted = sent.slice(before);
    assert.deepEqual(posted.map((r) => r.headers['silo-event']).sort(), ['action.executed', 'mutation.approved', 'mutation.awaiting_approval']);
    for (const request of posted) {
      assert.equal(request.url.toString(), 'https://hooks.example/dev');
      assert.ok(verifies(request, secret), 'the owner verifies it with the secret they were shown');
      const event = JSON.parse(String(request.body));
      assert.equal(event.id, request.headers['idempotency-key']);
      assert.equal(event.type, request.headers['silo-event']);
      assert.equal(event.mutationId, mutation.id);
      assert.ok(!/[:,[]77[,}\]]/.test(String(request.body)), 'never a value');
    }
    const approved = JSON.parse(String(posted.find((r) => r.headers['silo-event'] === 'mutation.approved')!.body));
    assert.deepEqual([approved.actionType.id, approved.objectTypeId, approved.origin, approved.rowCount], [setScore, wb.contactTypeId, 'action', 1]);

    const log = await gateway.call(listWebhookEventDeliveries, { params: { webhookId }, query: {} }, wb.cell.as(dev));
    assert.equal(log.deliveries.length, 3);
    assert.ok(log.deliveries.every((d) => d.status === 'delivered' && d.attempts === 1 && d.lastStatus === 200));
    const one = log.deliveries[0]!;
    assert.equal(posted.find((r) => r.headers['silo-delivery'] === one.id)?.headers['silo-event'], one.eventName, 'Silo-Delivery names the delivery');
    const detail = await gateway.call(getWebhookEventDelivery, { params: { webhookId, deliveryId: one.id } }, wb.cell.as(dev));
    assert.deepEqual(detail.attempts.map((a) => [a.attempt, a.outcome, a.statusCode, a.error]), [[1, 'delivered', 200, null]]);
    assert.equal(detail.payload['type'], one.eventName);
    const listed = await gateway.call(getWebhook, { params: { webhookId } }, wb.cell.as(dev));
    assert.equal(listed.lastDelivery?.status, 'delivered');
  });

  test('an event its owner may not see is withheld, nothing sent; sent again once they may', async () => {
    await gateway.call(revokeConnectionGrant, { params: { grantId: devGrant } }, wb.cell.as(root));
    const before = sent.length;
    const { offered } = await changed(55, 'c2');
    assert.equal(offered, 3);
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 0, retried: 0, deadLettered: 0, withheld: 3 });
    assert.equal(sent.length, before, 'nothing is sent');
    const withheld = (await gateway.call(listWebhookEventDeliveries, { params: { webhookId }, query: { status: 'withheld' } }, wb.cell.as(dev))).deliveries;
    assert.equal(withheld.length, 3);
    assert.ok(withheld.every((d) => d.lastError === 'webhook.connection_hidden' && d.withheldAt !== null && d.lastStatus === null));
    const detail = await gateway.call(getWebhookEventDelivery, { params: { webhookId, deliveryId: withheld[0]!.id } }, wb.cell.as(dev));
    assert.deepEqual(detail.attempts.map((a) => [a.outcome, a.error]), [['withheld', 'webhook.connection_hidden']]);

    devGrant = (await gateway.call(grantConnection, { body: { connectionId: wb.restConnection, grantee: { kind: 'membership', id: dev.membershipId }, access: 'read' } },
      wb.cell.as(root))).id;
    const again = await gateway.call(redeliverWebhookEvent, { params: { webhookId, deliveryId: withheld[0]!.id } }, wb.cell.as(dev));
    assert.deepEqual([again.status, again.withheldAt, again.attempts], ['pending', null, 1]);
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 1, retried: 0, deadLettered: 0, withheld: 0 });
    assert.ok(verifies(sent.at(-1)!, secret));
    assert.equal(sent.at(-1)!.headers['silo-delivery'], withheld[0]!.id, 'the same delivery, sent again');

    // A suspended owner is not sent anything either.
    await gateway.call(suspendMember, { params: { membershipId: dev.membershipId } }, wb.cell.as(root));
    await changed(56, 'c3');
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 0, retried: 0, deadLettered: 0, withheld: 3 });
    const latest = (await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
      `select distinct last_error from action.action_event_deliveries where subscription_id = $1 and status = 'withheld' and last_error <> 'webhook.connection_hidden'`,
      [webhookId]))).rows.map((r) => r.last_error);
    assert.deepEqual(latest, ['webhook.owner_inactive']);
    await gateway.call(reinstateMember, { params: { membershipId: dev.membershipId } }, wb.cell.as(root));
    dev = await wb.cell.signIn('dev@acme.example'); // suspension ended their sessions
  });

  test('a failing endpoint is retried, then dead-lettered with the webhook; resumed, a delivery is sent again with a new window', async () => {
    const changedHook = await gateway.call(updateWebhook, { params: { webhookId }, body: { version, events: ['action.executed'], name: 'Runs only' } }, wb.cell.as(dev));
    assert.deepEqual([changedHook.events, changedHook.name], [['action.executed'], 'Runs only']);
    version = changedHook.version;
    await refused(gateway.call(updateWebhook, { params: { webhookId }, body: { version: version - 1, name: 'Stale' } }, wb.cell.as(dev)), 'webhook.stale');

    const { offered } = await changed(44, 'c4');
    assert.equal(offered, 1, 'only the event it now chooses');
    replies.push(500);
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 0, retried: 1, deadLettered: 0, withheld: 0 });
    replies.push(503);
    const later = new Date(Date.now() + 25 * 60 * 60_000);
    assert.deepEqual(await delivery.deliverDue(uuidv7(), later), { delivered: 0, retried: 0, deadLettered: 1, withheld: 0 });

    const dead = await gateway.call(getWebhook, { params: { webhookId } }, wb.cell.as(dev));
    assert.equal(dead.status, 'dead_lettered');
    const deadDelivery = (await gateway.call(listWebhookEventDeliveries, { params: { webhookId }, query: { status: 'dead_lettered' } }, wb.cell.as(dev))).deliveries[0]!;
    assert.deepEqual([deadDelivery.attempts, deadDelivery.lastStatus, deadDelivery.lastError], [2, 503, 'http_503']);
    const told = await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
      `select count(*)::int as n from workspace.notifications where kind = 'action_event_dead_lettered' and action_event_subscription_id = $1 and recipient_membership_id = $2`,
      [webhookId, dev.membershipId]));
    assert.equal(told.rows[0]!.n, 1, 'its owner is told');

    await refused(gateway.call(redeliverWebhookEvent, { params: { webhookId, deliveryId: deadDelivery.id } }, wb.cell.as(dev)), 'webhook.not_active');
    const resumed = await gateway.call(setWebhookStatus, { params: { webhookId }, body: { status: 'active', version: dead.version } }, wb.cell.as(dev));
    version = resumed.version;
    await gateway.call(redeliverWebhookEvent, { params: { webhookId, deliveryId: deadDelivery.id } }, wb.cell.as(dev));
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 1, retried: 0, deadLettered: 0, withheld: 0 });
    const detail = await gateway.call(getWebhookEventDelivery, { params: { webhookId, deliveryId: deadDelivery.id } }, wb.cell.as(dev));
    assert.deepEqual(detail.attempts.map((a) => [a.attempt, a.outcome, a.statusCode]), [[1, 'failed', 500], [2, 'failed', 503], [3, 'delivered', 200]]);
    assert.equal(detail.delivery.status, 'delivered');
  });

  test('a test ping is signed and sent now, paused or not, and answers with what the endpoint said', async () => {
    const paused = await gateway.call(setWebhookStatus, { params: { webhookId }, body: { status: 'paused', version } }, wb.cell.as(dev));
    const ok = await gateway.call(testWebhook, { params: { webhookId } }, wb.cell.as(dev));
    assert.deepEqual([ok.delivery.test, ok.delivery.eventName, ok.delivery.status, ok.attempt.outcome, ok.attempt.statusCode], [true, 'ping', 'delivered', 'delivered', 200]);
    const ping = sent.at(-1)!;
    assert.ok(verifies(ping, secret));
    assert.deepEqual([JSON.parse(String(ping.body)).type, JSON.parse(String(ping.body)).webhookId, ping.headers['silo-event']], ['ping', webhookId, 'ping']);
    replies.push(404);
    const failed = await gateway.call(testWebhook, { params: { webhookId } }, wb.cell.as(dev));
    assert.deepEqual([failed.attempt.outcome, failed.attempt.statusCode, failed.attempt.error], ['failed', 404, 'http_404']);
    const resumed = await gateway.call(setWebhookStatus, { params: { webhookId }, body: { status: 'active', version: paused.version } }, wb.cell.as(dev));
    version = resumed.version;
    await refused(gateway.call(redeliverWebhookEvent, { params: { webhookId, deliveryId: failed.delivery.id } }, wb.cell.as(dev)), 'webhook.test_not_redelivered');
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 0, retried: 0, deadLettered: 0, withheld: 0 }, 'a test is never retried');
    assert.equal((await gateway.call(getWebhook, { params: { webhookId } }, wb.cell.as(dev))).lastDelivery?.status, 'delivered', 'tests are not its last delivery');
    await refused(gateway.call(testWebhook, { params: { webhookId } }, wb.cell.as(otherDev)), 'webhook.not_found');
  });

  test('a rotated secret signs from then on and the old one is shredded; a deleted webhook is sent nothing', async () => {
    const oldRef = (await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
      'select secret_ref from action.action_event_subscriptions where id = $1', [webhookId]))).rows[0]!.secret_ref as string;
    const rotated = await gateway.call(rotateWebhookSigningSecret, { params: { webhookId }, body: { version } }, keyed(dev));
    assert.ok(rotated.secret !== null && rotated.secret !== secret);
    version = rotated.webhook.version;
    const shredded = await inTx(wb.cell.app, { orgId: wb.cell.org }, () => wb.cell.app.query(
      'select revoked_at is not null as revoked from connect.connection_credentials_safe where id = $1', [oldRef]));
    assert.equal(shredded.rows[0]!.revoked, true, 'the old secret is shredded');
    await changed(33, 'c5');
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 1, retried: 0, deadLettered: 0, withheld: 0 });
    assert.ok(verifies(sent.at(-1)!, rotated.secret!), 'signed with the new secret');
    assert.ok(!verifies(sent.at(-1)!, secret));

    await refused(gateway.call(deleteWebhook, { params: { webhookId } }, wb.cell.as(otherDev)), 'webhook.not_found');
    const gone = await gateway.call(deleteWebhook, { params: { webhookId } }, wb.cell.as(dev));
    assert.equal(gone.id, webhookId);
    assert.deepEqual((await gateway.call(listWebhooks, { query: {} }, wb.cell.as(dev))).webhooks, []);
    await refused(gateway.call(getWebhook, { params: { webhookId } }, wb.cell.as(dev)), 'webhook.not_found');
    assert.equal((await changed(22, 'c1')).offered, 0, 'a deleted webhook is offered nothing');
  });

  test('pointed somewhere else, a webhook meets every check a new one does, by someone who may make one, audited with both hosts (ENG-736)', async () => {
    const body = { name: 'Elsewhere', endpointUrl: 'https://hooks.example/elsewhere', events: ['action.executed' as const] };
    // Made: never a private, loopback or link-local address, nor the cloud's metadata service.
    for (const endpointUrl of ['https://10.1.2.3/hook', 'https://169.254.169.254/latest', 'https://localhost/hook', 'https://[::1]/hook']) {
      await refused(gateway.call(createWebhook, { body: { ...body, endpointUrl } }, keyed(dev)), 'webhook.destination_not_allowed');
    }
    const made = (await gateway.call(createWebhook, { body }, keyed(dev))).webhook;
    // Changed, from code or in Silo (the same route), the same: HTTPS, and nowhere a new one could not send.
    const point = (endpointUrl: string, who = dev) =>
      gateway.call(updateWebhook, { params: { webhookId: made.id }, body: { version: made.version, endpointUrl } }, wb.cell.as(who));
    await refused(point('http://hooks.example/elsewhere'), 'contract.request_invalid');
    for (const endpointUrl of ['https://10.0.0.5/x', 'https://[fe80::1]/x', 'https://localhost/x', 'https://169.254.169.254/latest/meta-data', 'https://[::ffff:192.168.0.9]/x']) {
      await refused(point(endpointUrl), 'webhook.destination_not_allowed');
    }
    const moved = await point('https://events.example.net/x');
    assert.equal(moved.endpointUrl, 'https://events.example.net/x');
    const audited = await wb.cell.migrate.query(
      `select payload->'detail' as detail from platform.outbox where payload->>'event' = 'action_event_subscription_changed' and payload->'resource'->>'id' = $1`,
      [made.id]);
    assert.deepEqual(audited.rows.map((r) => [r.detail.changed, r.detail.previous_host, r.detail.host]), [['endpoint', 'hooks.example', 'events.example.net']]);

    // Its maker, no longer a Developer, may still rename it, but not point it anywhere else.
    const mover = await wb.cell.member('mover@acme.example', 'Member', 'engineering');
    const assignment = (await gateway.call(grantRole, { body: { membershipId: mover.membershipId, roleId: wb.cell.roles['Developer']!, scopeId: wb.cell.scopes['engineering']! } },
      wb.cell.as(root))).id;
    const own = (await gateway.call(createWebhook, { body: { ...body, name: 'Mover' } }, keyed(mover))).webhook;
    await gateway.call(revokeRole, { params: { assignmentId: assignment } }, wb.cell.as(root));
    await refused(gateway.call(updateWebhook, { params: { webhookId: own.id }, body: { version: own.version, endpointUrl: 'https://events.example.net/mine' } },
      wb.cell.as(mover)), 'webhook.not_permitted');
    const renamed = await gateway.call(updateWebhook, { params: { webhookId: own.id }, body: { version: own.version, name: 'Mover, renamed' } }, wb.cell.as(mover));
    assert.deepEqual([renamed.name, renamed.endpointUrl], ['Mover, renamed', 'https://hooks.example/elsewhere']);
    // Gone, so they hear nothing of the tests after.
    await gateway.call(deleteWebhook, { params: { webhookId: own.id } }, wb.cell.as(mover));
    await gateway.call(deleteWebhook, { params: { webhookId: made.id } }, wb.cell.as(dev));
  });

  test('a service account owns a webhook, made by someone who manages service accounts, and is checked as itself', async () => {
    const principal = await gateway.call(createServicePrincipal, {
      body: { kind: 'automation', name: 'Change mirror', scopeId: wb.cell.scopes['engineering']!, ownerMembershipId: root.membershipId },
    }, wb.cell.as(root));
    await gateway.call(grantPrincipalRole, { params: { servicePrincipalId: principal.id }, body: { roleId: wb.cell.roles['Member']! } }, wb.cell.as(root));
    await gateway.call(grantConnection, { body: { connectionId: wb.restConnection, grantee: { kind: 'service_principal', id: principal.id }, access: 'read' } },
      wb.cell.as(root));
    const body = { name: 'Mirror', endpointUrl: 'https://mirror.example/hook', events: ['action.executed' as const], ownerServicePrincipalId: principal.id };
    await refused(gateway.call(createWebhook, { body }, keyed(dev)), 'webhook.owner_not_permitted');
    const made = await gateway.call(createWebhook, { body }, keyed(root));
    assert.deepEqual(made.webhook.owner, { kind: 'service_account', servicePrincipalId: principal.id });

    await changed(11, 'c2');
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 1, retried: 0, deadLettered: 0, withheld: 0 });
    assert.ok(verifies(sent.at(-1)!, made.secret!));

    await gateway.call(revokeServicePrincipal, { params: { servicePrincipalId: principal.id } }, wb.cell.as(root));
    await changed(12, 'c3');
    assert.deepEqual(await delivery.deliverDue(uuidv7()), { delivered: 0, retried: 0, deadLettered: 0, withheld: 1 });
    const log = await gateway.call(listWebhookEventDeliveries, { params: { webhookId: made.webhook.id }, query: { status: 'withheld' } }, wb.cell.as(root));
    assert.equal(log.deliveries[0]!.lastError, 'webhook.owner_inactive');
    await refused(gateway.call(createWebhook, { body: { ...body, name: 'Revoked' } }, keyed(root)), 'webhook.owner_invalid');
  });
});
