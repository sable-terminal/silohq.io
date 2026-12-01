// D396, checks of Ask (Foundry's AIP Evals, for a person's own questions): an answer kept as a check names its turn (the
// question, sealed there) and the plan it compiled to. A run compiles each question again as the person, the plan only,
// nothing read from any system, each charged as a question; compile compares the new plan with the kept one, the values
// bound to each in their places, and says which parts differ, by name. A change of model or ontology that changes what a
// question means is seen before an answer is trusted. A check whose question was purged is gone. Only its owner sees it.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;

/** At most this many checks a person keeps: a run compiles each. */
export const MAX_ASK_CHECKS = 50;

export const askCheckView = z.object({
  id: z.uuid(), threadId: z.uuid(), sequence: z.int(), manifestId: z.uuid(),
  /** The question, opened for its owner; null once purged (the check is gone). */
  question: z.string().nullable(),
  createdAt: z.string(),
});

/** A run not finished this long after it started was stopped (the service restarted under it): it is said to have stopped. */
export const CHECK_RUN_STALE_MS = 60 * 60_000;

export const askCheckRunView = z.object({
  id: z.uuid(), total: z.int(), same: z.int(), tokensCharged: z.int(), startedAt: z.string(),
  /**
   * running: its questions are being compiled (each result appears as it is checked); finished; stopped: it did not
   * finish (the service restarted under it), and what was checked stands.
   */
  state: z.enum(['running', 'finished', 'stopped']), finishedAt: z.string().nullable(),
  results: z.array(z.object({
    checkId: z.uuid(),
    /** same: the question compiles to the plan it had; different: to another (or a clarification); refused: compile refused it; gone: purged. */
    outcome: z.enum(['same', 'different', 'refused', 'gone']),
    /** The plan it compiles to now, where it compiled. */
    planId: z.uuid().nullable(),
    /** The plan parts that differ, by name (nodes, select, aggregate, sort, hops, extract and the like). */
    differences: z.array(z.string()),
    reason: z.string().nullable(),
  })),
});

export const keepAskCheck = defineContract({
  service: 'ask', name: 'keepAskCheck', method: 'POST', path: '/v1/ask-checks', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ threadId: z.uuid(), sequence: z.int().min(1) }),
  response: askCheckView, status: 201,
});

export const listAskChecks = defineContract({
  service: 'ask', name: 'listAskChecks', method: 'GET', path: '/v1/ask-checks', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  response: z.object({ checks: z.array(askCheckView), runs: z.array(askCheckRunView) }),
});

export const removeAskCheck = defineContract({
  service: 'ask', name: 'removeAskCheck', method: 'DELETE', path: '/v1/ask-checks/:checkId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: z.strictObject({ checkId: z.uuid() }),
  response: z.object({ removed: z.boolean() }),
});

export const runAskChecks = defineContract({
  service: 'ask', name: 'runAskChecks', method: 'POST', path: '/v1/ask-check-runs', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  response: askCheckRunView, status: 201,
  timeoutMs: 270_000,
});
