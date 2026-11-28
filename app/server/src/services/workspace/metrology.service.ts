// Measurement plans and runs (D315). A plan is the geometry of a design (a part's nominal features,
// datums and tolerances; an assembly's parts and fasteners) and where results go: written under
// pipeline.save, read and run by any member. A run reads each scan under the runner's own access
// (the media item must be a point cloud linked to the part, and theirs to open), aligns it
// (metrology.util.ts), measures, and writes the results as CSV rows into the plan's Import Silo
// source, as a pipeline writes its output: objects the customer maps and links to the part. The
// output Silo must carry every marking the scans carry (never a declassification), and writing
// into it needs silo.import there, as any upload does. The run keeps counts; the figures are in
// the Silo and in the reply. The deviation view aligns again when opened; nothing is kept.

import { listObjectMedia, openMediaItem } from '../../contracts/files/media.contract.ts';
import { checkFilesSilo, uploadFile } from '../../contracts/siloes/import.contract.ts';
import {
  planDocument, VIEW_POINTS, type AssemblyPlanDocument, type MeasurementPlanView, type MeasurementRunView, type PartPlanDocument, type PlanDocument,
} from '../../contracts/workspace/metrology.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { MeasurementPlan, MeasurementRun } from '../../models/workspace/index.model.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { measurementPlanRepo, measurementRunRepo } from '../../repos/workspace/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import {
  alignScan, apply, bestFit, deviations, fitFeature, gapsAtFasteners, measure, norm, transformCloud,
  type Fit, type Measurement, type NominalFeature, type Transform, type Vec,
} from '../../utils/metrology.util.ts';
import { readPointCloud, type PointCloud } from '../../utils/pointCloud.util.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';

/** Points a run reads at most (a cloud past it is thinned evenly). */
export const RUN_POINTS = 2_000_000;

const refuse = (message: string, code: string) => new AppError('validation', message, { code });
const notFound = () => new AppError('not_found', 'no such measurement plan', { code: 'workspace.measurement_plan_not_found' });
type Scan = { objectId: string; mediaSetId: string; itemId: string };

const viewOf = (p: MeasurementPlan): MeasurementPlanView => ({
  id: p.id, name: p.name, kind: p.kind, objectTypeId: p.objectTypeId, document: planDocument.parse(p.document), ownerMembershipId: p.ownerMembershipId,
  lockVersion: p.lockVersion, archivedAt: p.archivedAt, createdAt: p.createdAt, updatedAt: p.updatedAt,
});

const runViewOf = (r: MeasurementRun): MeasurementRunView => ({
  id: r.id, planId: r.planId, planVersion: r.planVersion, status: r.status, measured: r.measured, passed: r.passed, failedChecks: r.failedChecks,
  notMeasured: r.notMeasured, siloFileId: r.siloFileId, failure: r.failure, startedBy: r.startedBy, startedAt: r.startedAt, finishedAt: r.finishedAt,
});

/** What a plan's document must hold besides its shape: datums a primary can be, best-fit features with a centre, part plans that exist. */
async function check(deps: WorkspaceDeps, me: Member, ctx: Context, doc: PlanDocument): Promise<void> {
  if (doc.kind === 'part') {
    const byKey = new Map(doc.features.map((f) => [f.key, f]));
    for (const k of doc.datums ?? doc.bestFit ?? []) if (!byKey.has(k)) throw refuse(`no feature ${k} to align by`, 'workspace.measurement_datum_unknown');
    if (doc.datums !== undefined && byKey.get(doc.datums[0]!)!.kind === 'sphere') throw refuse('a primary datum is a plane, a hole or a cylinder', 'workspace.measurement_datum_primary');
    if (doc.bestFit !== undefined && doc.bestFit.some((k) => byKey.get(k)!.kind === 'plane')) throw refuse('a best fit uses features with a centre: holes, cylinders, spheres', 'workspace.measurement_best_fit_plane');
  } else {
    const parts = await inTransaction(deps.databases.pool('control'), me.request, (db) => Promise.all(doc.parts.map((p) => measurementPlanRepo.findById(db, p.planId))), { readOnly: true });
    if (parts.some((p) => p === undefined || p.kind !== 'part' || p.archivedAt !== null)) throw refuse('an assembly names two part plans', 'workspace.measurement_assembly_parts');
  }
  // The owner may write into the output now (silo.import, its markings, open).
  await deps.services.call(checkFilesSilo, { params: { siloId: doc.output.siloId } }, { request: ctx.request, correlationId: ctx.correlationId });
}

