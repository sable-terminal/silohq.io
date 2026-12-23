// Skills and their runs (8 Dec 2026; docs/siloWorkProgramme.doc.md J2, J3; contracts/workspace/work.contract.ts).
//
// The library: every member who may write skills (skill.save) sees the organisation's skills. A skill's owner writes its
// drafts; a version goes to review, and someone who holds skill.approve and did not write it approves it, or returns it.
// An approved version never changes: the next change is a new version, and the one before is kept.
//
// A run is the work done once, as the person who runs it (skill.save): a background job reads the files they gave (from
// Files, under their own access), finds each lookup's records in the connected systems through compiled plans (their
// access, their field policies), works every value out with the engine (workEngine.service.ts), and keeps the evidence in
// Files as a governed export. People's decisions are recorded and the run is worked out again with them. Once nothing is
// open, its deliverables are produced into Files from the settled values: the person's own templates filled exactly.

import { listActionTypes } from '../../contracts/actions/actionType.contract.ts';
import { getMutation, proposeMutation, TERMINAL_STATUSES } from '../../contracts/actions/mutation.contract.ts';
import { getVocabulary } from '../../contracts/compile/compile.contract.ts';
import { readResultPage, runPlan } from '../../contracts/executor/result.contract.ts';
import { createExport, downloadFile, previewExportMarkings } from '../../contracts/files/file.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { listDirectory } from '../../contracts/policy/admin.contract.ts';
import type { NodeRef, Relation } from '../../contracts/lineage/lineage.contract.ts';
import { checkSkill, compareEvidence, evaluate, fillingOf, ready, type Decision, type Difference, type Evidence, type Found, type FoundRecord, type Scalar, type Table } from './workEngine.service.ts';
import { skillDefinition, type SkillDefinition, type SkillFinding } from '../../contracts/workspace/skill.contract.ts';
import type { SkillFileView, SkillVersionView, SkillView, WorkRunView } from '../../contracts/workspace/work.contract.ts';
import { inTransaction, type Queryable } from '../../infra/postgres.infra.ts';
import type { Skill } from '../../models/workspace/skill.model.ts';
import type { SkillVersion } from '../../models/workspace/skillVersion.model.ts';
import type { WorkRun } from '../../models/workspace/workRun.model.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import { skillFileRepo, skillRepo, skillTestRepo, skillTestResultRepo, skillVersionRepo, workDecisionRepo, workRunRepo } from '../../repos/workspace/index.repo.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { parseDelimited } from '../../utils/delimited.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { fillTemplate, readTemplate } from '../../utils/officeTemplate.util.ts';
import { isoToday } from '../../utils/time.util.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { renderWorkbookXlsx } from '../render/xlsx.service.ts';
import { parseWorkbook } from '../siloes-import/workbook.service.ts';
import { demand, member, recordEvent, type Context, type Member, type WorkspaceDeps } from './deps.service.ts';

export const WORK_RUN_JOB = 'work_run';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const skillNotFound = () => new AppError('not_found', 'no such skill', { code: 'workspace.skill_not_found' });
const runNotFound = () => new AppError('not_found', 'no such run', { code: 'workspace.work_run_not_found' });
const stale = () => new AppError('conflict', 'it changed since you read it: open it again', { code: 'workspace.stale' });
const options = (ctx: Context) => ({ request: ctx.request, correlationId: ctx.correlationId });

// ----------------------------------------------------------------------------- views

export function skillView(s: Skill, open: SkillVersion | undefined): SkillView {
  return {
    id: s.id, name: s.name, description: s.description, ownerMembershipId: s.ownerMembershipId, origin: s.origin, approvedVersion: s.approvedVersion,
    open: open === undefined || !['draft', 'review', 'returned'].includes(open.state) ? null
      : { version: open.version, state: open.state as 'draft' | 'review' | 'returned', findings: (open.findings as unknown[]).length },
    createdAt: s.createdAt, updatedAt: s.updatedAt, lockVersion: s.lockVersion,
  };
}

export function versionView(v: SkillVersion): SkillVersionView {
  return {
    id: v.id, skillId: v.skillId, version: v.version, state: v.state, procedure: v.procedure, definition: v.definition as Record<string, never>,
    findings: v.findings as SkillFinding[], origin: v.origin, basedOn: v.basedOn, changeNote: v.changeNote, authoredBy: v.authoredBy,
    reviewedBy: v.reviewedBy, reviewedAt: v.reviewedAt, createdAt: v.createdAt, lockVersion: v.lockVersion,
  };
}

/** A file input, or another piece of work's settled items (fromRun: its evidence, read by the fields it was given as). */
type FileInput = { fileId: string; name?: string | null; fromRun?: string; columns?: { key: string; label: string }[] };
type RunInputs = Record<string, FileInput | { value: Scalar }>;
type GivenInputs = Record<string, { fileId: string } | { upload: { name: string; contentBase64: string } } | { value: Scalar } | { fromRun: string }>;
/** What was proposed to a system once the work was produced: references and codes, never a value. */
type Published = { step: string; item: number; mutationId: string | null; status: string; reason: string | null };

function runView(r: WorkRun, skillName: string, stage: string | null): WorkRunView {
  const counts = r.counts as Partial<Evidence['counts']>;
  return {
    id: r.id, skillId: r.skillId, skillName, skillVersion: r.skillVersion, threadId: r.threadId, purpose: r.purpose, state: r.state, stage,
    inputs: Object.fromEntries(Object.entries(r.inputs as RunInputs).map(([k, v]) => [k, 'fileId' in v ? { fileId: v.fileId, name: v.name ?? null, ...(v.fromRun === undefined ? {} : { fromRun: v.fromRun }) } : { value: v.value }])),
    counts: counts.items === undefined ? null : counts as Evidence['counts'],
    evidenceFileId: r.evidenceFileId, deliverables: r.deliverableFileIds as WorkRunView['deliverables'], failureMessage: r.failureMessage,
    createdAt: r.createdAt, finishedAt: r.finishedAt, producedAt: r.producedAt, lockVersion: r.lockVersion,
    published: r.published as Published[], publishedAt: r.publishedAt,
  };
}

// ----------------------------------------------------------------------------- checking a definition

