// Spatial plans, 3D asset models and their anchors (spec 29.4, 29.5, 66.4; D208). A plan or
// model is a file imported into an Import Silo (asset_model or site_plan), registered for the
// canvas here by a holder of asset.upload who holds silo.import on its Silo:
//
// - A plan: PNG or JPEG, its size read from the file; SVG and PDF wait for the render
//   service to rasterise them. Or a DXF drawing (D355): drawn as the plan's image, its entities
//   listed (inserts with their attributes, text, points and the rest) so objects can be anchored
//   where the drawing places them. Georeferenced by three or more control points, or placed by
//   anchors. Its markings are at least its Silo's.
// - A model: a self-contained glTF 2.0 binary of at most 200 MB, its unlisted extensions
//   stripped and named, refused otherwise (asset_model_rejected, and nothing kept). Or an IFC
//   building model (D356), drawn as one: a node an element, named by its GlobalId.
// - An anchor places one object, or every object a CEL predicate matches, at plan pixels or
//   on a named model node; it needs clearance on the anchored type.
// - Purging a plan or a model (silo.purge), or the Silo file it came from, keeps the row as a
//   record, removes what was served and ends its anchors.

import { backgroundJobView } from '../workspace/backgroundJob.contract.ts';
import { z } from 'zod';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;
const id = z.uuid();
const instant = z.string();
const name = z.string().trim().min(1).max(200);

const controlPoint = z.strictObject({
  x: z.number().min(0), y: z.number().min(0), lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180),
});

/** A drawing a plan was registered from (D355): what it is, how it maps to the plan, and what was not drawn. */
export const drawingSummary = z.object({
  /** A DXF drawing (D355), or a DWG read by Silo's own reader (D360). */
  format: z.enum(['dxf', 'dwg']),
  /** $ACADVER: AC1009 (R12) to AC1032 (2018). */
  version: z.string(),
  units: z.object({ code: z.int(), name: z.string(), metres: z.number().nullable() }),
  /** Plan pixels from drawing coordinates: x = margin + (dx - minX) * scale, y = margin + (maxY - dy) * scale. */
  transform: z.object({ scale: z.number(), minX: z.number(), maxY: z.number(), margin: z.number() }),
  layers: z.array(z.object({ name: z.string(), colour: z.int(), visible: z.boolean(), frozen: z.boolean(), entities: z.int() })),
  /** Model-space entities listed, and block definitions. */
  entities: z.int(), blocks: z.int(),
  /** Entity types read and not drawn (a hatch, an image), with how many; entities in paper space; inserts of blocks the file does not define. */
  notDrawn: z.record(z.string(), z.int()), paperSpace: z.int(), missingBlocks: z.array(z.string()),
});
export type DrawingSummary = z.infer<typeof drawingSummary>;

export const spatialPlanView = z.object({
  id, siloId: id, siloFileId: id, name: z.string(), widthPx: z.int(), heightPx: z.int(),
  controlPoints: z.array(controlPoint).nullable(), markingIds: z.array(id), uploadedBy: id, uploadedAt: instant, purgedAt: instant.nullable(),
  /** An image, or a DXF (D355) or DWG (D360) drawing drawn as one. */
  source: z.enum(['raster', 'dxf', 'dwg']),
  drawing: drawingSummary.nullable(),
});
export type SpatialPlanView = z.infer<typeof spatialPlanView>;

/** A level of a model as it is served (29.5; D249): 0 the full model, then coarser ones. */
export const modelLevel = z.object({ level: z.int().min(0).max(2), bytes: z.int(), triangles: z.int(), ratio: z.number() });

export const assetModelView = z.object({
  id, siloId: id, siloFileId: id, name: z.string(), format: z.literal('gltf2_glb'), bytes: z.string(), nodeNames: z.array(z.string()),
  validationReport: z.record(z.string(), z.json()), markingIds: z.array(id), uploadedBy: id, uploadedAt: instant, purgedAt: instant.nullable(),
  /** The levels it is served at, full first (D249); one for a model registered before them, or one with nothing to simplify. */
  levels: z.array(modelLevel),
  /** Whether this build compressed it (meshopt), it came compressed, or neither. */
  compression: z.enum(['meshopt_applied', 'meshopt_kept', 'draco_kept', 'none']),
  /** A glTF binary, or an IFC model drawn as one (D356): a node an element, named by its GlobalId. */
  source: z.enum(['glb', 'ifc']),
  ifc: z.object({
    schema: z.string(), lengthUnit: z.string(),
    /** Elements read (spatial ones and spaces among them), elements drawn, and the count of each class. */
    elements: z.int(), drawn: z.int(), types: z.record(z.string(), z.int()),
    /** Geometry read and not drawn, by type; boolean results drawn as their first operand; openings not cut; elements with no body Silo can draw. */
    notDrawn: z.record(z.string(), z.int()), booleansUncut: z.int(), openingsUncut: z.int(), withoutBody: z.int(),
  }).nullable(),
});
export type AssetModelView = z.infer<typeof assetModelView>;

