// Migration checks (D436; docs/siloMigrationProgramme.doc.md): whether what the old systems hold arrived in the new one,
// and arrived right. Each side is a connection's object as that system holds it, by its own field names: not the
// ontology's merged objects, where a customer in two systems is one object.
//
// - A check names the old systems and the new one, the key a record keeps across the move (the new system usually holds
//   the old key in a field of its own, with a prefix per old system), the totals to add up, how to group them (a
//   currency, a status), and the fields to compare record by record.
// - A run is a background job, as the person who asked, who must be able to read every side. Counts and totals are asked
//   of each system (its own aggregate where its manifest pushes one down; otherwise Silo adds up what it reads, within
//   the engine's bound). Records are read page by page, in key order, each page asked of the system by its key.
// - A side that cannot be read whole is said, with why, and no record-by-record result is given: a partial read would
//   call records missing that were never read.
// - Kept: figures, and the differences as identifiers and field names (at most 100,000 a run, the newest five runs).
//   A difference's values are read from both systems when a person opens it, as that person, and never stored.

import { z } from 'zod';
import { stepFilter } from '../connect/step.contract.ts';
import { defineContract } from '../endpoint.contract.ts';

const CALLERS = ['gateway'] as const;
// ENG-558: a bulk load reads a check run (as its asker) to load only what the run found missing.

/** A field of a connection's object, by the manifest's name. */
const field = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'a field of the system\'s object');
const label = z.string().trim().min(1).max(100);
/** A system's codes as the new one writes them ("OPEN" to "Active"): the person's own words, never read from a record. */
const valueMap = z.record(z.string().max(200), z.string().max(200)).refine((m) => Object.keys(m).length <= 200, 'at most 200 codes');

const side = z.strictObject({
  label,
  connectionId: z.uuid(),
  object: field,
  /** What a record keeps across the move, to find its match: the old system's key, the field the new one keeps it in. */
  key: field,
  /** The record's own identifier in this system, to open it; the key where omitted. */
  identifier: field.optional(),
  /** Only these records take part (the active customers moved, the new system's records that came from the move). */
  filters: z.array(stepFilter).max(10).default([]),
});

export const oldSide = side.extend({
  /** What the new system holds as this record's key: the old key after this ("A-" before 1042). */
  keyPrefix: z.string().max(40).default(''),
});
export type OldSide = z.infer<typeof oldSide>;
export type NewSide = z.infer<typeof side>;

/** One field per old system, in the order they are named (null where that system has none), and the new system's. */
const perSide = { from: z.array(field.nullable()).min(1).max(10), to: field };

export const COMPARE_AS = ['text', 'exact', 'number', 'date', 'datetime', 'boolean'] as const;

export const migrationCheckDefinition = z.strictObject({
  from: z.array(oldSide).min(1).max(10),
  to: side,
  /** Keys compared without regard to case. */
  ignoreCase: z.boolean().default(false),
  /** Figures added up on each side and compared (the sum of an amount, a quantity); records are always counted. */
  totals: z.array(z.strictObject({ label, ...perSide })).max(10).default([]),
  /** Counts and totals per value of this field (a currency, a status), each old system's codes mapped to the new one's. */
  groupBy: z.strictObject({ label, ...perSide, map: valueMap.default({}) }).optional(),
  /**
   * Fields compared record by record. text: trimmed, spaces collapsed, any case; exact: as written; number: to places
   * decimal places; date: the calendar date; datetime: to the second; boolean: yes and no however written. map: an old
   * system's codes as the new one writes them, before comparing.
   */
  compare: z.array(z.strictObject({
    label, ...perSide,
    as: z.enum(COMPARE_AS).default('text'),
    places: z.int().min(0).max(6).default(2),
    map: valueMap.default({}),
  })).max(20).default([]),
}).superRefine((d, ctx) => {
  const sides = d.from.length;
  const lists: [string, { from: unknown[] }[]][] = [['totals', d.totals], ['compare', d.compare], ...(d.groupBy === undefined ? [] : [['groupBy', [d.groupBy]] as [string, { from: unknown[] }[]]])];
  for (const [name, items] of lists) {
    items.forEach((item, i) => {
      if (item.from.length !== sides) {
        ctx.addIssue({ code: 'custom', path: [name, ...(name === 'groupBy' ? [] : [i]), 'from'], message: `one field for each of the ${sides} old systems, or null` });
      }
    });
  }
  for (const [name, items] of [['totals', d.totals], ['compare', d.compare]] as const) {
    if (new Set(items.map((x) => x.label.toLowerCase())).size !== items.length) ctx.addIssue({ code: 'custom', path: [name], message: 'each has its own name' });
  }
  if (new Set([...d.from.map((s) => s.label.toLowerCase()), d.to.label.toLowerCase()]).size !== sides + 1) {
    ctx.addIssue({ code: 'custom', path: ['from'], message: 'each system has its own name' });
  }
});
export type MigrationCheckDefinition = z.infer<typeof migrationCheckDefinition>;
export type MigrationCheckDefinitionInput = z.input<typeof migrationCheckDefinition>;

