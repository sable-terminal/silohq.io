// Spatial plans, 3D asset models and their anchors (spec 29.4, 29.5, 66.4; D208).
//
// A plan or model is a file a person imported into an Import Silo (content class site_plan or
// asset_model); registering it for the canvas reads the file itself from the Silo store:
// a plan's size from its PNG or JPEG header, a model checked as a self-contained glTF 2.0
// binary with its unlisted extensions stripped (the stripped copy is what is served, kept in
// the same Silo). The registrar holds asset.upload, silo.import and every marking on the Silo;
// the plan or model carries at least the Silo's markings. A rejected model is recorded
// (asset_model_rejected, with why) and nothing of it is kept.
//
// An anchor needs asset.upload and clearance on the type it anchors; a predicate is type
// checked against the type's properties. Reading lists only what the reader's markings allow,
// counting the rest. Purging (silo.purge, or the Silo file's own purge) keeps the row as the
// record, removes what was served and ends the anchors.
//
// The canvas reads a plan's image, and where the objects it holds stand on the plan, only with
// every marking on the plan; the values it sends to be placed are its own reading, used for
// that answer and never kept.
//
// An IFC building model registered as a model (D356) is read and drawn here (ifc.util.ts): a node
// an element, named by its GlobalId, written as the glTF binary that is checked and served like any
// model; its report says what it held and what it could not draw.
//
// A DXF drawing registered as a plan (D355) is read and drawn here (dxf.util.ts,
// drawingRaster.util.ts): the image and the drawing's entities are kept in the same Silo beside
// its file, and go when the plan is purged. Objects are anchored where the drawing places them by
// a predicate an anchor already holds (property == "value"), which placing reads by value.

import { enqueueJob, jobView, type JobHandler, type JobView } from '../jobs/jobs.service.ts';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  ENTITY_ANCHOR_LIMIT, MODEL_PART_BYTES, PLAN_ENTITY_PAGE, type AssetModelView, type DrawingSummary, type PlanEntityView, type SpatialAnchorView, type SpatialPlanView,
} from '../../contracts/canvas-layout/spatial.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import { objectKey, type ObjectKey, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import type { AssetModel, SpatialAnchor, SpatialPlan } from '../../models/clone/index.model.ts';
import { assetModelRepo, spatialAnchorRepo, spatialPlanRepo } from '../../repos/clone/index.repo.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { siloFileRepo, siloRepo } from '../../repos/siloes/index.repo.ts';
import { outboxRepo } from '../../repos/platform/outbox.repo.ts';
import type { StoredLedgerEntry } from '../../contracts/platform/purgeLedger.contract.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { checkGlb, fitGeoreference, rasterSize, readPosition } from '../../utils/spatialAsset.util.ts';
import { DxfError, flattenDrawing, isDxf, readDxf, type Drawing } from '../../utils/dxf.util.ts';
import { DwgError, dwgVersionOf, readDwg } from '../../utils/dwg.util.ts';
import { IfcError, ifcMeshes, isIfc, readIfc } from '../../utils/ifc.util.ts';
import { writeGlb } from '../../utils/glbWrite.util.ts';
import { augmentIfc, writeIfc, type IfcAdditions } from '../../utils/ifcWrite.util.ts';
import { readStep } from '../../utils/step.util.ts';
import { planTransform, rasteriseDrawing, toPlan, type PlanTransform } from '../../utils/drawingRaster.util.ts';
import { annotatedModel, modelLevels, modelTriangles, type ModelLevels } from './meshLevels.service.ts';
import { compileCel } from '../expression-evaluator/cel.service.ts';
import { access, demand, mainManifest, member, notFound, recordEvent, type Actor, type CanvasDeps, type Context } from './deps.service.ts';

export type SpatialDeps = CanvasDeps & {
  store?: ObjectStore | undefined;
  /** Background work (4 Dec 2026): looks for this service's jobs now, after one is recorded. */
  wake?: (() => void) | undefined;
};

const refused = (message: string, code: string, details: Record<string, string | number | boolean> = {}) => new AppError('validation', message, { code, details });
const asNumber = (v: string | null): number | null => (v === null ? null : Number(v));

export function planView(p: SpatialPlan): SpatialPlanView {
  return {
    id: p.id, siloId: p.siloId, siloFileId: p.siloFileId, name: p.name, widthPx: p.widthPx, heightPx: p.heightPx,
    controlPoints: p.controlPoints as SpatialPlanView['controlPoints'], markingIds: p.markingIds, uploadedBy: p.uploadedBy, uploadedAt: p.uploadedAt, purgedAt: p.purgedAt,
    source: p.sourceFormat, drawing: p.drawing as DrawingSummary | null,
  };
}

/** A model's levels as served (D249): from its report; a model registered before levels is served whole, as level 0. */
function levelsOf(m: AssetModel): AssetModelView['levels'] {
  const report = m.validationReport as { levelsOfDetail?: unknown; meshes?: number };
  if (Array.isArray(report.levelsOfDetail)) return report.levelsOfDetail as AssetModelView['levels'];
  return [{ level: 0, bytes: Number(m.bytes), triangles: 0, ratio: 1 }];
}

export function modelView(m: AssetModel): AssetModelView {
  const compression = (m.validationReport as { compression?: AssetModelView['compression'] }).compression ?? 'none';
  const ifc = (m.validationReport as { ifc?: AssetModelView['ifc'] }).ifc ?? null;
  return {
    source: ifc === null ? 'glb' : 'ifc', ifc,
    id: m.id, siloId: m.siloId, siloFileId: m.siloFileId, name: m.name, format: 'gltf2_glb', bytes: m.bytes, nodeNames: m.nodeNames,
    validationReport: m.validationReport as Record<string, never>, markingIds: m.markingIds, uploadedBy: m.uploadedBy, uploadedAt: m.uploadedAt, purgedAt: m.purgedAt,
    levels: levelsOf(m), compression,
  };
}

export function anchorView(a: SpatialAnchor): SpatialAnchorView {
  return {
    id: a.id, planId: a.planId, assetModelId: a.assetModelId, objectTypeId: a.objectTypeId, objectRef: a.objectRef, matchRule: a.matchRule,
    planX: asNumber(a.planX), planY: asNumber(a.planY), modelNodeName: a.modelNodeName, createdBy: a.createdBy, createdAt: a.createdAt,
  };
}

function storeOf(deps: SpatialDeps): ObjectStore {
  if (deps.store === undefined) throw new AppError('unavailable', 'this cell has no Silo store configured', { code: 'spatial.store_unavailable' });
  return deps.store;
}

/** Whether the actor satisfies every one of these markings. */
async function holdsAll(deps: SpatialDeps, ctx: Context, markingIds: readonly string[]): Promise<boolean> {
  if (markingIds.length === 0) return true;
  const answer = await deps.services.call(resolveAccess, { body: { markings: [...markingIds] } }, { request: ctx.request, correlationId: ctx.correlationId });
  return answer.decision === 'allow' && answer.markings.every((m) => m.satisfied) && answer.markings.length === new Set(markingIds).size;
}

