// Developer Mode's credits (ENG-726, docs/siloDeveloperMode.doc.md 2.7): what work done from code was charged, read from
// the token ledger's rows that name a developer credential or an OAuth grant (billing.token_transactions, ENG-725).
//
// - A person sees what their own credentials and signed-in tools were charged. A holder of developer.manage across the
//   organisation sees everyone's (every=true), and may narrow to one person.
// - A charge belongs to the person whose credential or sign-in it was, whatever the ledger row's source (a contract's
//   debit names no member).
// - Days are the organisation's calendar days, as its budgets' are. Names are auth's: the usage it reads gives them.
// - requests: the charges of particular requests, by their correlation ids from the request history, where a charge
//   was made in the request itself.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { units } from './charge.contract.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const charged = { tokens: units, simulations: units };

/** At most this many requests' charges in one call: a page of the request history. */
export const DEVELOPER_CREDIT_REQUESTS_MAX = 200;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const CORRELATION_LIST = new RegExp(`^${UUID}(,${UUID})*$`);
/** The correlation ids of a listDeveloperCredits query, as a list. */
export const correlationIdsOf = (text: string | undefined): string[] => (text === undefined ? [] : text.split(','));

export const listDeveloperCredits = defineContract({
  service: 'metering', name: 'listDeveloperCredits', method: 'GET', path: '/v1/developer/credits', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    every: z.enum(['true', 'false']).optional(),
    membershipId: z.uuid().optional(),
    credentialId: z.uuid().optional(),
    grantId: z.uuid().optional(),
    /** The last this many days, today included. */
    days: z.coerce.number().int().min(1).max(366).default(30),
    /** Correlation ids from the request history, comma separated. */
    correlationIds: z.string().max(DEVELOPER_CREDIT_REQUESTS_MAX * 37 - 1).regex(CORRELATION_LIST, 'correlation ids, comma separated').optional(),
  }).refine((q) => q.credentialId === undefined || q.grantId === undefined, { message: 'a credential or a sign-in, not both', path: ['grantId'] }),
  response: z.object({
    from: day,
    to: day,
    timeZone: z.string(),
    /** Every day of the window, oldest first, those with no charges as zeros. */
    days: z.array(z.object({ day, ...charged })),
    /** Each credential and signed-in tool charged in the window, most tokens first. */
    subjects: z.array(z.object({ credentialId: z.uuid().nullable(), grantId: z.uuid().nullable(), membershipId: z.uuid(), ...charged })),
    /** Each person charged in the window, most tokens first. */
    people: z.array(z.object({ membershipId: z.uuid(), ...charged })),
    /** The charges of the requests asked for that were charged. */
    requests: z.array(z.object({ correlationId: z.uuid(), ...charged })),
  }),
});
