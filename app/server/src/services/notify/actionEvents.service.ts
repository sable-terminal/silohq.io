// Webhook delivery (spec 48.3; Developer Mode DM6, ENG-727; contracts/notify/eventCatalogue.contract.ts).
//
// intake: a catalogue event taken from bus-durable (control.action): an executed Action, or a change reaching a published
//   stage, whose identifiers actions gives for the filters. It becomes one delivery per active webhook that chose the
//   event and whose filter passes it, once per webhook and event (the bus redelivers; the table's key keeps one).
// deliver: before each attempt the service that owns the event's subject is asked, as the webhook's owner, whether
//   they may see it now (D-37). If not, the delivery is withheld: nothing is sent, the log says why, and it may be sent
//   again later. Otherwise it is posted through the egress (HTTPS, public addresses only) as JSON, with the event id as
//   the idempotency key and an HMAC-SHA256 signature over the timestamp and body that the credential service computes
//   under the webhook's secret. A 2xx delivers it. Anything else is retried with exponential backoff (30 seconds
//   doubling, at most an hour apart) for 24 hours from the event, or from its last redelivery; then the delivery is
//   dead-lettered, the webhook with it (its other pending deliveries too), and its maker is told in the product. A
//   paused webhook's deliveries wait. Every attempt is kept: outcome, status, a code, and how long it took.
// ping: a test, sent now whether the webhook is active or paused, never retried.
// The audit log records each delivery, withholding and dead letter; the remote's text is never kept.

import { actionEventPayload, actionExecutedMessage } from '../../contracts/actions/actionEvent.contract.ts';
import { mutationStageMessage } from '../../contracts/actions/events.contract.ts';
import { checkEventAudience, describeMutationEvent, type AttemptView, type DeliveryView } from '../../contracts/actions/webhook.contract.ts';
import { signActionEvent } from '../../contracts/credential/actionEventSecret.contract.ts';
import {
  passes, PING_EVENT, STAGE_EVENTS, type FilterFacts, type WebhookEventName, type WebhookFilter,
} from '../../contracts/notify/eventCatalogue.contract.ts';
import { envelopeOf, outboxMessage, type Envelope } from '../../contracts/outbox-relay/catalogue.contract.ts';
import { decode, type DurableEnvelope } from '../../infra/bus.infra.ts';
import type { Egress } from '../../infra/egress.infra.ts';
import type { Logger } from '../../infra/logger.infra.ts';
import { inTransaction, type Databases, type RequestContext } from '../../infra/postgres.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import type { ActionEventDelivery as DeliveryRow } from '../../models/action/actionEventDelivery.model.ts';
import type { ActionEventSubscription } from '../../models/action/actionEventSubscription.model.ts';
import { actionEventAttemptRepo, actionEventDeliveryRepo, actionEventSubscriptionRepo } from '../../repos/action/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { recordActionEvent } from '../actions/events.service.ts';
import { attemptViewOf, deliveryViewOf } from '../actions/webhooks.service.ts';
import type { Notify } from './notify.service.ts';

export const DELIVERY = {
  /** How long an event is retried before it is dead-lettered (20.4: 24 hours). */
  windowMs: 24 * 60 * 60_000,
  baseDelayMs: 30_000,
  maxDelayMs: 60 * 60_000,
  timeoutMs: 10_000,
  batch: 100,
} as const;

export interface ActionEventDeliveryDeps {
  databases: Databases;
  services: ServiceClient;
  egress: Egress;
  notify: Notify;
  logger: Logger;
}

const backoff = (attempts: number): number => Math.min(DELIVERY.baseDelayMs * 2 ** Math.max(0, attempts - 1), DELIVERY.maxDelayMs);

/** The webhook's owner as a request: its maker, or the service account that owns it. */
export const ownerOf = (s: ActionEventSubscription): RequestContext => (s.ownerServicePrincipalId === null
  ? { organisationId: s.organisationId, membershipId: s.createdBy }
  : { organisationId: s.organisationId, servicePrincipalId: s.ownerServicePrincipalId });