// ----------------------------------------------------------------------------- what a run found

/** How one side was counted and read: -1 the new system, else an old one by its position. */
export const runSide = z.object({
  side: z.int().min(-1).max(9),
  label: z.string(),
  counted: z.object({
    /** Records, or null where it could not be counted (refused says why). */
    records: z.number().nullable(),
    /** Each total by its position in the definition; null where this system has no field for it, or it was not counted. */
    totals: z.array(z.number().nullable()),
    /** The system counted and added up itself (source), or Silo did from what it read (silo). */
    by: z.enum(['source', 'silo']).nullable(),
    refused: z.string().nullable(),
  }),
  read: z.object({
    /** Read whole, so every record took part; else why not. */
    whole: z.boolean(),
    records: z.number(),
    withoutKey: z.number(),
    /** Records sharing a key with another of the same system. */
    duplicates: z.number(),
    refused: z.string().nullable(),
  }),
});
export type RunSide = z.infer<typeof runSide>;

export const runGroup = z.object({
  /** The group's value as the new system writes it; null for records with none. */
  value: z.string().nullable(),
  old: z.object({ records: z.number().nullable(), totals: z.array(z.number().nullable()) }),
  new: z.object({ records: z.number().nullable(), totals: z.array(z.number().nullable()) }),
});
export type RunGroup = z.infer<typeof runGroup>;

export const runResult = z.object({
  sides: z.array(runSide),
  /** The old systems together against the new one; null where a side could not be counted. */
  records: z.object({ old: z.number().nullable(), new: z.number().nullable() }),
  totals: z.array(z.object({ label: z.string(), old: z.number().nullable(), new: z.number().nullable() })),
  /** Per group, where the check groups; null where any side could not be grouped. */
  groups: z.array(runGroup).nullable(),
  /** Whether records were compared one by one: only when every side was read whole. */
  compared: z.boolean(),
  differences: z.object({
    onlyOld: z.number(), onlyNew: z.number(), different: z.number(), duplicate: z.number(),
    /** For different: how many records differ in each compared field, by its position. */
    byField: z.array(z.number()),
  }),
});
export type RunResult = z.infer<typeof runResult>;

