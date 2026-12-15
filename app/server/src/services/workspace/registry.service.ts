// The capability registry (ENG-622; contracts/workspace/registry.contract.ts says what a block and its contract are).
//
// Silo's own blocks are registered here over what already exists, never rewritten:
// - the seventeen pipeline steps (silo.data.filter … silo.mathematical.optimise), run by the pipeline engine exactly as a
//   pipeline runs them, the step's options as the block's settings;
// - a condition and a calculation in CEL (silo.logic.condition, silo.mathematical.calculate), within the evaluator's bounds;
// - reading objects (silo.integration.read_objects), the governed query a pipeline's input makes, as the caller;
// - the organisation model's functions (fn.<apiName>): code functions run in the sandbox as the model runs them; CEL and AI
//   functions are found here and run where the model works them out;
// - the organisation's Action types (action.<apiName>): run, an Action is proposed, never executed: it waits for approval
//   as any proposal does;
// - the approved libraries (silo.<family>.<library>), imported by Python code and run in the container tier;
// - app widgets (silo.application.*), Cron conditions and actions, and scenarios: found here, placed or attached where
//   they work.
//
// The organisation's own blocks are kept (workspace.blocks, block_versions): code in any of the code languages, run in
// the sandbox, or a composite of other blocks, run step by step. Each version is immutable, with its contract and tests;
// a version is published only when its tests pass, and a composite only when its blocks fit together (checkComposition:
// every input wired from something of a type it takes, every step's reach within what the composite declares), so an
// incompatible composition is refused before anything runs.
//
// Every run through the registry is held to the block's contract: its inputs are checked against its ports before it
// runs (refused, not failed, when they do not fit), and its outputs after (failed when they do not, or when larger than
// its limit). Runs and test runs are recorded (outcome, timing, trace; never the values) and audited. Finding and
// running blocks needs block.use; publishing them block.publish. What a block reads, it reads as the caller.

import { z } from 'zod';
import { listActionTypes, type ActionTypeView } from '../../contracts/actions/actionType.contract.ts';
import { proposeMutation } from '../../contracts/actions/mutation.contract.ts';
import { getManifest, type OntologyManifest } from '../../contracts/ontology/manifest.contract.ts';
import { WIDGET_KINDS } from '../../contracts/studio/definition.contract.ts';
import { pipelineInput, pipelineStep } from '../../contracts/workspace/pipeline.contract.ts';
import {
  blockBody, blockTest, executionContract, type BlockBody, type BlockFamily, type BlockOrigin, type BlockTest, type BlockTrace, type BlockView,
  type ExecutionContract, type Port, type PortType,
} from '../../contracts/workspace/registry.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Block } from '../../models/workspace/block.model.ts';
import type { BlockRun } from '../../models/workspace/blockRun.model.ts';
import type { BlockVersion } from '../../models/workspace/blockVersion.model.ts';
import type { JsonValue } from '../../models/table.model.ts';
import { blockRepo, blockRunRepo, blockVersionRepo } from '../../repos/workspace/index.repo.ts';
import { COMPILED_LANGUAGES, COMPUTE_LIBRARIES, usesLibraries, type CodeLanguage } from '../../utils/codeLanguages.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { runSandboxed, type RunTrace } from '../../utils/sandbox.util.ts';
import { solverFor } from '../../utils/solver.util.ts';
import { compileCel } from '../expression-evaluator/cel.service.ts';
import { demand, member, recordEvent, type Context, type WorkspaceDeps } from './deps.service.ts';
import { runStepsWith, StepError, tableFrom, type Cell, type RunBlock, type Step, type Table } from './pipelineEngine.service.ts';
import { compile, readObjects } from './pipelines.service.ts';

const MB = 1024 * 1024;
/** Silo's engines in the workspace service: what a step may take and give. */
const ENGINE_LIMITS = { timeMs: 60_000, memoryBytes: 512 * MB, outputBytes: 64 * MB };
/** A code function's run, as the model runs it (propose.service's CODE_TIME_MS). */
const FUNCTION_LIMITS = { timeMs: 10_000, memoryBytes: 256 * MB, outputBytes: 64 * MB };
const NO_LIMITS_HERE = { timeMs: 60_000, memoryBytes: 256 * MB, outputBytes: 16 * MB };
/** CEL within the evaluator's bounds, as pipelines evaluate it. */
const CEL_BOUNDS = { steps: 10_000, timeMs: 5 };
/** A composite inside a composite inside …: deeper is refused, so a composite naming itself cannot run for ever. */
const MAX_DEPTH = 5;
const MAX_RUNS_SHOWN = 20;

type Runner = (call: Call, inputs: Record<string, unknown>, params: Record<string, unknown>) => Promise<Ran>;
interface Ran { outputs: Record<string, unknown>; backend: string; runtime: string | null; attempts: { kind: string; detail: string }[] }
interface Call { deps: WorkspaceDeps; ctx: Context; depth: number; steps: BlockTrace['steps'] }

/** A block as the registry holds it: its view, and how it runs where it can. */
interface Entry {
  ref: string; id: string | null; title: string; purpose: string; family: BlockFamily; origin: BlockOrigin; version: number;
  contract: ExecutionContract; runsOnlyIn: string | null; body: BlockBody | null; tests: BlockTest[];
  createdBy: string | null; createdAt: string | null;
  run?: Runner | undefined;
}

/** A run refused before it started (its inputs or settings do not fit), or failed while running. */
class Refused extends Error {}
class Failed extends Error {}

const notFound = () => new AppError('not_found', 'no such block', { code: 'workspace.block_not_found' });
const invalid = (message: string, code = 'workspace.block_invalid', details?: Record<string, string | number | boolean>) =>
  new AppError('validation', message, { code, ...(details === undefined ? {} : { details }) });

const port = (name: string, type: PortType, description?: string): Port => ({ name, type, ...(description === undefined ? {} : { description }) });
const TABLE: PortType = { kind: 'table' };
const JSON_PORT: PortType = { kind: 'json' };
const contractOf = (c: z.input<typeof executionContract>): ExecutionContract => executionContract.parse(c);

// ----------------------------------------------------------------------------- values through ports

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A table given to a block: a list of row objects, or { columns, rows }. */
function tableIn(value: unknown, name: string): Table {
  try {
    return tableFrom(value, 0);
  } catch (error) {
    if (error instanceof StepError) throw new Refused(`${name} is not a table: ${error.message.replace(/main( returned)?/g, 'it')}`);
    throw error;
  }
}

const rowsOf = (t: Table): Record<string, Cell>[] => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i] ?? null])));
const tableOut = (t: Table) => ({ columns: t.columns, rows: t.rows });

const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
function valueFits(type: Extract<PortType, { kind: 'value' }>['type'], v: unknown): boolean {
  if (v === null) return true;
  switch (type) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return Number.isSafeInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'date': return isDate(v);
    case 'json': return true;
  }
}

/** A value as its port takes it: a table normalised; anything else checked against its type. Throws why not. */
function conform(p: Port, value: unknown, fail: (message: string) => Error): unknown {
  if (value === undefined) throw fail(`${p.name} is missing`);
  switch (p.type.kind) {
    case 'table': {
      let t: Table;
      try { t = tableIn(value, p.name); } catch (error) { throw fail((error as Error).message); }
      const missing = (p.type.columns ?? []).filter((c) => !t.columns.includes(c.name)).map((c) => c.name);
      if (missing.length > 0) throw fail(`${p.name} has no column ${missing.join(', ')}`);
      return tableOut(t);
    }
    case 'value':
      if (!valueFits(p.type.type, value)) throw fail(`${p.name} is not a ${p.type.type === 'json' ? 'value' : p.type.type}`);
      return value;
    case 'objects':
      if (!Array.isArray(value)) throw fail(`${p.name} is not a list of objects`);
      return value;
    case 'json':
      return value;
  }
}