/** What is wrong with a definition: its shape, its own references, and the names it gives the organisation's model. */
export async function findingsOfSkill(deps: WorkspaceDeps, ctx: Context, raw: Record<string, unknown>): Promise<SkillFinding[]> {
  const parsed = skillDefinition.safeParse(raw);
  if (!parsed.success) return parsed.error.issues.slice(0, 50).map((i) => ({ path: i.path.map(String).join('.') || '(root)', message: i.message }));
  const findings = checkSkill(parsed.data);
  const vocabulary = await deps.services.call(getVocabulary, { query: {} }, options(ctx));
  parsed.data.lookups.forEach((l, i) => {
    const type = vocabulary.objectTypes.find((t) => t.apiName === l.objectType);
    if (type === undefined) {
      findings.push({ path: `lookups.${i}.objectType`, message: `there is no object type called ${l.objectType} that you may see` });
      return;
    }
    const has = (p: string) => type.properties.some((x) => x.apiName === p);
    l.match.forEach((m, j) => { if (!has(m.property)) findings.push({ path: `lookups.${i}.match.${j}.property`, message: `${l.objectType} has no property called ${m.property}` }); });
    if (l.orderBy !== undefined && !has(l.orderBy)) findings.push({ path: `lookups.${i}.orderBy`, message: `${l.objectType} has no property called ${l.orderBy}` });
    parsed.data.fields.forEach((f, j) => {
      if (f.source.kind === 'record' && f.source.lookup === l.key && !has(f.source.property)) {
        findings.push({ path: `fields.${j}.source.property`, message: `${l.objectType} has no property called ${f.source.property}` });
      }
    });
  });
  // Publishing: each step through a confirmed Action type, its parameters the type's own, its required ones given, and
  // the record it changes of the type the Action changes.
  if (parsed.data.publish.length > 0) {
    const types = (await deps.services.call(listActionTypes, { query: { status: 'confirmed', limit: 500 } }, options(ctx))).actionTypes;
    parsed.data.publish.forEach((p, i) => {
      const type = types.find((t) => t.apiName === p.actionType);
      if (type?.current === undefined || type.current === null) {
        findings.push({ path: `publish.${i}.actionType`, message: `there is no confirmed Action type called ${p.actionType}` });
        return;
      }
      const params = type.current.parameters;
      for (const name of Object.keys(p.parameters)) if (!params.some((x) => x.name === name)) findings.push({ path: `publish.${i}.parameters.${name}`, message: `${p.actionType} has no parameter called ${name}` });
      for (const x of params) if (x.required && x.default === undefined && p.parameters[x.name] === undefined) findings.push({ path: `publish.${i}.parameters`, message: `${p.actionType} needs ${x.name}` });
      const lookup = parsed.data.lookups.find((l) => l.key === p.target);
      const lookupType = lookup === undefined ? undefined : vocabulary.objectTypes.find((t) => t.apiName === lookup.objectType);
      if (lookupType !== undefined && lookupType.id !== type.current.objectTypeId) findings.push({ path: `publish.${i}.target`, message: `${p.actionType} does not change a ${lookup!.objectType}` });
    });
  }
  return findings;
}

// ----------------------------------------------------------------------------- the library

/** A skill that is not archived, or not found. */
export async function loadSkill(db: Queryable, skillId: string): Promise<Skill> {
  return load(db, skillId);
}

async function load(db: Queryable, skillId: string): Promise<Skill> {
  const skill = await skillRepo.findById(db, skillId);
  if (skill === undefined || skill.archivedAt !== null) throw skillNotFound();
  return skill;
}

export async function listSkills(deps: WorkspaceDeps, ctx: Context, limit: number): Promise<SkillView[]> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const out: SkillView[] = [];
    for (const s of await skillRepo.listLive(db, limit)) {
      const versions = await skillVersionRepo.listForSkill(db, s.id);
      out.push(skillView(s, versions.find((v) => ['draft', 'review', 'returned'].includes(v.state))));
    }
    return out;
  }, { readOnly: true });
}

export async function getSkill(deps: WorkspaceDeps, ctx: Context, skillId: string) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await load(db, skillId);
    const versions = await skillVersionRepo.listForSkill(db, skillId);
    return {
      skill: skillView(skill, versions.find((v) => ['draft', 'review', 'returned'].includes(v.state))),
      versions: versions.map((v) => { const { procedure: _p, definition: _d, ...rest } = versionView(v); return rest; }),
      usage: { runs: await workRunRepo.countForSkill(db, skillId), decisions: await workDecisionRepo.summaryForSkill(db, skillId) },
    };
  }, { readOnly: true });
}

export async function getSkillVersion(deps: WorkspaceDeps, ctx: Context, skillId: string, version: number): Promise<SkillVersionView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await load(db, skillId);
    const v = await skillVersionRepo.findVersion(db, skillId, version);
    if (v === undefined) throw new AppError('not_found', 'no such version', { code: 'workspace.skill_version_not_found' });
    return versionView(v);
  }, { readOnly: true });
}

export interface SkillDraft { procedure: string; definition: Record<string, unknown>; changeNote?: string | undefined }

export async function createSkill(deps: WorkspaceDeps, ctx: Context, input: SkillDraft & { name: string; description?: string | undefined },
  origin: 'person' | 'silo' | 'run' | 'import' = 'person'): Promise<{ skill: SkillView; version: SkillVersionView }> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const findings = await findingsOfSkill(deps, ctx, input.definition);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await skillRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, ownerMembershipId: me.membershipId, name: input.name, description: input.description ?? null, origin,
    });
    const version = await skillVersionRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, skillId: skill.id, version: 1, procedure: input.procedure, definition: input.definition as never,
      findings: findings as never, origin, changeNote: input.changeNote ?? null, authoredBy: me.membershipId,
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'skill_created', resource: { type: 'skill', id: skill.id }, detail: { origin, findings: findings.length } });
    return { skill: skillView(skill, version), version: versionView(version) };
  });
}

/** The version being worked on saved, by the skill's owner; after an approval, a new version from it. */
export async function saveSkillDraft(deps: WorkspaceDeps, ctx: Context, skillId: string, input: SkillDraft & { lockVersion?: number | undefined },
  origin: 'person' | 'silo' | 'run' | 'improvement' = 'person'): Promise<SkillVersionView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const findings = await findingsOfSkill(deps, ctx, input.definition);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await load(db, skillId);
    if (skill.ownerMembershipId !== me.membershipId) throw new AppError('forbidden', 'only its owner changes a skill: make a copy of your own', { code: 'workspace.skill_not_owner' });
    await skillRepo.findForUpdate(db, skillId);
    const open = await skillVersionRepo.openForUpdate(db, skillId);
    if (open?.state === 'review') throw new AppError('conflict', 'a version is in review: it is approved or returned first', { code: 'workspace.skill_in_review' });
    let saved: SkillVersion;
    if (open?.state === 'draft') {
      if (input.lockVersion !== undefined && input.lockVersion !== open.lockVersion) throw stale();
      saved = (await skillVersionRepo.update(db, open.id, {
        procedure: input.procedure, definition: input.definition as never, findings: findings as never, changeNote: input.changeNote ?? open.changeNote, lockVersion: open.lockVersion + 1,
      }))!;
    } else {
      // A returned version is set aside first: one version is open at a time.
      if (open?.state === 'returned') await skillVersionRepo.update(db, open.id, { state: 'superseded', lockVersion: open.lockVersion + 1 });
      saved = await skillVersionRepo.insert(db, {
        id: uuidv7(), organisationId: me.organisationId, skillId, version: await skillVersionRepo.nextVersion(db, skillId), procedure: input.procedure,
        definition: input.definition as never, findings: findings as never, origin: open?.state === 'returned' ? open.origin : skill.approvedVersion === null ? 'person' : origin === 'person' ? 'improvement' : origin,
        basedOn: skill.approvedVersion, changeNote: input.changeNote ?? null, authoredBy: me.membershipId,
      });
    }
    await skillRepo.update(db, skillId, { lockVersion: skill.lockVersion + 1 });
    await recordEvent(db, me, ctx.correlationId, { event: 'skill_version_saved', resource: { type: 'skill', id: skillId }, detail: { version: saved.version, findings: findings.length } });
    return versionView(saved);
  });
}

