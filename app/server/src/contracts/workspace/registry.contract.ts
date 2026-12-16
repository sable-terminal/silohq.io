// The capability registry and the execution contract (ENG-622; docs/siloFdeArchitecture.doc.md, sections 4 and 8).
//
// One contract every block shares, whatever made it and whatever kind of work it is (a function, a job, something
// scheduled, an event handler, a process, a service, a component):
// - its inputs and outputs, each a named, typed port (a table of rows, a value, objects of a type, JSON);
// - what it may reach: what it reads, what it may propose or write; checked by policy where it runs;
// - its limits (time, memory, output), whether the same inputs always give the same outputs;
// - where it runs (Silo's engines, the WebAssembly runner, the container tier, a service) and in what language;
// - what it guarantees and how it fails;
// - its version and where it came from; its tests; a trace of every run.
//
// One registry of every block: Silo's own, registered in code over what exists (the pipeline steps, conditions and
// calculations, the organisation's code functions and Action types, app widgets), and the organisation's (written by a
// person, made by the AI FDE, or combined from other blocks), each discoverable by purpose, inputs and outputs, run
// through the registry under its contract, composable where contracts meet, versioned, tested and governed.

import { z } from 'zod';
import { CODE_LANGUAGES } from '../../utils/codeLanguages.util.ts';
import { recordValue } from '../../utils/recordValue.util.ts';
import { defineContract } from '../endpoint.contract.ts';

/** ask (ENG-625): the organisation's blocks, offered to compose a computation with. */
const CALLERS = ['gateway', 'fde-orchestrator', 'workspace', 'ask'] as const;

export const BLOCK_FAMILIES = ['data', 'mathematical', 'logic', 'process', 'state', 'integration', 'application', 'assurance'] as const;
export const WORKLOADS = ['function', 'job', 'scheduled', 'event_handler', 'process', 'service', 'component'] as const;
export const BLOCK_ORIGINS = ['native', 'library', 'composite', 'fde', 'developer'] as const;
/** Where a block runs: Silo's engines in the service, the WebAssembly runner, the container tier, another of Silo's services, or the person's browser (a component). */
export const BACKENDS = ['engine', 'webassembly', 'container', 'service', 'browser'] as const;
export const VALUE_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'json'] as const;

export type BlockFamily = (typeof BLOCK_FAMILIES)[number];
export type BlockOrigin = (typeof BLOCK_ORIGINS)[number];

/**
 * How a block is named: Silo's own as silo.<family>.<name>; the organisation's model's functions as fn.<apiName> and its
 * Action types as action.<apiName>; the organisation's own blocks by their name.
 */
export const BLOCK_NAME = /^[a-z][a-z0-9_]{1,62}$/;
export const blockRef = z.string().max(200).regex(/^(silo\.[a-z]+\.[a-z][a-z0-9_]*|fn\.[a-z][a-z0-9_]*|action\.[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*|[a-z][a-z0-9_]{1,62})$/, 'a block\'s name');
const portName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'a port\'s name: lower case, digits and underscores');

/** What flows through a port. */
export const portType = z.discriminatedUnion('kind', [
  /** Rows of named columns; the columns a block needs (or gives), where it says. */
  z.strictObject({ kind: z.literal('table'), columns: z.array(z.strictObject({ name: z.string().min(1).max(200), type: z.enum(VALUE_TYPES) })).max(200).optional() }),
  z.strictObject({ kind: z.literal('value'), type: z.enum(VALUE_TYPES) }),
  /** Objects of the organisation's model: of a type where it says. */
  z.strictObject({ kind: z.literal('objects'), objectType: z.string().min(1).max(200).optional() }),
  z.strictObject({ kind: z.literal('json') }),
]);
export type PortType = z.infer<typeof portType>;

export const port = z.strictObject({ name: portName, type: portType, description: z.string().trim().max(500).optional() });
export type Port = z.infer<typeof port>;

