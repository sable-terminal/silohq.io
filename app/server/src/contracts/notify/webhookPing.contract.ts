// A webhook's test ping (Developer Mode DM6, ENG-727): the actions service, having checked the caller may manage the
// webhook, asks notify to send a signed `ping` to its endpoint now, whether the webhook is active or paused. It is kept
// as a delivery marked test, with its one attempt, and never retried.

import { z } from 'zod';
import { attemptView, deliveryView } from '../actions/webhook.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

export const sendWebhookPing = defineContract({
  service: 'notify', name: 'sendWebhookPing', method: 'POST', path: '/v1/webhook-pings', callers: ['actions'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ webhookId: z.uuid() }),
  response: z.object({ delivery: deliveryView, attempt: attemptView }),
});