export async function submitSkillVersion(deps: WorkspaceDeps, ctx: Context, skillId: string, version: number, lockVersion: number): Promise<SkillVersionView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const current = await getSkillVersion(deps, ctx, skillId, version);
  // Checked again now: the model may have moved since it was saved.
  const findings = await findingsOfSkill(deps, ctx, current.definition);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await load(db, skillId);
    const open = await skillVersionRepo.openForUpdate(db, skillId);
    if (open === undefined || open.version !== version || open.state !== 'draft') throw new AppError('conflict', 'only the draft goes to review', { code: 'workspace.skill_not_draft' });
    if (open.lockVersion !== lockVersion) throw stale();
    if (open.authoredBy !== me.membershipId) throw new AppError('forbidden', 'its author sends it for review', { code: 'workspace.skill_not_author' });
    if (findings.length > 0) {
      await skillVersionRepo.update(db, open.id, { findings: findings as never, lockVersion: open.lockVersion + 1 });
      throw new AppError('validation', `fix what is listed first (${findings.length})`, { code: 'workspace.skill_has_findings' });
    }
    const row = (await skillVersionRepo.update(db, open.id, { state: 'review', findings: [] as never, lockVersion: open.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'skill_version_submitted', resource: { type: 'skill', id: skillId }, detail: { version } });
    return versionView(row);
  }).then(async (view) => {
    // Every case with known answers run on the version now: it is approved only once each passes.
    await runSkillTests(deps, ctx, skillId, version);
    return view;
  });
}

/** Approved by someone who did not write it (skill.approve), or returned to its author. */
export async function decideSkillVersion(deps: WorkspaceDeps, ctx: Context, skillId: string, version: number, decision: 'approve' | 'return', lockVersion: number): Promise<SkillVersionView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.approve' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await load(db, skillId);
    await skillRepo.findForUpdate(db, skillId);
    const open = await skillVersionRepo.openForUpdate(db, skillId);
    if (open === undefined || open.version !== version || open.state !== 'review') throw new AppError('conflict', 'only a version in review is decided', { code: 'workspace.skill_not_in_review' });
    if (open.lockVersion !== lockVersion) throw stale();
    if (open.authoredBy === me.membershipId) throw new AppError('forbidden', 'a version is approved by someone who did not write it', { code: 'workspace.skill_own_version' });
    if (decision === 'approve') {
      // Its cases with known answers: each run on this version, and each passed.
      const tests = await skillTestRepo.listForSkill(db, skillId);
      const results = await skillTestResultRepo.listForVersion(db, skillId, version);
      const latest = (testId: string) => results.find((r) => r.testId === testId);
      const running = tests.filter((t) => latest(t.id)?.state === 'running' || latest(t.id) === undefined);
      const failing = tests.filter((t) => latest(t.id)?.state === 'failed' || latest(t.id)?.state === 'error');
      if (failing.length > 0) throw new AppError('conflict', `${failing.length} of its test cases ${failing.length === 1 ? 'fails' : 'fail'} on this version: return it, or change it until they pass`, { code: 'workspace.skill_tests_fail' });
      if (running.length > 0) throw new AppError('conflict', 'its test cases are still running on this version: approve it once they pass', { code: 'workspace.skill_tests_running' });
    }
    const now = new Date().toISOString();
    const row = (await skillVersionRepo.update(db, open.id, { state: decision === 'approve' ? 'approved' : 'returned', reviewedBy: me.membershipId, reviewedAt: now, lockVersion: open.lockVersion + 1 }))!;
    if (decision === 'approve') {
      if (skill.approvedVersion !== null) {
        const before = await skillVersionRepo.findVersion(db, skillId, skill.approvedVersion);
        if (before !== undefined) await skillVersionRepo.update(db, before.id, { state: 'superseded', lockVersion: before.lockVersion + 1 });
      }
      await skillRepo.update(db, skillId, { approvedVersion: version, lockVersion: skill.lockVersion + 1 });
    }
    await recordEvent(db, me, ctx.correlationId, { event: decision === 'approve' ? 'skill_version_approved' : 'skill_version_returned', resource: { type: 'skill', id: skillId }, detail: { version } });
    return versionView(row);
  });
}

// ----------------------------------------------------------------------------- a skill's own files

export const contentTypeOf = (name: string): string => (/\.docx$/i.test(name) ? DOCX : /\.xlsx$/i.test(name) ? XLSX : /\.pdf$/i.test(name) ? 'application/pdf'
  : /\.csv$/i.test(name) ? 'text/csv' : /\.(md|txt)$/i.test(name) ? 'text/plain' : 'application/octet-stream');

function fileView(f: { id: string; name: string; contentType: string; createdAt: string }, bytes: Buffer | undefined): SkillFileView {
  let fields: SkillFileView['fields'] = null;
  if (bytes !== undefined && (f.contentType === DOCX || f.contentType === XLSX)) {
    try {
      fields = readTemplate(bytes);
    } catch {
      fields = null;
    }
  }
  return { id: f.id, name: f.name, contentType: f.contentType, createdAt: f.createdAt, fields };
}

/** A template or reference kept with the skill, by its owner. */
export async function addSkillFile(deps: WorkspaceDeps, ctx: Context, skillId: string, input: { name: string; contentBase64: string }): Promise<SkillFileView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const bytes = Buffer.from(input.contentBase64, 'base64');
  const contentType = contentTypeOf(input.name);
  if (contentType === DOCX || contentType === XLSX) readTemplate(bytes);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await load(db, skillId);
    if (skill.ownerMembershipId !== me.membershipId) throw new AppError('forbidden', 'only its owner adds to a skill', { code: 'workspace.skill_not_owner' });
    const row = await skillFileRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, skillId, name: input.name, contentType, bytes, sha256: sha256(bytes).toString('hex'), createdBy: me.membershipId,
    });
    return fileView(row, bytes);
  });
}

export async function listSkillFiles(deps: WorkspaceDeps, ctx: Context, skillId: string): Promise<SkillFileView[]> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await load(db, skillId);
    return (await skillFileRepo.listForSkill(db, skillId)).map((f) => fileView(f, f.bytes));
  }, { readOnly: true });
}

// ----------------------------------------------------------------------------- runs

async function stageOf(db: Queryable, run: WorkRun): Promise<string | null> {
  if (run.jobId === null || (run.state !== 'queued' && run.state !== 'working')) return null;
  return (await backgroundJobRepo.findById(db, run.jobId))?.stage ?? null;
}

