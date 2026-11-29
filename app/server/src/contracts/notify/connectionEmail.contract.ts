// A connection's messages by email (D351): an Action on an email connection sends a message to
// the addresses its manifest names, never to an address a record or a person supplies, so a
// write cannot carry values anywhere the connection's owner did not name. connect-runtime builds
// each message from the Action's inputs; notify hands it to the cell's mail relay as written and
// forgets it: the message is never stored, logged or put on a bus. What comes back is whether
// the relay took each message, and its reply code where it refused: never the reply's text,
// which can echo an address.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

const email = z.email().max(320);

export const sendConnectionEmail = defineContract({
  service: 'notify', name: 'sendConnectionEmail', method: 'POST', path: '/v1/connection-emails', callers: ['connect-runtime'],
  // A repeat sends the message again: actions keys each write, so a repeat is a retry it chose.
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    connectionId: z.uuid(),
    messages: z.array(z.strictObject({
      key: z.string().min(1).max(200),
      to: z.array(email).min(1).max(20),
      cc: z.array(email).max(20).default([]),
      subject: z.string().trim().min(1).max(200),
      text: z.string().min(1).max(100_000),
    })).min(1).max(50),
  }),
  response: z.object({
    results: z.array(z.object({
      key: z.string(),
      /** sent: the relay took it; refused: the relay refused it (not retried); unavailable: the relay could not be reached. */
      outcome: z.enum(['sent', 'refused', 'unavailable']),
      replyCode: z.int().optional(),
    })),
  }),
  maxBodyBytes: 6 * 1024 * 1024,
});
