// A stand-in of Xero (ENG-714), as much as Silo uses: its sign-in (authorise, token, revocation), its connections, and
// its accounting API for contacts, sales invoices, emailing them, credit notes and their allocation, with payments made
// by hand as Tommy reconciles a bank transfer, a rate limit on demand, and webhooks signed with the webhook key.
//
// Tokens behave as Xero's do: an access token for 30 minutes, a refresh token rotated on every refresh, both
// revocable.

import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

type Json = Record<string, any>;

export interface FakeXero {
  url: string;
  loginUrl: string;
  clientId: string;
  clientSecret: string;
  webhookKey: string;
  tenant: { tenantId: string; tenantName: string };
  requests: { method: string; path: string; body: Json | undefined; headers: Record<string, string | string[] | undefined> }[];
  contacts: Map<string, Json>;
  invoices: Map<string, Json>;
  creditNotes: Map<string, Json>;
  emailed: string[];
  revoked: string[];
  /** The next n API calls answer 429 with Retry-After 1. */
  rateLimitNext: number;
  /** Every access token stops working (as when one ends early): the next call refreshes. */
  expireAccess(): void;
  /** Every refresh token stops working (as when Silo's app is disconnected in Xero): a refresh is refused. */
  revokeRefresh(): void;
  /** A payment reconciled in Xero against the invoice: part or whole. */
  pay(invoiceId: string, amount: number, date?: string): Json;
  /** Xero's webhook for these invoices, as Xero sends it, signed with the key given (the right one unless said). */
  webhookFor(invoiceIds: readonly string[], key?: string): { body: string; signature: string };
  close(): Promise<void>;
}

const VAT = 0.2;
const round2 = (n: number) => Math.round(n * 100) / 100;
const xeroDate = (iso: string) => `/Date(${Date.parse(iso)}+0000)/`;