/** The imported file, of the class asked for, in an open Import Silo; with the Silo's markings. */
async function importedFile(deps: SpatialDeps, ctx: Context, siloFileId: string, contentClass: 'site_plan' | 'asset_model') {
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const file = await siloFileRepo.findById(db, siloFileId);
    const silo = file === undefined ? undefined : await siloRepo.findById(db, file.siloId);
    const markings = silo === undefined ? [] : (await resourceMarkingRepo.markingsFor(db, 'silo', [silo.id])).map((m) => m.markingId);
    return { file, silo, markings };
  }, { readOnly: true });
  const { file, silo, markings } = found;
  if (file === undefined || silo === undefined || silo.kind !== 'import') throw notFound('Silo file', 'spatial.file_not_found');
  // Open as Import takes files: not being purged, not disabled.
  if (silo.status === 'purging' || silo.status === 'disabled' || silo.disabledAt !== null) throw new AppError('conflict', 'the Silo is not open', { code: 'spatial.silo_closed' });
  if (file.status === 'purged' || file.status === 'failed') throw new AppError('conflict', `the file is ${file.status}`, { code: 'spatial.file_unusable' });
  if (file.contentClass !== contentClass) {
    throw refused(`the file was imported as ${file.contentClass}, not ${contentClass}`, 'spatial.wrong_content_class', { contentClass: file.contentClass });
  }
  return { file, silo, markings };
}

/** asset.upload and silo.import (29.4), and every marking on the Silo (the plan carries them). */
async function mayUpload(deps: SpatialDeps, ctx: Context, siloMarkings: readonly string[], extra: readonly string[]): Promise<void> {
  await demand(deps, ctx, { permission: 'asset.upload' });
  await demand(deps, ctx, { permission: 'silo.import' });
  if (!await holdsAll(deps, ctx, [...siloMarkings, ...extra])) {
    throw new AppError('forbidden', 'you lack clearance for a marking on this Silo or asked for here', { code: 'spatial.not_cleared' });
  }
}

/** A drawing's entity as its plan keeps it (D355). */
interface StoredEntity {
  index: number; handle: string | null; kind: PlanEntityView['kind']; layer: string; visible: boolean; block: string | null; text: string | null;
  attributes: Record<string, string>; x: number; y: number; drawingX: number; drawingY: number;
}

/** A drawing, DXF (D355) or DWG (D360), read as one model. */
export function readDrawing(bytes: Buffer): { drawing: Drawing; format: 'dxf' | 'dwg' } {
  return dwgVersionOf(bytes) !== undefined ? { drawing: readDwg(bytes), format: 'dwg' } : { drawing: readDxf(bytes), format: 'dxf' };
}

/** A DXF or DWG drawing read and drawn as a plan's image, with its entities and summary (D355, D360). */
function drawPlan(bytes: Buffer): { png: Buffer; transform: PlanTransform; entities: StoredEntity[]; summary: DrawingSummary } {
  let drawing: Drawing;
  let format: 'dxf' | 'dwg';
  let flat: ReturnType<typeof flattenDrawing>;
  try {
    ({ drawing, format } = readDrawing(bytes));
    flat = flattenDrawing(drawing);
  } catch (error) {
    if (error instanceof DxfError || error instanceof DwgError) throw refused(`the drawing cannot be read: ${error.message}`, 'spatial_plan.drawing_unreadable');
    throw error;
  }
  if (flat.extent === null) throw refused('the drawing has nothing in model space to draw', 'spatial_plan.drawing_empty');
  const transform = planTransform(flat.extent);
  const perLayer = new Map<string, number>();
  for (const e of drawing.entities) perLayer.set(e.layer, (perLayer.get(e.layer) ?? 0) + 1);
  const entities = flat.entities.map((e): StoredEntity => {
    const [x, y] = toPlan(transform, e.at[0], e.at[1]);
    return { index: e.index, handle: e.handle, kind: e.kind, layer: e.layer, visible: e.visible, block: e.block, text: e.text, attributes: e.attributes, x, y, drawingX: e.at[0], drawingY: e.at[1] };
  });
  return {
    png: rasteriseDrawing(flat, transform), transform, entities,
    summary: {
      format, version: drawing.version, units: drawing.units,
      transform: { scale: transform.scale, minX: transform.minX, maxY: transform.maxY, margin: transform.margin },
      layers: [...drawing.layers.values()].map((l) => ({ name: l.name, colour: l.colour, visible: l.visible, frozen: l.frozen, entities: perLayer.get(l.name) ?? 0 })),
      entities: drawing.entities.length, blocks: drawing.blocks.size, notDrawn: drawing.skipped, paperSpace: drawing.paperSpace, missingBlocks: flat.missingBlocks,
    },
  };
}

export async function registerPlan(deps: SpatialDeps, ctx: Context, input: {
  siloFileId: string; name: string; controlPoints?: { x: number; y: number; lat: number; lon: number }[] | undefined; markingIds: string[];
}): Promise<SpatialPlanView> {
  const who = member(ctx);
  const { file, silo, markings } = await importedFile(deps, ctx, input.siloFileId, 'site_plan');
  await mayUpload(deps, ctx, markings, input.markingIds);
  const store = storeOf(deps);
  const bytes = await store.get('siloes', file.objectStoreKey as ObjectKey);
  const id = uuidv7();
  const raster = rasterSize(bytes);
  let size: { format: 'png' | 'jpeg' | 'dxf' | 'dwg'; width: number; height: number };
  let served: { image: string; drawingRef: string | null; drawing: DrawingSummary | null; entities: number };
  if (raster !== undefined) {
    size = raster;
    served = { image: file.objectStoreKey, drawingRef: null, drawing: null, entities: 0 };
  } else if (isDxf(bytes) || dwgVersionOf(bytes) !== undefined) {
    // A drawing (D355, D360): drawn as the plan's image, its entities kept to anchor by, both beside its file in the same Silo.
    const drawn = drawPlan(bytes);
    size = { format: drawn.summary.format, width: drawn.transform.width, height: drawn.transform.height };
    served = {
      image: objectKey.organisation(who.organisationId, 'silo', silo.id, 'site-plans', `${id}.png`),
      drawingRef: objectKey.organisation(who.organisationId, 'silo', silo.id, 'site-plans', `${id}.entities`), drawing: drawn.summary, entities: drawn.entities.length,
    };
    await store.put('siloes', served.image as ObjectKey, drawn.png, 'image/png');
    await store.put('siloes', served.drawingRef as ObjectKey, gzipSync(JSON.stringify({ entities: drawn.entities })), 'application/gzip');
  } else {
    // SVG and PDF are rasterised by the render service and never served as they are (29.4, 41).
    throw new AppError('conflict', 'only a PNG, JPEG, DXF or DWG plan is served; an SVG or PDF waits for the render service to rasterise it', {
      code: 'spatial_plan.raster_unavailable', details: { contentType: file.contentType },
    });
  }
  const kept = served.drawingRef === null ? [] : [served.image, served.drawingRef];
  try {
    for (const point of input.controlPoints ?? []) {
      if (point.x > size.width || point.y > size.height) throw refused('a control point lies outside the plan', 'spatial_plan.control_point_outside');
    }
    const markingIds = [...new Set([...markings, ...input.markingIds])].sort();
    const plan = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const row = await spatialPlanRepo.insert(db, {
        id, organisationId: who.organisationId, siloId: silo.id, siloFileId: file.id, rasterTilesetRef: served.image, name: input.name,
        widthPx: size.width, heightPx: size.height, controlPoints: (input.controlPoints ?? null) as never, markingIds, uploadedBy: who.membershipId,
        sourceFormat: size.format === 'dxf' || size.format === 'dwg' ? size.format : 'raster', drawingRef: served.drawingRef, drawing: served.drawing as never,
      });
      await recordEvent(db, who, ctx.correlationId, {
        event: 'spatial_plan_uploaded', resource: { type: 'spatial_plan', id: row.id },
        detail: {
          silo_id: silo.id, silo_file_id: file.id, format: size.format, width_px: size.width, height_px: size.height, georeferenced: input.controlPoints !== undefined,
          markings: markingIds.length, ...(served.drawing === null ? {} : { entities: served.entities, not_drawn: Object.values(served.drawing.notDrawn).reduce((a, b) => a + b, 0) }),
        },
      });
      return row;
    });
    return planView(plan);
  } catch (error) {
    for (const key of kept) await store.purge('siloes', key as ObjectKey).catch(() => undefined);
    throw error;
  }
}

