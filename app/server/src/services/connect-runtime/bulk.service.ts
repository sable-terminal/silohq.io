// D437: connect-runtime's bulk writes (contracts/connect-runtime/write.contract.ts bulkWrite; docs/siloMigrationProgramme
// .doc.md): the checks every write passes, then the REST engine's batch or import job (protocols/rest/bulk.protocol.ts).
// A bulk write waits longer on the system than an ordinary write (a batch of thousands, an upload): four minutes a call.

import type { BulkOutcomeView, BulkRecordInput } from '../../contracts/connect-runtime/write.contract.ts';
import { objectOf } from '../pushdown-compiler/compile.service.ts';
import { AppError } from '../../utils/errors.util.ts';
import { compileExpression } from '../expression-evaluator/evaluator.service.ts';
import { bulkBatch, bulkCheck, bulkResults, bulkStart, type BulkOperation, type BulkRecord } from './protocols/rest/bulk.protocol.ts';
import type { RuntimeDeps } from './read.service.ts';
import { contextFor, load, type Caller } from './write.service.ts';

const BULK_WALL_MS = 240_000;

type Sending = { connectionId: string; object: string; operation: BulkOperation; records: BulkRecordInput[] };
type Asking = { connectionId: string; object: string; job: string };
export type BulkInput = ({ step: 'batch' } & Sending) | ({ step: 'start' } & Sending) | ({ step: 'check' } & Asking) | ({ step: 'results' } & Asking);

export async function bulkWrite(deps: RuntimeDeps, caller: Caller, input: BulkInput)
  : Promise<{ job: string | null; state: 'running' | 'done' | 'failed' | null; outcomes: BulkOutcomeView[]; connectorVersion: string }> {
  const sandbox = caller.caller === 'conformance';
  const { connection, manifest } = await load(deps, caller, input.connectionId, sandbox);
  if (!sandbox && !connection.writesEnabled) {
    throw new AppError('forbidden', 'the connection has not earned writes: its write class has not passed (spec 17.1)', { code: 'write.not_enabled' });
  }
  if (manifest.transport.store !== undefined) throw new AppError('forbidden', 'a Silo holds a copy: nothing is written to it (66.5)', { code: 'write.silo_read_only' });
  const object = objectOf(manifest, input.object);
  const bulk = object.writes?.bulk;
  if (manifest.protocol.kind !== 'rest' || bulk === undefined) {
    throw new AppError('validation', `${object.name} declares no bulk write: load it through its ordinary writes`, { code: 'bulk.undeclared' });
  }
  if (object.writes!.risk === 'physical') throw new AppError('forbidden', 'a physical write is never loaded in bulk (47.7)', { code: 'bulk.physical' });
  const ctx = contextFor(deps, caller, connection, manifest, sandbox ? 'probe' : 'mutation');
  ctx.deadline = performance.now() + BULK_WALL_MS;
  ctx.signal = AbortSignal.any([caller.signal, AbortSignal.timeout(BULK_WALL_MS)]);
  const done = (out: { job?: string; state?: 'running' | 'done' | 'failed'; outcomes?: BulkOutcomeView[] }) => ({
    job: out.job ?? null, state: out.state ?? null, outcomes: out.outcomes ?? [], connectorVersion: manifest.identity.version,
  });

  if (input.step === 'check' || input.step === 'results') {
    if (bulk.job === undefined) throw new AppError('validation', 'this bulk write is a batch, not a job', { code: 'bulk.not_a_job' });
    return input.step === 'check' ? done({ job: input.job, state: await bulkCheck(ctx, bulk, input.job) })
      : done({ job: input.job, outcomes: await bulkResults(ctx, bulk, input.job) });
  }

  // The records, checked as ordinary writes are, before any is sent.
  if (!bulk.operations.includes(input.operation)) {
    throw new AppError('validation', `${object.name}'s bulk write does not ${input.operation}`, { code: 'bulk.operation_undeclared', details: { operation: input.operation } });
  }
  if (input.records.length > bulk.size) {
    throw new AppError('bounds', 'more records than the system takes at once', { code: 'bulk.size', details: { bound: 'writes.bulk.size', limit: bulk.size } });
  }
  if ((input.step === 'batch') !== (bulk.batch !== undefined)) {
    throw new AppError('validation', bulk.batch !== undefined ? 'this bulk write is a batch: send the records as one' : 'this bulk write is a job: start it',
      { code: input.step === 'batch' ? 'bulk.not_a_batch' : 'bulk.not_a_job' });
  }
  const refs = new Set<string>();
  const records: BulkRecord[] = input.records.map((r) => ({ ref: r.ref, identifier: r.identifier, values: r.values ?? {} }));
  for (const r of records) {
    if (refs.has(r.ref)) throw new AppError('validation', 'each record has its own reference', { code: 'bulk.ref_repeated' });
    refs.add(r.ref);
    if (input.operation !== 'create' && r.identifier === undefined) {
      throw new AppError('validation', 'an upsert or update names its record', { code: 'bulk.identifier_required', details: { ref: r.ref } });
    }
    for (const field of Object.keys(r.values)) {
      if (!object.fields.some((f) => f.name === field)) throw new AppError('validation', 'a record names a field the object does not have', { code: 'write.field_unknown', details: { field } });
    }
  }
  // The manifest's value check, record by record: a record it refuses is not sent.
  const refused = new Set<string>();
  const check = object.writes!.bounds.valueCheck;
  if (check !== undefined) {
    const compiled = compileExpression('write.valueCheck', 'cel', check.cel);
    for (const r of records) if (await compiled.evaluate({ values: r.values, prior: null }, ctx.now) !== true) refused.add(r.ref);
  }
  const sent = records.filter((r) => !refused.has(r.ref));
  const failedCheck: BulkOutcomeView[] = records.filter((r) => refused.has(r.ref))
    .map((r) => ({ ref: r.ref, outcome: 'failed', identifier: r.identifier ?? null, error: 'write.value_check' }));
  if (sent.length === 0) return done({ outcomes: failedCheck });
  if (input.step === 'batch') return done({ outcomes: [...failedCheck, ...await bulkBatch(ctx, bulk, input.operation, sent)] });
  return done({ job: await bulkStart(ctx, object, bulk, input.operation, sent), outcomes: failedCheck });
}
