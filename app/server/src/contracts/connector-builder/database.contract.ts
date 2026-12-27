// A customer's own database, connected from the app (ENG-768, 27 Dec 2026). Silo reaches a database inside the
// customer's network through their Silo Agent, which runs each statement; the login is kept by the cell and sealed to
// the agent for each piece of work, with the host, port and database the connection holds (spec 10.7). Its connector
// is made from what the database itself declares: first the ANSI information_schema views, read once the login is
// given; then one object per table with a primary key, its columns as fields and its declared foreign keys as links.
// No model writes any of it, so it is on every plan (connector source route "database"), and the registry accepts
// only SQL for such a connector.

import { z } from 'zod';
import { defineContract } from '../endpoint.contract.ts';

/**
 * A database's grammar, as a manifest's SQL protocol names it: the SQL engine alone tells them apart and decides which
 * the Silo Agent connects from the app (connector-builder refuses any other with build.database_engine_unknown).
 */
export type DatabaseEngine = string;

/** A host name or an IP address, as the agent's host resolves it. */
const host = z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9]([A-Za-z0-9.\-:]*[A-Za-z0-9])?$/, 'a host name or an IP address');

export const connectDatabase = defineContract({
  service: 'connector-builder', name: 'connectDatabase', method: 'POST', path: '/v1/builds/databases', callers: ['gateway'],
  // A retry with the same key answers with the connection it made.
  context: 'organisation', idempotency: 'keyed',
  body: z.strictObject({
    /** How people will know it: "Orders database". */
    name: z.string().trim().min(1).max(200),
    engine: z.string().regex(/^[a-z][a-z0-9_]{1,31}$/),
    /** The Silo Agent pool on a network that reaches the database. */
    agentPoolId: z.uuid(),
    /** Its team; absent, the maker's own (ENG-762). */
    owningScopeId: z.uuid().optional(),
    host,
    port: z.int().min(1).max(65_535),
    database: z.string().trim().min(1).max(128),
    /** Postgres only: how the agent's connection is encrypted. */
    sslmode: z.enum(['disable', 'require', 'verify-full']).optional(),
  }),
  response: z.object({ connectorId: z.uuid(), connectionId: z.uuid() }),
  status: 201,
  maxBodyBytes: 4_096,
});

/** A table left out of the connector, and why: Silo needs a primary key to tell its records apart. */
export const leftOutTable = z.object({ table: z.string().max(260), why: z.enum(['no_key', 'no_columns', 'too_many']) });

/**
 * Reads the database's own tables, columns and keys through the agent, as the person, and makes the connector from them:
 * a new version the connection moves to while it is still being set up (draft or testing). Read again after the
 * database changes, it makes another.
 */
export const readDatabaseTables = defineContract({
  service: 'connector-builder', name: 'readDatabaseTables', method: 'POST', path: '/v1/builds/databases/:connectionId/tables', callers: ['gateway'],
  context: 'organisation', idempotency: 'none',
  timeoutMs: 240_000,
  params: z.strictObject({ connectionId: z.uuid() }),
  body: z.strictObject({
    /** The schemas to read; absent, every one the login can see but the database's own catalogue. */
    schemas: z.array(z.string().trim().min(1).max(128)).min(1).max(50).optional(),
  }),
  response: z.object({
    /** Tables now in its connector, and the links between them its foreign keys declare. */
    tables: z.int(),
    links: z.int(),
    leftOut: z.array(leftOutTable).max(500),
    /** The schemas the tables were found in. */
    schemas: z.array(z.string()).max(200),
    manifestId: z.uuid(),
    version: z.string(),
  }),
  maxBodyBytes: 8_192,
});