export async function registerModel(deps: SpatialDeps, ctx: Context, input: { siloFileId: string; name: string; markingIds: string[] }): Promise<AssetModelView> {
  const who = member(ctx);
  const { file, silo, markings } = await importedFile(deps, ctx, input.siloFileId, 'asset_model');
  await mayUpload(deps, ctx, markings, input.markingIds);
  const store = storeOf(deps);
  let checked: ReturnType<typeof checkGlb>;
  let ifc: AssetModelView['ifc'] = null;
  try {
    let bytes = await store.get('siloes', file.objectStoreKey as ObjectKey);
    if (isIfc(bytes)) {
      // An IFC model (D356): drawn as a glTF binary, a node an element named by its GlobalId.
      const converted = await ifcModel(bytes);
      bytes = converted.glb;
      ifc = converted.summary;
    }
    checked = checkGlb(bytes);
  } catch (error) {
    if (error instanceof AppError && error.code === 'asset_model.rejected') {
      // Recorded with why; nothing of the model is kept here (the Silo file stays the person's to purge).
      await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordEvent(db, who, ctx.correlationId, {
        event: 'asset_model_rejected', resource: { type: 'silo', id: silo.id },
        detail: { silo_file_id: file.id, reason: String(error.details['reason'] ?? 'invalid') },
      }));
    }
    throw error;
  }
  const id = uuidv7();
  // Compressed where it is not, and simplified to its levels (29.5; D249). A model glTF Transform
  // cannot read, though the check passed it, is served as checked, whole.
  let levels: ModelLevels;
  try {
    levels = await modelLevels(checked.glb);
  } catch (error) {
    deps.logger.warn('a checked model could not be simplified; it is served whole', { event: 'canvas.model_levels_failed', organisationId: who.organisationId,
      resourceId: id, ...(error instanceof Error ? { reason: error.message.slice(0, 200) } : {}) });
    levels = { levels: [{ level: 0, glb: checked.glb, triangles: 0, ratio: 1 }], compression: 'none' };
  }
  // What is served: each level, in the same Silo, beside its file (the full model under the model's own key).
  const served = levels.levels.map((l) => l.level === 0
    ? objectKey.organisation(who.organisationId, 'silo', silo.id, 'asset-models', id)
    : objectKey.organisation(who.organisationId, 'silo', silo.id, 'asset-models', `${id}.lod${l.level}`));
  const report = {
    ...checked.report, compression: levels.compression, ...(ifc === null ? {} : { ifc }),
    levelsOfDetail: levels.levels.map((l) => ({ level: l.level, bytes: l.glb.length, triangles: l.triangles, ratio: l.ratio })),
  };
  const full = levels.levels[0]!.glb;
  const markingIds = [...new Set([...markings, ...input.markingIds])].sort();
  try {
    for (const [i, l] of levels.levels.entries()) await store.put('siloes', served[i]!, l.glb, 'model/gltf-binary');
    const model = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
      const row = await assetModelRepo.insert(db, {
        id, organisationId: who.organisationId, siloId: silo.id, siloFileId: file.id, name: input.name, bytes: String(full.length),
        lodRefs: served, validationReport: report as never, nodeNames: checked.nodeNames, markingIds, uploadedBy: who.membershipId,
      });
      await recordEvent(db, who, ctx.correlationId, {
        event: 'asset_model_uploaded', resource: { type: 'asset_model', id },
        detail: {
          silo_id: silo.id, silo_file_id: file.id, bytes: full.length, nodes: checked.report.nodes, meshes: checked.report.meshes,
          extensions_stripped: checked.report.extensionsStripped.join(',').slice(0, 200), markings: markingIds.length,
          levels: levels.levels.length, compression: levels.compression,
        },
      });
      return row;
    });
    return modelView(model);
  } catch (error) {
    for (const key of served) await store.purge('siloes', key).catch(() => undefined);
    throw error;
  }
}

/** An IFC model as the glTF binary Silo serves (D356), with what it held and what it could not draw. */
async function ifcModel(bytes: Buffer): Promise<{ glb: Buffer; summary: NonNullable<AssetModelView['ifc']> }> {
  let read: ReturnType<typeof readIfc>;
  let geometry: ReturnType<typeof ifcMeshes>;
  try {
    read = readIfc(bytes);
    geometry = ifcMeshes(read.step, read.model);
  } catch (error) {
    if (error instanceof IfcError) throw new AppError('validation', `the IFC model cannot be read: ${error.message}`, { code: 'asset_model.rejected', details: { reason: 'ifc_unreadable' } });
    throw error;
  }
  if (geometry.meshes.length === 0) {
    throw new AppError('validation', 'the IFC model has no element Silo can draw', { code: 'asset_model.rejected', details: { reason: 'ifc_nothing_drawn' } });
  }
  const glb = await writeGlb(geometry.meshes.map((m) => ({
    name: m.element.globalId,
    extras: { ifcType: m.element.type, name: m.element.name, tag: m.element.tag, storey: m.element.storey },
    primitives: m.primitives,
  })), 'Silo IFC reader');
  const types: Record<string, number> = {};
  for (const e of read.model.elements) types[e.type] = (types[e.type] ?? 0) + 1;
  return {
    glb,
    summary: {
      schema: read.model.schema, lengthUnit: read.model.lengthUnit.name, elements: read.model.elements.length, drawn: geometry.meshes.length, types,
      notDrawn: geometry.notDrawn, booleansUncut: geometry.booleansUncut, openingsUncut: geometry.openingsUncut, withoutBody: geometry.elementsWithout,
    },
  };
}

export async function setAnchor(deps: SpatialDeps, ctx: Context, input: {
  planId?: string | undefined; assetModelId?: string | undefined; objectTypeId: string; objectRef?: string | undefined; matchRule?: string | undefined;
  planX?: number | undefined; planY?: number | undefined; modelNodeName?: string | undefined;
}): Promise<SpatialAnchorView> {
  const who = member(ctx);
  await demand(deps, ctx, { permission: 'asset.upload' });
  const seen = await access(deps, ctx, { objectTypes: [input.objectTypeId] });
  const type = seen.objectTypes.find((t) => t.id === input.objectTypeId);
  if (seen.decision !== 'allow' || type === undefined || !type.visible) {
    throw new AppError('forbidden', 'anchoring needs clearance on the anchored type', { code: 'spatial.not_cleared' });
  }
  if (input.matchRule !== undefined) {
    const manifest = await mainManifest(deps, ctx);
    const objectType = manifest.objectTypes.find((t) => t.id === input.objectTypeId);
    if (objectType === undefined) throw notFound('object type', 'spatial.object_type_unknown');
    compileCel(input.matchRule, Object.fromEntries(objectType.properties.map((p) => [p.apiName, 'dyn' as const])));
  }
  const anchor = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const target = await liveTarget(db, input);
    if (input.planId !== undefined) {
      const plan = target as SpatialPlan;
      if (input.planX! > plan.widthPx || input.planY! > plan.heightPx) throw refused('the anchor lies outside the plan', 'spatial.anchor_outside');
    } else if (!(target as AssetModel).nodeNames.includes(input.modelNodeName!)) {
      throw refused('the model has no node of that name', 'spatial.node_unknown', { node: input.modelNodeName! });
    }
    const row = await spatialAnchorRepo.insert(db, {
      id: uuidv7(), organisationId: who.organisationId, planId: input.planId ?? null, assetModelId: input.assetModelId ?? null, objectTypeId: input.objectTypeId,
      objectRef: input.objectRef ?? null, matchRule: input.matchRule ?? null, planX: input.planX === undefined ? null : String(input.planX),
      planY: input.planY === undefined ? null : String(input.planY), modelNodeName: input.modelNodeName ?? null, createdBy: who.membershipId,
    });
    await recordEvent(db, who, ctx.correlationId, {
      event: 'spatial_anchor_set', resource: { type: 'spatial_anchor', id: row.id },
      detail: {
        target_kind: input.planId !== undefined ? 'plan' : 'asset_model', target_id: (input.planId ?? input.assetModelId)!, object_type_id: input.objectTypeId,
        by: input.objectRef !== undefined ? 'object' : 'predicate',
      },
    });
    return row;
  });
  return anchorView(anchor);
}

