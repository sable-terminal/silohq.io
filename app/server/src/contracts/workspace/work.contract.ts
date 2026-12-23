// Skills and their runs (8 Dec 2026; docs/siloWorkProgramme.doc.md J2, J3): the organisation's library of ways to do a
// piece of work, each versioned and approved by someone who did not write it; and each time one is done, run as the
// person who runs it, its evidence (every value with where it came from and what is flagged) kept in Files, people's
// decisions on what is flagged, and the deliverables produced once nothing is open.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { fileView } from '../files/file.contract.ts';
import { skillDefinition, skillFinding } from './skill.contract.ts';

const CALLERS = ['gateway'] as const;
const scalar = z.union([z.string().max(2_000), z.number(), z.boolean(), z.null()]);

export const skillView = z.object({
  id: z.uuid(), name: z.string(), description: z.string().nullable(), ownerMembershipId: z.uuid(),
  origin: z.enum(['person', 'silo', 'run', 'import']),
  /** The version people run; null until one is approved. */
  approvedVersion: z.int().nullable(),
  /** The version being worked on, where there is one. */
  open: z.object({ version: z.int(), state: z.enum(['draft', 'review', 'returned']), findings: z.int() }).nullable(),
  createdAt: z.string(), updatedAt: z.string(), lockVersion: z.int(),
});
export type SkillView = z.infer<typeof skillView>;

export const skillVersionView = z.object({
  id: z.uuid(), skillId: z.uuid(), version: z.int(), state: z.enum(['draft', 'review', 'approved', 'returned', 'superseded']),
  /** SKILL.md: the procedure in words. */
  procedure: z.string(),
  definition: z.record(z.string(), z.json()),
  findings: z.array(skillFinding),
  origin: z.enum(['person', 'silo', 'run', 'import', 'improvement']),
  basedOn: z.int().nullable(), changeNote: z.string().nullable(),
  authoredBy: z.uuid(), reviewedBy: z.uuid().nullable(), reviewedAt: z.string().nullable(), createdAt: z.string(), lockVersion: z.int(),
});
export type SkillVersionView = z.infer<typeof skillVersionView>;

const skillParams = z.strictObject({ skillId: z.uuid() });
const versionParams = z.strictObject({ skillId: z.uuid(), version: z.coerce.number().int().min(1) });
const draftBody = z.strictObject({
  procedure: z.string().max(100_000),
  /** As written: saved with what is wrong with it, and refused for review until it is right. */
  definition: z.record(z.string(), z.json()),
  changeNote: z.string().trim().max(2_000).optional(),
});

export const listSkills = defineContract({
  service: 'workspace', name: 'listSkills', method: 'GET', path: '/v1/skills', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(500).default(200) }),
  response: z.object({ skills: z.array(skillView) }),
});

export const getSkill = defineContract({
  service: 'workspace', name: 'getSkill', method: 'GET', path: '/v1/skills/:skillId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: skillParams,
  response: z.object({
    skill: skillView, versions: z.array(skillVersionView.omit({ procedure: true, definition: true })),
    /** How it is used: its work done, and what people decided in review, by field and decision (counts, never values). */
    usage: z.object({
      runs: z.int(),
      decisions: z.array(z.object({ field: z.string().nullable(), decision: z.enum(['confirm', 'set', 'exclude', 'choose']), count: z.int(), runs: z.int() })),
    }),
  }),
});

export const getSkillVersion = defineContract({
  service: 'workspace', name: 'getSkillVersion', method: 'GET', path: '/v1/skills/:skillId/versions/:version', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams, response: skillVersionView,
});

export const createSkill = defineContract({
  service: 'workspace', name: 'createSkill', method: 'POST', path: '/v1/skills', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: draftBody.extend({ name: z.string().trim().min(1).max(200), description: z.string().trim().max(1_000).optional() }),
  response: z.object({ skill: skillView, version: skillVersionView }), status: 201,
  maxBodyBytes: 1024 * 1024,
});

/** The version being worked on saved; after an approval, a new version from it. */
export const saveSkillDraft = defineContract({
  service: 'workspace', name: 'saveSkillDraft', method: 'PUT', path: '/v1/skills/:skillId/draft', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: skillParams,
  body: draftBody.extend({ lockVersion: z.int().min(1).optional() }),
  response: skillVersionView, maxBodyBytes: 1024 * 1024,
});

