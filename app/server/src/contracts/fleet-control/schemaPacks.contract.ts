// Vendor schema packs (C.H.A.O.S stage 7, ENG-643; v1.2 item 3): how a vendor's product joins its own tables, written by
// Silo staff from the vendor's public documentation, never from a customer's data. A second person reviews each, and
// Fleet signs the set of reviewed and withdrawn packs for every cell. A cell's Fleet agent reads the signed set here and
// hands it to its catalogue, which verifies Silo's signature before writing a row. Names and meanings only.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { signatureRecord } from './release.contract.ts';

export const PACK_STATUSES = ['draft', 'reviewed', 'withdrawn'] as const;
const name = z.string().trim().min(1).max(200);
const end = z.strictObject({ object: name, field: name });

/** One link a vendor's documentation states: the field holding a key, the key it holds, and what it is. */
export const packLink = z.strictObject({ from: end, to: end, meaning: z.string().trim().min(1).max(300) });
export type PackLink = z.infer<typeof packLink>;

export const schemaPackView = z.object({
  id: z.uuid(), vendor: z.string(), product: z.string(), source: z.string(), links: z.array(packLink), revision: z.int().min(1), status: z.enum(PACK_STATUSES),
  authoredBy: z.uuid(), reviewedBy: z.uuid().nullable(), reviewedAt: z.string().nullable(), withdrawnAt: z.string().nullable(),
});
export type SchemaPackView = z.infer<typeof schemaPackView>;

export const packInput = z.strictObject({
  vendor: name, product: name,
  /** The public documentation it was written from: a title or an address. */
  source: z.string().trim().min(1).max(500),
  links: z.array(packLink).min(1).max(500),
});
export type PackInput = z.infer<typeof packInput>;

/** What a cell installs: every reviewed and withdrawn pack, as Silo signed it. */
export const schemaPackSet = z.strictObject({
  schema: z.literal('silo.schema_packs.v1'),
  generatedAt: z.string(),
  packs: z.array(schemaPackView.extend({ status: z.enum(['reviewed', 'withdrawn']) })).max(2_000),
});
export type SchemaPackSet = z.infer<typeof schemaPackSet>;

export const getSchemaPackSet = defineContract({
  service: 'fleet-control', name: 'getSchemaPackSet', method: 'GET', path: '/v1/schema-packs', callers: ['fleet-control'],
  context: 'none', idempotency: 'none',
  response: z.object({ set: schemaPackSet, signatures: z.array(signatureRecord).min(1).max(4), digest: z.string() }),
});
