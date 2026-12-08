// Shared workspaces (8 Dec 2026, WS5; amends 36.8: a thread is private unless its owner shares it). The owner shares a
// thread with named colleagues. Each sees its questions (the owner's words, which the owner chose to share) and runs each
// answer again under their own access: nothing the owner read is copied to them, and what they may not see stays out.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { refusal } from '../planner/plan.contract.ts';

const CALLERS = ['gateway'] as const;
const threadParams = z.strictObject({ threadId: z.uuid() });

export const threadShareView = z.object({ id: z.uuid(), threadId: z.uuid(), granteeMembershipId: z.uuid(), createdBy: z.uuid(), createdAt: z.string() });
export type ThreadShareView = z.infer<typeof threadShareView>;

export const shareAskThread = defineContract({
  service: 'ask', name: 'shareAskThread', method: 'POST', path: '/v1/ask/threads/:threadId/shares', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: threadParams,
  body: z.strictObject({ membershipId: z.uuid() }), response: threadShareView, status: 201,
});

export const listAskThreadShares = defineContract({
  service: 'ask', name: 'listAskThreadShares', method: 'GET', path: '/v1/ask/threads/:threadId/shares', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: threadParams, response: z.object({ shares: z.array(threadShareView) }),
});

export const revokeAskThreadShare = defineContract({
  service: 'ask', name: 'revokeAskThreadShare', method: 'POST', path: '/v1/ask/thread-shares/:shareId/revoke', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ shareId: z.uuid() }), response: threadShareView,
});

export const sharedThreadView = z.object({ id: z.uuid(), title: z.string(), ownerMembershipId: z.uuid(), sharedAt: z.string(), lastActivityAt: z.string() });

export const listSharedAskThreads = defineContract({
  service: 'ask', name: 'listSharedAskThreads', method: 'GET', path: '/v1/ask/shared-threads', callers: CALLERS,
  context: 'organisation', idempotency: 'none', response: z.object({ threads: z.array(sharedThreadView) }),
});

/** The thread as shared: its questions and which turns hold an answer to run again. Never the owner's results or replies. */
export const readSharedAskThread = defineContract({
  service: 'ask', name: 'readSharedAskThread', method: 'GET', path: '/v1/ask/shared-threads/:threadId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: threadParams,
  response: z.object({
    thread: sharedThreadView,
    turns: z.array(z.object({ sequence: z.int(), question: recordValue(z.string()).nullable(), outcome: z.string(), answer: z.boolean(), createdAt: z.string() })),
  }),
});

/** One of its answers run again as the person reading it: their own result, under their own access now. */
export const runSharedAskTurn = defineContract({
  service: 'ask', name: 'runSharedAskTurn', method: 'POST', path: '/v1/ask/shared-threads/:threadId/turns/:sequence/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ threadId: z.uuid(), sequence: z.coerce.number().int().min(1) }), body: z.strictObject({}),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('answer'), queryId: z.uuid(), total: z.int() }),
    z.object({ outcome: z.literal('refusal'), refusal }),
  ]),
  timeoutMs: 270_000,
});