// ----------------------------------------------------------------------------- Silo's own blocks

interface StepBlock { op: Step['op']; family: BlockFamily; title: string; purpose: string; other?: true; deterministic?: false; reads?: 'text' }
const STEP_BLOCKS: readonly StepBlock[] = [
  { op: 'filter', family: 'data', title: 'Filter rows', purpose: 'Keep the rows that meet a condition: a CEL expression over the row\'s columns.' },
  { op: 'compute', family: 'data', title: 'Compute a column', purpose: 'Add a column worked out for each row by a CEL expression over its columns.' },
  { op: 'select', family: 'data', title: 'Choose columns', purpose: 'Keep, rename and reorder columns.' },
  { op: 'join', family: 'data', title: 'Join two tables', purpose: 'Join another table on equal keys, keeping only matches (inner) or every row (left).', other: true },
  { op: 'aggregate', family: 'data', title: 'Group and total', purpose: 'Group rows by columns and count, count distinct, total, average, or take the least or greatest.' },
  { op: 'dedupe', family: 'data', title: 'Remove duplicates', purpose: 'Keep one row for each combination of columns.' },
  { op: 'sort', family: 'data', title: 'Sort rows', purpose: 'Order rows by columns, ascending or descending.' },
  { op: 'limit', family: 'data', title: 'First rows', purpose: 'Keep the first rows.' },
  { op: 'unnest', family: 'data', title: 'A row for each item', purpose: 'Turn a column holding a list into a row for each item.' },
  { op: 'union', family: 'data', title: 'Append rows', purpose: 'Append another table\'s rows, columns matched by name.', other: true },
  { op: 'traverse', family: 'data', title: 'Walk a hierarchy', purpose: 'From each row\'s node, walk another table\'s edges down or up to every level: a bill of materials exploded, or where a part is used.', other: true },
  { op: 'series', family: 'mathematical', title: 'Spread over periods', purpose: 'Repeat each row once for each day, week, month, quarter or year its range touches.' },
  { op: 'window', family: 'mathematical', title: 'Window functions', purpose: 'Row numbers, ranks, the value rows before or after, running and moving sums and averages, over partitions in an order.' },
  { op: 'as_of_join', family: 'mathematical', title: 'Join as of a time', purpose: 'Join each row to the other table\'s latest row at or before its time, or its earliest at or after it.', other: true },
  { op: 'optimise', family: 'mathematical', title: 'Optimise a plan', purpose: 'Choose a value for each row or group by an integer or linear programme (HiGHS): minimise or maximise subject to constraints.' },
  { op: 'code', family: 'logic', title: 'Run code over rows', purpose: 'main(rows) in TypeScript, Python, Rust, C, C++ or Go, run in the sandbox: given the rows, it returns rows.', deterministic: false },
  { op: 'extract', family: 'data', title: 'Read values from text', purpose: 'Silo\'s AI reads values from each row\'s text into new columns.', deterministic: false, reads: 'text' },
];

