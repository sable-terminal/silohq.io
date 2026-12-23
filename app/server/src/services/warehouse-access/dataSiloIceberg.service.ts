// warehouse-access: each organisation's Iceberg catalog (ENG-690; Tommy, 22 December 2026, D-10, D-11 and D-23;
// docs/siloDataSilo.doc.md). Made on the organisation's first Iceberg database:
// - in Apache Polaris, the organisation's catalog over its own prefix in the cell's store (<cell>/<vault>/iceberg), and a
//   principal reaching only that catalog, its secret derived from the cell's key (never stored);
// - in the engine, a catalog of the same name (ice_<prefix>) signed in as that principal: credentials for one table at a
//   time where the store gives them (STS), the vault's keys otherwise.
// Each organisation's databases are then namespaces in it, with the same read and write roles as its own databases.
//
// Deleted rows (ENG-708; Tommy, 23 December 2026, D-27): each night every organisation's Iceberg tables have their
// deleted rows rewritten out, their history older than seven days expired, and the files no longer named deleted from
// the store, so a deleted row's bytes are gone within seven days and a night. "Remove now" does the same to one table at
// once with none of its history kept, for an erasure request, as background work for a person who manages the Data Silo.

import { DATA_SILO_REMOVE_DELETED_ROWS_JOB } from '../../contracts/warehouse/dataSilo.contract.ts';
import { derivedPassword, type DorisAdapter } from '../../infra/doris.infra.ts';
import { lockKeys, withLock } from '../../infra/keyspaces.infra.ts';
import { objectKey, type Bucket, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { CatalogStorage, PolarisAdapter } from '../../infra/polaris.infra.ts';
import type { DataSiloDatabase, WarehouseProject } from '../../models/siloes/index.model.ts';
import { dataSiloDatabaseRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import {
  createIcebergCatalog, dropCatalog, expireIcebergSnapshots, icebergAllFiles, icebergAllManifests, icebergDeleteFileCount, icebergManifestLists,
  listOwnTables, rewriteIcebergTable,
} from '../warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf, demand, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import { enqueueJob, type JobHandler } from '../jobs/jobs.service.ts';
import type { AccessDeps } from './access.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** What Silo needs of the cell to make an organisation's Iceberg catalog. */
export interface IcebergDeps {
  polaris: PolarisAdapter;
  /** Where the engine reaches Polaris. */
  engineUri: string;
  /** Whether the store gives short-lived credentials (STS). */
  vend: boolean;
  cellId: string;
  /** The cell's key the principals' secrets are derived from. */
  userKey: string;
  vault: { provider: 'S3' | 'GCP'; endpoint: string; region: string; bucket: string; pathStyle: boolean; accessKey: string; secretKey: string };
  /** The vault's store as Silo reaches it, to delete the files of deleted rows (D-27); undefined where Silo cannot reach it. */
  vaultStore?: Pick<ObjectStore, 'purge'> | undefined;
}

/** The store's API and its location scheme, by the vault's setting (S3 for any S3-compatible store). */
const STORE = { S3: { kind: 's3', scheme: 's3' }, GCP: { kind: 'gcs', scheme: 'gs' } } as const;

/** The organisation's catalog's name, in Polaris and the engine alike. */
export const icebergCatalogOf = (prefix: string): string => `ice_${prefix}`;

/** Whether the cell has an Iceberg catalog: without one, databases are the engine's own only. */
export function mustHaveIceberg(deps: Pick<AccessDeps, 'iceberg'>): IcebergDeps {
  if (deps.iceberg === undefined) {
    throw new AppError('validation', 'this Silo keeps databases as the engine\'s own tables only: Iceberg databases need its Iceberg catalog', { code: 'data_silo.iceberg_unavailable' });
  }
  return deps.iceberg;
}

/** The organisation's Iceberg catalog, made in Polaris and the engine if it is not yet; its name. */
export async function ensureIcebergCatalog(deps: AccessDeps, ctx: Context, project: WarehouseProject, prefix: string): Promise<string> {
  const iceberg = mustHaveIceberg(deps);
  const name = icebergCatalogOf(prefix);
  const store = STORE[iceberg.vault.provider];
  const storage: CatalogStorage = {
    kind: store.kind, location: `${store.scheme}://${iceberg.vault.bucket}/${iceberg.cellId}/${project.dataSiloVault!}/iceberg`,
    endpoint: iceberg.vault.endpoint, region: iceberg.vault.region, pathStyle: iceberg.vault.pathStyle, sts: iceberg.vend,
  };
  // Every step is idempotent: a catalog part-made is finished, and the principal's credentials are set again.
  const secret = derivedPassword(iceberg.userKey, `iceberg-principal:${name}`);
  await iceberg.polaris.ensureOrganisationCatalog({ name, storage, clientId: name, clientSecret: secret });
  await dataSiloOf(deps).admin.run(createIcebergCatalog(name, {
    uri: `${iceberg.engineUri.replace(/\/$/, '')}/api/catalog`, warehouse: name, clientId: name, clientSecret: secret, vend: iceberg.vend,
    store: { endpoint: iceberg.vault.endpoint, region: iceberg.vault.region, pathStyle: iceberg.vault.pathStyle, accessKey: iceberg.vault.accessKey, secretKey: iceberg.vault.secretKey },
  }));
  if (project.icebergCatalog !== name) {
    await inTransaction(deps.databases.pool('control'), ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { icebergCatalog: name }));
  }
  return name;
}

/**
 * The organisation's Iceberg catalog removed, in the engine and in Polaris, its principal and role with it: when its Data
 * Silo goes (the Warehouse purged and the last of its own databases dropped; ENG-690). Its namespaces have gone with
 * their databases by then, so the catalog is empty. Nothing to do where it never had one.
 */
export async function removeIcebergCatalog(deps: AccessDeps, ctx: Context, project: WarehouseProject): Promise<void> {
  const name = project.icebergCatalog;
  if (name === null) return;
  await dataSiloOf(deps).admin.run(dropCatalog(name));
  if (deps.iceberg === undefined) {
    // The cell no longer names its catalog service: the engine's side is gone; Polaris's is left, and logged.
    deps.logger.failure(`the organisation's Iceberg catalog ${name} could not be removed from Polaris: the cell names no Iceberg catalog`,
      new Error('no Iceberg catalog configured'), { event: 'data_silo.iceberg_catalog_left', organisationId: project.organisationId });
  } else {
    await deps.iceberg.polaris.removeOrganisationCatalog(name);
  }
  await inTransaction(deps.databases.pool('control'), ctx.request, (db) => warehouseProjectRepo.update(db, project.id, { icebergCatalog: null }));
}

// ----------------------------------------------------------------------------- deleted rows' bytes (ENG-690)

/** Every file a table's snapshots name: data and delete files, manifests and manifest lists. */
async function namedFiles(engine: Pick<DorisAdapter, 'run'>, table: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const r of (await engine.run(icebergAllFiles(table))).rows) out.add(String(r['file_path']));
  for (const r of (await engine.run(icebergAllManifests(table))).rows) out.add(String(r['path']));
  for (const r of (await engine.run(icebergManifestLists(table))).rows) out.add(String(r['manifest_list']));
  return out;
}