export const submitSkillVersion = defineContract({
  service: 'workspace', name: 'submitSkillVersion', method: 'POST', path: '/v1/skills/:skillId/versions/:version/submission', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams, body: z.strictObject({ lockVersion: z.int().min(1) }), response: skillVersionView,
});

/** Approved by someone who did not write it: the version people run from now; the one before is kept. */
export const decideSkillVersion = defineContract({
  service: 'workspace', name: 'decideSkillVersion', method: 'POST', path: '/v1/skills/:skillId/versions/:version/decision', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams,
  body: z.strictObject({ decision: z.enum(['approve', 'return']), lockVersion: z.int().min(1) }), response: skillVersionView,
});

/** A template or reference kept with a skill; for a Word or Excel file, what it asks for. */
export const skillFileView = z.object({
  id: z.uuid(), name: z.string(), contentType: z.string(), createdAt: z.string(),
  fields: z.object({ kind: z.enum(['docx', 'xlsx']), values: z.array(z.string()), lists: z.record(z.string(), z.array(z.string())) }).nullable(),
});
export type SkillFileView = z.infer<typeof skillFileView>;

export const addSkillFile = defineContract({
  service: 'workspace', name: 'addSkillFile', method: 'POST', path: '/v1/skills/:skillId/files', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: skillParams,
  body: z.strictObject({ name: z.string().trim().min(1).max(200), contentBase64: z.base64().min(4).max(14_000_000) }),
  response: skillFileView, status: 201, maxBodyBytes: 14_100_000,
});

export const listSkillFiles = defineContract({
  service: 'workspace', name: 'listSkillFiles', method: 'GET', path: '/v1/skills/:skillId/files', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: skillParams,
  response: z.object({ files: z.array(skillFileView) }),
});

/**
 * A skill as a folder (ENG-565; J2): SKILL.md (the procedure, its name and description at the top), skill.json (the
 * format, the definition, each template by its path) and templates/ (every file kept with the skill), zipped. Its tests
 * are not in it: they are kept from runs and hold the organisation's records. Exported from an approved version only
 * (reviewed content), into Files as the person's export (Files checks file.export).
 */
export const exportSkillPackage = defineContract({
  service: 'workspace', name: 'exportSkillPackage', method: 'POST', path: '/v1/skills/:skillId/packages', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params: skillParams,
  body: z.strictObject({
    /** An approved version (or one approved before); absent, the version people run. */
    version: z.int().min(1).optional(),
    folderId: z.uuid().optional(),
  }),
  response: z.object({ file: fileView, version: z.int(), templates: z.int() }), status: 201,
});

/**
 * A skill's folder, zipped, made a new skill: owned by the person who imports it, its templates kept with it and the
 * definition's paths pointing at them, checked against this organisation's names (what is wrong is its findings), and
 * approved by someone else before anyone runs it.
 */
export const importSkillPackage = defineContract({
  service: 'workspace', name: 'importSkillPackage', method: 'POST', path: '/v1/skill-packages', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    /** The zip, base64. */
    contentBase64: z.base64().min(4).max(40_000_000),
    /** A name of the person's own; absent, the package's. */
    name: z.string().trim().min(1).max(200).optional(),
  }),
  response: z.object({ skill: skillView, version: skillVersionView, templates: z.int() }), status: 201, maxBodyBytes: 40 * 1024 * 1024,
});

/**
 * A skill Silo writes (8 Dec 2026, J4): the person's words and what they have (a sample of the spreadsheet the work
 * starts from, read for its columns only; their templates and procedures, kept with the skill). Made now, completed in
 * the background (job skill_draft), a draft for them to try and someone else to approve.
 */
