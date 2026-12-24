// The published catalogue of webhook events (Developer Mode DM6, ENG-727; docs/siloDeveloperMode.doc.md 2.8).
//
// A webhook chooses events from this list. Each event is one of Silo's outbox messages that is safe to expose: it
// carries identifiers, names, outcomes and times, never a record's values; a subscriber reads more through the API,
// under its own permissions. Each entry says which bus message it comes from, which filters apply to it, and what
// decides who may see it: before every attempt notify asks the service that owns the event's subject whether the
// webhook's owner may see it at that moment, and withholds the delivery if not (D-37).
//
// v1 offers Actions' events (D-36). An entry is added, never repurposed: a changed payload is a new version.
//
// Every delivery's body is JSON: `id` (the event's id, also sent as Idempotency-Key and Silo-Event-Id), `type` (the
// event's name), then the event's own fields. The request carries Silo-Event (the name), Silo-Delivery (the delivery's
// id, the same on a redelivery), Silo-Timestamp (Unix seconds) and Silo-Signature, `v1=` and the hex HMAC-SHA256 of
// `${timestamp}.${body}` under the webhook's secret.

import { z } from 'zod';
import { EVENT_OUTCOMES } from '../actions/actionEvent.contract.ts';
import type { MutationStage } from '../actions/events.contract.ts';

const RISK = ['data', 'bulk', 'external', 'physical'] as const;

/** Every event a webhook may choose, in the order the catalogue lists them. */
export const WEBHOOK_EVENTS = [
  'action.executed', 'mutation.awaiting_approval', 'mutation.approved', 'mutation.rejected', 'mutation.expired', 'mutation.failed',
  'mutation.revert_requested',
] as const;
export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

/** The test event: sent only when asked, to check an endpoint receives and verifies deliveries. */
export const PING_EVENT = 'ping';

/** The change stages published as events, and each one's name. Other stages are not published. */
export const STAGE_EVENTS: Readonly<Partial<Record<MutationStage, WebhookEventName>>> = {
  awaiting_approval: 'mutation.awaiting_approval', approved: 'mutation.approved', rejected: 'mutation.rejected', expired: 'mutation.expired',
  failed: 'mutation.failed', revert_requested: 'mutation.revert_requested',
};
const STAGE_EVENT_NAMES = ['mutation.awaiting_approval', 'mutation.approved', 'mutation.rejected', 'mutation.expired', 'mutation.failed',
  'mutation.revert_requested'] as const;

