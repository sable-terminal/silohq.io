// A person's own tools in the Data Silo (ENG-693; Tommy, 22 December 2026, D-19 2A): their BI tool, a notebook or the
// mysql client reaches the Data Silo through Silo's proxy (workers/warehouse-access/toolsProxy.worker.ts), never the
// engine, signed in with a credential the person makes on the Data Silo page.
//
// - A credential: a user name carrying the organisation's prefix and a password shown once, kept as its SHA-256 (256
//   random bits, a Silo token: silo_sql_…), labelled, ending after 30, 90 or 365 days, revocable. At most ten of a
//   person's sign in at once. It signs in only while its person is an active member, the organisation active and its
//   Data Silo available, checked again before each statement.
// - Each statement a tool sends is the person's, run exactly as the page runs theirs (dataSilo.service.ts
//   executeStatement): one statement, the kinds the page allows, the compute allowance, their own policy views of the
//   Warehouse made current, the point-in-time check, views on their maker's rights; recorded with theirs, marked as from
//   the tool, its compute counted. Its result goes straight back to the tool, all of it or none (at most 100,000 rows or
//   32 MB), and is not kept.
// - A database is chosen (USE, or as the tool connects) among those the person has access to, their own views of the
//   Warehouse, and information_schema; the engine holds them to their own access whatever is named.
// - Failed sign-ins from one address: ten in ten minutes, then that address waits ten minutes.

import type { DataSiloToolCredentialView } from '../../contracts/warehouse/dataSilo.contract.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { mysqlError, type MysqlReply } from '../../infra/mysqlServer.infra.ts';
import type { BoundValue } from '../../utils/sqlScript.util.ts';
import { inTransaction, type Queryable, type RequestContext } from '../../infra/postgres.infra.ts';
import type { DataSiloToolCredential } from '../../models/siloes/index.model.ts';
import { membershipRepo, organisationRepo } from '../../repos/iam/index.repo.ts';
import { dataSiloDatabaseAccessRepo, dataSiloStatementRepo, dataSiloToolCredentialRepo, warehouseProjectRepo } from '../../repos/siloes/index.repo.ts';
import { constantTimeEqual, randomBytes } from '../../utils/crypto.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { hashToken, issueToken, tokenKind } from '../../utils/token.util.ts';
import { recordEvent } from '../warehouse-schema/warehouse.service.ts';
import type { AccessDeps } from './access.service.ts';
import {
  availability, executeStatement, mustBeAvailable, mustBeOneStatement, person, prefixOf, warehouseInSql, type StatementEnd,
} from './dataSilo.service.ts';
import { mustHaveCompute } from './dataSiloCompute.service.ts';
import { policyViewDatabaseOf } from './dataSiloPolicyViews.service.ts';

type Context = Pick<HandlerContext, 'request' | 'correlationId'>;

/** The service's own, with the address people's tools connect to (undefined where this Silo offers no proxy). */
export type ToolsDeps = AccessDeps;

/** A tool is sent all of a result or none: at most this many rows, and this much as text. */
export const TOOL_ROWS = 100_000;
export const TOOL_BYTES = 32 * 1024 * 1024;
const MAX_USABLE = 10;
const DAY_MS = 86_400_000;

const USERNAME = /^[a-z][a-z0-9_]{0,40}\.[a-z0-9]{10}$/;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

const now = (): string => new Date().toISOString();
const sha256Hex = (password: string): string => hashToken(password).toString('hex');

function statusOf(c: DataSiloToolCredential, at = Date.now()): DataSiloToolCredentialView['status'] {
  if (c.revokedAt !== null) return 'revoked';
  return Date.parse(c.expiresAt) <= at ? 'expired' : 'active';
}

export const toolCredentialView = (c: DataSiloToolCredential): DataSiloToolCredentialView => ({
  id: c.id, label: c.label, username: c.username, status: statusOf(c), createdAt: c.createdAt, expiresAt: c.expiresAt,
  lastUsedAt: c.lastUsedAt, revokedAt: c.revokedAt,
});

function randomPart(length: number): string {
  // Rejection sampling: no letter more likely than another.
  let out = '';
  while (out.length < length) {
    for (const b of randomBytes(length * 2)) {
      if (b < 252 && out.length < length) out += ALPHABET[b % 36];
    }
  }
  return out;
}

function mustOfferTools(deps: ToolsDeps): { address: string } {
  if (deps.tools === undefined) {
    throw new AppError('unavailable', 'tools cannot connect to the Data Silo in this Silo: its proxy is not set up', { code: 'data_silo.tools_unavailable' });
  }
  return deps.tools;
}

