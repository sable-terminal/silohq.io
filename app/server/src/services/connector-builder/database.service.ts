// A customer's own database, connected from the app (ENG-768). See contracts/connector-builder/database.contract.ts.
//
// connectDatabase makes a private connector of source route "database" whose first version (0.1.0) declares the
// ANSI information_schema views as objects, and a connection of it through the person's Silo Agent pool, holding the
// host, port and database (the login follows on the connection's page, kept by the cell). readDatabaseTables reads
// those views through the agent as the person, by schema inference's catalogue mode, and makes the next version from
// what the database declares: an object per table with a primary key, its columns as fields, its single-column foreign
// keys as links. Nothing is guessed; what is left out is said with why. Every version is a release (0.1.0, 1.0.0,
// 1.1.0…), never a draft: a draft is a connector Silo's model is still writing, and nothing here is written by one.

import { createConnection, getConnection } from '../../contracts/connect-registry/connection.contract.ts';
import { createConnector, createManifestVersion, getConnector, getManifestVersion, listManifestVersions } from '../../contracts/connect-registry/connector.contract.ts';
import { setDraftConnectionVersion } from '../../contracts/connect-registry/draft.contract.ts';
import type { DatabaseEngine, leftOutTable } from '../../contracts/connector-builder/database.contract.ts';
import { CATALOGUE_OBJECTS, inferConnection, type InferredObject } from '../../contracts/schema-inference/inference.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import type { ServiceClient } from '../../infra/serviceClient.infra.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { catalogueObjects } from '../schema-inference/probeManifest.service.ts';
import { derivedKey, type Call } from '../visual-builder/versions.service.ts';
import { AGENT_DIALECT_FACTS, isAgentDialect } from '../connect-runtime/protocols/sql/checks.protocol.ts';
import type { z } from 'zod';

type Context = Pick<HandlerContext, 'request' | 'correlationId' | 'idempotencyKey'>;
type LeftOut = z.infer<typeof leftOutTable>;

export interface DatabaseDeps { services: ServiceClient }

/** How each engine is named to people, its usual port, and whether it takes an SSL mode: the SQL engine's own facts. */
const facts = (engine: DatabaseEngine): { label: string; port: number; sslmode: boolean; keysHidden?: string; systemSchemas: readonly string[] } => {
  if (!isAgentDialect(engine)) {
    throw new AppError('validation', 'Silo connects PostgreSQL, MySQL, SQL Server and Oracle databases this way', { code: 'build.database_engine_unknown' });
  }
  return AGENT_DIALECT_FACTS[engine]!;
};

/** The most tables one connector holds (a manifest's objects); more are said as left out. */
const MAX_TABLES = 500;
const CATALOGUE_NAMES: ReadonlySet<string> = new Set(Object.values(CATALOGUE_OBJECTS));

/** Its settings and login, as every version declares them, around the objects of that version. */
export function databaseManifest(engine: DatabaseEngine, name: string, version: string, objects: unknown[]): Record<string, unknown> {
  return {
    schemaVersion: '1',
    identity: { name: name.slice(0, 200), provider: facts(engine).label, version },
    transport: { viaAgent: true },
    protocol: { kind: 'sql', dialect: engine },
    params: [
      { name: 'host', label: 'Host', required: true },
      { name: 'port', label: 'Port', required: true, pattern: '^[0-9]{1,5}$' },
      { name: 'database', label: 'Database', required: true },
      ...(facts(engine).sslmode ? [{ name: 'sslmode', label: 'Encryption (SSL mode)', required: false, pattern: '^(disable|require|verify-full)$' }] : []),
    ],
    auth: {
      strategy: 'username_password',
      fields: [
        { name: 'username', kind: 'public', label: 'User', role: 'username' },
        { name: 'password', kind: 'secret', label: 'Password', role: 'password' },
      ],
    },
    objects,
  };
}

/** A table name as a manifest object's name: lower snake case, starting with a letter, at most 63 characters. */
const objectName = (raw: string): string => {
  const s = raw.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return (/^[a-z]/.test(s) ? s : `t_${s}`).slice(0, 63) || 'table';
};

/**
 * The connector's objects from what the database declares: each table with a primary key and columns, its columns as
 * fields read from the column, its declared single-column foreign keys to tables kept as links. Pure.
 */
