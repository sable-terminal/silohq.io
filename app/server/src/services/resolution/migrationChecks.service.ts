// Migration checks (D436; contracts/resolution/migrationCheck.contract.ts, docs/siloMigrationProgramme.doc.md): whether
// what the old systems hold arrived in the new one, and arrived right.
//
// - Each side is read through connect-runtime as the person asking (reason query), as resolution reads keys: a person
//   checks only systems they may read, and only fields they may read in full (no field policy masks, redacts or denies
//   one), since what a check compares and shows is the fields themselves.
// - Counts and totals: one aggregate read per side, which the system computes where its manifest pushes it down, and
//   connect-runtime otherwise computes from what it reads within its bound (a refusal beyond it, said).
// - Records: read in key order, a page at a time (each asked of the system from the last key read), each record's key,
//   identifier and the values compared held as hashes in ontology.migration_check_keys for the run, then compared there
//   and deleted. A side that cannot be read whole is said, and then no record is called missing.
// - Kept: figures and, at most 100,000 a run, the identifiers that differ with the names of the fields that differ;
//   a difference's values are read again, live, when a person opens it.

import { createHash } from 'node:crypto';
import { readObject } from '../../contracts/connect-runtime/read.contract.ts';
import { manifestForConnection, manifestSchema, type Manifest, type ManifestObject } from '../../contracts/connect/manifest.contract.ts';
import type { StepFilter } from '../../contracts/connect/step.contract.ts';
import { resolveAccess } from '../../contracts/policy/decision.contract.ts';
import {
  migrationCheckDefinition, runResult, type DifferenceValues, type DifferenceView, type MigrationCheckDefinition, type MigrationCheckRunView,
  type MigrationCheckView, type RunGroup, type RunResult, type RunSide,
} from '../../contracts/resolution/migrationCheck.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { MigrationCheck } from '../../models/ontology/migrationCheck.model.ts';
import type { MigrationCheckRun } from '../../models/ontology/migrationCheckRun.model.ts';
import { connectionRepo, connectorManifestRepo } from '../../repos/connect/index.repo.ts';
import { backgroundJobRepo } from '../../repos/platform/backgroundJob.repo.ts';
import {
  migrationCheckDifferenceRepo, migrationCheckKeyRepo, migrationCheckRepo, migrationCheckRunRepo,
} from '../../repos/ontology/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import { demand, person, recordEvent, type Context, type ResolutionDeps } from './deps.service.ts';

/** The newest runs kept of a check, with their differences. */
export const KEEP_RUNS = 5;
/** Differences kept of one run. */
export const MAX_DIFFERENCES = 100_000;
/** Records asked of a system at once; halved, down to MIN_PAGE, where a page's response would pass a read's response bound. */
export const PAGE = 10_000;
const MIN_PAGE = 500;
/** Records read of one system in one run, at most. */
export const MAX_SIDE_RECORDS = 10_000_000;

const JOB_KIND = 'migration_check';
const ABSENT = Buffer.alloc(8);

// ----------------------------------------------------------------------------- comparing values

/** A key as compared: trimmed, after the old system's prefix, any case where the check says. Undefined: no key. */
export function keyText(value: unknown, prefix: string, ignoreCase: boolean): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = (typeof value === 'object' ? JSON.stringify(value) : String(value)).trim();
  if (text === '') return undefined;
  const keyed = `${prefix}${text}`;
  return ignoreCase ? keyed.toLowerCase() : keyed;
}

const TRUE = new Set(['true', '1', 'y', 'yes', 't']);
const FALSE = new Set(['false', '0', 'n', 'no', 'f']);

/**
 * A value as a comparison reads it: an old system's code mapped to the new one's first, then text trimmed with its
 * spaces collapsed and any case, a number to its places, a date or a moment in UTC, yes and no however written. Null
 * where there is none.
 */
export function comparable(value: unknown, as: MigrationCheckDefinition['compare'][number]['as'], places: number, map: Readonly<Record<string, string>> = {}): string | null {
  if (value === null || value === undefined) return null;
  const raw = typeof value === 'object' ? JSON.stringify(value) : String(value);
  const mapped = Object.prototype.hasOwnProperty.call(map, raw) ? map[raw]! : Object.prototype.hasOwnProperty.call(map, raw.trim()) ? map[raw.trim()]! : raw;
  const text = mapped.trim();
  switch (as) {
    case 'exact':
      return mapped;
    case 'number': {
      const n = typeof value === 'number' && mapped === raw ? value : Number(text.replace(/,/g, ''));
      if (text === '' || !Number.isFinite(n)) return text.replace(/\s+/g, ' ').toLowerCase();
      const fixed = n.toFixed(places);
      return /^-0(\.0+)?$/.test(fixed) ? fixed.slice(1) : fixed;
    }
    case 'date': {
      if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
      const t = Date.parse(text);
      return Number.isNaN(t) ? text.toLowerCase() : new Date(t).toISOString().slice(0, 10);
    }
    case 'datetime': {
      const t = Date.parse(text);
      return Number.isNaN(t) ? text.toLowerCase() : new Date(Math.floor(t / 1000) * 1000).toISOString();
    }
    case 'boolean': {
      const lower = text.toLowerCase();
      return TRUE.has(lower) ? 'true' : FALSE.has(lower) ? 'false' : lower;
    }
    case 'text':
      return text.replace(/\s+/g, ' ').toLowerCase();
  }
}