/**
 * The person may use tools here: access to one of the organisation's databases, or the Warehouse read through their own
 * views. (The page also lets data_silo.manage run SQL; a permission is decided in a person's session, which a tool has
 * not, so a manager is given access to a database as anyone is.)
 */
async function mustMayQuery(deps: ToolsDeps, organisationId: string, db: Queryable, membershipId: string): Promise<void> {
  const project = mustBeAvailable(deps, await warehouseProjectRepo.findByOrganisationId(db, organisationId));
  if (warehouseInSql(project)) return;
  if ((await dataSiloDatabaseAccessRepo.accessOf(db, membershipId)).length > 0) return;
  throw new AppError('forbidden', 'you have not been given access to any of the Data Silo\'s databases', { code: 'data_silo.no_access' });
}

// ----------------------------------------------------------------------------- the page

export async function createToolCredential(deps: ToolsDeps, ctx: Context, input: { label: string; days: number })
  : Promise<{ credential: DataSiloToolCredentialView; password: string; address: string }> {
  const membershipId = person(ctx);
  const { address } = mustOfferTools(deps);
  const issued = issueToken('data_silo_tool');
  const credential = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    await mustMayQuery(deps, ctx.request.organisationId!, db, membershipId);
    if (await dataSiloToolCredentialRepo.countUsable(db, membershipId, now()) >= MAX_USABLE) {
      throw new AppError('conflict', `you have ${MAX_USABLE} sign-ins for tools already: revoke one you no longer use first`, { code: 'data_silo.tool_credentials_limit' });
    }
    const organisation = await organisationRepo.findById(db, ctx.request.organisationId!);
    const made = await dataSiloToolCredentialRepo.insert(db, {
      id: uuidv7(), organisationId: ctx.request.organisationId!, membershipId,
      username: `${prefixOf(organisation!.slug)}.${randomPart(10)}`, secretSha256: issued.hash.toString('hex'),
      label: input.label.trim(), expiresAt: new Date(Date.now() + input.days * DAY_MS).toISOString(),
    });
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_tool_credential_made', resource: { type: 'data_silo_tool_credential', id: made.id },
      detail: { days: input.days }, service: 'warehouse-access',
    });
    return made;
  });
  return { credential: toolCredentialView(credential), password: issued.token, address };
}

export async function listToolCredentials(deps: ToolsDeps, ctx: Context): Promise<{ credentials: DataSiloToolCredentialView[]; address: string | null }> {
  const membershipId = person(ctx);
  const rows = await inTransaction(deps.databases.pool('control'), ctx.request, (db) => dataSiloToolCredentialRepo.listForMember(db, membershipId), { readOnly: true });
  return { credentials: rows.map(toolCredentialView), address: deps.tools?.address ?? null };
}

export async function revokeToolCredential(deps: ToolsDeps, ctx: Context, credentialId: string): Promise<DataSiloToolCredentialView> {
  const membershipId = person(ctx);
  const revoked = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const found = await dataSiloToolCredentialRepo.findById(db, credentialId);
    // A person's own only: anyone else's is not there.
    if (found === undefined || found.membershipId !== membershipId) {
      throw new AppError('not_found', 'no such sign-in for tools', { code: 'data_silo.tool_credential_not_found' });
    }
    if (found.revokedAt !== null) return found;
    const done = await dataSiloToolCredentialRepo.revoke(db, credentialId, now());
    await recordEvent(db, ctx.request, ctx.correlationId, {
      event: 'data_silo_tool_credential_revoked', resource: { type: 'data_silo_tool_credential', id: credentialId }, service: 'warehouse-access',
    });
    return done ?? found;
  });
  // Its connections end at their next statement, which checks it again.
  return toolCredentialView(revoked);
}

// ----------------------------------------------------------------------------- the proxy

/** A tool's connection, once signed in. */
export interface ToolSession {
  credentialId: string;
  organisationId: string;
  membershipId: string;
  userId: string;
  username: string;
  prefix: string;
  /** The database chosen, by its engine name, and the organisation's own database it is, where it is one. */
  database: string | null;
  databaseId: string | null;
}

const failures = new Map<string, number[]>();
const FAILURE_WINDOW_MS = 10 * 60_000;
const FAILURES_ALLOWED = 10;

function recentFailures(address: string, at: number): number[] {
  const kept = (failures.get(address) ?? []).filter((t) => at - t < FAILURE_WINDOW_MS);
  if (kept.length === 0) failures.delete(address);
  else failures.set(address, kept);
  return kept;
}

const REFUSED = 'Signing in failed: check the user name and password made for this tool on the Data Silo page, and that it has not expired or been revoked.';

