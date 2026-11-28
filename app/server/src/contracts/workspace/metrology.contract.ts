// Measurement plans and runs (D315). A part plan holds a part type's nominal features (planes,
// holes, cylinders, spheres: position, direction, size, how far round them points are taken, and
// their tolerances), the datums a scan is aligned by (primary, secondary, tertiary) or the features
// a best fit uses, and the Import Silo source its results are written to as rows: objects the
// customer maps and links to the part, so Crons and Actions act on them. An assembly plan holds its
// two part plans, how each part sits in the assembly, and its fasteners, whose gaps and shims are
// written likewise.
//
// A run reads a part's scan (a point cloud in a media set, linked to the part) under the runner's
// own access, aligns it, measures each feature, and writes the rows. The run keeps counts only; a
// part's measured figures are in its Silo and in the run's reply, nowhere else. The deviation view
// works the alignment out again when opened, under the reader's access to the scan.

import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';
import { pipelineOutput } from './pipeline.contract.ts';

const CALLERS = ['gateway'] as const;
const vec = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const key = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'a key is lower case letters, digits and underscores, starting with a letter');
const positive = z.number().finite().positive();

export const nominalFeature = z.strictObject({
  key,
  kind: z.enum(['plane', 'hole', 'cylinder', 'sphere']),
  /** A point on the plane, the hole's centre at its surface, a point on the cylinder's axis, the sphere's centre. */
  position: vec,
  /** The plane's outward normal, the hole's axis out of the material, the cylinder's axis. */
  direction: vec.refine((v) => Math.hypot(...v) > 0, 'a direction is not zero'),
  diameter: positive.optional(),
  /** The plane's radius round its point, the hole's depth below its surface, the cylinder's half length. */
  extent: positive,
  /** How far off the nominal surface a point may be and still be taken for the feature. */
  window: positive,
  tolerances: z.strictObject({
    position: positive.optional(),
    size: z.strictObject({ minus: z.number().finite().min(0), plus: z.number().finite().min(0) }).optional(),
    form: positive.optional(),
    orientation: positive.optional(),
  }).optional(),
}).refine((f) => f.kind === 'plane' || f.diameter !== undefined, 'a hole, cylinder or sphere has a diameter');

const placement = z.strictObject({
  /** The part's frame in the assembly's: rows of a rotation matrix, and a translation. */
  rotation: z.tuple([vec, vec, vec]).default([[1, 0, 0], [0, 1, 0], [0, 0, 1]]),
  translation: vec.default([0, 0, 0]),
});

export const partPlan = z.strictObject({
  kind: z.literal('part'),
  features: z.array(nominalFeature).min(1).max(200).refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, 'each feature has its own key'),
  /** Datum feature keys: primary (a plane, hole or cylinder), secondary, and a tertiary where needed. */
  datums: z.array(key).min(2).max(3).optional(),
  /** Or a best fit on these features' locations (three at least): sphere centres, hole centres. */
  bestFit: z.array(key).min(3).max(50).optional(),
  output: pipelineOutput,
}).refine((p) => (p.datums === undefined) !== (p.bestFit === undefined), 'a plan aligns by its datums or by a best fit: one of them');

export const assemblyPlan = z.strictObject({
  kind: z.literal('assembly'),
  parts: z.tuple([
    z.strictObject({ planId: z.uuid(), placement }),
    z.strictObject({ planId: z.uuid(), placement }),
  ]),
  fasteners: z.array(z.strictObject({ key, position: vec, axis: vec })).min(1).max(200)
    .refine((fs) => new Set(fs.map((f) => f.key)).size === fs.length, 'each fastener has its own key'),
  /** Face points are taken within this radius of a fastener's axis and this depth of the interface. */
  radius: positive.default(6),
  depth: positive.default(2),
  /** The gap the design leaves, and the shim stock's step. */
  nominalGap: z.number().finite().min(0).default(0),
  shimStep: positive.default(0.1),
  output: pipelineOutput,
});

export const planDocument = z.discriminatedUnion('kind', [partPlan, assemblyPlan]);
export type PlanDocument = z.output<typeof planDocument>;
export type PartPlanDocument = z.output<typeof partPlan>;
export type AssemblyPlanDocument = z.output<typeof assemblyPlan>;

export const measurementPlanView = z.object({
  id: z.uuid(), name: z.string(), kind: z.enum(['part', 'assembly']), objectTypeId: z.uuid(), document: planDocument,
  ownerMembershipId: z.uuid(), lockVersion: z.int(), archivedAt: z.string().nullable(), createdAt: z.string(), updatedAt: z.string(),
});
export type MeasurementPlanView = z.infer<typeof measurementPlanView>;

const planBody = z.strictObject({
  name: z.string().trim().min(1).max(200),
  /** The part's type (a part plan), or the assembly's (an assembly plan). */
  objectTypeId: z.uuid(),
  document: planDocument,
});
const byPlan = z.strictObject({ planId: z.uuid() });
const scan = z.strictObject({ objectId: z.uuid(), mediaSetId: z.uuid(), itemId: z.uuid() });