export const spatialAnchorView = z.object({
  id, planId: id.nullable(), assetModelId: id.nullable(), objectTypeId: id, objectRef: id.nullable(), matchRule: z.string().nullable(),
  planX: z.number().nullable(), planY: z.number().nullable(), modelNodeName: z.string().nullable(), createdBy: id, createdAt: instant,
});
export type SpatialAnchorView = z.infer<typeof spatialAnchorView>;

export const registerSpatialPlan = defineContract({
  service: 'canvas-layout', name: 'registerSpatialPlan', method: 'POST', path: '/v1/spatial-plans', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    siloFileId: id, name,
    /** Georeferencing: three or more plan pixels with their latitude and longitude. */
    controlPoints: z.array(controlPoint).min(3).max(50).optional(),
    /** Markings beyond the Silo's: a plan carries at least its Silo's. */
    markingIds: z.array(id).max(50).default([]),
  }),
  response: spatialPlanView,
  status: 201,
  // A drawing is read and drawn at registration (D355): a large one takes a while.
  timeoutMs: 120_000,
});

export const registerAssetModel = defineContract({
  service: 'canvas-layout', name: 'registerAssetModel', method: 'POST', path: '/v1/asset-models', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ siloFileId: id, name, markingIds: z.array(id).max(50).default([]) }),
  response: assetModelView,
  status: 201,
  // Checked, compressed and simplified to its levels at upload (29.5; D249): a large model takes a while.
  timeoutMs: 240_000,
});

/**
 * Background work (4 Dec 2026): a plan or a model checked now (its Silo file, its markings), read and drawn after the request
 * returns; it is listed among the spatial assets once its job is done.
 */
export const startSpatialPlanRegistration = defineContract({
  service: 'canvas-layout', name: 'startSpatialPlanRegistration', method: 'POST', path: '/v1/spatial-plan-jobs', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: registerSpatialPlan.body,
  response: z.object({ job: backgroundJobView }),
  status: 202,
});

export const startAssetModelRegistration = defineContract({
  service: 'canvas-layout', name: 'startAssetModelRegistration', method: 'POST', path: '/v1/asset-model-jobs', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: registerAssetModel.body,
  response: z.object({ job: backgroundJobView }),
  status: 202,
});

export const setSpatialAnchor = defineContract({
  service: 'canvas-layout', name: 'setSpatialAnchor', method: 'POST', path: '/v1/spatial-anchors', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    planId: id.optional(), assetModelId: id.optional(), objectTypeId: id,
    /** One object by its Silo identifier, or every object the predicate matches. */
    objectRef: id.optional(), matchRule: z.string().trim().min(1).max(1_000).optional(),
    planX: z.number().min(0).optional(), planY: z.number().min(0).optional(), modelNodeName: z.string().min(1).max(200).optional(),
  }).refine((b) => (b.planId === undefined) !== (b.assetModelId === undefined), 'a plan or a model')
    .refine((b) => (b.objectRef === undefined) !== (b.matchRule === undefined), 'one object or a predicate')
    .refine((b) => (b.planId !== undefined) === (b.planX !== undefined && b.planY !== undefined && b.modelNodeName === undefined)
      && (b.assetModelId !== undefined) === (b.modelNodeName !== undefined && b.planX === undefined && b.planY === undefined), 'plan pixels on a plan, a node on a model'),
  response: spatialAnchorView,
  status: 201,
});

export const removeSpatialAnchor = defineContract({
  service: 'canvas-layout', name: 'removeSpatialAnchor', method: 'POST', path: '/v1/spatial-anchors/:anchorId/remove', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ anchorId: id }),
  response: z.object({ id, removedAt: instant }),
});

export const purgeSpatialPlan = defineContract({
  service: 'canvas-layout', name: 'purgeSpatialPlan', method: 'POST', path: '/v1/spatial-plans/:planId/purge', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: id }),
  response: spatialPlanView,
});

