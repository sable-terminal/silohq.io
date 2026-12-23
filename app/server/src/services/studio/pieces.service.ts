// A custom piece drawn (8 Dec 2026; contracts/studio/piece.contract.ts). The code is the app's own, from the version
// the viewer opened (or, for an editor previewing a draft, the code they have not saved yet); it runs in the sandbox
// (utils/sandbox.util.ts): TypeScript in QuickJS compiled to WebAssembly, no network, no host, its own worker, its
// heap and time bounded. It answers HTML and CSS, which the page cleans and shows where no script runs. Nothing here
// writes anything. Nothing is drawn while the organisation has custom pieces off (settings.service.ts, ENG-569).

import { z } from 'zod';
import type { AppWidget } from '../../contracts/studio/definition.contract.ts';
import { PIECE_OUTPUT, type PieceInput } from '../../contracts/studio/piece.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { runSandboxed, type RunCode } from '../../utils/sandbox.util.ts';
import { canEdit, loadApp } from './apps.service.ts';
import { member, type Context, type StudioDeps } from './deps.service.ts';
import { runnableVersion } from './runtime.service.ts';
import { customPiecesAllowed, customPiecesOff } from './settings.service.ts';

/** A piece is drawn quickly or not at all: a page waits for it. */
const LIMITS = { memoryBytes: 64 << 20, timeMs: 3_000, outputBytes: 1 << 20, logBytes: 8 << 10 };

const answer = z.object({ html: z.string().max(PIECE_OUTPUT.html), css: z.string().max(PIECE_OUTPUT.css).optional() });

export type PieceOutcome =
  | { outcome: 'drawn'; html: string; css: string; log: string }
  | { outcome: 'failed'; message: string; line: number | null; log: string };

export async function renderPiece(deps: StudioDeps, ctx: Context, appId: string, widgetId: string,
  body: { version?: number | undefined; code?: string | undefined; input: PieceInput }, run: RunCode = runSandboxed): Promise<PieceOutcome> {
  const me = member(ctx);
  let code: string;
  if (body.code !== undefined) {
    // An editor's preview of code not saved yet: theirs, over their own rows.
    const { held } = await loadApp(deps, me, appId);
    if (!canEdit(held)) throw new AppError('not_found', 'no such app', { code: 'studio.app_not_found' });
    code = body.code;
  } else {
    const def = await runnableVersion(deps, ctx, appId, body.version);
    const widget = def.pages.flatMap((p) => p.widgets).find((w): w is Extract<AppWidget, { kind: 'custom' }> => w.id === widgetId && w.kind === 'custom');
    if (widget === undefined) throw new AppError('not_found', 'the app has no custom piece of that id', { code: 'studio.piece_not_found' });
    code = widget.code;
  }
  // ENG-569: an organisation that turned custom pieces off has none drawn, a draft's preview included.
  if (!await customPiecesAllowed(deps, ctx)) throw customPiecesOff();
  const result = await run('typescript', code, body.input, { limits: LIMITS });
  if (!result.ok) {
    const message = result.kind === 'timeout' ? 'it took longer than 3 seconds to draw' : result.kind === 'memory' ? 'it used more memory than a piece may' : result.message;
    return { outcome: 'failed', message: message.slice(0, 500), line: result.line ?? null, log: result.log };
  }
  const parsed = answer.safeParse(result.value);
  if (!parsed.success) {
    return { outcome: 'failed', message: `main(data) must return { html, css } as text (html at most ${PIECE_OUTPUT.html} characters, css ${PIECE_OUTPUT.css})`, line: null, log: result.log };
  }
  return { outcome: 'drawn', html: parsed.data.html, css: parsed.data.css ?? '', log: result.log };
}