/** A step's options as JSON Schema: the step's own, less what the registry fills (its op, and the other table's name). */
function stepParams(op: Step['op'], other: boolean): Record<string, unknown> | null {
  const member = pipelineStep.options.find((o) => (o as unknown as z.ZodObject).shape.op.value === op);
  if (member === undefined) return null;
  try {
    const schema = z.toJSONSchema(member as z.ZodType, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown> & { properties?: Record<string, unknown>; required?: string[] };
    delete schema.$schema;
    for (const key of ['op', ...(other ? ['input'] : [])]) {
      delete schema.properties?.[key];
      if (schema.required !== undefined) schema.required = schema.required.filter((r) => r !== key);
    }
    return schema;
  } catch {
    return null;
  }
}

const zodMessage = (error: z.ZodError) => error.issues.map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ');

function stepEntry(s: StepBlock): Entry {
  const inputs = [port('table', TABLE, 'the rows it works on'), ...(s.other ? [port('other', TABLE, 'the table it joins, appends or walks')] : [])];
  const code = s.op === 'code';
  const run: Runner | undefined = s.op === 'extract' ? undefined : async (_call, given, params) => {
    const parsed = pipelineStep.safeParse({ ...params, op: s.op, ...(s.other ? { input: 'other' } : {}) });
    if (!parsed.success) throw new Refused(`its settings do not fit: ${zodMessage(parsed.error)}`);
    const step = parsed.data as Step;
    const tables = new Map<string, Table>([['table', tableIn(given.table, 'table')]]);
    if (s.other) tables.set('other', tableIn(given.other, 'other'));
    let trace: RunTrace | undefined;
    try {
      const out = await runStepsWith(tables, 'table', [step], compile, { solve: await solverFor([step]), code: runSandboxed, onCodeRun: (_n, t) => { trace = t; } });
      return { outputs: { table: tableOut(out) }, backend: trace?.backend ?? 'engine', runtime: trace?.runtime ?? null, attempts: trace?.attempts ?? [] };
    } catch (error) {
      if (error instanceof StepError) throw new Failed(error.message);
      throw error;
    }
  };
  return {
    ref: `silo.${s.family}.${s.op}`, id: null, title: s.title, purpose: s.purpose, family: s.family, origin: 'native', version: 1,
    contract: contractOf({
      workload: 'function', inputs, outputs: [port('table', TABLE)], params: stepParams(s.op, s.other === true),
      capabilities: { reads: s.reads === undefined ? [] : [s.reads] }, limits: code ? { timeMs: 60_000, memoryBytes: 256 * MB, outputBytes: 64 * MB } : ENGINE_LIMITS,
      deterministic: s.deterministic ?? true, backend: code ? 'webassembly' : s.op === 'extract' ? 'service' : 'engine',
      guarantees: [
        'The same steps a pipeline runs, by the same engine: the same table in gives the same table out as in a pipeline.',
        ...(code ? ['Runs in the sandbox, with no file, network or clock of the host\'s; compiled languages and Python with approved libraries run in their own tier.'] : []),
      ],
      failures: ['Settings that do not fit the step are refused before it runs.', 'A column it names that the table lacks fails the step, naming the column.'],
    }),
    runsOnlyIn: run === undefined ? 'a pipeline: Silo\'s AI reads each row\'s text as the person running it, from systems that let it' : null,
    body: null, tests: [], createdBy: null, createdAt: null, run,
  };
}

function celEntry(ref: string, family: BlockFamily, title: string, purpose: string, output: Port, check?: (v: unknown) => string | null): Entry {
  return {
    ref, id: null, title, purpose, family, origin: 'native', version: 1,
    contract: contractOf({
      workload: 'function', inputs: [port('values', JSON_PORT, 'the named values the expression reads, as an object')], outputs: [output],
      params: { type: 'object', properties: { cel: { type: 'string', minLength: 1, maxLength: 2000, description: 'a CEL expression over the values, by name' } }, required: ['cel'] },
      capabilities: {}, limits: ENGINE_LIMITS, deterministic: true, backend: 'engine',
      guarantees: ['Evaluated by Silo\'s CEL evaluator within 10,000 steps and 5 ms, as pipelines and apps evaluate it.'],
      failures: ['An expression that does not parse, or names a value it is not given, is refused before it runs.', 'One that runs past its bounds fails.'],
    }),
    runsOnlyIn: null, body: null, tests: [], createdBy: null, createdAt: null,
    run: async (_call, given, params) => {
      if (typeof params.cel !== 'string' || params.cel.trim() === '') throw new Refused('it needs a CEL expression (cel)');
      if (!isObject(given.values)) throw new Refused('values is not an object of named values');
      let compiled: ReturnType<typeof compileCel>;
      try { compiled = compileCel(params.cel, Object.fromEntries(Object.keys(given.values).map((k) => [k, 'dyn' as const]))); } catch (error) {
        throw new Refused(`the expression does not compile: ${(error as Error).message}`);
      }
      let value: unknown;
      try { value = compiled.evaluate(given.values, CEL_BOUNDS); } catch (error) { throw new Failed((error as Error).message); }
      const wrong = check?.(value);
      if (wrong) throw new Failed(wrong);
      return { outputs: { [output.name]: value ?? null }, backend: 'engine', runtime: 'CEL', attempts: [] };
    },
  };
}

const readObjectsEntry: Entry = {
  ref: 'silo.integration.read_objects', id: null, title: 'Read objects',
  purpose: 'Read objects of the organisation\'s model as a table: a saved set, or every object of a type (those a search finds), the properties chosen, as the person running it may see them.',
  family: 'integration', origin: 'native', version: 1,
  contract: contractOf({
    workload: 'function', inputs: [], outputs: [port('table', TABLE, 'a row for each object, a column for each property, named by its API name')],
    params: (() => { try { const s = z.toJSONSchema(pipelineInput as z.ZodType, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown> & { properties?: Record<string, unknown>; required?: string[] }; delete s.$schema; delete s.properties?.id; s.required = (s.required ?? []).filter((r) => r !== 'id'); return s; } catch { return null; } })(),
    capabilities: { reads: ['objects', 'systems'] }, limits: ENGINE_LIMITS, deterministic: false, backend: 'service',
    guarantees: ['Reads as the person running it: objects, properties and markings they may not see are withheld, as everywhere in Silo.', 'At most 50,000 rows.'],
    failures: ['A set or property they may not read is refused, saying so.'],
  }),
  runsOnlyIn: null, body: null, tests: [], createdBy: null, createdAt: null,
  run: async (call, _given, params) => {
    const parsed = pipelineInput.safeParse({ ...params, id: 'objects' });
    if (!parsed.success) throw new Refused(`its settings do not fit: ${zodMessage(parsed.error)}`);
    const read = await readObjects(call.deps, call.ctx, parsed.data);
    if (read.refused !== null) throw new Failed(read.refused);
    return { outputs: { table: tableOut(read.table) }, backend: 'service', runtime: 'executor', attempts: [] };
  },
};

const LIBRARIES: Record<(typeof COMPUTE_LIBRARIES)[number], { title: string; family: BlockFamily; purpose: string }> = {
  numpy: { title: 'NumPy', family: 'mathematical', purpose: 'Arrays, linear algebra and vectorised arithmetic.' },
  scipy: { title: 'SciPy', family: 'mathematical', purpose: 'Optimisation, statistics, interpolation, integration and signal processing.' },
  pandas: { title: 'pandas', family: 'data', purpose: 'Tables in memory: grouping, reshaping, joining and time series.' },
  sklearn: { title: 'scikit-learn', family: 'mathematical', purpose: 'Machine learning: regression, classification, clustering and preprocessing.' },
  statsmodels: { title: 'statsmodels', family: 'mathematical', purpose: 'Statistical models and tests: regression, time series and forecasting.' },
  ortools: { title: 'OR-Tools', family: 'mathematical', purpose: 'Constraint programming, routing and scheduling.' },
  highspy: { title: 'HiGHS', family: 'mathematical', purpose: 'Linear and mixed-integer programming.' },
  networkx: { title: 'NetworkX', family: 'data', purpose: 'Graphs: shortest paths, flows, connectivity and centrality.' },
  simpy: { title: 'SimPy', family: 'process', purpose: 'Discrete-event simulation of queues, resources and processes.' },
};
const libraryEntries: Entry[] = COMPUTE_LIBRARIES.map((lib) => ({
  ref: `silo.${LIBRARIES[lib].family}.${lib}`, id: null, title: LIBRARIES[lib].title, purpose: LIBRARIES[lib].purpose, family: LIBRARIES[lib].family,
  origin: 'library', version: 1,
  contract: contractOf({
    workload: 'function', inputs: [], outputs: [], capabilities: {}, limits: NO_LIMITS_HERE, deterministic: true, backend: 'container', language: 'python',
    guarantees: ['An approved library at the version this Silo\'s container tier carries, with no network.'],
  }),
  runsOnlyIn: `Python code that imports ${lib}: a code block, a pipeline's code step or a code function, run in the container tier where this Silo has one`,
  body: null, tests: [], createdBy: null, createdAt: null,
}));

const WIDGET_PURPOSES: Record<(typeof WIDGET_KINDS)[number], string> = {
  objectTable: 'A table of objects, sortable, with rows coloured by rules.', objectList: 'A list of objects with a few properties each.',
  propertyList: 'One object\'s properties.', objectViewEmbed: 'An object\'s page inside the app.', canvasEmbed: 'A canvas inside the app.',
  chart: 'A chart of objects or a metric.', metric: 'One figure: a metric or a total.', filterControls: 'Controls that narrow what the page shows.',
  actionForm: 'A form that proposes an Action.', actionButton: 'A button that proposes an Action.', askPanel: 'Ask, about what the page shows.',
  approvalInbox: 'The Actions waiting for the person\'s approval.', scenarioControl: 'Choosing and comparing scenarios.', map: 'Objects on a map.',
  timeline: 'Objects along time.', markdown: 'Text the author writes.', custom: 'A custom piece the author writes, shown in a sandboxed frame.',
};
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const placed = (ref: string, title: string, purpose: string, family: BlockFamily, workload: ExecutionContract['workload'], runsOnlyIn: string, extra: Partial<z.input<typeof executionContract>> = {}): Entry => ({
  ref, id: null, title, purpose, family, origin: 'native', version: 1,
  contract: contractOf({ workload, inputs: [], outputs: [], capabilities: {}, limits: NO_LIMITS_HERE, deterministic: false, backend: 'service', ...extra }),
  runsOnlyIn, body: null, tests: [], createdBy: null, createdAt: null,
});
const widgetEntries: Entry[] = WIDGET_KINDS.map((kind) => placed(`silo.application.${snake(kind)}`, kind.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase()),
  WIDGET_PURPOSES[kind], 'application', 'component', 'an app: placed on a page in Studio and shown in the person\'s browser', { backend: 'browser' }));
const CRON_CONDITIONS: Record<string, string> = {
  result: 'When a question\'s answer changes, or rows appear or disappear.', value: 'When a value crosses a threshold.', finding: 'When a finding is raised or recurs.',
  prediction: 'When a model predicts a class or a score beyond a bound.', series: 'When a series goes above or below a bound, or has no data.',
  metric: 'When a metric goes off its target.', composite: 'When conditions hold together, or any of them.',
};
const CRON_ACTIONS: Record<string, string> = {
  notify: 'Tell people.', report: 'Write a report into a folder.', escalate: 'Raise it to a person or a scope.', mutate: 'Propose or execute an Action.',
};
const otherNatives: Entry[] = [
  ...Object.entries(CRON_CONDITIONS).map(([kind, purpose]) => placed(`silo.logic.cron_${kind}`, `Cron condition: ${kind}`, purpose, 'logic', 'scheduled',
    'a Cron, which checks its condition on its schedule as its owner', { capabilities: { reads: ['objects'] } })),
  ...Object.entries(CRON_ACTIONS).map(([kind, purpose]) => placed(`silo.process.cron_${kind}`, `Cron action: ${kind}`, purpose, 'process', 'event_handler',
    'a Cron, which takes its actions when its condition holds', kind === 'mutate' ? { capabilities: { proposes: ['actions'] } } : {})),
  placed('silo.process.scenario', 'Scenario', 'Stage Actions in a branch of the organisation\'s data and see what they would change, before proposing them.', 'process', 'process',
    'a scenario, from the Workspace or an app\'s scenario control', { capabilities: { reads: ['objects'], proposes: ['actions'] } }),
];

const NATIVE: ReadonlyMap<string, Entry> = new Map([
  ...STEP_BLOCKS.map(stepEntry),
  celEntry('silo.logic.condition', 'logic', 'Condition', 'Whether a CEL condition over named values holds: true or false.', port('result', { kind: 'value', type: 'boolean' }),
    (v) => (typeof v === 'boolean' ? null : 'the condition did not give true or false')),
  celEntry('silo.mathematical.calculate', 'mathematical', 'Calculate', 'A value worked out by a CEL expression over named values.', port('value', JSON_PORT)),
  readObjectsEntry, ...libraryEntries, ...widgetEntries, ...otherNatives,
].map((e) => [e.ref, e] as const));

/** Every one of Silo's own blocks, the organisation's model and Action types aside. */
export const nativeBlocks = (): readonly Entry[] => [...NATIVE.values()];

// ----------------------------------------------------------------------------- the model's functions and Action types

const backendOf = (language: CodeLanguage, source: string): ExecutionContract['backend'] =>
  (COMPILED_LANGUAGES as readonly string[]).includes(language) ? 'webassembly' : language === 'python' && usesLibraries(source) ? 'container' : 'webassembly';

function functionEntry(fn: OntologyManifest['functions'][number]): Entry {
  const code = fn.kind === 'code' && fn.version.language !== undefined;
  const family: BlockFamily = fn.kind === 'ai' ? 'data' : fn.kind === 'computed_property' ? 'mathematical' : 'logic';
  return {
    ref: `fn.${fn.apiName}`, id: null, title: fn.apiName, purpose: fn.description ?? `The ${fn.kind.replace('_', ' ')} function ${fn.apiName} of the organisation's model.`,
    family, origin: 'native', version: fn.version.version,
    contract: contractOf({
      workload: 'function',
      inputs: [port('items', JSON_PORT, 'one for each object: { object: the properties it reads, by API name, params: what an Action gives it }')],
      outputs: [port('values', JSON_PORT, 'one value for each item, in order')],
      capabilities: { reads: fn.kind === 'ai' ? ['text'] : [] }, limits: FUNCTION_LIMITS, deterministic: fn.kind !== 'ai' && !code,
      backend: code ? backendOf(fn.version.language!, fn.version.expression) : fn.kind === 'ai' ? 'service' : 'engine', language: code ? fn.version.language! : null,
      guarantees: [`Version ${fn.version.version} of the function, as the organisation's model holds it now.`],
      failures: code ? ['Code that fails, or gives other than one value for each item, fails the run, saying why.'] : [],
    }),
    runsOnlyIn: code ? null : fn.kind === 'ai' ? 'a pipeline\'s AI step or an Action that fills a value: Silo\'s AI reads each object\'s text as the person'
      : 'the organisation\'s model: worked out for each object Silo reads, or where an Action checks its parameters',
    body: null, tests: [], createdBy: null, createdAt: null,
    run: !code ? undefined : async (_call, given) => {
      if (!Array.isArray(given.items)) throw new Refused('items is not a list');
      const out = await runSandboxed(fn.version.language!, fn.version.expression, given.items, { limits: { timeMs: FUNCTION_LIMITS.timeMs } });
      const trace = { backend: out.trace?.backend ?? backendOf(fn.version.language!, fn.version.expression), runtime: out.trace?.runtime ?? null, attempts: out.trace?.attempts ?? [] };
      if (!out.ok) throw new Failed(`the code function ${fn.apiName} failed: ${out.message}${out.line !== undefined ? ` (line ${out.line})` : ''}`);
      if (!Array.isArray(out.value) || out.value.length !== given.items.length) {
        throw new Failed(`the code function ${fn.apiName} gave ${Array.isArray(out.value) ? out.value.length : 'no list of'} values for ${given.items.length} items`);
      }
      return { outputs: { values: out.value }, ...trace };
    },
  };
}

function actionEntry(a: ActionTypeView): Entry {
  return {
    ref: `action.${a.apiName}`, id: null, title: a.displayName, purpose: a.current?.description ?? `Propose the Action ${a.displayName} on objects of its type.`,
    family: 'integration', origin: 'native', version: a.version,
    contract: contractOf({
      workload: 'function',
      inputs: [
        port('objects', { kind: 'objects', objectType: a.current?.objectTypeId }, 'the records it changes: { connectionId, reference }, as the object\'s page names them'),
        port('parameters', JSON_PORT, 'its parameters, by name'),
      ],
      outputs: [port('proposal', JSON_PORT, 'the proposal made: its id and where it stands')],
      capabilities: { reads: ['objects', 'systems'], proposes: ['actions'] }, limits: NO_LIMITS_HERE, deterministic: false, backend: 'service',
      guarantees: ['Proposes, never executes: the proposal waits for the approval its type requires, and its receipt records what is done.'],
      failures: ['A proposal its rules, policy or the person\'s permissions refuse is refused, saying why.'],
    }),
    runsOnlyIn: null, body: null, tests: [], createdBy: null, createdAt: null,
    run: async (call, given) => {
      if (!Array.isArray(given.objects)) throw new Refused('objects is not a list');
      if (!isObject(given.parameters)) throw new Refused('parameters is not an object of values by name');
      try {
        const view = await call.deps.services.call(proposeMutation, {
          body: { actionTypeId: a.id, parameters: given.parameters as never, objects: given.objects as never },
        }, { request: call.ctx.request, correlationId: call.ctx.correlationId, idempotencyKey: uuidv7() });
        return { outputs: { proposal: { mutationId: view.id, status: view.status } }, backend: 'service', runtime: 'actions', attempts: [] };
      } catch (error) {
        if (isAppError(error) && (error.category === 'validation' || error.category === 'forbidden' || error.category === 'conflict')) throw new Failed(error.message);
        throw error;
      }
    },
  };
}

// ----------------------------------------------------------------------------- the organisation's blocks

function codeRunner(name: string, contract: ExecutionContract, body: Extract<BlockBody, { kind: 'code' }>): Runner {
  return async (_call, given, params) => {
    const input: Record<string, unknown> = { params };
    for (const p of contract.inputs) input[p.name] = p.type.kind === 'table' ? rowsOf(tableIn(given[p.name], p.name)) : given[p.name];
    const out = await runSandboxed(body.language, body.source, input, { limits: contract.limits });
    const trace = { backend: out.trace?.backend ?? backendOf(body.language, body.source), runtime: out.trace?.runtime ?? null, attempts: out.trace?.attempts ?? [] };
    if (!out.ok) {
      const printed = out.log.trim();
      throw new Failed(`${name} failed: ${out.kind === 'timeout' ? `it ran past its ${contract.limits.timeMs} ms` : out.message}${out.line !== undefined ? ` (line ${out.line})` : ''}${printed === '' ? '' : ` (it printed last: ${printed.slice(-300)})`}`);
    }
    // Each output by name; a block of one output may return just that output.
    const named = isObject(out.value) && contract.outputs.every((p) => p.name in (out.value as Record<string, unknown>));
    const outputs = named ? out.value as Record<string, unknown>
      : contract.outputs.length === 1 ? { [contract.outputs[0]!.name]: out.value }
        : (() => { throw new Failed(`${name} must return an object with ${contract.outputs.map((p) => p.name).join(', ')}`); })();
    return { outputs, ...trace };
  };
}

function compositeRunner(contract: ExecutionContract, body: Extract<BlockBody, { kind: 'composite' }>): Runner {
  return async (call, given, params) => {
    const values = new Map<string, unknown>(contract.inputs.map((p) => [`input.${p.name}`, given[p.name]]));
    const began = performance.now();
    for (const [n, s] of body.steps.entries()) {
      // Its time limit, held between steps: a step under way finishes within its own.
      if (performance.now() - began > contract.limits.timeMs) throw new Failed(`it ran past its ${Math.round(contract.limits.timeMs / 1000)} s limit before step ${n + 1}`);
      const entry = await resolve(call.deps, call.ctx, s.block, s.version);
      const inputs = Object.fromEntries(Object.entries(s.inputs).map(([name, from]) => [name, values.get(from)]));
      const started = performance.now();
      let ran: Ran;
      try {
        ran = await execute({ ...call, depth: call.depth + 1 }, entry, inputs, { ...(s.params ?? {}), ...(isObject(params[`step${n + 1}`]) ? params[`step${n + 1}`] as Record<string, unknown> : {}) });
      } catch (error) {
        call.steps.push({ block: s.block, ms: Math.round(performance.now() - started), outcome: error instanceof Refused ? 'refused' : 'failed' });
        if (error instanceof Refused || error instanceof Failed) throw new Failed(`step ${n + 1} (${s.block}): ${error.message}`);
        throw error;
      }
      call.steps.push({ block: s.block, ms: Math.round(performance.now() - started), outcome: 'ok' });
      for (const [k, v] of Object.entries(ran.outputs)) values.set(`step${n + 1}.${k}`, v);
    }
    return { outputs: Object.fromEntries(Object.entries(body.outputs).map(([name, from]) => [name, values.get(from)])), backend: 'engine', runtime: 'registry', attempts: [] };
  };
}

function orgEntry(b: Block, v: BlockVersion): Entry {
  const contract = executionContract.parse(v.contract);
  const body = blockBody.parse(v.body);
  return {
    ref: b.name, id: b.id, title: b.title, purpose: b.purpose, family: b.family, origin: b.origin, version: v.version, contract, body,
    tests: z.array(blockTest).parse(v.tests), runsOnlyIn: null, createdBy: b.createdBy, createdAt: b.createdAt,
    run: body.kind === 'code' ? codeRunner(b.name, contract, body) : compositeRunner(contract, body),
  };
}

// ----------------------------------------------------------------------------- finding blocks

const manifestOf = (deps: WorkspaceDeps, ctx: Context) => deps.services.call(getManifest, { query: {} }, { request: ctx.request, correlationId: ctx.correlationId });
const actionTypesOf = async (deps: WorkspaceDeps, ctx: Context) =>
  (await deps.services.call(listActionTypes, { query: { status: 'confirmed', limit: 500 } }, { request: ctx.request, correlationId: ctx.correlationId })).actionTypes;

/** A block by its name, at a version (its current one by default). */
export async function resolve(deps: WorkspaceDeps, ctx: Context, ref: string, version?: number): Promise<Entry> {
  const native = NATIVE.get(ref);
  if (native !== undefined) {
    if (version !== undefined && version !== native.version) throw notFound();
    return native;
  }
  if (ref.startsWith('fn.')) {
    const fn = (await manifestOf(deps, ctx)).functions.find((f) => f.apiName === ref.slice(3) && f.status !== 'retired');
    if (fn === undefined || (version !== undefined && version !== fn.version.version)) throw notFound();
    return functionEntry(fn);
  }
  if (ref.startsWith('action.')) {
    const a = (await actionTypesOf(deps, ctx)).find((t) => t.apiName === ref.slice(7));
    if (a === undefined || (version !== undefined && version !== a.version)) throw notFound();
    return actionEntry(a);
  }
  if (ref.startsWith('silo.')) throw notFound();
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const b = await blockRepo.findByName(db, ref);
    if (b === undefined) return undefined;
    const v = await blockVersionRepo.findByKey(db, { organisationId: b.organisationId, blockId: b.id, version: version ?? b.version });
    return v === undefined ? undefined : { b, v };
  }, { readOnly: true });
  if (found === undefined) throw notFound();
  return orgEntry(found.b, found.v);
}