export async function createPlan(deps: WorkspaceDeps, ctx: Context, body: { name: string; objectTypeId: string; document: PlanDocument }): Promise<MeasurementPlanView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  await check(deps, me, ctx, body.document);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const row = await measurementPlanRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, name: body.name, kind: body.document.kind,
      objectTypeId: body.objectTypeId, document: body.document as never,
    });
    await recordEvent(db, me, ctx.correlationId, {
      event: 'measurement_plan_created', resource: { type: 'measurement_plan', id: row.id },
      detail: { kind: row.kind, features: body.document.kind === 'part' ? body.document.features.length : body.document.fasteners.length },
    });
    return viewOf(row);
  });
}

export async function listPlans(deps: WorkspaceDeps, ctx: Context, query: { objectTypeId?: string | undefined; archived: 'true' | 'false' }) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => ({
    plans: (await measurementPlanRepo.list(db, { objectTypeId: query.objectTypeId, archived: query.archived === 'true' })).map(viewOf),
  }), { readOnly: true });
}

async function planOf(deps: WorkspaceDeps, me: Member, id: string): Promise<MeasurementPlan> {
  const p = await inTransaction(deps.databases.pool('control'), me.request, (db) => measurementPlanRepo.findById(db, id), { readOnly: true });
  if (p === undefined) throw notFound();
  return p;
}

export async function getPlan(deps: WorkspaceDeps, ctx: Context, id: string): Promise<MeasurementPlanView> {
  return viewOf(await planOf(deps, member(ctx), id));
}

export async function savePlan(deps: WorkspaceDeps, ctx: Context, id: string, body: { name: string; objectTypeId: string; document: PlanDocument; lockVersion: number }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'pipeline.save' });
  await check(deps, me, ctx, body.document);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const p = await measurementPlanRepo.findForUpdate(db, id);
    if (p === undefined) throw notFound();
    if (p.ownerMembershipId !== me.membershipId) throw new AppError('forbidden', 'a measurement plan is changed by its owner', { code: 'workspace.measurement_plan_not_owner' });
    if (p.archivedAt !== null) throw new AppError('conflict', 'the measurement plan is archived', { code: 'workspace.measurement_plan_archived' });
    if (p.lockVersion !== body.lockVersion) throw new AppError('conflict', 'the measurement plan changed since you read it', { code: 'workspace.measurement_plan_stale' });
    if (p.kind !== body.document.kind) throw refuse('a part plan stays a part plan, an assembly an assembly', 'workspace.measurement_plan_kind');
    const saved = (await measurementPlanRepo.update(db, id, { name: body.name, objectTypeId: body.objectTypeId, document: body.document as never, lockVersion: p.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'measurement_plan_saved', resource: { type: 'measurement_plan', id }, detail: { version: saved.lockVersion } });
    return viewOf(saved);
  });
}

export async function archivePlan(deps: WorkspaceDeps, ctx: Context, id: string) {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const p = await measurementPlanRepo.findForUpdate(db, id);
    if (p === undefined) throw notFound();
    if (p.ownerMembershipId !== me.membershipId) throw new AppError('forbidden', 'a measurement plan is archived by its owner', { code: 'workspace.measurement_plan_not_owner' });
    if (p.archivedAt !== null) return viewOf(p);
    const saved = (await measurementPlanRepo.update(db, id, { archivedAt: new Date().toISOString() }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'measurement_plan_archived', resource: { type: 'measurement_plan', id } });
    return viewOf(saved);
  });
}

