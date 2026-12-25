// Silo's ledger app (ENG-714): Xero's protocol, as Silo uses it, in one place. Its OAuth 2.0 sign-in (authorise, token
// exchange, refresh with rotation, revocation), the organisations a sign-in granted, and calls to its accounting API
// under /api.xro/2.0/ as one organisation. A platform supplier, as the payment provider is: nothing here is a customer's
// connection. Only the credential service holds tokens to pass in; billing builds the sign-in address.

import { z } from 'zod';
import { LEDGER_SCOPES, type LedgerAppConfig } from '../../config/ledger.config.ts';
import { zeroise } from '../../utils/crypto.util.ts';
import { AppError } from '../../utils/errors.util.ts';
import type { Egress } from '../egress.infra.ts';

const TIMEOUT_MS = 20_000;
const API_PREFIX = '/api.xro/2.0/';

export interface LedgerTokens {
  access: string;
  refresh: string;
  expiresInSeconds: number;
  scopes: string[];
}

export interface LedgerAnswer {
  status: number;
  /** The ledger's Retry-After on a 429, in seconds. */
  retryAfterSeconds: number | null;
  body: unknown;
}

export interface LedgerCall {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  query?: Record<string, string> | undefined;
  body?: unknown;
  idempotencyKey?: string | undefined;
}

const tokenResponse = z.object({
  access_token: z.string().min(1).max(16_384),
  refresh_token: z.string().min(1).max(16_384),
  expires_in: z.union([z.number(), z.string().regex(/^\d{1,10}$/)]),
  scope: z.string().max(4_096).optional(),
});
const connectionsResponse = z.array(z.object({ tenantId: z.string(), tenantName: z.string().nullable().optional(), tenantType: z.string() }));

/** Where a member of staff is sent to connect the ledger. */
export function ledgerAuthoriseUrl(config: LedgerAppConfig & { redirectUri: string }, state: string): string {
  const url = new URL(config.loginUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', config.redirectUri);
  url.searchParams.set('scope', LEDGER_SCOPES.join(' '));
  url.searchParams.set('state', state);
  return url.toString();
}

/** Whether a path is one of the accounting API's, with no . or .. parts. */
export const isLedgerApiPath = (path: string): boolean =>
  path.startsWith(API_PREFIX) && !path.split('/').some((part) => part === '.' || part === '..');

export function createLedgerApp(config: LedgerAppConfig & { clientSecret: string }, egress: Egress) {
  const basic = Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret)}`, 'utf8').toString('base64');

  async function tokenRequest(form: Record<string, string>): Promise<LedgerTokens> {
    const response = await egress.send({
      url: new URL(`${config.identityUrl}/connect/token`), method: 'POST', timeoutMs: TIMEOUT_MS,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', authorization: `Basic ${basic}` },
      body: new URLSearchParams(form).toString(),
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(response.body.toString('utf8'));
    } catch {
      parsed = undefined;
    }
    zeroise(response.body);
    if (response.status === 400 || response.status === 401) {
      const error = typeof (parsed as { error?: unknown })?.error === 'string' ? (parsed as { error: string }).error : 'unknown';
      throw new AppError('unauthenticated', 'the ledger refused the sign-in', { code: 'ledger.grant_refused', details: { error: /^[a-z_]{1,40}$/.test(error) ? error : 'unknown' } });
    }
    if (response.status !== 200) throw new AppError('upstream', 'the ledger\'s token endpoint failed', { code: 'ledger.token_failed', details: { status: response.status } });
    const tokens = tokenResponse.safeParse(parsed);
    if (!tokens.success) throw new AppError('upstream', 'the ledger\'s token answer is not one Silo reads', { code: 'ledger.token_invalid' });
    return {
      access: tokens.data.access_token, refresh: tokens.data.refresh_token, expiresInSeconds: Number(tokens.data.expires_in),
      scopes: (tokens.data.scope ?? '').split(/\s+/).filter(Boolean),
    };
  }

  async function send(accessToken: string, tenantId: string | undefined, url: URL, call: Omit<LedgerCall, 'path' | 'query'>): Promise<LedgerAnswer> {
    const headers: Record<string, string> = { authorization: `Bearer ${accessToken}`, accept: 'application/json' };
    if (tenantId !== undefined) headers['xero-tenant-id'] = tenantId;
    if (call.body !== undefined) headers['content-type'] = 'application/json';
    if (call.idempotencyKey !== undefined) headers['idempotency-key'] = call.idempotencyKey;
    const response = await egress.send({ url, method: call.method, headers, timeoutMs: TIMEOUT_MS, ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }) });
    const text = response.body.toString('utf8');
    let parsed: unknown = null;
    try {
      parsed = text === '' ? null : JSON.parse(text);
    } catch {
      parsed = null;
    }
    const retryAfter = Number.parseInt(response.headers['retry-after'] ?? '', 10);
    return { status: response.status, retryAfterSeconds: Number.isFinite(retryAfter) ? retryAfter : null, body: parsed };
  }

  return {
    /** The authorisation code a sign-in returned, for tokens. */
    exchange: (code: string, redirectUri: string) => tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }),

    /** A new access token; the refresh token is rotated every time. */
    refresh: (refreshToken: string) => tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }),

    /** The refresh token revoked, whatever the ledger says. */
    async revoke(refreshToken: string): Promise<void> {
      await egress.send({
        url: new URL(`${config.identityUrl}/connect/revocation`), method: 'POST', timeoutMs: TIMEOUT_MS,
        headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` },
        body: new URLSearchParams({ token: refreshToken }).toString(),
      }).catch(() => undefined);
    },

    /** The first organisation a sign-in granted, or undefined. */
    async organisation(accessToken: string): Promise<{ tenantId: string; tenantName: string } | undefined> {
      const answer = await send(accessToken, undefined, new URL(`${config.apiUrl}/connections`), { method: 'GET' });
      const parsed = connectionsResponse.safeParse(answer.body);
      const tenant = answer.status === 200 && parsed.success ? parsed.data.find((c) => c.tenantType === 'ORGANISATION') : undefined;
      return tenant === undefined ? undefined : { tenantId: tenant.tenantId, tenantName: tenant.tenantName ?? 'Ledger organisation' };
    },

    /** One call to the accounting API as the organisation. */
    async call(accessToken: string, tenantId: string, call: LedgerCall): Promise<LedgerAnswer> {
      if (!isLedgerApiPath(call.path)) throw new AppError('validation', 'only the ledger\'s accounting API is called', { code: 'ledger.path_refused' });
      const url = new URL(`${config.apiUrl}${call.path}`);
      if (!url.pathname.endsWith(call.path)) throw new AppError('validation', 'only the ledger\'s accounting API is called', { code: 'ledger.path_refused' });
      for (const [key, value] of Object.entries(call.query ?? {})) url.searchParams.set(key, value);
      return send(accessToken, tenantId, url, call);
    },
  };
}

export type LedgerApp = ReturnType<typeof createLedgerApp>;