async function liveTarget(db: Queryable, input: { planId?: string | undefined; assetModelId?: string | undefined }): Promise<SpatialPlan | AssetModel> {
  const target = input.planId !== undefined ? await spatialPlanRepo.findById(db, input.planId) : await assetModelRepo.findById(db, input.assetModelId!);
  if (target === undefined) throw notFound(input.planId !== undefined ? 'plan' : 'model', 'spatial.target_not_found');
  if (target.purgedAt !== null) throw new AppError('conflict', 'it has been purged', { code: 'spatial.purged' });
  return target;
}

export async function removeAnchor(deps: SpatialDeps, ctx: Context, anchorId: string): Promise<{ id: string; removedAt: string }> {
  const who = member(ctx);
  await demand(deps, ctx, { permission: 'asset.upload' });
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const anchor = await spatialAnchorRepo.findById(db, anchorId);
    if (anchor === undefined) throw notFound('anchor', 'spatial.anchor_not_found');
    if (anchor.removedAt !== null) return { id: anchor.id, removedAt: anchor.removedAt };
    const removedAt = new Date().toISOString();
    await spatialAnchorRepo.update(db, anchorId, { removedAt });
    await recordEvent(db, who, ctx.correlationId, {
      event: 'spatial_anchor_removed', resource: { type: 'spatial_anchor', id: anchorId },
      detail: { target_kind: anchor.planId !== null ? 'plan' : 'asset_model', target_id: (anchor.planId ?? anchor.assetModelId)!, reason: 'removed' },
    });
    return { id: anchorId, removedAt };
  });
}

/**
 * Purges a plan or model: its row stays as the record, what was served goes (a model's checked
 * copy; a drawing plan's image and entities; an image plan is served from its Silo file, which goes
 * with that file's own purge), and its anchors end. Also reached by the Silo file's purge
 * (purgeSpatialForFiles).
 */
async function purgeTarget(db: Queryable, who: Actor, correlationId: string, target: { kind: 'plan'; row: SpatialPlan } | { kind: 'model'; row: AssetModel }, reason: string,
  ledger = true): Promise<string[]> {
  const at = new Date().toISOString();
  const ended = await spatialAnchorRepo.endFor(db, target.kind === 'plan' ? { planId: target.row.id } : { assetModelId: target.row.id }, at);
  if (target.kind === 'plan') {
    await spatialPlanRepo.update(db, target.row.id, { purgedAt: at });
  } else {
    await assetModelRepo.update(db, target.row.id, { purgedAt: at });
  }
  await recordEvent(db, who, correlationId, {
    event: target.kind === 'plan' ? 'spatial_plan_purged' : 'asset_model_purged', resource: { type: target.kind === 'plan' ? 'spatial_plan' : 'asset_model', id: target.row.id },
    detail: { silo_id: target.row.siloId, silo_file_id: target.row.siloFileId, anchors_ended: ended.length, reason },
  });
  // The purge ledger (8.2; D251): kept outside this database, so a restore purges again what came back.
  if (ledger) {
    await outboxRepo.recordPurge(db, { organisationId: who.organisationId, correlationId, entry: target.kind === 'plan'
      ? { kind: 'spatial', planId: target.row.id } : { kind: 'spatial', assetModelId: target.row.id } });
  }
  return target.kind === 'model' ? target.row.lodRefs : servedFor(target.row);
}

/** What a plan serves of its own: a drawing's image and entities (D355); nothing for an image served from its Silo file. */
const servedFor = (plan: SpatialPlan): string[] => (plan.drawingRef === null ? [] : [plan.rasterTilesetRef, plan.drawingRef]);

/**
 * Replays plan and model purges from the purge ledger after a restore (spec 8.2, 12.5; D251):
 * each purged again (anchors ended, a model's served levels removed) where the restore holds it
 * live; skipped where it does not. Recorded as a replay, with no new ledger entry.
 */
export async function replaySpatial(deps: SpatialDeps, entries: readonly StoredLedgerEntry[]): Promise<{ replayed: number; skipped: number }> {
  const control = deps.databases.pool('control');
  let replayed = 0;
  let skipped = 0;
  for (const stored of entries) {
    const e = stored.entry;
    if (e.kind !== 'spatial') { skipped += 1; continue; }
    const request = { organisationId: stored.organisationId };
    const who: Actor = { organisationId: stored.organisationId, request, membershipId: undefined, servicePrincipalId: undefined };
    const served = await inTransaction(control, request, async (db) => {
      if (e.planId !== undefined) {
        const plan = await spatialPlanRepo.findById(db, e.planId);
        return plan === undefined || plan.purgedAt !== null ? undefined : await purgeTarget(db, who, stored.correlationId, { kind: 'plan', row: plan }, 'replayed', false);
      }
      const model = e.assetModelId === undefined ? undefined : await assetModelRepo.findById(db, e.assetModelId);
      return model === undefined || model.purgedAt !== null ? undefined : await purgeTarget(db, who, stored.correlationId, { kind: 'model', row: model }, 'replayed', false);
    });
    if (served === undefined) { skipped += 1; continue; }
    for (const key of served) await storeOf(deps).purge('siloes', key as ObjectKey).catch(() => undefined);
    replayed += 1;
  }
  return { replayed, skipped };
}

export async function purgePlan(deps: SpatialDeps, ctx: Context, planId: string): Promise<SpatialPlanView> {
  const who = member(ctx);
  await demand(deps, ctx, { permission: 'silo.purge' });
  let served: string[] = [];
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const plan = await spatialPlanRepo.findById(db, planId);
    if (plan === undefined) throw notFound('plan', 'spatial.target_not_found');
    if (plan.purgedAt === null) served = await purgeTarget(db, who, ctx.correlationId, { kind: 'plan', row: plan }, 'requested');
    return (await spatialPlanRepo.findById(db, planId))!;
  });
  for (const key of served) await storeOf(deps).purge('siloes', key as ObjectKey);
  return planView(row);
}