/** A sign-in through the proxy: the session, or why not (the same words for any wrong name, password or state). */
export async function signInTool(deps: ToolsDeps, input: { username: string; password: string; remoteAddress: string }, correlationId: string)
  : Promise<{ ok: true; session: ToolSession } | { ok: false; message: string }> {
  const at = Date.now();
  if (recentFailures(input.remoteAddress, at).length >= FAILURES_ALLOWED) {
    return { ok: false, message: 'Too many failed sign-ins from this address: wait ten minutes, then try again.' };
  }
  const refuse = async (): Promise<{ ok: false; message: string }> => {
    failures.set(input.remoteAddress, [...recentFailures(input.remoteAddress, at), at]);
    // The same wait whatever was wrong, so a wrong name and a wrong password look alike.
    await new Promise((resolve) => setTimeout(resolve, 250));
    return { ok: false, message: REFUSED };
  };
  if (!USERNAME.test(input.username) || tokenKind(input.password) !== 'data_silo_tool') return refuse();
  const pool = deps.databases.pool('control');
  const found = await inTransaction(pool, {}, (db) => dataSiloToolCredentialRepo.findForSignIn(db, input.username), { readOnly: true });
  const given = Buffer.from(sha256Hex(input.password), 'hex');
  const kept = Buffer.from(found?.secretSha256 ?? '0'.repeat(64), 'hex');
  if (found === undefined || !constantTimeEqual(given, kept) || found.revokedAt !== null || Date.parse(found.expiresAt) <= at) return refuse();
  const org: RequestContext = { organisationId: found.organisationId };
  const state = await inTransaction(pool, org, async (db) => ({
    member: await membershipRepo.findById(db, found.membershipId),
    organisation: await organisationRepo.findById(db, found.organisationId),
    project: await warehouseProjectRepo.findByOrganisationId(db, found.organisationId),
  }), { readOnly: true });
  if (state.member === undefined || state.member.status !== 'active' || state.organisation === undefined || state.organisation.status !== 'active') return refuse();
  if (availability(deps, state.project) !== null) return { ok: false, message: 'The organisation has no Data Silo to connect to.' };
  const request: RequestContext = { organisationId: found.organisationId, membershipId: found.membershipId, userId: state.member.userId };
  await inTransaction(pool, request, async (db) => {
    await dataSiloToolCredentialRepo.touch(db, found.id, now());
    await recordEvent(db, request, correlationId, {
      event: 'data_silo_tool_signed_in', resource: { type: 'data_silo_tool_credential', id: found.id }, service: 'warehouse-access',
    });
  });
  failures.delete(input.remoteAddress);
  return {
    ok: true,
    session: {
      credentialId: found.id, organisationId: found.organisationId, membershipId: found.membershipId, userId: state.member.userId,
      username: input.username, prefix: prefixOf(state.organisation.slug), database: null, databaseId: null,
    },
  };
}

const contextOf = (s: ToolSession, correlationId: string): Context => ({
  request: { organisationId: s.organisationId, membershipId: s.membershipId, userId: s.userId }, correlationId,
});

/** The credential, its person and the organisation still as they were at sign-in; why not, in the tool's words. */
async function stillSignedIn(db: Queryable, s: ToolSession): Promise<string | null> {
  const c = await dataSiloToolCredentialRepo.findById(db, s.credentialId);
  if (c === undefined || c.revokedAt !== null) return 'This sign-in for tools has been revoked. Make another on the Data Silo page.';
  if (Date.parse(c.expiresAt) <= Date.now()) return 'This sign-in for tools has expired. Make another on the Data Silo page.';
  const member = await membershipRepo.findById(db, s.membershipId);
  if (member === undefined || member.status !== 'active') return 'You are no longer an active member of the organisation.';
  return null;
}

/** USE, or the database named as the tool connects: one the person has access to, their own views, or information_schema. */
export async function useToolDatabase(deps: ToolsDeps, s: ToolSession, name: string, correlationId: string): Promise<MysqlReply> {
  const ctx = contextOf(s, correlationId);
  const chosen = await inTransaction(deps.databases.pool('control'), ctx.request, async (db) => {
    const gone = await stillSignedIn(db, s);
    if (gone !== null) return { error: gone };
    if (name.toLowerCase() === 'information_schema') return { database: 'information_schema', databaseId: null };
    const access = await dataSiloDatabaseAccessRepo.accessOf(db, s.membershipId);
    const own = access.find((a) => a.engineName === name);
    if (own !== undefined) return { database: own.engineName, databaseId: own.databaseId };
    const project = await warehouseProjectRepo.findByOrganisationId(db, s.organisationId);
    if (project !== undefined && warehouseInSql(project) && name === policyViewDatabaseOf(s.prefix, s.membershipId)) return { database: name, databaseId: null };
    return undefined;
  }, { readOnly: true });
  if (chosen === undefined) return mysqlError('unknownDatabase', `There is no database ${name}, or you have not been given access to it.`);
  if ('error' in chosen) return mysqlError('accessDenied', chosen.error!);
  s.database = chosen.database;
  s.databaseId = chosen.databaseId;
  return { kind: 'ok' };
}