export function createActionEventDelivery(deps: ActionEventDeliveryDeps) {
  const control = deps.databases.pool('control');

  /** One signed POST of a delivery's body; what came back, a code if it failed, and how long it took. */
  async function post(delivery: DeliveryRow, subscription: ActionEventSubscription, correlationId: string, now: Date)
    : Promise<{ status: number | null; error: string | null; durationMs: number }> {
    const request = { organisationId: subscription.organisationId };
    const body = JSON.stringify(delivery.payload);
    const timestamp = String(Math.floor(now.getTime() / 1000));
    const started = performance.now();
    let status: number | null = null;
    let error: string | null = null;
    try {
      const { signature } = await deps.services.call(signActionEvent, { body: { credentialId: subscription.secretRef, timestamp, body } }, { request, correlationId });
      const reply = await deps.egress.send({
        url: new URL(subscription.endpointUrl), method: 'POST', body, timeoutMs: DELIVERY.timeoutMs,
        headers: {
          'content-type': 'application/json', 'user-agent': 'Silo-Webhooks/1', 'idempotency-key': delivery.eventId,
          'silo-event-id': delivery.eventId, 'silo-event': delivery.eventName, 'silo-delivery': delivery.id,
          'silo-timestamp': timestamp, 'silo-signature': signature,
        },
      });
      status = reply.status;
      if (reply.status < 200 || reply.status > 299) error = `http_${reply.status}`;
    } catch (failure) {
      error = isAppError(failure) ? failure.code.slice(0, 200) : 'delivery.failed';
    }
    return { status, error, durationMs: Math.max(0, Math.round(performance.now() - started)) };
  }

  /** Whether the owner may see the event now; null when actions could not say, which is retried as a failure. */
  async function audience(delivery: DeliveryRow, subscription: ActionEventSubscription, correlationId: string)
    : Promise<{ visible: boolean; reason: string | null } | null> {
    if (delivery.mutationId === null) return { visible: true, reason: null };
    try {
      return await deps.services.call(checkEventAudience, { body: { subject: 'mutation', id: delivery.mutationId } },
        { request: ownerOf(subscription), correlationId });
    } catch (error) {
      deps.logger.failure('whether a webhook\'s owner may see an event could not be checked; it is tried again', error,
        { event: 'notify.webhook_audience_failed', organisationId: subscription.organisationId });
      return null;
    }
  }

  async function deliverOne(organisationId: string, deliveryId: string, correlationId: string, now: Date)
    : Promise<'delivered' | 'retry' | 'dead_lettered' | 'withheld' | 'skipped'> {
    const request = { organisationId };
    const loaded = await inTransaction(control, request, async (db) => {
      const delivery = await actionEventDeliveryRepo.findById(db, deliveryId);
      return delivery === undefined ? undefined : { delivery, subscription: (await actionEventSubscriptionRepo.findById(db, delivery.subscriptionId))! };
    }, { readOnly: true });
    if (loaded === undefined || loaded.delivery.status !== 'pending' || loaded.delivery.test || loaded.subscription.status !== 'active') return 'skipped';
    const { delivery, subscription } = loaded;
    const at = now.toISOString();
    const attempts = delivery.attempts + 1;
    const event = { organisationId, correlationId, request, service: 'notify' as const, resource: { type: 'action_event_subscription' as const, id: subscription.id } };
    const detail = { delivery_id: delivery.id, event: delivery.eventName, mutation_id: delivery.mutationId, receipt_id: delivery.receiptId, attempts };

    const checkStarted = performance.now();
    const seen = await audience(delivery, subscription, correlationId);
    if (seen !== null && !seen.visible) {
      // Not sent: the owner may not see this event now. Kept, so it can be sent again once they may.
      const reason = (seen.reason ?? 'webhook.not_visible').slice(0, 200);
      await inTransaction(control, request, async (db) => {
        await actionEventDeliveryRepo.update(db, delivery.id, { status: 'withheld', attempts, lastStatus: null, lastError: reason, withheldAt: at });
        await actionEventAttemptRepo.insert(db, {
          id: uuidv7(), organisationId, deliveryId: delivery.id, attempt: attempts, outcome: 'withheld', statusCode: null, error: reason,
          durationMs: Math.max(0, Math.round(performance.now() - checkStarted)), attemptedAt: at,
        });
        await recordActionEvent(db, { ...event, event: 'action_event_withheld', detail: { ...detail, reason } });
      });
      return 'withheld';
    }
    const outcome = seen === null
      ? { status: null, error: 'webhook.audience_unavailable', durationMs: Math.max(0, Math.round(performance.now() - checkStarted)) }
      : await post(delivery, subscription, correlationId, now);
    const attempt = {
      id: uuidv7(), organisationId, deliveryId: delivery.id, attempt: attempts, statusCode: outcome.status, durationMs: outcome.durationMs, attemptedAt: at,
    };

    if (outcome.error === null) {
      await inTransaction(control, request, async (db) => {
        await actionEventDeliveryRepo.update(db, delivery.id, { status: 'delivered', attempts, lastStatus: outcome.status, lastError: null, deliveredAt: at });
        await actionEventAttemptRepo.insert(db, { ...attempt, outcome: 'delivered', error: null });
        await recordActionEvent(db, { ...event, event: 'action_event_delivered', detail });
      });
      return 'delivered';
    }
    if (now.getTime() - Date.parse(delivery.windowStartedAt) < DELIVERY.windowMs) {
      await inTransaction(control, request, async (db) => {
        await actionEventDeliveryRepo.update(db, delivery.id, {
          attempts, lastStatus: outcome.status, lastError: outcome.error, nextAttemptAt: new Date(now.getTime() + backoff(attempts)).toISOString(),
        });
        await actionEventAttemptRepo.insert(db, { ...attempt, outcome: 'failed', error: outcome.error });
      });
      return 'retry';
    }
    // The window has passed: dead-lettered, the webhook with it, and its maker told.
    await inTransaction(control, request, async (db) => {
      await actionEventDeliveryRepo.update(db, delivery.id, { status: 'dead_lettered', attempts, lastStatus: outcome.status, lastError: outcome.error, deadLetteredAt: at });
      await actionEventAttemptRepo.insert(db, { ...attempt, outcome: 'failed', error: outcome.error });
      const others = await actionEventDeliveryRepo.deadLetterPending(db, subscription.id, at);
      const current = (await actionEventSubscriptionRepo.findById(db, subscription.id))!;
      if (current.status === 'active' || current.status === 'paused') {
        await actionEventSubscriptionRepo.update(db, subscription.id, { status: 'dead_lettered', statusChangedAt: at, version: current.version + 1 });
      }
      await recordActionEvent(db, {
        ...event, event: 'action_event_dead_lettered', subjectMembershipId: subscription.createdBy,
        detail: { ...detail, reason: outcome.error, also_dead_lettered: others },
      });
    });
    await deps.notify.raise(organisationId, {
      recipientMembershipId: subscription.createdBy, kind: 'action_event_dead_lettered', source: { actionEventSubscriptionId: subscription.id },
    });
    return 'dead_lettered';
  }

  /** Deliveries for every active webhook that chose the event and whose filter passes it. */
  async function fanOut(organisationId: string, eventId: string, name: WebhookEventName, facts: FilterFacts | (() => Promise<FilterFacts>),
    payload: (facts: FilterFacts) => Record<string, unknown>, refs: { mutationId: string; receiptId: string | null }): Promise<number> {
    const request = { organisationId };
    const chose = (await inTransaction(control, request, (db) => actionEventSubscriptionRepo.listActive(db), { readOnly: true }))
      .filter((s) => (s.events as string[]).includes(name));
    if (chose.length === 0) return 0;
    const known = typeof facts === 'function' ? await facts() : facts;
    const body = { id: eventId, ...payload(known) };
    return inTransaction(control, request, async (db) => {
      let created = 0;
      for (const subscription of chose) {
        if (!passes(subscription.filter as WebhookFilter, known)) continue;
        if (await actionEventDeliveryRepo.insertOnce(db, {
          id: uuidv7(), organisationId, subscriptionId: subscription.id, eventId, eventName: name, mutationId: refs.mutationId, receiptId: refs.receiptId,
          payload: body as never,
        })) created += 1;
      }
      return created;
    });
  }

  return {
    /** A catalogue event from bus-durable: a delivery per webhook that wants it. Other control.action messages are not offered. */
    async intake(message: DurableEnvelope): Promise<number> {
      if (message.name === actionExecutedMessage.name) {
        const spec = outboxMessage('control.action', message.name, message.version);
        if (spec === undefined) throw new AppError('validation', 'the message is not in the outbox catalogue', { code: 'notify.message_unknown' });
        const envelope = decode({ bus: 'durable', topic: spec.topic, name: spec.name, version: spec.version, schema: envelopeOf(actionEventPayload) },
          message.data) as Envelope<typeof actionEventPayload>;
        const e = envelope.payload;
        return fanOut(envelope.organisationId, message.eventId, 'action.executed',
          { actionTypeId: e.actionType.id, objectTypeId: e.objectTypeId, riskClass: e.riskClass, origin: e.origin, outcome: e.outcome },
          () => ({ ...e }), { mutationId: e.mutationId, receiptId: e.receiptId });
      }
      if (message.name === mutationStageMessage.name) {
        const spec = outboxMessage('control.action', message.name, message.version);
        if (spec === undefined) throw new AppError('validation', 'the message is not in the outbox catalogue', { code: 'notify.message_unknown' });
        const envelope = decode({ bus: 'durable', topic: spec.topic, name: spec.name, version: spec.version, schema: envelopeOf(mutationStageMessage.schema) },
          message.data) as Envelope<typeof mutationStageMessage.schema>;
        const stage = envelope.payload;
        const name = STAGE_EVENTS[stage.stage];
        if (name === undefined) return 0;
        const describe = () => deps.services.call(describeMutationEvent, { body: { mutationId: stage.mutationId } },
          { request: { organisationId: envelope.organisationId }, correlationId: envelope.correlationId });
        let described: Awaited<ReturnType<typeof describe>> | undefined;
        return fanOut(envelope.organisationId, message.eventId, name, async () => {
          described = await describe();
          return { actionTypeId: described.actionType.id, objectTypeId: described.objectTypeId, riskClass: described.riskClass, origin: described.origin, outcome: null };
        }, () => ({
          type: name, mutationId: stage.mutationId, receiptId: stage.receiptId, actionType: described!.actionType, objectTypeId: described!.objectTypeId,
          riskClass: described!.riskClass, origin: described!.origin, rowCount: stage.rowCount, occurredAt: envelope.occurredAt,
        }), { mutationId: stage.mutationId, receiptId: stage.receiptId });
      }
      return 0;
    },

    /** The deliveries due now, across organisations, each under its own organisation. */
    async deliverDue(correlationId: string, now: Date = new Date()): Promise<{ delivered: number; retried: number; deadLettered: number; withheld: number }> {
      const due = await inTransaction(control, {}, (db) => actionEventDeliveryRepo.due(db, now.toISOString(), DELIVERY.batch), { readOnly: true });
      const out = { delivered: 0, retried: 0, deadLettered: 0, withheld: 0 };
      for (const d of due) {
        try {
          const outcome = await deliverOne(d.organisationId, d.id, correlationId, now);
          if (outcome === 'delivered') out.delivered += 1;
          else if (outcome === 'retry') out.retried += 1;
          else if (outcome === 'dead_lettered') out.deadLettered += 1;
          else if (outcome === 'withheld') out.withheld += 1;
        } catch (error) {
          deps.logger.failure('a webhook delivery could not be recorded; it is tried again', error, { event: 'notify.action_event_failed', organisationId: d.organisationId });
        }
      }
      return out;
    },

    /** A signed test ping to a webhook's endpoint, now; kept as a test delivery with its one attempt, never retried. */
    async ping(organisationId: string, webhookId: string, correlationId: string, now: Date = new Date()): Promise<{ delivery: DeliveryView; attempt: AttemptView }> {
      const request = { organisationId };
      const subscription = await inTransaction(control, request, (db) => actionEventSubscriptionRepo.findById(db, webhookId), { readOnly: true });
      if (subscription === undefined || subscription.status === 'deleted') throw new AppError('not_found', 'no such webhook', { code: 'webhook.not_found' });
      const id = uuidv7();
      const eventId = uuidv7();
      const at = now.toISOString();
      const created = await inTransaction(control, request, (db) => actionEventDeliveryRepo.insert(db, {
        id, organisationId, subscriptionId: subscription.id, eventId, eventName: PING_EVENT, test: true, mutationId: null, receiptId: null,
        payload: { id: eventId, type: PING_EVENT, webhookId: subscription.id, sentAt: at } as never,
      }));
      const outcome = await post(created, subscription, correlationId, now);
      return inTransaction(control, request, async (db) => {
        const updated = await actionEventDeliveryRepo.update(db, id, outcome.error === null
          ? { status: 'delivered', attempts: 1, lastStatus: outcome.status, lastError: null, deliveredAt: at }
          : { status: 'dead_lettered', attempts: 1, lastStatus: outcome.status, lastError: outcome.error, deadLetteredAt: at });
        const attempt = await actionEventAttemptRepo.insert(db, {
          id: uuidv7(), organisationId, deliveryId: id, attempt: 1, outcome: outcome.error === null ? 'delivered' : 'failed',
          statusCode: outcome.status, error: outcome.error, durationMs: outcome.durationMs, attemptedAt: at,
        });
        return { delivery: deliveryViewOf(updated!), attempt: attemptViewOf(attempt) };
      });
    },
  };
}

export type ActionEventDelivery = ReturnType<typeof createActionEventDelivery>;