const sha256 = (text: string): Buffer => createHash('sha256').update(text, 'utf8').digest();
/** 8 bytes of a compared value's hash; never all zero (that marks a field an old system has none of). */
function hash8(value: string | null): Buffer {
  const h = sha256(value === null ? '\u0000null' : `v:${value}`).subarray(0, 8);
  return h.equals(ABSENT) ? Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]) : h;
}

// ----------------------------------------------------------------------------- the sides

/** A side as a run reads it: an old system by its position, or the new one (-1). */
interface ResolvedSide {
  index: number;
  label: string;
  connectionId: string;
  object: string;
  key: string;
  identifier: string;
  filters: StepFilter[];
  keyPrefix: string;
  /** Each compared field's field on this side, by position; null where an old system has none. */
  compare: (string | null)[];
  totals: (string | null)[];
  group: string | null;
}

function sidesOf(d: MigrationCheckDefinition, identifiers: ReadonlyMap<number, string>): ResolvedSide[] {
  const old = d.from.map((s, i): ResolvedSide => ({
    index: i, label: s.label, connectionId: s.connectionId, object: s.object, key: s.key, identifier: identifiers.get(i) ?? s.key, filters: s.filters,
    keyPrefix: s.keyPrefix, compare: d.compare.map((c) => c.from[i] ?? null), totals: d.totals.map((t) => t.from[i] ?? null),
    group: d.groupBy === undefined ? null : d.groupBy.from[i] ?? null,
  }));
  const to = d.to;
  return [...old, {
    index: -1, label: to.label, connectionId: to.connectionId, object: to.object, key: to.key, identifier: identifiers.get(-1) ?? to.key, filters: to.filters,
    keyPrefix: '', compare: d.compare.map((c) => c.to), totals: d.totals.map((t) => t.to), group: d.groupBy?.to ?? null,
  }];
}

const connectionsOf = (d: MigrationCheckDefinition): string[] => [...new Set([...d.from.map((s) => s.connectionId), d.to.connectionId])];

function fieldsOf(s: ResolvedSide): string[] {
  return [...new Set([s.key, s.identifier, ...s.compare, ...s.totals, s.group, ...s.filters.map((f) => f.field)].filter((f): f is string => f !== null))];
}

// ----------------------------------------------------------------------------- the service

export interface MigrationChecks {
  create(ctx: Context, input: { name: string; definition: MigrationCheckDefinition }): Promise<MigrationCheckView>;
  list(ctx: Context): Promise<MigrationCheckView[]>;
  get(ctx: Context, checkId: string): Promise<MigrationCheckView>;
  update(ctx: Context, checkId: string, input: { name: string; definition: MigrationCheckDefinition; version: number }): Promise<MigrationCheckView>;
  remove(ctx: Context, checkId: string): Promise<void>;
  run(ctx: Context, checkId: string): Promise<MigrationCheckRunView>;
  runs(ctx: Context, checkId: string): Promise<MigrationCheckRunView[]>;
  getRun(ctx: Context, runId: string): Promise<MigrationCheckRunView>;
  differences(ctx: Context, runId: string, query: { kind?: DifferenceView['kind'] | undefined; after: number; limit: number }): Promise<{ differences: DifferenceView[]; next: number | null }>;
  values(ctx: Context, runId: string, seq: number): Promise<DifferenceValues>;
  job(): JobHandler;
}

