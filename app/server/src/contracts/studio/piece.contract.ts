// A custom piece drawn (8 Dec 2026; definition.contract.ts custom): Studio runs the piece's code in the sandbox over
// what the page gives it (the rows of its sources as the viewer read them, what is picked, its Actions by name, its
// size and theme) and answers the HTML and CSS it returned, or why it could not. The rows are the viewer's own
// answer, read for them under their access; the code is the app's, as the version they opened holds it. An editor
// previewing a draft may send code not yet saved: it runs as theirs, over their rows.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { MAX_PIECE_CODE } from './definition.contract.ts';

const variableName = z.string().regex(/^[a-z][A-Za-z0-9_]{0,39}$/);
const short = z.string().max(200);

/** What a piece's main(data) is given. */
export const pieceInput = z.strictObject({
  sources: z.record(variableName, z.strictObject({
    columns: z.array(z.strictObject({ name: short, label: short, type: z.string().max(40) })).max(30),
    rows: z.array(z.strictObject({ id: short, values: z.record(short, z.json()) })).max(5_000),
    total: z.int().min(0),
  })).default({}),
  selection: z.record(variableName, z.array(short).max(1_000)).default({}),
  actions: z.array(z.strictObject({ name: short, label: short })).max(10).default([]),
  size: z.strictObject({ width: z.int().min(0).max(10_000), height: z.int().min(0).max(10_000) }),
  theme: z.enum(['light', 'dark']),
});
export type PieceInput = z.infer<typeof pieceInput>;

/** The most a piece may answer: HTML and CSS, characters. */
export const PIECE_OUTPUT = { html: 512_000, css: 64_000 } as const;

export const renderAppPiece = defineContract({
  service: 'studio', name: 'renderAppPiece', method: 'POST', path: '/v1/studio/apps/:appId/pieces/:widgetId', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ appId: z.uuid(), widgetId: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) }),
  body: z.strictObject({
    /** A draft, for its editors; absent, the version served to the viewer. */
    version: z.int().min(1).optional(),
    /** Code not yet saved, previewed by an editor of the draft named by version. */
    code: z.string().min(1).max(MAX_PIECE_CODE).optional(),
    input: pieceInput,
  }).refine((b) => b.code === undefined || b.version !== undefined, { path: ['code'], message: 'code not yet saved is previewed on a draft' }),
  response: z.discriminatedUnion('outcome', [
    z.object({ outcome: z.literal('drawn'), html: z.string(), css: z.string(), log: z.string() }),
    z.object({ outcome: z.literal('failed'), message: z.string(), line: z.int().nullable(), log: z.string() }),
  ]),
  maxBodyBytes: 4 * 1024 * 1024,
  timeoutMs: 20_000,
});
