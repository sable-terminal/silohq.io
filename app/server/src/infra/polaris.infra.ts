// The cell's Iceberg catalog, Apache Polaris (ENG-690; Tommy, 22 December 2026, D-10 and D-23; docs/siloDataSilo.doc.md):
// Silo's client for its management API, signed in as the realm's root principal.
//
// Silo makes, for each organisation with an Iceberg database:
// - a catalog over the organisation's own prefix in the cell's store (S3-compatible, or Google Cloud Storage), with the
//   content grant Polaris needs before a table is made with credentials handed out;
// - a principal and a principal role of the same name, holding the catalog's admin role on that catalog alone, so the
//   engine, signed in as it, reaches no other organisation's catalog (checked: it is answered "not found");
// - the principal's credentials, set by Silo (Polaris's reset): its secret is derived from the cell's key, so none is
//   stored and Silo can set it again at any time.
// Every call is idempotent: a thing already there is left as it is (its credentials set again).
//
// Measured on Polaris 1.9.1 (22 December 2026): with a role ARN, Polaris adds a KMS rule to the STS policy that
// S3-compatible stores (MinIO) refuse; Silo gives none, as the store's own STS needs none.

import { AppError } from '../utils/errors.util.ts';

export interface PolarisOptions {
  /** Where Silo reaches Polaris: its base URL (the catalog API is under /api/catalog, management under /api/management). */
  uri: string;
  realm: string;
  clientId: string;
  clientSecret: string;
  timeoutMs?: number | undefined;
}

export interface CatalogStorage {
  /** The store's API: S3 (any S3-compatible store) or Google Cloud Storage. */
  kind: 's3' | 'gcs';
  /** The bucket and prefix the organisation's Iceberg tables are kept under, e.g. s3://bucket/org/iceberg. */
  location: string;
  endpoint: string;
  region: string;
  pathStyle: boolean;
  /** Whether the store gives short-lived credentials (STS): without it Polaris hands none out. */
  sts: boolean;
}

export interface PolarisAdapter {
  /** The organisation's catalog, and its principal reaching only it, with these credentials. */
  ensureOrganisationCatalog(input: { name: string; storage: CatalogStorage; clientId: string; clientSecret: string }): Promise<void>;
  /** The organisation's catalog and principal gone (its namespaces dropped first). */
  removeOrganisationCatalog(name: string): Promise<void>;
}

/** The catalog property that lets a drop delete the table's files (Polaris's DROP_WITH_PURGE_ENABLED). */
const PURGE = 'polaris.config.drop-with-purge.enabled';

export function createPolarisAdapter(options: PolarisOptions): PolarisAdapter {
  const base = options.uri.replace(/\/$/, '');
  const timeoutMs = options.timeoutMs ?? 15_000;
  let token: { value: string; until: number } | undefined;

  const unavailable = (status?: number) => new AppError('unavailable', 'the Data Silo\'s Iceberg catalog cannot be reached', {
    code: 'data_silo.catalog_unavailable', retryable: true, ...(status === undefined ? {} : { details: { httpStatus: status } }),
  });

  async function signIn(): Promise<string> {
    if (token !== undefined && token.until > Date.now()) return token.value;
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: options.clientId, client_secret: options.clientSecret, scope: 'PRINCIPAL_ROLE:ALL' });
    const res = await fetch(`${base}/api/catalog/v1/oauth/tokens`, {
      method: 'POST', body, headers: { 'Polaris-Realm': options.realm }, signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => { throw unavailable(); });
    if (!res.ok) {
      throw res.status === 401 ? new AppError('configuration', 'the Data Silo\'s Iceberg catalog refused Silo\'s sign-in', { code: 'config.data_silo_catalog_sign_in' }) : unavailable(res.status);
    }
    const answer = await res.json() as { access_token: string; expires_in?: number };
    token = { value: answer.access_token, until: Date.now() + Math.max(60, (answer.expires_in ?? 3_600) - 60) * 1_000 };
    return token.value;
  }

  /** A management call; answers the status, so a "there already" (409) or "not there" (404) can be taken as done. */
  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const res = await fetch(`${base}/api/management/v1${path}`, {
      method, headers: { authorization: `Bearer ${await signIn()}`, 'content-type': 'application/json', 'Polaris-Realm': options.realm },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => { throw unavailable(); });
    if (res.status >= 500) throw unavailable(res.status);
    const text = await res.text();
    return { status: res.status, json: text === '' ? undefined : JSON.parse(text) as unknown };
  }

  const done = (what: string, r: { status: number }, also: readonly number[] = [409]) => {
    if (r.status < 300 || also.includes(r.status)) return;
    throw new AppError('upstream', `the Data Silo's Iceberg catalog refused ${what}`, { code: 'data_silo.catalog_refused', details: { httpStatus: r.status, step: what } });
  };

  return {
    async ensureOrganisationCatalog({ name, storage, clientId, clientSecret }) {
      const storageConfigInfo = storage.kind === 'gcs'
        ? { storageType: 'GCS', allowedLocations: [storage.location] }
        : {
          storageType: 'S3', allowedLocations: [storage.location], endpoint: storage.endpoint, region: storage.region, pathStyleAccess: storage.pathStyle,
          ...(storage.sts ? { stsEndpoint: storage.endpoint } : { stsUnavailable: true }),
        };
      // Dropping a table or database deletes its files: Polaris refuses a drop with purge unless the catalog allows it.
      const properties = { 'default-base-location': storage.location, [PURGE]: 'true' };
      done('the catalog', await call('POST', '/catalogs', { catalog: { name, type: 'INTERNAL', properties, storageConfigInfo } }));
      const now = await call('GET', `/catalogs/${name}`);
      done('reading the catalog', now, []);
      const kept = now.json as { entityVersion: number; properties: Record<string, string> };
      if (kept.properties[PURGE] !== 'true') {
        done('allowing drops to delete files', await call('PUT', `/catalogs/${name}`, { currentEntityVersion: kept.entityVersion, properties: { ...kept.properties, [PURGE]: 'true' } }), []);
      }
      done('the content grant', await call('PUT', `/catalogs/${name}/catalog-roles/catalog_admin/grants`, { grant: { type: 'catalog', privilege: 'CATALOG_MANAGE_CONTENT' } }));
      done('the principal', await call('POST', '/principals', { principal: { name } }));
      done('the principal\'s credentials', await call('POST', `/principals/${name}/reset`, { clientId, clientSecret }), []);
      done('the principal role', await call('POST', '/principal-roles', { principalRole: { name } }));
      done('the principal role\'s assignment', await call('PUT', `/principals/${name}/principal-roles`, { principalRole: { name } }));
      done('the catalog role\'s grant', await call('PUT', `/principal-roles/${name}/catalog-roles/${name}`, { catalogRole: { name: 'catalog_admin' } }));
    },
    async removeOrganisationCatalog(name) {
      done('removing the catalog', await call('DELETE', `/catalogs/${name}`), [404]);
      done('removing the principal role', await call('DELETE', `/principal-roles/${name}`), [404]);
      done('removing the principal', await call('DELETE', `/principals/${name}`), [404]);
    },
  };
}