export async function startWorkRun(deps: WorkspaceDeps, ctx: Context, input: { skillId: string; version?: number | undefined; inputs: GivenInputs; threadId?: string | undefined }): Promise<WorkRunView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const view = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const skill = await load(db, input.skillId);
    const number = input.version ?? skill.approvedVersion;
    if (number === null) throw new AppError('conflict', 'no version of this skill is approved yet: its author or a reviewer may try the draft', { code: 'workspace.skill_not_approved' });
    const version = await skillVersionRepo.findVersion(db, skill.id, number);
    if (version === undefined) throw new AppError('not_found', 'no such version', { code: 'workspace.skill_version_not_found' });
    // A version not yet approved is tried by its author, or by a reviewer, before it is trusted.
    if (version.state !== 'approved' && version.authoredBy !== me.membershipId && !(version.state === 'review')) {
      throw new AppError('forbidden', 'a version not yet approved is tried by its author or a reviewer', { code: 'workspace.skill_not_approved' });
    }
    const def = skillDefinition.safeParse(version.definition);
    if (!def.success || checkSkill(def.data).length > 0) throw new AppError('conflict', 'this version of the skill has things to fix before it can run', { code: 'workspace.skill_has_findings' });
    for (const i of def.data.inputs) {
      const given = input.inputs[i.key];
      if (given === undefined) {
        if (i.required) throw new AppError('validation', `${i.label} is needed`, { code: 'workspace.work_input_missing', details: { input: i.key } });
        continue;
      }
      if ((i.kind === 'value') !== ('value' in given)) throw new AppError('validation', `${i.label} is ${i.kind === 'value' ? 'a value' : 'a file'}`, { code: 'workspace.work_input_kind', details: { input: i.key } });
      if ('fromRun' in given && i.kind !== 'table') throw new AppError('validation', `${i.label} is not a table: finished work gives a table`, { code: 'workspace.work_input_kind', details: { input: i.key } });
    }
    // Finished work given as a table (skills composed): the person's own, produced, read by the fields it was given as.
    const resolved: RunInputs = {};
    for (const [k, given] of Object.entries(input.inputs)) {
      if ('upload' in given) continue;
      if (!('fromRun' in given)) {
        resolved[k] = given;
        continue;
      }
      const earlier = await workRunRepo.findById(db, given.fromRun);
      if (earlier === undefined || earlier.ownerMembershipId !== me.membershipId || earlier.purpose !== 'work') throw runNotFound();
      if (earlier.state !== 'produced' || earlier.evidenceFileId === null) {
        throw new AppError('conflict', 'finished work is given once it is produced: settle it and produce it first', { code: 'workspace.work_input_unfinished', details: { input: k } });
      }
      const earlierDef = skillDefinition.parse((await skillVersionRepo.findVersion(db, earlier.skillId, earlier.skillVersion))!.definition);
      resolved[k] = {
        fileId: earlier.evidenceFileId, name: (await skillRepo.findById(db, earlier.skillId))?.name ?? 'Finished work', fromRun: earlier.id,
        columns: earlierDef.fields.map((f) => ({ key: f.key, label: f.label })),
      };
    }
    const id = uuidv7();
    const uploads = Object.values(input.inputs).some((v) => 'upload' in v);
    const job = uploads ? undefined : await enqueueJob(db, me.request, { kind: WORK_RUN_JOB, service: 'workspace', subject: { runId: id } });
    const run = await workRunRepo.insert(db, {
      id, organisationId: me.organisationId, ownerMembershipId: me.membershipId, skillId: skill.id, skillVersion: version.version,
      threadId: input.threadId ?? null, inputs: resolved as never, jobId: job?.id ?? null,
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'work_run_started', resource: { type: 'work_run', id }, detail: { skill_id: skill.id, version: version.version } });
    return runView(run, skill.name, null);
  });
  // Files given now are kept in Files with the run (they may hold record values), then the work starts.
  const uploads = Object.entries(input.inputs).filter((e): e is [string, { upload: { name: string; contentBase64: string } }] => 'upload' in e[1]);
  if (uploads.length > 0) {
    const kept: RunInputs = {};
    for (const [k, u] of uploads) {
      const file = await keep(deps, ctx, view.id, { name: u.upload.name, contentType: contentTypeOf(u.upload.name), bytes: Buffer.from(u.upload.contentBase64, 'base64'), key: `input.${k}` }, [], []);
      kept[k] = { fileId: file.id, name: u.upload.name };
    }
    const started = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
      const run = (await workRunRepo.findForUpdate(db, view.id))!;
      const job = await enqueueJob(db, me.request, { kind: WORK_RUN_JOB, service: 'workspace', subject: { runId: view.id } });
      return workRunRepo.update(db, view.id, { inputs: { ...(run.inputs as RunInputs), ...kept } as never, jobId: job.id, lockVersion: run.lockVersion + 1 });
    });
    deps.wake?.();
    return runView(started!, view.skillName, null);
  }
  deps.wake?.();
  return view;
}

const testRunOnly = () => new AppError('conflict', 'a run on a test case is compared with its known answers, never settled or produced', { code: 'workspace.test_run' });

async function ownRun(db: Queryable, me: Member, runId: string, lock: boolean): Promise<WorkRun> {
  const run = lock ? await workRunRepo.findForUpdate(db, runId) : await workRunRepo.findById(db, runId);
  if (run === undefined || run.ownerMembershipId !== me.membershipId) throw runNotFound();
  return run;
}

export async function listWorkRuns(deps: WorkspaceDeps, ctx: Context, limit: number): Promise<WorkRunView[]> {
  const me = member(ctx);
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const out: WorkRunView[] = [];
    for (const r of await workRunRepo.listMine(db, me.membershipId, limit)) out.push(runView(r, (await skillRepo.findById(db, r.skillId))?.name ?? 'A skill', await stageOf(db, r)));
    return out;
  }, { readOnly: true });
}

const decisionsOf = (rows: Awaited<ReturnType<typeof workDecisionRepo.listForRun>>): Decision[] => rows.map((d) => ({
  item: d.item, field: d.field, decision: d.decision, value: (d.value ?? null) as Scalar, note: d.note, by: d.decidedBy, at: d.decidedAt,
}));

export async function getWorkRun(deps: WorkspaceDeps, ctx: Context, runId: string) {
  const me = member(ctx);
  const { run, name, stage, decisions } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const r = await ownRun(db, me, runId, false);
    return { run: r, name: (await skillRepo.findById(db, r.skillId))?.name ?? 'A skill', stage: await stageOf(db, r), decisions: await workDecisionRepo.listForRun(db, r.id) };
  }, { readOnly: true });
  let evidence: Record<string, unknown> | null = null;
  if (run.evidenceFileId !== null) {
    const file = await deps.services.call(downloadFile, { params: { fileId: run.evidenceFileId } }, options(ctx));
    evidence = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')) as Record<string, unknown>;
  }
  const view = runView(run, name, stage);
  if (view.published.length > 0) view.published = await publishedNow(deps, ctx, view.published);
  return {
    run: view, evidence,
    decisions: decisions.map((d) => ({ item: d.item, field: d.field, decision: d.decision, value: (d.value ?? null) as never, note: d.note, decidedBy: d.decidedBy, decidedAt: d.decidedAt })),
  };
}

/** People's decisions recorded, and the run worked out again with them in the background. */
export async function decideWorkRun(deps: WorkspaceDeps, ctx: Context, runId: string, input: {
  decisions: { item: number; field: string | null; decision: Decision['decision']; value?: Scalar | undefined; note?: string | undefined }[]; lockVersion: number;
}): Promise<WorkRunView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const view = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const run = await ownRun(db, me, runId, true);
    if (run.lockVersion !== input.lockVersion) throw stale();
    if (run.purpose === 'test') throw testRunOnly();
    if (run.state !== 'review') throw new AppError('conflict', run.state === 'produced' ? 'its deliverables are made: start a new run to change them' : 'it is still being worked out', { code: 'workspace.work_run_not_in_review' });
    for (const d of input.decisions) {
      if ((d.decision === 'set' || d.decision === 'choose') && d.value === undefined) throw new AppError('validation', `${d.decision} needs a value`, { code: 'workspace.work_decision_value' });
      await workDecisionRepo.insert(db, {
        id: uuidv7(), organisationId: me.organisationId, runId, item: d.item, field: d.field, decision: d.decision,
        value: d.value === undefined ? null : d.value as never, note: d.note ?? null, decidedBy: me.membershipId,
      });
    }
    const job = await enqueueJob(db, me.request, { kind: WORK_RUN_JOB, service: 'workspace', subject: { runId } });
    const updated = (await workRunRepo.update(db, runId, { state: 'queued', jobId: job.id, lockVersion: run.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'work_run_decided', resource: { type: 'work_run', id: runId }, detail: { decisions: input.decisions.length } });
    return runView(updated, (await skillRepo.findById(db, run.skillId))?.name ?? 'A skill', null);
  });
  deps.wake?.();
  return view;
}