export const draftSkill = defineContract({
  service: 'workspace', name: 'draftSkill', method: 'POST', path: '/v1/skill-drafts', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    description: z.string().trim().min(10).max(8_000),
    name: z.string().trim().min(1).max(200).optional(),
    effort: z.enum(['low', 'medium', 'high']).default('medium'),
    files: z.array(z.strictObject({
      name: z.string().trim().min(1).max(200), role: z.enum(['sample', 'template', 'reference']),
      contentBase64: recordValue(z.base64().min(4).max(14_000_000)),
    })).max(10).default([]),
  }),
  response: z.object({ skill: skillView, jobId: z.uuid() }), status: 201, maxBodyBytes: 40 * 1024 * 1024,
});

/**
 * A change asked for in words (J5, evolution): a new draft version from the one in use (or the draft being worked on),
 * the request kept as its change note, rewritten by Silo in the background (job skill_draft) with what people decided in
 * review. Tested on the skill's cases and approved by someone else, as any version.
 */
export const askToChangeSkill = defineContract({
  service: 'workspace', name: 'askToChangeSkill', method: 'POST', path: '/v1/skills/:skillId/change-requests', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: skillParams,
  body: z.strictObject({ request: z.string().trim().min(5).max(4_000), effort: z.enum(['low', 'medium', 'high']).default('medium') }),
  response: z.object({ version: skillVersionView, jobId: z.uuid() }), status: 201,
});

// ----------------------------------------------------------------------------- runs

export const WORK_RUN_STATES = ['queued', 'working', 'review', 'produced', 'failed', 'cancelled'] as const;

export const workRunView = z.object({
  id: z.uuid(), skillId: z.uuid(), skillName: z.string(), skillVersion: z.int(), threadId: z.uuid().nullable(),
  /** test: a version run on one of the skill's cases, compared with its known answers and never produced. */
  purpose: z.enum(['work', 'test']),
  state: z.enum(WORK_RUN_STATES),
  /** How far it has got while working. */
  stage: z.string().nullable(),
  /** fromRun: another piece of work's settled items given as the table (skills composed); its evidence is the file. */
  inputs: z.record(z.string(), z.union([z.strictObject({ fileId: z.uuid(), name: z.string().nullable(), fromRun: z.uuid().optional() }), z.strictObject({ value: scalar })])),
  counts: z.object({ items: z.int(), ok: z.int(), flagged: z.int(), open: z.int() }).nullable(),
  evidenceFileId: z.uuid().nullable(),
  deliverables: z.array(z.object({ key: z.string(), name: z.string(), fileId: z.uuid() })),
  failureMessage: z.string().nullable(),
  createdAt: z.string(), finishedAt: z.string().nullable(), producedAt: z.string().nullable(), lockVersion: z.int(),
  /** What was proposed to systems through Actions once it was produced: by step and item (-1: the whole piece of work). */
  published: z.array(z.object({ step: z.string(), item: z.int(), mutationId: z.uuid().nullable(), status: z.string(), reason: z.string().nullable() })),
  publishedAt: z.string().nullable(),
});
export type WorkRunView = z.infer<typeof workRunView>;

const runParams = z.strictObject({ runId: z.uuid() });

export const startWorkRun = defineContract({
  service: 'workspace', name: 'startWorkRun', method: 'POST', path: '/v1/work-runs', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    skillId: z.uuid(),
    /** An approved version; or, for its author or a reviewer trying it, the version being worked on. Absent: the approved one. */
    version: z.int().min(1).optional(),
    /**
     * By input key: a file in Files, a spreadsheet or document given now (kept in Files with the run: record values), or a
     * value.
     */
    inputs: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), z.union([
      z.strictObject({ fileId: z.uuid() }), z.strictObject({ upload: z.strictObject({ name: z.string().trim().min(1).max(200), contentBase64: recordValue(z.base64().min(4).max(5_000_000)) }) }),
      z.strictObject({ value: scalar }),
      /** A table input given as another piece of work the person finished (produced): its items, by its fields' labels. */
      z.strictObject({ fromRun: z.uuid() }),
    ])),
    threadId: z.uuid().optional(),
  }),
  response: workRunView, status: 201, maxBodyBytes: 16 * 1024 * 1024,
});

export const listWorkRuns = defineContract({
  service: 'workspace', name: 'listWorkRuns', method: 'GET', path: '/v1/work-runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({ limit: z.coerce.number().int().min(1).max(200).default(50) }),
  response: z.object({ runs: z.array(workRunView) }),
});