const viewOf = (e: Entry, lastTest?: BlockRun): BlockView => ({
  ref: e.ref, id: e.id, title: e.title, purpose: e.purpose, family: e.family, origin: e.origin, version: e.version, contract: e.contract,
  runnable: e.run !== undefined, runsOnlyIn: e.runsOnlyIn, body: e.body, tests: e.tests.length,
  lastTest: lastTest === undefined || lastTest.passed === null || lastTest.total === null ? null : { passed: lastTest.passed, total: lastTest.total, at: lastTest.startedAt },
  createdBy: e.createdBy, createdAt: e.createdAt,
});

export interface SearchQuery {
  q?: string | undefined; family?: BlockFamily | undefined; origin?: BlockOrigin | undefined;
  input?: PortType['kind'] | undefined; output?: PortType['kind'] | undefined; runnable?: 'true' | 'false' | undefined;
}

/** Every block the organisation has: Silo's own, its model's functions and Action types, and its own blocks. */
async function catalogue(deps: WorkspaceDeps, ctx: Context): Promise<{ entries: Entry[]; lastTests: Map<string, BlockRun> }> {
  const [manifest, actionTypes, own] = await Promise.all([
    manifestOf(deps, ctx), actionTypesOf(deps, ctx),
    inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
      blocks: await blockRepo.listActive(db), versions: await blockVersionRepo.listCurrent(db), tests: await blockRunRepo.lastTests(db),
    }), { readOnly: true }),
  ]);
  const versions = new Map(own.versions.map((v) => [v.blockId, v]));
  return {
    entries: [
      ...NATIVE.values(),
      ...manifest.functions.filter((f) => f.status !== 'retired').map(functionEntry),
      ...actionTypes.map(actionEntry),
      ...own.blocks.flatMap((b) => { const v = versions.get(b.id); return v === undefined ? [] : [orgEntry(b, v)]; }),
    ],
    lastTests: new Map(own.tests.map((t) => [t.blockRef, t])),
  };
}

