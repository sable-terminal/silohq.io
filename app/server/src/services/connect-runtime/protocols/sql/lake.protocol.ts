// D326, stage 3: an Import Silo's rows kept in the customer's lake, read back by Silo itself. Each
// source file's rows of one object are one Parquet file in the Silo's files store,
// rows/<table>/<received ms>_<file id>.parquet (services/import-loader/lakeRows.service.ts). A read
// lists the object's files, leaves out whole files whose received time its received_at filters
// exclude, reads the rest, and computes the read's plan (filters, aggregates, sort, limit) over their
// rows here, as a residual plan is computed for any source. Bounded: a read takes at most
// LAKE_MAX_ROWS rows from the lake before its plan, or it is refused, saying so.

import type { ManifestObject } from '../../../../contracts/connect/manifest.contract.ts';
import type { PushdownSplit, StepFilter } from '../../../../contracts/connect/step.contract.ts';
import { readParquet } from '../../../../utils/columnar.util.ts';
import { AppError } from '../../../../utils/errors.util.ts';
import { applyResidual, checkDeadline, type ReadContext, type Row } from '../../engine.service.ts';

/** Rows one read takes from a lake before its plan is computed over them. */
export const LAKE_MAX_ROWS = 1_000_000;
const LAKE_FILE = /^rows\/(obj__[a-z0-9_]{1,59})\/(\d{13})_[0-9a-f-]{36}\.parquet$/;

/** Whether a file received at ms can hold rows the received_at filters keep. */
function mayHold(ms: number, filters: readonly StepFilter[], receivedField: string | undefined): boolean {
  if (receivedField === undefined) return true;
  return filters.filter((f) => f.field === receivedField && typeof f.value === 'string').every((f) => {
    const at = Date.parse(f.value as string);
    if (!Number.isFinite(at)) return true;
    // A file's rows all share its received time, to the millisecond its name keeps.
    switch (f.op) {
      case 'eq': return Math.floor(at) === ms;
      case 'gt': return ms + 1 > at;
      case 'gte': return ms + 1 > at;
      case 'lt': return ms < at;
      case 'lte': return ms <= at;
      default: return true;
    }
  });
}

/** The object's rows from the lake, by its fields' names, with the read's plan computed over them. */
export async function lakeRows(ctx: ReadContext, siloId: string, object: ManifestObject, native: PushdownSplit['native']): Promise<Row[]> {
  if (ctx.lakeFiles === undefined) throw new AppError('integrity', 'this read cannot reach the lake the Silo is kept in', { code: 'silo_store.unreachable' });
  if (object.source.kind !== 'sql') throw new AppError('integrity', 'an SQL object has an SQL source', { code: 'manifest.source_kind' });
  const files = ctx.lakeFiles(siloId);
  const table = object.source.table;
  const received = object.fields.find((f) => (f.column ?? f.name) === '_received_at')?.name;
  const paths = (await files.list(`rows/${table}`)).flatMap((path) => {
    const m = LAKE_FILE.exec(path);
    return m === null || m[1] !== table || !mayHold(Number(m[2]), native.filters, received) ? [] : [path];
  });
  const rows: Row[] = [];
  for (const path of paths) {
    checkDeadline(ctx);
    const read = await readParquet(await files.get(path));
    ctx.stats.pages += 1;
    for (const raw of read.rows) {
      if (rows.length >= LAKE_MAX_ROWS) {
        throw new AppError('bounds', `a read takes at most ${LAKE_MAX_ROWS} rows of the lake before its plan: narrow it by when the rows were received`, {
          code: 'silo_store.lake_rows', details: { bound: 'lake_rows', limit: LAKE_MAX_ROWS },
        });
      }
      rows.push(Object.fromEntries(object.fields.map((f) => [f.name, raw[f.column ?? f.name] ?? null])) as Row);
    }
  }
  ctx.stats.sourceRows += rows.length;
  return applyResidual(rows, native);
}
