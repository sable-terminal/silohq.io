// warehouse-access: each organisation's Iceberg catalog (ENG-690; Tommy, 22 December 2026, D-10, D-11 and D-23;
// docs/siloDataSilo.doc.md). Made on the organisation's first Iceberg database:
// - in Apache Polaris, the organisation's catalog over its own prefix in the cell's store (<cell>/<vault>/iceberg), and a
//   principal reaching only that catalog, its secret derived from the cell's key (never stored);
// - in the engine, a catalog of the same name (ice_<prefix>) signed in as that principal: credentials for one table at a
//   time where the store gives them (STS), the vault's keys otherwise.
// Each organisation's databases are then namespaces in it, with the same read and write roles as its own databases.

import { derivedPassword, type DorisAdapter } from '../../infra/doris.infra.ts';
import { objectKey, type Bucket, type ObjectStore } from '../../infra/objectStorage.infra.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { CatalogStorage, PolarisAdapter } from '../../infra/polaris.infra.ts';
import type { WarehouseProject } from '../../models/siloes/index.model.ts';
import { warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import {
  createIcebergCatalog, dropCatalog, expireIcebergSnapshots, icebergAllFiles, icebergAllManifests, icebergManifestLists, rewriteIcebergTable,
} from '../warehouse-schema/generator/doris.generator.ts';
import { dataSiloOf } from '../warehouse-schema/warehouse.service.ts';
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
 * The table's history before now goes with it: reads as at an earlier time, and clones of an earlier time. When this
 * runs, and how long history is kept otherwise, is decision D-27.
 */
export async function removeDeletedRowsBytes(parts: {
  engine: Pick<DorisAdapter, 'run'>;
  store: Pick<ObjectStore, 'purge'>;
  /** The store's bucket as Silo names it, and the vault bucket's own name in the files' addresses. */
  bucket: Bucket;
  vaultBucket: string;
  /** The organisation's Iceberg prefix in the vault bucket: <cell>/<vault>/iceberg. */
  within: string;
}, table: string): Promise<{ removed: number; ms: number }> {
  const started = Date.now();
  const before = await namedFiles(parts.engine, table);
  await parts.engine.run(rewriteIcebergTable(table));
  await parts.engine.run(expireIcebergSnapshots(table));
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
