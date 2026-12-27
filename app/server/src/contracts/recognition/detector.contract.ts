// Detectors and their runs (spec 38.2, 38.4, 38.5, 38.11).
//
// Twelve detectors exist (name_screening, D307, the eleventh; clause_comparison, D314, the twelfth), Silo-authored and global (recognition.detectors). Each computes a
// fact, never a judgement, and no model takes part (38.4): the same inputs, threshold and
// detector version give the same findings. A detector declares what it needs; an object
// type's configuration names the properties (by identity) and time field it examines, and
// may disable it. A run states what each detector did (38.2 run states) rather than
// silently producing fewer findings, and is recorded even when it produced nothing.
//
// A run reads the population through the executor under the runner's own access: a
// property the runner cannot see, or sees masked or redacted, is not examined.

import { backgroundJobView } from '../workspace/backgroundJob.contract.ts';
import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/** D414: the scan's detectors, configured by Silo from what it understood (recognition's scanSetup.service.ts). */
export const SCAN_DETECTORS = ['late_against_plan', 'price_creep', 'failure_rate', 'overdue_open', 'single_source', 'problem_reach'] as const;

export const RUN_STATES = ['ran', 'not_configured', 'accumulating_baseline', 'history_unavailable', 'source_unreachable', 'bounded'] as const;
export type RunState = (typeof RUN_STATES)[number];

const detectorKey = z.string().regex(/^[a-z][a-z0-9_]*$/).max(63);

export const detectorView = z.object({
  id: z.uuid(),
  key: detectorKey,
  name: z.string(),
  description: z.string(),
  executionMode: z.enum(['federated', 'history']),
  requiresProperty: z.boolean(),
  requiresTimeField: z.boolean(),
  minimumBaseline: z.object({ amount: z.number(), unit: z.enum(['days', 'transitions']) }).nullable(),
  version: z.string(),
});
export type DetectorView = z.infer<typeof detectorView>;

/** D307: which properties of one side of a screening are its names, date of birth, countries and identifiers. */
export const screeningFields = z.strictObject({
  /** Whose names: a person's, an organisation's, or either (a legal form makes it an organisation's). */
  kind: z.enum(['person', 'organisation', 'unknown']).default('unknown'),
  /** Properties holding a whole name, or a list of names (aliases): each is a name. */
  names: z.array(z.uuid()).max(10).default([]),
  /** Or the given and family names apart. */
  given: z.uuid().optional(),
  family: z.uuid().optional(),
  dateOfBirth: z.uuid().optional(),
  countries: z.array(z.uuid()).max(5).default([]),
  identifiers: z.array(z.uuid()).max(5).default([]),
}).refine((f) => f.names.length > 0 || f.family !== undefined, 'a side names its names: whole, or a family name')
  .refine((f) => f.given === undefined || f.family !== undefined, 'a given name goes with a family name');
export type ScreeningFields = z.output<typeof screeningFields>;

/**
 * D307, name_screening: the object type configured (customers, owners) is screened against a
 * list type (a sanctions list); a match at the floor's probability or more is raised.
 */
export const screeningSettings = z.strictObject({
  listObjectTypeId: z.uuid(),
  subject: screeningFields,
  list: screeningFields,
  floor: z.number().min(0.01).max(0.99).default(0.5),
});
export type ScreeningSettings = z.output<typeof screeningSettings>;

/**
 * D314, clause_comparison: each document linked to an object of the type (through a media set the
 * runner sees) compared with a clause library; a document that leaves out a required clause,
 * changes one or adds one is raised.
 */
export const clauseSettings = z.strictObject({
  libraryId: z.uuid(),
  /** A clause less alike than this to its standard (2 x common words / all words) is changed: 1 raises any word that differs. */
  changedBelow: z.number().min(0.5).max(1).default(1),
  /** Raise a clause the library has nothing like. */
  raiseAdded: z.boolean().default(true),
});
export type ClauseSettings = z.output<typeof clauseSettings>;

/**
 * D414, the scan's detectors: the roles each reads, by property identity: when a record was due and when it happened,
 * the keys it groups by (a supplier, a part), the amount per unit or the outcome or status measured, the outcome's or
 * status's values meaning failure or open, an amount at stake, a quantity, an item. Set by Silo when it sets the scan up.
 */
export const scanSettings = z.strictObject({
  planned: z.uuid().optional(),
  actual: z.uuid().optional(),
  by: z.array(z.uuid()).min(1).max(3),
  measure: z.uuid().optional(),
  values: z.array(z.string().min(1).max(200)).max(20).optional(),
  value: z.uuid().optional(),
  quantity: z.uuid().optional(),
  item: z.uuid().optional(),
  /** The property naming the currency of the amounts at stake. */
  currency: z.uuid().optional(),
  /** problem_reach: the severity, and its values meaning critical. */
  severity: z.uuid().optional(),
  severe: z.array(z.string().min(1).max(200)).max(20).optional(),
  /** What each key names, where it is another type's identifier: a finding then names that object (a supplier) by its id. */
  about: z.array(z.strictObject({ by: z.uuid(), objectTypeId: z.uuid(), connectionId: z.uuid(), sourceObject: z.string().min(1).max(512) })).max(4).optional(),
});
export type ScanSettings = z.output<typeof scanSettings>;