export function createMigrationChecks(deps: ResolutionDeps & { wake?: () => void }): MigrationChecks {
  const pool = () => deps.databases.pool('control');
  const call = (ctx: Context) => ({ request: ctx.request, correlationId: ctx.correlationId });

  const asking = async (ctx: Context) => {
    if (ctx.caller === 'gateway') await demand(deps, ctx, 'migration.check');
  };

  /**
   * The definition against the systems as they are now, as the person asking: every connection readable, every object
   * and field there (a total a number), and every field one they may read in full. Each side's identifier, where the
   * definition names none: its object's own single identifier, else its key.
   */
  async function resolve(ctx: Context, d: MigrationCheckDefinition): Promise<ResolvedSide[]> {
    const ids = connectionsOf(d);
    const manifests = new Map<string, Manifest>();
    await inTransaction(pool(), ctx.request, async (db) => {
      for (const id of ids) {
        const connection = await connectionRepo.findById(db, id);
        if (connection === undefined || connection.status === 'revoked') {
          throw new AppError('not_found', 'a system the check names is not connected', { code: 'migration.connection_unknown', details: { connectionId: id } });
        }
        const row = await connectorManifestRepo.findById(db, connection.manifestId);
        if (row === undefined) throw new AppError('integrity', 'the connection names a missing manifest', { code: 'connection.manifest_missing' });
        manifests.set(id, manifestForConnection(manifestSchema.parse(row.document), connection));
      }
    }, { readOnly: true });
    const identifiers = new Map<number, string>();
    const objectOf = (connectionId: string, name: string, path: (string | number)[]): ManifestObject => {
      const object = manifests.get(connectionId)!.objects.find((o) => o.name === name);
      if (object === undefined) throw invalid(path, `the system has no "${name}"`, 'migration.object_unknown');
      return object;
    };
    const sides = [...d.from.map((s, i) => ({ s, i, path: ['from', i] as (string | number)[] })), { s: d.to, i: -1, path: ['to'] as (string | number)[] }];
    for (const { s, i, path } of sides) {
      const object = objectOf(s.connectionId, s.object, [...path, 'object']);
      identifiers.set(i, s.identifier ?? (object.identifier.length === 1 ? object.identifier[0]! : s.key));
    }
    const resolved = sidesOf(d, identifiers);
    for (const side of resolved) {
      const object = objectOf(side.connectionId, side.object, side.index === -1 ? ['to'] : ['from', side.index]);
      const types = new Map(object.fields.map((f) => [f.name, f.type]));
      for (const name of fieldsOf(side)) {
        if (!types.has(name)) throw invalid(side.index === -1 ? ['to'] : ['from', side.index], `${side.label} has no field "${name}" in ${side.object}`, 'migration.field_unknown');
      }
      side.totals.forEach((name, t) => {
        if (name !== null && !['integer', 'number'].includes(types.get(name)!)) {
          throw invalid(['totals', t], `${side.label}'s "${name}" is not a number, so it cannot be added up`, 'migration.total_not_number');
        }
      });
    }
    const fields = resolved.flatMap((s) => fieldsOf(s).map((path) => ({ connectionId: s.connectionId, path })));
    const access = await deps.services.call(resolveAccess, { body: { connections: ids, fields } }, call(ctx));
    const unreadable = access.decision !== 'allow' ? ids.length : access.connections.filter((c) => c.access === 'none').length;
    if (unreadable > 0) {
      throw new AppError('forbidden', 'you need read access to every system the check compares', {
        code: 'migration.connection_access_required', details: { connections: unreadable },
      });
    }
    const hidden = access.fields.filter((f) => f.effect !== 'allow');
    if (hidden.length > 0) {
      throw new AppError('forbidden', 'a field the check compares is masked, redacted or withheld from you, so you cannot check it', {
        code: 'migration.field_not_readable', details: { fields: [...new Set(hidden.map((f) => f.path))].slice(0, 20).join(', ') },
      });
    }
    return resolved;
  }

  const invalid = (path: (string | number)[], message: string, code: string) =>
    new AppError('validation', message, { code, details: { path: ['definition', ...path].join('.') } });

  const definitionOf = (row: { definition: unknown }): MigrationCheckDefinition => migrationCheckDefinition.parse(row.definition);

  function runView(r: MigrationCheckRun): MigrationCheckRunView {
    const parsed = r.result === null ? null : runResult.safeParse(r.result);
    return {
      id: r.id, checkId: r.checkId, checkVersion: r.checkVersion, status: r.status, stage: r.stage, requestedBy: r.requestedBy,
      backgroundJobId: r.backgroundJobId, result: parsed?.success === true ? parsed.data : null, differencesFound: Number(r.differencesFound),
      differencesKept: r.differencesKept, failureCode: r.failureCode, queuedAt: r.queuedAt, startedAt: r.startedAt, finishedAt: r.finishedAt,
    };
  }

  const checkView = (c: MigrationCheck, last: MigrationCheckRun | undefined): MigrationCheckView => ({
    id: c.id, name: c.name, definition: definitionOf(c), version: c.version, createdBy: c.createdBy, createdAt: c.createdAt, updatedAt: c.updatedAt,
    lastRun: last === undefined ? null : runView(last),
  });

  /** A check the person may see: every system it names readable by them; otherwise not found, as if it were not there. */
  async function readable(ctx: Context, checkId: string): Promise<MigrationCheck> {
    const check = await inTransaction(pool(), ctx.request, (db) => migrationCheckRepo.findById(db, checkId), { readOnly: true });
    if (check === undefined || !(await canRead(ctx, check.connectionIds))) throw new AppError('not_found', 'no such migration check', { code: 'migration.not_found' });
    return check;
  }

  async function canRead(ctx: Context, connectionIds: readonly string[]): Promise<boolean> {
    const access = await deps.services.call(resolveAccess, { body: { connections: [...new Set(connectionIds)] } }, call(ctx));
    return access.decision === 'allow' && access.connections.every((c) => c.access !== 'none');
  }

  async function ownRun(ctx: Context, runId: string): Promise<{ run: MigrationCheckRun; definition: MigrationCheckDefinition }> {
    const run = await inTransaction(pool(), ctx.request, (db) => migrationCheckRunRepo.findById(db, runId), { readOnly: true });
    const definition = run === undefined ? undefined : definitionOf(run);
    if (run === undefined || definition === undefined || !(await canRead(ctx, connectionsOf(definition)))) {
      throw new AppError('not_found', 'no such migration check run', { code: 'migration.run_not_found' });
    }
    return { run, definition };
  }

  return {
    async create(ctx, input) {
      await asking(ctx);
      const actor = person(ctx, 'A migration check');
      await resolve(ctx, input.definition);
      const row = await inTransaction(pool(), ctx.request, async (db) => {
        const row = await migrationCheckRepo.insert(db, {
          id: uuidv7(), organisationId: actor.organisationId, name: input.name, definition: input.definition as never,
          connectionIds: connectionsOf(input.definition), createdBy: actor.membershipId,
        });
        await recordEvent(db, actor, ctx.correlationId, {
          event: 'migration_check_created', resource: { type: 'migration_check', id: row.id },
          detail: { old_systems: input.definition.from.length, compared: input.definition.compare.length, totals: input.definition.totals.length },
        });
        return row;
      });
      return checkView(row, undefined);
    },

    async list(ctx) {
      await asking(ctx);
      const { checks, last } = await inTransaction(pool(), ctx.request, async (db) => {
        const checks = await migrationCheckRepo.list(db, 200);
        return { checks, last: await migrationCheckRunRepo.latestFor(db, checks.map((c) => c.id)) };
      }, { readOnly: true });
      if (checks.length === 0) return [];
      const access = await deps.services.call(resolveAccess, { body: { connections: [...new Set(checks.flatMap((c) => c.connectionIds))].slice(0, 500) } }, call(ctx));
      const readableIds = new Set(access.decision === 'allow' ? access.connections.filter((c) => c.access !== 'none').map((c) => c.id) : []);
      const latest = new Map(last.map((r) => [r.checkId, r]));
      return checks.filter((c) => c.connectionIds.every((id) => readableIds.has(id))).map((c) => checkView(c, latest.get(c.id)));
    },

    async get(ctx, checkId) {
      await asking(ctx);
      const check = await readable(ctx, checkId);
      const [last] = await inTransaction(pool(), ctx.request, (db) => migrationCheckRunRepo.latestFor(db, [check.id]), { readOnly: true });
      return checkView(check, last);
    },

    async update(ctx, checkId, input) {
      await asking(ctx);
      const actor = person(ctx, 'Changing a migration check');
      const check = await readable(ctx, checkId);
      if (check.createdBy !== actor.membershipId) {
        throw new AppError('forbidden', 'only the person who made a migration check changes it', { code: 'migration.not_yours' });
      }
      await resolve(ctx, input.definition);
      const row = await inTransaction(pool(), ctx.request, async (db) => {
        const row = await migrationCheckRepo.updateAtVersion(db, checkId, input.version, {
          name: input.name, definition: input.definition as never, connectionIds: connectionsOf(input.definition),
        });
        if (row === undefined) throw new AppError('conflict', 'the check changed since you opened it', { code: 'migration.version_conflict' });
        await recordEvent(db, actor, ctx.correlationId, {
          event: 'migration_check_changed', resource: { type: 'migration_check', id: row.id }, detail: { version: row.version },
        });
        return row;
      });
      const [last] = await inTransaction(pool(), ctx.request, (db) => migrationCheckRunRepo.latestFor(db, [row.id]), { readOnly: true });
      return checkView(row, last);
    },

    async remove(ctx, checkId) {
      await asking(ctx);
      const actor = person(ctx, 'Deleting a migration check');
      const check = await readable(ctx, checkId);
      if (check.createdBy !== actor.membershipId) {
        throw new AppError('forbidden', 'only the person who made a migration check deletes it', { code: 'migration.not_yours' });
      }
      await inTransaction(pool(), ctx.request, async (db) => {
        if (await migrationCheckRunRepo.active(db, checkId) !== undefined) {
          throw new AppError('conflict', 'the check is running: stop the run, or wait for it to finish, then delete it', { code: 'migration.run_active' });
        }
        await migrationCheckRepo.remove(db, checkId);
        await recordEvent(db, actor, ctx.correlationId, { event: 'migration_check_deleted', resource: { type: 'migration_check', id: checkId } });
      });
    },

    async run(ctx, checkId) {
      await asking(ctx);
      const actor = person(ctx, 'Running a migration check');
      const check = await readable(ctx, checkId);
      const definition = definitionOf(check);
      await resolve(ctx, definition);
      const run = await inTransaction(pool(), ctx.request, async (db) => {
        if (await migrationCheckRunRepo.active(db, checkId) !== undefined) {
          throw new AppError('conflict', 'the check is already running: its result follows when it finishes', { code: 'migration.already_running' });
        }
        const id = uuidv7();
        await migrationCheckRunRepo.insert(db, {
          id, organisationId: actor.organisationId, checkId, checkVersion: check.version, definition: check.definition, requestedBy: actor.membershipId,
        });
        const job = await enqueueJob(db, ctx.request, { kind: JOB_KIND, service: 'resolution', subject: { runId: id, checkId } });
        const run = await migrationCheckRunRepo.update(db, id, { backgroundJobId: job.id });
        await recordEvent(db, actor, ctx.correlationId, {
          event: 'migration_check_run_started', resource: { type: 'migration_check', id: checkId }, detail: { run_id: id },
        });
        return run!;
      });
      deps.wake?.();
      return runView(run);
    },

    async runs(ctx, checkId) {
      await asking(ctx);
      await readable(ctx, checkId);
      return (await inTransaction(pool(), ctx.request, (db) => migrationCheckRunRepo.listForCheck(db, checkId, 20), { readOnly: true })).map(runView);
    },

    async getRun(ctx, runId) {
      await asking(ctx);
      return runView((await ownRun(ctx, runId)).run);
    },

    async differences(ctx, runId, query) {
      await asking(ctx);
      await ownRun(ctx, runId);
      const rows = await inTransaction(pool(), ctx.request, (db) => migrationCheckDifferenceRepo.page(db, runId, query), { readOnly: true });
      return {
        differences: rows.map((r) => ({ seq: r.seq, kind: r.kind, side: r.side, identifier: r.identifier, matched: r.matched, fields: r.fields })),
        next: rows.length === query.limit ? rows[rows.length - 1]!.seq : null,
      };
    },

    async values(ctx, runId, seq) {
      await asking(ctx);
      const { definition } = await ownRun(ctx, runId);
      const difference = await inTransaction(pool(), ctx.request, (db) => migrationCheckDifferenceRepo.findByKey(db, { organisationId: ctx.request.organisationId!, runId, seq }),
        { readOnly: true });
      if (difference === undefined) throw new AppError('not_found', 'no such difference', { code: 'migration.difference_not_found' });
      // As the person now: the systems and fields readable by them, as when the check was run.
      const sides = await resolve(ctx, definition);
      const bySide = new Map(sides.map((s) => [s.index, s]));
      const records: DifferenceValues['records'] = [];
      const own = bySide.get(difference.side)!;
      const first = await readOne(ctx, own, own.identifier, difference.identifier, definition);
      records.push(first);
      const to = bySide.get(-1)!;
      if (difference.kind === 'different' && difference.matched !== null) {
        records.push(await readOne(ctx, to, to.identifier, difference.matched, definition));
      } else if (difference.kind === 'only_old' && first.key !== null) {
        // Where the new system would hold it, by its key: shown as not found, unless it arrived since.
        records.push(await readOne(ctx, to, to.key, `${own.keyPrefix}${first.key}`, definition));
      }
      return { records };
    },

    job: () => ({
      kind: JOB_KIND,
      async run({ job, ctx: asked, stage, signal }) {
        const runId = String((job.subject as { runId?: unknown }).runId);
        // As the asker, now: what they could do and read when they asked, they must still.
        const ctx: Context = { request: asked.request, correlationId: asked.correlationId, caller: 'resolution' };
        await demand(deps, ctx, 'migration.check');
        const run = await inTransaction(pool(), ctx.request, (db) => migrationCheckRunRepo.findById(db, runId), { readOnly: true });
        if (run === undefined || (run.status !== 'queued' && run.status !== 'running')) return { runId };
        await inTransaction(pool(), ctx.request, async (db) => {
          await migrationCheckRunRepo.update(db, runId, { status: 'running', stage: 'counting', startedAt: run.startedAt ?? new Date().toISOString() });
          await migrationCheckKeyRepo.removeLeftOver(db);
        });
        try {
          const definition = definitionOf(run);
          const sides = await resolve(ctx, definition);
          const result = await checkRun(ctx, run, definition, sides, { stage, signal });
          await inTransaction(pool(), ctx.request, async (db) => {
            await migrationCheckRunRepo.update(db, runId, {
              status: 'completed', stage: null, result: result.result as never, differencesFound: String(result.found), differencesKept: result.kept,
              finishedAt: new Date().toISOString(),
            });
            await migrationCheckRunRepo.prune(db, run.checkId, KEEP_RUNS);
            await recordEvent(db, { organisationId: run.organisationId, membershipId: run.requestedBy, servicePrincipalId: undefined }, ctx.correlationId, {
              event: 'migration_check_run_completed', resource: { type: 'migration_check', id: run.checkId },
              detail: { run_id: runId, compared: result.result.compared, differences: result.found },
            });
          });
          return { runId, differences: result.found };
        } finally {
          await inTransaction(pool(), ctx.request, (db) => migrationCheckKeyRepo.removeForRun(db, runId));
        }
      },
      async ended(job, end, ctx) {
        const runId = String((job.subject as { runId?: unknown }).runId);
        await inTransaction(pool(), ctx.request, async (db) => {
          const run = await migrationCheckRunRepo.findById(db, runId);
          if (run === undefined || (run.status !== 'queued' && run.status !== 'running')) return;
          // The job as its end recorded it: why it failed.
          const failed = end === 'cancelled' ? null : (await backgroundJobRepo.findById(db, job.id))?.failureCode ?? job.failureCode ?? 'migration.run_failed';
          await migrationCheckRunRepo.update(db, runId, {
            status: end === 'cancelled' ? 'cancelled' : 'failed', stage: null, failureCode: failed, finishedAt: new Date().toISOString(),
          });
          await migrationCheckKeyRepo.removeForRun(db, runId);
        });
      },
    }),
  };

  /** One record of a side, by a field's value, as the person asking: its key and each compared field as text. */
  async function readOne(ctx: Context, side: ResolvedSide, field: string, value: string, d: MigrationCheckDefinition): Promise<DifferenceValues['records'][number]> {
    const fields = [...new Set([side.key, side.identifier, ...side.compare.filter((f): f is string => f !== null)])];
    let row: Record<string, unknown> | undefined;
    try {
      const out = await deps.services.call(readObject, {
        body: { connectionId: side.connectionId, reason: 'query', step: { object: side.object, fields, filters: [{ field, op: 'eq', value }], limit: 2 } },
      }, { ...call(ctx), timeoutMs: 125_000 });
      row = out.rows[0];
    } catch (error) {
      if (!isAppError(error) || error.category === 'internal') throw error;
      row = undefined;
    }
    const text = (v: unknown): string | null => (v === null || v === undefined ? null : (typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 500));
    return {
      side: side.index, label: side.label, identifier: row === undefined ? value : text(row[side.identifier]) ?? value, found: row !== undefined,
      key: row === undefined ? null : text(row[side.key]),
      values: d.compare.map((c, i) => ({ label: c.label, value: row === undefined || side.compare[i] === null ? null : text(row[side.compare[i]!]) })),
    };
  }

  /** A run's work: each side counted, then read, then compared; the figures and how many differ. */
  async function checkRun(ctx: { request: Context['request']; correlationId: string }, run: MigrationCheckRun, d: MigrationCheckDefinition,
    sides: ResolvedSide[], job: { stage(s: string): Promise<void>; signal: AbortSignal }): Promise<{ result: RunResult; found: number; kept: number }> {
    const counted = new Map<number, RunSide['counted'] & { groups: Map<string | null, { records: number; totals: (number | null)[] }> | null }>();
    for (const side of sides) {
      job.signal.throwIfAborted();
      counted.set(side.index, await count(ctx, side, d));
    }
    await setStage(ctx, run.id, 'reading', job);
    const read = new Map<number, RunSide['read']>();
    for (const side of sides) {
      job.signal.throwIfAborted();
      read.set(side.index, await readSide(ctx, run, side, d, job.signal));
    }
    const compared = [...read.values()].every((r) => r.whole);
    const differences = { onlyOld: 0, onlyNew: 0, different: 0, duplicate: 0, byField: d.compare.map(() => 0) };
    let kept = 0;
    if (compared) {
      await setStage(ctx, run.id, 'comparing', job);
      const found = await inTransaction(pool(), ctx.request, (db) => migrationCheckKeyRepo.findings(db, run.id, d.compare.length));
      differences.onlyOld = found.onlyOld;
      differences.onlyNew = found.onlyNew;
      differences.different = found.different;
      differences.byField = found.byField;
      differences.duplicate = found.duplicates.reduce((n, x) => n + x.records, 0);
      for (const dup of found.duplicates) read.get(dup.side)!.duplicates = dup.records;
      kept = await inTransaction(pool(), ctx.request, (db) => migrationCheckKeyRepo.keepDifferences(db, run.organisationId, run.id, d.compare.length,
        d.compare.map((c) => c.label), MAX_DIFFERENCES));
    }
    const runSides: RunSide[] = sides.map((s) => {
      const { groups: _groups, ...c } = counted.get(s.index)!;
      return { side: s.index, label: s.label, counted: c, read: read.get(s.index)! };
    });
    const oldSides = sides.filter((s) => s.index >= 0);
    const sum = (values: (number | null)[]) => (values.some((v) => v === null) ? null : values.reduce<number>((n, v) => n + v!, 0));
    const result: RunResult = {
      sides: runSides,
      records: { old: sum(oldSides.map((s) => counted.get(s.index)!.records)), new: counted.get(-1)!.records },
      totals: d.totals.map((t, i) => ({
        label: t.label,
        // An old system with no field for a total adds nothing to it (as when it holds none of what is added up).
        old: sum(oldSides.map((s) => (s.totals[i] === null ? 0 : counted.get(s.index)!.totals[i] ?? null))),
        new: counted.get(-1)!.totals[i] ?? null,
      })),
      groups: groupsOf(d, sides, counted),
      compared,
      differences,
    };
    const found = differences.onlyOld + differences.onlyNew + differences.different + differences.duplicate;
    return { result, found, kept };
  }

  async function setStage(ctx: { request: Context['request'] }, runId: string, stage: string, job: { stage(s: string): Promise<void> }) {
    await job.stage(stage);
    await inTransaction(pool(), ctx.request, (db) => migrationCheckRunRepo.update(db, runId, { stage }));
  }

  /** A side's records, totals and groups, asked of the system as one aggregate read. */
  async function count(ctx: { request: Context['request']; correlationId: string }, side: ResolvedSide, d: MigrationCheckDefinition) {
    const measures = [{ fn: 'count' as const, as: 'n_records' }, ...side.totals.flatMap((f, i) => (f === null ? [] : [{ fn: 'sum' as const, field: f, as: `t_${i}` }]))];
    const grouped = d.groupBy !== undefined && side.group !== null;
    try {
      const out = await deps.services.call(readObject, {
        body: {
          connectionId: side.connectionId, reason: 'query',
          step: { object: side.object, filters: side.filters, aggregate: { groupBy: grouped ? [side.group!] : [], measures } },
        },
      }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 125_000 });
      const groups = grouped ? new Map<string | null, { records: number; totals: (number | null)[] }>() : null;
      let records = 0;
      const totals: (number | null)[] = side.totals.map((f) => (f === null ? null : 0));
      for (const row of out.rows) {
        const n = Number(row['n_records'] ?? 0);
        const rowTotals = side.totals.map((f, i) => (f === null ? null : Number(row[`t_${i}`] ?? 0)));
        records += n;
        rowTotals.forEach((v, i) => { if (v !== null) totals[i] = (totals[i] ?? 0) + v; });
        if (groups !== null) {
          const raw = row[side.group!];
          const value = raw === null || raw === undefined ? null : String(raw);
          const named = value !== null && side.index >= 0 && Object.prototype.hasOwnProperty.call(d.groupBy!.map, value) ? d.groupBy!.map[value]! : value;
          const g = groups.get(named) ?? { records: 0, totals: side.totals.map((f) => (f === null ? null : 0)) };
          g.records += n;
          rowTotals.forEach((v, i) => { if (v !== null) g.totals[i] = (g.totals[i] ?? 0) + v; });
          groups.set(named, g);
        }
      }
      return { records, totals, by: out.pushdown.native.aggregate !== null ? 'source' as const : 'silo' as const, refused: null, groups };
    } catch (error) {
      if (!isAppError(error) || error.category === 'internal') throw error;
      return { records: null, totals: side.totals.map(() => null), by: null, refused: error.code, groups: null };
    }
  }

  /**
   * A side's records into the run's keys, in key order, a page at a time: each page asked from the last key read (gte,
   * so records sharing a key across a page's end are all read, and held once). Records with no key are counted apart.
   */
  async function readSide(ctx: { request: Context['request']; correlationId: string }, run: MigrationCheckRun, side: ResolvedSide, d: MigrationCheckDefinition,
    signal: AbortSignal): Promise<RunSide['read']> {
    const fields = [...new Set([side.key, side.identifier, ...side.compare.filter((f): f is string => f !== null)])];
    const outcome: RunSide['read'] = { whole: true, records: 0, withoutKey: 0, duplicates: 0, refused: null };
    const ask = (step: Record<string, unknown>) => deps.services.call(readObject, {
      body: { connectionId: side.connectionId, reason: 'query', step: { object: side.object, ...step } as never },
    }, { request: ctx.request, correlationId: ctx.correlationId, timeoutMs: 125_000 });
    let size = PAGE;
    try {
      const none = await ask({ filters: [...side.filters, { field: side.key, op: 'is_null' }], aggregate: { groupBy: [], measures: [{ fn: 'count', as: 'n' }] } });
      outcome.withoutKey = Number(none.rows[0]?.['n'] ?? 0);
      let after: unknown;
      for (;;) {
        signal.throwIfAborted();
        const filters = [...side.filters, { field: side.key, op: 'is_not_null' as const }, ...(after === undefined ? [] : [{ field: side.key, op: 'gte' as const, value: after as string | number }])];
        let out: Awaited<ReturnType<typeof ask>>;
        try {
          out = await ask({ fields, filters, sort: [{ field: side.key, direction: 'asc' }], limit: size });
        } catch (error) {
          // Wide records: the same page asked again in half the records.
          if (isAppError(error) && error.code === 'bound.response_bytes' && size > MIN_PAGE) {
            size = Math.max(MIN_PAGE, Math.floor(size / 2));
            continue;
          }
          throw error;
        }
        const page: { keyHash: Buffer; identifier: string; valueHashes: Buffer }[] = [];
        for (const row of out.rows) {
          const key = keyText(row[side.key], side.keyPrefix, d.ignoreCase);
          if (key === undefined) {
            if (after === undefined) outcome.withoutKey++;
            continue;
          }
          const identifierValue = row[side.identifier];
          const identifier = (identifierValue === null || identifierValue === undefined ? key : String(identifierValue)).slice(0, 500) || key.slice(0, 500);
          const valueHashes = Buffer.concat(d.compare.map((c, i) => {
            const f = side.compare[i];
            return f === null || f === undefined ? ABSENT : hash8(comparable(row[f], c.as, c.places, side.index >= 0 ? c.map : {}));
          }));
          page.push({ keyHash: sha256(key), identifier, valueHashes });
        }
        const added = await inTransaction(pool(), ctx.request, (db) => migrationCheckKeyRepo.insertMany(db, run.organisationId, run.id, side.index, page));
        outcome.records += added;
        if (out.rows.length < size) break;
        if (added === 0) {
          // A whole page of records already held: more records share one key than a page holds.
          return { ...outcome, whole: false, refused: 'migration.key_shared_too_widely' };
        }
        if (outcome.records >= MAX_SIDE_RECORDS) return { ...outcome, whole: false, refused: 'migration.side_too_large' };
        const last = out.rows[out.rows.length - 1]![side.key];
        if (typeof last !== 'string' && typeof last !== 'number') return { ...outcome, whole: false, refused: 'migration.key_not_orderable' };
        after = last;
      }
      return outcome;
    } catch (error) {
      if (!isAppError(error) || error.category === 'internal') throw error;
      return { ...outcome, whole: false, refused: error.code };
    }
  }
}

/** Counts and totals per group, the old systems' codes as the new one writes them; null where a side was not grouped. */
function groupsOf(d: MigrationCheckDefinition, sides: ResolvedSide[], counted: Map<number, { groups: Map<string | null, { records: number; totals: (number | null)[] }> | null }>)
  : RunGroup[] | null {
  if (d.groupBy === undefined || sides.some((s) => counted.get(s.index)!.groups === null)) return null;
  const values = new Set<string | null>();
  for (const s of sides) for (const v of counted.get(s.index)!.groups!.keys()) values.add(v);
  const empty = () => ({ records: 0, totals: d.totals.map(() => 0 as number | null) });
  return [...values].sort((a, b) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b))).map((value) => {
    const old = empty();
    for (const s of sides.filter((x) => x.index >= 0)) {
      const g = counted.get(s.index)!.groups!.get(value);
      if (g === undefined) continue;
      old.records += g.records;
      g.totals.forEach((v, i) => { if (v !== null) old.totals[i] = (old.totals[i] ?? 0) + v; });
    }
    const n = counted.get(-1)!.groups!.get(value);
    return { value, old, new: n === undefined ? empty() : { records: n.records, totals: n.totals } };
  });
}