export async function purgeModel(deps: SpatialDeps, ctx: Context, assetModelId: string): Promise<AssetModelView> {
  const who = member(ctx);
  await demand(deps, ctx, { permission: 'silo.purge' });
  let served: string[] = [];
  const row = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const model = await assetModelRepo.findById(db, assetModelId);
    if (model === undefined) throw notFound('model', 'spatial.target_not_found');
    if (model.purgedAt === null) served = await purgeTarget(db, who, ctx.correlationId, { kind: 'model', row: model }, 'requested');
    return (await assetModelRepo.findById(db, assetModelId))!;
  });
  for (const key of served) await storeOf(deps).purge('siloes', key as ObjectKey);
  return modelView(row);
}

/**
 * A Silo file's purge reaches the plans and models registered from it (66.4, 70): called by
 * the Silo purge in its own transaction. Returns the served objects to remove from the store.
 */
export async function purgeSpatialForFiles(db: Queryable, who: Actor, correlationId: string, siloFileIds: readonly string[]): Promise<{ plans: number; models: number; served: string[] }> {
  if (siloFileIds.length === 0) return { plans: 0, models: 0, served: [] };
  const plans = await spatialPlanRepo.liveForFiles(db, siloFileIds);
  const models = await assetModelRepo.liveForFiles(db, siloFileIds);
  const served: string[] = [];
  for (const plan of plans) served.push(...await purgeTarget(db, who, correlationId, { kind: 'plan', row: plan }, 'silo_purge'));
  for (const model of models) served.push(...await purgeTarget(db, who, correlationId, { kind: 'model', row: model }, 'silo_purge'));
  return { plans: plans.length, models: models.length, served };
}

export async function listAssets(deps: SpatialDeps, ctx: Context) {
  member(ctx);
  const { plans, models, anchors } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    plans: await spatialPlanRepo.listLive(db), models: await assetModelRepo.listLive(db), anchors: await spatialAnchorRepo.listLive(db),
  }), { readOnly: true });
  const markings = [...new Set([...plans.flatMap((p) => p.markingIds), ...models.flatMap((m) => m.markingIds)])];
  const types = [...new Set(anchors.map((a) => a.objectTypeId))];
  const answer = markings.length + types.length === 0 ? undefined
    : await deps.services.call(resolveAccess, { body: { markings, objectTypes: types } }, { request: ctx.request, correlationId: ctx.correlationId });
  const allowed = answer === undefined || answer.decision === 'allow';
  const held = new Set(answer?.markings.filter((m) => m.satisfied).map((m) => m.id) ?? []);
  const visible = new Set(answer?.objectTypes.filter((t) => t.visible).map((t) => t.id) ?? []);
  const shownPlans = plans.filter((p) => allowed && p.markingIds.every((m) => held.has(m)));
  const shownModels = models.filter((m) => allowed && m.markingIds.every((x) => held.has(x)));
  const targets = new Set([...shownPlans.map((p) => p.id), ...shownModels.map((m) => m.id)]);
  const shownAnchors = anchors.filter((a) => targets.has((a.planId ?? a.assetModelId)!) && visible.has(a.objectTypeId));
  return {
    plans: shownPlans.map(planView), models: shownModels.map(modelView), anchors: shownAnchors.map(anchorView),
    withheld: plans.length - shownPlans.length + models.length - shownModels.length + anchors.length - shownAnchors.length,
  };
}

/** A plan the reader may see: live, and every marking on it held. */
export async function readablePlan(deps: SpatialDeps, ctx: Context, planId: string): Promise<SpatialPlan> {
  member(ctx);
  const plan = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => spatialPlanRepo.findById(db, planId), { readOnly: true });
  if (plan === undefined) throw notFound('plan', 'spatial.target_not_found');
  if (plan.purgedAt !== null) throw new AppError('conflict', 'it has been purged', { code: 'spatial.purged' });
  if (!await holdsAll(deps, ctx, plan.markingIds)) throw new AppError('forbidden', 'you lack clearance for a marking on this plan', { code: 'spatial.not_cleared' });
  return plan;
}

export async function readPlanImage(deps: SpatialDeps, ctx: Context, planId: string) {
  const plan = await readablePlan(deps, ctx, planId);
  const bytes = await storeOf(deps).get('siloes', plan.rasterTilesetRef as ObjectKey);
  const size = rasterSize(bytes);
  if (size === undefined) throw new AppError('conflict', 'the plan has no raster to serve', { code: 'spatial_plan.raster_unavailable' });
  return { contentType: size.format === 'png' ? 'image/png' as const : 'image/jpeg' as const, widthPx: plan.widthPx, heightPx: plan.heightPx, content: bytes.toString('base64') };
}

/** A model the reader may see: live, and every marking on it held. */
export async function readableModel(deps: SpatialDeps, ctx: Context, assetModelId: string): Promise<AssetModel> {
  member(ctx);
  const model = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => assetModelRepo.findById(db, assetModelId), { readOnly: true });
  if (model === undefined) throw notFound('model', 'spatial.target_not_found');
  if (model.purgedAt !== null) throw new AppError('conflict', 'it has been purged', { code: 'spatial.purged' });
  if (!await holdsAll(deps, ctx, model.markingIds)) throw new AppError('forbidden', 'you lack clearance for a marking on this model', { code: 'spatial.not_cleared' });
  return model;
}

/** A part of the checked model at a level, from the offset asked for (29.5; D228, D249). */
export async function readModelPart(deps: SpatialDeps, ctx: Context, assetModelId: string, offset: number, level = 0) {
  const model = await readableModel(deps, ctx, assetModelId);
  const levels = levelsOf(model);
  const at = levels.find((l) => l.level === level);
  const served = model.lodRefs[level];
  if (at === undefined || served === undefined) {
    if (level > 0) throw refused('the model has no such level', 'asset_model.level_unavailable', { levels: levels.length });
    throw new AppError('conflict', 'the model has nothing to serve', { code: 'asset_model.unavailable' });
  }
  const bytes = at.bytes;
  if (offset >= bytes) throw refused('the model ends before that offset', 'asset_model.offset_out_of_range', { bytes });
  const end = Math.min(offset + MODEL_PART_BYTES, bytes) - 1;
  const part = await storeOf(deps).getRange('siloes', served as ObjectKey, offset, end);
  return { contentType: 'model/gltf-binary' as const, level, bytes, offset, content: part.toString('base64') };
}

const PREDICATE_BOUNDS = { steps: 10_000, timeMs: 10 };

/** A predicate that only compares a property with a string (property == "value"), as anchoring from a drawing writes them (D355). */
const EQUALITY = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*==\s*("(?:[^"\\]|\\.)*")\s*$/;
export function equalityRule(rule: string): { property: string; value: string } | undefined {
  const m = EQUALITY.exec(rule);
  if (m === null) return undefined;
  try {
    const value = JSON.parse(m[2]!) as unknown;
    return typeof value === 'string' ? { property: m[1]!, value } : undefined;
  } catch {
    return undefined;
  }
}
/** A rule placing every object whose property equals the value: a CEL string literal, as JSON writes one. */
export const equalityRuleFor = (property: string, value: string): string => `${property} == ${JSON.stringify(value)}`;

/**
 * The anchor that places an object: its own first, then the first predicate it matches, in the
 * order set. A predicate that only compares a property with a string is looked up by the value
 * (a drawing anchors thousands at once); the rest are evaluated, in order, before it.
 */
