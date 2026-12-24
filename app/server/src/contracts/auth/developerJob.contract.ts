// Background work asked for from code (ENG-732, D-34; docs/siloDeveloperMode.doc.md 2.6). A job is asked for in the
// access session of a credential or a signed-in tool, which lasts 15 minutes. So that the work outlives that token, the
// worker running the job asks auth for a work session of its own:
// - It belongs to the same credential or sign-in, with the same scopes. Its token is never given out.
// - It lasts the organisation's longest job time (Settings, Developer Mode), from when the job first starts, and never
//   past the credential's or sign-in's own expiry.
// - It ends with the credential or sign-in: revoked, rotated away, expired, held back by the organisation's controls, or
//   its person suspended or no longer holding the Developer role.
// As the job runs, its worker asks again whether the work may go on (checkJobSession). Every permission the job's work
// needs is checked on the person's authority as it is then, and every charge counts against the budgets.

import { z } from 'zod';
import { SERVICES } from '../../config/service.config.ts';
import { defineContract } from '../endpoint.contract.ts';

/** Every service that runs background work (services/jobs/jobs.service.ts). */
const RUNNERS = SERVICES.filter((s) => s !== 'auth');

const workSession = z.object({ sessionId: z.uuid(), expiresAt: z.iso.datetime({ offset: true }) });

/**
 * The work session for a job asked for in a developer session, opened the first time the job starts and the same one
 * after (a job claimed again keeps its time limit). Refused with jobs.developer_access_ended when the credential or
 * sign-in can no longer be used. The request is the asker's: their organisation and membership.
 */
export const openJobSession = defineContract({
  service: 'auth', name: 'openJobSession', method: 'POST', path: '/v1/developer/job-sessions', callers: RUNNERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ jobId: z.uuid(), askingSessionId: z.uuid() }),
  response: workSession,
});

/**
 * Whether a job's work may go on: live, or why not. access_ended: its credential or sign-in was revoked or ended, the
 * organisation's controls hold it back, or its person was suspended or lost the Developer role. time_limit: it has run
 * as long as the organisation lets work from code run.
 */
export const checkJobSession = defineContract({
  service: 'auth', name: 'checkJobSession', method: 'POST', path: '/v1/developer/job-sessions/checks', callers: RUNNERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ sessionId: z.uuid() }),
  response: z.object({ live: z.boolean(), reason: z.enum(['access_ended', 'time_limit']).nullable() }),
});
