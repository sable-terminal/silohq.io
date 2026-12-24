// Webhooks (Developer Mode DM6, ENG-727; contracts/actions/webhook.contract.ts): the outbound Action event
// subscriptions of spec 48.3, generalised to the published event catalogue, owned by a person or a service account.
//
// Who may (D-38): anyone with developer.use or action.define makes their own; making one for a service account needs
// service_principal.manage and a live API client or automation. A webhook's maker manages it; those with
// service_principal.manage manage a service account's; developer.manage (organisation-wide) and action.define manage
// everyone's. Anyone else is told only that there is no such webhook.
//
// What its owner may see (D-37): before each attempt notify asks audience() as the owner. The owner must be active (or
// the service account live), hold mutation.propose (what the API's read of a change needs), and see the change's object
// type and every connection it touches, markings and grants included. Otherwise the delivery is withheld.
//
// Making one and rotating its secret ask the credential service for a new signing secret, shown once and kept only
// there; the webhook keeps the reference. The old secret is retired at once.

import {
  catalogueView, webhookFilter, type WebhookEventName, type WebhookFilter,
} from '../../contracts/notify/eventCatalogue.contract.ts';
import type { ActionEventFilter, SubscriptionView } from '../../contracts/actions/actionEvent.contract.ts';
import type { AttemptView, DeliveryView, WebhookView } from '../../contracts/actions/webhook.contract.ts';
import { createActionEventSecret, retireActionEventSecret } from '../../contracts/credential/actionEventSecret.contract.ts';
import { sendWebhookPing } from '../../contracts/notify/webhookPing.contract.ts';
import { authorise, resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { inTransaction, type Queryable, type RequestContext } from '../../infra/postgres.infra.ts';
import type { ActionEventAttempt } from '../../models/action/actionEventAttempt.model.ts';
import type { ActionEventDelivery } from '../../models/action/actionEventDelivery.model.ts';
import type { ActionEventSubscription } from '../../models/action/actionEventSubscription.model.ts';
import {
  actionEventAttemptRepo, actionEventDeliveryRepo, actionEventSubscriptionRepo, actionTypeVersionRepo, mutationRepo,
} from '../../repos/action/index.repo.ts';
import { servicePrincipalRepo } from '../../repos/iam/index.repo.ts';
import { AppError, fromDatabaseError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { callOptions, memberOf, type Context, type WriteBackDeps } from './deps.service.ts';
import { recordActionEvent } from './events.service.ts';

/** The kinds of service account that may own a webhook: those that act through the API. */
const OWNING_KINDS = new Set(['api_client', 'automation']);

const notFound = () => new AppError('not_found', 'no such webhook', { code: 'webhook.not_found' });

/** The view the deprecated Action event subscription routes answer with (spec 48.3). */
export const subscriptionViewOf = (s: ActionEventSubscription): SubscriptionView => ({
  id: s.id, endpointUrl: s.endpointUrl, filter: s.filter as ActionEventFilter, status: s.status as SubscriptionView['status'],
  statusChangedAt: s.statusChangedAt, createdBy: s.createdBy, createdAt: s.createdAt, version: s.version,
});

export const deliveryViewOf = (d: ActionEventDelivery): DeliveryView => ({
  id: d.id, webhookId: d.subscriptionId, eventId: d.eventId, eventName: d.eventName, test: d.test, status: d.status, attempts: d.attempts,
  lastStatus: d.lastStatus, lastError: d.lastError, nextAttemptAt: d.status === 'pending' ? d.nextAttemptAt : null, deliveredAt: d.deliveredAt,
  deadLetteredAt: d.deadLetteredAt, withheldAt: d.withheldAt, mutationId: d.mutationId, receiptId: d.receiptId, createdAt: d.createdAt,
});

export const attemptViewOf = (a: ActionEventAttempt): AttemptView => ({
  attempt: a.attempt, outcome: a.outcome, statusCode: a.statusCode, error: a.error, durationMs: a.durationMs, attemptedAt: a.attemptedAt,
});

interface Caller {
  organisationId: string;
  membershipId: string;
}

export function createWebhooks(deps: WriteBackDeps) {
  const control = deps.databases.pool('control');

  const allowed = async (ctx: Context, permission: string, organisationWide = false): Promise<boolean> =>
    (await deps.services.call(authorise, { body: { permission, ...(organisationWide ? { organisationWide: true as const } : {}) } },
      callOptions(ctx))).decision === 'allow';

  /** Whether the caller manages everyone's webhooks. */
  const managesAll = async (ctx: Context): Promise<boolean> => await allowed(ctx, 'developer.manage', true) || await allowed(ctx, 'action.define');

  /** Whether the caller may manage this webhook: its maker, a service account's manager, or someone who manages all. */
  async function mayManage(ctx: Context, who: Caller, s: ActionEventSubscription): Promise<boolean> {
    if (s.createdBy === who.membershipId) return true;
    if (s.ownerServicePrincipalId !== null && await allowed(ctx, 'service_principal.manage')) return true;
    return managesAll(ctx);
  }

  async function viewsOf(db: Queryable, rows: readonly ActionEventSubscription[], manage: (s: ActionEventSubscription) => boolean): Promise<WebhookView[]> {
    const last = await actionEventSubscriptionRepo.lastDeliveries(db, rows.map((r) => r.id));
    return rows.map((s) => ({
      id: s.id, name: s.name, endpointUrl: s.endpointUrl, events: s.events as WebhookEventName[], filter: s.filter as WebhookFilter,
      status: s.status as WebhookView['status'], statusChangedAt: s.statusChangedAt,
      owner: s.ownerServicePrincipalId === null
        ? { kind: 'person' as const, membershipId: s.createdBy }
        : { kind: 'service_account' as const, servicePrincipalId: s.ownerServicePrincipalId },
      createdBy: s.createdBy, createdAt: s.createdAt, version: s.version,
      lastDelivery: (() => {
        const d = last.get(s.id);
        return d === undefined ? null : { status: d.status as DeliveryView['status'], at: d.at, lastStatus: d.lastStatus };
      })(),
      mayManage: manage(s),
    }));
  }

  /** A webhook the caller may manage, or not found: nobody else learns it exists. */
  async function managed(ctx: Context, what: string, webhookId: string): Promise<{ who: Caller; row: ActionEventSubscription }> {
    const who = memberOf(ctx, what);
    const row = await inTransaction(control, ctx.request, (db) => actionEventSubscriptionRepo.findById(db, webhookId), { readOnly: true });
    if (row === undefined || row.status === 'deleted' || !await mayManage(ctx, who, row)) throw notFound();
    return { who, row };
  }

  const viewOne = (ctx: Context, row: ActionEventSubscription): Promise<WebhookView> =>
    inTransaction(control, ctx.request, async (db) => (await viewsOf(db, [row], () => true))[0]!, { readOnly: true });

  const event = (ctx: Context, organisationId: string, id: string) => ({
    organisationId, correlationId: ctx.correlationId, request: ctx.request, service: 'actions' as const,
    resource: { type: 'action_event_subscription' as const, id },
  });

  const stale = () => new AppError('conflict', 'the webhook changed; read it again', { code: 'webhook.stale' });

  /** Shreds a secret no webhook uses now. Best effort: a secret left behind signs nothing, as no webhook names it. */
  async function retire(ctx: Context, credentialId: string): Promise<void> {
    try {
      await deps.services.call(retireActionEventSecret, { params: { credentialId } }, callOptions(ctx));
    } catch (error) {
      deps.logger.failure('a webhook\'s old secret was not shredded; no webhook uses it', error, { event: 'actions.webhook_secret_not_retired' });
    }
  }

  /**
   * A webhook's address meets what any webhook's must (ENG-736): HTTPS (its schema and the table's check), and somewhere
   * the egress would send, checked when it is set as each delivery checks again as it connects.
   */
  async function checkDestination(endpointUrl: string): Promise<void> {
    const refused = await deps.destination?.(new URL(endpointUrl));
    if (refused === undefined) return;
    throw new AppError('validation', refused.reason === 'no_internet'
      ? `this Silo is installed without internet access, so a webhook cannot send to ${refused.host}`
      : `a webhook sends only to a public address on the internet, and ${refused.host} is a private, loopback or link-local one`, {
      code: 'webhook.destination_not_allowed', details: { host: refused.host, reason: refused.reason },
    });
  }

  /** Making a webhook, or pointing one somewhere else, needs the Developer role or action.define, or managing everyone's. */
  async function mayDirect(ctx: Context): Promise<boolean> {
    return await allowed(ctx, 'developer.use') || await allowed(ctx, 'action.define') || await allowed(ctx, 'developer.manage', true);
  }

  async function create(ctx: Context, input: {
    name: string; endpointUrl: string; events: readonly WebhookEventName[]; filter: WebhookFilter; ownerServicePrincipalId?: string | undefined;
  }): Promise<{ row: ActionEventSubscription; secret: string }> {
    const { organisationId, membershipId } = memberOf(ctx, 'making a webhook');
    if (!await allowed(ctx, 'developer.use') && !await allowed(ctx, 'action.define')) {
      throw new AppError('forbidden', 'making a webhook needs the Developer role, or action.define', {
        code: 'webhook.not_permitted', details: { permission: 'developer.use' },
      });
    }
    const owner = input.ownerServicePrincipalId;
    if (owner !== undefined) {
      if (!await allowed(ctx, 'service_principal.manage')) {
        throw new AppError('forbidden', 'a webhook for a service account needs service_principal.manage', {
          code: 'webhook.owner_not_permitted', details: { permission: 'service_principal.manage' },
        });
      }
      const principal = await inTransaction(control, ctx.request, (db) => servicePrincipalRepo.findById(db, owner), { readOnly: true });
      if (principal === undefined || !OWNING_KINDS.has(principal.kind) || principal.revokedAt !== null
        || (principal.expiresAt !== null && Date.parse(principal.expiresAt) <= Date.now())) {
        throw new AppError('validation', 'a webhook may be owned by a live API client or automation', { code: 'webhook.owner_invalid' });
      }
    }
    await checkDestination(input.endpointUrl);
    const secret = await deps.services.call(createActionEventSecret, { body: {} }, callOptions(ctx));
    const id = uuidv7();
    try {
      await inTransaction(control, ctx.request, async (db) => {
        await actionEventSubscriptionRepo.insert(db, {
          id, organisationId, name: input.name, endpointUrl: input.endpointUrl, secretRef: secret.credentialId, events: [...input.events],
          filter: input.filter as never, ownerServicePrincipalId: owner ?? null, createdBy: membershipId,
        });
        await recordActionEvent(db, {
          ...event(ctx, organisationId, id), event: 'action_event_subscription_created',
          detail: { host: new URL(input.endpointUrl).host, events: input.events.join(',').slice(0, 200), service_account: owner ?? null },
        });
      });
    } catch (error) {
      if (fromDatabaseError(error).details['sqlstate'] === '23514') {
        throw new AppError('validation', 'a webhook endpoint is HTTPS', { code: 'action_event.endpoint_not_https' });
      }
      throw error;
    }
    const row = (await inTransaction(control, ctx.request, (db) => actionEventSubscriptionRepo.findById(db, id), { readOnly: true }))!;
    return { row, secret: secret.secret };
  }

  async function setStatusOf(ctx: Context, row: ActionEventSubscription, organisationId: string, input: { status: 'active' | 'paused'; version: number }) {
    return inTransaction(control, ctx.request, async (db) => {
      const found = await actionEventSubscriptionRepo.findById(db, row.id);
      if (found === undefined || found.status === 'deleted') throw notFound();
      if (found.version !== input.version) throw stale();
      if (found.status === input.status) return found;
      const updated = await actionEventSubscriptionRepo.update(db, row.id, {
        status: input.status, statusChangedAt: new Date().toISOString(), version: found.version + 1,
      });
      await recordActionEvent(db, {
        ...event(ctx, organisationId, row.id),
        event: input.status === 'paused' ? 'action_event_subscription_paused' : 'action_event_subscription_resumed',
        detail: { from: found.status },
      });
      return updated!;
    });
  }

  return {
    events: () => ({ events: catalogueView() }),

    async create(ctx: Context, input: Parameters<typeof create>[1]): Promise<{ webhook: WebhookView; secret: string }> {
      const { row, secret } = await create(ctx, input);
      return { webhook: await viewOne(ctx, row), secret };
    },

    /** The webhook made by a keyed request, for its replay: the secret is not shown again. */
    async replay(ctx: Context, id: string): Promise<WebhookView> {
      const row = await inTransaction(control, ctx.request, (db) => actionEventSubscriptionRepo.findById(db, id), { readOnly: true });
      if (row === undefined) throw notFound();
      return viewOne(ctx, row);
    },

    async list(ctx: Context, input: { every: boolean; limit: number }): Promise<WebhookView[]> {
      const who = memberOf(ctx, 'listing webhooks');
      if (input.every && !await managesAll(ctx)) {
        throw new AppError('forbidden', 'everyone\'s webhooks are for those who manage Developer Mode, or hold action.define', {
          code: 'webhook.not_permitted', details: { permission: 'developer.manage' },
        });
      }
      return inTransaction(control, ctx.request, async (db) => {
        const rows = await actionEventSubscriptionRepo.list(db, input.limit, input.every ? undefined : who.membershipId);
        return viewsOf(db, rows, () => true);
      }, { readOnly: true });
    },

    async get(ctx: Context, webhookId: string): Promise<WebhookView> {
      const { row } = await managed(ctx, 'reading a webhook', webhookId);
      return viewOne(ctx, row);
    },

    async update(ctx: Context, webhookId: string, input: {
      version: number; name?: string | undefined; endpointUrl?: string | undefined; events?: readonly WebhookEventName[] | undefined;
      filter?: WebhookFilter | undefined;
    }): Promise<WebhookView> {
      const { who, row } = await managed(ctx, 'changing a webhook', webhookId);
      // A new address meets every check a new webhook's does (ENG-736, D-38).
      const redirected = input.endpointUrl !== undefined && input.endpointUrl !== row.endpointUrl;
      if (redirected) {
        if (!await mayDirect(ctx)) {
          throw new AppError('forbidden', 'pointing a webhook somewhere else needs the Developer role, or action.define', {
            code: 'webhook.not_permitted', details: { permission: 'developer.use' },
          });
        }
        await checkDestination(input.endpointUrl!);
      }
      const updated = await inTransaction(control, ctx.request, async (db) => {
        const found = (await actionEventSubscriptionRepo.findById(db, row.id))!;
        if (found.version !== input.version) throw stale();
        const changed = [
          ...(input.name !== undefined && input.name !== found.name ? ['name'] : []),
          ...(input.endpointUrl !== undefined && input.endpointUrl !== found.endpointUrl ? ['endpoint'] : []),
          ...(input.events !== undefined ? ['events'] : []),
          ...(input.filter !== undefined ? ['filter'] : []),
        ];
        const next = await actionEventSubscriptionRepo.update(db, row.id, {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.endpointUrl !== undefined ? { endpointUrl: input.endpointUrl } : {}),
          ...(input.events !== undefined ? { events: [...input.events] } : {}),
          ...(input.filter !== undefined ? { filter: webhookFilter.parse(input.filter) as never } : {}),
          version: found.version + 1,
        });
        await recordActionEvent(db, {
          ...event(ctx, who.organisationId, row.id), event: 'action_event_subscription_changed',
          detail: {
            changed: changed.join(','),
            ...(input.endpointUrl !== undefined && input.endpointUrl !== found.endpointUrl
              ? { host: new URL(input.endpointUrl).host, previous_host: new URL(found.endpointUrl).host } : {}),
          },
        });
        return next!;
      });
      return viewOne(ctx, updated);
    },

    async setStatus(ctx: Context, webhookId: string, input: { status: 'active' | 'paused'; version: number }): Promise<WebhookView> {
      const { who, row } = await managed(ctx, 'pausing or resuming a webhook', webhookId);
      return viewOne(ctx, await setStatusOf(ctx, row, who.organisationId, input));
    },

    async remove(ctx: Context, webhookId: string): Promise<{ id: string; deletedAt: string }> {
      const { who, row } = await managed(ctx, 'deleting a webhook', webhookId);
      const at = new Date().toISOString();
      await inTransaction(control, ctx.request, async (db) => {
        const found = (await actionEventSubscriptionRepo.findById(db, row.id))!;
        await actionEventSubscriptionRepo.update(db, row.id, { status: 'deleted', statusChangedAt: at, version: found.version + 1 });
        await recordActionEvent(db, { ...event(ctx, who.organisationId, row.id), event: 'action_event_subscription_deleted', detail: { from: found.status } });
      });
      await retire(ctx, row.secretRef);
      return { id: row.id, deletedAt: at };
    },

    async rotateSecret(ctx: Context, webhookId: string, version: number): Promise<{ webhook: WebhookView; secret: string }> {
      const { who, row } = await managed(ctx, 'rotating a webhook\'s secret', webhookId);
      if (row.version !== version) throw stale();
      const secret = await deps.services.call(createActionEventSecret, { body: {} }, callOptions(ctx));
      const updated = await inTransaction(control, ctx.request, async (db) => {
        const found = (await actionEventSubscriptionRepo.findById(db, row.id))!;
        if (found.version !== version) throw stale();
        const next = await actionEventSubscriptionRepo.update(db, row.id, { secretRef: secret.credentialId, version: found.version + 1 });
        await recordActionEvent(db, { ...event(ctx, who.organisationId, row.id), event: 'action_event_secret_rotated' });
        return next!;
      });
      await retire(ctx, row.secretRef);
      return { webhook: await viewOne(ctx, updated), secret: secret.secret };
    },

    async deliveries(ctx: Context, webhookId: string, input: {
      status?: DeliveryView['status'] | undefined; event?: string | undefined; beforeCreatedAt?: string | undefined; beforeId?: string | undefined;
      limit: number;
    }): Promise<{ deliveries: DeliveryView[]; next: { beforeCreatedAt: string; beforeId: string } | null }> {
      const { row } = await managed(ctx, 'reading a webhook\'s deliveries', webhookId);
      const rows = await inTransaction(control, ctx.request, (db) => actionEventDeliveryRepo.page(db, {
        subscriptionId: row.id, status: input.status, event: input.event, limit: input.limit,
        before: input.beforeCreatedAt !== undefined && input.beforeId !== undefined ? { createdAt: input.beforeCreatedAt, id: input.beforeId } : undefined,
      }), { readOnly: true });
      const page = rows.slice(0, input.limit);
      const last = page.at(-1);
      return {
        deliveries: page.map(deliveryViewOf),
        next: rows.length > input.limit && last !== undefined ? { beforeCreatedAt: last.createdAt, beforeId: last.id } : null,
      };
    },

    async delivery(ctx: Context, webhookId: string, deliveryId: string): Promise<{ delivery: DeliveryView; payload: Record<string, unknown>; attempts: AttemptView[] }> {
      const { row } = await managed(ctx, 'reading a webhook delivery', webhookId);
      return inTransaction(control, ctx.request, async (db) => {
        const d = await actionEventDeliveryRepo.findById(db, deliveryId);
        if (d === undefined || d.subscriptionId !== row.id) throw new AppError('not_found', 'no such delivery', { code: 'webhook.delivery_not_found' });
        return { delivery: deliveryViewOf(d), payload: d.payload as Record<string, unknown>, attempts: (await actionEventAttemptRepo.listByDelivery(db, d.id)).map(attemptViewOf) };
      }, { readOnly: true });
    },

    async redeliver(ctx: Context, webhookId: string, deliveryId: string): Promise<DeliveryView> {
      const { who, row } = await managed(ctx, 'sending a delivery again', webhookId);
      if (row.status !== 'active') {
        throw new AppError('conflict', 'resume the webhook first: a paused or stopped webhook sends nothing', { code: 'webhook.not_active' });
      }
      return inTransaction(control, ctx.request, async (db) => {
        const d = await actionEventDeliveryRepo.findById(db, deliveryId);
        if (d === undefined || d.subscriptionId !== row.id) throw new AppError('not_found', 'no such delivery', { code: 'webhook.delivery_not_found' });
        if (d.test) throw new AppError('conflict', 'a test ping is not sent again: send a new one', { code: 'webhook.test_not_redelivered' });
        if (d.status === 'pending') return deliveryViewOf(d);
        const updated = await actionEventDeliveryRepo.redeliver(db, d.id, new Date().toISOString());
        await recordActionEvent(db, {
          ...event(ctx, who.organisationId, row.id), event: 'action_event_redelivered',
          detail: { delivery_id: d.id, event: d.eventName, from: d.status },
        });
        return deliveryViewOf(updated ?? d);
      });
    },

    async test(ctx: Context, webhookId: string): Promise<{ delivery: DeliveryView; attempt: AttemptView }> {
      const { who, row } = await managed(ctx, 'testing a webhook', webhookId);
      const out = await deps.services.call(sendWebhookPing, { body: { webhookId: row.id } }, callOptions(ctx));
      await inTransaction(control, ctx.request, (db) => recordActionEvent(db, {
        ...event(ctx, who.organisationId, row.id), event: 'action_event_test_sent',
        detail: { outcome: out.attempt.outcome, status: out.attempt.statusCode, error: out.attempt.error },
      }));
      return out;
    },

    // ------------------------------------------------------------------------- for notify

    /**
     * Whether the request's owner may see a change now (D-37), and if not, a code for why. A person is not present, so
     * they are decided as their access is now, without a session; a service account needs none.
     */
    async audience(ctx: Context, mutationId: string): Promise<{ visible: boolean; reason: string | null }> {
      const { organisationId, membershipId, servicePrincipalId } = ctx.request;
      if (organisationId === undefined || (membershipId === undefined && servicePrincipalId === undefined)) {
        return { visible: false, reason: 'webhook.owner_unknown' };
      }
      const absent = membershipId !== undefined ? { asMembershipId: membershipId } : {};
      const request: RequestContext = membershipId !== undefined ? { organisationId } : { organisationId, servicePrincipalId: servicePrincipalId! };
      const asked = { request, correlationId: ctx.correlationId };
      const decision = await deps.services.call(authorise, { body: { permission: 'mutation.propose', ...absent } }, asked);
      if (decision.decision !== 'allow') {
        const inactive = decision.reason === 'membership_inactive' || decision.reason === 'principal_inactive';
        return { visible: false, reason: inactive ? 'webhook.owner_inactive' : 'webhook.owner_not_permitted' };
      }
      const mutation = await inTransaction(control, { organisationId }, (db) => mutationRepo.findById(db, mutationId), { readOnly: true });
      if (mutation === undefined) return { visible: false, reason: 'webhook.subject_not_found' };
      const connections = (mutation.manifest as { connections?: string[] }).connections ?? [];
      const access = await deps.services.call(resolveAccess, {
        body: { connections, objectTypes: [mutation.objectTypeId], ...absent },
      }, asked);
      if (access.decision !== 'allow') return { visible: false, reason: 'webhook.owner_not_permitted' };
      if (!access.objectTypes.some((o) => o.id === mutation.objectTypeId && o.visible)) return { visible: false, reason: 'webhook.object_type_hidden' };
      const reach = new Map(access.connections.map((c) => [c.id, c.access]));
      if (connections.some((c) => (reach.get(c) ?? 'none') === 'none')) return { visible: false, reason: 'webhook.connection_hidden' };
      return { visible: true, reason: null };
    },

    /** A change's identifiers for its stage events. */
    async describe(ctx: Context, mutationId: string) {
      return inTransaction(control, ctx.request, async (db) => {
        const mutation = await mutationRepo.findById(db, mutationId);
        if (mutation === undefined) throw new AppError('not_found', 'no such mutation', { code: 'mutation.not_found' });
        const version = (await actionTypeVersionRepo.findById(db, mutation.actionTypeVersionId))!;
        return {
          actionType: { id: version.actionTypeId, versionId: version.id, version: version.version }, objectTypeId: mutation.objectTypeId,
          riskClass: mutation.riskClass, origin: mutation.origin === 'revert' ? 'revert' as const : 'action' as const,
        };
      }, { readOnly: true });
    },

    // ------------------------------------------------------------------------- the deprecated Action event subscription routes

    async createSubscription(ctx: Context, input: { endpointUrl: string; filter: ActionEventFilter }): Promise<{ subscription: SubscriptionView; secret: string }> {
      const { row, secret } = await create(ctx, { name: 'Action events', endpointUrl: input.endpointUrl, events: ['action.executed'], filter: input.filter });
      return { subscription: subscriptionViewOf(row), secret };
    },

    async listSubscriptions(ctx: Context, limit: number): Promise<SubscriptionView[]> {
      memberOf(ctx, 'listing Action event subscriptions');
      const rows = await inTransaction(control, ctx.request, (db) => actionEventSubscriptionRepo.list(db, limit), { readOnly: true });
      return rows.map(subscriptionViewOf);
    },

    async setSubscriptionStatus(ctx: Context, subscriptionId: string, input: { status: 'active' | 'paused'; version: number }): Promise<SubscriptionView> {
      const { organisationId } = memberOf(ctx, 'pausing or resuming an Action event subscription');
      const row = await inTransaction(control, ctx.request, (db) => actionEventSubscriptionRepo.findById(db, subscriptionId), { readOnly: true });
      if (row === undefined || row.status === 'deleted') {
        throw new AppError('not_found', 'no such Action event subscription', { code: 'action_event.subscription_not_found' });
      }
      return subscriptionViewOf(await setStatusOf(ctx, row, organisationId, input));
    },
  };
}

export type Webhooks = ReturnType<typeof createWebhooks>;
