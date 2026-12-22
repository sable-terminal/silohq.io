// warehouse-access: alias functions in the organisation's own databases (ENG-694; Tommy, 22 December 2026, D-15: alias
// functions only, made by Silo for a person, checked as statements are).
//
// - The engine makes functions only for its administrator (checked on 4.2.0), so Silo makes one for a person who may
//   write the database. Its body is read into tokens and written again through the SQL builder
//   (warehouse-schema/generator/aliasExpression.generator.ts): the person's text never reaches the engine as text. The engine checks it again as
//   it makes it: one call of its functions at the top, no table read anywhere, no function it does not know.
// - Once made, it is called once as the person, with nulls of its parameters' types; a function that cannot run is
//   taken away again and refused in words.
// - Whoever may read the database may call it (the engine's own rule); its body is shown to them as its maker wrote it.
// - Making a function is not counted against the compute allowance: no statement of the person's runs.

import type { DataSiloFunctionView } from '../../contracts/warehouse/dataSilo.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { DataSiloFunction } from '../../models/siloes/index.model.ts';
import { dataSiloDatabaseAccessRepo, dataSiloDatabaseRepo, dataSiloFunctionRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import {
  createAliasFunction, dropAliasFunction, tryFunction, type FunctionParameterType,
} from '../warehouse-schema/generator/doris.generator.ts';
import { aliasBody } from '../warehouse-schema/generator/aliasExpression.generator.ts';
import { dataSiloOf, recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import { bringIntoLine, ensurePersonUser, mustBeAvailable, mustBeEngineTables, person } from './dataSilo.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;
type Parameter = { name: string; type: FunctionParameterType };

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

export const functionView = (f: DataSiloFunction): DataSiloFunctionView => ({
  id: f.id, name: f.name, parameters: f.parameters as Parameter[], body: f.body, createdBy: f.createdBy, createdAt: f.createdAt,
});

/** The database, where the person may write it: otherwise refused as making a table there is. */
async function writableDatabase(deps: AccessDeps, ctx: Context, databaseId: string) {
  const membershipId = person(ctx);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    const database = await dataSiloDatabaseRepo.findById(db, databaseId);
    const level = (await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).find((a) => a.databaseId === databaseId)?.level;
    if (database === undefined || database.status !== 'active' || level === undefined) {
      throw new AppError('not_found', 'no such database, or you have not been given access to it', { code: 'data_silo.database_not_found' });
    }
    if (level !== 'write') throw new AppError('forbidden', 'you can read this database but not make functions in it: ask someone who manages the Data Silo for write access', { code: 'data_silo.function_write_denied' });
    // ENG-690: the engine keeps alias functions in its own databases only.
    mustBeEngineTables(database, 'Making a function in');
    return { membershipId, project, database };
  }, { readOnly: true });
}

/** The parameters as asked: up to ten, each named once, of a type a parameter may have. */
function mustBeParameters(parameters: readonly Parameter[]): void {
  const seen = new Set<string>();
  for (const p of parameters) {
    if (!NAME.test(p.name)) throw new AppError('validation', `${p.name} is not a parameter's name: a lower-case letter, then letters, digits and underscores`, { code: 'data_silo.function_parameter' });
    if (seen.has(p.name)) throw new AppError('validation', `${p.name} is a parameter twice`, { code: 'data_silo.function_parameter' });
    seen.add(p.name);
  }
}

export async function makeFunction(deps: AccessDeps, ctx: Context, databaseId: string, input: { name: string; parameters: Parameter[]; body: string })
  : Promise<DataSiloFunctionView> {
  if (!NAME.test(input.name)) throw new AppError('validation', 'a function\'s name is a lower-case letter, then letters, digits and underscores', { code: 'data_silo.function_name' });
  mustBeParameters(input.parameters);
  // Read into tokens and written again: refused in words where it holds what a body may not.
  const body = aliasBody(input.body, input.parameters.map((p) => p.name));
  const { membershipId, project, database } = await writableDatabase(deps, ctx, databaseId);
  const pool = deps.databases.pool('control');
  if (await inTransaction(pool, ctx.request, (db) => dataSiloFunctionRepo.findLive(db, databaseId, input.name), { readOnly: true }) !== undefined) {
    throw new AppError('conflict', `${input.name} is already a function in ${database.name}: remove it first, or choose another name`, { code: 'data_silo.function_exists' });
  }
  const engine = dataSiloOf(deps);
  const types = input.parameters.map((p) => p.type);
  try {
    await engine.admin.run(createAliasFunction(database.engineName, input.name, input.parameters, body));
  } catch (error) {
    if (!isAppError(error)) throw error;
    throw new AppError('validation', 'The Data Silo could not make that function: check that each function its body calls exists, and takes those arguments.', { code: 'data_silo.function_refused' });
  }
  // Tried once as the person who made it, as they will call it.
  const user = await ensurePersonUser(deps, ctx, project, membershipId);
  await bringIntoLine(deps, ctx, membershipId, user);
  try {
    await engine.runAs({ user, password: engine.passwordOf(user) }, [tryFunction(database.engineName, input.name, types)]);
  } catch (error) {
    if (!isAppError(error)) throw error;
    await engine.admin.run(dropAliasFunction(database.engineName, input.name, types)).catch(() => undefined);
    throw new AppError('validation', 'The function was made but could not be run, so it was taken away again: check the types its body\'s calls take.', { code: 'data_silo.function_refused' });
  }
  const row = await inTransaction(pool, ctx.request, async (db) => {
    const made = await dataSiloFunctionRepo.insert(db, {
      id: uuidv7(), organisationId: ctx.request.organisationId!, databaseId, name: input.name, parameters: input.parameters as never, body: input.body.trim(),
      createdBy: membershipId,
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_function_made', resource: { type: 'data_silo_database', id: databaseId }, detail: { function_id: made.id, parameters: input.parameters.length },
      service: 'warehouse-access',
    });
    return made;
  });
  return functionView(row);
}

export async function removeFunction(deps: AccessDeps, ctx: Context, databaseId: string, functionId: string): Promise<DataSiloFunctionView> {
  const { membershipId, database } = await writableDatabase(deps, ctx, databaseId);
  const pool = deps.databases.pool('control');
  const found = await inTransaction(pool, ctx.request, (db) => dataSiloFunctionRepo.findById(db, functionId), { readOnly: true });
  if (found === undefined || found.databaseId !== databaseId) throw new AppError('not_found', 'no such function', { code: 'data_silo.function_not_found' });
  if (found.droppedAt !== null) return functionView(found);
  const types = (found.parameters as Parameter[]).map((p) => p.type);
  await dataSiloOf(deps).admin.run(dropAliasFunction(database.engineName, found.name, types)).catch((error: unknown) => {
    // Gone from the engine already (its database dropped and made again, by hand): only Silo's record is left to end.
    if (!isAppError(error)) throw error;
  });
  const row = await inTransaction(pool, ctx.request, async (db) => {
    const dropped = (await dataSiloFunctionRepo.markDropped(db, functionId, membershipId)) ?? found;
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_function_removed', resource: { type: 'data_silo_database', id: databaseId }, detail: { function_id: functionId }, service: 'warehouse-access',
    });
    return dropped;
  });
  return functionView(row);
}

/** A database's functions, for those who may read it. */
export async function listFunctions(deps: AccessDeps, ctx: Context, databaseId: string): Promise<DataSiloFunctionView[]> {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => (await dataSiloFunctionRepo.listLive(db, databaseId)).map(functionView), { readOnly: true });
}
