// Silo's ledger (ENG-714): connecting Silo Technologies' Xero organisation from the staff console, reading what is
// connected, and disconnecting it. Staff work from the admin portal, which names the member of staff (operatorId, D45).
// The tokens are the credential service's (contracts/credential/ledger.contract.ts); nothing here carries one.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const STAFF = ['admin-portal'] as const;
const timestamp = z.iso.datetime({ offset: true });

export const ledgerConnectionView = z.object({
  tenantId: z.string(),
  tenantName: z.string(),
  status: z.enum(['connected', 'disconnected', 'failed']),
  /** Why Xero last refused, in its words; null once it answers again. */
  failure: z.string().nullable(),
  grantedScopes: z.array(z.string()),
  connectedAt: timestamp,
  connectedByName: z.string(),
  lastHeardAt: timestamp.nullable(),
});
export type LedgerConnectionView = z.infer<typeof ledgerConnectionView>;

/** A Xero sign-in begun: the address to send the member of staff to, good for ten minutes. */
export const startLedgerConnection = defineContract({
  service: 'billing', name: 'startLedgerConnection', method: 'POST', path: '/v1/ledger/connection-flows', callers: STAFF,
  context: 'none', idempotency: 'none',
  response: z.object({ authoriseUrl: z.url(), expiresAt: timestamp }),
  status: 201,
});

/** Xero's answer, brought back by the staff console: the connection made, replacing any before it. */
export const completeLedgerConnection = defineContract({
  service: 'billing', name: 'completeLedgerConnection', method: 'POST', path: '/v1/ledger/connections', callers: STAFF,
  context: 'none', idempotency: 'none',
  body: z.strictObject({ code: z.string().min(1).max(4_096), state: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  response: ledgerConnectionView,
  status: 201,
  maxBodyBytes: 8_192,
});

/** Whether Silo's Xero app is configured here, and what is connected. */
export const readLedgerConnection = defineContract({
  service: 'billing', name: 'readLedgerConnection', method: 'GET', path: '/v1/ledger/connection', callers: STAFF,
  context: 'none', idempotency: 'none',
  response: z.object({
    /** Silo's Xero app's client is configured in this cell: Xero can be connected. */
    configured: z.boolean(),
    /** Xero's webhooks can be checked here (XERO_WEBHOOK_KEY); without it, the poll alone notices payments. */
    webhooksConfigured: z.boolean(),
    /** Where Xero returns the member of staff: registered with Silo's Xero app. */
    redirectUri: z.string().nullable(),
    connection: ledgerConnectionView.nullable(),
  }),
});

export const disconnectLedger = defineContract({
  service: 'billing', name: 'disconnectLedger', method: 'POST', path: '/v1/ledger/connection/disconnection', callers: STAFF,
  context: 'none', idempotency: 'none',
  response: z.object({ disconnected: z.boolean() }),
});

// ----------------------------------------------------------------------------- knowing an invoice is paid (ENG-714, part 3)

/**
 * The ledger's webhook, forwarded by the gateway as received: billing checks its signature over those bytes with
 * LEDGER_WEBHOOK_KEY, and reads back the invoices it names. A bad signature is refused (401), as the ledger's check
 * that Silo receives its webhooks expects; a good one is acknowledged at once, the reading done after.
 */
export const receiveLedgerEvent = defineContract({
  service: 'billing', name: 'receiveLedgerEvent', method: 'POST', path: '/v1/ledger-events', callers: ['gateway'],
  context: 'none', idempotency: 'none',
  body: z.strictObject({ payload: z.string().min(2).max(256 * 1024), signature: z.string().min(1).max(2048) }),
  response: z.object({ outcome: z.enum(['applied', 'ignored']) }),
  maxBodyBytes: 3 * 256 * 1024,
});

/** Reads back now every ledger invoice sent and not yet settled, as the poll does: what changed, and what is paid. */
export const syncLedger = defineContract({
  service: 'billing', name: 'syncLedger', method: 'POST', path: '/v1/ledger/sync', callers: STAFF,
  context: 'none', idempotency: 'none',
  response: z.object({ checked: z.int(), changed: z.int(), paid: z.int() }),
});
