// ENG-611: a watch replayed against history (contracts/scheduler/cron.contract.ts replayWatch). The set is run as it stood at
// each instant, oldest first (the executor reads its type as of then from the Warehouse's history), and a result condition
// judged there as a run would judge it: any records, none, a count crossed since the instant before, or records that differ
// from the instant before. Only instants within the history held are replayed (from where it begins to where the Warehouse
// last caught up, as warehouse-schema says); the rest are counted as outside. Read as the caller; nothing is kept. No
// history held, or an instant the executor refuses (a set it cannot read as of an instant), makes it unavailable, saying why.

import { createHash } from 'node:crypto';
import { runObjectSet, RUN_TIMEOUT_MS } from '../../contracts/executor/result.contract.ts';
import { warehouseCoverage } from '../../contracts/warehouse/read.contract.ts';
import type { SetDefinition } from '../../contracts/ontology/objectSet.contract.ts';
import type { resultCondition } from '../../contracts/scheduler/cron.contract.ts';
import type { RequestContext } from '../../infra/postgres.infra.ts';
import type { z } from 'zod';
import type { SchedulerDeps } from './deps.service.ts';

type ResultCondition = z.infer<typeof resultCondition>;
type Replayed = { outcome: 'replayed'; points: { at: string; records: number; met: boolean }[]; met: number; outside: number; held: { from: string; to: string } }
  | { outcome: 'unavailable'; code: string; reason: string };

/** Whether a result condition holds at an instant, against the instant before (none for the first). */
export function judge(condition: ResultCondition, now: { total: number; digest: string }, before: { total: number; digest: string } | undefined): boolean {
  switch (condition.operator) {
    case 'returned_rows': return now.total > 0;
    case 'returned_none': return now.total === 0;
    case 'count_crossed': {
      const side = (count: number) => (condition.direction === 'above' ? count > condition.threshold! : count < condition.threshold!);
      return side(now.total) && (before === undefined || !side(before.total));
    }
    case 'differs_from_previous': return before !== undefined && before.digest !== now.digest;
  }
}

export async function replayWatch(deps: Pick<SchedulerDeps, 'services'>, ctx: { request: RequestContext; correlationId: string },
  input: { definition: SetDefinition; condition: ResultCondition; at: readonly string[] }): Promise<Replayed> {
  const d = input.definition;
  const typeId = d.kind === 'filter' && 'objectTypeId' in d.base ? d.base.objectTypeId : d.kind === 'explicit' ? d.objectTypeId : undefined;
  if (typeId === undefined) {
    return { outcome: 'unavailable', code: 'plan.as_of_unsupported', reason: 'a set walked over links, or over an interface, is not answered as it stood at an instant' };
  }
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  let coverage: { types: { objectTypeId: string; watermark: string; historyFrom: string }[] };
  try {
    coverage = await deps.services.call(warehouseCoverage, { body: { objectTypeIds: [typeId] } }, options);
  } catch {
    return { outcome: 'unavailable', code: 'plan.as_of_unavailable', reason: 'the Warehouse that holds history could not be reached' };
  }
  const held = coverage.types.find((t) => t.objectTypeId === typeId);
  if (held === undefined) return { outcome: 'unavailable', code: 'plan.as_of_unavailable', reason: 'Silo holds no history of these records (they are not kept in a Warehouse)' };
  const [from, to] = [Date.parse(held.historyFrom), Date.parse(held.watermark)];
  const asked = [...new Set(input.at)].sort((a, b) => Date.parse(a) - Date.parse(b));
  const within = asked.filter((at) => Date.parse(at) >= from && Date.parse(at) <= to);
  if (within.length === 0) {
    return { outcome: 'unavailable', code: 'plan.as_of_unavailable', reason: `Silo holds history of these records only from ${held.historyFrom} to ${held.watermark}` };
  }
  const points: { at: string; records: number; met: boolean }[] = [];
  let before: { total: number; digest: string } | undefined;
  for (const at of within) {
    const out = await deps.services.call(runObjectSet, { body: { definition: input.definition, asOf: at, select: [], trigger: 'cron_run', useCache: false } },
      { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: RUN_TIMEOUT_MS });
    if (out.outcome === 'refusal') return { outcome: 'unavailable', code: out.refusal.code, reason: out.refusal.reason };
    const ids = out.result.kind === 'objects' ? out.result.page.objects.map((o) => o.id).sort() : [];
    const now = { total: out.result.total, digest: createHash('sha256').update(JSON.stringify({ total: out.result.total, ids })).digest('hex') };
    points.push({ at, records: now.total, met: judge(input.condition, now, before) });
    before = now;
  }
  return { outcome: 'replayed', points, met: points.filter((p) => p.met).length, outside: asked.length - within.length, held: { from: held.historyFrom, to: held.watermark } };
}
