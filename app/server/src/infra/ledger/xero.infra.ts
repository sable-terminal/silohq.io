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

// ----------------------------------------------------------------------------- the books: contacts, invoices, credit notes

/** An invoice as Silo reads it back from the ledger. */
export interface LedgerInvoice {
  invoiceId: string;
  number: string | null;
  status: 'draft' | 'open' | 'paid' | 'void';
  totalMinor: number;
  paidMinor: number;
  creditedMinor: number;
  dueMinor: number;
  /** When it was paid in full, where it is. */
  paidAt: string | null;
}

/** One call to the accounting API, made for billing by the credential service. */
export type LedgerSend = (call: LedgerCall) => Promise<{ status: number; body: unknown }>;

const minorOf = (pounds: unknown): number => Math.round(Number(pounds ?? 0) * 100);
const poundsOf = (minor: number): number => Math.round(minor) / 100;

/** The ledger's own dates: /Date(1735689600000+0000)/, or ISO. */
function dateOf(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  const ms = /\/Date\((-?\d+)/.exec(value)?.[1];
  const parsed = ms !== undefined ? Number(ms) : Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

const STATUS: Record<string, LedgerInvoice['status']> = {
  DRAFT: 'draft', SUBMITTED: 'draft', AUTHORISED: 'open', PAID: 'paid', VOIDED: 'void', DELETED: 'void',
};

/** What the ledger said when it refused, in its words, kept short. */
function refusal(answer: { status: number; body: unknown }, what: string): AppError {
  const body = (answer.body ?? {}) as { Message?: unknown; Detail?: unknown; Elements?: { ValidationErrors?: { Message?: unknown }[] }[] };
  const said = [
    ...(body.Elements ?? []).flatMap((e) => (e.ValidationErrors ?? []).map((v) => v.Message)),
    body.Detail, body.Message,
  ].find((m): m is string => typeof m === 'string' && m.trim() !== '');
  return new AppError('upstream', `the ledger refused ${what}${said === undefined ? '' : `: ${said.slice(0, 300)}`}`, {
    code: 'ledger.refused', details: { status: answer.status },
  });
}

function invoiceOf(raw: Record<string, unknown>): LedgerInvoice {
  return {
    invoiceId: String(raw['InvoiceID']),
    number: typeof raw['InvoiceNumber'] === 'string' ? raw['InvoiceNumber'] : null,
    status: STATUS[String(raw['Status'])] ?? 'open',
    totalMinor: minorOf(raw['Total']),
    paidMinor: minorOf(raw['AmountPaid']),
    creditedMinor: minorOf(raw['AmountCredited']),
    dueMinor: minorOf(raw['AmountDue']),
    paidAt: dateOf(raw['FullyPaidOnDate']),
  };
}

/** Silo's sales invoices in the ledger: to the customer's contact, each line coded to sales with UK VAT. */
export function ledgerBooks(config: Pick<LedgerAppConfig, 'salesAccountCode' | 'taxType'>, send: LedgerSend) {
  const ok = (answer: { status: number }) => answer.status >= 200 && answer.status < 300;
  const line = (l: { description: string; amountMinor: number }) => ({
    Description: l.description, Quantity: 1, UnitAmount: poundsOf(l.amountMinor), AccountCode: config.salesAccountCode, TaxType: config.taxType,
  });

  return {
    /** The customer as a contact, by its name, made if new; its accounts address kept current. */
    async contact(input: { name: string; email?: string | undefined }): Promise<string> {
      const quoted = input.name.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
      const found = await send({ method: 'GET', path: '/api.xro/2.0/Contacts', query: { where: `Name=="${quoted}"` } });
      if (!ok(found)) throw refusal(found, 'finding the customer');
      const existing = ((found.body as { Contacts?: Record<string, unknown>[] })?.Contacts ?? [])[0];
      if (existing !== undefined) {
        const id = String(existing['ContactID']);
        if (input.email !== undefined && existing['EmailAddress'] !== input.email) await this.setEmail(id, input.email);
        return id;
      }
      const made = await send({ method: 'POST', path: '/api.xro/2.0/Contacts', body: { Contacts: [{ Name: input.name, ...(input.email === undefined ? {} : { EmailAddress: input.email }) }] } });
      if (!ok(made)) throw refusal(made, 'adding the customer');
      return String(((made.body as { Contacts: Record<string, unknown>[] }).Contacts[0]!)['ContactID']);
    },

    async setEmail(contactId: string, email: string): Promise<void> {
      const answer = await send({ method: 'POST', path: '/api.xro/2.0/Contacts', body: { Contacts: [{ ContactID: contactId, EmailAddress: email }] } });
      if (!ok(answer)) throw refusal(answer, 'the customer\'s accounts address');
    },

    /** A draft sales invoice: amounts exclusive of VAT, the purchase order as its reference. Kept once per key. */
    async draft(input: {
      contactId: string; lines: readonly { description: string; amountMinor: number }[]; date: string; dueDate: string;
      reference: string | undefined; key: string;
    }): Promise<LedgerInvoice> {
      const answer = await send({
        method: 'POST', path: '/api.xro/2.0/Invoices', idempotencyKey: input.key,
        body: { Invoices: [{
          Type: 'ACCREC', Contact: { ContactID: input.contactId }, LineItems: input.lines.map(line), Date: input.date, DueDate: input.dueDate,
          ...(input.reference === undefined ? {} : { Reference: input.reference }), LineAmountTypes: 'Exclusive', CurrencyCode: 'GBP', Status: 'DRAFT',
        }] },
      });
      if (!ok(answer)) throw refusal(answer, 'the invoice');
      return invoiceOf((answer.body as { Invoices: Record<string, unknown>[] }).Invoices[0]!);
    },

    /** Approved, then emailed to the customer's contact by the ledger, with its own template and Silo's bank details. */
    async send(invoiceId: string, key: string): Promise<LedgerInvoice> {
      const approved = await send({
        method: 'POST', path: `/api.xro/2.0/Invoices/${invoiceId}`, idempotencyKey: `${key}:approve`,
        body: { Invoices: [{ InvoiceID: invoiceId, Status: 'AUTHORISED' }] },
      });
      if (!ok(approved)) throw refusal(approved, 'approving the invoice');
      const emailed = await send({ method: 'POST', path: `/api.xro/2.0/Invoices/${invoiceId}/Email`, idempotencyKey: `${key}:email` });
      if (!ok(emailed)) throw refusal(emailed, 'emailing the invoice');
      return invoiceOf((approved.body as { Invoices: Record<string, unknown>[] }).Invoices[0]!);
    },

    /** Invoices as the ledger has them now. */
    async read(invoiceIds: readonly string[]): Promise<LedgerInvoice[]> {
      if (invoiceIds.length === 0) return [];
      const answer = await send({ method: 'GET', path: '/api.xro/2.0/Invoices', query: { IDs: invoiceIds.join(',') } });
      if (!ok(answer)) throw refusal(answer, 'reading invoices');
      return ((answer.body as { Invoices?: Record<string, unknown>[] })?.Invoices ?? []).map(invoiceOf);
    },

    /** A credit note against an invoice, for an amount exclusive of VAT, allocated to it at once. */
    async credit(input: { contactId: string; invoiceId: string; description: string; amountMinor: number; date: string; key: string }): Promise<{ creditNoteId: string; number: string | null; totalMinor: number }> {
      const made = await send({
        method: 'PUT', path: '/api.xro/2.0/CreditNotes', idempotencyKey: input.key,
        body: { CreditNotes: [{
          Type: 'ACCRECCREDIT', Contact: { ContactID: input.contactId }, Date: input.date, LineAmountTypes: 'Exclusive', CurrencyCode: 'GBP',
          Status: 'AUTHORISED', LineItems: [line({ description: input.description, amountMinor: input.amountMinor })],
        }] },
      });
      if (!ok(made)) throw refusal(made, 'the credit note');
      const note = (made.body as { CreditNotes: Record<string, unknown>[] }).CreditNotes[0]!;
      const creditNoteId = String(note['CreditNoteID']);
      const totalMinor = minorOf(note['Total']);
      const allocated = await send({
        method: 'PUT', path: `/api.xro/2.0/CreditNotes/${creditNoteId}/Allocations`, idempotencyKey: `${input.key}:allocate`,
        body: { Allocations: [{ Invoice: { InvoiceID: input.invoiceId }, Amount: poundsOf(totalMinor), Date: input.date }] },
      });
      if (!ok(allocated)) throw refusal(allocated, 'allocating the credit note');
      return { creditNoteId, number: typeof note['CreditNoteNumber'] === 'string' ? note['CreditNoteNumber'] : null, totalMinor };
    },
  };
}

export type LedgerBooks = ReturnType<typeof ledgerBooks>;
