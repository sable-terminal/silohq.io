// The Data Silo (Silo's own warehouse, on Apache Doris; docs/siloDataSilo.doc.md, ENG-670, ENG-672):
// the cell's engine, and the object store its storage vaults keep each organisation's tables in.
// Without DATA_SILO_HOST the cell offers no Data Silo, and Silo's BigQuery or the organisation's own
// store remain. The commercial build carries it; a sovereign Data Silo waits for an approved
// specification amendment (Confluence "Silo Warehouse" spec, section 2), so that build refuses it.
//
// Customers' own tools reach the Data Silo through Silo's proxy (ENG-693; Tommy, 22 December 2026, D-19 2A), never the
// engine itself: DATA_SILO_PROXY_PORT is where it listens (no proxy without it), DATA_SILO_PROXY_ADDRESS what people are
// told to connect to, and the certificate and key it proves itself with (TLS is required of every client). Production
// names both files; elsewhere, without them, the proxy makes a certificate of its own at start, for this machine only.
//
// The vault settings reach the engine as quoted text in the statement that makes a vault (the engine
// binds nothing there), so each must be a literal the SQL builder accepts: letters, digits and
// . _ : / + = @ - only. The engine masks the access and secret keys in its audit log (checked on 4.2.0,
// 20 December 2026).

import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { parseSection, read, readSecret, zBool, zPort, type Env } from './env.config.ts';

const literal = z.string().regex(/^[A-Za-z0-9._:/+=@%-]{1,1024}$/, 'may hold only letters, digits and . _ : / + = @ - %');

const schema = z.object({
  host: z.string().min(1),
  /** The frontend's MySQL-protocol port. */
  port: zPort.default(9030),
  user: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'must be an engine user name'),
  password: z.string().default(''),
  tlsCaFile: z.string().min(1).optional(),
  /**
   * The frontend's HTTP port (its HTTPS port when TLS is on), for bulk loads (ENG-679). Without it every
   * Warehouse write is a statement.
   */
  httpPort: zPort.optional(),
  /** Which backend address the frontend redirects a bulk load to: public, private, or the engine's default. */
  loadRedirect: z.enum(['public', 'private']).optional(),
  /** From how many rows a Warehouse write is a bulk load. */
  bulkRows: z.coerce.number().int().min(1).max(10_000_000).optional(),
  vaultEndpoint: z.url().pipe(literal),
  /**
   * Where Silo itself reaches the vault's store, when that is not where the engine does (D-27: Silo deletes the files of
   * an Iceberg table's deleted rows). The engine's endpoint when not given; in local development the engine reaches the
   * store by its container name, Silo by a port on this machine.
   */
  vaultSiloEndpoint: z.url().optional(),
  vaultRegion: literal.default('eu-west-2'),
  vaultBucket: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/, 'must be a bucket name'),
  /** The engine's name for the store's API: S3 for any S3-compatible store, GCP for Google Cloud Storage. */
  vaultProvider: z.enum(['S3', 'GCP']).default('S3'),
  vaultPathStyle: zBool.default(false),
  vaultAccessKey: literal,
  vaultSecretKey: literal,
  /**
   * The cell's secret each organisation's engine user's password is derived from (ENG-676): no
   * organisation's password is stored. Changing it means setting every organisation's password again.
   */
  userKey: z.string().min(32, 'must be at least 32 characters'),
  /** The compute group the cell's Data Silos run on. */
  computeGroup: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, 'must be a compute group name').default('default_compute_group'),
  /** Each organisation's workload group: the most of the compute group's CPU and memory it may use, in percent. */
  organisationCpuPercent: z.coerce.number().int().min(1).max(100).default(50),
  organisationMemoryPercent: z.coerce.number().int().min(1).max(100).default(50),
  /**
   * The most workload groups Silo lets the engine hold, its own included (ENG-692; D-20): each costs every backend
   * threads and memory. 24 holds the engine's own, the three plans' shared groups and twenty organisations' own. This
   * build's choice, to be measured on the cell's hardware.
   */
  maxGroups: z.coerce.number().int().min(5).max(1_000).default(24),
  /** How often each Data Silo's billable bytes are measured (ENG-677). */
  meteringIntervalSeconds: z.coerce.number().int().min(1).max(86_400).default(3_600),
  /**
   * The cell's Iceberg catalog (ENG-690; D-10, D-23: Apache Polaris, its catalog in the cell's Postgres). Without it an
   * organisation's databases are the engine's own tables only (D-11's default). catalogUri is where Silo reaches its
   * APIs; catalogEngineUri where the engine does (inside the cell's network), the same when not given. Silo signs in as
   * the realm's root principal to make each organisation's catalog and principal; the engine signs in as the
   * organisation's.
   */
  catalogUri: z.url().optional(),
  catalogEngineUri: z.url().pipe(literal).optional(),
  catalogRealm: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/).default('POLARIS'),
  catalogClientId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).default('root'),
  catalogClientSecret: z.string().min(1).optional(),
  /**
   * Whether the store gives short-lived credentials (STS; measured 22 December 2026): the catalog then hands the engine
   * credentials for one table at a time. Without it the engine reads and writes the organisation's tables with the
   * vault's keys, as its own tables are.
   */
  catalogVendCredentials: zBool.default(false),
  /** Where the proxy for customers' own tools listens (ENG-693, D-19 2A); none without it. */
  proxyPort: zPort.optional(),
  proxyBind: z.string().regex(/^[0-9A-Za-z.:]{1,64}$/, 'must be an address to listen on').default('0.0.0.0'),
  /** What people's tools connect to, as host or host:port, shown on the Data Silo page. */
  proxyAddress: z.string().regex(/^[A-Za-z0-9.-]{1,253}(?::\d{1,5})?$/, 'must be a host name, or host:port').optional(),
  proxyTlsCertFile: z.string().min(1).optional(),
  proxyTlsKeyFile: z.string().min(1).optional(),
  /** The most connections the proxy holds at once, and each person's share of them. */
  proxyMaxConnections: z.coerce.number().int().min(1).max(10_000).default(200),
  proxyMaxPerPerson: z.coerce.number().int().min(1).max(1_000).default(10),
});