export function tablesOf(all: readonly InferredObject[], systemSchemas: readonly string[] = []): { objects: Record<string, unknown>[]; leftOut: LeftOut[]; links: number; schemas: string[] } {
  // ENG-783: the database's own catalogue (pg_catalog and the like) is not the company's, so neither kept nor said.
  const system = new Set(systemSchemas.map((s) => s.toLowerCase()));
  const inferred = all.filter((o) => o.table?.schema == null || !system.has(o.table.schema.toLowerCase()));
  const leftOut: LeftOut[] = [];
  const kept: InferredObject[] = [];
  for (const o of inferred) {
    const table = o.table === null ? o.name : o.table.schema === null ? o.table.table : `${o.table.schema}.${o.table.table}`;
    if (o.fields.length === 0) leftOut.push({ table, why: 'no_columns' });
    else if (o.identifier === null) leftOut.push({ table, why: 'no_key' });
    else if (kept.length >= MAX_TABLES) leftOut.push({ table, why: 'too_many' });
    else kept.push(o);
  }
  const names = new Map<string, string>();
  const taken = new Set<string>();
  for (const o of kept) {
    let n = objectName(o.name);
    for (let i = 2; taken.has(n); i++) n = `${objectName(o.name).slice(0, 60)}_${i}`;
    taken.add(n);
    names.set(o.name, n);
  }
  let links = 0;
  const objects = kept.map((o) => {
    const relationships = o.relationships.filter((r) => names.has(r.targetObject)).slice(0, 100)
      .map((r) => ({ field: r.field, targetObject: names.get(r.targetObject)!, targetField: r.targetField, kind: 'foreign_key' }));
    links += relationships.length;
    // ENG-783: a primary key of several columns becomes one identifier worked out from them (row_key), so no two of the
    // table's rows are taken for one; a single column is the identifier as it is.
    const columns = o.fields.map((f) => ({ name: f.name, type: f.type, nullable: f.nullable, column: f.path.slice(0, 128), provenance: 'observed' }));
    const parts = o.identifier!.fields;
    let keyName = 'row_key';
    for (let i = 2; o.fields.some((f) => f.name === keyName); i++) keyName = `row_key_${i}`;
    const composite = parts.length > 1 && parts.length <= 8;
    return {
      name: names.get(o.name)!,
      label: (o.table?.table ?? o.name).slice(0, 200),
      identifier: composite ? [keyName] : parts,
      fields: composite ? [...columns, { name: keyName, type: 'string', nullable: false, key: parts, provenance: 'observed' }] : columns,
      source: { kind: 'sql', ...(o.table?.schema == null ? {} : { schema: o.table.schema }), table: o.table?.table ?? o.name },
      relationships,
    };
  });
  const schemas = [...new Set(inferred.map((o) => o.table?.schema).filter((s): s is string => typeof s === 'string'))].sort();
  return { objects, leftOut, links, schemas };
}

/** The next release after the connector's versions: 0.1.0 first, then 1.0.0, 1.1.0, 1.2.0… */
export function nextRelease(versions: readonly string[]): string {
  const releases = versions.map((v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)).filter((m): m is RegExpExecArray => m !== null)
    .map((m) => [Number(m[1]), Number(m[2])] as const);
  if (releases.length === 0) return '0.1.0';
  const [major, minor] = releases.reduce((a, b) => (b[0] > a[0] || (b[0] === a[0] && b[1] > a[1]) ? b : a));
  return major === 0 ? '1.0.0' : `${major}.${minor + 1}.0`;
}

/** Why reading a database's tables stopped, in a code the page says in words. */
function unread(code: string): AppError {
  const said: Record<string, string> = {
    'credential.missing': 'give the database login first: Silo reads its tables as that login',
    'source.auth': 'the database refused the login',
    'agent.no_agent': 'no Silo Agent of the pool is connected',
    source_unreachable: 'the Silo Agent could not reach the database',
  };
  return new AppError('conflict', `the tables could not be read: ${said[code] ?? code}`, { code: 'build.database_unread', details: { reason: code } });
}