// ----------------------------------------------------------------------------- reading and aligning a scan

/** A scan as the caller may read it: a point cloud linked to the part, opened as they open it. */
async function readScan(deps: WorkspaceDeps, ctx: Context, objectTypeId: string, scan: Scan, maxPoints: number): Promise<{ cloud: PointCloud; markingIds: string[]; fileId: string }> {
  const call = { request: ctx.request, correlationId: ctx.correlationId };
  const linked = (await deps.services.call(listObjectMedia, { query: { objectTypeId, objectId: scan.objectId, limit: 200 } }, call)).items
    .find((i) => i.id === scan.itemId && i.mediaSetId === scan.mediaSetId);
  if (linked === undefined) throw refuse('that scan is not linked to the part, or is not yours to open', 'workspace.measurement_scan_not_linked');
  if (linked.kind !== 'point_cloud') throw refuse('that item is not a point cloud', 'workspace.measurement_not_a_scan');
  if (!linked.canOpen) throw new AppError('forbidden', 'you do not hold every marking on the scan', { code: 'workspace.measurement_scan_marked' });
  const opened = await deps.services.call(openMediaItem, { params: { mediaSetId: scan.mediaSetId, itemId: scan.itemId }, body: { link: false } }, call);
  if (opened.kind !== 'content') throw refuse('the scan is too large to read in one run', 'workspace.measurement_scan_too_large');
  try {
    const cloud = await readPointCloud(Buffer.from(opened.content, 'base64'), linked.name, { maxPoints });
    return { cloud, markingIds: linked.markings.map((m) => m.id), fileId: linked.fileId };
  } catch (error) {
    throw refuse(`the scan could not be read: ${(error as Error).message}`, 'workspace.measurement_scan_unreadable');
  }
}