/**
 * The bytes of an Iceberg table's deleted rows removed from the store (ENG-690). Its data files are rewritten without the
 * deleted rows, every snapshot but the latest is expired, and the files the table no longer names (old data and delete
 * files, manifests and manifest lists, which can hold column bounds) are deleted from the store with every version of
 * each. The engine's own expiry drops them from the table but leaves them in the store (measured on 4.2.0, 23 December
 * 2026), so Silo deletes exactly the difference between what the table named before and after: files committed and no
 * longer named, never a write in flight. Only files inside the organisation's own Iceberg prefix are touched.
 *
 * The history it expires goes with it: reads as at an earlier time, and clones of an earlier time. D-27: each night with
 * seven days kept (cleanIcebergTables), and on request with none kept (removeDeletedRowsNow).
 */
export async function removeDeletedRowsBytes(parts: {
  engine: Pick<DorisAdapter, 'run'>;
  store: Pick<ObjectStore, 'purge'>;
  /** The store's bucket as Silo names it, and the vault bucket's own name in the files' addresses. */
  bucket: Bucket;
  vaultBucket: string;
  /** The organisation's Iceberg prefix in the vault bucket: <cell>/<vault>/iceberg. */
  within: string;
}, table: string, options: {
  /**
   * D-27's nightly run: the history since this time is kept, and the table is rewritten only where its current snapshot
   * holds deleted rows. Without it (on request) the table is always rewritten and only its latest snapshot kept.
   */
  keepSince?: Date | undefined;
} = {}): Promise<{ removed: number; ms: number }> {
  const started = Date.now();
  const before = await namedFiles(parts.engine, table);
  const rewrite = options.keepSince === undefined
    || Number((await parts.engine.run(icebergDeleteFileCount(table))).rows[0]?.['n'] ?? 0) > 0;
  if (rewrite) await parts.engine.run(rewriteIcebergTable(table));
  await parts.engine.run(expireIcebergSnapshots(table, options.keepSince));
  const after = await namedFiles(parts.engine, table);
  const gone = [...before].filter((f) => !after.has(f)).map((address) => {
    const match = /^(?:s3a?|gs):\/\/([^/]+)\/(.+)$/.exec(address);
    if (match === null || match[1] !== parts.vaultBucket) {
      throw new AppError('internal', 'an Iceberg file lies outside the Data Silo\'s store', { code: 'data_silo.iceberg_file_outside' });
    }
    return objectKey.icebergFile(parts.within, match[2]!);
  });
  for (const key of gone) await parts.store.purge(parts.bucket, key);
  return { removed: gone.length, ms: Date.now() - started };
}

