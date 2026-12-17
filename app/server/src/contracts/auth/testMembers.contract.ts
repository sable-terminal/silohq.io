// ENG-628: a browser run's test identities (iam.test_members). auth makes them for the run, each a member of the
// organisation for minutes holding the roles under test, and mints each a session for the cell's browser alone: no one
// signs in as one (no password, SSO only with no provider, an address that receives nothing). Kept out of the
// organisation's people and the directory; a role that authorises is refused (the database holds it); a proposal one
// makes never leaves its preview; each may open only the one app version its run names. Ended with the run.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { sessionToken } from './session.contract.ts';

/** The longest a run's identities live: their sessions, roles and membership end by then whatever happens. */
export const TEST_MEMBER_MAX_MINUTES = 60;
export const testIdentityLabel = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);

export const startTestMembers = defineContract({
  service: 'auth', name: 'startTestMembers', method: 'POST', path: '/v1/test-members', callers: ['fde-orchestrator'],
  // Each call makes new identities; a run's labels are its own, so asking twice for one is refused.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    runId: z.uuid(),
    /** The member the run is for: its identities' roles are given in their name, and end with the run. */
    startedBy: z.uuid(),
    /** The one app version the identities may open, as a viewer would, whatever its state. */
    app: z.strictObject({ appId: z.uuid(), version: z.int().min(1) }).optional(),
    minutes: z.int().min(1).max(TEST_MEMBER_MAX_MINUTES).default(30),
    identities: z.array(z.strictObject({ label: testIdentityLabel, roleIds: z.array(z.uuid()).max(10) })).min(1).max(6),
  }),
  response: z.object({
    identities: z.array(z.object({ label: testIdentityLabel, membershipId: z.uuid(), sessionToken, expiresAt: z.string() })),
  }),
  maxBodyBytes: 8 * 1024,
});

export const endTestMembers = defineContract({
  service: 'auth', name: 'endTestMembers', method: 'POST', path: '/v1/test-members/ends', callers: ['fde-orchestrator'],
  // Ending them again changes nothing.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ runId: z.uuid() }),
  response: z.object({ ended: z.int() }),
  maxBodyBytes: 256,
});
