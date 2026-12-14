// A browser connection's writes (D327): the system's own forms, filled and submitted by the Silo
// Agent in its host's browser, only on the execution grant actions signs for exactly these
// statements (checked here before they leave the cell, and again by the agent).
//
// The statements are the connection's sign-in steps, then each record's steps with its values
// filled in ({values.x}, {identifier}; never the login). The agent runs them in order in one
// session: a record whose steps all hold (its expect steps seeing the system's confirmation) is
// applied, with what its read steps took (the identifier the system gave a record it made); the
// first whose step fails stops the run there, and those after it are not attempted. A form may have
// been submitted before the step that failed, so Actions reads every record back, as for any
// connector, and verifies what is there.

import type { ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { WriteResult } from '../../../../contracts/connect-runtime/write.contract.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import type { AgentBrowserResult, AgentBrowserStatement } from '../../agent.service.ts';
import type { ReadContext } from '../../engine.service.ts';
import { filledSteps, originsOf } from './browser.protocol.ts';

type Operation = { key: string; operation: string; identifier?: string | undefined; values: Record<string, unknown>; customAction?: string | undefined };

const MANIFEST_OP = { create: 'create', update_full: 'updateFull', update_partial: 'update', delete: 'delete', upsert: 'upsert' } as const;

/** The sign-in's key among the statements: never a write's (theirs are Silo's own keys). */
export const SIGN_IN_KEY = '$sign_in';

/** The statements as the agent runs them, and as their grant covers them. */
export function browserStatements(ctx: ReadContext, object: ManifestObject, idField: string, operations: readonly Operation[]): AgentBrowserStatement[] {
  const manifest = ctx.manifest;
  if (manifest.protocol.kind !== 'browser' || manifest.transport.baseUrl === undefined || object.writes === undefined) {
    throw new AppError('integrity', 'not a browser object that writes', { code: 'browser.not_browser' });
  }
  const base = manifest.transport.baseUrl;
  const statements: AgentBrowserStatement[] = [];
  if (manifest.protocol.signIn.length > 0) {
    statements.push({ key: SIGN_IN_KEY, signIn: true, steps: filledSteps(manifest.protocol.signIn, { params: ctx.params }, base) });
  }
  for (const op of operations) {
    const declared = op.operation === 'custom'
      ? object.writes.custom.find((c) => c.name === op.customAction)?.browser
      : object.writes[MANIFEST_OP[op.operation as keyof typeof MANIFEST_OP]]?.browser;
    if (declared === undefined) {
      throw new AppError('validation', `the manifest declares no ${op.operation} on ${object.name}`, { code: 'write.operation_undeclared', details: { operation: op.operation } });
    }
    const identifier = op.operation === 'create' ? (op.values[idField] === undefined || op.values[idField] === null ? undefined : String(op.values[idField])) : op.identifier;
    statements.push({ key: op.key, steps: filledSteps(declared, { params: ctx.params, identifier, values: op.values }, base) });
  }
  return statements;
}

/** A step's reason as a write error's meaning. */
function meaningOf(reason: string, status: number | undefined): NonNullable<WriteResult['error']>['meaning'] {
  if (reason === 'login') return 'auth';
  if (reason !== 'http_status' || status === undefined) return 'upstream';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 400 || status === 422) return 'validation';
  if (status === 429) return 'rate_limit';
  return 'upstream';
}

/**
 * Each record's outcome from the agent's answer. A failure's step is counted within the record's
 * own steps; a whole run refused (the sign-in failed, the grant did not hold) fails every record.
 */
export function browserResults(statements: readonly AgentBrowserStatement[], operations: readonly Operation[], idField: string, idPath: string,
  answer: { rows: AgentBrowserResult[] } | { refused: AppError }): WriteResult[] {
  const starts = new Map<string, number>();
  let at = 0;
  for (const st of statements) {
    starts.set(st.key, at);
    at += st.steps.length;
  }
  const signIn = statements[0]?.signIn === true ? statements[0].steps.length : 0;
  const byKey = 'rows' in answer ? new Map(answer.rows.map((r) => [r.key, r])) : new Map<string, AgentBrowserResult>();
  return operations.map((op) => {
    const given = op.operation === 'create' ? (op.values[idField] === undefined || op.values[idField] === null ? null : String(op.values[idField])) : op.identifier ?? null;
    if ('refused' in answer) {
      const e = answer.refused;
      const details = e.details as { part?: string; step?: number; reason?: string; status?: number } | undefined;
      return {
        key: op.key, outcome: 'failed' as const, identifier: given,
        error: { meaning: e.category === 'unauthenticated' ? 'auth' as const : e.category === 'not_found' ? 'not_found' as const : 'upstream' as const, code: e.code },
        ...(details?.part === 'sign_in' && typeof details.step === 'number'
          ? { browser: { part: 'sign_in' as const, step: details.step, reason: String(details.reason ?? 'failed').slice(0, 40), ...(typeof details.status === 'number' ? { status: details.status } : {}) } }
          : {}),
      };
    }
    const row = byKey.get(op.key);
    if (row === undefined || row.outcome === 'not_attempted') return { key: op.key, outcome: 'not_attempted' as const, identifier: given, error: null };
    if (row.outcome === 'applied') {
      // A record it made: the identifier given, or the one its steps read from the system's answer.
      const read = row.values?.[idPath];
      const identifier = given ?? (read === undefined || read === null || read === '' ? null : String(read));
      return { key: op.key, outcome: 'applied' as const, identifier, error: null };
    }
    const reason = (row.reason ?? 'failed').slice(0, 40);
    const index = row.index ?? 0;
    const own = index - (starts.get(op.key) ?? signIn);
    return {
      key: op.key, outcome: 'failed' as const, identifier: given,
      error: { meaning: meaningOf(reason, row.httpStatus), code: `browser.${reason}` },
      browser: { part: 'steps' as const, step: Math.max(0, own), reason, ...(row.httpStatus === undefined ? {} : { status: row.httpStatus }) },
    };
  });
}

export { originsOf };
