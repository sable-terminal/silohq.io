// D437: the REST engine's bulk writes (manifest writes.bulk; docs/siloMigrationProgramme.doc.md). Records go many at a
// time through the system's own bulk interface: a batch request, or an import job the system runs, whose steps are
// separate calls (start, check, results) so a load that waits on a long job can stop and carry on where it was.
//
// Every record carries Silo's reference (ref) and comes back with its outcome: applied (with its identifier), failed
// (with the system's reason), or unknown, where the system never said. A request refused before the system took it
// (asked to slow down) is sent again; one that failed after it may have been taken is never sent again blindly, since
// that could write the records twice: its records are unknown, for the load to read back.
//
// Bodies, uploads and results carry record values: never logged.

import type { BulkWrite, ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { parseDelimitedRecords } from '../../../../utils/delimited.util.ts';
import { sleep } from '../../../../utils/time.util.ts';
import { compileExpression } from '../../../expression-evaluator/evaluator.service.ts';
import { SourceError, type ReadContext } from '../../engine.service.ts';
import { expandPath, sendOnce, type Request } from './rest.protocol.ts';

export type BulkOperation = BulkWrite['operations'][number];

export interface BulkRecord {
  ref: string;
  identifier?: string | undefined;
  values: Record<string, unknown>;
}

export interface BulkOutcome {
  ref: string;
  outcome: 'applied' | 'failed' | 'unknown';
  identifier: string | null;
  /** The system's reason, kept short; or Silo's code where the system gave none. */
  error: string | null;
}

/** Where a failure leaves the records sent: refused before the system took them, or unknown. */
const REFUSED = new Set(['auth', 'validation', 'not_found', 'conflict', 'bounds']);

const text = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : (typeof v === 'object' ? JSON.stringify(v) : String(v)));

function template(t: { method: Request['method']; path: string; query: Record<string, string | number | boolean>; headers: Record<string, string>; body?: unknown },
  ctx: ReadContext, job?: string): Request {
  const path = job === undefined ? t.path : t.path.replaceAll('{job}', encodeURIComponent(job));
  return {
    method: t.method, path: expandPath(path, ctx.params),
    query: Object.fromEntries(Object.entries(t.query).map(([k, v]) => [k, String(v).replaceAll('{job}', job ?? '')])),
    headers: Object.fromEntries(Object.entries(t.headers).map(([k, v]) => [k.toLowerCase(), v])),
    body: t.body,
  };
}

const evaluate = (name: 'bulk.body' | 'bulk.result' | 'bulk.wait', kind: 'jsonata' | 'cel', expression: string, scope: Record<string, unknown>, ctx: ReadContext) =>
  compileExpression(name, kind, expression).evaluate(scope, ctx.now);

/** A request the system may refuse for now (asked to slow down): sent again after the wait it asks for, within the manifest's attempts. */
async function sendPatiently(ctx: ReadContext, request: Request, options: { file?: true } = {}) {
  for (let n = 1; ; n++) {
    try {
      return await sendOnce(ctx, request, options);
    } catch (error) {
      if (!(error instanceof SourceError) || error.meaning !== 'rate_limit' || n >= Math.max(3, ctx.manifest.limits.maxAttempts)) throw error;
      await sleep(error.retryAfterMs ?? Math.min(60_000, 1_000 * 2 ** (n - 1)));
    }
  }
}

/** The outcomes a result expression gave, by reference where it names them, else in the order the records were sent. */
function outcomesOf(records: readonly BulkRecord[], given: unknown): BulkOutcome[] {
  const list = Array.isArray(given) ? given : given === undefined || given === null ? [] : [given];
  const byRef = new Map<string, BulkOutcome>();
  list.forEach((entry, i) => {
    if (entry === null || typeof entry !== 'object') return;
    const e = entry as Record<string, unknown>;
    const ref = text(e['ref']) ?? records[i]?.ref;
    if (ref === undefined || ref === null) return;
    const error = text(e['error']);
    byRef.set(ref, { ref, outcome: error === null ? 'applied' : 'failed', identifier: text(e['id']), error: error === null ? null : error.slice(0, 500) });
  });
  return records.map((r) => byRef.get(r.ref) ?? { ref: r.ref, outcome: 'unknown', identifier: r.identifier ?? null, error: null });
}

/** A batch: the records in one request, each one's outcome read from the response. */
export async function bulkBatch(ctx: ReadContext, bulk: BulkWrite, operation: BulkOperation, records: readonly BulkRecord[]): Promise<BulkOutcome[]> {
  const batch = bulk.batch!;
  const scope = { input: records, records, operation, params: ctx.params, object: null, job: null };
  const request = { ...template(batch.request, ctx), body: await evaluate('bulk.body', 'jsonata', batch.body.jsonata, scope, ctx) };
  let response;
  try {
    response = await sendPatiently(ctx, request);
  } catch (error) {
    const meaning = error instanceof SourceError ? error.meaning : undefined;
    const code = error instanceof SourceError ? `source.${error.meaning}` : error instanceof AppError ? error.code : 'write.failed';
    // Refused outright: nothing was written. Otherwise the system may have taken them: unknown, never sent again here.
    return records.map((r) => ({ ref: r.ref, outcome: meaning !== undefined && REFUSED.has(meaning) ? 'failed' as const : 'unknown' as const, identifier: r.identifier ?? null, error: code }));
  }
  const given = await evaluate('bulk.result', 'jsonata', batch.result.jsonata, { input: response.body, headers: response.headers, records, job: null }, ctx);
  return outcomesOf(records, given);
}

