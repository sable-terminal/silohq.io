// The executor (spec 27): decompose → pushdown → stream-bound → merge → aggregate → bound,
// deterministic, with no model in the path.
//
// 1. The planner decomposes the plan against the reader's access now.
// 2. A cached complete result for the same plan, period resolution, ontology version and
//    permissions answers at once (never metered).
// 3. Each node's systems are read through connect-runtime under the per-source bound; a
//    source cut short, halted or unreachable refuses the plan, naming it, rather than
//    answering from the rest (27.4, 27.12).
// 4. Rows merge into objects (a resolvable type through resolution's entity graph, a
//    single-source type by its identifier); filters the systems could not apply run on
//    decided values. A value disputed or unchecked is never filtered, sorted or measured on.
// 5. Hops pair objects by the route's key: a bounded key set read by identity (27.5), the
//    filtered side first. A filtered linked node narrows its parent to those it reaches.
// 6. Order after merge and before the limit, disputed and empty values last (27.6);
//    aggregates over merged objects, each linked object counted once per group (27.7).
// 7. A result larger than one answer may cover is refused, never truncated (27.8).
// 8. Field policies shape what leaves: masked values show at most their last four
//    characters, redacted ones nothing.

import { readObjectIndex } from '../../contracts/index-builder/index.contract.ts';
import { aggregateWarehouse, readWarehouseAsOf, readWarehouseHistory } from '../../contracts/warehouse/read.contract.ts';
import { enqueueObservations, observationsOf, type IntakeDeps } from '../siloes-capture/intake.service.ts';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { MAX_STANDING_ROUTES, recordRelationshipChains, standRoutes, type RouteEnds, type RouteStanding } from '../../contracts/ontology/relationshipMap.contract.ts';
import { isFoundLink, needsStanding, routeEndsOf } from '../planner/routeEnds.service.ts';
import { reportSourceDrift } from '../../contracts/connector-maintenance/maintenance.contract.ts';
import type { StepFilter } from '../../contracts/connect/step.contract.ts';
import type {
  ColumnLineage, QueryResult, ResultGroup, ResultObject, RunOutcome,
} from '../../contracts/executor/result.contract.ts';
import type { PlanParameters, QueryPlan, Refusal } from '../../contracts/planner/plan.contract.ts';
import { MAX_RESOLVE_ROWS, resolveRecords } from '../../contracts/resolution/resolve.contract.ts';
import { canonicalJsonBytes } from '../../utils/canonicalJson.util.ts';
import { sha256 } from '../../utils/crypto.util.ts';
import { currencyCode, moneyOf } from '../../utils/money.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { toHolder, toTarget, tupleKey, type KeyTransform } from '../../utils/keyFormat.util.ts';
import { inEffect, instantOf, periodsOf } from '../../utils/effective.util.ts';
import { readableText } from '../../utils/readableText.util.ts';
import { nameReferences, linkedFields } from './references.service.ts';
import { isRefusal, type ContributingObjectView, type PropertyAccess } from '../planner/access.service.ts';
import { extractRecords } from '../../contracts/model-gateway/extraction.contract.ts';
import { buildProgram, GROUP_ROWS, type HopProgram, type KeyCondition, type NodeProgram, type Program, type SourceStep } from '../planner/decompose.service.ts';
import type { DataType } from '../../contracts/ontology/manifest.contract.ts';
import { callOptions, type PlanCall, type PlannerDeps } from '../planner/deps.service.ts';
import { isInterfacePlan } from '../planner/interfacePlans.service.ts';
import { runInterfacePlan } from './interfacePlan.service.ts';
import { recordQueryEvent } from './events.service.ts';
import { mergeResolvable, mergeSingleSource, ResolveBound, undecided, type MergedObject, type Row } from './merge.service.ts';
import { pageOf, type CacheParts, type Results } from './results.service.ts';
import { bucketStart } from '../planner/period.service.ts';
import { compareTyped, masked, satisfies, typed, type Json } from './values.service.ts';
import { compileCel, type CompiledCel } from '../expression-evaluator/cel.service.ts';
import { runSandboxed } from '../../utils/sandbox.util.ts';

export interface ExecutorDeps extends PlannerDeps {
  results: Results;
  /** Capture's queue (spec 67.2): what an answer observed is queued for Capture Siloes holding its types. */
  capture?: IntakeDeps | undefined;
}

/**
 * Capture rides on the answer (spec 67.2): the root objects' values, each with the connection
 * it came from, queued for the Capture Siloes holding the type. Never awaited by the question
 * and never failing it: a failure is a logged capture gap.
 */
function captureAnswer(deps: ExecutorDeps, request: PlanCall['request'], built: { header: Omit<QueryResult, 'page' | 'cached'>; items: (ResultObject | ResultGroup)[] }): void {
  if (deps.capture === undefined || built.header.kind !== 'objects') return;
  const lineage = built.header.lineage.filter((l) => l.node === 0);
  const objects = built.items.filter((i): i is ResultObject => 'id' in i);
  const observations = observationsOf(objects, (apiName) => lineage.find((l) => l.propertyApiName === apiName)?.sources[0]?.connectionId);
  void enqueueObservations(deps.capture, request, 'query', observations, built.header.computedAt).catch((error: unknown) => {
    deps.logger.failure('an answer could not be queued for capture: a capture gap', error, { event: 'siloes.capture_gap', organisationId: request.organisationId! });
  });
}

export interface RunInput {
  plan: QueryPlan;
  parameters: PlanParameters;
  planId?: string | undefined;
  trigger: string;
  useCache: boolean;
  /**
   * A saved set's membership test on the root's merged objects (spec 24.4), applied after the
   * merge and before ordering: its hash keys the cache, its properties must be shown plainly.
   */
  keep?: { hash: string; properties: readonly string[]; test: (subject: Record<string, Json | null>, objectId: string) => boolean } | undefined;
  /** Each object's source records, by identifier (a Cron's mutation, 40.5). */
  references?: boolean | undefined;
  /** D388: name what its values point at (default); off for the lookup that does the naming. */
  names?: boolean | undefined;
  /** ENG-567: other fields of what selected columns point at, given beside each (a table's linked columns). */
  through?: readonly { via: string; property: string }[] | undefined;
}

/** Why the Warehouse could not answer an as-of question at run time (69.6), in the asker's terms. */
const AS_OF_DECLINED = {
  not_held: 'the Warehouse no longer holds what this question asks about',
  withheld: 'what the Warehouse holds of this is not visible to you in full',
  no_access: 'your access does not reach the systems this came from',
  before_history: 'the Warehouse\'s history does not reach back to the instant asked about',
} as const;

const HISTORY_DECLINED = {
  ...AS_OF_DECLINED,
  before_history: 'the Warehouse\'s history does not reach back to the start of the period asked about',
} as const;

/** Thrown inside a run to end it with a refusal. */
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super(refusal.code);
    this.refusal = refusal;
  }
}

const IN_CHUNK = 1_000;

/**
 * A node's records read by keys (spec 26.11): from one of its systems, by one or more fields' `in` filters (C.H.A.O.S,
 * ENG-641: a group keyed in another field), each record kept once and, where `accept` is given, only where it holds.
 */
interface Keyed {
  source: ContributingObjectView;
  reads: { field: string; keys: Json[] }[];
  accept?: ((row: Row) => boolean) | undefined;
}

/** What a source read failure means for the plan (spec 27.12). */
export function refusalOfRead(error: unknown, connectionId: string): Refusal | undefined {
  if (!isAppError(error)) return undefined;
  const element = { kind: 'connection' as const, id: connectionId };
  if (error.code === 'connect.rows_per_source_step') {
    const limit = Number(error.details['limit'] ?? 0);
    return {
      code: 'query.bound_rows_per_source', reason: `a system returned more than ${limit} rows for one step; refused rather than answered in part`,
      element, bound: { name: 'rows_per_source_step', limit, connectionId }, remedy: 'narrow the question with a filter or a period',
    };
  }
  if (error.code === 'connect.wall_time' || error.category === 'timeout') {
    return { code: 'query.bound_wall_time', reason: 'the question ran past its time bound; refused rather than answered in part', element, bound: { name: 'wall_time', limit: 0, connectionId } };
  }
  if (error.code === 'source.bounds') {
    return { code: 'query.bound_source', reason: 'a system refused the request as too large', element, bound: { name: 'source_bound', limit: 0, connectionId } };
  }
  if (error.code?.startsWith('connection.') || error.code?.startsWith('source.') || ['unavailable', 'upstream', 'rate_limited', 'unauthenticated'].includes(error.category)) {
    return {
      code: 'query.source_unavailable', reason: 'a system this question needs is not answering, so no answer is given from the others as if complete',
      element, remedy: error.code === 'source.auth' ? 'reconnect the connection' : 'try again when the connection is healthy',
    };
  }
  return undefined;
}

/** What a failed read says about the manifest (spec 17.3): drift worth a re-check, or nothing (an outage, a limit). */
function driftOf(error: unknown): 'auth' | 'object_missing' | 'source_error' | undefined {
  if (!isAppError(error)) return undefined;
  return error.code === 'source.auth' ? 'auth' : error.code === 'source.not_found' ? 'object_missing'
    : error.code === 'source.validation' ? 'source_error' : undefined;
}

/**
 * A source that contradicted its manifest is reported to connector-maintenance for a re-check
 * (spec 17.3: a runtime self-heal). Never awaited and never failing the question: the
 * re-check is rate limited there, and a lost report is only logged.
 */
function reportDrift(deps: ExecutorDeps, call: PlanCall, connectionId: string, signal: 'auth' | 'object_missing' | 'source_error' | 'type_mismatch'): void {
  void deps.services.call(reportSourceDrift, { params: { connectionId }, body: { signal } }, callOptions(call)).catch((error: unknown) => {
    deps.logger.debug('a source drift report was not delivered', { event: 'executor.drift_unreported', connectionId, reason: isAppError(error) ? error.code : 'error' });
  });
}

/** The value of a property on an object, as shown. */
interface Shown { value: Json | null; disputed: boolean; masked: boolean; redacted: boolean }

export function show(object: MergedObject, p: PropertyAccess): Shown {
  const decided = object.values.get(p.property.identityId) ?? { value: null, state: 'empty' as const };
  if (decided.state === 'disputed') return { value: null, disputed: true, masked: false, redacted: false };
  if (decided.state === 'unchecked') return { value: null, disputed: false, masked: false, redacted: false };
  if (p.effect === 'redact') return { value: null, disputed: false, masked: false, redacted: decided.value !== null };
  if (p.effect === 'mask') return { value: masked(decided.value), disputed: false, masked: decided.value !== null, redacted: false };
  return { value: decided.value, disputed: false, masked: false, redacted: false };
}

/** Disputed and empty values sort last in either direction (spec 27.6). */
function orderBy<T>(items: T[], keys: { get: (item: T) => { value: Json | null; undecided: boolean }; type: Parameters<typeof compareTyped>[2]; desc: boolean }[],
  tie: (item: T) => string): T[] {
  return items.map((item) => ({ item, at: keys.map((k) => k.get(item)) })).sort((a, b) => {
    for (const [i, k] of keys.entries()) {
      const x = a.at[i]!;
      const y = b.at[i]!;
      const xLast = x.undecided || x.value === null;
      const yLast = y.undecided || y.value === null;
      if (xLast !== yLast) return xLast ? 1 : -1;
      if (xLast) continue;
      const c = compareTyped(x.value!, y.value!, k.type);
      if (c !== 0) return k.desc ? -c : c;
    }
    const tx = tie(a.item);
    const ty = tie(b.item);
    return tx < ty ? -1 : tx > ty ? 1 : 0;
  }).map((e) => e.item);
}

/** Steps one computed value may take, at most (each function also states its own, lower or not). */
const COMPUTE_TIME_MS = 10;
const computeCache = new Map<string, CompiledCel>();
const COMPUTED_MAPPING = { valueMap: null, sourceTimeZone: null } as unknown as Parameters<typeof typed>[2];

/**
 * Computed properties (spec 21.11), evaluated after merge for every object of the node: the
 * function's CEL over `object` (its inputs by API name) and `now`, the run's evaluation time.
 * If any input is disputed, unchecked or empty, there is no value and the object counts as
 * undecided for it; an expression that fails or runs past its budget is undecided too.
 */
export function computeProperties(node: NodeProgram, objects: readonly MergedObject[], now: Date): void {
  // Over links: computed once the linked objects are read (computeLinked).
  const computed = [...node.access.properties.values()].filter((p) => p.computed !== undefined && p.computed.links === undefined && p.extracted === undefined
    && p.sandboxed === undefined && node.reads.has(p.property.identityId));
  for (const p of computed) {
    const spec = p.computed!;
    // An explicit set (their own model, stage 3): whether each object is one of its members.
    if (spec.members !== undefined) {
      for (const o of objects) o.values.set(p.property.identityId, { value: spec.members.has(o.id), state: 'only' });
      continue;
    }
    let program = computeCache.get(spec.functionVersionId);
    if (program === undefined) {
      program = compileCel(spec.expression, { object: 'map', links: 'map', params: 'map', now: 'timestamp' });
      computeCache.set(spec.functionVersionId, program);
    }
    const inputs = spec.inputs.map((id) => node.access.properties.get(id)!);
    for (const o of objects) {
      const object: Record<string, Json> = {};
      let missing = false;
      for (const input of inputs) {
        const d = o.values.get(input.property.identityId);
        if (d === undefined || undecided(d.state) || d.value === null) {
          // A set's condition reads an empty or undecided value as null, as running the set does.
          if (spec.nulls === true) { object[input.property.apiName] = null; continue; }
          missing = true;
          break;
        }
        object[input.property.apiName] = d.value;
      }
      if (missing) { o.values.set(p.property.identityId, { value: null, state: 'unchecked' }); continue; }
      try {
        const out = program.evaluate({ object, links: {}, params: {}, now }, { steps: spec.costLimit, timeMs: COMPUTE_TIME_MS });
        // A set's condition holds or not: an object is in it only where it holds, as running the set keeps it.
        if (spec.nulls === true) { o.values.set(p.property.identityId, { value: out === true, state: 'only' }); continue; }
        // A computed value is typed by the property as a source value would be, with no value map or time zone to apply.
        const raw = out instanceof Date ? out.toISOString() : out;
        const value = raw === null || raw === undefined ? null : typed(raw, p.property.dataType, COMPUTED_MAPPING, p.property.typeParams);
        o.values.set(p.property.identityId, value === null ? { value: null, state: 'empty' } : { value, state: 'only' });
      } catch {
        if (spec.nulls === true) { o.values.set(p.property.identityId, { value: false, state: 'only' }); continue; }
        o.values.set(p.property.identityId, { value: null, state: 'unchecked' });
      }
    }
  }
}

/** D392: a code function's run over a node's objects, at most (milliseconds from when the code starts). */
const CODE_TIME_MS = 10_000;