/** The execution contract: every block's, native or not. */
export const executionContract = z.strictObject({
  workload: z.enum(WORKLOADS),
  inputs: z.array(port).max(20),
  outputs: z.array(port).max(20),
  /** The block's own settings, as JSON Schema (a pipeline step's options, say); none where it takes none. */
  params: z.record(z.string(), z.unknown()).nullable().default(null),
  capabilities: z.strictObject({
    /** What it reads beyond its inputs: none, the organisation's objects, its connected systems, Silo's own records. */
    reads: z.array(z.enum(['objects', 'systems', 'silo_records', 'text'])).max(4).default([]),
    /** What it may propose (an Action, staged for approval) or write (Silo's own records). */
    proposes: z.array(z.enum(['actions'])).max(1).default([]),
    writes: z.array(z.enum(['silo_records'])).max(1).default([]),
  }),
  limits: z.strictObject({
    timeMs: z.int().min(1).max(3_600_000),
    memoryBytes: z.int().min(1).max(64 * 1024 ** 3),
    outputBytes: z.int().min(1).max(1024 ** 3),
  }),
  deterministic: z.boolean(),
  backend: z.enum(BACKENDS),
  language: z.enum(CODE_LANGUAGES).nullable().default(null),
  /** What it promises (each a sentence), and how it fails. */
  guarantees: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
  failures: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
});
export type ExecutionContract = z.infer<typeof executionContract>;

/** A test of a block: the inputs (and settings) it is given and the outputs it must give. */
export const blockTest = z.strictObject({
  name: z.string().trim().min(1).max(200),
  inputs: z.record(portName, recordValue(z.unknown())),
  params: z.record(z.string(), z.unknown()).optional(),
  expect: z.record(portName, recordValue(z.unknown())),
});
export type BlockTest = z.infer<typeof blockTest>;

/** Where a composite step's input comes from: the composite's own input, or an earlier step's output. */
const source = z.string().regex(/^(input\.[a-z][a-z0-9_]*|step\d{1,2}\.[a-z][a-z0-9_]*)$/, 'input.<name> or step<n>.<output>');

export const compositeStep = z.strictObject({
  block: blockRef,
  version: z.int().min(1).optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  /** Each of the step's inputs, by name, from a source. */
  inputs: z.record(portName, source),
});

/** What a block of the organisation's runs: code, or other blocks in order. */
export const blockBody = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('code'), language: z.enum(CODE_LANGUAGES), source: z.string().min(1).max(100_000) }),
  z.strictObject({
    kind: z.literal('composite'),
    steps: z.array(compositeStep).min(1).max(20),
    /** Each of the composite's outputs, by name, from a step's output. */
    outputs: z.record(portName, source),
  }),
]);
export type BlockBody = z.infer<typeof blockBody>;

/** A run's trace: where and on what it ran, how long, what it tried to reach; never the values. */
export const blockTrace = z.object({
  backend: z.string(),
  runtime: z.string().nullable(),
  ms: z.int(),
  rowsIn: z.int().nullable(),
  rowsOut: z.int().nullable(),
  steps: z.array(z.object({ block: z.string(), ms: z.int(), outcome: z.string() })).default([]),
  attempts: z.array(z.object({ kind: z.string(), detail: z.string() })).default([]),
});
export type BlockTrace = z.infer<typeof blockTrace>;

export const blockView = z.object({
  ref: z.string(),
  /** The organisation's block's id; null for Silo's own. */
  id: z.uuid().nullable(),
  title: z.string(),
  purpose: z.string(),
  family: z.enum(BLOCK_FAMILIES),
  origin: z.enum(BLOCK_ORIGINS),
  version: z.int(),
  contract: executionContract,
  /** Whether it can be run through the registry by itself (a component is placed, not run; some steps need a pipeline). */
  runnable: z.boolean(),
  /** Why not, where it is not. */
  runsOnlyIn: z.string().nullable(),
  body: blockBody.nullable(),
  tests: z.int(),
  /** Its last test run: passed of total, when; null where it has none or was never run. */
  lastTest: z.object({ passed: z.int(), total: z.int(), at: z.string() }).nullable(),
  createdBy: z.uuid().nullable(),
  createdAt: z.string().nullable(),
});
export type BlockView = z.infer<typeof blockView>;

const refParams = z.strictObject({ ref: blockRef });