/** Found by a person or a principal (the AI FDE's) holding block.use. */
export async function search(deps: WorkspaceDeps, ctx: Context, query: SearchQuery): Promise<{ blocks: BlockView[] }> {
  await demand(deps, ctx, { permission: 'block.use', organisationWide: true });
  const { entries, lastTests } = await catalogue(deps, ctx);
  const words = (query.q ?? '').toLowerCase().split(/\s+/).filter((w) => w !== '');
  const blocks = entries.filter((e) => {
    const text = `${e.ref} ${e.title} ${e.purpose} ${e.contract.inputs.map((p) => p.name).join(' ')} ${e.contract.outputs.map((p) => p.name).join(' ')}`.toLowerCase();
    return words.every((w) => text.includes(w))
      && (query.family === undefined || e.family === query.family)
      && (query.origin === undefined || e.origin === query.origin)
      && (query.input === undefined || e.contract.inputs.some((p) => p.type.kind === query.input))
      && (query.output === undefined || e.contract.outputs.some((p) => p.type.kind === query.output))
      && (query.runnable === undefined || (e.run !== undefined) === (query.runnable === 'true'));
  });
  return { blocks: blocks.map((e) => viewOf(e, lastTests.get(e.ref))) };
}

export async function get(deps: WorkspaceDeps, ctx: Context, ref: string) {
  await demand(deps, ctx, { permission: 'block.use', organisationWide: true });
  const e = await resolve(deps, ctx, ref);
  const { versions, runs } = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    versions: e.id === null ? [] : await blockVersionRepo.listFor(db, e.id),
    runs: await blockRunRepo.listFor(db, ref, { limit: MAX_RUNS_SHOWN }),
  }), { readOnly: true });
  const lastTest = runs.find((r) => r.purpose === 'test');
  return {
    ...viewOf(e, lastTest),
    versions: versions.map((v) => ({ version: v.version, savedBy: v.savedBy, savedAt: v.savedAt, tests: Array.isArray(v.tests) ? v.tests.length : 0 })),
    runs: runs.map((r) => ({ id: r.id, version: r.version, purpose: r.purpose, outcome: r.outcome, failure: r.failure, passed: r.passed, total: r.total, ms: r.ms, startedAt: r.startedAt, runBy: r.runBy })),
  };
}

