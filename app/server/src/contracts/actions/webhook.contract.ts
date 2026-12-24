// Webhooks (Developer Mode DM6, ENG-727; docs/siloDeveloperMode.doc.md 2.8): the outbound Action event subscriptions of
// spec 48.3, generalised. A webhook names an HTTPS endpoint, the events it wants from the published catalogue
// (contracts/notify/eventCatalogue.contract.ts) and filters; its HMAC-SHA256 secret is shown once, when it is made or
// rotated, and kept only by the credential service.
//
// - A webhook is owned by the person who made it, or by a service account (an API client or automation) that person
//   chose. Each delivery is sent only if its owner may see the event at that moment; otherwise it is withheld, and the
//   log says why (D-37).
// - Anyone with developer.use or action.define makes their own; making one for a service account needs
//   service_principal.manage. The owner manages their own; developer.manage and action.define manage everyone's. A
//   service account's webhooks are managed by those with service_principal.manage (D-38).
// - Deliveries are retried with backoff for 24 hours, then dead-lettered with the webhook, its owner told. A delivery
//   may be sent again (redelivered) once the webhook is active, which starts a new 24-hour window; every attempt is
//   kept. A test ping is sent at once and answers with what the endpoint said.
//
// The actions service answers these; notify delivers (services/notify/actionEvents.service.ts).

import { z } from 'zod';
import { catalogueEventView, webhookFilter, WEBHOOK_EVENTS } from '../notify/eventCatalogue.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

const webhookId = z.strictObject({ webhookId: z.uuid() });
const deliveryParams = z.strictObject({ webhookId: z.uuid(), deliveryId: z.uuid() });
const instant = z.iso.datetime({ offset: true });
const name = z.string().trim().min(1).max(120);
const endpointUrl = z.url({ protocol: /^https$/ }).max(2_048);
const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length)
  .refine((list) => new Set(list).size === list.length, { message: 'each event once' });

export const WEBHOOK_STATUSES = ['active', 'paused', 'dead_lettered'] as const;
export const DELIVERY_STATUSES = ['pending', 'delivered', 'dead_lettered', 'withheld'] as const;

export const webhookOwner = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('person'), membershipId: z.uuid() }),
  z.object({ kind: z.literal('service_account'), servicePrincipalId: z.uuid() }),
]);
export type WebhookOwner = z.infer<typeof webhookOwner>;

export const webhookView = z.object({
  id: z.uuid(),
  name: z.string(),
  endpointUrl: z.string(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  filter: webhookFilter,
  status: z.enum(WEBHOOK_STATUSES),
  statusChangedAt: z.string(),
  owner: webhookOwner,
  createdBy: z.uuid(),
  createdAt: z.string(),
  version: z.int(),
  /** The most recent delivery other than a test, if any. */
  lastDelivery: z.object({ status: z.enum(DELIVERY_STATUSES), at: z.string(), lastStatus: z.int().nullable() }).nullable(),
  /** Whether the caller may change it (its owner, or someone who manages everyone's). */
  mayManage: z.boolean(),
});
export type WebhookView = z.infer<typeof webhookView>;

export const deliveryView = z.object({
  id: z.uuid(),
  webhookId: z.uuid(),
  eventId: z.uuid(),
  eventName: z.string(),
  test: z.boolean(),
  status: z.enum(DELIVERY_STATUSES),
  attempts: z.int().min(0),
  /** The last status the endpoint answered, if it answered. */
  lastStatus: z.int().nullable(),
  /** A code for what went wrong, never the endpoint's own text; for a withheld delivery, why the owner could not see it. */
  lastError: z.string().nullable(),
  nextAttemptAt: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  deadLetteredAt: z.string().nullable(),
  withheldAt: z.string().nullable(),
  mutationId: z.uuid().nullable(),
  receiptId: z.uuid().nullable(),
  createdAt: z.string(),
});
export type DeliveryView = z.infer<typeof deliveryView>;

export const attemptView = z.object({
  attempt: z.int().min(1),
  outcome: z.enum(['delivered', 'failed', 'withheld']),
  statusCode: z.int().nullable(),
  error: z.string().nullable(),
  durationMs: z.int().min(0),
  attemptedAt: z.string(),
});
export type AttemptView = z.infer<typeof attemptView>;

export const listWebhookEvents = defineContract({
  service: 'actions', name: 'listWebhookEvents', method: 'GET', path: '/v1/webhook-events', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  response: z.object({ events: z.array(catalogueEventView) }),
});

export const createWebhook = defineContract({
  service: 'actions', name: 'createWebhook', method: 'POST', path: '/v1/webhooks', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    name,
    endpointUrl,
    events,
    filter: webhookFilter.default({}),
    /** A service account (API client or automation) to own it, instead of the person making it. */
    ownerServicePrincipalId: z.uuid().optional(),
  }),
  response: z.object({
    webhook: webhookView,
    /** The signing secret: shown once, to verify deliveries with; a repeat of the keyed request returns null. */
    secret: z.string().nullable(),
  }),
  status: 201,
});

