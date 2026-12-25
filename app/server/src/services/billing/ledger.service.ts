// Silo's ledger, from billing's side (ENG-714, docs/siloBilling.doc.md 2.3): connecting Silo Technologies' Xero
// organisation, what is connected, and every call billing makes to Xero, through the credential service, which holds
// the tokens.
//
// - Connecting: a member of staff begins it in the staff console; billing keeps the state's hash for ten minutes,
//   finished once and only by them, and sends them to Xero. Xero returns them to the console, which brings the code
//   here; the credential service exchanges it. A new connection replaces the one before, which is revoked at Xero.
// - Calls: as Silo's system organisation, to the live connection's Xero organisation. A 429 is waited out once, for as
//   long as Xero asks (at most a minute); answered, the connection is heard from now; refused for good, it is marked
//   failed with Xero's words.

import type { LedgerConnectionView } from '../../contracts/billing/ledger.contract.ts';
import { connectLedger, revokeLedger, sendLedgerRequest } from '../../contracts/credential/ledger.contract.ts';
import { ledgerAuthoriseUrl } from '../../infra/ledger/xero.infra.ts';
import type { HandlerContext } from '../../infra/http.infra.ts';
import { inTransaction } from '../../infra/postgres.infra.ts';
import type { LedgerConnection } from '../../models/billing/ledgerConnection.model.ts';
import { ledgerConnectionRepo, ledgerFlowRepo } from '../../repos/billing/index.repo.ts';
import { organisationRepo } from '../../repos/iam/index.repo.ts';
import { operatorRepo } from '../../repos/platform/index.repo.ts';
import { base64url, randomBytes, sha256 } from '../../utils/crypto.util.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import { sleep } from '../../utils/time.util.ts';
import { staffOf } from './contracts.service.ts';
import type { BillingDeps } from './deps.service.ts';


const FLOW_MS = 10 * 60_000;
const MAX_WAIT_SECONDS = 60;

const stateHashOf = (state: string): string => sha256(Buffer.from(`silo.ledger.state.v1\u0000${state}`, 'utf8')).toString('hex');

export interface LedgerAnswer { status: number; body: unknown }