export const purgeAssetModel = defineContract({
  service: 'canvas-layout', name: 'purgeAssetModel', method: 'POST', path: '/v1/asset-models/:assetModelId/purge', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ assetModelId: id }),
  response: assetModelView,
});

export const listSpatialAssets = defineContract({
  service: 'canvas-layout', name: 'listSpatialAssets', method: 'GET', path: '/v1/spatial-assets', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({}),
  response: z.object({
    plans: z.array(spatialPlanView), models: z.array(assetModelView), anchors: z.array(spatialAnchorView),
    /** Plans, models and anchors whose markings or anchored type the reader does not hold. */
    withheld: z.int().min(0),
  }),
});

/**
 * A plan's image for the canvas (29.4): the PNG or JPEG as it was registered, to a reader who
 * holds every marking on the plan; never an SVG or a PDF, which are served only once the
 * render service has rasterised them. A purged plan has no image.
 */
export const readSpatialPlanImage = defineContract({
  service: 'canvas-layout', name: 'readSpatialPlanImage', method: 'GET', path: '/v1/spatial-plans/:planId/image', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: id }),
  response: z.object({
    contentType: z.enum(['image/png', 'image/jpeg']), widthPx: z.int(), heightPx: z.int(), content: recordValue(z.base64()),
  }),
});

// ----------------------------------------------------------------------------- a drawing's entities (D355)

export const PLAN_ENTITY_KINDS = ['line', 'point', 'circle', 'arc', 'polyline', 'text', 'mtext', 'insert', 'dimension', 'ellipse', 'spline', 'solid', 'face'] as const;
export const PLAN_ENTITY_PAGE = 500;

export const planEntityView = z.object({
  index: z.int(), handle: z.string().nullable(), kind: z.enum(PLAN_ENTITY_KINDS), layer: z.string(),
  /** Drawn on the plan: false on a layer switched off or frozen. */
  visible: z.boolean(),
  block: z.string().nullable(), text: z.string().nullable(), attributes: z.record(z.string(), z.string()),
  /** Where it stands on the plan, in pixels, and in the drawing's own coordinates. */
  x: z.number(), y: z.number(), drawingX: z.number(), drawingY: z.number(),
});
export type PlanEntityView = z.infer<typeof planEntityView>;

const entityFilter = {
  kind: z.enum(PLAN_ENTITY_KINDS).optional(), layer: z.string().min(1).max(255).optional(), block: z.string().min(1).max(255).optional(),
};

/**
 * A drawing plan's entities (D355), to a reader who holds every marking on the plan: filtered by
 * kind, layer, block, and text or attribute value containing what is asked (ignoring case), a page
 * at a time.
 */
export const listSpatialPlanEntities = defineContract({
  service: 'canvas-layout', name: 'listSpatialPlanEntities', method: 'GET', path: '/v1/spatial-plans/:planId/entities', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: id }),
  query: z.strictObject({ ...entityFilter, text: z.string().min(1).max(200).optional(), page: z.coerce.number().int().min(0).default(0) }),
  response: z.object({ entities: z.array(planEntityView), total: z.int(), page: z.int(), pages: z.int() }),
});

export const ENTITY_ANCHOR_LIMIT = 5_000;

/**
 * Objects anchored where a drawing places them (D355): for each entity the filter keeps, its
 * value (an attribute's, its text, or its block's name) becomes an anchor at its place on the plan
 * for every object whose property equals that value (a predicate, `property == "value"`). A value
 * already anchored on the plan for the type is left as it is (so a repeat anchors nothing twice); a value found twice is anchored at
 * the first and named. Needs asset.upload and clearance on the type, and every marking on the plan.
 */
export const anchorSpatialPlanEntities = defineContract({
  service: 'canvas-layout', name: 'anchorSpatialPlanEntities', method: 'POST', path: '/v1/spatial-plans/:planId/entity-anchors', callers: CALLERS,
  // Repeating it anchors nothing twice: a value already anchored is left as it is.
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: id }),
  body: z.strictObject({
    objectTypeId: id,
    /** The property whose value the drawing names: its API name. */
    property: z.string().min(1).max(200),
    from: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('attribute'), tag: z.string().trim().min(1).max(255) }),
      z.strictObject({ kind: z.literal('text') }),
      z.strictObject({ kind: z.literal('block') }),
    ]),
    ...entityFilter,
  }),
  response: z.object({
    anchors: z.array(spatialAnchorView),
    /** Entities the filter kept with a value. */
    matched: z.int(),
    /** Values already anchored on this plan for the type. */
    existing: z.int(),
    /** Values not anchored, with why (the first 100). */
    skipped: z.array(z.object({ value: z.string(), reason: z.string() })),
  }),
  status: 201,
});