export type DataSiloConfig = z.output<typeof schema> & {
  /** The CA certificate the engine's TLS is checked against, read from tlsCaFile. */
  tlsCa?: string | undefined;
  /** The proxy's certificate and key, read from their files; undefined where the proxy makes its own. */
  proxyTls?: { cert: string; key: string } | undefined;
};

export function loadDataSiloConfig(env: Env, problems: string[], production: boolean): DataSiloConfig | undefined {
  if (read(env, 'DATA_SILO_HOST') === undefined) return undefined;
  const parsed = parseSection(schema, {
    host: read(env, 'DATA_SILO_HOST'),
    port: read(env, 'DATA_SILO_PORT'),
    user: read(env, 'DATA_SILO_USER'),
    password: readSecret(env, 'DATA_SILO_PASSWORD', problems),
    tlsCaFile: read(env, 'DATA_SILO_TLS_CA_FILE'),
    httpPort: read(env, 'DATA_SILO_HTTP_PORT'),
    loadRedirect: read(env, 'DATA_SILO_LOAD_REDIRECT'),
    bulkRows: read(env, 'DATA_SILO_BULK_ROWS'),
    vaultEndpoint: read(env, 'DATA_SILO_VAULT_ENDPOINT'),
    vaultSiloEndpoint: read(env, 'DATA_SILO_VAULT_SILO_ENDPOINT'),
    vaultRegion: read(env, 'DATA_SILO_VAULT_REGION'),
    vaultBucket: read(env, 'DATA_SILO_VAULT_BUCKET'),
    vaultProvider: read(env, 'DATA_SILO_VAULT_PROVIDER'),
    vaultPathStyle: read(env, 'DATA_SILO_VAULT_PATH_STYLE'),
    vaultAccessKey: read(env, 'DATA_SILO_VAULT_ACCESS_KEY'),
    vaultSecretKey: readSecret(env, 'DATA_SILO_VAULT_SECRET_KEY', problems),
    userKey: readSecret(env, 'DATA_SILO_USER_KEY', problems),
    computeGroup: read(env, 'DATA_SILO_COMPUTE_GROUP'),
    organisationCpuPercent: read(env, 'DATA_SILO_ORGANISATION_CPU_PERCENT'),
    organisationMemoryPercent: read(env, 'DATA_SILO_ORGANISATION_MEMORY_PERCENT'),
    maxGroups: read(env, 'DATA_SILO_MAX_GROUPS'),
    meteringIntervalSeconds: read(env, 'DATA_SILO_METERING_INTERVAL_SECONDS'),
    catalogUri: read(env, 'DATA_SILO_CATALOG_URI'),
    catalogEngineUri: read(env, 'DATA_SILO_CATALOG_ENGINE_URI'),
    catalogRealm: read(env, 'DATA_SILO_CATALOG_REALM'),
    catalogClientId: read(env, 'DATA_SILO_CATALOG_CLIENT_ID'),
    catalogClientSecret: readSecret(env, 'DATA_SILO_CATALOG_CLIENT_SECRET', problems),
    catalogVendCredentials: read(env, 'DATA_SILO_CATALOG_VEND'),
    proxyPort: read(env, 'DATA_SILO_PROXY_PORT'),
    proxyBind: read(env, 'DATA_SILO_PROXY_BIND'),
    proxyAddress: read(env, 'DATA_SILO_PROXY_ADDRESS'),
    proxyTlsCertFile: read(env, 'DATA_SILO_PROXY_TLS_CERT_FILE'),
    proxyTlsKeyFile: read(env, 'DATA_SILO_PROXY_TLS_KEY_FILE'),
    proxyMaxConnections: read(env, 'DATA_SILO_PROXY_MAX_CONNECTIONS'),
    proxyMaxPerPerson: read(env, 'DATA_SILO_PROXY_MAX_PER_PERSON'),
  }, {
    host: 'DATA_SILO_HOST', port: 'DATA_SILO_PORT', user: 'DATA_SILO_USER', password: 'DATA_SILO_PASSWORD', tlsCaFile: 'DATA_SILO_TLS_CA_FILE',
    httpPort: 'DATA_SILO_HTTP_PORT', loadRedirect: 'DATA_SILO_LOAD_REDIRECT', bulkRows: 'DATA_SILO_BULK_ROWS',
    vaultEndpoint: 'DATA_SILO_VAULT_ENDPOINT', vaultSiloEndpoint: 'DATA_SILO_VAULT_SILO_ENDPOINT', vaultRegion: 'DATA_SILO_VAULT_REGION', vaultBucket: 'DATA_SILO_VAULT_BUCKET',
    vaultProvider: 'DATA_SILO_VAULT_PROVIDER', vaultPathStyle: 'DATA_SILO_VAULT_PATH_STYLE', vaultAccessKey: 'DATA_SILO_VAULT_ACCESS_KEY',
    vaultSecretKey: 'DATA_SILO_VAULT_SECRET_KEY', userKey: 'DATA_SILO_USER_KEY', computeGroup: 'DATA_SILO_COMPUTE_GROUP',
    organisationCpuPercent: 'DATA_SILO_ORGANISATION_CPU_PERCENT', organisationMemoryPercent: 'DATA_SILO_ORGANISATION_MEMORY_PERCENT', maxGroups: 'DATA_SILO_MAX_GROUPS',
    meteringIntervalSeconds: 'DATA_SILO_METERING_INTERVAL_SECONDS',
    catalogUri: 'DATA_SILO_CATALOG_URI', catalogEngineUri: 'DATA_SILO_CATALOG_ENGINE_URI', catalogRealm: 'DATA_SILO_CATALOG_REALM',
    catalogClientId: 'DATA_SILO_CATALOG_CLIENT_ID', catalogClientSecret: 'DATA_SILO_CATALOG_CLIENT_SECRET', catalogVendCredentials: 'DATA_SILO_CATALOG_VEND',
    proxyPort: 'DATA_SILO_PROXY_PORT', proxyBind: 'DATA_SILO_PROXY_BIND', proxyAddress: 'DATA_SILO_PROXY_ADDRESS',
    proxyTlsCertFile: 'DATA_SILO_PROXY_TLS_CERT_FILE', proxyTlsKeyFile: 'DATA_SILO_PROXY_TLS_KEY_FILE',
    proxyMaxConnections: 'DATA_SILO_PROXY_MAX_CONNECTIONS', proxyMaxPerPerson: 'DATA_SILO_PROXY_MAX_PER_PERSON',
  }, problems);
  if (parsed === undefined) return undefined;
  if (parsed.catalogUri !== undefined && parsed.catalogClientSecret === undefined) {
    problems.push('DATA_SILO_CATALOG_CLIENT_SECRET: the Iceberg catalog is signed in to with its root principal\'s secret');
  }
  // Decision 2, 20 December 2026: TLS between Silo and the engine.
  if (production && parsed.tlsCaFile === undefined) {
    problems.push('DATA_SILO_TLS_CA_FILE: production reaches the Data Silo engine over TLS');
  }
  let tlsCa: string | undefined;
  if (parsed.tlsCaFile !== undefined) {
    try {
      tlsCa = readFileSync(parsed.tlsCaFile, 'utf8');
    } catch {
      problems.push('DATA_SILO_TLS_CA_FILE: the file cannot be read');
    }
  }
  // ENG-693 (D-19 2A): the proxy proves itself with the cell's certificate in production; both files or neither.
  let proxyTls: { cert: string; key: string } | undefined;
  if ((parsed.proxyTlsCertFile === undefined) !== (parsed.proxyTlsKeyFile === undefined)) {
    problems.push('DATA_SILO_PROXY_TLS_CERT_FILE, DATA_SILO_PROXY_TLS_KEY_FILE: give both, or neither');
  } else if (parsed.proxyTlsCertFile !== undefined && parsed.proxyTlsKeyFile !== undefined) {
    try {
      proxyTls = { cert: readFileSync(parsed.proxyTlsCertFile, 'utf8'), key: readFileSync(parsed.proxyTlsKeyFile, 'utf8') };
    } catch {
      problems.push('DATA_SILO_PROXY_TLS_CERT_FILE, DATA_SILO_PROXY_TLS_KEY_FILE: a file cannot be read');
    }
  }
  if (production && parsed.proxyPort !== undefined && parsed.proxyAddress === undefined) {
    problems.push('DATA_SILO_PROXY_ADDRESS: the address people\'s tools connect to, as the cell\'s certificate names it');
  }
  if (production && parsed.proxyPort !== undefined && parsed.proxyTlsCertFile === undefined) {
    problems.push('DATA_SILO_PROXY_TLS_CERT_FILE: production\'s proxy for customers\' tools proves itself with the cell\'s certificate');
  }
  return { ...parsed, tlsCa, proxyTls };
}