export const createMeasurementPlan = defineContract({
  service: 'workspace', name: 'createMeasurementPlan', method: 'POST', path: '/v1/measurement-plans', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', body: planBody, response: measurementPlanView, status: 201,
});
export const listMeasurementPlans = defineContract({
  service: 'workspace', name: 'listMeasurementPlans', method: 'GET', path: '/v1/measurement-plans', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ objectTypeId: z.uuid().optional(), archived: z.enum(['true', 'false']).default('false') }),
  response: z.object({ plans: z.array(measurementPlanView) }),
});
export const getMeasurementPlan = defineContract({
  service: 'workspace', name: 'getMeasurementPlan', method: 'GET', path: '/v1/measurement-plans/:planId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byPlan, response: measurementPlanView,
});
export const saveMeasurementPlan = defineContract({
  service: 'workspace', name: 'saveMeasurementPlan', method: 'PUT', path: '/v1/measurement-plans/:planId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byPlan, body: planBody.extend({ lockVersion: z.int().min(1) }), response: measurementPlanView,
});
export const archiveMeasurementPlan = defineContract({
  service: 'workspace', name: 'archiveMeasurementPlan', method: 'POST', path: '/v1/measurement-plans/:planId/archive', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byPlan, response: measurementPlanView,
});

const check = z.object({ tolerance: z.enum(['position', 'size', 'form', 'orientation']), value: z.number(), limit: z.string(), ok: z.boolean() });
export const featureResult = z.object({
  key: z.string(), kind: z.enum(['plane', 'hole', 'cylinder', 'sphere']), status: z.enum(['measured', 'not_enough_points']), points: z.int(),
  offset: vec.nullable(), truePosition: z.number().nullable(), size: z.number().nullable(), form: z.number().nullable(), orientation: z.number().nullable(),
  checks: z.array(check), ok: z.boolean().nullable(),
});
export const gapResult = z.object({
  key: z.string(), status: z.enum(['measured', 'not_enough_points']), gap: z.number().nullable(), shim: z.number().nullable(), points: z.tuple([z.int(), z.int()]),
});

export const measurementRunView = z.object({
  id: z.uuid(), planId: z.uuid(), planVersion: z.int(), status: z.enum(['running', 'completed', 'failed']),
  measured: z.int().nullable(), passed: z.int().nullable(), failedChecks: z.int().nullable(), notMeasured: z.int().nullable(),
  siloFileId: z.uuid().nullable(), failure: z.string().nullable(), startedBy: z.uuid(), startedAt: z.string(), finishedAt: z.string().nullable(),
  /** In the reply of the run alone (the figures are written to the Silo, never kept here). */
  results: recordValue(z.array(featureResult)).optional(),
  gaps: recordValue(z.array(gapResult)).optional(),
  /** How the scan was aligned: the datum passes, or the best fit's residual. */
  alignment: z.object({ by: z.enum(['datums', 'best_fit']), passes: z.int().nullable(), residual: z.number().nullable() }).optional(),
});
export type MeasurementRunView = z.infer<typeof measurementRunView>;

/** A part's scan measured: aligned, each feature measured, the rows written to the plan's output. */
export const runMeasurement = defineContract({
  service: 'workspace', name: 'runMeasurement', method: 'POST', path: '/v1/measurement-plans/:planId/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params: byPlan,
  body: z.union([
    z.strictObject({ scan }),
    /** An assembly: each part's scan, in the plan's order. */
    z.strictObject({ scans: z.tuple([scan, scan]) }),
  ]),
  response: measurementRunView, status: 201,
});
export const listMeasurementRuns = defineContract({
  service: 'workspace', name: 'listMeasurementRuns', method: 'GET', path: '/v1/measurement-plans/:planId/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byPlan, response: z.object({ runs: z.array(measurementRunView) }),
});

/** Points the deviation view draws at most. */
export const VIEW_POINTS = 200_000;

/** A scan aligned to a part plan, thinned to draw, each point's deviation from its feature's nominal surface; worked out now, kept nowhere. */
export const readMeasurementView = defineContract({
  service: 'workspace', name: 'readMeasurementView', method: 'POST', path: '/v1/measurement-plans/:planId/views', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: byPlan, body: z.strictObject({ scan }),
  response: z.object({
    /** Positions as 32-bit floats relative to origin (little-endian, x y z), base64. */
    origin: vec,
    positions: recordValue(z.base64()),
    /** Each point's signed deviation, 32-bit floats; NaN where no feature took it. */
    deviations: recordValue(z.base64()),
    count: z.int(), total: z.int(),
    /** The largest tolerance of the plan's features: the colour scale's end. */
    scale: z.number(),
    features: z.array(nominalFeature),
  }),
  status: 201,
});