export function createLedger(deps: BillingDeps) {
  const control = deps.databases.pool('control');

  const xero = () => {
    const config = deps.config.ledger.app;
    if (config === undefined) {
      throw new AppError('configuration', 'Silo\'s ledger app is not configured in this cell (LEDGER_CLIENT_ID)', { code: 'ledger.not_configured' });
    }
    if (config.redirectUri === undefined) {
      throw new AppError('configuration', 'the ledger has nowhere to return staff to: set LEDGER_REDIRECT_URI or ADMIN_PORTAL_PUBLIC_ORIGIN', { code: 'ledger.no_redirect' });
    }
    return { ...config, redirectUri: config.redirectUri };
  };

  /** Silo's system organisation, whose credential the ledger's tokens are. */
  const system = async (): Promise<string> => {
    const id = await inTransaction(control, {}, (db) => organisationRepo.systemOrganisationId(db), { readOnly: true });
    if (id === undefined) throw new AppError('configuration', 'this cell has no system organisation', { code: 'ledger.no_system_organisation' });
    return id;
  };

  async function viewOf(row: LedgerConnection): Promise<LedgerConnectionView> {
    const operator = await inTransaction(control, {}, (db) => operatorRepo.findById(db, row.connectedBy), { readOnly: true });
    return {
      tenantId: row.tenantId, tenantName: row.tenantName, status: row.status, failure: row.failure,
      grantedScopes: row.grantedScopes, connectedAt: row.connectedAt, connectedByName: operator?.displayName ?? 'A member of staff',
      lastHeardAt: row.lastHeardAt,
    };
  }

  const live = () => inTransaction(control, {}, (db) => ledgerConnectionRepo.findLive(db), { readOnly: true });

  return {
    async start(ctx: HandlerContext) {
      const operatorId = staffOf(ctx);
      const config = xero();
      const state = base64url(randomBytes(32));
      const expiresAt = new Date(Date.now() + FLOW_MS).toISOString();
      await inTransaction(control, {}, async (db) => {
        await ledgerFlowRepo.removeExpired(db);
        await ledgerFlowRepo.insert(db, { stateHash: stateHashOf(state), operatorId, expiresAt });
      });
      return { authoriseUrl: ledgerAuthoriseUrl(config, state), expiresAt };
    },

    async complete(ctx: HandlerContext, body: { code: string; state: string }) {
      const operatorId = staffOf(ctx);
      const config = xero();
      const flow = await inTransaction(control, {}, (db) => ledgerFlowRepo.take(db, stateHashOf(body.state), operatorId));
      if (flow === undefined) {
        throw new AppError('unauthenticated', 'this Xero sign-in has expired, was already used or was begun by someone else: start again', {
          code: 'ledger.flow_invalid',
        });
      }
      const organisationId = await system();
      const request = { organisationId, operatorId };
      const connected = await deps.services.call(connectLedger, { body: { code: body.code, redirectUri: config.redirectUri } },
        { request, correlationId: ctx.correlationId });
      // The one before, if any, is revoked at Xero and closed: one connection at a time.
      const before = await live();
      if (before !== undefined) {
        await deps.services.call(revokeLedger, { body: { credentialId: before.credentialId } }, { request, correlationId: ctx.correlationId })
          .catch((error: unknown) => deps.logger.failure('the previous Xero connection could not be revoked', error, { event: 'ledger.revoke_failed' }));
        await inTransaction(control, {}, (db) => ledgerConnectionRepo.update(db, before.id, {
          status: 'disconnected', disconnectedAt: new Date().toISOString(), disconnectedBy: operatorId,
        }));
      }
      const row = await inTransaction(control, {}, (db) => ledgerConnectionRepo.insert(db, {
        id: uuidv7(), tenantId: connected.tenantId, tenantName: connected.tenantName, credentialId: connected.credentialId,
        grantedScopes: connected.grantedScopes, connectedBy: operatorId, lastHeardAt: new Date().toISOString(),
      }));
      deps.logger.info('Xero connected', { event: 'ledger.connected', resourceType: 'operator', resourceId: operatorId, correlationId: ctx.correlationId });
      return viewOf(row);
    },

    async read() {
      const config = deps.config.ledger.app;
      const row = await live();
      return {
        configured: config !== undefined, webhooksConfigured: config?.webhookKey !== undefined, redirectUri: config?.redirectUri ?? null,
        connection: row === undefined ? null : await viewOf(row),
      };
    },

    async disconnect(ctx: HandlerContext) {
      const operatorId = staffOf(ctx);
      const row = await live();
      if (row === undefined) return { disconnected: false };
      await deps.services.call(revokeLedger, { body: { credentialId: row.credentialId } },
        { request: { organisationId: await system(), operatorId }, correlationId: ctx.correlationId });
      await inTransaction(control, {}, (db) => ledgerConnectionRepo.update(db, row.id, {
        status: 'disconnected', disconnectedAt: new Date().toISOString(), disconnectedBy: operatorId,
      }));
      deps.logger.info('Xero disconnected', { event: 'ledger.disconnected', resourceType: 'operator', resourceId: operatorId, correlationId: ctx.correlationId });
      return { disconnected: true };
    },

    /** Whether contract invoices go to Xero: connected and not refused. */
    async connected(): Promise<LedgerConnection | undefined> {
      const row = await live();
      return row?.status === 'connected' ? row : undefined;
    },

    /** One call to Xero's accounting API as Silo, to the live connection's organisation. */
    async call(correlationId: string, input: {
      method: 'GET' | 'POST' | 'PUT'; path: string; query?: Record<string, string> | undefined; body?: unknown; idempotencyKey?: string | undefined;
    }): Promise<LedgerAnswer> {
      const row = await live();
      if (row === undefined) throw new AppError('conflict', 'Xero is not connected: connect it from the staff console\'s Settings', { code: 'ledger.disconnected' });
      const request = { organisationId: await system() };
      const send = () => deps.services.call(sendLedgerRequest, {
        body: { credentialId: row.credentialId, tenantId: row.tenantId, method: input.method, path: input.path,
          ...(input.query === undefined ? {} : { query: input.query }), ...(input.body === undefined ? {} : { body: input.body }),
          ...(input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey }) },
      }, { request, correlationId });
      let answer: Awaited<ReturnType<typeof send>>;
      try {
        answer = await send();
        if (answer.status === 429) {
          await sleep(Math.min(MAX_WAIT_SECONDS, Math.max(1, answer.retryAfterSeconds ?? 5)) * 1000);
          answer = await send();
        }
      } catch (error) {
        if (isAppError(error) && error.code === 'ledger.disconnected') {
          await inTransaction(control, {}, (db) => ledgerConnectionRepo.failed(db, row.id, 'Xero no longer accepts Silo\'s sign-in: connect it again'));
        }
        throw error;
      }
      if (answer.status === 429) {
        throw new AppError('rate_limited', 'Xero is limiting Silo\'s calls: try again shortly', {
          code: 'ledger.rate_limited', retryable: true, retryAfterSeconds: answer.retryAfterSeconds ?? 60,
        });
      }
      if (answer.status < 500) await inTransaction(control, {}, (db) => ledgerConnectionRepo.heard(db, row.id));
      return { status: answer.status, body: answer.body };
    },
  };
}

export type Ledger = ReturnType<typeof createLedger>;