// ----------------------------------------------------------------------------- the work, in the background

/** A table the person gave: an Excel workbook's first sheet or a CSV, by its header row. */
function tableOf(name: string, contentType: string, bytes: Buffer): Table {
  if (contentType === XLSX || /\.xlsx$/i.test(name)) {
    const book = parseWorkbook(bytes);
    return { name, header: book.header, rows: book.rows, dateSystem: book.dateSystem };
  }
  if (/csv|tab-separated|text\/plain/.test(contentType) || /\.(csv|tsv|txt)$/i.test(name)) {
    const parsed = parseDelimited(bytes, /\.tsv$/i.test(name) || contentType.includes('tab-separated') ? '\t' : ',');
    return { name, header: parsed.header, rows: parsed.rows, dateSystem: 1900 };
  }
  throw new AppError('validation', `${name} is not a spreadsheet or CSV file Silo reads`, { code: 'workspace.work_input_unreadable' });
}

/** Another piece of work's settled items as a table: a row for each item kept, a column for each of its fields, by its label. */
export function tableOfWork(name: string, columns: readonly { key: string; label: string }[], evidence: Evidence): Table {
  const text = (v: Scalar | undefined): string => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v));
  return {
    name, header: columns.map((c) => c.label), dateSystem: 1900,
    rows: evidence.items.filter((it) => !it.excluded).map((it) => Object.fromEntries(columns.map((c) => [c.label, text(it.values[c.key]?.value)]))),
  };
}

/**
 * Records of a type whose property is one of the keys, found as the person by the executor (its access re-resolved for
 * them, pushed down where the system can), each with its source records by identifier: where every value came from.
 */
function finder(deps: WorkspaceDeps, ctx: Context, lineage: Map<string, { node: NodeRef; relation: Relation }>) {
  let manifest: Awaited<ReturnType<typeof readManifest>> | undefined;
  const readManifest = () => deps.services.call(getManifest, { query: {} }, options(ctx));
  return async (request: { objectType: string; property: string; keys: readonly string[]; read: readonly string[] }) => {
    manifest ??= await readManifest();
    const type = manifest.objectTypes.find((t) => t.apiName === request.objectType && t.status === 'active');
    if (type === undefined) throw new AppError('conflict', `the organisation model has no ${request.objectType} now`, { code: 'workspace.work_type_gone' });
    const prop = (api: string) => type.properties.find((p) => p.apiName === api && p.status === 'active');
    const match = prop(request.property);
    if (match === undefined) throw new AppError('conflict', `${request.objectType} has no ${request.property} now`, { code: 'workspace.work_property_gone' });
    const select = [...new Set([request.property, ...request.read])].map(prop).filter((p) => p !== undefined).map((p) => ({ node: 0, property: p.identityId }));
    const out: Found = new Map<string, FoundRecord[]>();
    // Left out because their systems disagree on the property matched (8 Dec 2026): said, not taken for none.
    let leftOut = 0;
    // At most a thousand keys a plan.
    for (let at = 0; at < request.keys.length; at += 1_000) {
      const keys = request.keys.slice(at, at + 1_000);
      const answer = await deps.services.call(runPlan, {
        body: {
          plan: { schemaVersion: '1', ontologyVersionId: manifest.version.id, nodes: [{ objectTypeId: type.id, filters: [{ property: match.identityId, op: 'in', value: { param: 'p1' } }] }], select } as never,
          parameters: { p1: [...keys] }, references: true, useCache: false,
        },
      }, options(ctx));
      if (answer.outcome !== 'answer') {
        throw new AppError('conflict', `${request.objectType} records could not be read: ${answer.outcome === 'refusal' ? answer.refusal.reason : 'not answered'}`, { code: 'workspace.work_records_refused' });
      }
      leftOut += answer.result.coverage.excludedByDispute;
      const objects = [...answer.result.page.objects];
      for (let page = 1; page < answer.result.page.count; page += 1) objects.push(...(await deps.services.call(readResultPage, { params: { queryId: answer.result.queryId, page } }, options(ctx))).objects);
      for (const column of answer.result.lineage) {
        lineage.set(`t${column.objectTypeVersionId}`, { node: { kind: 'object_type_version', refId: type.id, version: column.objectTypeVersionId }, relation: 'exported_from' });
        for (const s of column.sources) lineage.set(`c${s.connectionId}${s.connectorVersion}`, { node: { kind: 'connection', refId: s.connectionId, version: s.connectorVersion }, relation: 'exported_from' });
      }
      for (const o of objects) {
        const key = o.values[request.property];
        if (key === null || key === undefined) continue;
        const record: FoundRecord = {
          id: o.id, values: o.values, withheld: [...o.masked, ...o.redacted, ...o.disputed], records: (o.records ?? []).map((r) => ({ connectionId: r.connectionId, sourceObject: r.sourceObject, reference: r.reference })),
        };
        out.set(String(key), [...(out.get(String(key)) ?? []), record]);
      }
    }
    // The properties its systems are matched on: what a lookup can match on instead, where the systems agree.
    const agreedOn = type.matchKeys.flatMap((k) => type.properties.filter((p) => p.identityId === k.propertyIdentityId).map((p) => p.apiName));
    return Object.assign(out, { leftOutForDispute: leftOut, agreedOn });
  };
}

type Lineage = readonly { node: NodeRef; relation: Relation }[];

/** What a file made from these inputs carries: lineage nodes to name, and the markings they bring. */
async function carried(deps: WorkspaceDeps, ctx: Context, runId: string, lineage: Lineage, inputFiles: readonly string[]) {
  // Every record read and every file given: what it was made from carries its markings, whichever it was.
  const fromFiles = inputFiles.map((id) => ({ node: { kind: 'export' as const, refId: id, version: '1' }, relation: 'exported_from' as const }));
  const inputs = lineage.length + fromFiles.length > 0 ? [...lineage, ...fromFiles]
    : [{ node: { kind: 'export' as const, refId: runId, version: '1' }, relation: 'exported_from' as const }];
  const { markings } = await deps.services.call(previewExportMarkings, { body: { inputs: inputs as never } }, options(ctx));
  return { inputs, markings };
}

/** A file into Files from the run, with the markings of what it was made from (printed on it). */
async function keep(deps: WorkspaceDeps, ctx: Context, runId: string, file: { name: string; contentType: string; bytes: Buffer; key: string },
  lineage: Lineage, inputFiles: readonly string[], known?: Awaited<ReturnType<typeof carried>>) {
  const { inputs, markings } = known ?? await carried(deps, ctx, runId, lineage, inputFiles);
  return deps.services.call(createExport, {
    body: {
      name: file.name, contentType: file.contentType as never, content: file.bytes.toString('base64'), source: { kind: 'work_run', workRunId: runId },
      inputs: inputs as never,
      printedMarkingIds: markings.map((m) => m.id), fieldPolicies: [], connectionIds: [...new Set(lineage.filter((l) => l.node.kind === 'connection').map((l) => l.node.refId))],
    },
  }, { ...options(ctx), idempotencyKey: `work.${runId}.${file.key}.${Date.now()}` });
}

