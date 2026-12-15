// Bulk loads (D438; contracts/actions/bulkLoad.contract.ts, docs/siloMigrationProgramme.doc.md): one system's records
// into another's, approved once as one write of all of them, then run a page at a time as the person who asked.
//
// - Made: the definition checked against both systems as they are now (objects and fields there, the target writing
//   what the load asks, its writes earned), as the person asking: they read the source and every field the load reads
//   in full, they may write the target, and they hold mutation.propose there. Then a background job counts it.
// - Counted: an approval chain whose subject is the load, resolved under the target connection's policy as a change of
//   that many records would be (its floors and the bulk guardrails: two approvers at 100 or more), approved by people
//   holding mutation.approve on it; never the person who asked. A watcher moves approved loads on, rejected ones off.
// - Run: the source read in key order a page at a time (from the last key loaded, records already sent skipped), each
//   record mapped, sent through the target's bulk interface (D437) or its ordinary writes (a SQL target a transaction at
//   a time, through the Silo Agent under a grant signed for exactly its statements). Where it has got is kept after each
//   page, with a job the target is still running, so a restart carries on and nothing is sent twice. A record the target
//   never answered is unknown: kept, never sent again blindly. A migration check named runs when it ends.
// - ENG-558, only what a check found missing: the run's records in this source and not the target are read by their
//   identifiers, in the order the check kept them, a page at a time; where it got is the last difference sent.
// - ENG-557, withdrawn: a load that creates keeps each created record by the identifier the target gave it; a withdrawal is
//   a load of its own, counted, approved and started as any, that deletes those records through the target's own delete,
//   a page at a time from the last one deleted.
// - ENG-559, matched through the organisation model: as it starts, the new system's records are read and resolved (an
//   object type both systems' records belong to, by its match keys) and kept by the Silo object each is; each page of the
//   old system's records is resolved the same way, and a record already there is updated there, or left as it is.

import { createHash } from 'node:crypto';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { bulkWrite, prepareWrites, writeRecords } from '../../contracts/connect-runtime/write.contract.ts';
import { manifestForConnection, type Manifest, type ManifestObject } from '../../contracts/connect/manifest.contract.ts';
import type { StepFilter } from '../../contracts/connect/step.contract.ts';
import { bulkLoadDefinition, type BulkLoadDefinition, type BulkLoadView, type LoadMapping } from '../../contracts/actions/bulkLoad.contract.ts';
import { getManifest } from '../../contracts/ontology/manifest.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import { resolveRecords } from '../../contracts/resolution/resolve.contract.ts';
import { getMigrationCheck, getMigrationCheckRun, listMigrationCheckDifferences, runMigrationCheck } from '../../contracts/resolution/migrationCheck.contract.ts';
import { inTransaction, type RequestContext } from '../../infra/postgres.infra.ts';
import type { BulkLoad } from '../../models/action/bulkLoad.model.ts';
import {
  approvalChainConnectionRepo, approvalChainRepo, approvalPolicyRepo, approvalStepRepo, bulkLoadCreatedRepo, bulkLoadMatchRepo, bulkLoadOutcomeRepo, bulkLoadRepo,
  policyFloorRepo,
} from '../../repos/action/index.repo.ts';
import { conformanceRunRepo } from '../../repos/connect/index.repo.ts';
import { resourceMarkingRepo } from '../../repos/gov/index.repo.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import { canonicalJson } from '../../utils/canonicalJson.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';
import { allocateSlots, policyRow, resolvePolicies } from '../approvals/resolution.service.ts';
import { storedConditions } from '../approvals/snapshot.service.ts';
import { enqueueJob, type JobHandler, type JobRun } from '../jobs/jobs.service.ts';
import { callOptions, demand, memberOf, readConnections, type Context, type WriteBackDeps } from './deps.service.ts';
import { recordActionEvent } from './events.service.ts';

/** Records kept of a load that were not written for certain. */
export const MAX_OUTCOMES = 100_000;
const JOB_KIND = 'bulk_load';
/** Records of one key the load remembers across a page's end, at most. */
const MAX_AT_KEY = 10_000;

type Via = BulkLoadView['via'];
type Progress = BulkLoadView['progress'] & {
  via?: Via; noKey?: number; gone?: number; partial?: boolean; created?: number; unnamed?: number;
  indexed?: number; indexDone?: boolean; updated?: number; skipped?: number;
};

/**
 * Where a load has got: the last key loaded and the records of that key already sent, or (a load of what a check found
 * missing) the last of the check's differences sent; and a job the target still runs, with where the load is once it is read.
 */
interface Cursor {
  after?: string | number;
  atKey?: string[];
  seq?: number;
  pending?: { job: string; refs: [string, string][]; after?: string | number; atKey?: string[]; next?: Omit<Cursor, 'pending'> };
}

/** Identifiers read at once by a list filter (a step's in takes at most 1,000). */
const IN_LIST = 1_000;
/** ENG-559: the new system's records read and resolved at once, building a matching load's index (resolution takes 5,000). */
const INDEX_PAGE = 2_000;

// ----------------------------------------------------------------------------- mapping

const TEMPLATE = /\{([a-z][a-z0-9_]{0,62})\}/g;
const text = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The source fields a mapping reads. */
export function mappingReads(mapping: readonly LoadMapping[]): string[] {
  return [...new Set(mapping.flatMap((m) => (m.from !== undefined ? [m.from] : m.template !== undefined ? [...m.template.matchAll(TEMPLATE)].map((x) => x[1]!) : [])))];
}

/** One record of the new system, from one of the old: each field from a field, a value or a template, codes mapped. */
export function mapRecord(mapping: readonly LoadMapping[], row: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of mapping) {
    let value: unknown = m.value;
    if (m.from !== undefined) value = row[m.from] ?? null;
    if (m.template !== undefined) value = m.template.replace(TEMPLATE, (_, f: string) => text(row[f]));
    if ((m.from !== undefined || m.template !== undefined) && value !== null && value !== undefined) {
      const key = text(value);
      if (Object.prototype.hasOwnProperty.call(m.map, key)) value = m.map[key];
    }
    out[m.to] = value ?? null;
  }
  return out;
}

/** The load an approver approves, as counted: its hash, quoted with their decision (D264). */
export function bulkLoadDocument(l: Pick<BulkLoad, 'id' | 'organisationId' | 'name' | 'definition'> & { withdrawsLoadId?: string | null }, records: number): Buffer {
  return createHash('sha256').update(canonicalJson({
    load: l.id, organisation: l.organisationId, name: l.name, definition: l.definition, records,
    // ENG-557: a withdrawal approves deleting what that load created, never loading.
    ...(l.withdrawsLoadId === null || l.withdrawsLoadId === undefined ? {} : { withdraws: l.withdrawsLoadId }),
  })).digest();
}

/** A record's reference in a bulk write: its identifier where short enough, else a hash of it. */
const refOf = (identifier: string): string => (identifier.length <= 100 ? identifier : `h:${createHash('sha256').update(identifier).digest('hex').slice(0, 60)}`);

// ----------------------------------------------------------------------------- the service

export interface BulkLoads {
  create(ctx: Context & { idempotencyKey?: string | undefined }, input: { name: string; definition: BulkLoadDefinition }): Promise<BulkLoadView>;
  preview(ctx: Context, definition: BulkLoadDefinition): Promise<{ via: Via; records: { identifier: string; values: Record<string, unknown> }[] }>;
  list(ctx: Context): Promise<BulkLoadView[]>;
  get(ctx: Context, loadId: string): Promise<BulkLoadView>;
  start(ctx: Context, loadId: string): Promise<BulkLoadView>;
  cancel(ctx: Context, loadId: string): Promise<BulkLoadView>;
  /** ENG-557: a withdrawal of what a load created, asked for: a load of its own. */
  withdraw(ctx: Context & { idempotencyKey?: string | undefined }, loadId: string): Promise<BulkLoadView>;
  outcomes(ctx: Context, loadId: string, query: { outcome?: 'failed' | 'unknown' | undefined; after: number; limit: number })
    : Promise<{ outcomes: { seq: number; outcome: 'failed' | 'unknown'; identifier: string; reason: string | null }[]; next: number | null }>;
  /** The approval watcher: approved loads start; rejected or expired ones end. */
  advance(correlationId: string): Promise<number>;
  job(): JobHandler;
}

