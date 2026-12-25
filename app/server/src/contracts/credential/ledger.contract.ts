// Silo's ledger inside the mediator (ENG-714): Xero's OAuth exchange, every refresh, and every call to Xero's accounting
// API happen in the credential service, which holds the refresh token sealed under Silo's system organisation (purpose
// ledger_token) and the access token in memory. The billing service decides what to ask and mirrors the answers; it
// never sees a token. Each opening is in the unwrap ledger with reason ledger.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/** A connection finished: the code Xero gave the member of staff's browser, exchanged here. */
export const connectLedger = defineContract({
  service: 'credential', name: 'connectLedger', method: 'POST', path: '/v1/ledger-connections', callers: ['billing'],
  // An authorisation code is single use at Xero; a repeat is refused there.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ code: z.string().min(1).max(4_096), redirectUri: z.url() }),
  response: z.object({
    credentialId: z.uuid(),
    /** The Xero organisation connected: the first the sign-in granted. */
    tenantId: z.string(),
    tenantName: z.string(),
    grantedScopes: z.array(z.string()),
  }),
  maxBodyBytes: 8_192,
});

/** One call to Xero's accounting API, as Silo's ledger credential, under /api.xro/2.0/ only. */
export const sendLedgerRequest = defineContract({
  service: 'credential', name: 'sendLedgerRequest', method: 'POST', path: '/v1/ledger-requests', callers: ['billing'],
  // Billing decides what may be repeated: a write carries Xero's own Idempotency-Key.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    credentialId: z.uuid(),
    tenantId: z.string().regex(/^[A-Za-z0-9-]{1,64}$/),
    method: z.enum(['GET', 'POST', 'PUT']),
    path: z.string().regex(/^\/api\.xro\/2\.0\/[A-Za-z0-9/._-]{1,200}$/, 'a path of Xero\'s accounting API')
      .refine((p) => !p.split('/').some((part) => part === '.' || part === '..'), 'a path of Xero\'s accounting API, without . or .. parts'),
    query: z.record(z.string().regex(/^[A-Za-z]{1,40}$/), z.string().max(2_000)).optional(),
    body: z.unknown().optional(),
    idempotencyKey: z.string().regex(/^[A-Za-z0-9:_-]{1,128}$/).optional(),
  }),
  response: z.object({
    status: z.int(),
    /** Xero's Retry-After on a 429, in seconds. */
    retryAfterSeconds: z.int().nullable(),
    body: z.unknown(),
  }),
  maxBodyBytes: 512 * 1024,
});

/** Disconnects: the refresh token revoked at Xero, and shredded here. */
export const revokeLedger = defineContract({
  service: 'credential', name: 'revokeLedger', method: 'POST', path: '/v1/ledger-revocations', callers: ['billing'],
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ credentialId: z.uuid() }),
  response: z.object({ revoked: z.boolean() }),
  maxBodyBytes: 256,
});