export function createDatabases(deps: DatabaseDeps) {
  const call = (ctx: Context): Call => ({ request: ctx.request, correlationId: ctx.correlationId });

  async function versionsOf(ctx: Context, connectorId: string): Promise<string[]> {
    return (await deps.services.call(listManifestVersions, { params: { connectorId } }, call(ctx))).versions.map((v) => v.version);
  }

  return {
    async connect(ctx: Context, input: {
      name: string; engine: DatabaseEngine; agentPoolId: string; owningScopeId?: string | undefined; host: string; port: number; database: string;
      sslmode?: 'disable' | 'require' | 'verify-full' | undefined;
    }): Promise<{ connectorId: string; connectionId: string }> {
      const key = ctx.idempotencyKey ?? uuidv7();
      const slug = `db-${objectName(input.name).replaceAll('_', '-').slice(0, 40)}-${key.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase()}`.slice(0, 63);
      const connector = await deps.services.call(createConnector, {
        body: { slug, name: input.name, provider: facts(input.engine).label, sourceRoute: 'database' },
      }, { ...call(ctx), idempotencyKey: derivedKey(key, 'connector') });
      const version = await deps.services.call(createManifestVersion, {
        params: { connectorId: connector.id }, body: { document: databaseManifest(input.engine, input.name, '0.1.0', catalogueObjects()) as never },
      }, { ...call(ctx), idempotencyKey: derivedKey(key, '0.1.0') });
      const connection = await deps.services.call(createConnection, {
        body: {
          connectorId: connector.id, manifestId: version.id, name: input.name, agentPoolId: input.agentPoolId,
          ...(input.owningScopeId === undefined ? {} : { owningScopeId: input.owningScopeId }),
          parameters: {
            host: input.host, port: String(input.port), database: input.database,
            ...(input.sslmode === undefined || !facts(input.engine).sslmode ? {} : { sslmode: input.sslmode }),
          },
        },
      }, { ...call(ctx), idempotencyKey: derivedKey(key, 'connection') });
      return { connectorId: connector.id, connectionId: connection.id };
    },

    /** What a keyed connect made, read back for its retry. */
    async made(ctx: Context, connectionId: string): Promise<{ connectorId: string; connectionId: string }> {
      const connection = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
      return { connectorId: connection.connectorId, connectionId: connection.id };
    },

    async readTables(ctx: Context, connectionId: string, schemas: string[] | undefined) {
      const connection = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
      const connector = await deps.services.call(getConnector, { params: { connectorId: connection.connectorId } }, call(ctx));
      if (connector.sourceRoute !== 'database') {
        throw new AppError('conflict', 'this connection is not one of a database connected from its tables', { code: 'build.not_a_database' });
      }
      if (connection.status !== 'draft' && connection.status !== 'probing') {
        throw new AppError('conflict', `the connection is ${connection.status}: its tables change through a reviewed repair now`, { code: 'build.database_live' });
      }
      const current = await deps.services.call(getManifestVersion, { params: { connectorId: connector.id, versionId: connection.manifestId } }, call(ctx));
      const doc = current.document as { protocol: { dialect: DatabaseEngine }; identity: { name: string }; objects: { name: string }[] };
      const engine = doc.protocol.dialect;
      // The catalogue is read through a version declaring it: the connection's own while it has one, else a new one.
      const hasCatalogue = [...CATALOGUE_NAMES].every((n) => doc.objects.some((o) => o.name === n));
      const readFrom = hasCatalogue ? connection.manifestId : (await deps.services.call(createManifestVersion, {
        params: { connectorId: connector.id },
        body: { document: databaseManifest(engine, doc.identity.name, nextRelease(await versionsOf(ctx, connector.id)), catalogueObjects()) as never },
      }, { ...call(ctx), idempotencyKey: `db-catalogue-${uuidv7()}` })).id;
      let inferred: { schema: { objects: InferredObject[] }; failures: { code: string }[] };
      try {
        inferred = await deps.services.call(inferConnection, {
          body: { connectionId, ...(readFrom === connection.manifestId ? {} : { manifestId: readFrom }), ...(schemas === undefined ? {} : { schemas }) },
        }, { ...call(ctx), timeoutMs: 240_000 });
      } catch (error) {
        throw unread(isAppError(error) ? error.code ?? 'source.upstream' : 'source.upstream');
      }
      if (inferred.schema.objects.length === 0 && inferred.failures.length > 0) throw unread(inferred.failures[0]!.code);
      const found = tablesOf(inferred.schema.objects, facts(engine).systemSchemas);
      if (found.objects.length === 0) {
        // ENG-783: every table seen and none with a key is, as often as not, a login the database hides keys from (PostgreSQL
        // shows a read-only login no constraint on a table it holds only SELECT on): said, with what lets Silo see them.
        const allKeyless = found.leftOut.length > 0 && found.leftOut.every((t) => t.why === 'no_key');
        throw new AppError('conflict', found.leftOut.length === 0 ? 'the login sees no tables in the database'
          : allKeyless && facts(engine).keysHidden !== undefined
            ? `the login sees ${found.leftOut.length} tables but none of their keys: ${facts(engine).keysHidden}`
            : 'no table has a primary key Silo can tell its records apart by', {
            code: 'build.database_no_tables', details: { leftOut: found.leftOut.length },
          });
      }
      const version = nextRelease(await versionsOf(ctx, connector.id));
      const saved = await deps.services.call(createManifestVersion, {
        params: { connectorId: connector.id }, body: { document: databaseManifest(engine, doc.identity.name, version, found.objects) as never },
      }, { ...call(ctx), idempotencyKey: `db-tables-${uuidv7()}` });
      const fresh = await deps.services.call(getConnection, { params: { connectionId } }, call(ctx));
      await deps.services.call(setDraftConnectionVersion, { params: { connectionId }, body: { manifestId: saved.id, version: fresh.version } }, call(ctx));
      return { tables: found.objects.length, links: found.links, leftOut: found.leftOut.slice(0, 500), schemas: found.schemas.slice(0, 200), manifestId: saved.id, version: saved.version };
    },
  };
}

export type Databases = ReturnType<typeof createDatabases>;