// ----------------------------------------------------------------------------- when they go (ENG-708, D-27)

/** How long an Iceberg table's history is kept before the nightly run removes it, with the bytes of rows deleted before. */
export const ICEBERG_HISTORY_DAYS = 7;
const DAY_MS = 86_400_000;
const BATCH = 200;

/** The removal's parts for one organisation's Data Silo. */
function partsFor(deps: AccessDeps, project: WarehouseProject) {
  const iceberg = mustHaveIceberg(deps);
  if (iceberg.vaultStore === undefined) {
    throw new AppError('internal', 'Silo cannot reach the Data Silo\'s store to remove files', { code: 'data_silo.iceberg_store_unreachable' });
  }
  return {
    engine: dataSiloOf(deps).admin, store: iceberg.vaultStore, bucket: 'files' as const, vaultBucket: iceberg.vault.bucket,
    within: `${iceberg.cellId}/${project.dataSiloVault!}/iceberg`,
  };
}

/** An Iceberg database's tables, as the engine lists them; its views hold no rows and are left out. */
async function tablesOf(deps: AccessDeps, engineName: string): Promise<string[]> {
  const listed = await dataSiloOf(deps).admin.run(listOwnTables(engineName));
  return listed.rows.filter((r) => !String(r['table_type']).toUpperCase().includes('VIEW')).map((r) => String(r['table_name']));
}

/** One removal at a time in a database, across replicas: the nightly run and "remove now" never overlap there. */
function oneAtATime<T>(deps: AccessDeps, organisationId: string, databaseId: string, work: () => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }> {
  if (deps.data === undefined) return work().then((value) => ({ acquired: true as const, value }));
  return withLock(deps.data, lockKeys, lockKeys.key(organisationId, { purpose: 'iceberg_deleted_rows', resourceId: databaseId }), work, { ttlSeconds: 30 });
}

/**
 * The nightly run (D-27): in every organisation's Iceberg databases, each table with deleted rows rewritten without them,
 * its history older than seven days expired, and the files no longer named deleted from the store. One table failing is
 * logged and the rest go on; a database another replica is working on is left to it. Counts only.
 */
export async function cleanIcebergTables(deps: AccessDeps, now: Date = new Date()): Promise<{ tables: number; removed: number; failed: number }> {
  const total = { tables: 0, removed: 0, failed: 0 };
  if (deps.iceberg === undefined || deps.dataSilo === undefined) return total;
  const keepSince = new Date(now.getTime() - ICEBERG_HISTORY_DAYS * DAY_MS);
  const pool = deps.databases.pool('control');
  let after: string | null = null;
  for (;;) {
    const batch = await inTransaction(pool, {}, (db) => dataSiloDatabaseRepo.icebergAcross(db, after, BATCH), { readOnly: true });
    for (const { organisationId, id } of batch) {
      const request = { organisationId };
      const { database, project } = await inTransaction(pool, request, async (db) => ({
        database: await dataSiloDatabaseRepo.findById(db, id), project: await warehouseProjectRepo.findByOrganisationId(db, organisationId),
      }), { readOnly: true });
      if (database === undefined || database.status !== 'active' || project?.dataSiloVault == null) continue;
      await oneAtATime(deps, organisationId, id, async () => {
        let tables: string[];
        try {
          tables = await tablesOf(deps, database.engineName);
        } catch (error) {
          total.failed += 1;
          deps.logger.failure('an Iceberg database\'s tables could not be listed for the nightly removal of deleted rows', error,
            { event: 'data_silo.iceberg_clean_failed', organisationId, resourceType: 'data_silo_database', resourceId: id });
          return;
        }
        for (const table of tables) {
          try {
            const done = await removeDeletedRowsBytes(partsFor(deps, project), `${database.engineName}.${table}`, { keepSince });
            total.tables += 1;
            total.removed += done.removed;
            if (done.removed > 0) {
              await inTransaction(pool, request, (db) => recordEvent(db, request, uuidv7(), {
                event: 'data_silo_deleted_rows_removed', resource: { type: 'data_silo_database', id },
                detail: { table, files_removed: done.removed, history_days: ICEBERG_HISTORY_DAYS, nightly: true }, service: 'warehouse-access',
              }));
            }
          } catch (error) {
            total.failed += 1;
            deps.logger.failure('an Iceberg table\'s deleted rows could not be removed tonight; the next night tries again', error,
              { event: 'data_silo.iceberg_clean_failed', organisationId, resourceType: 'data_silo_database', resourceId: id });
          }
        }
      });
    }
    if (batch.length < BATCH) return total;
    after = batch[batch.length - 1]!.id;
  }
}