export function workRunJob(deps: WorkspaceDeps): JobHandler {
  const pool = deps.databases.pool('control');
  const fail = (request: Context['request'], id: string, code: string, message: string) => inTransaction(pool, request, async (db) => {
    const r = await workRunRepo.findForUpdate(db, id);
    if (r !== undefined && (r.state === 'queued' || r.state === 'working')) {
      await workRunRepo.update(db, id, { state: 'failed', failureCode: code, failureMessage: message.slice(0, 500), finishedAt: new Date().toISOString(), lockVersion: r.lockVersion + 1 });
    }
  });
  return {
    kind: WORK_RUN_JOB,
    async run(job) {
      const { runId } = job.job.subject as { runId: string };
      const ctx: Context = { request: job.ctx.request, correlationId: job.ctx.correlationId, caller: 'workspace' };
      const me = member(ctx);
      const loaded = await inTransaction(pool, me.request, async (db) => {
        const r = await workRunRepo.findForUpdate(db, runId);
        if (r === undefined || r.state !== 'queued') return undefined;
        const updated = (await workRunRepo.update(db, runId, { state: 'working', lockVersion: r.lockVersion + 1 }))!;
        return { run: updated, version: (await skillVersionRepo.findVersion(db, r.skillId, r.skillVersion))!, decisions: await workDecisionRepo.listForRun(db, runId), skillName: (await skillRepo.findById(db, r.skillId))?.name ?? 'Work' };
      });
      if (loaded === undefined) return { runId };
      try {
        const def = skillDefinition.parse(loaded.version.definition);
        await job.stage('reading_inputs');
        const tables = new Map<string, Table>();
        const values: Record<string, Scalar> = {};
        const files: string[] = [];
        for (const [k, given] of Object.entries(loaded.run.inputs as RunInputs)) {
          if ('value' in given) {
            values[k] = given.value;
            continue;
          }
          const input = def.inputs.find((i) => i.key === k);
          if (input?.kind !== 'table') continue;
          const file = await deps.services.call(downloadFile, { params: { fileId: given.fileId } }, options(ctx));
          files.push(given.fileId);
          tables.set(k, given.fromRun === undefined ? tableOf(file.name, file.contentType, Buffer.from(file.content, 'base64'))
            : tableOfWork(given.name ?? 'Finished work', given.columns ?? [], (JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')) as { evidence: Evidence }).evidence));
        }
        await job.stage('finding_records');
        const lineage = new Map<string, { node: NodeRef; relation: Relation }>();
        const evidence = await evaluate(def, { tables, values }, finder(deps, ctx, lineage), undefined, decisionsOf(loaded.decisions), { by: me.membershipId });
        await job.stage('keeping_evidence');
        // UI polish, 8 Dec 2026: "Evidence 01a25648.json" in Files; named by the work and the values it was given.
        const given = Object.entries(values).filter(([, v]) => v !== null && v !== '').slice(0, 2).map(([, v]) => String(v)).join(', ');
        const evidenceName = `${loaded.skillName.slice(0, 80)}${given === '' ? '' : `, ${given.slice(0, 60)}`}, evidence.json`.replace(/[\\/:*?"<>|]+/g, '-');
        const kept = await keep(deps, ctx, runId, { name: evidenceName, contentType: 'application/json', bytes: Buffer.from(JSON.stringify({ skillVersion: loaded.version.version, evidence }), 'utf8'), key: 'evidence' },
          [...lineage.values()], files);
        await inTransaction(pool, me.request, async (db) => {
          const r = (await workRunRepo.findForUpdate(db, runId))!;
          await workRunRepo.update(db, runId, {
            state: 'review', evidenceFileId: kept.id, counts: evidence.counts as never, finishedAt: new Date().toISOString(), failureCode: null, failureMessage: null,
            lockVersion: r.lockVersion + 1, inputs: Object.fromEntries(Object.entries(loaded.run.inputs as RunInputs).map(([k, v]) => [k, v])) as never,
          });
        });
        // A test case's run: its answers compared with the case's known answers, never produced.
        if (loaded.run.purpose === 'test') await judgeTest(deps, ctx, runId, evidence);
        return { runId, items: evidence.counts.items, open: evidence.counts.open };
      } catch (error) {
        const message = isAppError(error) && ['validation', 'conflict', 'forbidden', 'not_found', 'bounds', 'unavailable', 'source_unreachable'].includes(error.category)
          ? error.message : 'Something went wrong while Silo worked it out. Try again.';
        if (!isAppError(error)) deps.logger.failure('a work run failed', error, { event: 'workspace.work_run_failed' });
        await fail(me.request, runId, isAppError(error) ? error.code : 'workspace.work_run_failed', message);
        if (loaded.run.purpose === 'test') {
          await inTransaction(pool, me.request, async (db) => {
            const result = await skillTestResultRepo.findByRun(db, runId);
            if (result?.state === 'running') await skillTestResultRepo.update(db, result.id, { state: 'error', failureCode: isAppError(error) ? error.code : 'workspace.work_run_failed', finishedAt: new Date().toISOString() });
          });
        }
        throw new AppError('conflict', message, { code: 'workspace.work_run_failed' });
      }
    },
    async ended(job, end, ctx) {
      const { runId } = job.subject as { runId: string };
      await fail(ctx.request, runId, `jobs.${end}`, end === 'cancelled' ? 'Cancelled.' : 'It stopped before it finished. Try again.');
    },
  };
}

// ----------------------------------------------------------------------------- the deliverables

/** Once nothing is open: each deliverable filled from the settled values (the person's own template exactly, or a plain sheet), into Files. */
export async function produceWorkRun(deps: WorkspaceDeps, ctx: Context, runId: string, input: { entered: Record<string, Scalar>; lockVersion: number }): Promise<WorkRunView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const { run, version, skill } = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const r = await ownRun(db, me, runId, false);
    return { run: r, version: (await skillVersionRepo.findVersion(db, r.skillId, r.skillVersion))!, skill: (await skillRepo.findById(db, r.skillId))! };
  }, { readOnly: true });
  if (run.lockVersion !== input.lockVersion) throw stale();
  if (run.purpose === 'test') throw testRunOnly();
  if (run.state !== 'review' || run.evidenceFileId === null) throw new AppError('conflict', 'it is not ready to produce', { code: 'workspace.work_run_not_in_review' });
  const def = skillDefinition.parse(version.definition);
  const stored = JSON.parse(Buffer.from((await deps.services.call(downloadFile, { params: { fileId: run.evidenceFileId } }, options(ctx))).content, 'base64').toString('utf8')) as { evidence: Evidence };
  const evidence = stored.evidence;
  if (evidence.counts.open > 0) throw new AppError('conflict', `${evidence.counts.open} ${evidence.counts.open === 1 ? 'thing is' : 'things are'} still open: decide them first`, { code: 'workspace.work_run_open' });
  const given = Object.fromEntries(Object.entries(run.inputs as RunInputs).flatMap(([k, v]) => ('value' in v ? [[k, v.value]] : [])));
  // What a person enters for the deliverables: every one asked for, given now.
  const asked = def.deliverables.flatMap((d) => d.values.filter((v) => v.from.kind === 'person').map((v) => v.key));
  const missing = asked.filter((k) => input.entered[k] === undefined || input.entered[k] === null || input.entered[k] === '');
  if (missing.length > 0) throw new AppError('validation', `enter ${missing.join(', ')} first`, { code: 'workspace.work_entry_missing', details: { missing: missing.join(',') } });
  const lineage = [{ node: { kind: 'export' as const, refId: run.evidenceFileId, version: '1' }, relation: 'exported_from' as const }];
  // The markings the evidence carries travel on every deliverable, printed where its template says ({{markings}}).
  const known = await carried(deps, ctx, runId, lineage, []);
  const markingText = known.markings.map((m) => m.name).join(', ');
  const preparedBy = (await deps.services.call(listDirectory, {}, options(ctx))).members.find((m) => m.membershipId === me.membershipId)?.displayName ?? 'Unknown';
  const made: { key: string; name: string; fileId: string }[] = [];
  for (const d of def.deliverables) {
    const filling = fillingOf(def, evidence, { today: isoToday(), preparedBy, skill: skill.name, version: version.version }, given, input.entered, d);
    filling.values['markings'] = markingText;
    let bytes: Buffer;
    let contentType: string;
    let extension: string;
    if (d.template !== undefined) {
      const template = await inTransaction(deps.databases.pool('control'), me.request, (db) => skillFileRepo.findById(db, d.template!), { readOnly: true });
      if (template === undefined || template.skillId !== skill.id) throw new AppError('conflict', `${d.name}: its template is not one of the skill's files`, { code: 'workspace.skill_template_missing' });
      const raw = template.bytes;
      if (known.markings.length > 0 && !readTemplate(raw).values.includes('markings')) {
        throw new AppError('conflict', `${d.name}: what it holds is marked ${markingText}, and its template has no place for the markings: add {{markings}} to it`, { code: 'workspace.template_no_markings' });
      }
      bytes = fillTemplate(raw, filling);
      contentType = template.contentType === DOCX || /\.docx$/i.test(template.name) ? DOCX : XLSX;
      extension = contentType === DOCX ? 'docx' : 'xlsx';
    } else {
      const columns = d.columns ?? [];
      const labelOf = (k: string) => def.fields.find((f) => f.key === k)?.label ?? k;
      bytes = renderWorkbookXlsx([{ name: d.name.slice(0, 31), rows: [columns.map(labelOf), ...filling.lists.items.map((i) => columns.map((c) => i[c] ?? null))] }], known.markings.map((m) => m.name));
      contentType = XLSX;
      extension = 'xlsx';
    }
    const file = await keep(deps, ctx, runId, { name: `${d.name}.${extension}`, contentType, bytes, key: d.key }, lineage, [], known);
    made.push({ key: d.key, name: d.name, fileId: file.id });
  }
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const r = await ownRun(db, me, runId, true);
    if (r.lockVersion !== input.lockVersion) throw stale();
    const updated = (await workRunRepo.update(db, runId, { state: 'produced', deliverableFileIds: made as never, producedAt: new Date().toISOString(), lockVersion: r.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'work_run_produced', resource: { type: 'work_run', id: runId }, detail: { deliverables: made.length } });
    return runView(updated, skill.name, null);
  });
}

// ----------------------------------------------------------------------------- test cases (J5)

export interface SkillTestView {
  id: string; name: string; sourceRunId: string; createdBy: string; createdAt: string;
  /** On the version asked about: its latest result, or none yet. */
  result: { state: 'running' | 'passed' | 'failed' | 'error'; differences: Difference[]; failureCode: string | null; runId: string; finishedAt: string | null } | null;
}

/** A run a person settled, kept as a case with known answers: its inputs, and its evidence as what the skill must find again. */
export async function keepRunAsTest(deps: WorkspaceDeps, ctx: Context, runId: string, name: string): Promise<SkillTestView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    const run = await ownRun(db, me, runId, false);
    if (run.purpose !== 'work' || (run.state !== 'review' && run.state !== 'produced') || run.evidenceFileId === null) {
      throw new AppError('conflict', 'a case is kept from work that has been worked out', { code: 'workspace.test_from_unfinished' });
    }
    const row = await skillTestRepo.insert(db, {
      id: uuidv7(), organisationId: me.organisationId, skillId: run.skillId, name, sourceRunId: run.id, inputs: run.inputs as never,
      expectedFileId: run.evidenceFileId, createdBy: me.membershipId,
    });
    return { id: row.id, name: row.name, sourceRunId: row.sourceRunId, createdBy: row.createdBy, createdAt: row.createdAt, result: null };
  });
}