export const migrationCheckRunView = z.object({
  id: z.uuid(),
  checkId: z.uuid(),
  checkVersion: z.int(),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
  stage: z.string().nullable(),
  requestedBy: z.uuid(),
  backgroundJobId: z.uuid().nullable(),
  result: runResult.nullable(),
  differencesFound: z.number(),
  differencesKept: z.int(),
  failureCode: z.string().nullable(),
  queuedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type MigrationCheckRunView = z.infer<typeof migrationCheckRunView>;

export const migrationCheckView = z.object({
  id: z.uuid(),
  name: z.string(),
  definition: migrationCheckDefinition,
  version: z.int(),
  createdBy: z.uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastRun: migrationCheckRunView.nullable(),
});
export type MigrationCheckView = z.infer<typeof migrationCheckView>;

export const DIFFERENCE_KINDS = ['only_old', 'only_new', 'different', 'duplicate'] as const;

export const differenceView = z.object({
  seq: z.int(),
  kind: z.enum(DIFFERENCE_KINDS),
  side: z.int(),
  identifier: z.string(),
  /** different: its match's identifier in the new system. */
  matched: z.string().nullable(),
  /** different: the compared fields that differ, by label. */
  fields: z.array(z.string()),
});
export type DifferenceView = z.infer<typeof differenceView>;

/** A difference's records, read now from both systems as the person asking: each compared field's value, as text. */
export const differenceValues = z.object({
  records: z.array(z.object({
    side: z.int(),
    label: z.string(),
    identifier: z.string(),
    /** Not found now (moved, deleted, or out of the person's access). */
    found: z.boolean(),
    key: z.string().nullable(),
    values: z.array(z.object({ label: z.string(), value: z.string().nullable() })),
  })),
});
export type DifferenceValues = z.infer<typeof differenceValues>;

// ----------------------------------------------------------------------------- endpoints

const checkId = z.strictObject({ checkId: z.uuid() });
const runId = z.strictObject({ runId: z.uuid() });
const name = z.string().trim().min(1).max(200);

export const createMigrationCheck = defineContract({
  service: 'resolution', name: 'createMigrationCheck', method: 'POST', path: '/v1/migration-checks', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({ name, definition: migrationCheckDefinition }),
  response: migrationCheckView,
  status: 201,
});

export const listMigrationChecks = defineContract({
  service: 'resolution', name: 'listMigrationChecks', method: 'GET', path: '/v1/migration-checks', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  response: z.object({ checks: z.array(migrationCheckView) }),
});

export const getMigrationCheck = defineContract({
  service: 'resolution', name: 'getMigrationCheck', method: 'GET', path: '/v1/migration-checks/:checkId', callers: [...CALLERS, 'actions'],
  context: 'organisation', idempotency: 'none',
  params: checkId,
  response: migrationCheckView,
});

export const updateMigrationCheck = defineContract({
  service: 'resolution', name: 'updateMigrationCheck', method: 'PUT', path: '/v1/migration-checks/:checkId', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: checkId,
  body: z.strictObject({ name, definition: migrationCheckDefinition, version: z.int().min(1) }),
  response: migrationCheckView,
});

export const deleteMigrationCheck = defineContract({
  service: 'resolution', name: 'deleteMigrationCheck', method: 'DELETE', path: '/v1/migration-checks/:checkId', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: checkId,
  response: z.object({ deleted: z.literal(true) }),
});

/** Runs a check now, as a background job: the run answers at once, queued. */
export const runMigrationCheck = defineContract({
  // actions: a bulk load runs the check it names when it ends (D438), as the person who asked for the load.
  service: 'resolution', name: 'runMigrationCheck', method: 'POST', path: '/v1/migration-checks/:checkId/runs', callers: [...CALLERS, 'actions'],
  context: 'organisation', idempotency: 'keyed',
  params: checkId,
  response: migrationCheckRunView,
  status: 202,
});

export const listMigrationCheckRuns = defineContract({
  service: 'resolution', name: 'listMigrationCheckRuns', method: 'GET', path: '/v1/migration-checks/:checkId/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: checkId,
  response: z.object({ runs: z.array(migrationCheckRunView) }),
});

export const getMigrationCheckRun = defineContract({
  service: 'resolution', name: 'getMigrationCheckRun', method: 'GET', path: '/v1/migration-check-runs/:runId', callers: [...CALLERS, 'actions'],
  context: 'organisation', idempotency: 'none',
  params: runId,
  response: migrationCheckRunView,
});

export const listMigrationCheckDifferences = defineContract({
  service: 'resolution', name: 'listMigrationCheckDifferences', method: 'GET', path: '/v1/migration-check-runs/:runId/differences', callers: [...CALLERS, 'actions'],
  context: 'organisation', idempotency: 'none',
  params: runId,
  query: z.strictObject({
    kind: z.enum(DIFFERENCE_KINDS).optional(),
    /** The last seq of the page before. */
    after: z.coerce.number().int().min(-1).max(99_999).default(-1),
    limit: z.coerce.number().int().min(1).max(1_000).default(100),
  }),
  response: z.object({ differences: z.array(differenceView), next: z.int().nullable() }),
});

/** A difference's records, read now from both systems, as the person asking. */
export const readMigrationCheckDifference = defineContract({
  service: 'resolution', name: 'readMigrationCheckDifference', method: 'POST', path: '/v1/migration-check-runs/:runId/differences/:seq/values',
  callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  params: z.strictObject({ runId: z.uuid(), seq: z.coerce.number().int().min(0).max(99_999) }),
  response: differenceValues,
});