// ----------------------------------------------------------------------------- running blocks

/** A value as stored: JSON, with nothing undefined in it. */
const json = (v: unknown): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;
const sizeOf = (v: unknown) => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8');

/** A block run under its contract: inputs checked before it runs, outputs after. Throws Refused or Failed. */
async function execute(call: Call, e: Entry, inputs: Record<string, unknown>, params: Record<string, unknown>): Promise<Ran> {
  if (call.depth > MAX_DEPTH) throw new Refused(`blocks nest more than ${MAX_DEPTH} deep`);
  if (e.run === undefined) throw new Refused(`${e.ref} runs only in ${e.runsOnlyIn ?? 'its own place'}`);
  const extra = Object.keys(inputs).filter((k) => !e.contract.inputs.some((p) => p.name === k));
  if (extra.length > 0) throw new Refused(`${e.ref} takes no input ${extra.join(', ')}`);
  const given = Object.fromEntries(e.contract.inputs.map((p) => [p.name, conform(p, inputs[p.name], (m) => new Refused(m))]));
  const ran = await e.run(call, given, params);
  const outputs = Object.fromEntries(e.contract.outputs.map((p) => [p.name, conform(p, ran.outputs[p.name], (m) => new Failed(`${e.ref} gave what its contract does not: ${m}`))]));
  if (sizeOf(outputs) > e.contract.limits.outputBytes) throw new Failed(`${e.ref} gave more than its ${Math.round(e.contract.limits.outputBytes / MB)} MB limit`);
  return { ...ran, outputs };
}

const rowCount = (values: Record<string, unknown>) => {
  const tables = Object.values(values).filter((v): v is Table => isObject(v) && Array.isArray(v.rows) && Array.isArray(v.columns));
  return tables.length === 0 ? null : tables.reduce((n, t) => n + t.rows.length, 0);
};

/** A block's run as the caller, recorded and audited: what it gave, or why not. */
export async function run(deps: WorkspaceDeps, ctx: Context, ref: string, body: { version?: number | undefined; inputs: Record<string, unknown>; params?: Record<string, unknown> | undefined }) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'block.use', organisationWide: true });
  const e = await resolve(deps, ctx, ref, body.version);
  const call: Call = { deps, ctx, depth: 0, steps: [] };
  const started = performance.now();
  const startedAt = new Date().toISOString();
  let outcome: 'ok' | 'failed' | 'refused' = 'ok';
  let failure: string | null = null;
  let ran: Ran | undefined;
  try { ran = await execute(call, e, body.inputs, body.params ?? {}); } catch (error) {
    if (!(error instanceof Refused) && !(error instanceof Failed)) throw error;
    outcome = error instanceof Refused ? 'refused' : 'failed';
    failure = error.message.slice(0, 2_000);
  }
  const trace: BlockTrace = {
    backend: ran?.backend ?? e.contract.backend, runtime: ran?.runtime ?? null, ms: Math.round(performance.now() - started),
    rowsIn: rowCount(body.inputs as Record<string, unknown>) ?? (Object.values(body.inputs).some(Array.isArray) ? Object.values(body.inputs).filter(Array.isArray).reduce((n, a) => n + a.length, 0) : null),
    rowsOut: ran === undefined ? null : rowCount(ran.outputs), steps: call.steps, attempts: ran?.attempts ?? [],
  };
  const runId = uuidv7();
  await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await blockRunRepo.insert(db, {
      id: runId, organisationId: me.organisationId, blockRef: e.ref, blockId: e.id, version: e.id === null ? null : e.version, purpose: 'run', runBy: me.membershipId,
      startedAt, ms: trace.ms, outcome, failure, trace,
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'block_run', resource: { type: 'block', id: e.id ?? runId }, detail: { ref: e.ref, version: e.version, outcome, ms: trace.ms } });
  });
  return { runId, ref: e.ref, version: e.id === null ? null : e.version, outcome, failure, outputs: ran?.outputs ?? {}, trace };
}

/**
 * Whether what a block gave is what a test expects: each expected output as the port normalises it; a table row for row
 * in order, its columns matched by name (a test's rows are stored as JSON, whose keys keep no order).
 */
function sameOutput(p: Port | undefined, got: unknown, expected: unknown): boolean {
  if (p?.type.kind === 'table') {
    let want: Table;
    try { want = conform(p, expected, (m) => new Error(m)) as Table; } catch { return false; }
    const named = (t: Table) => ({ columns: [...t.columns].sort(), rows: rowsOf(t).map(canonical) });
    return JSON.stringify(named(got as Table)) === JSON.stringify(named(want));
  }
  return JSON.stringify(canonical(got)) === JSON.stringify(canonical(expected));
}
const canonical = (v: unknown): unknown => (Array.isArray(v) ? v.map(canonical)
  : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);

async function runTests(call: Call, e: Entry): Promise<{ name: string; passed: boolean; detail: string }[]> {
  const cases: { name: string; passed: boolean; detail: string }[] = [];
  for (const t of e.tests) {
    try {
      const ran = await execute({ ...call, steps: [] }, e, t.inputs, t.params ?? {});
      const wrong = Object.keys(t.expect).filter((name) => !sameOutput(e.contract.outputs.find((p) => p.name === name), ran.outputs[name], t.expect[name]));
      cases.push({ name: t.name, passed: wrong.length === 0, detail: wrong.length === 0 ? 'as expected' : `${wrong.join(', ')} not as expected: gave ${JSON.stringify(wrong.map((w) => ran.outputs[w])).slice(0, 300)}` });
    } catch (error) {
      if (!(error instanceof Refused) && !(error instanceof Failed)) throw error;
      cases.push({ name: t.name, passed: false, detail: error.message.slice(0, 500) });
    }
  }
  return cases;
}

async function recordTests(deps: WorkspaceDeps, ctx: Context, e: Entry, cases: { passed: boolean }[], ms: number): Promise<BlockRun> {
  const me = member(ctx);
  const runId = uuidv7();
  const passed = cases.filter((c) => c.passed).length;
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const row = await blockRunRepo.insert(db, {
      id: runId, organisationId: me.organisationId, blockRef: e.ref, blockId: e.id, version: e.id === null ? null : e.version, purpose: 'test', runBy: me.membershipId,
      ms, outcome: passed === cases.length ? 'ok' : 'failed', failure: passed === cases.length ? null : `${cases.length - passed} of ${cases.length} tests failed`,
      passed, total: cases.length, trace: { backend: e.contract.backend, runtime: null, ms, rowsIn: null, rowsOut: null, steps: [], attempts: [] },
    });
    await recordEvent(db, me, ctx.correlationId, { event: 'block_tested', resource: { type: 'block', id: e.id ?? runId }, detail: { ref: e.ref, version: e.version, passed, total: cases.length } });
    return row;
  });
}

