// connector-builder, several systems at once (D428; Tommy, 10 Dec 2026: "type in a list of apps silo will then build
// everything on a background job then alert you when its done. and ask you for your api keys client stuff for oauth and it
// goes and finds its own documentation").
//
// A person types the systems' names. For each, Silo finds what the name means (the catalogue first, then the system's
// own documentation on its maker's site), asks which one where a name means more than one, writes its connector, and
// waits for what only the person can give: settings, keys, a sign-in app, a sign-in. Each is tested as its keys arrive
// and, where the list says so, confirmed and activated. Where Silo has nothing to go on and the system's site does not
// answer, the person is told to raise a ticket. Names and addresses only: never a record, never a secret.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;

/** Most systems on one list. */
export const MAX_BATCH = 50;

export const BATCH_ITEM_STATUSES = [
  'finding', 'choosing', 'documentation', 'writing', 'waiting', 'testing', 'review', 'connected', 'failed', 'removed',
] as const;
export type BatchItemStatus = (typeof BATCH_ITEM_STATUSES)[number];

/** A system a name could mean, as Silo found it: a connector already in the catalogue, or documentation to write one from. */
export const batchOption = z.object({
  system: z.string().max(200),
  maker: z.string().max(200).nullable(),
  website: z.string().max(500).nullable(),
  documentation: z.string().max(2000).nullable(),
  /**
   * Documentation found off the maker's own site (another domain than the website named for it): never read by Silo
   * alone; offered to the person, who reads it if it is the maker's (a public body's service on its own domain, say).
   */
  suggested: z.string().max(2000).nullable().optional(),
  /** A connector in the catalogue that is this system. */
  connectorId: z.uuid().nullable(),
  /** What tells it apart from the others, in a few words. */
  about: z.string().max(300).nullable(),
});
export type BatchOption = z.infer<typeof batchOption>;

export const batchItemView = z.object({
  id: z.uuid(),
  position: z.int(),
  /** The name as the person typed it. */
  asked: z.string(),
  status: z.enum(BATCH_ITEM_STATUSES),
  systemName: z.string().nullable(),
  maker: z.string().nullable(),
  website: z.string().nullable(),
  documentationUrl: z.string().nullable(),
  options: z.array(batchOption),
  /** Where no documentation was found: whether the system's site answered at all (when it did not, raise a ticket). */
  reachable: z.boolean().nullable(),
  /** What it is doing, or did last, in words. */
  progress: z.string().nullable(),
  connectorId: z.uuid().nullable(),
  connectionId: z.uuid().nullable(),
  ticketId: z.uuid().nullable(),
  failure: z.object({ code: z.string(), message: z.string() }).nullable(),
  updatedAt: z.string(),
});
export type BatchItemView = z.infer<typeof batchItemView>;

export const batchView = z.object({
  id: z.uuid(),
  owningScopeId: z.uuid(),
  /** Whether connections that pass their tests are confirmed and activated without asking again. */
  finish: z.boolean(),
  createdAt: z.string(),
  /** Silo is still working on some of it. */
  working: z.boolean(),
  items: z.array(batchItemView),
});
export type BatchView = z.infer<typeof batchView>;

const batchId = z.strictObject({ batchId: z.uuid() });

/** Starts a list: the names, the team that will own the connections, and whether tested ones are finished. */
export const startConnectorBatch = defineContract({
  service: 'connector-builder', name: 'startConnectorBatch', method: 'POST', path: '/v1/connector-batches', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    names: z.array(z.string().trim().min(1).max(200)).min(1).max(MAX_BATCH),
    owningScopeId: z.uuid(),
    finish: z.boolean().default(true),
  }),
  response: batchView,
  status: 202,
  maxBodyBytes: 16_384,
});

/** The member's own lists, newest first, each in counts. */
export const listConnectorBatches = defineContract({
  service: 'connector-builder', name: 'listConnectorBatches', method: 'GET', path: '/v1/connector-batches', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(50).default(10) }),
  response: z.object({
    batches: z.array(z.object({
      id: z.uuid(), createdAt: z.string(), working: z.boolean(),
      /** Systems on it (less those taken off), connected, and waiting on the person (a choice, documentation, keys, a confirmation, a failure). */
      total: z.int(), connected: z.int(), waitingOnYou: z.int(),
    })),
  }),
});

export const getConnectorBatch = defineContract({
  service: 'connector-builder', name: 'getConnectorBatch', method: 'GET', path: '/v1/connector-batches/:batchId', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: batchId,
  response: batchView,
});

/**
 * What the person does for one system on the list: chooses which system its name means; gives its documentation's
 * address, or its API description file; tests it once its keys are in; tries a step again that failed; notes the ticket raised for it; or takes it off.
 */
export const changeConnectorBatchItem = defineContract({
  service: 'connector-builder', name: 'changeConnectorBatchItem', method: 'POST', path: '/v1/connector-batches/:batchId/items/:itemId/changes',
  callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  params: z.strictObject({ batchId: z.uuid(), itemId: z.uuid() }),
  body: z.discriminatedUnion('change', [
    z.strictObject({ change: z.literal('choose'), option: z.int().min(0).max(9) }),
    z.strictObject({ change: z.literal('documentation'), url: z.url({ protocol: /^https?$/ }).max(2_000) }),
    /** 10 Dec 2026: the system's API description file (OpenAPI or Swagger, or a WSDL), given by the person where Silo could not read its documentation. */
    z.strictObject({ change: z.literal('description'), text: z.string().min(1).max(2 * 1024 * 1024) }),
    z.strictObject({ change: z.literal('test') }),
    z.strictObject({ change: z.literal('retry') }),
    z.strictObject({ change: z.literal('ticket'), ticketId: z.uuid() }),
    z.strictObject({ change: z.literal('remove') }),
  ]),
  response: batchView,
  maxBodyBytes: 2 * 1024 * 1024 + 4_096,
});

/** Tests every system on the list that is waiting and has what it needs (or the ones named). */
export const testConnectorBatch = defineContract({
  service: 'connector-builder', name: 'testConnectorBatch', method: 'POST', path: '/v1/connector-batches/:batchId/tests', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  params: batchId,
  body: z.strictObject({ itemIds: z.array(z.uuid()).min(1).max(MAX_BATCH) }),
  response: batchView,
  status: 202,
  maxBodyBytes: 4_096,
});