/** D381: objects whose text one question may have the AI read, at most; records sent in one call; calls at once. */
const EXTRACT_MAX = 100;
// D399: small batches side by side: a reply's length is most of a read's time, so four records a call, six calls at once
// (within the gateway's eight in flight an organisation), read ten records in the time of four.
const EXTRACT_BATCH = 4;
const EXTRACT_CONCURRENCY = 6;
/** Text the AI reads of one object, at most (characters). */
const EXTRACT_TEXT = 18_000;

/**
 * D381: an object's text as the AI reads it: each input labelled by its property's name, text a system sends encoded
 * (a mail body in base64) decoded, markup reduced to its words; only decided values (never a disputed or hidden one).
 */
export function textOf(object: MergedObject, inputs: readonly PropertyAccess[]): string {
  const parts: string[] = [];
  for (const p of inputs) {
    const d = object.values.get(p.property.identityId);
    if (d === undefined || undecided(d.state) || typeof d.value !== 'string' || d.value.trim() === '') continue;
    parts.push(`${p.property.displayName}: ${readableText(d.value)}`);
  }
  return parts.join('\n').slice(0, EXTRACT_TEXT);
}

/** A junction's pair: the from key, the to key, and (D424) the link's own values its record holds. */
export type JunctionPair = [Json, Json, Record<string, Json>?];