async function anchorMatcher(deps: SpatialDeps, ctx: Context, objectTypeId: string, anchors: readonly SpatialAnchor[])
  : Promise<(object: { ref: string; values: Record<string, unknown> }) => { anchor: SpatialAnchor; by: 'anchor' | 'predicate' } | undefined> {
  const byObject = new Map(anchors.filter((a) => a.objectRef !== null).map((a) => [a.objectRef!, a]));
  const ruled = anchors.filter((a) => a.matchRule !== null);
  let names: string[] = [];
  if (ruled.length > 0) {
    const manifest = await mainManifest(deps, ctx);
    names = manifest.objectTypes.find((t) => t.id === objectTypeId)?.properties.map((p) => p.apiName) ?? [];
  }
  const known = new Set(names);
  // property -> value -> the first such anchor, with its place among the predicates.
  const byValue = new Map<string, Map<string, { anchor: SpatialAnchor; order: number }>>();
  const general: { anchor: SpatialAnchor; order: number; holds: (values: Record<string, unknown>) => boolean }[] = [];
  const types = Object.fromEntries(names.map((n) => [n, 'dyn' as const]));
  ruled.forEach((anchor, order) => {
    const equal = equalityRule(anchor.matchRule!);
    if (equal !== undefined) {
      // A rule over a property the type no longer has places nothing.
      if (!known.has(equal.property)) return;
      const values = byValue.get(equal.property) ?? new Map<string, { anchor: SpatialAnchor; order: number }>();
      if (!values.has(equal.value)) values.set(equal.value, { anchor, order });
      byValue.set(equal.property, values);
      return;
    }
    try {
      const compiled = compileCel(anchor.matchRule!, types);
      general.push({
        anchor, order,
        holds: (values: Record<string, unknown>) => {
          try {
            // A property the reader may not see arrives absent, so a predicate over it places nothing.
            return compiled.evaluate(Object.fromEntries(names.map((n) => [n, values[n] ?? null])), PREDICATE_BOUNDS) === true;
          } catch {
            return false;
          }
        },
      });
    } catch {
      // A rule the type no longer satisfies (a property retired since) places nothing.
    }
  });
  return (object) => {
    const own = byObject.get(object.ref);
    if (own !== undefined) return { anchor: own, by: 'anchor' };
    let best: { anchor: SpatialAnchor; order: number } | undefined;
    for (const [property, values] of byValue) {
      const value = object.values[property];
      const hit = typeof value === 'string' ? values.get(value) : undefined;
      if (hit !== undefined && (best === undefined || hit.order < best.order)) best = hit;
    }
    const matched = general.find((p) => (best === undefined || p.order < best.order) && p.holds(object.values));
    const found = matched ?? best;
    return found === undefined ? undefined : { anchor: found.anchor, by: 'predicate' };
  };
}

/** The reader may see objects of the type, or is refused. */
async function mustSeeType(deps: SpatialDeps, ctx: Context, objectTypeId: string): Promise<void> {
  const seen = await access(deps, ctx, { objectTypes: [objectTypeId] });
  const type = seen.objectTypes.find((t) => t.id === objectTypeId);
  if (seen.decision !== 'allow' || type === undefined || !type.visible) {
    throw new AppError('forbidden', 'you may not see objects of that type', { code: 'spatial.not_cleared' });
  }
}

/** Which node of a model each object stands on (29.5; D228). */
export async function placeOnModel(deps: SpatialDeps, ctx: Context, assetModelId: string, input: {
  objectTypeId: string; objects: { ref: string; values: Record<string, unknown> }[];
}) {
  const model = await readableModel(deps, ctx, assetModelId);
  await mustSeeType(deps, ctx, input.objectTypeId);
  const anchors = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => spatialAnchorRepo.liveOnModel(db, model.id, input.objectTypeId), { readOnly: true });
  const match = await anchorMatcher(deps, ctx, input.objectTypeId, anchors);
  const nodes = new Set(model.nodeNames);
  const placements: { ref: string; node: string; by: 'anchor' | 'predicate'; anchorId: string }[] = [];
  const notPlaced: { ref: string; reason: string }[] = [];
  for (const object of input.objects) {
    const found = match(object);
    if (found === undefined) { notPlaced.push({ ref: object.ref, reason: 'no anchor places it on this model' }); continue; }
    if (!nodes.has(found.anchor.modelNodeName!)) { notPlaced.push({ ref: object.ref, reason: `the model has no node named ${found.anchor.modelNodeName}` }); continue; }
    placements.push({ ref: object.ref, node: found.anchor.modelNodeName!, by: found.by, anchorId: found.anchor.id });
  }
  return { placements, notPlaced };
}

export async function placeOnPlan(deps: SpatialDeps, ctx: Context, planId: string, input: {
  objectTypeId: string; objects: { ref: string; values: Record<string, unknown> }[]; positionProperty?: string | undefined;
}) {
  const plan = await readablePlan(deps, ctx, planId);
  await mustSeeType(deps, ctx, input.objectTypeId);
  const anchors = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => spatialAnchorRepo.liveOnPlan(db, plan.id, input.objectTypeId), { readOnly: true });
  const match = await anchorMatcher(deps, ctx, input.objectTypeId, anchors);
  const fit = input.positionProperty === undefined || plan.controlPoints === null ? undefined
    : fitGeoreference(plan.controlPoints as { x: number; y: number; lat: number; lon: number }[]);
  const placements: { ref: string; x: number; y: number; by: 'anchor' | 'predicate' | 'georeference'; anchorId: string | null }[] = [];
  const notPlaced: { ref: string; reason: string }[] = [];
  for (const object of input.objects) {
    const found = match(object);
    if (found !== undefined) { placements.push({ ref: object.ref, x: Number(found.anchor.planX), y: Number(found.anchor.planY), by: found.by, anchorId: found.anchor.id }); continue; }
    if (fit === undefined) {
      notPlaced.push({ ref: object.ref, reason: plan.controlPoints === null || input.positionProperty === undefined ? 'no anchor places it' : 'the plan\'s control points do not fix a position' });
      continue;
    }
    const point = readPosition(object.values[input.positionProperty!]);
    if (point === undefined) { notPlaced.push({ ref: object.ref, reason: 'no anchor places it, and it has no position Silo can read' }); continue; }
    const at = fit(point);
    if (at.x < 0 || at.y < 0 || at.x > plan.widthPx || at.y > plan.heightPx) { notPlaced.push({ ref: object.ref, reason: 'its position lies outside the plan' }); continue; }
    placements.push({ ref: object.ref, x: at.x, y: at.y, by: 'georeference', anchorId: null });
  }
  return { placements, notPlaced };
}

// ----------------------------------------------------------------------------- a drawing's entities (D355)

type EntityFilter = { kind?: PlanEntityView['kind'] | undefined; layer?: string | undefined; block?: string | undefined; text?: string | undefined };

async function drawingEntities(deps: SpatialDeps, plan: SpatialPlan): Promise<StoredEntity[]> {
  if (plan.drawingRef === null) throw refused('the plan was registered from an image, not a drawing', 'spatial_plan.not_a_drawing');
  const raw = await storeOf(deps).get('siloes', plan.drawingRef as ObjectKey);
  return (JSON.parse(gunzipSync(raw).toString('utf8')) as { entities: StoredEntity[] }).entities;
}

/** Whether an entity passes the filter: layer and block names compared as CAD compares them, ignoring case. */
function kept(e: StoredEntity, f: EntityFilter): boolean {
  const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();
  if (f.kind !== undefined && e.kind !== f.kind) return false;
  if (f.layer !== undefined && !same(e.layer, f.layer)) return false;
  if (f.block !== undefined && !same(e.block, f.block)) return false;
  if (f.text !== undefined) {
    const wanted = f.text.toLowerCase();
    if (![e.text, ...Object.values(e.attributes)].some((v) => v !== null && v.toLowerCase().includes(wanted))) return false;
  }
  return true;
}