/** A statement's end as the tool is told it: MySQL's numbers and states, Silo's words, and the engine's where they may be shown. */
export function replyOf(end: StatementEnd, engineWords: string | null): MysqlReply {
  if (end.status === 'cancelled') return mysqlError('interrupted', 'The statement was stopped.');
  if (end.status === 'succeeded') return { kind: 'ok' };
  const words = engineWords === null ? end.failureMessage : `${end.failureMessage} The Data Silo said: ${engineWords}`;
  const code = end.failureCode;
  if (code === 'data_silo.sql.syntax' || code === 'data_silo.sql.pivot') return mysqlError('syntax', words);
  if (code === 'data_silo.sql.not_found' || code === 'data_silo.sql.unknown_column') return mysqlError('noSuchTable', words);
  if (code === 'data_silo.sql.timeout') return mysqlError('timeout', words);
  if (/^data_silo\.sql\.(?:write_denied|not_allowed|outside|ai_functions|point_in_time|point_in_time_mixed|vault|view_other_database)$/.test(code)) {
    return mysqlError('notAllowed', words);
  }
  return mysqlError('failed', words);
}

/** Why mustBeOneStatement refused, as the tool is told it. */
function refusalOf(error: AppError): MysqlReply {
  if (error.code === 'data_silo.statement_empty') return mysqlError('emptyQuery', 'Query was empty.');
  if (error.code === 'data_silo.one_statement' || error.code === 'data_silo.semicolon_in_comment') return mysqlError('notSupported', sentence(error.message));
  return mysqlError('notAllowed', sentence(error.message));
}

const sentence = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}`;

/** One statement from a tool, run as its person, recorded with theirs; the tool's reply. */
export async function runToolStatement(deps: ToolsDeps, s: ToolSession, sql: string, signal: AbortSignal, correlationId: string,
  values?: readonly BoundValue[]): Promise<MysqlReply> {
  try {
    mustBeOneStatement(sql);
  } catch (error) {
    if (isAppError(error)) return refusalOf(error);
    throw error;
  }
  const ctx = contextOf(s, correlationId);
  const pool = deps.databases.pool('control');
  let statementId: string;
  try {
    statementId = await inTransaction(pool, ctx.request, async (db) => {
      const gone = await stillSignedIn(db, s);
      if (gone !== null) throw new AppError('forbidden', gone, { code: 'data_silo.tool_signed_out' });
      await mustMayQuery(deps, s.organisationId, db, s.membershipId);
      // D-16: none once the organisation's compute allowance is used.
      await mustHaveCompute(deps, db);
      const id = uuidv7();
      await dataSiloStatementRepo.insert(db, {
        id, organisationId: s.organisationId, membershipId: s.membershipId, databaseId: s.databaseId, sqlText: sql, toolCredentialId: s.credentialId,
      });
      return id;
    });
  } catch (error) {
    if (!isAppError(error)) throw error;
    if (error.code === 'data_silo.tool_signed_out') return mysqlError('accessDenied', error.message);
    return mysqlError(error.code === 'data_silo.compute_used' ? 'failed' : 'notAllowed', sentence(error.message));
  }
  const { end, outcome } = await executeStatement(deps, ctx, statementId, { signal, stage: async () => undefined }, {
    keepResult: false, maxRows: TOOL_ROWS, maxBytes: TOOL_BYTES, refuseTruncated: true, values,
    ...(s.databaseId === null && s.database !== null ? { defaultDatabase: s.database } : {}),
  });
  if (end === undefined) return mysqlError('failed', 'The statement had already ended.');
  if (end.status === 'succeeded' && outcome?.ok === true) {
    return outcome.columns.length === 0 ? { kind: 'ok', affectedRows: outcome.affectedRows ?? 0 } : { kind: 'rows', columns: outcome.columns, rows: outcome.rows };
  }
  const engineWords = outcome !== undefined && !outcome.ok && outcome.engineMessage !== null && end.status === 'failed'
    && !/does not exist|unknown (?:database|table)|permission denied|access denied|command denied|usage denied|privilege/i.test(outcome.engineMessage)
    ? outcome.engineMessage.slice(0, 500) : null;
  return replyOf(end, engineWords);
}
