// actions' webhook endpoints (Developer Mode DM6): parsed input to the webhooks service and back.

import type {
  checkEventAudience, createWebhook, deleteWebhook, describeMutationEvent, getWebhook, getWebhookEventDelivery, listWebhookEventDeliveries,
  listWebhookEvents, listWebhooks, redeliverWebhookEvent, rotateWebhookSigningSecret, setWebhookStatus, testWebhook, updateWebhook,
} from '../../contracts/actions/webhook.contract.ts';
import type { RouteHandlers } from '../../infra/http.infra.ts';
import type { Webhooks } from '../../services/actions/webhooks.service.ts';

export function webhooksController(webhooks: Webhooks) {
  return {
    events: { handle: async () => webhooks.events() } satisfies RouteHandlers<typeof listWebhookEvents>,
    create: {
      handle: ({ body }, ctx) => webhooks.create(ctx, body),
      resultRef: (out) => out.webhook.id,
      // The secret was shown once: a repeat returns the webhook without it.
      replay: async (ref, ctx) => ({ webhook: await webhooks.replay(ctx, ref!), secret: null }),
    } satisfies RouteHandlers<typeof createWebhook>,
    list: {
      handle: async ({ query }, ctx) => ({ webhooks: await webhooks.list(ctx, { every: query.every === 'true', limit: query.limit }) }),
    } satisfies RouteHandlers<typeof listWebhooks>,
    get: { handle: ({ params }, ctx) => webhooks.get(ctx, params.webhookId) } satisfies RouteHandlers<typeof getWebhook>,
    update: { handle: ({ params, body }, ctx) => webhooks.update(ctx, params.webhookId, body) } satisfies RouteHandlers<typeof updateWebhook>,
    setStatus: { handle: ({ params, body }, ctx) => webhooks.setStatus(ctx, params.webhookId, body) } satisfies RouteHandlers<typeof setWebhookStatus>,
    remove: { handle: ({ params }, ctx) => webhooks.remove(ctx, params.webhookId) } satisfies RouteHandlers<typeof deleteWebhook>,
    rotate: {
      handle: ({ params, body }, ctx) => webhooks.rotateSecret(ctx, params.webhookId, body.version),
      resultRef: (out) => out.webhook.id,
      replay: async (ref, ctx) => ({ webhook: await webhooks.replay(ctx, ref!), secret: null }),
    } satisfies RouteHandlers<typeof rotateWebhookSigningSecret>,
    deliveries: {
      handle: ({ params, query }, ctx) => webhooks.deliveries(ctx, params.webhookId, query),
    } satisfies RouteHandlers<typeof listWebhookEventDeliveries>,
    delivery: {
      handle: ({ params }, ctx) => webhooks.delivery(ctx, params.webhookId, params.deliveryId),
    } satisfies RouteHandlers<typeof getWebhookEventDelivery>,
    redeliver: {
      handle: ({ params }, ctx) => webhooks.redeliver(ctx, params.webhookId, params.deliveryId),
    } satisfies RouteHandlers<typeof redeliverWebhookEvent>,
    test: { handle: ({ params }, ctx) => webhooks.test(ctx, params.webhookId) } satisfies RouteHandlers<typeof testWebhook>,
    audience: { handle: ({ body }, ctx) => webhooks.audience(ctx, body.id) } satisfies RouteHandlers<typeof checkEventAudience>,
    describe: { handle: ({ body }, ctx) => webhooks.describe(ctx, body.mutationId) } satisfies RouteHandlers<typeof describeMutationEvent>,
  };
}