export async function listPlanEntities(deps: SpatialDeps, ctx: Context, planId: string, query: EntityFilter & { page: number }) {
  const plan = await readablePlan(deps, ctx, planId);
  const all = (await drawingEntities(deps, plan)).filter((e) => kept(e, query));
  const pages = Math.max(1, Math.ceil(all.length / PLAN_ENTITY_PAGE));
  const entities: PlanEntityView[] = all.slice(query.page * PLAN_ENTITY_PAGE, (query.page + 1) * PLAN_ENTITY_PAGE);
  return { entities, total: all.length, page: query.page, pages };
}

export async function anchorPlanEntities(deps: SpatialDeps, ctx: Context, planId: string, input: {
  objectTypeId: string; property: string; from: { kind: 'attribute'; tag: string } | { kind: 'text' } | { kind: 'block' };
  kind?: PlanEntityView['kind'] | undefined; layer?: string | undefined; block?: string | undefined;
}) {
  const who = member(ctx);
  await demand(deps, ctx, { permission: 'asset.upload' });
  const plan = await readablePlan(deps, ctx, planId);
  const seen = await access(deps, ctx, { objectTypes: [input.objectTypeId] });
  const type = seen.objectTypes.find((t) => t.id === input.objectTypeId);
  if (seen.decision !== 'allow' || type === undefined || !type.visible) {
    throw new AppError('forbidden', 'anchoring needs clearance on the anchored type', { code: 'spatial.not_cleared' });
  }
  const manifest = await mainManifest(deps, ctx);
  const objectType = manifest.objectTypes.find((t) => t.id === input.objectTypeId);
  if (objectType === undefined) throw notFound('object type', 'spatial.object_type_unknown');
  if (!objectType.properties.some((p) => p.apiName === input.property) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input.property)) {
    throw refused('the type has no property of that name', 'spatial.property_unknown', { property: input.property });
  }
  compileCel(equalityRuleFor(input.property, ''), Object.fromEntries(objectType.properties.map((p) => [p.apiName, 'dyn' as const])));

  const valueOf = (e: StoredEntity): string | null => {
    const raw = input.from.kind === 'text' ? e.text : input.from.kind === 'block' ? e.block
      : Object.entries(e.attributes).find(([tag]) => tag.toLowerCase() === (input.from as { tag: string }).tag.toLowerCase())?.[1] ?? null;
    const value = raw?.replace(/\s+/g, ' ').trim() ?? '';
    return value === '' ? null : value;
  };
  const entities = (await drawingEntities(deps, plan)).filter((e) => kept(e, input)).flatMap((e) => {
    const value = valueOf(e);
    return value === null ? [] : [{ e, value }];
  });
  const skipped: { value: string; reason: string }[] = [];
  const skip = (value: string, reason: string) => { if (skipped.length < 100) skipped.push({ value, reason }); };

  const result = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const live = await liveTarget(db, { planId }) as SpatialPlan;
    const already = new Set((await spatialAnchorRepo.liveOnPlan(db, live.id, input.objectTypeId)).flatMap((a) => {
      const equal = a.matchRule === null ? undefined : equalityRule(a.matchRule);
      return equal !== undefined && equal.property === input.property ? [equal.value] : [];
    }));
    const placed = new Set<string>();
    let existing = 0;
    const rows: SpatialAnchor[] = [];
    for (const { e, value } of entities) {
      if (already.has(value)) { existing += 1; continue; }
      if (placed.has(value)) { skip(value, 'the drawing names it more than once: anchored at the first'); continue; }
      if (e.x < 0 || e.y < 0 || e.x > live.widthPx || e.y > live.heightPx) { skip(value, 'it stands outside the plan'); continue; }
      if (rows.length >= ENTITY_ANCHOR_LIMIT) { skip(value, `past the ${ENTITY_ANCHOR_LIMIT} anchors one request sets`); continue; }
      placed.add(value);
      rows.push(await spatialAnchorRepo.insert(db, {
        id: uuidv7(), organisationId: who.organisationId, planId: live.id, assetModelId: null, objectTypeId: input.objectTypeId, objectRef: null,
        matchRule: equalityRuleFor(input.property, value), planX: String(e.x), planY: String(e.y), modelNodeName: null, createdBy: who.membershipId,
      }));
    }
    if (rows.length > 0) {
      await recordEvent(db, who, ctx.correlationId, {
        event: 'spatial_anchors_from_drawing', resource: { type: 'spatial_plan', id: live.id },
        detail: { object_type_id: input.objectTypeId, property: input.property, from: input.from.kind, anchors: rows.length, existing, matched: entities.length },
      });
    }
    return { rows, existing };
  });
  return { anchors: result.rows.map(anchorView), matched: entities.length, existing: result.existing, skipped };
}

// ----------------------------------------------------------------------------- a model's parts (D356)

/** A served model's nodes: each name, and the extras an IFC model's carry (its element's class, name, tag and storey). */
export async function modelNodes(deps: SpatialDeps, model: AssetModel): Promise<{ name: string; extras: Record<string, unknown> }[]> {
  const served = model.lodRefs[0];
  if (served === undefined) return model.nodeNames.map((name) => ({ name, extras: {} }));
  const glb = await storeOf(deps).get('siloes', served as ObjectKey);
  const length = glb.readUInt32LE(12);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + length)) as { nodes?: { name?: string; extras?: Record<string, unknown> }[] };
  return (json.nodes ?? []).flatMap((n) => (typeof n.name === 'string' && n.name !== '' ? [{ name: n.name, extras: n.extras ?? {} }] : []));
}

export async function anchorModelNodes(deps: SpatialDeps, ctx: Context, assetModelId: string, input: { objectTypeId: string; property: string; from: 'node' | 'tag' | 'name' }) {
  const who = member(ctx);
  await demand(deps, ctx, { permission: 'asset.upload' });
  const model = await readableModel(deps, ctx, assetModelId);
  const seen = await access(deps, ctx, { objectTypes: [input.objectTypeId] });
  const type = seen.objectTypes.find((t) => t.id === input.objectTypeId);
  if (seen.decision !== 'allow' || type === undefined || !type.visible) {
    throw new AppError('forbidden', 'anchoring needs clearance on the anchored type', { code: 'spatial.not_cleared' });
  }
  const manifest = await mainManifest(deps, ctx);
  const objectType = manifest.objectTypes.find((t) => t.id === input.objectTypeId);
  if (objectType === undefined) throw notFound('object type', 'spatial.object_type_unknown');
  if (!objectType.properties.some((p) => p.apiName === input.property) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input.property)) {
    throw refused('the type has no property of that name', 'spatial.property_unknown', { property: input.property });
  }
  if (input.from !== 'node' && (model.validationReport as { ifc?: unknown }).ifc === undefined) {
    throw refused('only a model drawn from IFC knows its parts\' tags and names', 'asset_model.not_ifc');
  }
  const nodes = (await modelNodes(deps, model)).flatMap((n) => {
    const raw = input.from === 'node' ? n.name : n.extras[input.from];
    const value = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    return value === '' ? [] : [{ node: n.name, value }];
  });
  const skipped: { value: string; reason: string }[] = [];
  const skip = (value: string, reason: string) => { if (skipped.length < 100) skipped.push({ value, reason }); };
  const result = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const live = await liveTarget(db, { assetModelId }) as AssetModel;
    const already = new Set((await spatialAnchorRepo.liveOnModel(db, live.id, input.objectTypeId)).flatMap((a) => {
      const equal = a.matchRule === null ? undefined : equalityRule(a.matchRule);
      return equal !== undefined && equal.property === input.property ? [equal.value] : [];
    }));
    const placed = new Set<string>();
    let existing = 0;
    const rows: SpatialAnchor[] = [];
    for (const { node, value } of nodes) {
      if (already.has(value)) { existing += 1; continue; }
      if (placed.has(value)) { skip(value, 'two parts carry it: anchored on the first'); continue; }
      if (rows.length >= ENTITY_ANCHOR_LIMIT) { skip(value, `past the ${ENTITY_ANCHOR_LIMIT} anchors one request sets: ask again for the rest`); continue; }
      placed.add(value);
      rows.push(await spatialAnchorRepo.insert(db, {
        id: uuidv7(), organisationId: who.organisationId, planId: null, assetModelId: live.id, objectTypeId: input.objectTypeId, objectRef: null,
        matchRule: equalityRuleFor(input.property, value), planX: null, planY: null, modelNodeName: node, createdBy: who.membershipId,
      }));
    }
    if (rows.length > 0) {
      await recordEvent(db, who, ctx.correlationId, {
        event: 'spatial_anchors_from_model', resource: { type: 'asset_model', id: live.id },
        detail: { object_type_id: input.objectTypeId, property: input.property, from: input.from, anchors: rows.length, existing, matched: nodes.length },
      });
    }
    return { rows, existing };
  });
  return { anchors: result.rows.map(anchorView), matched: nodes.length, existing: result.existing, skipped };
}