export async function startFakeXero(): Promise<FakeXero> {
  const clientId = `XERO${randomBytes(8).toString('hex').toUpperCase()}`;
  const clientSecret = randomBytes(24).toString('base64url');
  const webhookKey = randomBytes(32).toString('base64');
  const codes = new Map<string, string>();
  /** Xero keeps a write's answer by its Idempotency-Key, and gives it again for a repeat. */
  const answered = new Map<string, { status: number; value: unknown }>();
  const access = new Set<string>();
  const refresh = new Set<string>();
  let invoiceNumber = 0;
  let creditNumber = 0;

  function totals(invoice: Json): void {
    const sub = round2((invoice.LineItems as Json[]).reduce((t, l) => t + Number(l.Quantity ?? 1) * Number(l.UnitAmount), 0));
    const tax = round2((invoice.LineItems as Json[]).reduce((t, l) => t + (l.TaxType === 'OUTPUT2' ? Number(l.Quantity ?? 1) * Number(l.UnitAmount) * VAT : 0), 0));
    invoice.SubTotal = sub;
    invoice.TotalTax = tax;
    invoice.Total = round2(sub + tax);
    invoice.AmountPaid ??= 0;
    invoice.AmountCredited ??= 0;
    invoice.AmountDue = round2(invoice.Total - invoice.AmountPaid - invoice.AmountCredited);
  }

  const touch = (invoice: Json) => { invoice.UpdatedDateUTC = xeroDate(new Date().toISOString()); };

  const fake: FakeXero = {
    url: '', loginUrl: '', clientId, clientSecret, webhookKey,
    tenant: { tenantId: randomUUID(), tenantName: 'Silo Technologies Ltd' },
    requests: [], contacts: new Map(), invoices: new Map(), creditNotes: new Map(), emailed: [], revoked: [], rateLimitNext: 0,
    expireAccess: () => access.clear(),
    revokeRefresh: () => refresh.clear(),
    pay(invoiceId, amount, date = new Date().toISOString()) {
      const invoice = fake.invoices.get(invoiceId);
      if (invoice === undefined) throw new Error(`no invoice ${invoiceId}`);
      invoice.AmountPaid = round2(Number(invoice.AmountPaid ?? 0) + amount);
      totals(invoice);
      if (invoice.AmountDue <= 0) {
        invoice.Status = 'PAID';
        invoice.FullyPaidOnDate = xeroDate(date);
      }
      touch(invoice);
      return invoice;
    },
    webhookFor(invoiceIds, key = webhookKey) {
      const body = JSON.stringify({
        events: invoiceIds.map((id) => ({
          resourceUrl: `${fake.url}/api.xro/2.0/Invoices/${id}`, resourceId: id, eventDateUtc: new Date().toISOString(),
          eventType: 'UPDATE', eventCategory: 'INVOICE', tenantId: fake.tenant.tenantId, tenantType: 'ORGANISATION',
        })),
        firstEventSequence: 1, lastEventSequence: invoiceIds.length, entropy: randomBytes(10).toString('hex'),
      });
      return { body, signature: createHmac('sha256', key).update(body).digest('base64') };
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };

  const readBody = (req: IncomingMessage): Promise<string> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });

  const issue = () => {
    const a = `access-${randomBytes(16).toString('hex')}`;
    const r = `refresh-${randomBytes(16).toString('hex')}`;
    access.add(a);
    refresh.add(r);
    return { id_token: 'unused', access_token: a, expires_in: 1800, token_type: 'Bearer', refresh_token: r, scope: 'openid offline_access accounting.transactions accounting.contacts' };
  };

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', fake.url);
    const raw = await readBody(req);
    let body: Json | undefined;
    try {
      body = raw === '' ? undefined : (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    } catch {
      body = undefined;
    }
    fake.requests.push({ method: req.method ?? 'GET', path: url.pathname, body, headers: req.headers });
    const json = (status: number, value: unknown, headers: Record<string, string> = {}) => {
      (res as unknown as { keep?: (status: number, value: unknown) => void }).keep?.(status, value);
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(value === undefined ? '' : JSON.stringify(value));
    };
    const basicOk = () => req.headers.authorization === `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;

    // ---------------------------------------------------------------- sign-in
    if (url.pathname === '/identity/connect/authorize') {
      if (url.searchParams.get('client_id') !== clientId) return json(400, { error: 'invalid_client' });
      const code = `code-${randomBytes(12).toString('hex')}`;
      codes.set(code, url.searchParams.get('redirect_uri') ?? '');
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.searchParams.set('code', code);
      back.searchParams.set('state', url.searchParams.get('state') ?? '');
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/connect/token' && req.method === 'POST') {
      if (!basicOk()) return json(401, { error: 'invalid_client' });
      if (body?.grant_type === 'authorization_code') {
        const redirect = codes.get(body.code);
        codes.delete(body.code);
        if (redirect === undefined || redirect !== body.redirect_uri) return json(400, { error: 'invalid_grant' });
        return json(200, issue());
      }
      if (body?.grant_type === 'refresh_token') {
        if (!refresh.delete(body.refresh_token)) return json(400, { error: 'invalid_grant' });
        return json(200, issue());
      }
      return json(400, { error: 'unsupported_grant_type' });
    }
    if (url.pathname === '/connect/revocation' && req.method === 'POST') {
      if (!basicOk()) return json(401, { error: 'invalid_client' });
      if (body?.token !== undefined) {
        refresh.delete(body.token);
        fake.revoked.push(body.token);
      }
      return json(200, undefined);
    }

    // ---------------------------------------------------------------- the API, as the connected organisation
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!access.has(bearer)) return json(401, { Title: 'Unauthorized', Detail: 'TokenExpired' });
    if (url.pathname === '/connections') {
      return json(200, [{ id: randomUUID(), tenantId: fake.tenant.tenantId, tenantType: 'ORGANISATION', tenantName: fake.tenant.tenantName }]);
    }
    if (req.headers['xero-tenant-id'] !== fake.tenant.tenantId) return json(403, { Title: 'Forbidden', Detail: 'AuthenticationUnsuccessful' });
    if (fake.rateLimitNext > 0) {
      fake.rateLimitNext -= 1;
      return json(429, { Title: 'Too Many Requests' }, { 'retry-after': '1' });
    }
    const api = url.pathname.replace(/^\/api\.xro\/2\.0/, '');
    let m: RegExpExecArray | null;
    const key = req.headers['idempotency-key'];
    if (typeof key === 'string' && req.method !== 'GET') {
      const before = answered.get(key);
      if (before !== undefined) return json(before.status, before.value);
      // The first answer to this key is kept for its repeats.
      (res as unknown as { keep: (status: number, value: unknown) => void }).keep = (status, value) => { if (status < 500) answered.set(key, { status, value }); };
    }

    if (api === '/Contacts' && req.method === 'GET') {
      const where = url.searchParams.get('where') ?? '';
      const name = /Name=="(.*)"/.exec(where)?.[1];
      return json(200, { Contacts: [...fake.contacts.values()].filter((c) => name === undefined || c.Name === name) });
    }
    if (api === '/Contacts' && (req.method === 'POST' || req.method === 'PUT')) {
      const made = (body?.Contacts as Json[]).map((c) => {
        const existing = c.ContactID !== undefined ? fake.contacts.get(c.ContactID) : undefined;
        if (existing !== undefined) return Object.assign(existing, c);
        const contact = { ContactID: randomUUID(), ContactStatus: 'ACTIVE', ...c };
        fake.contacts.set(contact.ContactID, contact);
        return contact;
      });
      return json(200, { Contacts: made });
    }
    if (api === '/Invoices' && req.method === 'GET') {
      const ids = (url.searchParams.get('IDs') ?? '').split(',').filter(Boolean);
      return json(200, { Invoices: [...fake.invoices.values()].filter((i) => ids.length === 0 || ids.includes(i.InvoiceID)) });
    }
    if ((m = /^\/Invoices\/([0-9a-f-]{36})$/.exec(api)) && req.method === 'GET') {
      const invoice = fake.invoices.get(m[1]!);
      return invoice === undefined ? json(404, { Title: 'Not Found' }) : json(200, { Invoices: [invoice] });
    }
    if ((api === '/Invoices' || /^\/Invoices\/[0-9a-f-]{36}$/.test(api)) && (req.method === 'POST' || req.method === 'PUT')) {
      const unknown = (body?.Invoices as Json[] ?? []).some((g) => g.InvoiceID === undefined && !fake.contacts.has(g.Contact?.ContactID));
      if (unknown) return json(400, { Title: 'Validation Error', Detail: 'The contact does not exist' });
      const out = (body?.Invoices as Json[]).map((given) => {
        const existing = given.InvoiceID !== undefined ? fake.invoices.get(given.InvoiceID) : undefined;
        if (existing !== undefined) {
          Object.assign(existing, given);
          totals(existing);
          touch(existing);
          return existing;
        }
        const invoice: Json = {
          InvoiceID: randomUUID(), InvoiceNumber: `INV-${String(++invoiceNumber).padStart(4, '0')}`, Status: 'DRAFT', CurrencyCode: 'GBP',
          SentToContact: false, ...given, Contact: fake.contacts.get(given.Contact.ContactID),
        };
        totals(invoice);
        touch(invoice);
        fake.invoices.set(invoice.InvoiceID, invoice);
        return invoice;
      });
      return json(200, { Invoices: out });
    }
    if ((m = /^\/Invoices\/([0-9a-f-]{36})\/Email$/.exec(api)) && req.method === 'POST') {
      const invoice = fake.invoices.get(m[1]!);
      if (invoice === undefined) return json(404, { Title: 'Not Found' });
      if (invoice.Status !== 'AUTHORISED') return json(400, { Title: 'Validation Error', Detail: 'Only AUTHORISED invoices can be emailed' });
      invoice.SentToContact = true;
      fake.emailed.push(invoice.InvoiceID);
      return json(204, undefined);
    }
    if (api === '/CreditNotes' && (req.method === 'PUT' || req.method === 'POST')) {
      const made = (body?.CreditNotes as Json[]).map((c) => {
        const note: Json = { CreditNoteID: randomUUID(), CreditNoteNumber: `CN-${String(++creditNumber).padStart(4, '0')}`, ...c };
        note.Total = round2((c.LineItems as Json[]).reduce((t, l) => t + Number(l.Quantity ?? 1) * Number(l.UnitAmount) * (l.TaxType === 'OUTPUT2' ? 1 + VAT : 1), 0));
        fake.creditNotes.set(note.CreditNoteID, note);
        return note;
      });
      return json(200, { CreditNotes: made });
    }
    if ((m = /^\/CreditNotes\/([0-9a-f-]{36})\/Allocations$/.exec(api)) && (req.method === 'PUT' || req.method === 'POST')) {
      const note = fake.creditNotes.get(m[1]!);
      if (note === undefined) return json(404, { Title: 'Not Found' });
      for (const a of body?.Allocations as Json[]) {
        const invoice = fake.invoices.get(a.Invoice.InvoiceID);
        if (invoice === undefined) return json(400, { Title: 'Validation Error' });
        invoice.AmountCredited = round2(Number(invoice.AmountCredited ?? 0) + Number(a.Amount));
        totals(invoice);
        if (invoice.AmountDue <= 0) invoice.Status = 'PAID';
        touch(invoice);
      }
      return json(200, { Allocations: body?.Allocations });
    }
    return json(404, { Title: 'Not Found', Detail: api });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.loginUrl = `${fake.url}/identity/connect/authorize`;
  return fake;
}

/** The settings each service needs to reach the stand-in. */
export const xeroEnv = (fake: FakeXero, redirectUri: string): Record<string, string> => ({
  LEDGER_CLIENT_ID: fake.clientId, LEDGER_CLIENT_SECRET: fake.clientSecret, LEDGER_WEBHOOK_KEY: fake.webhookKey, LEDGER_REDIRECT_URI: redirectUri,
  LEDGER_LOGIN_URL: fake.loginUrl, LEDGER_IDENTITY_URL: fake.url, LEDGER_API_URL: fake.url,
});