export async function test(deps: WorkspaceDeps, ctx: Context, ref: string, version?: number) {
  member(ctx);
  await demand(deps, ctx, { permission: 'block.use', organisationWide: true });
  const e = await resolve(deps, ctx, ref, version);
  const started = performance.now();
  const cases = await runTests({ deps, ctx, depth: 0, steps: [] }, e);
  const { id: runId } = await recordTests(deps, ctx, e, cases, Math.round(performance.now() - started));
  return { runId, version: e.id === null ? null : e.version, passed: cases.filter((c) => c.passed).length, total: cases.length, cases };
}

// ----------------------------------------------------------------------------- composing blocks

interface Problem { step: number | null; port: string | null; problem: string }
const kindName = (t: PortType) => (t.kind === 'value' ? `a ${t.type}` : t.kind === 'table' ? 'a table' : t.kind === 'objects' ? `objects${t.objectType ? ' of a type' : ''}` : 'JSON');

/** Whether something of one type may flow into a port of another: the same kind (JSON takes anything), columns and types that meet. */
function fits(from: PortType, to: PortType): string | null {
  if (to.kind === 'json') return null;
  if (from.kind !== to.kind) return `${kindName(from)} cannot go where ${kindName(to)} is taken`;
  if (from.kind === 'value' && to.kind === 'value') {
    return to.type === 'json' || from.type === to.type || (to.type === 'number' && from.type === 'integer') ? null : `${kindName(from)} cannot go where ${kindName(to)} is taken`;
  }
  if (from.kind === 'objects' && to.kind === 'objects') {
    return from.objectType === undefined || to.objectType === undefined || from.objectType === to.objectType ? null : 'objects of one type cannot go where another type\'s are taken';
  }
  if (from.kind === 'table' && to.kind === 'table' && from.columns !== undefined && to.columns !== undefined) {
    const missing = to.columns.filter((c) => !from.columns!.some((f) => f.name === c.name)).map((c) => c.name);
    if (missing.length > 0) return `the table it is given has no column ${missing.join(', ')}`;
    const wrong = to.columns.filter((c) => { const f = from.columns!.find((x) => x.name === c.name)!; return fits({ kind: 'value', type: f.type }, { kind: 'value', type: c.type }) !== null; });
    if (wrong.length > 0) return `column ${wrong.map((c) => c.name).join(', ')} is not of the type it takes`;
  }
  return null;
}

/** Whether a composite's blocks fit together, before anything runs: every problem found, none if it may run. */
export async function checkComposite(deps: WorkspaceDeps, ctx: Context, inputs: readonly Port[], body: Extract<BlockBody, { kind: 'composite' }>,
  declared?: ExecutionContract): Promise<{ problems: Problem[]; entries: Entry[] }> {
  const problems: Problem[] = [];
  const types = new Map<string, PortType>(inputs.map((p) => [`input.${p.name}`, p.type]));
  const entries: Entry[] = [];
  for (const [n, s] of body.steps.entries()) {
    const step = n + 1;
    let e: Entry;
    try { e = await resolve(deps, ctx, s.block, s.version); } catch (error) {
      if (isAppError(error) && error.category === 'not_found') { problems.push({ step, port: null, problem: `there is no block ${s.block}${s.version === undefined ? '' : ` at version ${s.version}`}` }); continue; }
      throw error;
    }
    entries.push(e);
    if (e.run === undefined) problems.push({ step, port: null, problem: `${s.block} cannot be run in a composite: it runs only in ${e.runsOnlyIn ?? 'its own place'}` });
    for (const p of e.contract.inputs) {
      const from = s.inputs[p.name];
      if (from === undefined) { problems.push({ step, port: p.name, problem: `${s.block}'s input ${p.name} is given nothing` }); continue; }
      const type = types.get(from);
      if (type === undefined) {
        problems.push({ step, port: p.name, problem: from.startsWith('input.') ? `the composite has no input ${from.slice(6)}` : `${from} is not an output of an earlier step` });
        continue;
      }
      const wrong = fits(type, p.type);
      if (wrong !== null) problems.push({ step, port: p.name, problem: `${s.block}'s input ${p.name}: ${wrong} (from ${from})` });
    }
    for (const name of Object.keys(s.inputs)) if (!e.contract.inputs.some((p) => p.name === name)) problems.push({ step, port: name, problem: `${s.block} takes no input ${name}` });
    for (const p of e.contract.outputs) types.set(`step${step}.${p.name}`, p.type);
  }
  for (const [name, from] of Object.entries(body.outputs)) if (!types.has(from)) problems.push({ step: null, port: name, problem: `output ${name} comes from ${from}, which nothing gives` });
  if (declared !== undefined) {
    for (const p of declared.outputs) {
      const from = body.outputs[p.name];
      if (from === undefined) { problems.push({ step: null, port: p.name, problem: `the contract's output ${p.name} is not given by any step` }); continue; }
      const type = types.get(from);
      const wrong = type === undefined ? null : fits(type, p.type);
      if (wrong !== null) problems.push({ step: null, port: p.name, problem: `output ${p.name}: ${wrong}` });
    }
    for (const name of Object.keys(body.outputs)) if (!declared.outputs.some((p) => p.name === name)) problems.push({ step: null, port: name, problem: `${name} is not an output in the contract` });
    // Governed: a composite reaches no further than it says, and is deterministic only if every step is.
    const reach = (k: 'reads' | 'proposes' | 'writes') => [...new Set(entries.flatMap((e) => e.contract.capabilities[k] as string[]))]
      .filter((c) => !(declared.capabilities[k] as string[]).includes(c));
    for (const k of ['reads', 'proposes', 'writes'] as const) {
      const more = reach(k);
      if (more.length > 0) problems.push({ step: null, port: null, problem: `its steps ${k === 'reads' ? 'read' : k === 'proposes' ? 'propose' : 'write'} ${more.join(', ')}, which its contract does not declare` });
    }
    if (declared.deterministic && entries.some((e) => !e.contract.deterministic)) problems.push({ step: null, port: null, problem: 'it says it is deterministic, but a step is not' });
  }
  return { problems, entries };
}

export async function checkComposition(deps: WorkspaceDeps, ctx: Context, body: { inputs: Port[]; body: BlockBody }) {
  await demand(deps, ctx, { permission: 'block.use', organisationWide: true });
  if (body.body.kind !== 'composite') throw invalid('only a composite is composed');
  const { problems } = await checkComposite(deps, ctx, body.inputs, body.body);
  return { ok: problems.length === 0, problems };
}

// ----------------------------------------------------------------------------- publishing blocks

interface Publication { title: string; purpose: string; family: BlockFamily; contract: ExecutionContract; body: BlockBody; tests: BlockTest[] }