/**
 * A drawing plan's drawing as the canvas exports it (D355): read again from its Silo file, with
 * the transform from its coordinates to the plan's pixels.
 */
export async function planDrawing(deps: SpatialDeps, ctx: Context, plan: SpatialPlan): Promise<{ drawing: Drawing; transform: PlanTransform } | undefined> {
  if (plan.sourceFormat === 'raster' || plan.drawing === null) return undefined;
  const file = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => siloFileRepo.findById(db, plan.siloFileId), { readOnly: true });
  if (file === undefined || file.status === 'purged') return undefined;
  const summary = plan.drawing as DrawingSummary;
  return {
    drawing: readDrawing(await storeOf(deps).get('siloes', file.objectStoreKey as ObjectKey)).drawing,
    transform: { ...summary.transform, width: plan.widthPx, height: plan.heightPx },
  };
}

/**
 * A model as IFC, with Silo's property sets (D356): a model drawn from an IFC file is that file,
 * unchanged, with them added; any other model is written as IFC4 from its parts' triangles.
 */
export async function modelIfc(deps: SpatialDeps, ctx: Context, model: AssetModel, additions: IfcAdditions, name: string, at: Date): Promise<Buffer> {
  if ((model.validationReport as { ifc?: unknown }).ifc !== undefined) {
    const file = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => siloFileRepo.findById(db, model.siloFileId), { readOnly: true });
    if (file !== undefined && file.status !== 'purged') {
      const source = (await storeOf(deps).get('siloes', file.objectStoreKey as ObjectKey)).toString('latin1');
      return Buffer.from(augmentIfc(source, readStep(source), additions, name, at), 'latin1');
    }
  }
  const served = model.lodRefs[0];
  if (served === undefined) throw new AppError('conflict', 'the model has nothing to serve', { code: 'asset_model.unavailable' });
  const parts = await modelTriangles(await storeOf(deps).get('siloes', served as ObjectKey));
  return Buffer.from(writeIfc({ name, parts: parts.map((p) => ({ ...p, globalId: /^[0-9A-Za-z_$]{22}$/.test(p.name) ? p.name : undefined })), additions, at }), 'latin1');
}

/** A model as a glTF binary, each part that objects stand on tinted by their worst state and naming them, the stamp in its asset (D357). */
export async function modelGlb(deps: SpatialDeps, model: AssetModel, stamp: readonly string[], parts: ReadonlyMap<string, { label: string; state: string }[]>): Promise<Buffer> {
  const served = model.lodRefs[0];
  if (served === undefined) throw new AppError('conflict', 'the model has nothing to serve', { code: 'asset_model.unavailable' });
  return annotatedModel(await storeOf(deps).get('siloes', served as ObjectKey), { stamp, parts });
}

// ----------------------------------------------------------------------------- background work (4 Dec 2026)
// A plan's drawing and a model's conversion take a while (D355, D356): checked now, read and drawn as a job, as the person
// who registered it, and listed among the spatial assets once done.

export const SPATIAL_JOBS = { plan: 'spatial_plan_register', model: 'asset_model_register' } as const;

type PlanInput = { siloFileId: string; name: string; controlPoints?: { x: number; y: number; lat: number; lon: number }[] | undefined; markingIds: string[] };
type ModelInput = { siloFileId: string; name: string; markingIds: string[] };

export async function startPlan(deps: SpatialDeps, ctx: Context, input: PlanInput): Promise<{ job: JobView }> {
  const who = member(ctx);
  const { markings } = await importedFile(deps, ctx, input.siloFileId, 'site_plan');
  await mayUpload(deps, ctx, markings, input.markingIds);
  const job = await inTransaction(deps.databases.pool('control'), who.request, (db) => enqueueJob(db, who.request, {
    kind: SPATIAL_JOBS.plan, service: 'canvas-layout',
    subject: {
      siloFileId: input.siloFileId, name: input.name, markingIds: JSON.stringify(input.markingIds),
      ...(input.controlPoints === undefined ? {} : { controlPoints: JSON.stringify(input.controlPoints) }),
    },
  }));
  deps.wake?.();
  return { job: jobView(job) };
}

export async function startModel(deps: SpatialDeps, ctx: Context, input: ModelInput): Promise<{ job: JobView }> {
  const who = member(ctx);
  const { markings } = await importedFile(deps, ctx, input.siloFileId, 'asset_model');
  await mayUpload(deps, ctx, markings, input.markingIds);
  const job = await inTransaction(deps.databases.pool('control'), who.request, (db) => enqueueJob(db, who.request, {
    kind: SPATIAL_JOBS.model, service: 'canvas-layout', subject: { siloFileId: input.siloFileId, name: input.name, markingIds: JSON.stringify(input.markingIds) },
  }));
  deps.wake?.();
  return { job: jobView(job) };
}

/** The plan's and the model's jobs: registered as they always are, as the person who asked. */
export function spatialJobs(deps: SpatialDeps): JobHandler[] {
  const asked = (run: Parameters<JobHandler['run']>[0]): Context => ({ request: run.ctx.request, correlationId: run.ctx.correlationId, caller: 'canvas-layout' });
  const refs = (run: Parameters<JobHandler['run']>[0]) => run.job.subject as Record<string, string>;
  return [
    {
      kind: SPATIAL_JOBS.plan,
      async run(run) {
        const r = refs(run);
        const plan = await registerPlan(deps, asked(run), {
          siloFileId: r['siloFileId']!, name: r['name']!, markingIds: JSON.parse(r['markingIds'] ?? '[]') as string[],
          ...(r['controlPoints'] === undefined ? {} : { controlPoints: JSON.parse(r['controlPoints']) as PlanInput['controlPoints'] }),
        });
        return { planId: plan.id };
      },
    },
    {
      kind: SPATIAL_JOBS.model,
      async run(run) {
        const r = refs(run);
        const model = await registerModel(deps, asked(run), { siloFileId: r['siloFileId']!, name: r['name']!, markingIds: JSON.parse(r['markingIds'] ?? '[]') as string[] });
        return { modelId: model.id };
      },
    },
  ];
}
