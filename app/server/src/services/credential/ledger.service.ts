// Silo's ledger inside the mediator (ENG-714, contracts/credential/ledger.contract.ts): the ledger's tokens are opened
// and sealed here and never leave; its protocol is the ledger app's (infra/ledger).
//
// - Connecting: the authorisation code is exchanged with Silo's ledger app's own secret; the organisation the sign-in
//   granted is read; the refresh token is sealed under Silo's system organisation (purpose ledger_token, no connection)
//   and the access token kept in memory.
// - Each call: the access token in memory while it lasts, else a refresh, held apart from any other refresh of the same
//   token by a lock for its transaction, so two replicas never refresh with the same token at once. The ledger rotates
//   the refresh token every time; the new one is sealed over the old in the same transaction. A refused refresh shreds
//   the token: the ledger is then disconnected until staff connect it again.
// - Only the ledger's accounting API is called, through the cell's egress.

import type { LedgerAppConfig } from '../../config/ledger.config.ts';
import type { Egress } from '../../infra/egress.infra.ts';
import { createLedgerApp, type LedgerApp, type LedgerCall, type LedgerTokens } from '../../infra/ledger/xero.infra.ts';
import { inTransaction, type Databases } from '../../infra/postgres.infra.ts';
import { connectionCredentialRepo } from '../../repos/connect/index.repo.ts';
import { zeroise } from '../../utils/crypto.util.ts';
import { lastFour, seal, sealBindings, type KeyRing, type SealedSecret } from '../../utils/envelope.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import { uuidv7 } from '../../utils/id.util.ts';
import type { Caller, ConnectionCredentials } from './connectionCredential.service.ts';

export interface LedgerCredentialDeps {
  keys: KeyRing;
  databases: Databases;
  egress: Egress;
  credentials: ConnectionCredentials;
  app: LedgerAppConfig | undefined;
}

const FIELD = 'ledger_refresh_token';
/** An access token is used until a minute before the ledger says it ends. */
const EARLY_MS = 60_000;

const notConfigured = (): AppError =>
  new AppError('configuration', 'Silo\'s ledger app is not configured in this cell (LEDGER_CLIENT_ID, LEDGER_CLIENT_SECRET)', { code: 'ledger.not_configured' });
const disconnected = (): AppError =>
  new AppError('unauthenticated', 'the ledger is not connected: connect it again from the staff console\'s Settings', { code: 'ledger.disconnected' });