/** A version as it will be kept: its contract filled from its body, its composition checked, its tests passing. */
async function prepared(deps: WorkspaceDeps, ctx: Context, name: string, p: Publication, origin: Block['origin']): Promise<{ contract: ExecutionContract; cases: { name: string; passed: boolean; detail: string }[]; ms: number }> {
  const contract: ExecutionContract = p.body.kind === 'code'
    ? { ...p.contract, language: p.body.language, backend: backendOf(p.body.language, p.body.source) }
    : { ...p.contract, language: null, backend: 'engine' };
  if (new Set(contract.inputs.map((x) => x.name)).size !== contract.inputs.length || new Set(contract.outputs.map((x) => x.name)).size !== contract.outputs.length) {
    throw invalid('each input and each output has its own name');
  }
  if (contract.inputs.some((x) => x.name === 'params')) throw invalid('params is the name of a block\'s settings, not an input');
  if (contract.outputs.length === 0) throw invalid('a block gives at least one output');
  if (p.body.kind === 'composite') {
    const { problems } = await checkComposite(deps, ctx, contract.inputs, p.body, contract);
    if (problems.length > 0) {
      throw invalid(`the blocks do not fit together: ${problems.map((x) => `${x.step === null ? '' : `step ${x.step}: `}${x.problem}`).join('; ')}`, 'workspace.block_composition', { problems: problems.length });
    }
  }
  if (p.body.kind === 'code' && p.contract.capabilities.reads.length + p.contract.capabilities.proposes.length + p.contract.capabilities.writes.length > 0) {
    throw invalid('code runs in the sandbox, which reaches nothing: a block that reads or proposes combines Silo\'s blocks that do');
  }
  for (const t of p.tests) {
    for (const k of Object.keys(t.inputs)) if (!contract.inputs.some((x) => x.name === k)) throw invalid(`test ${t.name} gives an input ${k} the block does not take`);
    for (const k of Object.keys(t.expect)) if (!contract.outputs.some((x) => x.name === k)) throw invalid(`test ${t.name} expects an output ${k} the block does not give`);
  }
  const entry: Entry = {
    ref: name, id: null, title: p.title, purpose: p.purpose, family: p.family, origin, version: 0, contract, body: p.body, tests: p.tests,
    runsOnlyIn: null, createdBy: null, createdAt: null, run: p.body.kind === 'code' ? codeRunner(name, contract, p.body) : compositeRunner(contract, p.body),
  };
  const started = performance.now();
  const cases = await runTests({ deps, ctx, depth: 0, steps: [] }, entry);
  const failed = cases.filter((c) => !c.passed);
  if (failed.length > 0) {
    throw invalid(`its tests do not pass: ${failed.map((c) => `${c.name}: ${c.detail}`).join('; ')}`, 'workspace.block_tests_failed', { failed: failed.map((c) => c.name).join(', ') });
  }
  return { contract, cases, ms: Math.round(performance.now() - started) };
}

const originOf = (ctx: Context, body: BlockBody): Block['origin'] => (ctx.caller === 'fde-orchestrator' ? 'fde' : body.kind === 'composite' ? 'composite' : 'developer');

export async function publish(deps: WorkspaceDeps, ctx: Context, body: Publication & { name: string }): Promise<BlockView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'block.publish', organisationWide: true });
  const origin = originOf(ctx, body.body);
  const { contract, cases, ms } = await prepared(deps, ctx, body.name, body, origin);
  const id = uuidv7();
  const saved = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    if (await blockRepo.findByName(db, body.name) !== undefined) {
      throw new AppError('conflict', `the organisation already has a block ${body.name}`, { code: 'workspace.block_name_taken' });
    }
    const b = await blockRepo.insert(db, { id, organisationId: me.organisationId, name: body.name, title: body.title, purpose: body.purpose, origin, family: body.family, createdBy: me.membershipId });
    const v = await blockVersionRepo.insert(db, { organisationId: me.organisationId, blockId: id, version: 1, contract: json(contract), body: json(body.body), tests: json(body.tests), savedBy: me.membershipId });
    await recordEvent(db, me, ctx.correlationId, { event: 'block_published', resource: { type: 'block', id }, detail: { origin, family: body.family, kind: body.body.kind, tests: body.tests.length } });
    return orgEntry(b, v);
  });
  return viewOf(saved, cases.length === 0 ? undefined : await recordTests(deps, ctx, saved, cases, ms));
}

export async function publishVersion(deps: WorkspaceDeps, ctx: Context, ref: string, body: Publication & { expectedVersion: number }): Promise<BlockView> {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'block.publish', organisationWide: true });
  const current = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => blockRepo.findByName(db, ref), { readOnly: true });
  if (current === undefined) throw notFound();
  if (current.version !== body.expectedVersion) throw new AppError('conflict', 'the block has a newer version than the one you read', { code: 'workspace.block_stale' });
  if (current.origin === 'composite' && body.body.kind !== 'composite') throw invalid('a composite block stays a composite');
  const { contract, cases, ms } = await prepared(deps, ctx, ref, body, current.origin);
  const saved = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const b = await blockRepo.findById(db, current.id);
    if (b === undefined || b.archivedAt !== null) throw notFound();
    if (b.version !== body.expectedVersion) throw new AppError('conflict', 'the block has a newer version than the one you read', { code: 'workspace.block_stale' });
    const version = b.version + 1;
    const v = await blockVersionRepo.insert(db, { organisationId: b.organisationId, blockId: b.id, version, contract: json(contract), body: json(body.body), tests: json(body.tests), savedBy: me.membershipId });
    const updated = (await blockRepo.update(db, b.id, { title: body.title, purpose: body.purpose, family: body.family, version }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'block_version_published', resource: { type: 'block', id: b.id }, detail: { version, kind: body.body.kind, tests: body.tests.length } });
    return orgEntry(updated, v);
  });
  return viewOf(saved, cases.length === 0 ? undefined : await recordTests(deps, ctx, saved, cases, ms));
}

export async function archive(deps: WorkspaceDeps, ctx: Context, ref: string) {
  const me = member(ctx);
  await demand(deps, ctx, { permission: 'block.publish', organisationWide: true });
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const b = await blockRepo.findByName(db, ref);
    if (b === undefined) throw notFound();
    const updated = (await blockRepo.update(db, b.id, { archivedAt: new Date().toISOString() }))!;
    await recordEvent(db, me, ctx.correlationId, { event: 'block_archived', resource: { type: 'block', id: b.id }, detail: { version: b.version } });
    return { ref, archivedAt: updated.archivedAt! };
  });
}

// ----------------------------------------------------------------------------- blocks as pipeline steps

/**
 * A block as a pipeline's step (op 'block'): the table so far goes into its first table input, its other table inputs
 * from the pipeline's inputs it names, and its first table output is the table from then on. It runs as the person the
 * pipeline runs as, under its contract.
 */
export function blockStepRunner(deps: WorkspaceDeps, ctx: Context): RunBlock {
  return async (step, table, others) => {
    let e: Entry;
    try { e = await resolve(deps, ctx, step.block, step.version); } catch (error) {
      if (isAppError(error) && error.category === 'not_found') throw new StepError(0, `there is no block ${step.block}${step.version === undefined ? '' : ` at version ${step.version}`}`);
      throw error;
    }
    const tablesIn = e.contract.inputs.filter((p) => p.type.kind === 'table');
    const first = tablesIn[0];
    const out = e.contract.outputs.find((p) => p.type.kind === 'table');
    if (first === undefined || out === undefined) throw new StepError(0, `${step.block} does not take and give a table, so it is not a pipeline step`);
    const notTables = e.contract.inputs.filter((p) => p.type.kind !== 'table');
    if (notTables.length > 0) throw new StepError(0, `${step.block} takes ${notTables.map((p) => p.name).join(', ')}, which a pipeline step cannot give`);
    const inputs: Record<string, unknown> = { [first.name]: tableOut(table) };
    for (const p of tablesIn.slice(1)) {
      const name = step.inputs?.[p.name];
      const other = name === undefined ? undefined : others.get(name);
      if (other === undefined) throw new StepError(0, `${step.block}'s input ${p.name} names none of the pipeline's inputs`);
      inputs[p.name] = tableOut(other);
    }
    try {
      const ran = await execute({ deps, ctx, depth: 0, steps: [] }, e, inputs, step.params ?? {});
      return tableIn(ran.outputs[out.name], out.name);
    } catch (error) {
      if (error instanceof Refused || error instanceof Failed) throw new StepError(0, error.message);
      throw error;
    }
  };
}
