// warehouse-access: scheduled SQL (ENG-689; Tommy, 22 December 2026, D-9: a Cron whose question is a Data Silo statement).
//
// The scheduler keeps the Cron (its schedule, missed-run and overlap rules, failure policy, pausing when its owner leaves)
// and calls here for the statement:
// - check, when the Cron is made: one statement of the kinds the page runs, in a database the owner may use, in an
//   organisation with a Data Silo;
// - run, at each firing: recorded in the owner's statement history (named as the Cron run's), checked again, refused once
//   the compute allowance is used (D-16), and run as the owner's engine user with their access brought into line first, so
//   the engine holds what they may read and write now. Its time counts against the allowance as any statement's does;
// - report, for a report action: the rows kept with the statement, as a CSV in Files, through Files' own export, as the
//   Cron's principal.

import { createExport } from '../../contracts/files/file.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import { dataSiloDatabaseAccessRepo, dataSiloDatabaseRepo, dataSiloStatementRepo, dataSiloStatementResultRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { AccessDeps } from './access.service.ts';
import { mustBeAvailable, mustBeOneStatement, runStatementNow } from './dataSilo.service.ts';
import { mustHaveCompute } from './dataSiloCompute.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** The largest CSV a report writes: Files' own bound for an export. */
const REPORT_BYTES = 5 * 1024 * 1024;

/** The statement and database a Cron will run, checked as its owner: what the page would run, where they may. */
export async function checkCronStatement(deps: AccessDeps, ctx: Context, input: { databaseId: string; sql: string; ownerMembershipId: string })
  : Promise<{ databaseName: string }> {
  mustBeOneStatement(input.sql);
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!));
    const database = await dataSiloDatabaseRepo.findById(db, input.databaseId);
    const level = (await dataSiloDatabaseAccessRepo.accessOf(db, input.ownerMembershipId)).find((a) => a.databaseId === input.databaseId)?.level;
    if (database === undefined || database.status !== 'active' || level === undefined) {
      throw new AppError('not_found', 'no such database, or you have not been given access to it', { code: 'data_silo.database_not_found' });
    }
    return { databaseName: database.name };
  }, { readOnly: true });
}

/**
 * One firing's statement, started now as the Cron's owner and recorded in their history; the scheduler reads it until it
 * ends. One a restart leaves unfinished is failed by the statements' sweep, and the Cron runs again at its next time.
 */
export async function runCronStatement(deps: AccessDeps, ctx: Context, input: { databaseId: string; sql: string; ownerMembershipId: string; automationRunId: string })
  : Promise<{ statementId: string }> {
  const pool = deps.databases.pool('control');
  const owner = { request: { organisationId: ctx.request.organisationId!, membershipId: input.ownerMembershipId }, correlationId: ctx.correlationId };
  const id = uuidv7();
  await inTransaction(pool, owner.request, async (db) => {
    mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, owner.request.organisationId));
    // D-16: none once the organisation's compute allowance is used; the Cron's failure policy says what follows.
    await mustHaveCompute(deps, db);
    await dataSiloStatementRepo.insert(db, {
      id, organisationId: owner.request.organisationId, membershipId: input.ownerMembershipId, databaseId: input.databaseId, sqlText: input.sql,
      automationRunId: input.automationRunId,
    });
  });
  void runStatementNow(deps, owner, id, { signal: new AbortController().signal, stage: async () => undefined }).catch(async (error: unknown) => {
    deps.logger.failure('a Cron\'s Data Silo statement could not be run', error, { event: 'data_silo.cron_statement_failed', organisationId: owner.request.organisationId });
    await inTransaction(pool, owner.request, (db) => dataSiloStatementRepo.finish(db, id, {
      status: 'failed', failureCode: 'data_silo.failed', failureMessage: 'The statement could not be run. It runs again at the Cron\'s next time.',
    })).catch(() => undefined);
  });
  return { statementId: id };
}

/** A Cron run's statement as it stands, with the rows kept once it has ended. */
export async function readCronStatement(deps: AccessDeps, ctx: Context, statementId: string) {
  return inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const s = await dataSiloStatementRepo.findById(db, statementId);
    if (s === undefined || s.automationRunId === null) throw new AppError('not_found', 'no such Cron statement', { code: 'data_silo.cron_statement_not_found' });
    const r = s.finishedAt === null ? undefined : await dataSiloStatementResultRepo.findLive(db, statementId, new Date().toISOString());
    return {
      statementId, status: s.status, failureCode: s.failureCode, failureMessage: s.failureMessage,
      columns: (r?.columns as { name: string; type: string }[] | undefined)?.map((c) => c.name) ?? [],
      rows: (r?.rows as (string | null)[][] | undefined) ?? [],
      rowsReturned: s.rowsReturned, rowsAffected: s.rowsAffected === null ? null : Number(s.rowsAffected), truncated: s.truncated,
    };
  }, { readOnly: true });
}

/** A value as CSV (RFC 4180): quoted where it holds a separator, a quote or a line break; null as nothing. */
const cell = (v: string | null): string => (v === null ? '' : /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);

/** A report action's file: the rows a Cron run's statement kept, as CSV in Files, made as the Cron's principal. */
export async function reportCronStatement(deps: AccessDeps, ctx: Context, input: { statementId: string; automationRunId: string; name: string; folderId?: string | undefined })
  : Promise<{ fileId: string; rows: number }> {
  const pool = deps.databases.pool('control');
  const { statement, result, siloId } = await inTransaction(pool, ctx.request, async (db) => ({
    statement: await dataSiloStatementRepo.findById(db, input.statementId),
    result: await dataSiloStatementResultRepo.findLive(db, input.statementId, new Date().toISOString()),
    siloId: (await warehouseProjectRepo.findByOrganisationId(db, ctx.request.organisationId!))?.siloId,
  }), { readOnly: true });
  if (statement === undefined || statement.automationRunId !== input.automationRunId || result === undefined || siloId === undefined) {
    throw new AppError('not_found', 'the Cron run\'s statement has no rows to report', { code: 'data_silo.cron_report_missing' });
  }
  const columns = (result.columns as { name: string }[]).map((c) => c.name);
  const rows = result.rows as (string | null)[][];
  const lines = [columns.map(cell).join(','), ...rows.map((r) => r.map(cell).join(','))];
  const content = Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
  if (content.length > REPORT_BYTES) {
    throw new AppError('bounds', 'the rows are more than a report holds (5 MB): narrow the statement, or export the table from the Data Silo page', { code: 'data_silo.cron_report_too_large' });
  }
  const file = await deps.services.call(createExport, {
    body: {
      name: input.name, contentType: 'text/csv', content: content.toString('base64'),
      source: { kind: 'cron_report', automationRunId: input.automationRunId }, ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      // Made from the organisation's Data Silo, which holds no marked data (D-8).
      inputs: [{ node: { kind: 'silo', refId: siloId, version: '1' }, relation: 'exported_from' }],
      printedMarkingIds: [], fieldPolicies: [], connectionIds: [],
    },
  }, { request: ctx.request, correlationId: ctx.correlationId, idempotencyKey: `${input.automationRunId}.${input.statementId}` });
  return { fileId: file.id, rows: rows.length };
}