export async function listSkillTests(deps: WorkspaceDeps, ctx: Context, skillId: string, version: number): Promise<SkillTestView[]> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  return inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await load(db, skillId);
    const results = await skillTestResultRepo.listForVersion(db, skillId, version);
    return (await skillTestRepo.listForSkill(db, skillId)).map((t) => {
      const r = results.find((x) => x.testId === t.id);
      return {
        id: t.id, name: t.name, sourceRunId: t.sourceRunId, createdBy: t.createdBy, createdAt: t.createdAt,
        result: r === undefined ? null : { state: r.state, differences: r.differences as unknown as Difference[], failureCode: r.failureCode, runId: r.runId, finishedAt: r.finishedAt },
      };
    });
  }, { readOnly: true });
}

/** Every case run on a version, as the person asking (each a run of its own, never produced). */
export async function runSkillTests(deps: WorkspaceDeps, ctx: Context, skillId: string, version: number): Promise<number> {
  const me = member(ctx);
  const started = await inTransaction(deps.databases.pool('control'), me.request, async (db) => {
    await load(db, skillId);
    const v = await skillVersionRepo.findVersion(db, skillId, version);
    if (v === undefined) throw new AppError('not_found', 'no such version', { code: 'workspace.skill_version_not_found' });
    let n = 0;
    for (const t of await skillTestRepo.listForSkill(db, skillId)) {
      const id = uuidv7();
      const job = await enqueueJob(db, me.request, { kind: WORK_RUN_JOB, service: 'workspace', subject: { runId: id } });
      await workRunRepo.insert(db, {
        id, organisationId: me.organisationId, ownerMembershipId: me.membershipId, skillId, skillVersion: version, purpose: 'test', inputs: t.inputs as never, jobId: job.id,
      });
      await skillTestResultRepo.insert(db, { id: uuidv7(), organisationId: me.organisationId, testId: t.id, skillId, skillVersion: version, runId: id });
      n += 1;
    }
    return n;
  });
  if (started > 0) deps.wake?.();
  return started;
}

/** A test run's answers against its case's known answers. */
async function judgeTest(deps: WorkspaceDeps, ctx: Context, runId: string, actual: Evidence): Promise<void> {
  const me = member(ctx);
  const pool = deps.databases.pool('control');
  const test = await inTransaction(pool, me.request, async (db) => {
    const result = await skillTestResultRepo.findByRun(db, runId);
    return result === undefined ? undefined : { result, test: (await skillTestRepo.findById(db, result.testId))! };
  });
  if (test === undefined) return;
  let state: 'passed' | 'failed' | 'error';
  let differences: Difference[] = [];
  let failureCode: string | null = null;
  try {
    const file = await deps.services.call(downloadFile, { params: { fileId: test.test.expectedFileId } }, options(ctx));
    const expected = (JSON.parse(Buffer.from(file.content, 'base64').toString('utf8')) as { evidence: Evidence }).evidence;
    differences = compareEvidence(expected, actual);
    state = differences.length === 0 ? 'passed' : 'failed';
  } catch (error) {
    // The known answers could not be read by the person running the case (a file they cannot open): said, never passed.
    state = 'error';
    failureCode = isAppError(error) ? error.code : 'workspace.test_expected_unreadable';
  }
  await inTransaction(pool, me.request, (db) => skillTestResultRepo.update(db, test.result.id, { state, differences: differences.slice(0, 500) as never, failureCode, finishedAt: new Date().toISOString() }));
}