/** D424: a link's own value as read, a number where the property is one (some systems return numbers as text). */
function linkValue(v: Json | undefined, type: string): Json {
  if (v === undefined || v === null) return null;
  if ((type === 'integer' || type === 'decimal' || type === 'money') && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return v;
}

/** D424: the link's own values a record holds (the junction's row, or the record holding the key), by API name. */
export function linkValuesOf(hop: HopProgram, row: Row): Record<string, Json> {
  return Object.fromEntries((hop.linkProperties ?? []).map((lp) => [lp.property.apiName, linkValue(row[lp.field], lp.property.dataType)]));
}

/** Whether the hop's route keeps its key in this source (D424: that record holds the link's own values). */
export const holdsKey = (hop: HopProgram, source: SourceStep['source']): boolean =>
  hop.junction === undefined && source.connectionId === hop.route.connectionId && source.sourceObject === hop.route.sourceObject;

/** D424: the link's own values on an object holding the key: its record in the route's source object. */
export function linkValuesOn(hop: HopProgram, o: MergedObject): Record<string, Json> {
  const record = o.records.find((r) => holdsKey(hop, r.source));
  return record === undefined ? {} : linkValuesOf(hop, record.row);
}

/** D424: whether a record's link values meet every condition the hop has on them. */
export function linkHolds(hop: HopProgram, values: Record<string, Json>): boolean {
  return (hop.linkWhere ?? []).every((w) => satisfies(values[w.property.apiName] ?? null, w.op, w.value, (w.property.dataType === 'money' ? 'decimal' : w.property.dataType) as DataType));
}

export class Run {
  readonly deps: ExecutorDeps;
  readonly call: PlanCall;
  readonly program: Program;
  readonly signal: AbortSignal;
  readonly readAt = new Map<SourceStep, string>();
  readonly pushedFilter = new Set<SourceStep>();
  /** Steps read from an Import Silo's store (66.5), with the Silo: their values may be extracted from documents (68.4). */
  readonly siloOf = new Map<SourceStep, string>();
  /** Alive objects per node. */
  readonly population: MergedObject[][] = [];
  /** links.get(objectId).get(hopIndex): the linked objects. */
  readonly links = new Map<string, Map<number, MergedObject[]>>();
  excludedByDispute = 0;
  bytes = 0;
  /** D381: for each value read from the text, how many objects' text was read, how many said it, and why any were not. */
  readonly extractions: { apiName: string; displayName: string; read: number; found: number; unread: number; reason: 'ai_text_off' | 'failed' | 'too_many' | null }[] = [];
  /** Root objects left out as repeating one already counted (plan.distinct). */
  repeated = 0;
  /** Stage 6: per hop followed at a date, the records that fell in no period then (their state is unknown). */
  readonly unknownAt = new Map<number, number>();
  /** Stage 6: per hop into records that keep no history, the pairs reached after a change, of all pairs reached. */
  readonly changedAfter = new Map<number, { changed: number; of: number }>();

  /**
   * D381: values read from each object's text by Silo's AI: the text the reader sees in full, labelled by property, sent in
   * batches through the model gateway (which checks again that the connection lets the AI read it, and records each call).
   * A value the text does not state is empty; one not read (the connection says no, the AI could not be reached) is
   * unknown, never a guess, and the answer says how many. More objects than one question may read is refused, saying how
   * to narrow it. Then the filters on these values.
   */
  async extractValues(node: NodeProgram, objects: MergedObject[]): Promise<MergedObject[]> {
    const fields = [...node.access.properties.values()].filter((p) => p.extracted !== undefined && node.reads.has(p.property.identityId));
    // D390: an AI-backed property of the ontology reads the first objects and says the rest are unknown; only a question
    // that asked for values from text is refused, saying how to narrow it.
    const asked = fields.some((p) => p.extracted!.function !== true);
    if (objects.length > EXTRACT_MAX && asked) {
      throw new Refused({
        code: 'query.bound_extract_rows', element: { kind: 'object_type', id: node.access.type.id, name: node.access.type.apiName },
        reason: `${objects.length} ${node.access.type.pluralName.toLowerCase()} match, and Silo's AI reads at most ${EXTRACT_MAX} of them for one question`,
        bound: { name: 'extract_rows', limit: EXTRACT_MAX, observed: objects.length },
        remedy: 'narrow it: a period, a sender, or more words to search for',
      });
    }
    const inputs = [...new Set(fields.flatMap((p) => p.computed!.inputs))].map((id) => node.access.properties.get(id)!).filter((p) => p !== undefined);
    const connectionIds = [...new Set(node.sources.map((s) => s.source.connectionId))];
    for (const o of objects) for (const p of fields) o.values.set(p.property.identityId, { value: null, state: 'unchecked' });
    const records = objects.slice(0, EXTRACT_MAX).map((object) => ({ object, text: textOf(object, inputs) })).filter((r) => r.text !== '');
    const found = new Map<string, number>();
    let read = 0;
    let reason: 'ai_text_off' | 'failed' | 'too_many' | null = null;
    const batches: (typeof records)[] = [];
    for (let at = 0; at < records.length; at += EXTRACT_BATCH) batches.push(records.slice(at, at + EXTRACT_BATCH));
    const one = async (batch: typeof records) => {
      try {
        const out = await this.deps.services.call(extractRecords, {
          body: {
            connectionIds, fields: fields.map((p) => ({ name: p.property.apiName, type: p.property.dataType as 'string', find: p.extracted!.find })),
            records: batch.map((r) => ({ ref: r.object.id, text: r.text })),
          },
        }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
        read += batch.length;
        for (const r of out.records) {
          const object = batch.find((b) => b.object.id === r.ref)?.object;
          if (object === undefined) continue;
          for (const p of fields) {
            const raw = r.values[p.property.apiName];
            const value = raw === null || raw === undefined ? null : typed(raw as Json, p.property.dataType, COMPUTED_MAPPING, p.property.typeParams);
            object.values.set(p.property.identityId, value === null ? { value: null, state: 'empty' } : { value, state: 'only' });
            if (value !== null) found.set(p.property.identityId, (found.get(p.property.identityId) ?? 0) + 1);
          }
        }
      } catch (error) {
        if (isAppError(error) && error.code === 'model.ai_text_off') reason = 'ai_text_off';
        else reason ??= 'failed';
      }
    };
    for (let at = 0; at < batches.length; at += EXTRACT_CONCURRENCY) {
      await Promise.all(batches.slice(at, at + EXTRACT_CONCURRENCY).map(one));
      if (reason === 'ai_text_off') break;
    }
    if (reason === null && objects.length > EXTRACT_MAX) reason = 'too_many';
    for (const p of fields) {
      this.extractions.push({ apiName: p.property.apiName, displayName: p.property.displayName, read, found: found.get(p.property.identityId) ?? 0, unread: objects.length - read, reason });
    }
    const filters = node.filters.filter((f) => f.property.extracted !== undefined);
    if (filters.length === 0) return objects;
    return objects.filter((o) => filters.every((f) => {
      const decided = o.values.get(f.property.property.identityId) ?? { value: null, state: 'empty' as const };
      return !undecided(decided.state) && satisfies(decided.value, f.op, f.value, f.property.property.dataType);
    }));
  }
  /**
   * D392: properties computed by a code function, each function run once in the sandbox over every object: main(items),
   * each item { object: its inputs by API name, params: {} }, gives one value per item, typed by the property. As a CEL
   * function's, an object with an input disputed, unchecked or empty is not given and its value is unchecked; code that
   * fails, runs past its time or gives the wrong number of values leaves every value unchecked. Then the filters on them.
   */
  async codeValues(node: NodeProgram, objects: MergedObject[]): Promise<MergedObject[]> {
    const fields = [...node.access.properties.values()].filter((p) => p.sandboxed !== undefined && node.reads.has(p.property.identityId));
    if (fields.length === 0 || objects.length === 0) return objects;
    await Promise.all(fields.map(async (p) => {
      const inputs = p.computed!.inputs.map((id) => node.access.properties.get(id)!).filter((x) => x !== undefined);
      const given: { object: MergedObject; values: Record<string, Json> }[] = [];
      for (const o of objects) {
        const values: Record<string, Json> = {};
        let missing = false;
        for (const input of inputs) {
          const d = o.values.get(input.property.identityId);
          if (d === undefined || undecided(d.state) || d.value === null) { missing = true; break; }
          values[input.property.apiName] = d.value;
        }
        if (missing) o.values.set(p.property.identityId, { value: null, state: 'unchecked' });
        else given.push({ object: o, values });
      }
      if (given.length === 0) return;
      const out = await runSandboxed(p.sandboxed!.language, p.computed!.expression, given.map((g) => ({ object: g.values, params: {} })),
        { now: this.now.getTime(), limits: { timeMs: CODE_TIME_MS } });
      const results = out.ok && Array.isArray(out.value) && out.value.length === given.length ? out.value as unknown[] : undefined;
      given.forEach((g, n) => {
        const raw = results?.[n];
        if (results === undefined) { g.object.values.set(p.property.identityId, { value: null, state: 'unchecked' }); return; }
        const value = raw === null || raw === undefined ? null : typed(raw as Json, p.property.dataType, COMPUTED_MAPPING, p.property.typeParams);
        g.object.values.set(p.property.identityId, value === null ? { value: null, state: 'empty' } : { value, state: 'only' });
      });
    }));
    const filters = node.filters.filter((f) => f.property.sandboxed !== undefined);
    if (filters.length === 0) return objects;
    return objects.filter((o) => filters.every((f) => {
      const decided = o.values.get(f.property.property.identityId) ?? { value: null, state: 'empty' as const };
      return !undecided(decided.state) && satisfies(decided.value, f.op, f.value, f.property.property.dataType);
    }));
  }
  /** The evaluation time computed properties read (spec 21.11): one for the whole run. */
  readonly now = new Date();
  /**
   * Partial aggregate pushdown (27.7), or the Warehouse's aggregate (69.6): the groups as
   * computed there, the population, non-null counts by property, and (the Warehouse) disputed ones.
   */
  pushed: { groups: ResultGroup[]; rows: number; counts: Map<string, number>; disputed?: Map<string, number> } | undefined;
  readonly mayPushAggregate: boolean;
  readonly references: boolean;

  /** C.H.A.O.S (D441): the validation each inferred route this plan crosses stood on, by route. */
  readonly standings: ReadonlyMap<string, RouteStanding>;

  constructor(deps: ExecutorDeps, call: PlanCall, program: Program, signal: AbortSignal,
    options: { mayPushAggregate?: boolean; references?: boolean; standings?: ReadonlyMap<string, RouteStanding> } = {}) {
    this.deps = deps;
    this.call = call;
    this.program = program;
    this.signal = signal;
    this.mayPushAggregate = options.mayPushAggregate ?? true;
    this.references = options.references ?? false;
    this.standings = options.standings ?? new Map();
  }

  /**
   * C.H.A.O.S stage 9 (ENG-645): whether a copy of the records as of `watermark` stands on the proof of every found link
   * the plan crosses: each one's copy must be of a time from which it has stood unbroken (RouteStanding.coveredFrom).
   */
  copyCovered(watermark: string): boolean {
    return [...this.standings.values()].every((s) => s.coveredFrom === undefined || Date.parse(watermark) >= Date.parse(s.coveredFrom));
  }

  /**
   * The Warehouse computes a large aggregate (69.6), as of its watermark, which the answer
   * states. False, having used nothing, where it declines now or cannot be reached: the
   * sources are read instead.
   */
  async readWarehouseAggregate(): Promise<boolean> {
    const answer = this.program.warehouseAggregate!;
    // C.H.A.O.S stage 9 (ENG-645; CH-15 to 17): across a found link, the Warehouse's copy stands on the link's proof only
    // where it is of a time from which the link has stood unbroken; an older copy gives way to the sources.
    if (answer.hop !== undefined && !this.copyCovered(answer.watermark)) return false;
    let out: Awaited<ReturnType<typeof this.deps.services.call<typeof aggregateWarehouse>>>;
    try {
      out = await this.deps.services.call(aggregateWarehouse, {
        body: {
          objectTypeId: this.program.nodes[0]!.access.type.id, groupBy: answer.groupBy, measures: answer.measures, filters: answer.filters as never,
          limit: this.deps.bounds.maxResultRows, ...(answer.hop === undefined ? {} : { hop: answer.hop }),
        },
      }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
    } catch {
      return false;
    }
    if (out.outcome !== 'read') return false;
    this.population[0] = [];
    this.excludedByDispute += out.excludedByDispute;
    this.pushed = {
      groups: out.groups.map((g) => ({ ...g, key: g.key as Record<string, Json> })), rows: out.population,
      counts: new Map(Object.entries(out.values)), disputed: new Map(Object.entries(out.disputed)),
    };
    this.servedBy.set(0, { kind: 'warehouse', asOf: answer.watermark, reason: answer.reason });
    // Across a link (D116): the linked type's measures came from the Warehouse too, as of the same moment.
    if (answer.hop !== undefined) {
      this.servedBy.set(1, { kind: 'warehouse', asOf: answer.watermark, reason: answer.reason });
      this.population[1] = [];
    }
    return true;
  }

  /**
   * The source computes the aggregate per group; the engine combines its columns (spec 27.7):
   * a count or a sum as given, an average as the sum over the count of values, a minimum or
   * maximum as given. Values left out of a measure (null) are counted, as over merged objects.
   * False, having read nothing, when the source would not compute it natively after all.
   */
  async readAggregate(): Promise<boolean> {
    const pushdown = this.program.aggregatePushdown!;
    const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
    const keyNames = this.program.plan.aggregate!.groupBy.map((g) => this.program.nodes[0]!.access.properties.get(g.property)!.property.apiName);
    // Each system's groups, added by key: counts and sums add, minimum and maximum of the parts', averages from summed sums and counts.
    const buckets = new Map<string, { key: Record<string, Json>; objects: number; values: Map<string, { value: number | null; n: number }> }>();
    const counts = new Map<string, number>();
    const add = (id: string, n: number) => counts.set(id, (counts.get(id) ?? 0) + n);
    let rows = 0;
    for (const part of pushdown.parts) {
      const step = part.step;
      let out;
      try {
        out = await this.deps.services.call(readObject, {
          body: { connectionId: step.source.connectionId, reason: 'query', step: { object: step.source.sourceObject, filters: part.filters, aggregate: part.aggregate } },
        }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
      } catch (error) {
        const refusal = refusalOfRead(error, step.source.connectionId);
        if (refusal !== undefined) throw new Refused(refusal);
        throw error;
      }
      // A system that would not compute it after all: the sources are read instead.
      if (out.pushdown.native.aggregate === null) return false;
      if (out.pushdown.native.filters.length > 0) this.pushedFilter.add(step);
      this.readAt.set(step, new Date().toISOString());
      for (const row of out.rows) {
        const objects = num(row[GROUP_ROWS]) ?? 0;
        if (objects === 0) continue;
        rows += objects;
        const key: Record<string, Json> = {};
        for (const g of part.groupBy) {
          const value = (row[g.field] ?? null) as Json;
          key[g.property.property.apiName] = value;
          if (value !== null) add(g.property.property.identityId, objects);
        }
        const id = JSON.stringify(keyNames.map((n) => key[n] ?? null));
        const bucket = buckets.get(id) ?? { key, objects: 0, values: new Map() };
        bucket.objects += objects;
        for (const m of pushdown.measures) {
          if (m.property === null) continue;
          const n = num(row[m.countColumn!]) ?? 0;
          const value = num(row[m.column]);
          const was = bucket.values.get(m.as) ?? { value: null, n: 0 };
          const combined = value === null ? was.value : was.value === null ? value
            : m.fn === 'min' ? Math.min(was.value, value) : m.fn === 'max' ? Math.max(was.value, value) : was.value + value;
          bucket.values.set(m.as, { value: m.fn === 'count' ? (was.value ?? 0) + n : combined, n: was.n + n });
        }
        buckets.set(id, bucket);
      }
    }
    const groups: ResultGroup[] = [...buckets.values()].map((b) => {
      const measures: Record<string, number | null> = {};
      const excluded: Record<string, number> = {};
      for (const m of pushdown.measures) {
        if (m.property === null) {
          measures[m.as] = b.objects;
          excluded[m.as] = 0;
          continue;
        }
        const v = b.values.get(m.as) ?? { value: null, n: 0 };
        excluded[m.as] = b.objects - v.n;
        measures[m.as] = m.fn === 'count' ? v.n : v.n === 0 ? null : m.fn === 'avg' ? (v.value ?? 0) / v.n : v.value;
      }
      return { key: b.key, measures, objects: b.objects, excluded };
    });
    // Non-null values per measured property, across groups.
    for (const m of pushdown.measures) {
      if (m.property === null) continue;
      counts.set(m.property.property.identityId, groups.reduce((t, g) => t + g.objects - (g.excluded[m.as] ?? 0), 0));
    }
    this.population[0] = [];
    this.pushed = { groups, rows, counts };
    return true;
  }

  async readStep(step: SourceStep, extra: StepFilter | undefined): Promise<Row[]> {
    const filters = extra === undefined ? step.native : [...step.native, extra];
    try {
      const out = await this.deps.services.call(readObject, {
        body: { connectionId: step.source.connectionId, reason: 'query', step: { object: step.source.sourceObject, fields: step.fields, filters } },
      }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
      if (out.pushdown.native.filters.length > 0) this.pushedFilter.add(step);
      if (out.siloId !== null) this.siloOf.set(step, out.siloId);
      if (out.stats.typeMismatches > 0) reportDrift(this.deps, this.call, step.source.connectionId, 'type_mismatch');
      this.readAt.set(step, new Date().toISOString());
      this.bytes += Buffer.byteLength(JSON.stringify(out.rows));
      if (this.bytes > this.deps.bounds.localStepBytes) {
        throw new Refused({
          code: 'query.bound_local_bytes', reason: 'the rows this question needs exceed the engine\'s working bound; refused rather than answered in part',
          bound: { name: 'local_step_bytes', limit: this.deps.bounds.localStepBytes },
        });
      }
      return out.rows as Row[];
    } catch (error) {
      if (error instanceof Refused) throw error;
      const drift = driftOf(error);
      if (drift !== undefined) reportDrift(this.deps, this.call, step.source.connectionId, drift);
      const refusal = refusalOfRead(error, step.source.connectionId);
      if (refusal !== undefined) throw new Refused(refusal);
      throw error;
    }
  }

  /** A history question's changes (69.16), by root object id, oldest first. */
  readonly changes = new Map<string, { property: string; at: string; previous: Json | null; value: Json | null }[]>();

  /**
   * The changes in a history question's period to its properties of the root objects (69.16),
   * from the Warehouse. Refused, never answered in part, where the Warehouse declines.
   */
  async readHistory(roots: MergedObject[]): Promise<void> {
    const history = this.program.history!;
    const node = this.program.nodes[0]!;
    const out = await this.deps.services.call(readWarehouseHistory, {
      body: {
        objectTypeId: node.access.type.id, properties: history.properties, from: history.from, to: history.to,
        objectIds: roots.map((o) => o.id), limit: this.deps.bounds.maxResultRows,
      },
    }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
    if (out.outcome !== 'read') {
      throw new Refused(out.reason === 'bounded'
        ? { code: 'query.bound_merged_result', reason: `more than ${this.deps.bounds.maxResultRows} changes in the period; refused, never truncated`,
          bound: { name: 'merged_result', limit: this.deps.bounds.maxResultRows }, remedy: 'ask about a shorter period, or fewer objects' }
        : { code: 'query.history_unavailable', reason: HISTORY_DECLINED[out.reason], element: { kind: 'object_type', id: node.access.type.id, name: node.access.type.apiName } });
    }
    for (const c of out.changes) {
      const list = this.changes.get(c.objectId) ?? [];
      list.push({ property: c.property, at: c.at, previous: c.previous as Json | null, value: c.value as Json | null });
      this.changes.set(c.objectId, list);
    }
  }

  /** Nodes the Object Index or the Warehouse answered (69.6), with the instant the answer is as of, which it states. */
  readonly servedBy = new Map<number, { kind: 'index' | 'warehouse'; asOf: string; reason: string }>();

  /**
   * The Warehouse's read of an as-of node (69.6). No system holds the past, so a decline is
   * a refusal, never a live read. Each property as it stood at the instant; a value disputed
   * then is disputed in the answer.
   */
  async readAsOf(node: NodeProgram): Promise<MergedObject[]> {
    const answer = node.warehouse!;
    const out = await this.deps.services.call(readWarehouseAsOf, {
      body: { objectTypeId: node.access.type.id, properties: answer.properties, filters: answer.filters as never, asOf: answer.at, limit: this.deps.bounds.maxResultRows },
    }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
    if (out.outcome !== 'read') {
      throw new Refused(out.reason === 'bounded'
        ? { code: 'query.bound_merged_result', reason: `more than ${this.deps.bounds.maxResultRows} objects stood then; refused, never truncated`,
          bound: { name: 'merged_result', limit: this.deps.bounds.maxResultRows } }
        : { code: 'query.as_of_unavailable', reason: AS_OF_DECLINED[out.reason], element: { kind: 'object_type', id: node.access.type.id, name: node.access.type.apiName } });
    }
    this.servedBy.set(node.node, { kind: 'warehouse', asOf: out.asOf, reason: answer.reason });
    return out.rows.map((row) => ({
      id: row.objectId, typeId: node.access.type.id, records: [], unmatched: false,
      values: new Map(answer.properties.map((id) => {
        const apiName = node.access.properties.get(id)?.property.apiName ?? '';
        const v = row.values[apiName] ?? null;
        const state = row.disputed.includes(apiName) ? 'disputed' as const : v === null ? 'empty' as const : 'only' as const;
        return [id, { value: state === 'disputed' ? null : v as Json | null, state }];
      })),
    }));
  }

  /**
   * The Object Index's read of a node the planner gave it (69.6): undefined where the index
   * declines now (withheld, not refreshed, unreachable, or past the row bound), and the
   * sources are read instead. Entries are objects already merged and decided.
   */
  async readIndexed(node: NodeProgram): Promise<MergedObject[] | undefined> {
    const answer = node.index!;
    let out: Awaited<ReturnType<typeof this.deps.services.call<typeof readObjectIndex>>>;
    try {
      out = await this.deps.services.call(readObjectIndex, {
        body: { objectTypeId: node.access.type.id, properties: answer.properties, filters: answer.filters as never, limit: this.deps.bounds.maxRowsPerSourceStep },
      }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
    } catch {
      return undefined;
    }
    if (out.outcome !== 'read' || !out.exact) return undefined;
    this.servedBy.set(node.node, { kind: 'index', asOf: out.refreshedAt, reason: answer.reason });
    // Left out on a disputed filter value, as the engine counts them.
    this.excludedByDispute += out.excludedByDispute;
    return out.rows.map((row) => ({
      id: row.objectId, typeId: node.access.type.id, records: [], unmatched: false,
      values: new Map(answer.properties.map((id) => {
        const apiName = node.access.properties.get(id)?.property.apiName ?? '';
        const v = row.values[apiName] ?? null;
        const state = row.states[apiName] ?? (v === null ? 'empty' as const : 'only' as const);
        return [id, { value: state === 'disputed' ? null : v as Json | null, state }];
      })),
    }));
  }

  /** Nodes whose set a split plan took from the Object Index (69.6), as of its refresh; their values are read live. */
  readonly narrowedBy = new Map<number, { kind: 'index'; asOf: string; reason: string }>();

  /**
   * A split plan (69.6): the Object Index's keys for the objects meeting the filters, then the
   * system read live by key, the filters applied again to the live values. Undefined where the
   * index declines now or holds more keys than one read may take: the system is read whole.
   */
  async readSplit(node: NodeProgram): Promise<MergedObject[] | undefined> {
    const split = node.split!;
    let out: Awaited<ReturnType<typeof this.deps.services.call<typeof readObjectIndex>>>;
    try {
      out = await this.deps.services.call(readObjectIndex, {
        body: { objectTypeId: node.access.type.id, properties: [split.identifier], filters: split.filters as never, limit: this.program.bounds.keysPerHop },
      }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
    } catch {
      return undefined;
    }
    if (out.outcome !== 'read' || !out.exact) return undefined;
    const apiName = node.access.properties.get(split.identifier)!.property.apiName;
    const keys = [...new Set(out.rows.map((r) => r.values[apiName]).filter((v): v is string | number | boolean => v !== null && v !== undefined && typeof v !== 'object'))];
    this.narrowedBy.set(node.node, { kind: 'index', asOf: out.refreshedAt, reason: split.reason });
    if (keys.length === 0) return [];
    return this.readNode(node, { source: node.sources[0]!.source, reads: [{ field: split.field, keys }] });
  }

  /** Reads a node's systems (restricted to keys on one of them, for a hop), merges and filters. */
  async readNode(node: NodeProgram, keyed?: Keyed): Promise<MergedObject[]> {
    if (node.warehouse !== undefined) {
      const past = await this.readAsOf(node);
      computeProperties(node, past, new Date(node.warehouse.at));
      return past;
    }
    if (node.split !== undefined && keyed === undefined) {
      const narrowed = await this.readSplit(node);
      if (narrowed !== undefined) return narrowed;
    }
    if (node.index !== undefined && keyed === undefined) {
      const served = await this.readIndexed(node);
      if (served !== undefined) {
        computeProperties(node, served, this.now);
        return served;
      }
    }
    const reads = await Promise.all(node.sources.map(async (step) => {
      if (keyed === undefined || keyed.source !== step.source || node.mode === 'merged') {
        return { source: step.source, rows: await this.readStep(step, undefined) };
      }
      const rows: Row[] = [];
      const seen = new Set<string>();
      for (const read of keyed.reads) {
        for (let i = 0; i < read.keys.length; i += IN_CHUNK) {
          const chunk = read.keys.slice(i, i + IN_CHUNK) as (string | number | boolean)[];
          for (const row of await this.readStep(step, { field: read.field, op: 'in', value: chunk } as StepFilter)) {
            // Read by more than one field (a group keyed elsewhere), a record is kept once (ENG-641).
            if (keyed.reads.length > 1) {
              const id = JSON.stringify(row[step.source.identifierFieldPath] ?? null);
              if (seen.has(id)) continue;
              seen.add(id);
            }
            if (keyed.accept === undefined || keyed.accept(row)) rows.push(row);
          }
        }
      }
      return { source: step.source, rows };
    }));
    const objects = node.access.type.resolutionClass === 'resolvable'
      ? await this.resolve(node, reads)
      : mergeSingleSource(this.call.request.organisationId!, node, reads);
    computeProperties(node, objects, this.now);
    // D427: the root's words, each somewhere in its text as decided (any case).
    const text = node.text;
    const found = text === undefined ? objects : objects.filter((object) => text.words.every((w) => text.properties.some((id) => {
      const v = object.values.get(id)?.value;
      return typeof v === 'string' && v.toLowerCase().includes(w);
    })));
    // ENG-837: only the objects whose systems hold one of these properties differently.
    const disagree = node.disagree ?? [];
    const differing = disagree.length === 0 ? found : found.filter((object) => disagree.some((id) => object.values.get(id)?.state === 'disputed'));
    // ENG-849: of those its conditions keep, the objects that repeat one another.
    const kept = node.filters.length === 0 ? differing : this.filtered(node, differing);
    return node.repeated === undefined ? kept : repeating(kept, node.repeated);
  }

  /** The objects a node's own filters keep, decided as each system's records merged hold them. */
  filtered(node: NodeProgram, objects: MergedObject[]): MergedObject[] {
    return objects.filter((object) => {
      for (const f of node.filters) {
        // A filter on a property computed over links waits for the linked objects (computeLinked); one on a value read from the
        // text, for the AI to read it (D381, extractValues).
        if (f.property.computed?.links !== undefined || f.property.extracted !== undefined || f.property.sandboxed !== undefined) continue;
        const decided = object.values.get(f.property.property.identityId) ?? { value: null, state: 'empty' as const };
        if (decided.state === 'disputed') {
          this.excludedByDispute += 1;
          return false;
        }
        if (!satisfies(decided.value, f.op, f.value, f.property.property.dataType)) return false;
      }
      return true;
    });
  }

  /** A resolvable node's rows through the entity graph; refused, never guessed, when it cannot answer. */
  async resolve(node: NodeProgram, reads: { source: ContributingObjectView; rows: Row[] }[]): Promise<MergedObject[]> {
    const type = node.access.type;
    try {
      return await mergeResolvable(
        (body) => this.deps.services.call(resolveRecords, { body }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs }),
        this.call.request.organisationId!, this.program.manifest.version.id, node, reads);
    } catch (error) {
      if (error instanceof ResolveBound) {
        throw new Refused({
          code: 'query.bound_resolution_rows', reason: `too many records of ${type.apiName} share one key to be matched in one pass; refused rather than answered in part`,
          element: { kind: 'object_type', id: type.id, name: type.apiName },
          bound: { name: 'resolution_rows', limit: MAX_RESOLVE_ROWS, observed: error.rows }, remedy: 'narrow the question with a filter or a period',
        });
      }
      if (isAppError(error) && ['unavailable', 'upstream', 'timeout', 'rate_limited', 'unauthenticated'].includes(error.category)) {
        throw new Refused({
          code: 'query.resolution_unavailable',
          reason: `records of ${type.apiName} from several systems cannot be matched just now, so no answer is given as if they were`,
          element: { kind: 'object_type', id: type.id, name: type.apiName }, remedy: 'try again shortly',
        });
      }
      throw error;
    }
  }

  /** The raw key values an object holds in one field of one system's records. */
  keysOf(object: MergedObject, source: ContributingObjectView, field: string): Json[] {
    const out: Json[] = [];
    for (const r of object.records) {
      if (r.source.connectionId !== source.connectionId || r.source.sourceObject !== source.sourceObject) continue;
      const v = r.row[field];
      if (v !== null && v !== undefined) out.push(v);
    }
    return out;
  }

  /**
   * A record's key for one side of a hop, as the referenced side writes it (C.H.A.O.S): one field's value; a tuple for a
   * key of several fields (ENG-641); on the side holding the key, converted where it is written differently (CH-78), or
   * read from another field where the record is in a group the map learned keys it there (ENG-641). Undefined: no key.
   */
  keyOfRow(row: Row, hop: HopProgram, side: 'from' | 'to'): Json | undefined {
    const field = side === 'from' ? hop.fromField : hop.toField;
    const extra = side === 'from' ? hop.extraKeys?.from : hop.extraKeys?.to;
    if (extra !== undefined && extra.length > 0) return tupleKey([field, ...extra].map((f) => row[f])) ?? undefined;
    if (hop.keySide === side) {
      for (const c of hop.keyConditions ?? []) {
        if (!c.values.includes(String(row[c.whenField] ?? ''))) continue;
        const v = row[c.field];
        if (v === null || v === undefined) return undefined;
        return c.transform === undefined ? v : toTarget(c.transform, String(v)) ?? undefined;
      }
    }
    const v = row[field];
    if (v === null || v === undefined) return undefined;
    const t = hop.keyTransform;
    return t === undefined || t.holder !== side ? v : toTarget(t.transform, String(v)) ?? undefined;
  }

  /** The keys an object holds for one side of a hop, as the referenced side writes them. */
  hopKeys(object: MergedObject, hop: HopProgram, side: 'from' | 'to'): Json[] {
    const source = side === 'from' ? hop.fromSource : hop.toSource;
    const out: Json[] = [];
    for (const r of object.records) {
      if (r.source.connectionId !== source.connectionId || r.source.sourceObject !== source.sourceObject) continue;
      const k = this.keyOfRow(r.row, hop, side);
      if (k !== undefined) out.push(k);
    }
    return out;
  }

  /**
   * A side of a hop read by keys as the other side names them (C.H.A.O.S): converted back where the key is written
   * differently (CH-78); for a key of several fields, by its first field and kept only where the whole key matches; for
   * a group the map learned keys elsewhere, its own field read for its records (ENG-641). Only records whose key is one
   * asked for are kept, so nothing read past them joins the answer.
   */
  readAcross(node: NodeProgram, hop: HopProgram, side: 'from' | 'to', keys: Json[]): Promise<MergedObject[]> {
    const source = side === 'from' ? hop.fromSource : hop.toSource;
    const field = side === 'from' ? hop.fromField : hop.toField;
    const wanted = new Set(keys.map(String));
    const accept = (row: Row) => {
      const k = this.keyOfRow(row, hop, side);
      return k !== undefined && wanted.has(String(k));
    };
    const back = (t: KeyTransform | undefined) => (t === undefined ? keys : [...new Set(keys.flatMap((k) => toHolder(t, String(k)) ?? []))]);
    const extra = side === 'from' ? hop.extraKeys?.from : hop.extraKeys?.to;
    if (extra !== undefined && extra.length > 0) {
      const firsts = [...new Set(keys.map((k) => (JSON.parse(String(k)) as string[])[0]!))];
      return this.readNode(node, { source, reads: [{ field, keys: firsts }], accept });
    }
    const holds = hop.keySide === side;
    const t = holds && hop.keyTransform !== undefined ? hop.keyTransform.transform : undefined;
    const conditions = holds ? hop.keyConditions ?? [] : [];
    return this.readNode(node, {
      source, accept,
      reads: [{ field, keys: back(t) }, ...conditions.map((c) => ({ field: c.field, keys: back(c.transform) }))],
    });
  }

  boundKeys(keys: Json[], hop: number): Json[] {
    const distinct = [...new Map(keys.map((k) => [String(k), k])).values()];
    const limit = this.program.bounds.keysPerHop;
    if (distinct.length > limit) {
      throw new Refused({
        code: 'query.bound_keys_per_hop', reason: `following ${this.program.hops[hop]!.link.apiName} needs ${distinct.length} keys, over the bound of ${limit}; refused rather than split without end`,
        element: { kind: 'link_type', id: this.program.hops[hop]!.link.id, name: this.program.hops[hop]!.link.apiName },
        bound: { name: 'keys_per_hop', limit, observed: distinct.length }, remedy: 'narrow the question so fewer objects are followed',
      });
    }
    return distinct;
  }

  pair(hopIndex: number, fromObjects: MergedObject[], toObjects: MergedObject[]): void | Promise<void> {
    const hop = this.program.hops[hopIndex]!;
    // Stage 6 (ENG-642): a key held once per period is joined at each record's own date.
    if (hop.asOf !== undefined) return this.pairAt(hopIndex, fromObjects, toObjects);
    // D424: conditions on the link's own properties, read from the record holding the key (one side or the other).
    const conditioned = (hop.linkWhere ?? []).length > 0;
    const fromHolds = holdsKey(hop, hop.fromSource);
    const byKey = new Map<string, MergedObject[]>();
    for (const o of toObjects) {
      for (const k of this.hopKeys(o, hop, 'to')) {
        const list = byKey.get(String(k)) ?? [];
        if (!list.includes(o)) list.push(o);
        byKey.set(String(k), list);
      }
    }
    for (const o of fromObjects) {
      const linked: MergedObject[] = [];
      if (conditioned && fromHolds && !linkHolds(hop, linkValuesOn(hop, o))) {
        // The record holding the key does not meet the conditions: nothing is linked from it.
      } else {
        for (const k of this.hopKeys(o, hop, 'from')) {
          for (const t of byKey.get(String(k)) ?? []) {
            if (linked.includes(t)) continue;
            if (conditioned && !fromHolds && !linkHolds(hop, linkValuesOn(hop, t))) continue;
            linked.push(t);
          }
        }
      }
      const mine = this.links.get(o.id) ?? new Map<number, MergedObject[]>();
      mine.set(hopIndex, linked);
      this.links.set(o.id, mine);
    }
  }

  /**
   * Stage 6 (ENG-642; v1.2 item 2): a key the referenced side holds once per period, joined at each holding record's own
   * date (utils/effective.util.ts): to the one record in effect then, never the latest by default. A record whose date
   * no period holds (before the first, or between two), or that has no date, joins nothing and is counted, so the answer
   * says its state then is unknown.
   */
  async pairAt(hopIndex: number, fromObjects: MergedObject[], toObjects: MergedObject[]): Promise<void> {
    const hop = this.program.hops[hopIndex]!;
    const asOf = hop.asOf!;
    const holderSide = asOf.holder;
    const targetSide = holderSide === 'from' ? 'to' : 'from';
    const holders = holderSide === 'from' ? fromObjects : toObjects;
    const targets = holderSide === 'from' ? toObjects : fromObjects;
    const targetSource = targetSide === 'from' ? hop.fromSource : hop.toSource;
    const holderSource = holderSide === 'from' ? hop.fromSource : hop.toSource;
    const targetField = targetSide === 'from' ? hop.fromField : hop.toField;
    const keyOf = (row: Record<string, unknown>, side: 'from' | 'to') => {
      const k = this.keyOfRow(row as Row, hop, side);
      return k === undefined ? null : String(k);
    };
    // The records the question kept, by key and start: a period in effect joins to one of these, or to none.
    const kept = new Map<string, MergedObject>();
    for (const t of targets) {
      for (const r of t.records) {
        if (r.source.connectionId !== targetSource.connectionId || r.source.sourceObject !== targetSource.sourceObject) continue;
        const k = keyOf(r.row, targetSide);
        const start = instantOf(r.row[asOf.from]);
        if (k !== null && start !== null) kept.set(`${k}\u0000${start}`, t);
      }
    }
    // Every period of each key named, read whole from its system: a question that kept some of them (or periods that
    // end where the next begins) must not make a date in another period look unknown, or a period run on past its end.
    const keys = [...new Set(holders.flatMap((h) => h.records.filter((r) => r.source.connectionId === holderSource.connectionId
      && r.source.sourceObject === holderSource.sourceObject).map((r) => keyOf(r.row, holderSide)).filter((k): k is string => k !== null)))];
    const all: Record<string, unknown>[] = [];
    for (let i = 0; i < keys.length; i += IN_CHUNK) {
      let out;
      try {
        out = await this.deps.services.call(readObject, {
          body: {
            connectionId: targetSource.connectionId, reason: 'query',
            step: { object: targetSource.sourceObject, fields: [targetField, asOf.from, ...(asOf.to === undefined ? [] : [asOf.to])], filters: [{ field: targetField, op: 'in', value: keys.slice(i, i + IN_CHUNK) } as StepFilter] },
          },
        }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
      } catch (error) {
        const refusal = refusalOfRead(error, targetSource.connectionId);
        if (refusal !== undefined) throw new Refused(refusal);
        throw error;
      }
      this.bytes += Buffer.byteLength(JSON.stringify(out.rows));
      all.push(...(out.rows as Record<string, unknown>[]));
    }
    const periods = periodsOf(all, (row) => (row[targetField] === null || row[targetField] === undefined ? null : String(row[targetField])), asOf.from, asOf.to);
    const pairs = new Map<string, MergedObject[]>();
    const add = (a: MergedObject, b: MergedObject) => {
      const list = pairs.get(a.id) ?? [];
      if (!list.includes(b)) list.push(b);
      pairs.set(a.id, list);
    };
    let unknown = 0;
    for (const h of holders) {
      for (const r of h.records) {
        if (r.source.connectionId !== holderSource.connectionId || r.source.sourceObject !== holderSource.sourceObject) continue;
        const k = this.keyOfRow(r.row, hop, holderSide);
        const held = k === undefined ? undefined : periods.get(String(k));
        if (held === undefined) continue;
        const at = instantOf(r.row[asOf.holderTime]);
        const found = at === null ? [] : inEffect(held, at);
        if (found.length === 0) unknown += 1;
        for (const p of found) {
          // In effect then, and one the question kept.
          const t = kept.get(`${String(k)}\u0000${p.from}`);
          if (t === undefined) continue;
          if (holderSide === 'from') add(h, t);
          else add(t, h);
        }
      }
    }
    this.unknownAt.set(hopIndex, (this.unknownAt.get(hopIndex) ?? 0) + unknown);
    for (const o of fromObjects) {
      const mine = this.links.get(o.id) ?? new Map<number, MergedObject[]>();
      mine.set(hopIndex, pairs.get(o.id) ?? []);
      this.links.set(o.id, mine);
    }
  }

  /**
   * Stage 6: into records that keep no history but say when they last changed, how many of the pairs just made reached a
   * record changed after the date of the one naming it: shown as it is now, its state then unknown, and said so.
   */
  countChanged(hopIndex: number, fromObjects: MergedObject[]): void {
    const hop = this.program.hops[hopIndex]!;
    const recorded = hop.recorded;
    if (recorded === undefined) return;
    const holderSource = recorded.holder === 'from' ? hop.fromSource : hop.toSource;
    const targetSource = recorded.holder === 'from' ? hop.toSource : hop.fromSource;
    const latest = (o: MergedObject, source: ContributingObjectView, field: string) => {
      let out: number | null = null;
      for (const r of o.records) {
        if (r.source.connectionId !== source.connectionId || r.source.sourceObject !== source.sourceObject) continue;
        const t = instantOf(r.row[field]);
        if (t !== null && (out === null || t > out)) out = t;
      }
      return out;
    };
    const count = this.changedAfter.get(hopIndex) ?? { changed: 0, of: 0 };
    for (const o of fromObjects) {
      for (const t of this.links.get(o.id)?.get(hopIndex) ?? []) {
        const [holder, target] = recorded.holder === 'from' ? [o, t] : [t, o];
        const when = latest(holder, holderSource, recorded.holderTime);
        const changed = latest(target, targetSource, recorded.changed);
        if (when === null || changed === null) continue;
        count.of += 1;
        if (changed > when) count.changed += 1;
      }
    }
    this.changedAfter.set(hopIndex, count);
  }

  /**
   * A junction's pairs (from key, to key) for these from keys, read in bounded chunks; with the link's own properties
   * (D424), each pair's values, and only the pairs whose junction record meets the hop's conditions on them.
   */
  async readJunction(hop: Program['hops'][number], keys: Json[]): Promise<JunctionPair[]> {
    const junction = hop.junction!;
    const extra = [...new Set((hop.linkProperties ?? []).map((lp) => lp.field))].filter((f) => f !== junction.fromField && f !== junction.toField);
    const step = { source: hop.toSource } as SourceStep;
    const pairs: JunctionPair[] = [];
    for (let i = 0; i < keys.length; i += IN_CHUNK) {
      const chunk = keys.slice(i, i + IN_CHUNK) as (string | number | boolean)[];
      let out;
      try {
        out = await this.deps.services.call(readObject, {
          body: {
            connectionId: hop.route.connectionId, reason: 'query',
            step: { object: junction.object, fields: [junction.fromField, junction.toField, ...extra], filters: [{ field: junction.fromField, op: 'in', value: chunk } as StepFilter] },
          },
        }, { ...callOptions(this.call), signal: this.signal, timeoutMs: this.program.bounds.wallTimeMs });
      } catch (error) {
        const refusal = refusalOfRead(error, step.source.connectionId);
        if (refusal !== undefined) throw new Refused(refusal);
        throw error;
      }
      this.bytes += Buffer.byteLength(JSON.stringify(out.rows));
      for (const row of out.rows) {
        const [f, t] = [row[junction.fromField], row[junction.toField]];
        if (f === null || f === undefined || t === null || t === undefined) continue;
        if ((hop.linkProperties ?? []).length === 0) {
          pairs.push([f as Json, t as Json]);
          continue;
        }
        const values = linkValuesOf(hop, row as Row);
        if (linkHolds(hop, values)) pairs.push([f as Json, t as Json, values]);
      }
    }
    return pairs;
  }

  /** Pairs objects across a junction: each from object to the to objects its keys' pairs name. */
  pairThrough(hopIndex: number, fromObjects: MergedObject[], toObjects: MergedObject[], pairs: readonly JunctionPair[]): void {
    const hop = this.program.hops[hopIndex]!;
    const byKey = new Map<string, MergedObject[]>();
    for (const o of toObjects) {
      for (const k of this.keysOf(o, hop.toSource, hop.toField)) {
        const list = byKey.get(String(k)) ?? [];
        if (!list.includes(o)) list.push(o);
        byKey.set(String(k), list);
      }
    }
    const targets = new Map<string, string[]>();
    for (const [f, t] of pairs) targets.set(String(f), [...(targets.get(String(f)) ?? []), String(t)]);
    for (const o of fromObjects) {
      const linked: MergedObject[] = [];
      for (const k of this.keysOf(o, hop.fromSource, hop.fromField)) {
        for (const t of targets.get(String(k)) ?? []) for (const x of byKey.get(t) ?? []) if (!linked.includes(x)) linked.push(x);
      }
      const mine = this.links.get(o.id) ?? new Map<number, MergedObject[]>();
      mine.set(hopIndex, linked);
      this.links.set(o.id, mine);
    }
  }

  /**
   * Properties computed over links (21.11), once the hidden hops have read the linked objects:
   * the expression gets the object's own inputs and, for each link, the linked objects' declared
   * properties. An input disputed, unchecked or empty, on the object or a linked one, leaves no
   * value (unchecked). Then the node's filters on them apply.
   */
  computeLinked(node: NodeProgram, objects: MergedObject[]): MergedObject[] {
    const computed = [...node.access.properties.values()].filter((p) => p.computed?.links !== undefined && node.reads.has(p.property.identityId));
    for (const p of computed) {
      const spec = p.computed!;
      let program = computeCache.get(spec.functionVersionId);
      if (program === undefined) {
        program = compileCel(spec.expression, { object: 'map', links: 'map', params: 'map', now: 'timestamp' });
        computeCache.set(spec.functionVersionId, program);
      }
      const inputs = spec.inputs.map((id) => node.access.properties.get(id)!);
      for (const o of objects) {
        const object: Record<string, Json> = {};
        const links: Record<string, Json> = {};
        let missing = false;
        for (const input of inputs) {
          const d = o.values.get(input.property.identityId);
          if (d === undefined || undecided(d.state) || d.value === null) { missing = true; break; }
          object[input.property.apiName] = d.value;
        }
        for (const l of spec.links!) {
          if (missing) break;
          const linked = this.links.get(o.id)?.get(node.linkedHops?.get(l.linkTypeId) ?? -1) ?? [];
          links[l.apiName] = linked.map((x) => {
            const values: Record<string, Json> = {};
            for (const lp of l.properties) {
              const d = x.values.get(lp.identityId);
              if (d === undefined || undecided(d.state) || d.value === null) { missing = true; break; }
              values[lp.apiName] = d.value;
            }
            return values;
          });
        }
        if (missing) { o.values.set(p.property.identityId, { value: null, state: 'unchecked' }); continue; }
        try {
          const out = program.evaluate({ object, links, params: {}, now: this.now }, { steps: spec.costLimit, timeMs: COMPUTE_TIME_MS });
          const raw = out instanceof Date ? out.toISOString() : out;
          const value = raw === null || raw === undefined ? null : typed(raw, p.property.dataType, COMPUTED_MAPPING, p.property.typeParams);
          o.values.set(p.property.identityId, value === null ? { value: null, state: 'empty' } : { value, state: 'only' });
        } catch {
          o.values.set(p.property.identityId, { value: null, state: 'unchecked' });
        }
      }
    }
    const deferred = node.filters.filter((f) => f.property.computed?.links !== undefined);
    if (deferred.length === 0) return objects;
    return objects.filter((object) => {
      for (const f of deferred) {
        const decided = object.values.get(f.property.property.identityId) ?? { value: null, state: 'empty' as const };
        if (decided.state === 'disputed') { this.excludedByDispute += 1; return false; }
        if (!satisfies(decided.value, f.op, f.value, f.property.property.dataType)) return false;
      }
      return true;
    });
  }

  /** The hidden hops from a node, followed for these objects (the object view's one object), then its linked computations. */
  async readHidden(node: NodeProgram, objects: MergedObject[]): Promise<MergedObject[]> {
    for (const hop of this.program.hops.filter((h) => h.hidden && h.from === node.node)) {
      const keys = this.boundKeys(objects.flatMap((o) => this.hopKeys(o, hop, 'from')), hop.index);
      const target = this.program.nodes[hop.to]!;
      if (hop.junction !== undefined) {
        const pairs = keys.length === 0 ? [] : await this.readJunction(hop, keys);
        const toKeys = this.boundKeys(pairs.map(([, t]) => t), hop.index);
        const to = toKeys.length === 0 && target.mode === 'single_source' ? [] : await this.readNode(target, { source: hop.toSource, reads: [{ field: hop.toField, keys: toKeys }] });
        this.pairThrough(hop.index, objects, to, pairs);
      } else {
        const to = keys.length === 0 && target.mode === 'single_source' ? [] : await this.readAcross(target, hop, 'to', keys);
        await this.pair(hop.index, objects, to);
        this.countChanged(hop.index, objects);
      }
    }
    return this.computeLinked(node, objects);
  }

  async execute(): Promise<void> {
    if (this.program.warehouseAggregate !== undefined && this.mayPushAggregate && await this.readWarehouseAggregate()) return;
    if (this.program.aggregatePushdown !== undefined && this.mayPushAggregate && await this.readAggregate()) return;
    const { hops } = this.program;
    // The planner's way first; where it carries more keys than a hop may, the other ways in turn (D412): the root
    // leading, then each filtered node leading, the deepest first. The same answer every way, each read afresh; where
    // none fits, the planner's way's refusal stands.
    const planned = new Set(hops.filter((h) => h.leads === 'to').map((h) => h.index));
    const ways: ReadonlySet<number>[] = [planned];
    for (const way of [new Set<number>(), ...(this.program.leadPaths ?? []).map((p) => new Set(p))]) {
      if (!ways.some((w) => w.size === way.size && [...w].every((i) => way.has(i)))) ways.push(way);
    }
    let first: unknown;
    for (const way of ways) {
      try {
        await this.traverse(way);
        first = undefined;
        break;
      } catch (error) {
        if (!(error instanceof Refused) || error.refusal.code !== 'query.bound_keys_per_hop') throw error;
        first ??= error;
        this.population.length = 0;
        this.links.clear();
        this.excludedByDispute = 0;
      }
    }
    if (first !== undefined) throw first;
    await this.afterTraversal();
  }

  /**
   * The nodes read and paired: the leading hops, from the deepest filtered node back to the root, each reading the
   * side before it by identity on the keys the side after names (spec 26.11; D412 along a chain); then every other hop
   * forward from what is read. With none leading, the root first.
   */
  async traverse(leadingIndexes: ReadonlySet<number>): Promise<void> {
    const { nodes, hops } = this.program;
    const leading = hops.filter((h) => leadingIndexes.has(h.index)).sort((a, b) => b.index - a.index);
    if (leading.length > 0) {
      this.population[leading[0]!.to] = await this.readNode(nodes[leading[0]!.to]!);
      for (const hop of leading) {
        const to = this.population[hop.to]!;
        const keys = this.boundKeys(to.flatMap((o) => this.hopKeys(o, hop, 'to')), hop.index);
        const from = keys.length === 0 ? [] : await this.readAcross(nodes[hop.from]!, hop, 'from', keys);
        this.population[hop.from] = from;
        await this.pair(hop.index, from, to);
        this.countChanged(hop.index, from);
      }
    } else {
      this.population[0] = await this.readNode(nodes[0]!);
      if (this.program.history !== undefined) await this.readHistory(this.population[0]);
    }
    // The other hops, forward from what is read.
    for (const hop of hops) {
      if (leadingIndexes.has(hop.index)) continue;
      const from = this.population[hop.from]!;
      const keys = this.boundKeys(from.flatMap((o) => this.hopKeys(o, hop, 'from')), hop.index);
      const target = nodes[hop.to]!;
      if (hop.junction !== undefined) {
        // Through the junction (21.8): its pairs for the from side's keys, then the to side by the keys they name.
        const pairs = keys.length === 0 ? [] : await this.readJunction(hop, keys);
        const toKeys = this.boundKeys(pairs.map(([, t]) => t), hop.index);
        const to = toKeys.length === 0 && target.mode === 'single_source' ? []
          : await this.readNode(target, { source: hop.toSource, reads: [{ field: hop.toField, keys: toKeys }] });
        this.population[hop.to] = to;
        this.pairThrough(hop.index, from, to, pairs);
        continue;
      }
      const to = keys.length === 0 && target.mode === 'single_source' ? []
        : await this.readAcross(target, hop, 'to', keys);
      this.population[hop.to] = to;
      await this.pair(hop.index, from, to);
      this.countChanged(hop.index, from);
    }
  }

  /** After the nodes are read and paired: computed values, values from text, narrowing and counting once. */
  async afterTraversal(): Promise<void> {
    const { nodes, hops } = this.program;
    // Properties computed over links, now their linked objects are read (21.11), and the filters on them.
    for (const n of nodes) {
      if (!n.hidden && this.population[n.node] !== undefined) this.population[n.node] = this.computeLinked(n, this.population[n.node]!);
    }
    // D392: properties computed by code, every node's objects at once, and the filters on them.
    for (const n of nodes) {
      if (!n.hidden && this.population[n.node] !== undefined) this.population[n.node] = await this.codeValues(n, this.population[n.node]!);
    }
    // D381: values the root's text holds, read by Silo's AI, and the filters on them.
    if (this.population[0] !== undefined && [...nodes[0]!.access.properties.values()].some((p) => p.extracted !== undefined && nodes[0]!.reads.has(p.property.identityId))) {
      this.population[0] = await this.extractValues(nodes[0]!, this.population[0]);
    }
    // A filtered linked node narrows its parent to the objects that reach it, deepest first.
    // ENG-783: an excluded node narrows its parent the other way: to the objects that reach none of it.
    const narrows = nodes.map((n) => n.restricted);
    for (const hop of [...hops].sort((a, b) => b.index - a.index)) {
      if (narrows[hop.to]) narrows[hop.from] = true;
    }
    // ENG-823: the root's alternatives narrow it together: it keeps the objects reaching any node of a group.
    const alternatives = new Map<number, Set<string>>();
    for (const hop of [...hops].sort((a, b) => b.index - a.index)) {
      const alive = new Set(this.population[hop.to]!.map((o) => o.id));
      const excluded = nodes[hop.to]?.excluded === true;
      const group = hop.from === 0 ? nodes[hop.to]?.anyOf : undefined;
      if (group !== undefined) {
        const reached = alternatives.get(group) ?? new Set<string>();
        alternatives.set(group, reached);
        for (const o of this.population[0]!) {
          const mine = this.links.get(o.id);
          const linked = (mine?.get(hop.index) ?? []).filter((t) => alive.has(t.id));
          // ENG-847: an alternative of "none of these" is met by a record reaching none of them.
          mine?.set(hop.index, excluded ? [] : linked);
          if (excluded ? linked.length === 0 : linked.length > 0) reached.add(o.id);
        }
        continue;
      }
      this.population[hop.from] = this.population[hop.from]!.filter((o) => {
        const mine = this.links.get(o.id);
        const linked = (mine?.get(hop.index) ?? []).filter((t) => alive.has(t.id));
        mine?.set(hop.index, excluded ? [] : linked);
        return excluded ? linked.length === 0 : !narrows[hop.to] || linked.length > 0;
      });
    }
    for (const reached of alternatives.values()) this.population[0] = this.population[0]!.filter((o) => reached.has(o.id));
    // One thing recorded more than once counted once: of the root's objects naming the same thing, the first (by
    // identifier, so every reading keeps the same one); one that names nothing stays.
    if (this.program.plan.distinct.length > 0 && this.population[0] !== undefined) {
      const keys = this.program.plan.distinct.map((id) => nodes[0]!.access.properties.get(id)!);
      const seen = new Set<string>();
      const kept: MergedObject[] = [];
      for (const o of [...this.population[0]].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
        const values = keys.map((p) => show(o, p).value);
        if (values.every((v) => v === null || v === undefined || v === '')) { kept.push(o); continue; }
        const key = JSON.stringify(values.map((v) => (typeof v === 'string' ? v.trim().toLowerCase() : v)));
        if (seen.has(key)) { this.repeated += 1; continue; }
        seen.add(key);
        kept.push(o);
      }
      this.population[0] = kept;
    }
  }

  /** The hops below a node, for building nested objects: a hidden hop is never shown. */
  childHops(node: number) {
    return this.program.hops.filter((h) => h.from === node && !h.hidden);
  }

  shownProperties(node: number): PropertyAccess[] {
    const access = this.program.nodes[node]!.access;
    const chosen = this.program.plan.select.filter((s) => s.node === node).map((s) => access.properties.get(s.property)!);
    const title = access.properties.get(access.type.titlePropertyIdentityId);
    if (chosen.length > 0) {
      // D401: an amount of money is shown with the property holding its currency.
      const currencies = chosen.flatMap((p) => {
        const from = moneyOf(p.property.typeParams as Record<string, unknown>)?.property;
        const q = from === undefined ? undefined : [...access.properties.values()].find((x) => x.property.apiName === from);
        return q === undefined || chosen.some((c) => c.property.identityId === q.property.identityId) ? [] : [q];
      });
      const shown = [...chosen, ...new Map(currencies.map((q) => [q.property.identityId, q])).values()];
      // A list of the root's objects always says which objects they are: its title first, where the reader may see it and it
      // was not chosen (the UI walkthrough: a saved set of north suppliers read as "north, north, north, north", no names).
      // ENG-850: and its key beside it, where that is not the title ("AF-003", where the title is the finding's sentence).
      if (node !== 0) return shown;
      const keyId = access.type.primaryKeyPropertyIdentityId;
      const key = keyId === null || keyId === access.type.titlePropertyIdentityId ? undefined : access.properties.get(keyId);
      const naming = [title, key].filter((p): p is PropertyAccess => p !== undefined && !shown.some((s) => s.property.identityId === p.property.identityId));
      return [...naming, ...shown];
    }
    return title === undefined ? [] : [title];
  }

  objectView(object: MergedObject, node: number): ResultObject {
    const values: Record<string, Json> = {};
    const states: Record<string, ResultObject['states'][string]> = {};
    const disputed: string[] = [];
    const maskedNames: string[] = [];
    const redacted: string[] = [];
    for (const p of this.shownProperties(node)) {
      const s = show(object, p);
      values[p.property.apiName] = s.value;
      states[p.property.apiName] = (object.values.get(p.property.identityId) ?? { state: 'empty' as const }).state;
      if (s.disputed) disputed.push(p.property.apiName);
      if (s.masked) maskedNames.push(p.property.apiName);
      if (s.redacted) redacted.push(p.property.apiName);
    }
    const links: Record<string, ResultObject[]> = {};
    for (const hop of this.childHops(node)) {
      const linked = this.links.get(object.id)?.get(hop.index) ?? [];
      links[String(hop.index)] = [...linked].sort((a, b) => (a.id < b.id ? -1 : 1)).map((t) => this.objectView(t, hop.to));
    }
    const view: ResultObject = { id: object.id, objectTypeId: object.typeId, values, states, disputed, masked: maskedNames, redacted, unmatched: object.unmatched, links };
    // What each system holds where they disagree, so a row can be named and read (the UI walkthrough: two northern suppliers
    // drawn as "—"); under the reader's field policy, and never where the value is redacted.
    const held: NonNullable<ResultObject['held']> = {};
    for (const p of this.shownProperties(node)) {
      if (!disputed.includes(p.property.apiName) || p.effect === 'redact') continue;
      const candidates = object.records.flatMap((r) => {
        const m = p.property.mappings.find((x) => x.connectionId === r.source.connectionId && x.sourceObject === r.source.sourceObject);
        const value = m === undefined ? undefined : r.row[m.fieldPath];
        return value === undefined || value === null ? [] : [{ connectionId: r.source.connectionId, value: p.effect === 'mask' ? masked(value) : value }];
      });
      const distinct = candidates.filter((c, i) => candidates.findIndex((x) => x.connectionId === c.connectionId && JSON.stringify(x.value) === JSON.stringify(c.value)) === i);
      if (distinct.length > 0) held[p.property.apiName] = distinct;
    }
    if (Object.keys(held).length > 0) view.held = held;
    // The source records it was merged from, by identifier, where the caller acts on them (40.5).
    if (this.references && node === 0) {
      view.records = object.records.map((r) => ({
        connectionId: r.source.connectionId, sourceObject: r.source.sourceObject, reference: String(r.row[r.source.identifierFieldPath] ?? ''),
      })).filter((r) => r.reference !== '');
    }
    if (node === 0 && this.program.history !== undefined) {
      // Each change to a shown property, under the reader's field policy as the values are.
      const shown = new Map(this.shownProperties(0).map((p) => [p.property.apiName, p]));
      view.changes = (this.changes.get(object.id) ?? []).filter((c) => shown.has(c.property)).map((c) => {
        const p = shown.get(c.property)!;
        if (p.effect === 'redact') return { property: c.property, at: c.at, previous: null, value: null, withheld: 'redact' as const };
        if (p.effect === 'mask') return { property: c.property, at: c.at, previous: masked(c.previous), value: masked(c.value), withheld: 'mask' as const };
        return { property: c.property, at: c.at, previous: c.previous, value: c.value };
      });
    }
    return view;
  }

  /** Objects reachable at a node from a set of root objects, each once. */
  reachable(roots: MergedObject[], node: number): MergedObject[] {
    if (node === 0) return roots;
    const path: number[] = [];
    let at = node;
    while (at !== 0) {
      const hop = this.program.hops.find((h) => h.to === at)!;
      path.unshift(hop.index);
      at = hop.from;
    }
    let current = roots;
    for (const index of path) {
      const seen = new Map<string, MergedObject>();
      for (const o of current) for (const t of this.links.get(o.id)?.get(index) ?? []) seen.set(t.id, t);
      current = [...seen.values()];
    }
    return current;
  }

  routeTo(node: number): ColumnLineage['route'] {
    const out: ColumnLineage['route'] = [];
    let at = node;
    while (at !== 0) {
      const hop = this.program.hops.find((h) => h.to === at)!;
      // C.H.A.O.S (CH-110): the validation an inferred route stood on, so the answer says when its link was proven.
      const standing = this.standings.get(hop.route.id);
      const v = standing?.validation;
      const changed = this.changedAfter.get(hop.index);
      out.unshift({
        linkTypeId: hop.link.id, routeId: hop.route.id, ...(v === undefined ? {} : { validation: { id: v.id, at: v.at } }),
        ...(standing?.state === 'confirmed' ? { confirmed: true as const } : {}),
        // Stage 6 (ENG-642): what an inferred link means, and the time it was followed at.
        ...(standing?.meaning === undefined ? {} : { meaning: { role: standing.meaning.role, authority: standing.meaning.authority, words: standing.meaning.words } }),
        ...(standing?.meaning !== undefined && ['ai', 'behaviour', 'names', 'learned'].includes(standing.meaning.authority) ? { patternId: standing.patternId } : {}),
        ...(hop.asOf === undefined ? {} : { asOf: { field: hop.asOf.holderTime, unknown: this.unknownAt.get(hop.index) ?? 0 } }),
        ...(hop.recorded === undefined || changed === undefined || changed.of === 0 ? {} : { changedSince: { field: hop.recorded.changed, changed: changed.changed, of: changed.of } }),
      });
      at = hop.from;
    }
    return out;
  }

  lineageOf(node: number, p: PropertyAccess): ColumnLineage {
    const program = this.program;
    const n = program.nodes[node]!;
    // A computed property's lineage is its inputs' (spec 59): the systems and fields it was computed from.
    const mappedFrom = p.computed === undefined ? [p] : p.computed.inputs.map((id) => n.access.properties.get(id)!).filter((x) => x !== undefined);
    const objects = this.population[node] ?? [];
    let values = 0;
    let empty = 0;
    let disputed = 0;
    let unchecked = 0;
    if (this.pushed !== undefined) {
      // Counted where computed: values where the property is not null, disputed where flagged (the Warehouse; a single source disputes nothing), the rest empty.
      values = this.pushed.counts.get(p.property.identityId) ?? 0;
      disputed = this.pushed.disputed?.get(p.property.identityId) ?? 0;
      empty = this.pushed.rows - values - disputed;
    }
    for (const o of objects) {
      const d = o.values.get(p.property.identityId);
      if (d === undefined || d.state === 'empty') empty += 1;
      else if (d.state === 'disputed') disputed += 1;
      else if (d.state === 'unchecked') unchecked += 1;
      else values += 1;
    }
    return {
      node, objectTypeVersionId: n.access.type.typeVersionId, ontologyVersionId: program.manifest.version.id, branchId: program.manifest.version.branchId,
      propertyIdentityId: p.property.identityId, propertyApiName: p.property.apiName,
      sources: n.sources.flatMap((step) => mappedFrom.flatMap((input) => {
        const m = input.property.mappings.find((x) => x.connectionId === step.source.connectionId && x.sourceObject === step.source.sourceObject);
        if (m === undefined) return [];
        return [{
          connectionId: step.source.connectionId, connectorVersion: step.source.connectorVersion, sourceObject: step.source.sourceObject,
          fieldPath: m.fieldPath, readAt: this.readAt.get(step) ?? new Date().toISOString(),
          pushdown: { filter: this.pushedFilter.has(step), sort: false, aggregate: this.pushed !== undefined },
        }];
      })),
      ...(n.period === undefined ? {} : { period: n.period }),
      // Who answered (69.6): the Object Index as of its last refresh, or the Warehouse as of the instant asked, where one did.
      ...(this.servedBy.has(node) ? { servedBy: this.servedBy.get(node)! } : {}),
      // A split plan's set, from the Object Index as of its refresh: the values are live (readAt), the membership is not.
      ...(this.narrowedBy.has(node) ? { narrowedBy: this.narrowedBy.get(node)! } : {}),
      route: this.routeTo(node),
      coverage: { values, empty, disputed, unchecked, masked: p.effect === 'mask' ? values : 0, redacted: p.effect === 'redact' ? values : 0 },
    };
  }

  groups(): ResultGroup[] {
    if (this.pushed !== undefined) return this.pushed.groups;
    const plan = this.program.plan;
    const aggregate = plan.aggregate!;
    const root = this.program.nodes[0]!.access;
    const keyProps = aggregate.groupBy.map((g) => root.properties.get(g.property)!);
    const calendar = this.program.calendar;
    const buckets = new Map<string, { key: Record<string, Json>; roots: MergedObject[] }>();
    for (const o of this.population[0]!) {
      const key: Record<string, Json> = {};
      let undecidedKey = false;
      keyProps.forEach((p, i) => {
        const d = o.values.get(p.property.identityId) ?? { value: null, state: 'empty' as const };
        if (d.state === 'disputed' || d.state === 'unchecked') undecidedKey = true;
        // A time bucket (37.8): the first day of the period containing the value, in the organisation's calendar.
        const unit = aggregate.groupBy[i]!.bucket;
        key[p.property.apiName] = unit !== undefined && typeof d.value === 'string'
          ? bucketStart(d.value, p.property.dataType === 'date' ? 'date' : 'timestamp', unit, calendar) ?? null
          : d.value;
      });
      if (undecidedKey) {
        this.excludedByDispute += 1;
        continue;
      }
      const id = JSON.stringify(keyProps.map((p) => key[p.property.apiName]));
      const bucket = buckets.get(id) ?? { key, roots: [] };
      bucket.roots.push(o);
      buckets.set(id, bucket);
    }
    // ENG-783: measured over nothing, ungrouped, is one answer (a count of 0), never no answer at all.
    if (keyProps.length === 0 && buckets.size === 0 && this.excludedByDispute === 0) buckets.set('[]', { key: {}, roots: [] });
    return [...buckets.values()].map(({ key, roots }) => {
      const measures: Record<string, number | null> = {};
      const excluded: Record<string, number> = {};
      const currencies: Record<string, { code: string | null; mixed: string[] }> = {};
      for (const [index, m] of aggregate.measures.entries()) {
        // D415: a measure with a condition measures only the objects meeting it (decided values; undecided ones are not).
        const where = this.program.measureWhere?.[index];
        const objects = where === undefined ? this.reachable(roots, m.node) : this.reachable(roots, m.node).filter((o) => where.every((f) => {
          const decided = o.values.get(f.property.property.identityId) ?? { value: null, state: 'empty' as const };
          return !undecided(decided.state) && satisfies(decided.value, f.op, f.value, f.property.property.dataType);
        }));
        if (m.property === undefined) {
          measures[m.as] = objects.length;
          excluded[m.as] = 0;
          continue;
        }
        const access = this.program.nodes[m.node]!.access;
        const p = access.properties.get(m.property)!;
        // D401: money: the currency of every amount it measures, one code or several (never added together).
        const money = moneyOf(p.property.typeParams as Record<string, unknown>);
        const currencyProperty = money?.property === undefined ? undefined : [...access.properties.values()].find((q) => q.property.apiName === money.property);
        const seen = new Set<string>();
        const decided: Json[] = [];
        let left = 0;
        for (const o of objects) {
          const d = o.values.get(p.property.identityId);
          if (d === undefined || undecided(d.state) || d.value === null) left += 1;
          else {
            decided.push(d.value);
            if (currencyProperty !== undefined) {
              const code = currencyCode(o.values.get(currencyProperty.property.identityId)?.value);
              if (code !== null) seen.add(code);
            }
          }
        }
        excluded[m.as] = left;
        if (money !== undefined && m.fn !== 'count' && m.fn !== 'count_distinct') {
          const codes = money.code !== undefined ? [money.code] : [...seen].sort();
          currencies[m.as] = { code: codes.length === 1 ? codes[0]! : null, mixed: codes.length > 1 ? codes : [] };
          if (codes.length > 1) {
            measures[m.as] = null;
            continue;
          }
        }
        const numbers = decided.filter((v): v is number => typeof v === 'number');
        switch (m.fn) {
          case 'count': measures[m.as] = decided.length; break;
          case 'count_distinct': measures[m.as] = new Set(decided.map((v) => JSON.stringify(v))).size; break;
          case 'sum': measures[m.as] = numbers.length === 0 ? null : numbers.reduce((a, b) => a + b, 0); break;
          case 'avg': measures[m.as] = numbers.length === 0 ? null : numbers.reduce((a, b) => a + b, 0) / numbers.length; break;
          case 'min':
          case 'max': {
            if (decided.length === 0) { measures[m.as] = null; break; }
            const sorted = [...decided].sort((a, b) => compareTyped(a, b, p.property.dataType));
            const pick = m.fn === 'min' ? sorted[0]! : sorted.at(-1)!;
            measures[m.as] = typeof pick === 'number' ? pick : p.property.dataType === 'timestamp' ? Date.parse(pick as string)
              : p.property.dataType === 'date' ? Date.parse(`${pick as string}T00:00:00Z`) : null;
            break;
          }
        }
      }
      // D415: each share, one measure as a percentage of another, to two places; none where the whole is nothing.
      for (const share of aggregate.shares ?? []) {
        const of = measures[share.of];
        const per = measures[share.per];
        measures[share.as] = of === null || of === undefined || per === null || per === undefined || per === 0 ? null : Math.round((of / per) * 10_000) / 100;
        excluded[share.as] = 0;
      }
      return { key, measures, objects: roots.length, excluded, ...(Object.keys(currencies).length === 0 ? {} : { currencies }) };
    });
  }

  /**
   * ENG-783: of the text values the question compared with equality (a name, a category, a code as written), those no record
   * of their type holds at all, each read on its own (the system's filter, or within the bounds), with its property's name.
   */
  /**
   * ENG-783: the text values a question gave that no record of its type holds, each with what would let it be asked
   * again: the type's other text properties holding it (names only), and, where the property holds few values, those
   * values (the asker may read them; compile passes them to Silo's AI only where the system lets it read its text).
   */
  /** Whether a node excludes a text value (ne) the question gave. */
  excludesText(): boolean {
    return this.program.nodes.some((n) => n.hidden !== true && n.excluded !== true
      && n.filters.some((f) => f.op === 'ne' && f.property.property.dataType === 'string'));
  }

  async unmatchedValues(exclusionsOnly = false): Promise<Unmatched[]> {
    const out: Unmatched[] = [];
    for (const node of this.program.nodes) {
      if (node.hidden === true || node.excluded === true || node.sources.length !== 1) continue;
      const step = node.sources[0]!;
      const fieldOf = (p: PropertyAccess) => p.property.mappings.find((m) => m.connectionId === step.source.connectionId && m.sourceObject === step.source.sourceObject)?.fieldPath;
      const texts = (v: unknown): string[] | undefined => {
        const list = Array.isArray(v) ? v : [v];
        return list.length > 0 && list.every((x) => typeof x === 'string') ? list as string[] : undefined;
      };
      // The type's text properties the asker may read in full, read once for every value checked.
      const readable = [...node.access.properties.values()].filter((p) => p.effect === 'allow' && p.property.dataType === 'string' && fieldOf(p) !== undefined).slice(0, 20);
      let rows: Row[] | undefined | null = null;
      const all = async () => (rows === null
        ? (rows = await this.readStep({ ...step, native: [], fields: [...new Set([step.source.identifierFieldPath, ...readable.map((p) => fieldOf(p)!)])] }, undefined).catch(() => undefined))
        : rows);
      const hinted = async (property: PropertyAccess | undefined, field: string, value: string): Promise<Unmatched> => {
        const read = await all();
        const named = property?.property.displayName ?? field;
        if (read === undefined) return { property: named, value, connectionId: step.source.connectionId };
        const heldIn = readable.filter((p) => fieldOf(p) !== field && read.some((r) => sameWords(String(r[fieldOf(p)!] ?? ''), value))).map((p) => p.property.displayName);
        // The same words as the property itself writes them ("in transit" kept as in_transit), for compile to ask again with.
        const spelt = read.map((r) => r[field]).find((x): x is string => typeof x === 'string' && x !== value && sameWords(x, value));
        const held = property?.effect === 'allow' ? [...new Set(read.map((r) => r[field]).filter((x): x is string => typeof x === 'string' && x.length > 0))] : [];
        const values = held.length > 0 && held.length <= MAX_UNMATCHED_VALUES && held.every((x) => x.length <= 80) ? held.sort() : undefined;
        return { property: named, value, connectionId: step.source.connectionId, ...(spelt === undefined ? {} : { spelt }),
          ...(heldIn.length === 0 ? {} : { heldIn: heldIn.slice(0, 5) }), ...(values === undefined ? {} : { values }) };
      };
      for (const f of exclusionsOnly ? [] : step.native) {
        const values = (f.op === 'eq' || f.op === 'in') ? texts((f as { value?: unknown }).value) : undefined;
        if (values === undefined) continue;
        const found = await this.readStep({ ...step, native: [] }, f).catch(() => undefined);
        if (found !== undefined && found.length === 0) {
          const property = [...node.access.properties.values()].find((p) => fieldOf(p) === f.field);
          out.push(await hinted(property, f.field, values[0]!));
        }
      }
      for (const f of node.filters) {
        const ops = exclusionsOnly ? ['ne'] : ['eq', 'in', 'ne'];
        const values = ops.includes(f.op) && f.property.property.dataType === 'string' ? texts(f.value) : undefined;
        const field = fieldOf(f.property);
        if (values === undefined || field === undefined) continue;
        const read = await this.readStep({ ...step, native: [], fields: [...new Set([step.source.identifierFieldPath, field])] }, undefined).catch(() => undefined);
        // A value excluded is checked one by one: excluding a value nothing holds excludes nothing.
        const unheld = read === undefined ? [] : values.filter((v) => !read.some((r) => String(r[field] ?? '') === v));
        if (f.op === 'eq' || f.op === 'in' ? unheld.length === values.length : unheld.length > 0) out.push(await hinted(f.property, field, unheld[0] ?? values[0]!));
      }
    }
    return out;
  }

  build(queryId: string, planHash: string): { header: Omit<QueryResult, 'page' | 'cached'>; items: (ResultObject | ResultGroup)[] } {
    const { plan, nodes } = this.program;
    const root = nodes[0]!.access;
    const population = this.pushed?.rows ?? this.population[0]!.length;
    let items: (ResultObject | ResultGroup)[];
    let kind: QueryResult['kind'];
    const columns: QueryResult['columns'] = [];
    const lineage: ColumnLineage[] = [];

    if (plan.aggregate !== undefined) {
      kind = 'groups';
      let groups = this.groups();
      // ENG-783: only the groups whose measures meet the plan's conditions (a number given, or the group's own key value).
      const having = this.program.having ?? [];
      if (having.length > 0) {
        groups = groups.filter((g) => having.every((h) => {
          const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined);
          const measured = num(g.measures[h.measure]);
          const against = h.value ?? (h.key === undefined ? undefined : num(g.key[h.key]));
          if (measured === undefined || against === undefined) return false;
          switch (h.op) {
            case 'gt': return measured > against;
            case 'gte': return measured >= against;
            case 'lt': return measured < against;
            case 'lte': return measured <= against;
            case 'eq': return measured === against;
            case 'ne': return measured !== against;
          }
        }));
      }
      const keyType = (property: string) => root.properties.get(property)!.property;
      groups = orderBy(groups, plan.sort.map((s) => s.property !== undefined
        ? { get: (g: ResultGroup) => ({ value: g.key[keyType(s.property!).apiName] ?? null, undecided: false }), type: keyType(s.property).dataType, desc: s.direction === 'desc' }
        : { get: (g: ResultGroup) => ({ value: g.measures[s.measure!] ?? null, undecided: false }), type: 'decimal' as const, desc: s.direction === 'desc' }),
      (g) => JSON.stringify(g.key));
      items = plan.limit === undefined ? groups : groups.slice(0, plan.limit);
      for (const g of plan.aggregate.groupBy) {
        const p = root.properties.get(g.property)!;
        // A bucketed key is the first day of its period: a date, whatever the property's own type.
        columns.push({ node: 0, property: p.property.identityId, apiName: p.property.apiName, displayName: p.property.displayName, dataType: g.bucket !== undefined ? 'date' : p.property.dataType, effect: p.effect });
        lineage.push(this.lineageOf(0, p));
      }
      for (const m of plan.aggregate.measures) {
        if (m.property === undefined) {
          // A count reads the objects themselves: its lineage is what identifies them (the key, else the title), so even a bare
          // count says which systems it read and when (the UI walkthrough: "14 labels" said nothing of Gmail or the time).
          const access = nodes[m.node]!.access;
          const identity = access.properties.get(access.type.primaryKeyPropertyIdentityId ?? access.type.titlePropertyIdentityId);
          if (identity !== undefined && !lineage.some((l) => l.node === m.node && l.propertyIdentityId === identity.property.identityId)) {
            lineage.push(this.lineageOf(m.node, identity));
          }
          continue;
        }
        lineage.push(this.lineageOf(m.node, nodes[m.node]!.access.properties.get(m.property)!));
      }
    } else {
      kind = 'objects';
      const sortKeys = plan.sort.map((s) => {
        const p = root.properties.get(s.property!)!;
        return {
          get: (o: MergedObject) => {
            const d = o.values.get(p.property.identityId) ?? { value: null, state: 'empty' as const };
            return { value: d.value, undecided: undecided(d.state) };
          },
          type: p.property.dataType, desc: s.direction === 'desc',
        };
      });
      const ordered = orderBy(this.population[0]!, sortKeys, (o) => o.id);
      const limited = plan.limit === undefined ? ordered : ordered.slice(0, plan.limit);
      items = limited.map((o) => this.objectView(o, 0));
      for (const n of nodes) {
        if (n.hidden) continue;
        for (const p of this.shownProperties(n.node)) {
          const money = moneyOf(p.property.typeParams as Record<string, unknown>);
          columns.push({
            node: n.node, property: p.property.identityId, apiName: p.property.apiName, displayName: p.property.displayName, dataType: p.property.dataType, effect: p.effect,
            ...(money === undefined ? {} : { currency: money.code !== undefined ? { code: money.code } : { from: money.property! } }),
          });
          lineage.push(this.lineageOf(n.node, p));
        }
      }
    }
    if (items.length > this.program.bounds.mergedResult) {
      throw new Refused({
        code: 'query.bound_merged_result', reason: `the answer has ${items.length} ${kind}, more than one answer may cover (${this.program.bounds.mergedResult}); refused, never truncated`,
        bound: { name: 'merged_result', limit: this.program.bounds.mergedResult, observed: items.length },
        remedy: 'narrow the question, or ask for the top few with a limit',
      });
    }

    const disputed: Record<string, number> = {};
    const empty: Record<string, number> = {};
    const unchecked: Record<string, number> = {};
    for (const p of this.shownProperties(0)) {
      const l = lineage.find((x) => x.node === 0 && x.propertyIdentityId === p.property.identityId) ?? this.lineageOf(0, p);
      disputed[p.property.apiName] = l.coverage.disputed;
      empty[p.property.apiName] = l.coverage.empty;
      unchecked[p.property.apiName] = l.coverage.unchecked;
    }
    return {
      header: {
        queryId, planHash, ontologyVersionId: this.program.manifest.version.id, kind, subjectTypeId: this.program.nodes[0]!.access.type.id, columns,
        ...(this.extractions.length === 0 ? {} : { extracted: this.extractions }),
        orderedBy: plan.sort.flatMap((o) => {
          const apiName = o.measure ?? (o.property === undefined ? undefined : this.program.nodes[0]!.access.properties.get(o.property)?.property.apiName);
          return apiName === undefined ? [] : [{ apiName, direction: o.direction }];
        }),
        measures: [
          ...(plan.aggregate?.measures ?? []).map((m) => ({
            as: m.as, fn: m.fn, node: m.node, ...(m.property === undefined ? {} : { property: m.property }),
            name: m.property === undefined ? null : this.program.nodes[m.node]?.access.properties.get(m.property)?.property.displayName ?? null,
          })),
          // D415: a share is named by the plan (its asker's words), in per cent.
          ...(plan.aggregate?.shares ?? []).map((sh) => ({ as: sh.as, fn: 'share' as const, node: 0, name: `${sh.name ?? sh.as.replace(/_/g, ' ')} (%)` })),
        ],
        ...(plan.distinct.length === 0 ? {} : {
          distinct: { properties: plan.distinct.map((id) => this.program.nodes[0]!.access.properties.get(id)?.property.displayName ?? 'a value'), repeated: this.repeated },
        }),
        population, total: items.length,
        coverage: {
          objects: population, unmatched: this.population[0]!.filter((o) => o.unmatched).length, disputed, empty, unchecked,
          excludedByDispute: this.excludedByDispute,
        },
        lineage, periods: this.program.periods,
        localFilters: nodes.flatMap((n) => n.sources.flatMap((s) => s.local.map((f) => ({ node: n.node, connectionId: s.source.connectionId, field: f.field, op: f.op })))),
        reduced: columns.some((c) => c.effect !== 'allow'),
        aggregateForm: plan.aggregate === undefined ? null : this.servedBy.get(0)?.kind === 'warehouse' ? 'warehouse' : this.pushed !== undefined ? 'partial_pushdown' : 'merged',
        defaults: this.program.defaults,
        ...(this.program.manifest.version.branchKind === 'main' ? {} : {
          branch: { branchId: this.program.manifest.version.branchId, kind: this.program.manifest.version.branchKind },
        }),
        computedAt: new Date().toISOString(),
        ...(this.program.history === undefined ? {} : {
          history: {
            asWritten: this.program.history.asWritten, from: this.program.history.from, to: this.program.history.to, source: 'warehouse' as const,
            watermark: this.program.nodes[0]!.warehouse!.watermark,
          },
        }),
      },
      items,
    };
  }
}

const hashOf = (value: unknown): string => sha256(canonicalJsonBytes(value)).toString('hex');

/** Runs a plan: an answer or a refusal, each a finished reply (spec 26.9, 27.8). */
/**
 * C.H.A.O.S (D441): where each inferred route the plan crosses stands on the relationship map, tested now where it is not
 * yet proven; a refusal naming the first that may not be used. Declared keys and links a person declared are
 * deterministic (CH-21) and are not asked about.
 */
/**
 * Where each inferred link a program crosses stands on the map (C.H.A.O.S, D441), tested now where it is not yet proven:
 * by route id; undefined where its ends are not both in the ontology, so it cannot be tested. Declared links are not asked.
 */
export async function routeStandings(deps: ExecutorDeps, call: PlanCall, program: Program): Promise<Map<string, RouteStanding | undefined>> {
  const asked = new Map<string, RouteEnds | undefined>();
  for (const hop of program.hops) {
    if (!needsStanding(hop.route) || asked.has(hop.route.id)) continue;
    const ends = routeEndsOf(program.manifest, hop.link, hop.route);
    // A link found on the map that the plan carries must be on the map: it is never entered from a plan (CH-40).
    asked.set(hop.route.id, ends === undefined ? undefined : isFoundLink(program.manifest, hop.link.id) ? { ...ends, found: true as const } : ends);
  }
  const out = new Map<string, RouteStanding | undefined>([...asked.keys()].map((id) => [id, undefined]));
  const testable = [...asked.values()].filter((e): e is RouteEnds => e !== undefined);
  if (testable.length === 0) return out;
  const stood = await deps.services.call(standRoutes, {
    body: { routes: testable.slice(0, MAX_STANDING_ROUTES), validate: true },
  }, { request: call.request, correlationId: call.correlationId, timeoutMs: deps.bounds.wallTimeMs + 5_000 });
  for (const r of stood.routes) out.set(r.routeId, r);
  return out;
}

/** Why a hop's inferred link may not be crossed, from where it stands (D441); undefined where it may. */
export function linkRefusal(hop: HopProgram, standing: RouteStanding | undefined, testable: boolean): Refusal | undefined {
  const element = { kind: 'link_type' as const, id: hop.link.id, name: hop.link.apiName };
  if (!testable) {
    return {
      code: 'query.link_unchecked', element,
      reason: `the link "${hop.link.forwardName}" was inferred, and its ends are not both in the ontology, so it could not be tested against its source records`,
      remedy: 'ask without it, or have someone check the link',
    };
  }
  if (standing?.usable === true) return undefined;
  const why = standing?.refusal;
  // Stage 6 (ENG-642): its values hold, but nothing establishes what it means: a person who may confirm the model decides.
  if (why?.outcome === 'meaning') {
    return {
      code: 'query.link_unchecked', element,
      reason: `the link "${hop.link.forwardName}" was inferred from the values and they hold, but what it means is not established: ${why.statement}`.slice(0, 1_000),
      remedy: 'have someone who may confirm the model confirm the link, or ask without it',
    };
  }
  const failed = why?.outcome === 'fail' || why?.outcome === 'rejected';
  return {
    code: failed ? 'query.link_failed' : 'query.link_unchecked', element,
    reason: (failed
      ? `the link "${hop.link.forwardName}" was inferred from the values and did not hold when tested against its source records: ${why!.statement}`
      : `the link "${hop.link.forwardName}" was inferred from the values and could not be proven against its source records: ${why?.statement ?? 'not tested'}`).slice(0, 1_000),
    remedy: failed ? 'ask without this link, or have someone state the right one' : 'ask again later, or have someone confirm the link',
  };
}

export async function standLinks(deps: ExecutorDeps, call: PlanCall, program: Program): Promise<ReadonlyMap<string, RouteStanding> | Refusal> {
  const standings = await routeStandings(deps, call, program);
  const byRoute = new Map<string, RouteStanding>();
  for (const hop of program.hops) {
    if (!standings.has(hop.route.id)) continue;
    const ends = routeEndsOf(program.manifest, hop.link, hop.route);
    const refusal = linkRefusal(hop, standings.get(hop.route.id), ends !== undefined);
    if (refusal !== undefined) return refusal;
    byRoute.set(hop.route.id, standings.get(hop.route.id)!);
  }
  return byRoute;
}

/**
 * The chains of two or more links a program crossed from its root (pure; CH-79): each path from the root along the
 * hops it shows, each hop with whether it may give several records for one (from a key to the records holding it, or
 * through a junction).
 */
export function chainsOf(program: Pick<Program, 'hops' | 'nodes'>): { hops: { linkTypeId: string; routeId: string; fromTypeId: string; toTypeId: string; multiplies: boolean }[] }[] {
  const typeOf = (node: number) => program.nodes[node]!.access.type.id;
  const shown = program.hops.filter((h) => h.hidden !== true);
  const out: { hops: { linkTypeId: string; routeId: string; fromTypeId: string; toTypeId: string; multiplies: boolean }[] }[] = [];
  const walk = (node: number, path: HopProgram[]) => {
    const next = shown.filter((h) => h.from === node);
    if (next.length === 0 && path.length >= 2) {
      out.push({
        hops: path.map((h) => ({
          linkTypeId: h.link.id, routeId: h.route.id, fromTypeId: typeOf(h.from), toTypeId: typeOf(h.to),
          multiplies: h.junction !== undefined || (h.keySide === 'to' && h.link.cardinality !== 'one_to_one'),
        })),
      });
    }
    for (const h of next) if (!path.includes(h)) walk(h.to, [...path, h]);
  };
  walk(0, []);
  return out.slice(0, 8);
}

/** The chains an answer crossed, kept on the map (CH-79). Best effort: a chain that cannot be kept never touches the answer. */
async function proveChains(deps: ExecutorDeps, call: PlanCall, program: Program): Promise<void> {
  const chains = chainsOf(program);
  if (chains.length === 0) return;
  try {
    await deps.services.call(recordRelationshipChains, { body: { chains } }, { request: call.request, correlationId: call.correlationId });
  } catch (error) {
    deps.logger.failure('the chains an answer crossed could not be kept', error, { event: 'executor.chains_unrecorded' });
  }
}

/**
 * ENG-641: the groups of records the map learned are keyed in another field, applied to the hops crossing those links:
 * each hop keys those records by their own field, the side holding the key reads those fields too, and the Warehouse,
 * whose link table joins by the route's field alone, does not answer across it. Returns what was applied, for the
 * kept answer's key.
 */
export function applyKeyConditions(program: Program, standings: ReadonlyMap<string, RouteStanding>): { routeId: string; conditions: KeyCondition[] }[] {
  const applied: { routeId: string; conditions: KeyCondition[] }[] = [];
  for (const hop of program.hops) {
    const learned = standings.get(hop.route.id)?.keyConditions;
    if (learned === undefined || learned.length === 0 || hop.junction !== undefined || hop.extraKeys !== undefined || hop.keySide === undefined) continue;
    hop.keyConditions = learned.map((c) => ({ whenField: c.whenField, values: c.values, field: c.field, ...(c.keyTransform === undefined ? {} : { transform: c.keyTransform }) }));
    const node = program.nodes[hop.keySide === 'from' ? hop.from : hop.to]!;
    const source = hop.keySide === 'from' ? hop.fromSource : hop.toSource;
    for (const step of node.sources.filter((x) => x.source === source)) {
      step.fields = [...new Set([...step.fields, ...hop.keyConditions.flatMap((c) => [c.whenField, c.field])])].sort();
    }
    if (program.warehouseAggregate !== undefined) program.warehouseAggregate = undefined;
    applied.push({ routeId: hop.route.id, conditions: hop.keyConditions });
  }
  return applied;
}

export async function runPlan(deps: ExecutorDeps, call: PlanCall & { signal: AbortSignal }, input: RunInput): Promise<RunOutcome> {
  // Over an interface (21.9): one run per implementing type, combined into one answer.
  if (isInterfacePlan(input.plan)) return runInterfacePlan(deps, call, input, runPlan);
  const request = call.request;
  const refused = async (refusal: Refusal): Promise<RunOutcome> => {
    const event = refusal.code === 'query.source_unavailable' ? 'query_refused_source_unavailable' as const
      : refusal.bound !== undefined ? 'query_refused_bounds' as const : undefined;
    if (event !== undefined) {
      await recordQueryEvent(deps.databases, request, call.correlationId, event, {
        code: refusal.code, ...(refusal.bound ? { bound: refusal.bound.name, limit: refusal.bound.limit } : {}),
        ...(refusal.element?.kind === 'connection' && refusal.element.id ? { connection_id: refusal.element.id } : {}),
      }, input.planId);
    }
    return { outcome: 'refusal', refusal };
  };

  // An Explorer facet's counts may come from a fresh Object Index (69.3); every other aggregate reads the sources or the Warehouse.
  const program = await buildProgram(deps, call, input.plan, input.parameters, input.trigger === 'explorer_facet' ? { facet: true } : {});
  if (isRefusal(program)) return refused(program);
  // C.H.A.O.S (D441, invariant 4): a link inferred from the values is used as fact only once validated within its scope,
  // or confirmed. Each one this plan crosses is tested now against its source records, before anything is read or a
  // kept answer served, and the plan is refused, naming the link and what was found, where it does not hold.
  const standings = await standLinks(deps, call, program);
  if (isRefusal(standings)) return refused(standings);
  const conditioned = applyKeyConditions(program, standings);
  for (const id of input.keep?.properties ?? []) {
    const p = program.nodes[0]!.access.properties.get(id);
    if (p === undefined || p.effect !== 'allow') {
      return refused({
        code: 'query.object_set_field', reason: 'the set\'s definition reads a property you may not see plainly, so its members cannot be decided for you',
        element: { kind: 'property', id }, remedy: 'ask the set\'s owner, or an administrator, about your access',
      });
    }
  }
  const planHash = hashOf({
    plan: input.plan, parameters: input.parameters, ...(input.keep ? { keep: input.keep.hash } : {}), ...(input.references ? { references: true } : {}),
    // ENG-641: a group keyed elsewhere, learned after an answer was kept, makes it another answer.
    ...(conditioned.length === 0 ? {} : { conditioned }),
  });
  // The change epochs are read before any source is, so a change during the run leaves the
  // kept entry stale for the next request rather than fresh.
  const epochs = await deps.results.epochs(request.organisationId!, program.nodes.flatMap((n) => n.sources.map((s) => ({
    connectionId: s.source.connectionId, sourceObject: s.source.sourceObject,
  }))));
  const cache: CacheParts = {
    // ENG-567: linked fields are part of the answer, so a run asking for them is cached apart from one that does not.
    planHash: input.through === undefined || input.through.length === 0 ? planHash : hashOf([planHash, input.through.map((t) => [t.via, t.property])]),
    ontologyVersion: program.manifest.version.id,
    periodResolution: hashOf(program.periods.map((p) => [p.node, p.property, p.from, p.to])),
    permissionFingerprint: program.access.fingerprint, epochs,
  };
  const executed = async (result: QueryResult) => {
    await recordQueryEvent(deps.databases, request, call.correlationId, 'query_executed', {
      query_id: result.queryId, plan_hash: planHash, ontology_version_id: result.ontologyVersionId, kind: result.kind,
      population: result.population, total: result.total, cached: result.cached, trigger: input.trigger,
      sources: program.nodes.reduce((n, node) => n + node.sources.length, 0), hops: program.hops.length,
    }, input.planId);
    if (!result.cached) {
      // Each column's systems and fields, by reference: the answer's lineage (27.12, 59).
      const sources = result.lineage.flatMap((l) => l.sources);
      await recordQueryEvent(deps.databases, request, call.correlationId, 'lineage_recorded', {
        query_id: result.queryId, columns: result.lineage.length, connections: new Set(sources.map((x) => x.connectionId)).size,
        source_objects: new Set(sources.map((x) => `${x.connectionId}/${x.sourceObject}`)).size,
        served_by_index: result.lineage.some((l) => l.servedBy?.kind === 'index'), served_by_warehouse: result.lineage.some((l) => l.servedBy?.kind === 'warehouse'),
      }, input.planId);
    }
    if (!result.cached && result.aggregateForm === 'partial_pushdown') {
      await recordQueryEvent(deps.databases, request, call.correlationId, 'aggregate_partial_pushdown_used', {
        query_id: result.queryId, connection_id: program.nodes[0]!.sources[0]!.source.connectionId, groups: result.total,
      }, input.planId);
    }
    if (!result.cached && result.localFilters.length > 0) {
      await recordQueryEvent(deps.databases, request, call.correlationId, 'pushdown_local_filter_applied', {
        query_id: result.queryId, filters: result.localFilters.length,
      }, input.planId);
    }
  };

  // D381: an answer with values the AI read is never served again from the cache: a super admin's switch-off, or a record's
  // text changing, holds from the next question.
  // D390: so too an answer reading an AI-backed property.
  const readsText = program.nodes.some((n) => [...n.access.properties.values()].some((p) => p.extracted !== undefined && n.reads.has(p.property.identityId)));
  if (input.useCache && (input.plan.extract ?? []).length === 0 && !readsText) {
    const hit = await deps.results.cached(request, cache);
    if (hit !== undefined) {
      await executed(hit);
      return { outcome: 'answer', result: hit };
    }
  }

  const queryId = uuidv7();
  const slot = await deps.results.slot(request.organisationId!, queryId, deps.bounds.concurrentPlansPerOrganisation, deps.bounds.wallTimeMs + 5_000);
  if (slot === undefined) {
    return refused({
      code: 'query.bound_concurrent_plans', reason: `the organisation already has ${deps.bounds.concurrentPlansPerOrganisation} questions running`,
      bound: { name: 'concurrent_plans', limit: deps.bounds.concurrentPlansPerOrganisation }, remedy: 'try again in a moment',
    });
  }
  try {
    const signal = AbortSignal.any([call.signal, AbortSignal.timeout(deps.bounds.wallTimeMs)]);
    // A saved set's membership test needs each object, so its aggregate is always over merged objects.
    const run = new Run(deps, call, program, signal, { mayPushAggregate: input.keep === undefined, references: input.references === true, standings });
    let built;
    try {
      await run.execute();
      if (input.keep !== undefined) {
        const keep = input.keep;
        const root = program.nodes[0]!.access;
        run.population[0] = run.population[0]!.filter((o) => {
          const subject: Record<string, Json | null> = {};
          for (const id of keep.properties) {
            const d = o.values.get(id);
            subject[root.properties.get(id)!.property.apiName] = d === undefined || undecided(d.state) ? null : d.value;
          }
          return keep.test(subject, o.id);
        });
      }
      built = run.build(queryId, planHash);
      // ENG-783: an empty answer to a question naming a value no record holds says so, never "none"; so does one excluding
      // a value no record holds (ne), which excluded nothing.
      if (built.header.population === 0 || run.excludesText()) {
        const unmatched = await run.unmatchedValues(built.header.population !== 0);
        if (unmatched.length > 0) built = { ...built, header: { ...built.header, unmatched } };
      }
      // D388: a property that points at another object is shown by that object's title, read as the asker.
      if (input.names !== false) {
        await nameReferences(program.manifest, program.nodes.map((n) => n.access.type.id), built.header, built.items, async ({ plan, parameters, references }) => {
          const out = await runPlan(deps, call, { plan, parameters: parameters as PlanParameters, trigger: input.trigger, useCache: true, names: false, references });
          return out.outcome === 'answer' ? out.result : undefined;
        });
      }
      // ENG-567: a table's linked columns, read through the columns that point at other objects, as the asker.
      if (input.through !== undefined && input.through.length > 0) {
        await linkedFields(program.manifest, program.nodes.map((n) => n.access.type.id), built.header, built.items, input.through, async ({ plan, parameters, references }) => {
          const out = await runPlan(deps, call, { plan, parameters: parameters as PlanParameters, trigger: input.trigger, useCache: true, names: false, references });
          return out.outcome === 'answer' ? out.result : undefined;
        });
      }
    } catch (error) {
      if (error instanceof Refused) return refused(error.refusal);
      if (signal.aborted && !call.signal.aborted) {
        return refused({ code: 'query.bound_wall_time', reason: 'the question ran past its time bound; refused rather than answered in part', bound: { name: 'wall_time', limit: deps.bounds.wallTimeMs } });
      }
      throw error;
    }
    const result = await deps.results.keep(request, built.header, built.items, cache);
    captureAnswer(deps, request, built);
    await executed(result);
    await proveChains(deps, call, program);
    return { outcome: 'answer', result };
  } finally {
    await slot.release();
  }
}

/** A further page of a result, for its own actor. */
/** The result again, header and first page, for its own actor while it lives (spec 31.2). */
export async function readResult(deps: ExecutorDeps, call: PlanCall, queryId: string): Promise<QueryResult> {
  const read = await deps.results.page(call.request, queryId, 0);
  if (read === undefined) {
    throw new AppError('not_found', 'that result has expired or is not yours; run the question again', { code: 'query.result_gone' });
  }
  const { pageCount, ...header } = read.header;
  return { ...header, cached: true, page: pageOf(header.kind, 0, pageCount, read.items) };
}

export async function readPage(deps: ExecutorDeps, call: PlanCall, queryId: string, index: number) {
  const read = await deps.results.page(call.request, queryId, index);
  if (read === undefined) {
    throw new AppError('not_found', 'that result has expired or is not yours; run the question again', { code: 'query.result_gone' });
  }
  return {
    queryId, index, count: read.header.pageCount,
    objects: read.header.kind === 'objects' ? read.items as ResultObject[] : [],
    groups: read.header.kind === 'groups' ? read.items as ResultGroup[] : [],
  };
}

/** ENG-783: the most values of a property an unmatched value is answered with; more, and only where it is held is said. */
const MAX_UNMATCHED_VALUES = 40;
type Unmatched = NonNullable<QueryResult['unmatched']>[number];
/** The same words, whatever their case, separators or a plural's s ("gloves", "Gloves", "glove"). */
export function sameWords(a: string, b: string): boolean {
  const w = (x: string) => x.toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const x = w(a); const y = w(b);
  return x.length > 0 && (x === y || `${x}s` === y || x === `${y}s` || `${x}es` === y || x === `${y}es`);
}

/**
 * ENG-849: the objects repeating one another: those whose values of by (any case and spacing) at least atLeast objects
 * share, or, with across, objects holding at least atLeast different values of across. One with no value for any of by
 * repeats nothing.
 */
export function repeating(objects: readonly MergedObject[], r: { by: readonly string[]; atLeast: number; across?: string | undefined }): MergedObject[] {
  const plain = (v: unknown): unknown => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toLowerCase() : v);
  const keyOf = (o: MergedObject): string | undefined => {
    const values = r.by.map((id) => o.values.get(id)?.value ?? null);
    return values.some((v) => v === null || v === '') ? undefined : JSON.stringify(values.map(plain));
  };
  const groups = new Map<string, { size: number; across: Set<string> }>();
  for (const o of objects) {
    const key = keyOf(o);
    if (key === undefined) continue;
    const g = groups.get(key) ?? { size: 0, across: new Set<string>() };
    g.size += 1;
    if (r.across !== undefined) {
      const v = o.values.get(r.across)?.value ?? null;
      if (v !== null && v !== '') g.across.add(JSON.stringify(plain(v)));
    }
    groups.set(key, g);
  }
  return objects.filter((o) => {
    const g = groups.get(keyOf(o) ?? '');
    return g !== undefined && (r.across === undefined ? g.size : g.across.size) >= r.atLeast;
  });
}