/** The organisation's active Iceberg database, for a person who manages the Data Silo. */
async function icebergDatabase(deps: AccessDeps, ctx: Context, databaseId: string): Promise<{ database: DataSiloDatabase; project: WarehouseProject }> {
  const found = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => ({
    database: await dataSiloDatabaseRepo.findById(db, databaseId), project: await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!),
  }), { readOnly: true });
  if (found.database === undefined || found.database.status !== 'active' || found.project?.dataSiloVault == null) {
    throw new AppError('not_found', 'no such database', { code: 'data_silo.database_not_found' });
  }
  if (found.database.format !== 'iceberg' || found.database.sharedFrom !== null) {
    throw new AppError('conflict', 'only an Iceberg database keeps deleted rows until they are removed: the engine\'s own tables remove them as they are deleted',
      { code: 'data_silo.not_iceberg' });
  }
  return { database: found.database, project: found.project };
}

/**
 * "Remove deleted rows now" (D-27): checked and queued as background work, which removes them and tells the person when
 * it ends. Only a person who manages the Data Silo; the table must be one of the database's.
 */
export async function removeDeletedRowsNow(deps: AccessDeps, ctx: Context, databaseId: string, table: string): Promise<{ jobId: string }> {
  await demand(deps, ctx, 'data_silo.manage', 'data_silo.not_permitted');
  mustHaveIceberg(deps);
  const { database } = await icebergDatabase(deps, ctx, databaseId);
  if (!(await tablesOf(deps, database.engineName)).includes(table)) {
    throw new AppError('not_found', 'no such table in this database', { code: 'data_silo.table_not_found' });
  }
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const job = await enqueueJob(db, ctx.request, { kind: DATA_SILO_REMOVE_DELETED_ROWS_JOB, service: 'warehouse-access', subject: { databaseId, table } });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_deleted_rows_removal_started', resource: { type: 'data_silo_database', id: databaseId }, detail: { table }, service: 'warehouse-access',
    });
    return { jobId: job.id };
  });
}

/** The background work "remove now" queues: the permission and the table checked again, then every earlier version removed. */
export function removeDeletedRowsJob(deps: AccessDeps): JobHandler {
  return {
    kind: DATA_SILO_REMOVE_DELETED_ROWS_JOB,
    async run(run) {
      const subject = run.job.subject as Record<string, unknown> | null;
      const databaseId = subject?.['databaseId'];
      const table = subject?.['table'];
      if (typeof databaseId !== 'string' || typeof table !== 'string') {
        throw new AppError('validation', 'the job names no table', { code: 'data_silo.job_subject' });
      }
      const ctx = run.ctx;
      await demand(deps, ctx, 'data_silo.manage', 'data_silo.not_permitted');
      const { database, project } = await icebergDatabase(deps, ctx, databaseId);
      if (!(await tablesOf(deps, database.engineName)).includes(table)) {
        throw new AppError('not_found', 'the table is no longer in this database', { code: 'data_silo.table_not_found' });
      }
      await run.stage('removing');
      const outcome = await oneAtATime(deps, ctx.request.organisationId!, databaseId,
        () => removeDeletedRowsBytes(partsFor(deps, project), `${database.engineName}.${table}`));
      if (!outcome.acquired) {
        throw new AppError('conflict', 'Silo is already removing deleted rows in this database; try again in a few minutes', { code: 'data_silo.iceberg_removal_running' });
      }
      await inTransaction(deps.databases.pool('control'), ctx.request, (db) => recordEvent(db, ctx.request, ctx.correlationId, {
        event: 'data_silo_deleted_rows_removed', resource: { type: 'data_silo_database', id: databaseId },
        detail: { table, files_removed: outcome.value.removed, history_days: 0, nightly: false }, service: 'warehouse-access',
      }));
      return { databaseId, table, filesRemoved: outcome.value.removed };
    },
  };
}