export const configurationView = z.object({
  id: z.uuid(),
  detector: detectorKey,
  objectTypeId: z.uuid(),
  /** Property identity ids the detector examines. */
  properties: z.array(z.uuid()),
  timeField: z.uuid().nullable(),
  /** D307: name_screening's settings; null for every other detector. */
  screening: screeningSettings.nullable(),
  /** D314: clause_comparison's settings; null for every other detector. */
  clauses: clauseSettings.nullable(),
  /** D414: a scan detector's roles; null for every other detector. */
  scan: scanSettings.nullable().optional(),
  enabled: z.boolean(),
  version: z.int(),
  updatedAt: z.string(),
});
export type ConfigurationView = z.infer<typeof configurationView>;

export const runView = z.object({
  runId: z.uuid(),
  detector: detectorKey,
  detectorVersion: z.string(),
  objectTypeId: z.uuid(),
  /** Property API names examined (names only). */
  properties: z.array(z.string()),
  state: z.enum(RUN_STATES),
  /** Identifiers and counts: the unreachable connections, the bound and what was seen, what was not configured. */
  stateDetail: z.record(z.string(), z.json()).nullable(),
  populationCount: z.int().nullable(),
  /** accumulating_baseline only: how much history exists and how much is needed. */
  baseline: z.object({ have: z.number(), need: z.number(), unit: z.string() }).nullable(),
  findingsCount: z.int(),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
});
export type RunView = z.infer<typeof runView>;

const CALLERS = ['gateway', 'scheduler', 'fde-orchestrator'] as const;

export const listDetectors = defineContract({
  service: 'recognition', name: 'listDetectors', method: 'GET', path: '/v1/recognition/detectors', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  response: z.object({ detectors: z.array(detectorView) }),
});

/** recognition.configure: name the properties and time field a detector examines on a type, or disable it. */
export const configureDetector = defineContract({
  service: 'recognition', name: 'configureDetector', method: 'PUT', path: '/v1/recognition/object-types/:objectTypeId/detectors/:detector',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: z.strictObject({ objectTypeId: z.uuid(), detector: detectorKey }),
  body: z.strictObject({
    properties: z.array(z.uuid()).max(50).default([]),
    timeField: z.uuid().nullable().default(null),
    /** D307, name_screening only: its list and fields; the properties examined are the subject's fields. */
    screening: screeningSettings.optional(),
    /** D314, clause_comparison only: its library and tolerance. */
    clauses: clauseSettings.optional(),
    /** D414, the scan's detectors only: the roles it reads. */
    scan: scanSettings.optional(),
    enabled: z.boolean().default(true),
    /** The configuration's version when read, to refuse a lost update; absent when creating. */
    version: z.int().min(1).optional(),
  }),
  response: configurationView,
});

export const listConfigurations = defineContract({
  service: 'recognition', name: 'listConfigurations', method: 'GET', path: '/v1/recognition/object-types/:objectTypeId/detectors',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: z.strictObject({ objectTypeId: z.uuid() }),
  response: z.object({ configurations: z.array(configurationView) }),
});

/** recognition.run: run detectors on demand over an object type, within the runner's visibility. */
/**
 * D414, the scan: Silo sets its scan detectors up on every type from what it understood (scanSetup.service.ts), then runs
 * them, as the person who asks: recognition.configure and recognition.run. Each run is a detector run like any other.
 */
export const runScan = defineContract({
  service: 'recognition', name: 'runScan', method: 'POST', path: '/v1/recognition/scan',
  callers: CALLERS, shed: 'recognition_run', context: 'organisation', idempotency: 'none',
  timeoutMs: 270_000,
  response: z.object({ configured: z.int(), runs: z.array(runView) }),
});

/** Background work (4 Dec 2026): the scan set up and run after the request returns, as the person who asks; what it finds is listed as before. */
export const startScan = defineContract({
  service: 'recognition', name: 'startScan', method: 'POST', path: '/v1/recognition/scan-jobs',
  // ontology: once a system's object types are applied, Silo sets its checks up and runs them as whoever modelled it (ENG-778).
  callers: ['gateway', 'ontology'], context: 'organisation', idempotency: 'none',
  response: z.object({ job: backgroundJobView }),
  status: 202,
});

export const runDetectors = defineContract({
  service: 'recognition', name: 'runDetectors', method: 'POST', path: '/v1/recognition/runs',
  callers: CALLERS, shed: 'recognition_run', context: 'organisation', idempotency: 'none',
  body: z.strictObject({
    objectTypeId: z.uuid(),
    /** The detectors to run; every enabled one when absent. */
    detectors: z.array(detectorKey).min(1).max(20).optional(),
  }),
  response: z.object({
    runs: z.array(runView),
    /** Detectors disabled on this type, not run. */
    disabled: z.array(detectorKey),
  }),
  maxBodyBytes: 4096,
});

export const getRun = defineContract({
  service: 'recognition', name: 'getRun', method: 'GET', path: '/v1/recognition/runs/:runId',
  callers: CALLERS, context: 'organisation', idempotency: 'none',
  params: z.strictObject({ runId: z.uuid() }),
  response: runView,
});
