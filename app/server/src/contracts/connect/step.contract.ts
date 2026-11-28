// A plan step against one source object: what the planner asks connect-runtime to read,
// and what the pushdown compiler splits into the part the source computes (native) and
// the part the engine computes after, bounded (residual). Field names are the manifest's.

import { z } from 'zod';
import { isSpatialOp, spatialOperand, takesList } from '../../utils/spatialFilter.util.ts';
import { FIXED_UNITS } from '../../utils/timeSeries.util.ts';
import { AGGREGATE_FUNCTIONS, FILTER_OPS } from './manifest.contract.ts';

const name = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
const scalar = z.union([z.string().max(4_096), z.number(), z.boolean()]);

export const stepFilter = z.strictObject({
  field: name,
  op: z.enum(FILTER_OPS),
  /** A scalar; a non-empty list for in; absent for is_null and is_not_null; a spatial operator's operand (D310: a shape's GeoJSON text may be long). */
  value: z.union([scalar, z.array(scalar).min(1).max(1_000), z.string().max(200_000)]).optional(),
}).superRefine((f, ctx) => {
  const list = Array.isArray(f.value);
  if ((f.op === 'is_null' || f.op === 'is_not_null') !== (f.value === undefined)) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'a null check has no value; every other operator has one' });
  } else if (isSpatialOp(f.op)) {
    const checked = spatialOperand(f.op, f.value);
    if (typeof checked === 'string') ctx.addIssue({ code: 'custom', path: ['value'], message: checked });
  } else if ((f.op === 'in') !== list && f.value !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'in takes a list; every other operator a scalar' });
  } else if (typeof f.value === 'string' && f.value.length > 4_096) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'a value is at most 4,096 characters' });
  }
});
export { takesList };
export type StepFilter = z.infer<typeof stepFilter>;

export const stepSort = z.strictObject({ field: name, direction: z.enum(['asc', 'desc']).default('asc') });
export type StepSort = z.infer<typeof stepSort>;

/**
 * D311: records grouped by the time window their timestamp falls in, as well as by groupBy. Each
 * window starts on a multiple of its width from the Unix epoch in UTC (weeks on Mondays), so a
 * window is the same whoever computes it, the source or Silo; its start, in epoch milliseconds,
 * is the group's value under `as`. A timestamp without an offset is UTC.
 */
export const stepWindow = z.strictObject({
  field: name,
  every: z.int().min(1).max(100_000),
  unit: z.enum(FIXED_UNITS),
  as: name,
});
export type StepWindow = z.infer<typeof stepWindow>;

export const stepAggregate = z.strictObject({
  groupBy: z.array(name).max(10).default([]),
  window: stepWindow.optional(),
  measures: z.array(z.strictObject({
    fn: z.enum(AGGREGATE_FUNCTIONS),
    /** Absent only for count, which counts rows. */
    field: name.optional(),
    as: name,
  })).min(1).max(20),
}).superRefine((a, ctx) => {
  a.measures.forEach((m, i) => {
    if (m.fn !== 'count' && m.field === undefined) ctx.addIssue({ code: 'custom', path: ['measures', i, 'field'], message: `${m.fn} needs a field` });
  });
  const names = [...a.groupBy, ...a.measures.map((m) => m.as), ...(a.window === undefined ? [] : [a.window.as])];
  if (new Set(names).size !== names.length) ctx.addIssue({ code: 'custom', path: ['measures'], message: 'each group and measure has its own name' });
});
export type StepAggregate = z.infer<typeof stepAggregate>;

export const planStep = z.strictObject({
  object: name,
  /** The fields to return; all when absent. Ignored with an aggregate. */
  fields: z.array(name).min(1).max(2_000).optional(),
  filters: z.array(stepFilter).max(50).default([]),
  sort: z.array(stepSort).max(10).default([]),
  limit: z.int().min(1).max(1_000_000).optional(),
  aggregate: stepAggregate.optional(),
});
export type PlanStep = z.output<typeof planStep>;
export type PlanStepInput = z.input<typeof planStep>;

/** What the source computes and what the engine computes after it. */
export const pushdownSplit = z.object({
  native: z.object({
    filters: z.array(stepFilter),
    sort: z.array(stepSort),
    limit: z.int().nullable(),
    aggregate: stepAggregate.nullable(),
  }),
  residual: z.object({
    filters: z.array(stepFilter),
    sort: z.array(stepSort),
    limit: z.int().nullable(),
    aggregate: stepAggregate.nullable(),
  }),
});
export type PushdownSplit = z.infer<typeof pushdownSplit>;
