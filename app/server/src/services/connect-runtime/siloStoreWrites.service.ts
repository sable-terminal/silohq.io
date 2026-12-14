// D326: Silo's own operations on the customer's database or warehouse a Silo is kept in
// (contracts/connect-runtime/siloStore.contract.ts), and the check run before one is chosen.
//
// This service finds the Silo and its store (the connection and schema chosen when it was made),
// holds the connection to what any write needs, and gets the execution grant for statements that
// go through the Silo Agent: actions signs it for exactly them (10.4), and it is checked here
// before they leave the cell, and again by the agent. The statements themselves are the SQL
// engine's, generated and run by protocols/sql/storeRun.protocol.ts.
//
// Values are record values in flight: never logged, never in an error.

import { randomBytes } from 'node:crypto';
import type { z } from 'zod';
import { signSiloStoreGrant } from '../../contracts/actions/grant.contract.ts';
import type { StoreCheckStep, StoreOperation, StoreRead } from '../../contracts/connect-runtime/siloStore.contract.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { Connection } from '../../models/connect/connection.model.ts';
import { siloRepo } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { requireOnSite } from './keptOnSite.service.ts';
import { statementsDigest, verifyExecutionGrant } from '../actions/grants.service.ts';
import { SourceError, type ReadContext } from './engine.service.ts';
import { checkStore, problemOf, readOperation, runOperations, storeDialectOf, type Authorise } from './protocols/sql/storeRun.protocol.ts';
import type { RuntimeDeps } from './read.service.ts';
import { contextFor, load, type Caller } from './write.service.ts';

/** The grant for exactly these statements, from actions, for the Silo or the check; checked before they leave the cell. */
function authoriser(deps: RuntimeDeps, caller: Caller, connection: Connection, schema: string, authority: { siloId: string } | { checkId: string }): Authorise {
  return async (sent) => {
    const grant = await deps.services.call(signSiloStoreGrant, {
      body: { connectionId: connection.id, schema, ...authority, statements: sent.length, payloadSha256: statementsDigest(sent) },
    }, { request: caller.request, correlationId: caller.correlationId, signal: caller.signal });
    if (deps.grantKey !== undefined) {
      verifyExecutionGrant(deps.grantKey, grant, { organisationId: connection.organisationId, connectionId: connection.id, object: 'silo_store', statements: sent });
    }
    return grant;
  };
}

/** A failure on the store, as the caller sees it: what the system said, by code, never what was sent. */
function storeFailed(error: unknown): AppError {
  if (isAppError(error) && !(error instanceof SourceError)) return error;
  const { problem, code } = problemOf(error);
  return new AppError('upstream', `the store refused it: ${problem}`, { code: 'silo_store.refused', details: { reason: code }, cause: error });
}

/**
 * Operations that add to the store need a connection that has earned writes; removing what Silo put
 * there does not (an update that only clears values removes).
 */
const ADDS: ReadonlySet<StoreOperation['op']> = new Set(['create_table', 'add_columns', 'insert_rows', 'set_certain']);
const adds = (op: StoreOperation): boolean => ADDS.has(op.op) || (op.op === 'update_rows' && op.set.some((s) => s.value !== null));

/** The Silo and its store: the connection and schema chosen when it was made. */
async function keptSilo(deps: RuntimeDeps, caller: Caller, siloId: string) {
  const silo = await inTransaction(deps.databases.pool('control'), caller.request, (db) => siloRepo.findById(db, siloId), { readOnly: true });
  if (silo === undefined) throw new AppError('not_found', 'no such Silo', { code: 'silo.not_found' });
  if (silo.rowsConnectionId === null || silo.rowsSchema === null) {
    throw new AppError('validation', 'the Silo is kept in Silo\'s own storage', { code: 'silo_store.not_kept' });
  }
  return { silo, schema: silo.rowsSchema, connectionId: silo.rowsConnectionId };
}