/** A run, with its evidence as it was worked out (record values, read for the person from Files) and the decisions made. */
export const getWorkRun = defineContract({
  service: 'workspace', name: 'getWorkRun', method: 'GET', path: '/v1/work-runs/:runId', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: runParams,
  response: z.object({
    run: workRunView,
    evidence: recordValue(z.record(z.string(), z.json())).nullable(),
    decisions: z.array(z.object({ item: z.int(), field: z.string().nullable(), decision: z.enum(['confirm', 'set', 'exclude', 'choose']), value: z.json().nullable(), note: z.string().nullable(), decidedBy: z.uuid(), decidedAt: z.string() })),
  }),
});

/** People's decisions on what is flagged, recorded; the run worked out again with them. */
export const decideWorkRun = defineContract({
  service: 'workspace', name: 'decideWorkRun', method: 'POST', path: '/v1/work-runs/:runId/decisions', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: runParams,
  body: z.strictObject({
    decisions: z.array(z.strictObject({
      item: z.int().min(-1), field: z.string().max(80).nullable(), decision: z.enum(['confirm', 'set', 'exclude', 'choose']),
      value: scalar.optional(), note: z.string().trim().max(1_000).optional(),
    })).min(1).max(500),
    lockVersion: z.int().min(1),
  }),
  response: workRunView,
});

/** The deliverables produced, once nothing is open: each filled from the settled values, in Files. */
export const produceWorkRun = defineContract({
  service: 'workspace', name: 'produceWorkRun', method: 'POST', path: '/v1/work-runs/:runId/production', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: runParams,
  body: z.strictObject({
    /** What a person enters for each deliverable's one-value placeholders that a person gives, by key. */
    entered: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), scalar).default({}),
    lockVersion: z.int().min(1),
  }),
  response: workRunView,
  timeoutMs: 120_000,
});

// ----------------------------------------------------------------------------- test cases (J5)

/** Where a version's answer differs from a case's known answer: by the item's position and the field's key, never by value. */
export const testDifference = z.object({
  item: z.int(), field: z.string().nullable(), kind: z.enum(['value', 'flagged', 'unflagged', 'missing_item', 'extra_item']),
});

export const skillTestView = z.object({
  id: z.uuid(), name: z.string(), sourceRunId: z.uuid(), createdBy: z.uuid(), createdAt: z.string(),
  /** On the version asked about: its latest result, or null if it has not been run on it. */
  result: z.object({
    state: z.enum(['running', 'passed', 'failed', 'error']), differences: z.array(testDifference),
    failureCode: z.string().nullable(), runId: z.uuid(), finishedAt: z.string().nullable(),
  }).nullable(),
});
export type SkillTestView = z.infer<typeof skillTestView>;

/** A piece of work the person settled, kept as a case with known answers for the skill's every later version. */
export const keepRunAsTest = defineContract({
  service: 'workspace', name: 'keepRunAsTest', method: 'POST', path: '/v1/work-runs/:runId/test-case', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: runParams,
  body: z.strictObject({ name: z.string().trim().min(1).max(200) }),
  response: skillTestView, status: 201,
});

export const listSkillTests = defineContract({
  service: 'workspace', name: 'listSkillTests', method: 'GET', path: '/v1/skills/:skillId/versions/:version/tests', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams,
  response: z.object({ tests: z.array(skillTestView) }),
});

/** Every case run on a version again (each a run of its own, never produced), as the person asking. */
export const runSkillTests = defineContract({
  service: 'workspace', name: 'runSkillTests', method: 'POST', path: '/v1/skills/:skillId/versions/:version/test-runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: versionParams, body: z.strictObject({}),
  response: z.object({ started: z.int() }),
});

/**
 * The results proposed to systems through the skill's Action types, once produced with an approved version: each as the
 * person, governed as any Action is. Once only; what was proposed is kept on the run.
 */
export const publishWorkRun = defineContract({
  service: 'workspace', name: 'publishWorkRun', method: 'POST', path: '/v1/work-runs/:runId/publication', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: runParams, body: z.strictObject({ lockVersion: z.int().min(1) }),
  response: workRunView, timeoutMs: 270_000,
});