// ----------------------------------------------------------------------------- publishing (J3)

/**
 * Once the work is produced with an approved version: each publishing step proposed through its Action type, as the
 * person, for each item kept (or once for the whole piece of work). Each is governed as every Action is (the type's
 * policy and approvals, verification, undo); nothing is written here. What was proposed is kept on the run.
 */
export async function publishWorkRun(deps: WorkspaceDeps, ctx: Context, runId: string, input: { lockVersion: number }): Promise<WorkRunView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'skill.save' });
  const pool = deps.databases.pool('control');
  const { run, version, skill } = await inTransaction(pool, me.request, async (db) => {
    const r = await ownRun(db, me, runId, false);
    return { run: r, version: (await skillVersionRepo.findVersion(db, r.skillId, r.skillVersion))!, skill: (await skillRepo.findById(db, r.skillId))! };
  }, { readOnly: true });
  if (run.lockVersion !== input.lockVersion) throw stale();
  if (run.purpose === 'test') throw testRunOnly();
  if (run.state !== 'produced' || run.evidenceFileId === null) throw new AppError('conflict', 'it is published once its deliverables are produced', { code: 'workspace.publish_not_produced' });
  if ((run.published as Published[]).length > 0) throw new AppError('conflict', 'it has been published: see what was proposed', { code: 'workspace.published_already' });
  if (version.reviewedBy === null || (version.state !== 'approved' && version.state !== 'superseded')) {
    throw new AppError('conflict', 'only work done with an approved version is published: a version being tried publishes nothing', { code: 'workspace.publish_unapproved' });
  }
  const def = skillDefinition.parse(version.definition);
  if (def.publish.length === 0) throw new AppError('conflict', 'this skill publishes nothing', { code: 'workspace.publish_none' });
  const evidenceFile = await deps.services.call(downloadFile, { params: { fileId: run.evidenceFileId } }, options(ctx));
  const evidence = (JSON.parse(Buffer.from(evidenceFile.content, 'base64').toString('utf8')) as { evidence: Evidence }).evidence;
  if (!ready(evidence)) throw new AppError('conflict', 'something in it is still open', { code: 'workspace.work_run_open' });

  const types = (await deps.services.call(listActionTypes, { query: { status: 'confirmed', limit: 500 } }, options(ctx))).actionTypes;
  const given = Object.fromEntries(Object.entries(run.inputs as RunInputs).flatMap(([k, v]) => ('value' in v ? [[k, v.value]] : [])));
  const produced = run.deliverableFileIds as { key: string; name: string; fileId: string }[];
  const files = new Map<string, { name: string; content: string }>();
  const deliverable = async (key: string, part: 'content' | 'name'): Promise<string | null> => {
    const d = produced.find((x) => x.key === key);
    if (d === undefined) return null;
    if (part === 'name') return d.name;
    if (!files.has(key)) {
      const f = await deps.services.call(downloadFile, { params: { fileId: d.fileId } }, options(ctx));
      files.set(key, { name: f.name, content: f.content });
    }
    return files.get(key)!.content;
  };
  const out: Published[] = [];
  for (const step of def.publish) {
    const type = types.find((t) => t.apiName === step.actionType);
    const targets = step.per === 'work' ? [undefined] : evidence.items.filter((it) => !it.excluded);
    for (const it of targets) {
      const at = { step: step.key, item: it?.index ?? -1 };
      if (type === undefined) {
        out.push({ ...at, mutationId: null, status: 'refused', reason: 'workspace.publish_type_gone' });
        continue;
      }
      const parameters: Record<string, string | number | boolean> = {};
      for (const [name, s] of Object.entries(step.parameters)) {
        const v = s.kind === 'field' ? it?.values[s.field]?.value ?? null : s.kind === 'value' ? given[s.input] ?? null : s.kind === 'constant' ? s.value : await deliverable(s.deliverable, s.part);
        if (v !== null) parameters[name] = v;
      }
      // The record it changes: the one the lookup found, by its source records (read by a field from it).
      const found = step.target === undefined || it === undefined ? undefined : def.fields
        .filter((f) => f.source.kind === 'record' && f.source.lookup === step.target)
        .map((f) => it.values[f.key]?.source).find((s) => s?.kind === 'record' && s.records.length > 0);
      const references = found?.kind === 'record' ? found.records.map((r) => ({ connectionId: r.connectionId, reference: r.reference })) : [];
      if (step.target !== undefined && references.length === 0) {
        out.push({ ...at, mutationId: null, status: 'refused', reason: 'workspace.publish_no_record' });
        continue;
      }
      try {
        const m = await deps.services.call(proposeMutation, {
          body: { actionTypeId: type.id, parameters, objects: references, intent: `${skill.name}: ${step.label}${it === undefined ? '' : ` for ${it.label}`}`.slice(0, 4_000) },
        }, { ...options(ctx), idempotencyKey: `work.${runId}.publish.${step.key}.${at.item}` });
        out.push({ ...at, mutationId: m.id, status: m.status, reason: m.status === 'refused' ? (m.refusedStage ?? 'refused') : null });
      } catch (error) {
        out.push({ ...at, mutationId: null, status: 'refused', reason: isAppError(error) ? error.code : 'workspace.publish_failed' });
      }
    }
  }
  return inTransaction(pool, me.request, async (db) => {
    const r = (await workRunRepo.findForUpdate(db, runId))!;
    if ((r.published as Published[]).length > 0) throw new AppError('conflict', 'it has been published: see what was proposed', { code: 'workspace.published_already' });
    const saved = (await workRunRepo.update(db, runId, { published: out as never, publishedAt: new Date().toISOString(), lockVersion: r.lockVersion + 1 }))!;
    await recordEvent(db, me, ctx.correlationId, {
      event: 'work_run_published', resource: { type: 'work_run', id: runId },
      detail: { proposed: out.filter((p) => p.mutationId !== null).length, refused: out.filter((p) => p.mutationId === null).length },
    });
    return runView(saved, skill.name, null);
  });
}

/** What was proposed, its states read again now (the run keeps them as they were when proposed). */
async function publishedNow(deps: WorkspaceDeps, ctx: Context, published: Published[]): Promise<Published[]> {
  const terminal = new Set<string>(TERMINAL_STATUSES);
  let read = 0;
  const out: Published[] = [];
  for (const p of published) {
    if (p.mutationId === null || terminal.has(p.status) || read >= 50) {
      out.push(p);
      continue;
    }
    read += 1;
    try {
      const m = await deps.services.call(getMutation, { params: { mutationId: p.mutationId } }, options(ctx));
      out.push({ ...p, status: m.status });
    } catch {
      out.push(p);
    }
  }
  return out;
}