export async function runSiloStore(deps: RuntimeDeps, caller: Caller, siloId: string, operations: StoreOperation[])
  : Promise<{ results: { affected: number | null }[]; transactional: boolean }> {
  const { silo } = await keptSilo(deps, caller, siloId);
  if (silo.status === 'disabled') throw new AppError('conflict', 'the Silo is disabled', { code: 'silo_store.silo_disabled' });
  const { connection, manifest } = await load(deps, caller, silo.rowsConnectionId!, false);
  const adding = operations.some(adds);
  if (adding && silo.status === 'purging') throw new AppError('conflict', 'the Silo is being purged', { code: 'silo_store.silo_purging' });
  if (adding && !connection.writesEnabled) {
    throw new AppError('forbidden', 'the store\'s connection has not earned writes: its write class has not passed (spec 17.1)', { code: 'write.not_enabled' });
  }
  const ctx = contextFor(deps, caller, connection, manifest, 'mutation');
  // Removing what Silo put there is never refused, so a purge always reaches it (ENG-593).
  if (adding) requireOnSite(deps, manifest, 'rows');
  try {
    return await runOperations(ctx, silo.rowsSchema!, operations, authoriser(deps, caller, connection, silo.rowsSchema!, { siloId }));
  } catch (error) {
    throw storeFailed(error);
  }
}

/**
 * A read of the Silo's own tables in its store (the Warehouse kept there): reads need no grant,
 * as a connection's reads never do, and go as the store's ordinary queries go.
 */
export async function readSiloStore(deps: RuntimeDeps, caller: Caller, siloId: string, read: StoreRead)
  : Promise<{ rows: Record<string, z.core.util.JSONType>[]; count: number | null }> {
  const { schema, connectionId } = await keptSilo(deps, caller, siloId);
  const { connection, manifest } = await load(deps, caller, connectionId, false);
  const ctx = contextFor(deps, caller, connection, manifest, 'query');
  try {
    // Every value read back is JSON: text, a number, a boolean, or the JSON a column held.
    return await readOperation(ctx, schema, read) as { rows: Record<string, z.core.util.JSONType>[]; count: number | null };
  } catch (error) {
    throw storeFailed(error);
  }
}

type CheckStep = { step: StoreCheckStep; ok: boolean; problem: string | null; code: string | null };

/**
 * Before a Silo is kept in a store, as the person choosing it: the connection must be live, a
 * database or warehouse Silo keeps rows in, and have earned writes; then the scratch table's
 * steps (storeRun.protocol.ts), each saying whether it held.
 */
export async function checkSiloStore(deps: RuntimeDeps, caller: Caller, input: { connectionId: string; schema: string })
  : Promise<{ ok: boolean; dialect: string | null; steps: CheckStep[] }> {
  let ctx: ReadContext;
  let connection: Connection;
  let dialect: string;
  try {
    const loaded = await load(deps, caller, input.connectionId, false);
    connection = loaded.connection;
    ctx = contextFor(deps, caller, connection, loaded.manifest, 'mutation');
    dialect = storeDialectOf(ctx);
    requireOnSite(deps, loaded.manifest, 'rows');
    if (connection.status !== 'active') throw new AppError('conflict', `the connection is ${connection.status}, not active`, { code: 'connection.not_active' });
    if (!connection.writesEnabled) {
      throw new AppError('forbidden', 'the connection has not earned writes: run its write tests first', { code: 'write.not_enabled' });
    }
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { ok: false, dialect: null, steps: [{ step: 'connection', ok: false, ...problemOf(error) }] };
  }
  const scratch = { table: `silo_check_${randomBytes(6).toString('hex')}`, rowRef: `check_${randomBytes(8).toString('hex')}`, fileId: uuidv7() };
  const out = await checkStore(ctx, input.schema, scratch, authoriser(deps, caller, connection, input.schema, { checkId: uuidv7() }));
  return { ok: out.ok, dialect, steps: [{ step: 'connection', ok: true, problem: null, code: null }, ...out.steps] };
}