/** The filters a webhook may set; an event is sent only if it passes every one that applies to it. */
export const FILTER_KEYS = ['actionTypeIds', 'objectTypeIds', 'riskClasses', 'outcomes', 'origins'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/** A change reaching a published stage: the same identifiers as an executed Action's event, and no values. */
export const mutationEventPayload = z.strictObject({
  type: z.enum(STAGE_EVENT_NAMES),
  mutationId: z.uuid(),
  /** For revert_requested, the receipt being undone; otherwise null. */
  receiptId: z.uuid().nullable(),
  actionType: z.strictObject({ id: z.uuid(), versionId: z.uuid(), version: z.int().min(1) }),
  objectTypeId: z.uuid(),
  riskClass: z.enum(RISK),
  origin: z.enum(['action', 'revert']),
  rowCount: z.int().min(0),
  occurredAt: z.string(),
});
export type MutationEventPayload = z.infer<typeof mutationEventPayload>;

/** The test event's body, after `id` and `type`. */
export const pingPayload = z.strictObject({
  type: z.literal(PING_EVENT),
  webhookId: z.uuid(),
  sentAt: z.string(),
});

/** What an event's subject is, so the right service is asked whether the owner may see it. */
export type EventSubject = 'mutation';

export interface CatalogueEntry {
  name: WebhookEventName;
  version: number;
  /** The area of Silo it comes from, as the Developer page names areas. */
  area: 'actions';
  label: string;
  description: string;
  /** The outbox message it is made from. */
  source: { topic: string; name: string; version: number; stage?: MutationStage };
  filters: readonly FilterKey[];
  subject: EventSubject;
}

const ACTION_FILTERS: readonly FilterKey[] = ['actionTypeIds', 'objectTypeIds', 'riskClasses', 'origins'];

export const EVENT_CATALOGUE: readonly CatalogueEntry[] = [
  {
    name: 'action.executed', version: 1, area: 'actions', label: 'An Action ran',
    description: 'A governed change finished running in the connected systems, an undo included: its outcome in each system and for each '
      + 'object, the fields written, and who proposed, approved and ran it. Read the receipt for what changed.',
    source: { topic: 'control.action', name: 'action_executed', version: 1 }, filters: [...ACTION_FILTERS, 'outcomes'], subject: 'mutation',
  },
  {
    name: 'mutation.awaiting_approval', version: 1, area: 'actions', label: 'A change is waiting for approval',
    description: 'A proposed change was previewed and now waits for the approvals its policy needs.',
    source: { topic: 'control.action', name: 'mutation_stage', version: 1, stage: 'awaiting_approval' }, filters: ACTION_FILTERS, subject: 'mutation',
  },
  {
    name: 'mutation.approved', version: 1, area: 'actions', label: 'A change was approved',
    description: 'A change received every approval it needed and may now run.',
    source: { topic: 'control.action', name: 'mutation_stage', version: 1, stage: 'approved' }, filters: ACTION_FILTERS, subject: 'mutation',
  },
  {
    name: 'mutation.rejected', version: 1, area: 'actions', label: 'A change was rejected',
    description: 'An approver rejected a change; it will not run.',
    source: { topic: 'control.action', name: 'mutation_stage', version: 1, stage: 'rejected' }, filters: ACTION_FILTERS, subject: 'mutation',
  },
  {
    name: 'mutation.expired', version: 1, area: 'actions', label: 'A change expired',
    description: 'A change was not approved, or its canary not confirmed, in time; it will not run.',
    source: { topic: 'control.action', name: 'mutation_stage', version: 1, stage: 'expired' }, filters: ACTION_FILTERS, subject: 'mutation',
  },
  {
    name: 'mutation.failed', version: 1, area: 'actions', label: 'A change failed',
    description: 'A change could not be applied to any of the systems it targets.',
    source: { topic: 'control.action', name: 'mutation_stage', version: 1, stage: 'failed' }, filters: ACTION_FILTERS, subject: 'mutation',
  },
  {
    name: 'mutation.revert_requested', version: 1, area: 'actions', label: 'An undo was asked for',
    description: 'Someone asked to undo a change that ran; the undo is itself a change, and its own events follow.',
    source: { topic: 'control.action', name: 'mutation_stage', version: 1, stage: 'revert_requested' }, filters: ACTION_FILTERS, subject: 'mutation',
  },
];

export function catalogueEntry(name: string): CatalogueEntry | undefined {
  return EVENT_CATALOGUE.find((e) => e.name === name);
}

/** Which events a webhook receives beyond their names: every listed condition that applies to the event must hold. */
export const webhookFilter = z.strictObject({
  actionTypeIds: z.array(z.uuid()).min(1).max(100).optional(),
  objectTypeIds: z.array(z.uuid()).min(1).max(100).optional(),
  riskClasses: z.array(z.enum(RISK)).min(1).optional(),
  /** Applies to action.executed only: the other events have no outcome yet. */
  outcomes: z.array(z.enum(EVENT_OUTCOMES)).min(1).optional(),
  origins: z.array(z.enum(['action', 'revert'])).min(1).optional(),
});
export type WebhookFilter = z.infer<typeof webhookFilter>;

/** The facts of an event its filters are checked against. */
export interface FilterFacts {
  actionTypeId: string;
  objectTypeId: string;
  riskClass: (typeof RISK)[number];
  origin: 'action' | 'revert';
  /** Only an executed Action has one. */
  outcome: (typeof EVENT_OUTCOMES)[number] | null;
}

/** Whether an event passes a webhook's filter. A filter that does not apply to the event (outcomes on a stage) is passed. */
export function passes(filter: WebhookFilter, facts: FilterFacts): boolean {
  return (filter.actionTypeIds === undefined || filter.actionTypeIds.includes(facts.actionTypeId))
    && (filter.objectTypeIds === undefined || filter.objectTypeIds.includes(facts.objectTypeId))
    && (filter.riskClasses === undefined || filter.riskClasses.includes(facts.riskClass))
    && (filter.outcomes === undefined || facts.outcome === null || filter.outcomes.includes(facts.outcome))
    && (filter.origins === undefined || filter.origins.includes(facts.origin));
}

/** The catalogue as the API publishes it. */
export const catalogueEventView = z.object({
  name: z.enum(WEBHOOK_EVENTS),
  version: z.int().min(1),
  area: z.literal('actions'),
  label: z.string(),
  description: z.string(),
  filters: z.array(z.enum(FILTER_KEYS)),
});
export type CatalogueEventView = z.infer<typeof catalogueEventView>;

export const catalogueView = (): CatalogueEventView[] => EVENT_CATALOGUE.map((e) => ({
  name: e.name, version: e.version, area: e.area, label: e.label, description: e.description, filters: [...e.filters],
}));