/**
 * Objects anchored on the parts of a model that name them (D356): for each node, its name (an IFC
 * element's GlobalId) or, on a model drawn from IFC, its element's tag or name, becomes an anchor on
 * that node for every object whose property equals it (`property == "value"`). A value already
 * anchored on the model for the type is left as it is; a value two nodes share is anchored on the
 * first and named. Needs asset.upload, clearance on the type, and every marking on the model.
 */
export const anchorAssetModelNodes = defineContract({
  service: 'canvas-layout', name: 'anchorAssetModelNodes', method: 'POST', path: '/v1/asset-models/:assetModelId/node-anchors', callers: CALLERS,
  // Repeating it anchors nothing twice: a value already anchored is left as it is.
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ assetModelId: id }),
  body: z.strictObject({
    objectTypeId: id, property: z.string().min(1).max(200),
    from: z.enum(['node', 'tag', 'name']).default('node'),
  }),
  response: z.object({ anchors: z.array(spatialAnchorView), matched: z.int(), existing: z.int(), skipped: z.array(z.object({ value: z.string(), reason: z.string() })) }),
  status: 201,
});

export const PLACEMENT_LIMIT = 20_000;

/**
 * Where objects stand on a plan (29.4): an anchor on the object itself first, then the first
 * anchor whose predicate it matches (in the order they were set), then, on a georeferenced
 * plan, its position fitted through the control points. The values are the caller's own
 * reading, used for this answer and never kept; what no rule places is named with why.
 */
export const placeOnSpatialPlan = defineContract({
  service: 'canvas-layout', name: 'placeOnSpatialPlan', method: 'POST', path: '/v1/spatial-plans/:planId/placements', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ planId: id }),
  body: z.strictObject({
    objectTypeId: id,
    objects: z.array(z.strictObject({ ref: id, values: recordValue(z.record(z.string(), z.json())) })).max(PLACEMENT_LIMIT),
    /** On a georeferenced plan: the property holding each object's WGS 84 position. */
    positionProperty: z.string().min(1).max(200).optional(),
  }),
  response: z.object({
    placements: z.array(z.object({ ref: id, x: z.number(), y: z.number(), by: z.enum(['anchor', 'predicate', 'georeference']), anchorId: id.nullable() })),
    notPlaced: z.array(z.object({ ref: id, reason: z.string() })),
  }),
  maxBodyBytes: 16 * 1024 * 1024,
});

/** A part of a model read for the canvas: at most this many bytes. */
export const MODEL_PART_BYTES = 4 * 1024 * 1024;

/**
 * A model for the 3D asset view (29.5; D228), read in parts from the offset asked for, at the
 * level asked for (D249: 0 the full model, then coarser ones): the checked .glb as it was
 * registered, to a reader who holds every marking on the model, each part checked again. A
 * purged model has nothing to read.
 */
export const readAssetModel = defineContract({
  service: 'canvas-layout', name: 'readAssetModel', method: 'GET', path: '/v1/asset-models/:assetModelId/model', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ assetModelId: id }),
  query: z.strictObject({ offset: z.coerce.number().int().min(0).default(0), level: z.coerce.number().int().min(0).max(2).default(0) }),
  response: z.object({ contentType: z.literal('model/gltf-binary'), level: z.int(), bytes: z.int(), offset: z.int(), content: recordValue(z.base64()) }),
});

/**
 * Which node of a model each object stands on (29.5): an anchor on the object itself first,
 * then the first anchor whose predicate it matches (in the order they were set). The values are
 * the caller's own reading, used for this answer and never kept; an object no anchor places
 * carries no state on the model, and is named with why.
 */
export const placeOnAssetModel = defineContract({
  service: 'canvas-layout', name: 'placeOnAssetModel', method: 'POST', path: '/v1/asset-models/:assetModelId/placements', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ assetModelId: id }),
  body: z.strictObject({
    objectTypeId: id,
    objects: z.array(z.strictObject({ ref: id, values: recordValue(z.record(z.string(), z.json())) })).max(PLACEMENT_LIMIT),
  }),
  response: z.object({
    placements: z.array(z.object({ ref: id, node: z.string(), by: z.enum(['anchor', 'predicate']), anchorId: id })),
    notPlaced: z.array(z.object({ ref: id, reason: z.string() })),
  }),
  maxBodyBytes: 16 * 1024 * 1024,
});