export const listWebhooks = defineContract({
  service: 'actions', name: 'listWebhooks', method: 'GET', path: '/v1/webhooks', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    /** Everyone's, for those who manage them; otherwise the caller's own and their service accounts'. */
    every: z.enum(['true', 'false']).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  }),
  response: z.object({ webhooks: z.array(webhookView) }),
});

export const getWebhook = defineContract({
  service: 'actions', name: 'getWebhook', method: 'GET', path: '/v1/webhooks/:webhookId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: webhookId,
  response: webhookView,
});

export const updateWebhook = defineContract({
  service: 'actions', name: 'updateWebhook', method: 'PATCH', path: '/v1/webhooks/:webhookId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: webhookId,
  body: z.strictObject({
    version: z.int().min(1),
    name: name.optional(),
    endpointUrl: endpointUrl.optional(),
    events: events.optional(),
    filter: webhookFilter.optional(),
  }).refine((b) => b.name !== undefined || b.endpointUrl !== undefined || b.events !== undefined || b.filter !== undefined, {
    message: 'say what to change', path: ['name'],
  }),
  response: webhookView,
});

/** Pause, or resume a paused or dead-lettered webhook; deliveries that died stay dead until redelivered. */
export const setWebhookStatus = defineContract({
  service: 'actions', name: 'setWebhookStatus', method: 'POST', path: '/v1/webhooks/:webhookId/status', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: webhookId,
  body: z.strictObject({ status: z.enum(['active', 'paused']), version: z.int().min(1) }),
  response: webhookView,
});

/** Nothing more is sent to it; its deliveries stay in the history. */
export const deleteWebhook = defineContract({
  service: 'actions', name: 'deleteWebhook', method: 'DELETE', path: '/v1/webhooks/:webhookId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: webhookId,
  response: z.object({ id: z.uuid(), deletedAt: z.string() }),
});

/** A new secret, shown once; the old one stops signing at once. */
export const rotateWebhookSigningSecret = defineContract({
  service: 'actions', name: 'rotateWebhookSigningSecret', method: 'POST', path: '/v1/webhooks/:webhookId/secret', callers: ['gateway'],
  context: 'organisation', idempotency: 'keyed',
  params: webhookId,
  body: z.strictObject({ version: z.int().min(1) }),
  response: z.object({ webhook: webhookView, secret: z.string().nullable() }),
});

export const listWebhookEventDeliveries = defineContract({
  service: 'actions', name: 'listWebhookEventDeliveries', method: 'GET', path: '/v1/webhooks/:webhookId/deliveries', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: webhookId,
  query: z.strictObject({
    status: z.enum(DELIVERY_STATUSES).optional(),
    event: z.string().min(1).max(80).optional(),
    /** The cursor from the previous page. */
    beforeCreatedAt: instant.optional(),
    beforeId: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }).refine((q) => (q.beforeCreatedAt === undefined) === (q.beforeId === undefined), {
    message: 'a cursor is beforeCreatedAt with beforeId', path: ['beforeId'],
  }),
  response: z.object({
    deliveries: z.array(deliveryView),
    next: z.object({ beforeCreatedAt: z.string(), beforeId: z.uuid() }).nullable(),
  }),
});

/** One delivery: what was sent (identifiers only) and every attempt. */
export const getWebhookEventDelivery = defineContract({
  service: 'actions', name: 'getWebhookEventDelivery', method: 'GET', path: '/v1/webhooks/:webhookId/deliveries/:deliveryId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: deliveryParams,
  response: z.object({
    delivery: deliveryView,
    payload: z.record(z.string(), z.unknown()),
    attempts: z.array(attemptView),
  }),
});

/** Send it again: it goes back to waiting with a new 24-hour window, its attempts kept. The webhook must be active. */
export const redeliverWebhookEvent = defineContract({
  service: 'actions', name: 'redeliverWebhookEvent', method: 'POST', path: '/v1/webhooks/:webhookId/deliveries/:deliveryId/redeliver',
  callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: deliveryParams,
  response: deliveryView,
});

/** A signed ping, sent now, paused or not; answers with what the endpoint said. */
export const testWebhook = defineContract({
  service: 'actions', name: 'testWebhook', method: 'POST', path: '/v1/webhooks/:webhookId/test', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: webhookId,
  response: z.object({ delivery: deliveryView, attempt: attemptView }),
});

// ----------------------------------------------------------------------------- for notify

/** Whether the request's member or service account may see an event's subject now (D-37). */
export const checkEventAudience = defineContract({
  service: 'actions', name: 'checkEventAudience', method: 'POST', path: '/v1/event-audience', callers: ['notify'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ subject: z.literal('mutation'), id: z.uuid() }),
  response: z.object({ visible: z.boolean(), reason: z.string().nullable() }),
});

/** A change's identifiers for its stage events and their filters: never values. */
export const describeMutationEvent = defineContract({
  service: 'actions', name: 'describeMutationEvent', method: 'POST', path: '/v1/mutation-event-facts', callers: ['notify'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ mutationId: z.uuid() }),
  response: z.object({
    actionType: z.object({ id: z.uuid(), versionId: z.uuid(), version: z.int().min(1) }),
    objectTypeId: z.uuid(),
    riskClass: z.enum(['data', 'bulk', 'external', 'physical']),
    origin: z.enum(['action', 'revert']),
  }),
});