export const searchBlocks = defineContract({
  service: 'workspace', name: 'searchBlocks', method: 'GET', path: '/v1/blocks', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  query: z.strictObject({
    /** Words in its title, name or purpose. */
    q: z.string().trim().max(200).optional(),
    family: z.enum(BLOCK_FAMILIES).optional(),
    origin: z.enum(BLOCK_ORIGINS).optional(),
    /** A kind of input it takes, or output it gives. */
    input: z.enum(['table', 'value', 'objects', 'json']).optional(),
    output: z.enum(['table', 'value', 'objects', 'json']).optional(),
    runnable: z.enum(['true', 'false']).optional(),
  }),
  response: z.object({ blocks: z.array(blockView) }),
});

export const getBlock = defineContract({
  service: 'workspace', name: 'getBlock', method: 'GET', path: '/v1/blocks/:ref', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: refParams,
  response: blockView.extend({
    versions: z.array(z.object({ version: z.int(), savedBy: z.uuid(), savedAt: z.string(), tests: z.int() })),
    runs: z.array(z.object({ id: z.uuid(), version: z.int().nullable(), purpose: z.enum(['run', 'test']), outcome: z.enum(['ok', 'failed', 'refused']), failure: z.string().nullable(),
      passed: z.int().nullable(), total: z.int().nullable(), ms: z.int(), startedAt: z.string(), runBy: z.uuid() })),
  }),
});

const publishBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  purpose: z.string().trim().min(1).max(2_000),
  family: z.enum(BLOCK_FAMILIES),
  contract: executionContract,
  body: blockBody,
  tests: z.array(blockTest).max(50).default([]),
});

export const publishBlock = defineContract({
  service: 'workspace', name: 'publishBlock', method: 'POST', path: '/v1/blocks', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed',
  body: publishBody.extend({ name: z.string().regex(BLOCK_NAME, 'lower case, digits and underscores, starting with a letter') }),
  response: blockView, status: 201,
});

export const publishBlockVersion = defineContract({
  service: 'workspace', name: 'publishBlockVersion', method: 'POST', path: '/v1/blocks/:ref/versions', callers: CALLERS,
  context: 'organisation', idempotency: 'keyed', params: refParams,
  body: publishBody.extend({ expectedVersion: z.int().min(1) }),
  response: blockView, status: 201,
});

export const archiveBlock = defineContract({
  service: 'workspace', name: 'archiveBlock', method: 'POST', path: '/v1/blocks/:ref/archive', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: refParams,
  response: z.object({ ref: z.string(), archivedAt: z.string() }),
});

const runResult = z.object({
  runId: z.uuid(),
  ref: z.string(),
  version: z.int().nullable(),
  outcome: z.enum(['ok', 'failed', 'refused']),
  failure: z.string().nullable(),
  outputs: z.record(z.string(), recordValue(z.unknown())),
  trace: blockTrace,
});
export type BlockRunResult = z.infer<typeof runResult>;

export const runBlock = defineContract({
  service: 'workspace', name: 'runBlock', method: 'POST', path: '/v1/blocks/:ref/runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: refParams,
  body: z.strictObject({
    version: z.int().min(1).optional(),
    inputs: z.record(portName, recordValue(z.unknown())),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
  response: runResult,
});

export const testBlock = defineContract({
  service: 'workspace', name: 'testBlock', method: 'POST', path: '/v1/blocks/:ref/test-runs', callers: CALLERS,
  context: 'organisation', idempotency: 'none', params: refParams,
  body: z.strictObject({ version: z.int().min(1).optional() }),
  response: z.object({
    runId: z.uuid(), version: z.int().nullable(), passed: z.int(), total: z.int(),
    cases: z.array(z.object({ name: z.string(), passed: z.boolean(), detail: z.string() })),
  }),
});

/** Whether blocks fit together as a composite says they do, before anything runs. */
export const checkComposition = defineContract({
  service: 'workspace', name: 'checkComposition', method: 'POST', path: '/v1/block-compositions', callers: CALLERS,
  context: 'organisation', idempotency: 'none',
  body: z.strictObject({ inputs: z.array(port).max(20), body: blockBody.refine((b) => b.kind === 'composite', 'a composition') }),
  response: z.object({ ok: z.boolean(), problems: z.array(z.object({ step: z.int().nullable(), port: z.string().nullable(), problem: z.string() })) }),
});