/** A scan aligned to its part plan: by its datums, or a best fit on its centred features (refitted from where the first fit leaves it). */
function alignPart(positions: Float64Array, doc: PartPlanDocument): { positions: Float64Array; transform: Transform; by: 'datums' | 'best_fit'; passes: number | null; residual: number | null } {
  const byKey = new Map(doc.features.map((f) => [f.key, f as NominalFeature]));
  if (doc.datums !== undefined) {
    const out = alignScan(positions, doc.datums.map((k) => byKey.get(k)!));
    return { positions: out.positions, transform: out.transform, by: 'datums', passes: out.passes, residual: null };
  }
  const features = doc.bestFit!.map((k) => byKey.get(k)!);
  const centre = (f: Fit): Vec => (f.kind === 'sphere' || f.kind === 'circle' ? f.center : f.point);
  let moved = positions;
  let total: Transform = { r: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
  let residual = 0;
  for (let pass = 0; pass < 3; pass++) {
    const pairs = features.map((f) => ({ f, fit: fitFeature(moved, f) }));
    const missing = pairs.find((p) => p.fit === undefined);
    if (missing !== undefined) throw refuse(`the best fit's feature ${missing.f.key} has too few points near its nominal`, 'workspace.measurement_alignment');
    // A cylinder's centre is taken at the nominal's station along its axis.
    const used = pairs.map(({ f, fit }) => {
      let m = centre(fit!);
      if (fit!.kind === 'cylinder') { const a = fit!.axis; const t = (f.position[0] - m[0]) * a[0] + (f.position[1] - m[1]) * a[1] + (f.position[2] - m[2]) * a[2]; m = [m[0] + a[0] * t, m[1] + a[1] * t, m[2] + a[2] * t]; }
      return { measured: m, nominal: f.position as Vec };
    });
    const step = bestFit(used);
    total = { r: [0, 1, 2].map((i) => [0, 1, 2].map((j) => step.r[i]![0] * total.r[0]![j]! + step.r[i]![1] * total.r[1]![j]! + step.r[i]![2] * total.r[2]![j]!)) as Transform['r'], t: apply(step, total.t) };
    moved = transformCloud(positions, total);
    residual = Math.sqrt(used.reduce((s, u) => { const d = apply(step, u.measured); return s + norm([d[0] - u.nominal[0], d[1] - u.nominal[1], d[2] - u.nominal[2]]) ** 2; }, 0) / used.length);
  }
  return { positions: moved, transform: total, by: 'best_fit', passes: null, residual: Math.round(residual * 1e6) / 1e6 };
}

// ----------------------------------------------------------------------------- runs

const csvCell = (v: string | number | boolean | null) => (v === null ? '' : typeof v === 'string' && /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : String(v));
const csv = (header: string[], rows: (string | number | boolean | null)[][]) => [header.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n') + '\n';

/** The output Silo must carry every marking the scans carry (never a declassification). */
async function outputCarries(deps: WorkspaceDeps, me: Member, siloId: string, markingIds: string[]): Promise<boolean> {
  const held = await inTransaction(deps.databases.pool('control'), me.request, async (db) => new Set((await resourceMarkingRepo.markingsFor(db, 'silo', [siloId])).map((m) => m.markingId)), { readOnly: true });
  return markingIds.every((m) => held.has(m));
}

export async function runMeasurement(deps: WorkspaceDeps, ctx: Context & { idempotencyKey?: string | undefined }, planId: string, body: { scan: Scan } | { scans: [Scan, Scan] }): Promise<MeasurementRunView> {
  const me = member(ctx);
  const plan = await planOf(deps, me, planId);
  if (plan.archivedAt !== null) throw new AppError('conflict', 'an archived measurement plan does not run', { code: 'workspace.measurement_plan_archived' });
  const doc = planDocument.parse(plan.document);
  if ((doc.kind === 'part') !== ('scan' in body)) throw refuse(doc.kind === 'part' ? 'a part plan measures one scan' : 'an assembly plan measures one scan of each part', 'workspace.measurement_scans');
  const pool = deps.databases.pool('control');
  const started = await inTransaction(pool, me.request, async (db) => {
    const r = await measurementRunRepo.insert(db, { id: uuidv7(), organisationId: me.organisationId, planId, planVersion: plan.lockVersion, status: 'running', startedBy: me.membershipId });
    await recordEvent(db, me, ctx.correlationId, { event: 'measurement_run_started', resource: { type: 'measurement_plan', id: planId }, detail: { run_id: r.id } });
    return r;
  });
  const finish = (changes: { status: 'completed' | 'failed'; measured?: number; passed?: number; failedChecks?: number; notMeasured?: number; siloFileId?: string; failure?: string }) =>
    inTransaction(pool, me.request, async (db) => {
      const done = (await measurementRunRepo.update(db, started.id, {
        status: changes.status, measured: changes.measured ?? null, passed: changes.passed ?? null, failedChecks: changes.failedChecks ?? null, notMeasured: changes.notMeasured ?? null,
        siloFileId: changes.siloFileId ?? null, failure: changes.failure ?? null, finishedAt: new Date().toISOString(),
      }))!;
      await recordEvent(db, me, ctx.correlationId, {
        event: changes.status === 'completed' ? 'measurement_run_completed' : 'measurement_run_failed', resource: { type: 'measurement_plan', id: planId },
        detail: { run_id: started.id, measured: changes.measured ?? null, passed: changes.passed ?? null, failed: changes.failedChecks ?? null, failure: changes.failure?.slice(0, 200) ?? null },
      });
      return runViewOf(done);
    });
  const options = { request: ctx.request, correlationId: ctx.correlationId };
  const at = new Date().toISOString();
  try {
    if (doc.kind === 'part') {
      const scan = (body as { scan: Scan }).scan;
      const read = await readScan(deps, ctx, plan.objectTypeId, scan, RUN_POINTS);
      if (!await outputCarries(deps, me, doc.output.siloId, read.markingIds)) return finish({ status: 'failed', failure: 'the output Silo does not carry every marking the scan carries' });
      let aligned: ReturnType<typeof alignPart>;
      try {
        aligned = alignPart(read.cloud.positions, doc);
      } catch (error) {
        return finish({ status: 'failed', failure: `the scan could not be aligned: ${(error as Error).message}` });
      }
      const results: Measurement[] = doc.features.map((f) => measure(aligned.positions, f as NominalFeature));
      const ok = (m: Measurement, t: string) => { const c = m.checks.find((x) => x.tolerance === t); return c === undefined ? null : c.ok; };
      const file = await deps.services.call(uploadFile, {
        params: { siloId: doc.output.siloId, sourceId: doc.output.sourceId },
        body: {
          filename: doc.output.filename,
          contentBase64: Buffer.from(csv(
            ['run_id', 'plan_id', 'plan_version', 'part_object_id', 'scan_file_id', 'feature', 'kind', 'status', 'points', 'true_position', 'size', 'form', 'orientation',
              'position_ok', 'size_ok', 'form_ok', 'orientation_ok', 'ok', 'measured_at'],
            results.map((m) => [started.id, planId, plan.lockVersion, scan.objectId, read.fileId, m.key, m.kind, m.status, m.points, m.truePosition, m.size, m.form, m.orientation,
              ok(m, 'position'), ok(m, 'size'), ok(m, 'form'), ok(m, 'orientation'), m.ok, at]),
          ), 'utf8').toString('base64'),
        },
      }, { ...options, idempotencyKey: `measurement.${ctx.idempotencyKey ?? started.id}` });
      const done = await finish({
        status: 'completed', siloFileId: file.id, measured: results.filter((m) => m.status === 'measured').length, passed: results.filter((m) => m.ok === true).length,
        failedChecks: results.filter((m) => m.ok === false).length, notMeasured: results.filter((m) => m.status !== 'measured').length,
      });
      return {
        ...done, alignment: { by: aligned.by, passes: aligned.passes, residual: aligned.residual },
        results: results.map(({ fit: _fit, ...m }) => m),
      };
    }
    // An assembly: each part aligned by its own plan, placed in the assembly, and its fasteners' gaps measured.
    const scans = (body as { scans: [Scan, Scan] }).scans;
    const parts = await inTransaction(pool, me.request, (db) => Promise.all(doc.parts.map((p) => measurementPlanRepo.findById(db, p.planId))), { readOnly: true });
    if (parts.some((p) => p === undefined || p.kind !== 'part')) return finish({ status: 'failed', failure: 'a part plan of the assembly is gone' });
    const placed: Float64Array[] = [];
    const markingIds: string[] = [];
    const fileIds: string[] = [];
    for (let k = 0; k < 2; k++) {
      const partPlan = planDocument.parse(parts[k]!.document) as PartPlanDocument;
      const read = await readScan(deps, ctx, parts[k]!.objectTypeId, scans[k]!, RUN_POINTS);
      markingIds.push(...read.markingIds);
      fileIds.push(read.fileId);
      let aligned: ReturnType<typeof alignPart>;
      try {
        aligned = alignPart(read.cloud.positions, partPlan);
      } catch (error) {
        return finish({ status: 'failed', failure: `part ${k + 1}'s scan could not be aligned: ${(error as Error).message}` });
      }
      const p = (doc as AssemblyPlanDocument).parts[k]!.placement;
      placed.push(transformCloud(aligned.positions, { r: p.rotation as Transform['r'], t: p.translation as Vec }));
    }
    if (!await outputCarries(deps, me, doc.output.siloId, markingIds)) return finish({ status: 'failed', failure: 'the output Silo does not carry every marking the scans carry' });
    const gaps = gapsAtFasteners(placed[0]!, placed[1]!, doc.fasteners.map((f) => ({ key: f.key, position: f.position as Vec, axis: f.axis as Vec })),
      { radius: doc.radius, depth: doc.depth, nominalGap: doc.nominalGap, shimStep: doc.shimStep });
    const file = await deps.services.call(uploadFile, {
      params: { siloId: doc.output.siloId, sourceId: doc.output.sourceId },
      body: {
        filename: doc.output.filename,
        contentBase64: Buffer.from(csv(
          ['run_id', 'plan_id', 'plan_version', 'first_object_id', 'second_object_id', 'first_scan_file_id', 'second_scan_file_id', 'fastener', 'status', 'gap', 'shim', 'measured_at'],
          gaps.map((g) => [started.id, planId, plan.lockVersion, scans[0].objectId, scans[1].objectId, fileIds[0]!, fileIds[1]!, g.key, g.status, g.gap, g.shim, at]),
        ), 'utf8').toString('base64'),
      },
    }, { ...options, idempotencyKey: `measurement.${ctx.idempotencyKey ?? started.id}` });
    const measured = gaps.filter((g) => g.status === 'measured');
    const done = await finish({
      status: 'completed', siloFileId: file.id, measured: measured.length, passed: measured.filter((g) => g.shim === 0).length,
      failedChecks: measured.filter((g) => (g.shim ?? 0) > 0).length, notMeasured: gaps.length - measured.length,
    });
    return { ...done, gaps };
  } catch (error) {
    await finish({ status: 'failed', failure: isAppError(error) ? error.message : 'the run stopped' });
    throw error;
  }
}

export async function listRuns(deps: WorkspaceDeps, ctx: Context, planId: string) {
  const me = member(ctx);
  await planOf(deps, me, planId);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => ({ runs: (await measurementRunRepo.listForPlan(db, planId, 100)).map(runViewOf) }), { readOnly: true });
}

/** A scan aligned to a part plan, thinned to draw, with each point's deviation; worked out now as the reader may read the scan. */
export async function readView(deps: WorkspaceDeps, ctx: Context, planId: string, scan: Scan) {
  const me = member(ctx);
  const plan = await planOf(deps, me, planId);
  const doc = planDocument.parse(plan.document);
  if (doc.kind !== 'part') throw refuse('a deviation view is of a part plan', 'workspace.measurement_view_part');
  const read = await readScan(deps, ctx, plan.objectTypeId, scan, RUN_POINTS);
  let aligned: ReturnType<typeof alignPart>;
  try {
    aligned = alignPart(read.cloud.positions, doc);
  } catch (error) {
    throw refuse(`the scan could not be aligned: ${(error as Error).message}`, 'workspace.measurement_alignment');
  }
  const dev = deviations(aligned.positions, doc.features as NominalFeature[]);
  const n = aligned.positions.length / 3;
  const stride = Math.max(1, Math.ceil(n / VIEW_POINTS));
  const count = Math.ceil(n / stride);
  const origin: Vec = [Infinity, Infinity, Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) origin[k] = Math.min(origin[k]!, aligned.positions[i * 3 + k]!);
  const pos = new Float32Array(count * 3);
  const d = new Float32Array(count);
  for (let i = 0, j = 0; i < n; i += stride, j++) {
    for (let k = 0; k < 3; k++) pos[j * 3 + k] = aligned.positions[i * 3 + k]! - origin[k]!;
    d[j] = dev[i]!;
  }
  const tolerances = doc.features.flatMap((f) => [f.tolerances?.form, f.tolerances?.position, f.tolerances?.size?.plus, f.tolerances?.size?.minus].filter((v): v is number => v !== undefined));
  return {
    origin, positions: Buffer.from(pos.buffer).toString('base64'), deviations: Buffer.from(d.buffer).toString('base64'), count, total: read.cloud.total,
    scale: tolerances.length === 0 ? 0.1 : Math.max(...tolerances), features: doc.features,
  };
}