interface Resolved {
  source: { connectionId: string; object: ManifestObject; owningScopeId: string };
  target: { connectionId: string; object: ManifestObject; manifest: Manifest; owningScopeId: string; writesEnabled: boolean };
  identifier: string;
  reads: string[];
  via: Via;
  /** Records sent at once. */
  chunk: number;
  /** The target's identifier field, filled by the mapping, for an upsert. */
  targetId: string | undefined;
  /** ENG-558: the check run whose missing records are loaded, the source's side in it, and the field they are named by. */
  missing: { runId: string; side: number; field: string; numeric: boolean; partial: boolean } | undefined;
  /** ENG-559: the object type both systems' records belong to, its match keys by each system's field, and the target's identifier. */
  match: { typeId: string; versionId: string; found: 'update' | 'skip'; keys: { identityId: string; source: string; target: string }[]; targetIdentifier: string } | undefined;
}

export function createBulkLoads(deps: WriteBackDeps & { wake?: () => void }): BulkLoads {
  const pool = () => deps.databases.pool('control');

  /** The definition against both systems now, as the person asking. */
  async function resolve(ctx: Context, d: BulkLoadDefinition): Promise<Resolved> {
    const connections = await readConnections(deps, ctx.request, [d.from.connectionId, d.to.connectionId]);
    const source = connections.get(d.from.connectionId)!;
    const target = connections.get(d.to.connectionId)!;
    for (const c of [source, target]) {
      if (c.connection.status !== 'active') {
        throw new AppError('conflict', `${c.connection.name} is not active`, { code: 'load.connection_not_active', details: { connectionId: c.connection.id } });
      }
    }
    const sourceManifest = manifestForConnection(source.manifest, source.connection);
    const targetManifest = manifestForConnection(target.manifest, target.connection);
    const invalid = (path: string, message: string, code: string) => new AppError('validation', message, { code, details: { path: `definition.${path}` } });
    const sourceObject = sourceManifest.objects.find((o) => o.name === d.from.object);
    if (sourceObject === undefined) throw invalid('from.object', `${d.from.label} has no "${d.from.object}"`, 'load.object_unknown');
    const targetObject = targetManifest.objects.find((o) => o.name === d.to.object);
    if (targetObject === undefined) throw invalid('to.object', `${d.to.label} has no "${d.to.object}"`, 'load.object_unknown');
    const identifier = d.from.identifier ?? (sourceObject.identifier.length === 1 ? sourceObject.identifier[0]! : d.from.key);
    const missing = d.from.missing === undefined ? undefined : await missingOf(ctx, d, sourceObject);
    const match = d.match === undefined ? undefined : await matchOf(ctx, d, sourceObject, targetObject);
    const reads = [...new Set([d.from.key, identifier, ...mappingReads(d.mapping), ...d.from.filters.map((f) => f.field), ...(missing === undefined ? [] : [missing.field]),
      ...(match === undefined ? [] : match.keys.map((k) => k.source))])];
    for (const f of reads) {
      if (!sourceObject.fields.some((x) => x.name === f)) throw invalid('from', `${d.from.label} has no field "${f}" in ${d.from.object}`, 'load.field_unknown');
    }
    d.mapping.forEach((m, i) => {
      if (!targetObject.fields.some((x) => x.name === m.to)) throw invalid(`mapping.${i}.to`, `${d.to.label} has no field "${m.to}" in ${d.to.object}`, 'load.field_unknown');
    });
    // How the target takes them: its bulk interface where it declares one for the operation and its write test has
    // written, read back and removed a record through it on this version (D439); else its ordinary writes.
    const bulk = targetObject.writes?.bulk;
    const declared = bulk !== undefined && bulk.operations.includes(d.operation);
    const tested = declared && await inTransaction(pool(), ctx.request, async (db) => {
      const run = await conformanceRunRepo.latestWriteClass(db, d.to.connectionId, target.connection.manifestId);
      const tests = (Array.isArray(run?.results) ? run.results : []) as { id?: string; outcome?: string }[];
      return tests.some((t) => t.id === `write_verify_undo.bulk_create.${targetObject.name}` && t.outcome === 'passed');
    }, { readOnly: true });
    const via: Via = tested ? (bulk!.batch !== undefined ? 'batch' : 'job') : 'writes';
    if (via === 'writes' && targetObject.writes?.[d.operation] === undefined) {
      throw declared
        ? invalid('to', `${d.to.label}'s bulk interface has not passed its write test yet: run the write test on ${d.to.label}, then ask again`, 'load.bulk_untested')
        : invalid('operation', `${d.to.label} does not ${d.operation} ${d.to.object}`, 'load.target_cannot_write');
    }
    if (targetObject.writes?.risk === 'physical') throw invalid('to', 'a physical system is never loaded in bulk (47.7)', 'load.physical');
    const targetId = targetObject.identifier.length === 1 ? targetObject.identifier[0]! : undefined;
    if (d.operation === 'upsert' && (targetId === undefined || !d.mapping.some((m) => m.to === targetId))) {
      throw invalid('mapping', `an upsert fills ${d.to.label}'s identifier (${targetId ?? 'a single field'}) from each record`, 'load.upsert_identifier');
    }
    const chunk = via === 'batch' ? Math.min(bulk!.size, 1_000) : via === 'job' ? Math.min(bulk!.size, 10_000)
      : targetManifest.protocol.kind === 'sql' ? Math.min(targetObject.writes!.bounds.maxRows, 1_000) : Math.min(targetObject.writes!.bounds.maxRows, 200);
    // As the person asking: the source read, every field the load reads in full, the target written.
    const access = await deps.services.call(resolveAccess, {
      body: { connections: [d.from.connectionId, d.to.connectionId], fields: [...reads.map((path) => ({ connectionId: d.from.connectionId, path })),
        // ENG-559: the new system's match keys and identifier, read to find what is already there.
        ...(match === undefined ? [] : [...new Set([match.targetIdentifier, ...match.keys.map((k) => k.target)])].map((path) => ({ connectionId: d.to.connectionId, path })))] },
    }, callOptions(ctx));
    const of = (id: string) => access.connections.find((c) => c.id === id)?.access ?? 'none';
    if (access.decision !== 'allow' || of(d.from.connectionId) === 'none') {
      throw new AppError('forbidden', `you need to read ${d.from.label} to load from it`, { code: 'load.source_access_required' });
    }
    if (of(d.to.connectionId) !== 'write') throw new AppError('forbidden', `you need to write ${d.to.label} to load into it`, { code: 'load.target_access_required' });
    const hidden = access.fields.filter((f) => f.effect !== 'allow');
    if (hidden.length > 0) {
      throw new AppError('forbidden', 'a field the load reads is masked, redacted or withheld from you', {
        code: 'load.field_not_readable', details: { fields: [...new Set(hidden.map((f) => f.path))].slice(0, 20).join(', ') },
      });
    }
    return {
      source: { connectionId: d.from.connectionId, object: sourceObject, owningScopeId: source.connection.owningScopeId },
      target: { connectionId: d.to.connectionId, object: targetObject, manifest: targetManifest, owningScopeId: target.connection.owningScopeId, writesEnabled: target.connection.writesEnabled },
      identifier, reads, via, chunk, targetId, missing, match,
    };
  }

  /**
   * ENG-559: how a load finds what is already in the new system: the object type both systems' records belong to (resolvable,
   * the organisation's model), each of its match keys mapped in both, and the target's identifier; the target updating where
   * a record found there is to be updated.
   */
  async function matchOf(ctx: Context, d: BulkLoadDefinition, sourceObject: ManifestObject, targetObject: ManifestObject): Promise<NonNullable<Resolved['match']>> {
    const fail = (message: string, code: string) => new AppError('validation', message, { code, details: { path: 'definition.match' } });
    const manifest = await deps.services.call(getManifest, { query: {} }, callOptions(ctx));
    const holds = (t: (typeof manifest.objectTypes)[number], connectionId: string, object: string) =>
      t.contributingObjects.some((x) => x.connectionId === connectionId && x.sourceObject === object);
    const type = manifest.objectTypes.find((t) => t.status === 'active' && t.resolutionClass === 'resolvable'
      && holds(t, d.from.connectionId, d.from.object) && holds(t, d.to.connectionId, d.to.object));
    if (type === undefined) {
      throw fail(`no object type in your organisation model holds both ${d.from.label}'s ${d.from.object} and ${d.to.label}'s ${d.to.object}, so Silo cannot tell when a record is already there: add one, or load without matching`,
        'load.no_shared_type');
    }
    if (type.matchKeys.length === 0) throw fail(`${type.displayName} has no match key to find the same thing by`, 'load.no_match_keys');
    const fieldOf = (identityId: string, connectionId: string, object: string) => type.properties.find((p) => p.identityId === identityId)
      ?.mappings.find((m) => m.connectionId === connectionId && m.sourceObject === object)?.fieldPath;
    const keys = type.matchKeys.map((k) => ({
      identityId: k.propertyIdentityId, source: fieldOf(k.propertyIdentityId, d.from.connectionId, d.from.object), target: fieldOf(k.propertyIdentityId, d.to.connectionId, d.to.object),
      name: type.properties.find((p) => p.identityId === k.propertyIdentityId)?.displayName ?? 'a match key',
    }));
    for (const k of keys) {
      if (k.source === undefined || k.target === undefined || !sourceObject.fields.some((f) => f.name === k.source) || !targetObject.fields.some((f) => f.name === k.target)) {
        throw fail(`${type.displayName}'s ${k.name} is not read from both ${d.from.label} and ${d.to.label}, so the same thing cannot be found in both`, 'load.match_key_unmapped');
      }
    }
    if (d.match!.found === 'update' && targetObject.writes?.update === undefined) {
      throw fail(`${d.to.label} does not update ${d.to.object}: leave what is already there as it is, or load without matching`, 'load.target_cannot_update');
    }
    const targetIdentifier = type.contributingObjects.find((x) => x.connectionId === d.to.connectionId && x.sourceObject === d.to.object)!.identifierFieldPath;
    return {
      typeId: type.id, versionId: manifest.version.id, found: d.match!.found, targetIdentifier,
      keys: keys.map((k) => ({ identityId: k.identityId, source: k.source!, target: k.target! })),
    };
  }

  /** ENG-559: the Silo object each row is, by the type's match keys, as resolution finds it; undefined where it has no identifier. */
  async function resolveRows(ctx: Context, m: NonNullable<Resolved['match']>, connectionId: string, object: string, side: 'source' | 'target',
    rows: readonly { identifier: string; row: Record<string, unknown> }[]): Promise<(string | undefined)[]> {
    const ids: (string | undefined)[] = new Array<string | undefined>(rows.length).fill(undefined);
    const usable = rows.map((x, i) => ({ ...x, i })).filter((x) => x.identifier !== '');
    for (let at = 0; at < usable.length; at += 5_000) {
      const part = usable.slice(at, at + 5_000);
      const out = await deps.services.call(resolveRecords, { body: {
        objectTypeId: m.typeId, ontologyVersionId: m.versionId, properties: m.keys.map((k) => k.identityId),
        sources: [{ connectionId, sourceObject: object, rows: part.map((x) => ({
          identifier: x.identifier.slice(0, 1024), values: Object.fromEntries(m.keys.map((k) => [k.identityId, (x.row[k[side]] ?? null) as never])),
        })) }],
      } }, { ...callOptions(ctx), timeoutMs: 125_000 });
      for (const o of out.objects) for (const r of o.rows) ids[part[r.row]!.i] = o.siloObjectId;
    }
    return ids;
  }

  /** ENG-559: the new system read whole, in order of its identifier, and each record kept by the Silo object it is. */
  async function buildIndex(run: JobRun, l: BulkLoad, d: BulkLoadDefinition, m: NonNullable<Resolved['match']>): Promise<number> {
    const ctx = run.ctx;
    await run.stage('matching');
    await inTransaction(pool(), ctx.request, (db) => bulkLoadMatchRepo.clear(db, l.id));
    const fields = [...new Set([m.targetIdentifier, ...m.keys.map((k) => k.target)])];
    let after: string | number | undefined;
    let indexed = 0;
    for (;;) {
      run.signal.throwIfAborted();
      const out = await deps.services.call(readObject, { body: { connectionId: d.to.connectionId, reason: 'query', step: {
        object: d.to.object, fields, sort: [{ field: m.targetIdentifier, direction: 'asc' }], limit: INDEX_PAGE,
        filters: [{ field: m.targetIdentifier, op: 'is_not_null' }, ...(after === undefined ? [] : [{ field: m.targetIdentifier, op: 'gt' as const, value: after }])],
      } } }, { ...callOptions(ctx), timeoutMs: 125_000 });
      if (out.rows.length === 0) break;
      const rows = out.rows.map((row) => ({ identifier: text(row[m.targetIdentifier]), row }));
      const ids = await resolveRows(ctx, m, d.to.connectionId, d.to.object, 'target', rows);
      const pairs = rows.flatMap((x, i) => (ids[i] === undefined ? [] : [{ siloObjectId: ids[i]!, identifier: x.identifier.slice(0, 500) }]));
      indexed += await inTransaction(pool(), ctx.request, (db) => bulkLoadMatchRepo.insertMany(db, l.organisationId, l.id, pairs));
      const last = out.rows[out.rows.length - 1]![m.targetIdentifier];
      if (typeof last !== 'string' && typeof last !== 'number') throw new AppError('validation', 'the new system\'s identifier is not text or a number', { code: 'load.key_not_orderable' });
      after = last;
      if (out.rows.length < INDEX_PAGE) break;
    }
    return indexed;
  }

  /**
   * ENG-558: the check run a load takes its missing records from, read as the person asking: finished, of the check as it
   * is now, with this load's source among its old systems and its target as the new one. Its records are named by the
   * field the check named them by: the side's identifier, else the object's own single identifier, else the key.
   */
  async function missingOf(ctx: Context, d: BulkLoadDefinition, sourceObject: ManifestObject): Promise<NonNullable<Resolved['missing']>> {
    const fail = (message: string, code: string) => new AppError('validation', message, { code, details: { path: 'definition.from.missing' } });
    const run = await deps.services.call(getMigrationCheckRun, { params: { runId: d.from.missing!.checkRunId } }, callOptions(ctx));
    if (run.status !== 'completed') throw fail('the check has not finished that run: load from a run that has', 'load.check_run_not_done');
    const check = await deps.services.call(getMigrationCheck, { params: { checkId: run.checkId } }, callOptions(ctx));
    if (check.version !== run.checkVersion) throw fail('the check has changed since that run: run it again, then load from the new run', 'load.check_changed');
    const side = check.definition.from.findIndex((x) => x.connectionId === d.from.connectionId && x.object === d.from.object);
    if (side < 0) throw fail(`the check does not compare ${d.from.label}'s ${d.from.object}`, 'load.check_side_unknown');
    if (check.definition.to.connectionId !== d.to.connectionId || check.definition.to.object !== d.to.object) {
      throw fail(`the check compares with another system than ${d.to.label}'s ${d.to.object}`, 'load.check_target_differs');
    }
    const named = check.definition.from[side]!;
    const field = named.identifier ?? (sourceObject.identifier.length === 1 ? sourceObject.identifier[0]! : named.key);
    const type = sourceObject.fields.find((f) => f.name === field)?.type;
    return { runId: run.id, side, field, numeric: type === 'number' || type === 'integer', partial: run.differencesFound > run.differencesKept };
  }

  /**
   * ENG-557: a withdrawal's target, as the person asking: active, its object there and deleting (never a physical system),
   * and theirs to write. The source is not read.
   */
  async function resolveTarget(ctx: Context, d: BulkLoadDefinition): Promise<{ target: Resolved['target']; chunk: number }> {
    const target = (await readConnections(deps, ctx.request, [d.to.connectionId])).get(d.to.connectionId)!;
    if (target.connection.status !== 'active') {
      throw new AppError('conflict', `${target.connection.name} is not active`, { code: 'load.connection_not_active', details: { connectionId: target.connection.id } });
    }
    const manifest = manifestForConnection(target.manifest, target.connection);
    const object = manifest.objects.find((o) => o.name === d.to.object);
    if (object === undefined) throw new AppError('validation', `${d.to.label} has no "${d.to.object}"`, { code: 'load.object_unknown' });
    if (object.writes?.delete === undefined) {
      throw new AppError('validation', `${d.to.label} does not delete ${d.to.object}, so what the load created stays there`, { code: 'load.target_cannot_delete' });
    }
    if (object.writes.risk === 'physical') throw new AppError('validation', 'a physical system is never written in bulk (47.7)', { code: 'load.physical' });
    const access = await deps.services.call(resolveAccess, { body: { connections: [d.to.connectionId] } }, callOptions(ctx));
    if (access.decision !== 'allow' || access.connections.find((c) => c.id === d.to.connectionId)?.access !== 'write') {
      throw new AppError('forbidden', `you need to write ${d.to.label} to withdraw what was loaded into it`, { code: 'load.target_access_required' });
    }
    const chunk = manifest.protocol.kind === 'sql' ? Math.min(object.writes.bounds.maxRows, 1_000) : Math.min(object.writes.bounds.maxRows, 200);
    return {
      target: { connectionId: d.to.connectionId, object, manifest, owningScopeId: target.connection.owningScopeId, writesEnabled: target.connection.writesEnabled }, chunk,
    };
  }

  /** ENG-558: the next identifiers the check found missing from the source's side, after a difference, at most size. */
  async function missingAfter(ctx: Context, r: Resolved, after: number, size: number): Promise<{ ids: string[]; last: number; done: boolean }> {
    const m = r.missing!;
    const ids: string[] = [];
    let last = after;
    for (;;) {
      const out = await deps.services.call(listMigrationCheckDifferences, {
        params: { runId: m.runId }, query: { kind: 'only_old', after: last, limit: 1_000 },
      }, callOptions(ctx));
      for (const x of out.differences) {
        if (ids.length === size) return { ids, last, done: false };
        last = x.seq;
        if (x.side === m.side) ids.push(x.identifier);
      }
      if (out.next === null) return { ids, last, done: true };
      if (ids.length === size) return { ids, last, done: false };
    }
  }

  /** ENG-558: the source's records by these identifiers, within the load's filters, read a list at a time. */
  async function byIdentifiers(ctx: Context, d: BulkLoadDefinition, r: Resolved, ids: readonly string[]) {
    const m = r.missing!;
    const rows: Record<string, unknown>[] = [];
    for (let i = 0; i < ids.length; i += IN_LIST) {
      const list = ids.slice(i, i + IN_LIST).map((id) => (m.numeric && Number.isFinite(Number(id)) ? Number(id) : id));
      const out = await deps.services.call(readObject, {
        body: { connectionId: d.from.connectionId, reason: 'query', step: { object: d.from.object, fields: r.reads,
          filters: [...d.from.filters, { field: m.field, op: 'in', value: list }], limit: list.length } },
      }, { ...callOptions(ctx), timeoutMs: 125_000 });
      rows.push(...out.rows);
    }
    return rows;
  }

  const definitionOf = (l: BulkLoad): BulkLoadDefinition => bulkLoadDefinition.parse(l.definition);
  const progressOf = (l: BulkLoad): Progress => ({ read: 0, sent: 0, applied: 0, failed: 0, unknown: 0, ...(l.progress as Partial<Progress>) });

  function view(l: BulkLoad, withdrawal: BulkLoad | undefined = undefined): BulkLoadView {
    const p = progressOf(l);
    return {
      withdraws: l.withdrawsLoadId, created: p.created ?? 0,
      withdrawal: withdrawal === undefined ? null : { id: withdrawal.id, status: withdrawal.status },
      id: l.id, name: l.name, definition: definitionOf(l), status: l.status, stage: l.stage, via: p.via ?? 'writes',
      recordsCounted: l.recordsCounted === null ? null : Number(l.recordsCounted),
      progress: { read: p.read, sent: p.sent, applied: p.applied, failed: p.failed, unknown: p.unknown },
      approvalChainId: l.approvalChainId, documentHash: l.recordsCounted === null ? null : bulkLoadDocument(l, Number(l.recordsCounted)).toString('hex'),
      missing: l.withdrawsLoadId !== null || definitionOf(l).from.missing === undefined ? null : { gone: p.gone ?? 0, partial: p.partial ?? false },
      matched: l.withdrawsLoadId !== null || definitionOf(l).match === undefined ? null : { indexed: p.indexed ?? 0, updated: p.updated ?? 0, skipped: p.skipped ?? 0 },
      outcomesKept: l.outcomesKept, failureCode: l.failureCode, checkRunId: l.checkRunId, requestedBy: l.requestedBy,
      createdAt: l.createdAt, startedAt: l.startedAt, finishedAt: l.finishedAt,
    };
  }

  /** A load the person may see: they read both systems; otherwise not found. */
  async function visible(ctx: Context, loadId: string): Promise<BulkLoad> {
    const load = await inTransaction(pool(), ctx.request, (db) => bulkLoadRepo.findById(db, loadId), { readOnly: true });
    if (load === undefined || !(await reads(ctx, [load.sourceConnectionId, load.targetConnectionId]))) {
      throw new AppError('not_found', 'no such bulk load', { code: 'load.not_found' });
    }
    return load;
  }

  async function reads(ctx: Context, ids: readonly string[]): Promise<boolean> {
    const access = await deps.services.call(resolveAccess, { body: { connections: [...new Set(ids)] } }, callOptions(ctx));
    return access.decision === 'allow' && access.connections.every((c) => c.access !== 'none');
  }

  const event = (load: BulkLoad, request: RequestContext, correlationId: string) => ({
    organisationId: load.organisationId, correlationId, request, service: 'actions' as const, resource: { type: 'bulk_load' as const, id: load.id },
  });

  /** Asks the target system for the records of a page: in key order, from the last key loaded. */
  async function page(ctx: Context, d: BulkLoadDefinition, r: Resolved, after: string | number | undefined, size: number) {
    const filters: StepFilter[] = [...d.from.filters, { field: d.from.key, op: 'is_not_null' },
      ...(after === undefined ? [] : [{ field: d.from.key, op: 'gte' as const, value: after }])];
    const out = await deps.services.call(readObject, {
      body: { connectionId: d.from.connectionId, reason: 'query', step: { object: d.from.object, fields: r.reads, filters, sort: [{ field: d.from.key, direction: 'asc' }], limit: size } },
    }, { ...callOptions(ctx), timeoutMs: 125_000 });
    return out.rows;
  }

  /** Counts the source, then asks for approval under the target's policy: the chain names the load and the target. */
  async function countAndAsk(run: JobRun, load: BulkLoad): Promise<BulkLoad> {
    const ctx = run.ctx;
    const d = definitionOf(load);
    // ENG-557: a withdrawal counts what its load created; a load, its source.
    const withdrawing = load.withdrawsLoadId !== null;
    const r = withdrawing ? undefined : await resolve(ctx, d);
    const target = r?.target ?? (await resolveTarget(ctx, d)).target;
    await run.stage('counting');
    const count = async (filters: StepFilter[]) => {
      const out = await deps.services.call(readObject, {
        body: { connectionId: d.from.connectionId, reason: 'query', step: { object: d.from.object, filters, aggregate: { groupBy: [], measures: [{ fn: 'count', as: 'n' }] } } },
      }, { ...callOptions(ctx), timeoutMs: 125_000 });
      return Number(out.rows[0]?.['n'] ?? 0);
    };
    // ENG-558: what the check found missing from this source, as many as it kept (at most 100,000); else the source's records.
    let missingCount = 0;
    if (r?.missing !== undefined) {
      for (let after = -1; ;) {
        const got = await missingAfter(ctx, r, after, 10_000);
        missingCount += got.ids.length;
        if (got.done) break;
        after = got.last;
      }
    }
    const records = r === undefined ? await inTransaction(pool(), ctx.request, (db) => bulkLoadCreatedRepo.count(db, load.withdrawsLoadId!), { readOnly: true })
      : r.missing !== undefined ? missingCount : await count([...d.from.filters, { field: d.from.key, op: 'is_not_null' }]);
    const noKey = r === undefined || r.missing !== undefined ? 0 : await count([...d.from.filters, { field: d.from.key, op: 'is_null' }]);
    return inTransaction(pool(), ctx.request, async (db) => {
      const live = (await bulkLoadRepo.findById(db, load.id))!;
      if (live.status !== 'counting') return live;
      const [policies, floors, markings] = [await approvalPolicyRepo.listLive(db), await policyFloorRepo.listLive(db),
        await resourceMarkingRepo.markingsFor(db, 'connection', [d.to.connectionId])];
      const resolution = resolvePolicies({
        connections: [{ id: d.to.connectionId, owningScopeId: target.owningScopeId }], policies: policies.map(policyRow),
        floors: floors.map((f) => ({ id: f.id, connectionId: f.connectionId, minimumApprovals: f.minimumApprovals, minimumQualification: f.minimumQualification,
          riskClass: f.riskClass, unwaivableMarkings: f.unwaivableMarkings })),
        rowCount: Math.max(records, 1), riskClass: 'bulk', markings: new Set(markings.map((m) => m.markingId)),
      });
      const slots = allocateSlots(resolution.conditions);
      const chainId = uuidv7();
      const now = new Date();
      const approved = slots.length === 0;
      await approvalChainRepo.insert(db, {
        id: chainId, organisationId: load.organisationId, subjectKind: 'bulk_load', bulkLoadId: load.id, requesterMembershipId: load.requestedBy, riskClass: 'bulk',
        policySnapshot: {
          conditions: storedConditions(resolution.conditions), sequential: resolution.sequential, policies: resolution.policyIds, floors: resolution.floorIds,
          riskClass: 'bulk', rowCount: records, expiryHours: resolution.expiryHours, markings: [...new Set(markings.map((m) => m.markingId))].sort(), subject: 'bulk_load',
          ...(resolution.overrides.length > 0 ? { override: resolution.overrides } : {}),
        } as never,
        floorOverrodePolicy: resolution.overrides.length > 0, diffHash: bulkLoadDocument(live, records), approvalsRequired: slots.length,
        status: approved ? 'approved' : 'pending',
        expiresAt: new Date(now.getTime() + resolution.expiryHours * 3_600_000).toISOString(), ...(approved ? { closedAt: now.toISOString() } : {}),
      });
      let sequence = 0;
      for (const rule of slots) {
        sequence += 1;
        const condition = resolution.conditions.find((c) => c.id === rule)!;
        await approvalStepRepo.insert(db, {
          id: uuidv7(), organisationId: load.organisationId, chainId, sequence: resolution.sequential ? sequence : null, qualifyingRule: rule,
          qualifyingRoleId: condition.qualifyingRoleId, offeredAt: !resolution.sequential || sequence === 1 ? now.toISOString() : null,
        });
      }
      await approvalChainConnectionRepo.insert(db, { id: uuidv7(), organisationId: load.organisationId, chainId, connectionId: d.to.connectionId });
      const updated = (await bulkLoadRepo.update(db, load.id, {
        status: approved ? 'approved' : 'awaiting_approval', stage: null, recordsCounted: String(records), approvalChainId: chainId,
        progress: { ...progressOf(live), noKey, ...(r?.missing === undefined ? {} : { partial: r.missing.partial }) } as never,
      }))!;
      await recordActionEvent(db, { ...event(load, ctx.request, ctx.correlationId), event: 'bulk_load_requested',
        detail: { records, approvals_required: slots.length, via: r?.via ?? 'writes', ...(withdrawing ? { withdraws: load.withdrawsLoadId } : {}) } });
      return updated;
    });
  }

  /** The load's work, from where it got: a page read, mapped, sent, its outcomes kept, its place kept; until the source is done. */
  async function load(run: JobRun, loaded: BulkLoad): Promise<void> {
    const ctx = run.ctx;
    const d = definitionOf(loaded);
    const r = await resolve(ctx, d);
    if (!r.target.writesEnabled) throw new AppError('forbidden', `${d.to.label} has not earned writes`, { code: 'write.not_enabled' });
    let current = loaded;
    if (current.status === 'approved') {
      current = await inTransaction(pool(), ctx.request, async (db) => {
        const l = (await bulkLoadRepo.update(db, loaded.id, { status: 'running', startedAt: loaded.startedAt ?? new Date().toISOString() }))!;
        await recordActionEvent(db, { ...event(l, ctx.request, ctx.correlationId), event: 'bulk_load_started', detail: { records: Number(l.recordsCounted ?? 0) } });
        return l;
      });
    }
    let cursor = (current.cursor ?? {}) as Cursor;
    let progress = progressOf(current);
    let kept = current.outcomesKept;
    const bulkObject = r.target.object;
    const wait = bulkObject.writes?.bulk?.job?.wait;

    /** Keeps outcomes and where it got, in one transaction. */
    const record = async (outcomes: { identifier: string; outcome: 'applied' | 'failed' | 'unknown'; reason: string | null; created?: string | null; updated?: boolean }[],
      next: Cursor) => {
      const missed = outcomes.filter((o) => o.outcome !== 'applied');
      // ENG-557: what a load that creates made, by the target's identifiers, for its withdrawal (an upsert's may have been there;
      // ENG-559: a record found already there and updated is not one it made).
      const made = d.operation === 'create' ? outcomes.filter((o) => o.outcome === 'applied' && o.updated !== true) : [];
      const named = made.flatMap((o) => (typeof o.created === 'string' && o.created !== '' ? [o.created.slice(0, 500)] : []));
      const createdBefore = progress.created ?? 0;
      progress = {
        ...progress, sent: progress.sent + outcomes.length, applied: progress.applied + (outcomes.length - missed.length),
        failed: progress.failed + missed.filter((o) => o.outcome === 'failed').length, unknown: progress.unknown + missed.filter((o) => o.outcome === 'unknown').length,
        created: createdBefore + named.length, unnamed: (progress.unnamed ?? 0) + (made.length - named.length),
      };
      const room = Math.max(0, MAX_OUTCOMES - kept);
      const keep = missed.slice(0, room).map((o) => ({ outcome: o.outcome as 'failed' | 'unknown', identifier: o.identifier.slice(0, 500), reason: o.reason?.slice(0, 500) ?? null }));
      await inTransaction(pool(), ctx.request, async (db) => {
        const added = await bulkLoadOutcomeRepo.insertMany(db, current.organisationId, current.id, kept, keep);
        kept += added;
        await bulkLoadCreatedRepo.insertMany(db, current.organisationId, current.id, createdBefore, named);
        await bulkLoadRepo.update(db, current.id, { cursor: next as never, progress: progress as never, outcomesKept: kept });
      });
      cursor = next;
    };

    // A job the target was still running when the load stopped: waited on and read, never started again.
    const finishJob = async (pending: NonNullable<Cursor['pending']>) => {
      await run.stage('waiting');
      for (let n = 0; ; n++) {
        const state = await deps.services.call(bulkWrite, { body: { step: 'check', connectionId: d.to.connectionId, object: d.to.object, job: pending.job } },
          { ...callOptions(ctx), timeoutMs: 260_000 });
        if (state.state !== 'running') break;
        if (n >= (wait?.maxAttempts ?? 720)) throw new AppError('timeout', 'the target\'s job did not finish in time; its records are unknown', { code: 'load.job_timed_out' });
        await sleep((wait?.intervalSeconds ?? 5) * 1000, run.signal).catch(() => undefined);
        run.signal.throwIfAborted();
      }
      const results = await deps.services.call(bulkWrite, { body: { step: 'results', connectionId: d.to.connectionId, object: d.to.object, job: pending.job } },
        { ...callOptions(ctx), timeoutMs: 260_000 });
      const by = new Map(results.outcomes.map((o) => [o.ref, o]));
      await record(pending.refs.map(([ref, identifier]) => {
        const o = by.get(ref);
        return { identifier, outcome: o?.outcome ?? 'unknown', reason: o?.error ?? null, created: o?.identifier ?? null };
      }), pending.next ?? { after: pending.after!, atKey: pending.atKey ?? [] });
    };
    if (cursor.pending !== undefined) await finishJob(cursor.pending);
    // ENG-559: what is already in the new system, read and resolved once as it starts (again after a stop before it was done).
    if (r.match !== undefined && progress.indexDone !== true) {
      const indexed = await buildIndex(run, current, d, r.match);
      progress = { ...progress, indexed, indexDone: true };
      await inTransaction(pool(), ctx.request, (db) => bulkLoadRepo.update(db, current.id, { progress: progress as never }));
    }

    type Outgoing = { identifier: string; ref: string; values: Record<string, unknown>; target?: string };
    const outgoing = (rows: readonly Record<string, unknown>[]): Outgoing[] => rows.map((row) => {
      const identifier = text(row[r.identifier]) || text(row[d.from.key]);
      const values = mapRecord(d.mapping, row);
      return { identifier, ref: refOf(identifier), values, ...(r.targetId !== undefined && d.operation === 'upsert' ? { target: text(values[r.targetId]) } : {}) };
    });

    /** A page sent through the target's batch requests, an import job it runs, or its ordinary writes; then where the load is, kept. */
    const send = async (records: Outgoing[], next: Cursor) => {
      const bodyOf = (x: Outgoing) => ({ ref: x.ref, values: x.values as never, ...(x.target !== undefined ? { identifier: x.target } : {}) });
      if (r.via === 'batch') {
        const out = await deps.services.call(bulkWrite, {
          body: { step: 'batch', connectionId: d.to.connectionId, object: d.to.object, operation: d.operation, records: records.map(bodyOf) },
        }, { ...callOptions(ctx), timeoutMs: 260_000 });
        const by = new Map(out.outcomes.map((o) => [o.ref, o]));
        await record(records.map((x) => ({
          identifier: x.identifier, outcome: by.get(x.ref)?.outcome ?? 'unknown', reason: by.get(x.ref)?.error ?? null, created: by.get(x.ref)?.identifier ?? null,
        })), next);
      } else if (r.via === 'job') {
        const started = await deps.services.call(bulkWrite, {
          body: { step: 'start', connectionId: d.to.connectionId, object: d.to.object, operation: d.operation, records: records.map(bodyOf) },
        }, { ...callOptions(ctx), timeoutMs: 260_000 });
        const refused = new Map(started.outcomes.map((o) => [o.ref, o]));
        const pending = { job: started.job!, refs: records.filter((x) => !refused.has(x.ref)).map((x): [string, string] => [x.ref, x.identifier]), next };
        // Kept before waiting: a restart waits on this job, never starts another for these records.
        await record(records.filter((x) => refused.has(x.ref)).map((x) => ({ identifier: x.identifier, outcome: 'failed' as const, reason: refused.get(x.ref)!.error })),
          { ...cursor, pending });
        await finishJob(pending);
        await run.stage('loading');
      } else {
        await record(await throughWrites(ctx, current, d, records), next);
      }
    };

    /**
     * A page delivered: sent as it is, or (ENG-559) its records resolved first, those already in the new system updated
     * there or left as they are, and the rest sent to be created.
     */
    const deliver = async (rows: readonly Record<string, unknown>[], next: Cursor) => {
      const m = r.match;
      if (m === undefined) return send(outgoing(rows), next);
      const records = outgoing(rows);
      const ids = await resolveRows(ctx, m, d.from.connectionId, d.from.object, 'source', records.map((x, i) => ({ identifier: x.identifier, row: rows[i]! })));
      const known = await inTransaction(pool(), ctx.request, (db) => bulkLoadMatchRepo.lookup(db, current.id, ids.filter((x): x is string => x !== undefined)),
        { readOnly: true });
      const there: Outgoing[] = [];
      const fresh: Outgoing[] = [];
      records.forEach((x, i) => {
        const target = ids[i] === undefined ? undefined : known.get(ids[i]!);
        if (target === undefined) fresh.push(x);
        else there.push({ ...x, target });
      });
      if (there.length > 0 && m.found === 'skip') progress = { ...progress, skipped: (progress.skipped ?? 0) + there.length };
      if (there.length > 0 && m.found === 'update') {
        const outcomes = await throughWrites(ctx, current, d, there, 'update_partial');
        progress = { ...progress, updated: (progress.updated ?? 0) + outcomes.filter((o) => o.outcome === 'applied').length };
        // Kept before the page's new records are sent: a restart updates these again (the same values), never creates them.
        await record(outcomes.map((o) => ({ ...o, created: null, updated: true })), fresh.length === 0 ? next : cursor);
      }
      if (fresh.length > 0) await send(fresh, next);
      else if (m.found === 'skip' || there.length === 0) await record([], next);
    };

    await run.stage('loading');
    if (r.missing !== undefined) {
      // ENG-558: the check's missing records, a page of identifiers at a time, from the last difference sent.
      for (;;) {
        run.signal.throwIfAborted();
        const got = await missingAfter(ctx, r, cursor.seq ?? -1, r.chunk);
        if (got.ids.length === 0) break;
        const rows = await byIdentifiers(ctx, d, r, got.ids);
        progress = { ...progress, read: progress.read + rows.length, gone: (progress.gone ?? 0) + Math.max(0, got.ids.length - rows.length) };
        if (rows.length === 0) await record([], { seq: got.last });
        else await deliver(rows, { seq: got.last });
        if (got.done) break;
      }
    } else {
      for (;;) {
        run.signal.throwIfAborted();
        const from = cursor.after;
        const atKey = new Set(cursor.atKey ?? []);
        // Asked for a page more than the records already sent at the last key, so a full page is left once they are skipped.
        const asked = r.chunk + atKey.size;
        const rows = await page(ctx, d, r, from, asked);
        const fresh = rows.filter((row) => !(row[d.from.key] === from && atKey.has(text(row[r.identifier]))));
        if (fresh.length === 0) break;
        const batch = fresh.slice(0, r.chunk);
        const last = batch[batch.length - 1]![d.from.key];
        if (typeof last !== 'string' && typeof last !== 'number') throw new AppError('validation', 'the key is not text or a number', { code: 'load.key_not_orderable' });
        // Where the next page starts: this page's last key, and every record of that key already sent.
        const sameKey = [...(last === from ? atKey : []), ...batch.filter((row) => row[d.from.key] === last).map((row) => text(row[r.identifier]))];
        if (sameKey.length > MAX_AT_KEY) throw new AppError('validation', 'more records share one key than a load can tell apart', { code: 'load.key_shared_too_widely' });
        progress = { ...progress, read: progress.read + batch.length };
        await deliver(batch, { after: last, atKey: [...new Set(sameKey)] });
        // The source gave fewer than asked, and every record it gave is sent: it has no more.
        if (rows.length < asked && fresh.length === batch.length) break;
      }
    }
    // Done: counted, kept, and the check named, as the person who asked.
    let checkRunId: string | null = null;
    if (d.checkId !== undefined) {
      try {
        const asker = { request: ctx.request, correlationId: ctx.correlationId };
        checkRunId = (await deps.services.call(runMigrationCheck, { params: { checkId: d.checkId } }, { ...asker, idempotencyKey: `${current.id}.check` })).id;
      } catch (error) {
        if (!isAppError(error)) throw error;
        deps.logger.failure('the migration check named by a load could not be run', error, { event: 'load.check_not_run' });
      }
    }
    await inTransaction(pool(), ctx.request, async (db) => {
      const l = (await bulkLoadRepo.update(db, current.id, {
        status: 'completed', stage: null, finishedAt: new Date().toISOString(), cursor: null, ...(checkRunId === null ? {} : { checkRunId }),
      }))!;
      await recordActionEvent(db, { ...event(l, ctx.request, ctx.correlationId), event: 'bulk_load_completed',
        detail: { read: progress.read, applied: progress.applied, failed: progress.failed, unknown: progress.unknown, check_run_id: checkRunId } });
    });
  }

  /**
   * ENG-557: a withdrawal's work, from where it got: the records its load created, a page at a time in the order they were
   * created, each deleted through the target's own delete; what was not deleted for certain kept with why.
   */
  async function withdrawRun(run: JobRun, loaded: BulkLoad): Promise<void> {
    const ctx = run.ctx;
    const d = definitionOf(loaded);
    const t = await resolveTarget(ctx, d);
    if (!t.target.writesEnabled) throw new AppError('forbidden', `${d.to.label} has not earned writes`, { code: 'write.not_enabled' });
    let current = loaded;
    if (current.status === 'approved') {
      current = await inTransaction(pool(), ctx.request, async (db) => {
        const l = (await bulkLoadRepo.update(db, loaded.id, { status: 'running', startedAt: loaded.startedAt ?? new Date().toISOString() }))!;
        await recordActionEvent(db, { ...event(l, ctx.request, ctx.correlationId), event: 'bulk_load_started',
          detail: { records: Number(l.recordsCounted ?? 0), withdraws: l.withdrawsLoadId } });
        return l;
      });
    }
    let cursor = (current.cursor ?? {}) as Cursor;
    let progress = progressOf(current);
    let kept = current.outcomesKept;
    await run.stage('withdrawing');
    for (;;) {
      run.signal.throwIfAborted();
      const rows = await inTransaction(pool(), ctx.request, (db) => bulkLoadCreatedRepo.page(db, current.withdrawsLoadId!, cursor.seq ?? -1, t.chunk), { readOnly: true });
      if (rows.length === 0) break;
      const outcomes = await throughWrites(ctx, current, d, rows.map((x) => ({ identifier: x.identifier, ref: refOf(x.identifier), values: {}, target: x.identifier })), 'delete');
      const missed = outcomes.filter((o) => o.outcome !== 'applied');
      progress = {
        ...progress, read: progress.read + rows.length, sent: progress.sent + outcomes.length, applied: progress.applied + (outcomes.length - missed.length),
        failed: progress.failed + missed.filter((o) => o.outcome === 'failed').length, unknown: progress.unknown + missed.filter((o) => o.outcome === 'unknown').length,
      };
      const next: Cursor = { seq: Number(rows[rows.length - 1]!.seq) };
      const keep = missed.slice(0, Math.max(0, MAX_OUTCOMES - kept))
        .map((o) => ({ outcome: o.outcome as 'failed' | 'unknown', identifier: o.identifier.slice(0, 500), reason: o.reason?.slice(0, 500) ?? null }));
      await inTransaction(pool(), ctx.request, async (db) => {
        kept += await bulkLoadOutcomeRepo.insertMany(db, current.organisationId, current.id, kept, keep);
        await bulkLoadRepo.update(db, current.id, { cursor: next as never, progress: progress as never, outcomesKept: kept });
      });
      cursor = next;
    }
    await inTransaction(pool(), ctx.request, async (db) => {
      const l = (await bulkLoadRepo.update(db, current.id, { status: 'completed', stage: null, finishedAt: new Date().toISOString(), cursor: null }))!;
      await recordActionEvent(db, { ...event(l, ctx.request, ctx.correlationId), event: 'bulk_load_completed',
        detail: { withdraws: l.withdrawsLoadId, deleted: progress.applied, failed: progress.failed, unknown: progress.unknown } });
    });
  }

  /** A page through the target's ordinary writes: one plan, a SQL target's in one transaction under a signed grant. */
  async function throughWrites(ctx: Context, l: BulkLoad, d: BulkLoadDefinition,
    records: { identifier: string; ref: string; values: Record<string, unknown>; target?: string }[],
    operation: 'create' | 'upsert' | 'delete' | 'update_partial' = d.operation) {
    const keyOf = (ref: string) => `L${createHash('sha256').update(`${l.id}:${ref}`).digest('hex').slice(0, 40)}`;
    const plan = {
      connectionId: d.to.connectionId, object: d.to.object, at: new Date().toISOString(),
      operations: records.map((x) => ({
        key: keyOf(x.ref), operation, values: (operation === 'delete' ? {} : x.values) as never, prior: null,
        ...(operation === 'create' ? {} : { identifier: x.target! }),
      })),
    };
    try {
      const prepared = await deps.services.call(prepareWrites, { body: plan }, callOptions(ctx));
      const grant = prepared.grantRequired ? deps.grants?.sign({
        organisationId: l.organisationId, actionId: l.id, actionKind: 'bulk_load', connectionId: d.to.connectionId, object: d.to.object,
        statements: prepared.statements!, payloadSha256: prepared.payloadSha256!,
      }) : undefined;
      if (prepared.grantRequired && grant === undefined) {
        throw new AppError('configuration', 'this cell has no execution grant key: writes through the Silo Agent cannot be signed', { code: 'write.grant_unavailable' });
      }
      const out = await deps.services.call(writeRecords, { body: { ...plan, ...(grant === undefined ? {} : { grant }) } }, callOptions(ctx));
      const by = new Map(out.results.map((x) => [x.key, x]));
      return records.map((x) => {
        const result = by.get(keyOf(x.ref));
        return { identifier: x.identifier, outcome: result?.outcome === 'applied' ? 'applied' as const : result?.outcome === 'failed' ? 'failed' as const : 'unknown' as const,
          reason: result?.error?.code ?? null, created: result?.identifier ?? null };
      });
    } catch (error) {
      if (!isAppError(error)) throw error;
      // The target refused the page as a whole before writing it (a bound, writes withdrawn): each record failed with why.
      if (['validation', 'forbidden', 'bounds', 'conflict'].includes(error.category)) {
        return records.map((x) => ({ identifier: x.identifier, outcome: 'failed' as const, reason: error.code }));
      }
      throw error;
    }
  }

  return {
    async create(ctx, input) {
      const { organisationId, membershipId } = memberOf(ctx, 'A bulk load');
      const r = await resolve(ctx, input.definition);
      await demand(deps, ctx, 'mutation.propose', r.target.owningScopeId, 'action.not_permitted');
      if (!r.target.writesEnabled) {
        throw new AppError('forbidden', `${input.definition.to.label} has not earned writes yet: run its write test first`, { code: 'write.not_enabled' });
      }
      const row = await inTransaction(pool(), ctx.request, async (db) => {
        const id = uuidv7();
        await bulkLoadRepo.insert(db, {
          id, organisationId, name: input.name, definition: input.definition as never, sourceConnectionId: input.definition.from.connectionId,
          targetConnectionId: input.definition.to.connectionId, checkId: input.definition.checkId ?? null, requestedBy: membershipId,
          progress: { via: r.via, read: 0, sent: 0, applied: 0, failed: 0, unknown: 0 } as never,
        });
        const job = await enqueueJob(db, ctx.request, { kind: JOB_KIND, service: 'actions', subject: { loadId: id } });
        return (await bulkLoadRepo.update(db, id, { backgroundJobId: job.id }))!;
      });
      deps.wake?.();
      return view(row);
    },

    async preview(ctx, definition) {
      const r = await resolve(ctx, definition);
      const rows = r.missing === undefined ? await page(ctx, definition, r, undefined, 5)
        : await byIdentifiers(ctx, definition, r, (await missingAfter(ctx, r, -1, 5)).ids);
      return {
        via: r.via,
        records: rows.map((row) => ({ identifier: text(row[r.identifier]) || text(row[definition.from.key]), values: mapRecord(definition.mapping, row) as Record<string, never> })),
      };
    },

    async list(ctx) {
      const loads = await inTransaction(pool(), ctx.request, (db) => bulkLoadRepo.list(db, 200), { readOnly: true });
      if (loads.length === 0) return [];
      const access = await deps.services.call(resolveAccess, { body: { connections: [...new Set(loads.flatMap((l) => [l.sourceConnectionId, l.targetConnectionId]))].slice(0, 500) } },
        callOptions(ctx));
      const readable = new Set(access.decision === 'allow' ? access.connections.filter((c) => c.access !== 'none').map((c) => c.id) : []);
      return loads.filter((l) => readable.has(l.sourceConnectionId) && readable.has(l.targetConnectionId)).map((l) => view(l));
    },

    async get(ctx, loadId) {
      const l = await visible(ctx, loadId);
      const withdrawal = await inTransaction(pool(), ctx.request, (db) => bulkLoadRepo.withdrawalOf(db, loadId), { readOnly: true });
      return view(l, withdrawal);
    },

    async withdraw(ctx, loadId) {
      const { organisationId, membershipId } = memberOf(ctx, 'Withdrawing a bulk load');
      const original = await visible(ctx, loadId);
      const d = definitionOf(original);
      if (original.withdrawsLoadId !== null) throw new AppError('conflict', 'a withdrawal is not itself withdrawn', { code: 'load.not_withdrawable' });
      if (d.operation !== 'create') {
        throw new AppError('conflict', 'only a load that created records is withdrawn: an upsert may have changed records that were there before it', { code: 'load.not_withdrawable' });
      }
      if (!['completed', 'cancelled', 'failed'].includes(original.status)) {
        throw new AppError('conflict', 'a load is withdrawn once it has stopped', { code: 'load.still_running', details: { status: original.status } });
      }
      const t = await resolveTarget(ctx, d);
      await demand(deps, ctx, 'mutation.propose', t.target.owningScopeId, 'action.not_permitted');
      if (!t.target.writesEnabled) throw new AppError('forbidden', `${d.to.label} has not earned writes`, { code: 'write.not_enabled' });
      const row = await inTransaction(pool(), ctx.request, async (db) => {
        if (await bulkLoadRepo.withdrawalOf(db, original.id) !== undefined) {
          throw new AppError('conflict', 'it is being withdrawn already, or was', { code: 'load.already_withdrawn' });
        }
        if (await bulkLoadCreatedRepo.count(db, original.id) === 0) {
          throw new AppError('conflict', 'it created nothing Silo can name in the new system, so there is nothing to withdraw', { code: 'load.nothing_to_withdraw' });
        }
        const id = uuidv7();
        await bulkLoadRepo.insert(db, {
          id, organisationId, name: `Withdraw: ${original.name}`.slice(0, 200), definition: original.definition, sourceConnectionId: original.sourceConnectionId,
          targetConnectionId: original.targetConnectionId, checkId: null, requestedBy: membershipId, withdrawsLoadId: original.id,
          progress: { via: 'writes', read: 0, sent: 0, applied: 0, failed: 0, unknown: 0 } as never,
        });
        const job = await enqueueJob(db, ctx.request, { kind: JOB_KIND, service: 'actions', subject: { loadId: id } });
        return (await bulkLoadRepo.update(db, id, { backgroundJobId: job.id }))!;
      });
      deps.wake?.();
      return view(row);
    },

    async start(ctx, loadId) {
      const { membershipId } = memberOf(ctx, 'Starting a bulk load');
      const load = await visible(ctx, loadId);
      if (load.requestedBy !== membershipId) {
        const scope = (await readConnections(deps, ctx.request, [load.targetConnectionId])).get(load.targetConnectionId)!.connection.owningScopeId;
        await demand(deps, ctx, 'mutation.execute', scope, 'action.not_permitted');
      }
      const started = await inTransaction(pool(), ctx.request, async (db) => {
        const l = (await bulkLoadRepo.findById(db, loadId))!;
        // ENG-557: a load being withdrawn, or withdrawn, is not carried on.
        if (l.withdrawsLoadId === null && await bulkLoadRepo.withdrawalOf(db, loadId) !== undefined) {
          throw new AppError('conflict', 'what it created is being withdrawn: it is not carried on', { code: 'load.withdrawn' });
        }
        const chain = l.approvalChainId === null ? undefined : await approvalChainRepo.findById(db, l.approvalChainId);
        // An approved load, or one that stopped after approval, from where it got.
        if (!(l.status === 'approved' || (l.status === 'failed' && chain?.status === 'approved'))) {
          throw new AppError('conflict', l.status === 'running' ? 'the load is already running' : l.status === 'awaiting_approval' ? 'the load waits for its approval'
            : `a ${l.status} load does not start`, { code: 'load.not_startable', details: { status: l.status } });
        }
        const job = await enqueueJob(db, ctx.request, { kind: JOB_KIND, service: 'actions', subject: { loadId } });
        return (await bulkLoadRepo.update(db, loadId, { status: 'approved', failureCode: null, finishedAt: null, backgroundJobId: job.id }))!;
      });
      deps.wake?.();
      return view(started);
    },

    async cancel(ctx, loadId) {
      const { membershipId } = memberOf(ctx, 'Stopping a bulk load');
      const load = await visible(ctx, loadId);
      if (load.requestedBy !== membershipId) throw new AppError('forbidden', 'only the person who asked for a load stops it', { code: 'load.not_yours' });
      return view(await inTransaction(pool(), ctx.request, async (db) => {
        const l = (await bulkLoadRepo.findById(db, loadId))!;
        if (!['counting', 'awaiting_approval', 'approved', 'running'].includes(l.status)) return l;
        if (l.backgroundJobId !== null) await backgroundJobRepo.requestCancel(db, l.backgroundJobId, membershipId);
        // Waiting, it ends at once; running, its job stops at the end of the page it is writing.
        if (l.status === 'running') return l;
        const done = (await bulkLoadRepo.update(db, loadId, { status: 'cancelled', stage: null, finishedAt: new Date().toISOString() }))!;
        await recordActionEvent(db, { ...event(done, ctx.request, ctx.correlationId), event: 'bulk_load_cancelled', detail: { stage: l.status } });
        return done;
      }));
    },

    async outcomes(ctx, loadId, query) {
      await visible(ctx, loadId);
      const rows = await inTransaction(pool(), ctx.request, (db) => bulkLoadOutcomeRepo.page(db, loadId, query), { readOnly: true });
      return {
        outcomes: rows.map((o) => ({ seq: o.seq, outcome: o.outcome, identifier: o.identifier, reason: o.reason })),
        next: rows.length === query.limit ? rows[rows.length - 1]!.seq : null,
      };
    },

    async advance(correlationId) {
      const waiting = await inTransaction(pool(), {}, (db) => bulkLoadRepo.awaitingAcrossCell(db, 200), { readOnly: true });
      let moved = 0;
      for (const w of waiting) {
        const request: RequestContext = { organisationId: w.organisationId };
        const started = await inTransaction(pool(), request, async (db) => {
          const l = await bulkLoadRepo.findById(db, w.id);
          if (l === undefined || l.status !== 'awaiting_approval' || l.approvalChainId === null) return false;
          const chain = await approvalChainRepo.findById(db, l.approvalChainId);
          if (chain === undefined || chain.status === 'pending') return false;
          const as: RequestContext = { organisationId: l.organisationId, membershipId: l.requestedBy };
          if (chain.status === 'approved') {
            // Approved: started by a person, in their own session, from the load's page.
            await bulkLoadRepo.update(db, l.id, { status: 'approved' });
            const approvers = (await approvalStepRepo.listByChain(db, chain.id)).flatMap((s) => (s.approverMembershipId === null ? [] : [s.approverMembershipId]));
            await recordActionEvent(db, { ...event(l, as, correlationId), event: 'bulk_load_approved', detail: { approvers } });
            return true;
          }
          await bulkLoadRepo.update(db, l.id, { status: 'rejected', finishedAt: new Date().toISOString() });
          await recordActionEvent(db, { ...event(l, as, correlationId), event: 'bulk_load_rejected', detail: { chain: chain.status } });
          return false;
        });
        if (started) moved += 1;
      }
      return moved;
    },

    job: () => ({
      kind: JOB_KIND,
      async run(run) {
        const loadId = String((run.job.subject as { loadId?: unknown }).loadId);
        let l = await inTransaction(pool(), run.ctx.request, (db) => bulkLoadRepo.findById(db, loadId), { readOnly: true });
        if (l === undefined) return { loadId };
        // Counting ends at approval; a person starts an approved load (start), which runs it here.
        if (l.status === 'counting') {
          await countAndAsk(run, l);
          return { loadId };
        }
        if (l.status === 'approved' || l.status === 'running') await (l.withdrawsLoadId !== null ? withdrawRun(run, l) : load(run, l));
        return { loadId };
      },
      async ended(job, end, ctx) {
        const loadId = String((job.subject as { loadId?: unknown }).loadId);
        await inTransaction(pool(), ctx.request, async (db) => {
          const l = await bulkLoadRepo.findById(db, loadId);
          if (l === undefined || !['counting', 'approved', 'running'].includes(l.status)) return;
          const failure = end === 'cancelled' ? null : (await backgroundJobRepo.findById(db, job.id))?.failureCode ?? 'load.failed';
          const done = (await bulkLoadRepo.update(db, loadId, {
            status: end === 'cancelled' ? 'cancelled' : 'failed', stage: null, failureCode: failure, finishedAt: new Date().toISOString(),
          }))!;
          await recordActionEvent(db, { ...event(done, ctx.request, ctx.correlationId), event: end === 'cancelled' ? 'bulk_load_cancelled' : 'bulk_load_failed',
            detail: end === 'cancelled' ? { stage: l.status } : { code: failure } });
        });
      },
    }),
  };
}