/** The values as lines an import job reads: CSV with a header, or a JSON object a line; Silo's reference first. */
export function uploadText(object: ManifestObject, upload: NonNullable<BulkWrite['job']>['upload'], records: readonly BulkRecord[]): string {
  const given = new Set(records.flatMap((r) => Object.keys(r.values)));
  const columns = upload.columns ?? [...object.fields.map((f) => f.name).filter((n) => given.has(n)), ...[...given].filter((n) => !object.fields.some((f) => f.name === n))];
  // D439: each field under the system's own name for it, where the declaration gives one.
  const named = (c: string) => upload.names?.[c] ?? c;
  if (upload.format === 'ndjson') {
    return records.map((r) => JSON.stringify({ [upload.ref]: r.ref, ...Object.fromEntries(columns.map((c) => [named(c), r.values[c] ?? null])) })).join('\n') + '\n';
  }
  const cell = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [[upload.ref, ...columns.map(named)].map(cell).join(','), ...records.map((r) => [r.ref, ...columns.map((c) => r.values[c])].map(cell).join(','))].join('\n') + '\n';
}

/** A job started: created, its records uploaded, closed. Its id, for checking and reading it later. */
export async function bulkStart(ctx: ReadContext, object: ManifestObject, bulk: BulkWrite, operation: BulkOperation, records: readonly BulkRecord[]): Promise<string> {
  const job = bulk.job!;
  const scope = { input: {}, records: [], operation, params: ctx.params, object: object.name, job: null };
  const create = template(job.create.request, ctx);
  if (job.create.body !== undefined) create.body = await evaluate('bulk.body', 'jsonata', job.create.body.jsonata, scope, ctx);
  const created = await sendPatiently(ctx, create);
  const id = text(await evaluate('bulk.result', 'jsonata', job.create.id.jsonata, { input: created.body, headers: created.headers, records: [], job: null }, ctx));
  if (id === null) throw new AppError('upstream', 'the system did not say which job it made', { code: 'bulk.job_id_missing' });
  const upload = template(job.upload.request, ctx, id);
  upload.body = undefined;
  upload.text = { text: uploadText(object, job.upload, records), contentType: job.upload.format === 'csv' ? 'text/csv' : 'application/x-ndjson' };
  await sendPatiently(ctx, upload);
  if (job.close !== undefined) {
    const close = template(job.close.request, ctx, id);
    if (job.close.body !== undefined) close.body = await evaluate('bulk.body', 'jsonata', job.close.body.jsonata, { ...scope, job: id }, ctx);
    await sendPatiently(ctx, close);
  }
  return id;
}

/** Where a job has got: running, done (well or not, record by record), or failed as a whole. */
export async function bulkCheck(ctx: ReadContext, bulk: BulkWrite, job: string): Promise<'running' | 'done' | 'failed'> {
  const wait = bulk.job!.wait;
  const response = await sendPatiently(ctx, template(wait.request, ctx, job));
  const scope = { status: response.status, body: response.body ?? null };
  if (wait.failed !== undefined && await evaluate('bulk.wait', 'cel', wait.failed.cel, scope, ctx) === true) return 'failed';
  return await evaluate('bulk.wait', 'cel', wait.done.cel, scope, ctx) === true ? 'done' : 'running';
}

/** A finished job's outcomes, by reference, as its results requests give them (a record they do not name is not here). */
export async function bulkResults(ctx: ReadContext, bulk: BulkWrite, job: string): Promise<BulkOutcome[]> {
  const out = new Map<string, BulkOutcome>();
  for (const results of bulk.job!.results) {
    const response = await sendPatiently(ctx, template(results.request, ctx, job), results.format === 'csv' ? { file: true } : {});
    let parsed: unknown = response.body;
    if (results.format === 'csv') {
      const rows = parseDelimitedRecords((response.bytes ?? Buffer.alloc(0)).toString('utf8'), ',');
      const header = rows.shift()?.map((h) => h.trim()) ?? [];
      parsed = rows.filter((r) => r.some((c) => c !== '')).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
    }
    const given = await evaluate('bulk.result', 'jsonata', results.records.jsonata, { input: parsed, headers: response.headers, records: [], job }, ctx);
    for (const entry of Array.isArray(given) ? given : given === undefined || given === null ? [] : [given]) {
      if (entry === null || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      const ref = text(e['ref']);
      if (ref === null) continue;
      const error = text(e['error']);
      out.set(ref, { ref, outcome: error === null ? 'applied' : 'failed', identifier: text(e['id']), error: error === null ? null : error.slice(0, 500) });
    }
  }
  return [...out.values()];
}