export function createLedgerCredentials(deps: LedgerCredentialDeps) {
  const control = deps.databases.pool('control');
  const app: LedgerApp | undefined = deps.app?.clientSecret === undefined ? undefined
    : createLedgerApp(deps.app as LedgerAppConfig & { clientSecret: string }, deps.egress);
  /** Access tokens by credential, in memory only. */
  const access = new Map<string, { token: string; until: number }>();
  /** One refresh at a time in this process for each credential. */
  const refreshing = new Map<string, Promise<string>>();

  const ledger = (): LedgerApp => {
    if (app === undefined) throw notConfigured();
    return app;
  };
  const keep = (credentialId: string, tokens: LedgerTokens) =>
    access.set(credentialId, { token: tokens.access, until: Date.now() + tokens.expiresInSeconds * 1000 - EARLY_MS });

  const sealToken = (caller: Caller, id: string, token: string): Promise<SealedSecret> => {
    const plaintext = Buffer.from(token, 'utf8');
    return seal(deps.keys, plaintext, sealBindings.connectionCredential({
      id, organisationId: caller.request.organisationId!, connectionId: null, fieldName: FIELD, purpose: 'ledger_token',
    })).finally(() => zeroise(plaintext));
  };

  /** A fresh access token: the refresh token opened under its lock, exchanged, and the ledger's new one sealed over it. */
  async function refresh(caller: Caller, credentialId: string): Promise<string> {
    const outcome = await inTransaction(control, caller.request, async (db) => {
      const row = await connectionCredentialRepo.lockLedgerToken(db, credentialId);
      if (row === undefined) return 'refused' as const;
      let tokens: LedgerTokens;
      try {
        tokens = await deps.credentials.open(caller, [row], 'ledger', (values) => ledger().refresh(values.get(FIELD)!.toString('utf8')));
      } catch (error) {
        if (error instanceof AppError && error.code === 'ledger.grant_refused') return 'refused' as const;
        throw error;
      }
      const sealed = await sealToken(caller, credentialId, tokens.refresh);
      await connectionCredentialRepo.update(db, credentialId, {
        ciphertext: sealed.ciphertext, nonce: sealed.nonce, dekWrapped: sealed.dekWrapped, keyVersionId: sealed.keyVersionId,
        lastFour: lastFour(tokens.refresh), refreshedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString(),
      });
      keep(credentialId, tokens);
      return tokens.access;
    });
    if (outcome === 'refused') {
      // Shredded in a transaction of its own, so it stands: the ledger will never take this token again.
      await inTransaction(control, caller.request, (db) => connectionCredentialRepo.revokeLedgerToken(db, credentialId));
      access.delete(credentialId);
      throw disconnected();
    }
    return outcome;
  }

  async function accessToken(caller: Caller, credentialId: string): Promise<string> {
    const held = access.get(credentialId);
    if (held !== undefined && held.until > Date.now()) return held.token;
    let pending = refreshing.get(credentialId);
    if (pending === undefined) {
      pending = refresh(caller, credentialId).finally(() => refreshing.delete(credentialId));
      refreshing.set(credentialId, pending);
    }
    return pending;
  }

  return {
    async connect(caller: Caller, input: { code: string; redirectUri: string }) {
      const tokens = await ledger().exchange(input.code, input.redirectUri);
      const tenant = await ledger().organisation(tokens.access);
      if (tenant === undefined) {
        throw new AppError('conflict', 'the ledger sign-in granted no organisation: choose Silo Technologies\' organisation when asked', {
          code: 'ledger.no_organisation',
        });
      }
      const id = uuidv7();
      const sealed = await sealToken(caller, id, tokens.refresh);
      await inTransaction(control, caller.request, (db) => connectionCredentialRepo.insert(db, {
        id, organisationId: caller.request.organisationId!, connectionId: null, purpose: 'ledger_token', fieldName: FIELD, custody: 'cell',
        ciphertext: sealed.ciphertext, nonce: sealed.nonce, dekWrapped: sealed.dekWrapped, keyVersionId: sealed.keyVersionId,
        lastFour: lastFour(tokens.refresh), authStrategy: 'oauth2', grantedScopes: tokens.scopes,
        expiresAt: new Date(Date.now() + tokens.expiresInSeconds * 1000).toISOString(),
      }));
      keep(id, tokens);
      return { credentialId: id, tenantId: tenant.tenantId, tenantName: tenant.tenantName, grantedScopes: tokens.scopes };
    },

    async send(caller: Caller, input: { credentialId: string; tenantId: string } & LedgerCall) {
      const { credentialId, tenantId, ...call } = input;
      let answer = await ledger().call(await accessToken(caller, credentialId), tenantId, call);
      if (answer.status === 401) {
        // An access token the ledger no longer takes (revoked, or ended early): refreshed once, then asked again.
        access.delete(credentialId);
        answer = await ledger().call(await accessToken(caller, credentialId), tenantId, call);
      }
      return answer;
    },

    async revoke(caller: Caller, credentialId: string) {
      return inTransaction(control, caller.request, async (db) => {
        const row = await connectionCredentialRepo.lockLedgerToken(db, credentialId);
        if (row === undefined) return { revoked: false };
        // Revoked at the ledger first; shredded here whatever it says, so the token can never be used again.
        await deps.credentials.open(caller, [row], 'ledger', (values) => ledger().revoke(values.get(FIELD)!.toString('utf8')));
        access.delete(credentialId);
        return { revoked: await connectionCredentialRepo.revokeLedgerToken(db, credentialId) };
      });
    },
  };
}

export type LedgerCredentials = ReturnType<typeof createLedgerCredentials>;
