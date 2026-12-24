// Webhooks' public routes (Developer Mode DM6, ENG-727; docs/siloDeveloperMode.doc.md 2.8): the published event catalogue,
// a person's webhooks and their deliveries. The actions service decides who may: a webhook's maker manages it; those with
// service_principal.manage manage a service account's; developer.manage and action.define manage everyone's (D-38).
//
// Making a webhook and rotating its secret are browser-only, as every other webhook secret is: the secret is shown once,
// and a credential never mints a secret. Code with the Actions scope may read, change, pause, resume, test, redeliver and
// delete webhooks. These replace the Action event subscription routes (spec 48.3), which are deprecated.

import * as wh from '../actions/webhook.contract.ts';
import { definePublicRoute, type PublicRoute } from './publicRoute.contract.ts';

const forward = <T>(input: T) => input;
const OWN = 'a webhook\'s maker; service_principal.manage for a service account\'s; developer.manage or action.define for everyone\'s';

export const listWebhookEvents = definePublicRoute({
  name: 'listWebhookEvents', method: 'GET', path: '/webhook-events', session: 'complete',
  decidedByService: 'any member: the catalogue says what may be subscribed to, not what has happened',
  response: wh.listWebhookEvents.response, forwards: wh.listWebhookEvents, call: () => ({}), reply: forward,
});

export const createWebhook = definePublicRoute({
  name: 'createWebhook', method: 'POST', path: '/webhooks', session: 'complete', browserOnly: true,
  decidedByService: 'developer.use or action.define; service_principal.manage for a webhook a service account owns',
  body: wh.createWebhook.body, response: wh.createWebhook.response, status: 201, forwards: wh.createWebhook,
  call: (input) => ({ body: input.body }), reply: forward,
});

export const listWebhooks = definePublicRoute({
  name: 'listWebhooks', method: 'GET', path: '/webhooks', session: 'complete',
  decidedByService: 'the caller\'s own; everyone\'s (every=true) for developer.manage or action.define',
  query: wh.listWebhooks.query, response: wh.listWebhooks.response, forwards: wh.listWebhooks,
  call: (input) => ({ query: input.query }), reply: forward,
});

export const getWebhook = definePublicRoute({
  name: 'getWebhook', method: 'GET', path: '/webhooks/:webhookId', session: 'complete', decidedByService: OWN,
  params: wh.getWebhook.params, response: wh.getWebhook.response, forwards: wh.getWebhook,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const updateWebhook = definePublicRoute({
  name: 'updateWebhook', method: 'PATCH', path: '/webhooks/:webhookId', session: 'complete', decidedByService: OWN,
  params: wh.updateWebhook.params, body: wh.updateWebhook.body, response: wh.updateWebhook.response, forwards: wh.updateWebhook,
  call: (input) => ({ params: input.params, body: input.body }), reply: forward,
});

export const setWebhookStatus = definePublicRoute({
  name: 'setWebhookStatus', method: 'POST', path: '/webhooks/:webhookId/status', session: 'complete', decidedByService: OWN,
  params: wh.setWebhookStatus.params, body: wh.setWebhookStatus.body, response: wh.setWebhookStatus.response, forwards: wh.setWebhookStatus,
  call: (input) => ({ params: input.params, body: input.body }), reply: forward,
});

export const deleteWebhook = definePublicRoute({
  name: 'deleteWebhook', method: 'DELETE', path: '/webhooks/:webhookId', session: 'complete', decidedByService: OWN,
  params: wh.deleteWebhook.params, response: wh.deleteWebhook.response, forwards: wh.deleteWebhook,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const rotateWebhookSigningSecret = definePublicRoute({
  name: 'rotateWebhookSigningSecret', method: 'POST', path: '/webhooks/:webhookId/secret', session: 'complete', browserOnly: true,
  decidedByService: OWN,
  params: wh.rotateWebhookSigningSecret.params, body: wh.rotateWebhookSigningSecret.body, response: wh.rotateWebhookSigningSecret.response,
  forwards: wh.rotateWebhookSigningSecret, call: (input) => ({ params: input.params, body: input.body }), reply: forward,
});

export const listWebhookEventDeliveries = definePublicRoute({
  name: 'listWebhookEventDeliveries', method: 'GET', path: '/webhooks/:webhookId/deliveries', session: 'complete', decidedByService: OWN,
  params: wh.listWebhookEventDeliveries.params, query: wh.listWebhookEventDeliveries.query, response: wh.listWebhookEventDeliveries.response,
  forwards: wh.listWebhookEventDeliveries, call: (input) => ({ params: input.params, query: input.query }), reply: forward,
});

export const getWebhookEventDelivery = definePublicRoute({
  name: 'getWebhookEventDelivery', method: 'GET', path: '/webhooks/:webhookId/deliveries/:deliveryId', session: 'complete', decidedByService: OWN,
  params: wh.getWebhookEventDelivery.params, response: wh.getWebhookEventDelivery.response, forwards: wh.getWebhookEventDelivery,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const redeliverWebhookEvent = definePublicRoute({
  name: 'redeliverWebhookEvent', method: 'POST', path: '/webhooks/:webhookId/deliveries/:deliveryId/redeliver', session: 'complete',
  decidedByService: OWN,
  params: wh.redeliverWebhookEvent.params, response: wh.redeliverWebhookEvent.response, forwards: wh.redeliverWebhookEvent,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const testWebhook = definePublicRoute({
  name: 'testWebhook', method: 'POST', path: '/webhooks/:webhookId/test', session: 'complete', decidedByService: OWN,
  params: wh.testWebhook.params, response: wh.testWebhook.response, forwards: wh.testWebhook,
  call: (input) => ({ params: input.params }), reply: forward,
});

export const WEBHOOK_ROUTES: readonly PublicRoute[] = [
  listWebhookEvents, createWebhook, listWebhooks, getWebhook, updateWebhook, setWebhookStatus, deleteWebhook, rotateWebhookSigningSecret,
  listWebhookEventDeliveries, getWebhookEventDelivery, redeliverWebhookEvent, testWebhook,
];
