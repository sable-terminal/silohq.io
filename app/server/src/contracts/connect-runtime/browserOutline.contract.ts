// D327, limit 8: the outline of a browser connection's pages, for Silo to write its connector from a
// system it has not seen. connector-builder asks, for a build's sandbox connection; connect-runtime
// has the connection's agent sign in with the steps given (the connection's login sealed to it,
// where they type it) and outline each page: its forms and fields by label, links, buttons,
// headings, frames and tables (their headers, a count of rows, and a few rows as the page shows
// them, read in the cell for their shapes and never kept or sent to a model).

import { z } from 'zod';
import { browserStep } from '../connect/browserSteps.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

const field = z.object({ selector: z.string(), tag: z.string(), type: z.string(), name: z.string(), label: z.string(), required: z.boolean(), visible: z.boolean() });
const target = z.object({ selector: z.string(), text: z.string() });

export const pageOutline = z.object({
  title: z.string(),
  path: z.string(),
  headings: z.array(z.string()).max(20),
  forms: z.array(z.object({ selector: z.string(), method: z.string(), action: z.string().nullable(), fields: z.array(field).max(60), submits: z.array(target).max(5) })).max(10),
  links: z.array(z.object({ selector: z.string(), text: z.string(), href: z.string() })).max(300),
  buttons: z.array(target).max(50),
  tables: z.array(z.object({
    selector: z.string(), headers: z.array(z.string()).max(200), rows: z.int().min(0),
    sample: z.array(z.array(z.string()).max(200)).max(20), linked: z.array(z.boolean()).max(200), next: target.nullable(),
  })).max(10),
  frames: z.array(z.object({ selector: z.string(), name: z.string(), src: z.string().nullable() })).max(8),
});
export type PageOutline = z.infer<typeof pageOutline>;

export const outlineBrowserPages = defineContract({
  service: 'connect-runtime', name: 'outlineBrowserPages', method: 'POST', path: '/v1/connections/:connectionId/page-outlines',
  callers: ['connector-builder'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ connectionId: z.uuid() }),
  body: z.strictObject({
    /** The sign-in to run first ({params.x} filled in; the login typed where a step names it), or none. */
    signIn: z.array(browserStep).max(50).default([]),
    /** Paths under the connection's address, or URLs of its origins. */
    urls: z.array(z.string().min(1).max(2_000)).min(1).max(30),
    sampleRows: z.int().min(0).max(20).default(10),
  }),
  response: z.object({
    pages: z.array(z.object({
      url: z.string(),
      outline: pageOutline.extend({ frameOutlines: z.array(pageOutline.extend({ frame: z.array(z.string()) })).max(16) }).nullable(),
      failure: z.object({ reason: z.string(), status: z.int().optional() }).nullable(),
    })),
  }),
  timeoutMs: 270_000,
});
