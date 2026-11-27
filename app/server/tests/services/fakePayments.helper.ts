// A local fake of the payment provider's API for the pilot tests (decision 2026-11-27): it keeps
// the provider's idempotency (a repeated key returns the first reply), customers with balances
// that balance transactions move, products made once, hosted checkouts of either mode, subscriptions to fetch, and
// invoices that total their items, finalise and send with terms. Webhooks are signed with the
// provider's scheme by deliver().

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signPayload } from '../../src/infra/payments/stripe.infra.ts';

export const FAKE_API_KEY = 'sk_test_fake_key_1234';
export const FAKE_WEBHOOK_SECRET = 'whsec_test_secret_5678';

type Json = Record<string, unknown>;

export interface Recorded { method: string; path: string; form: Record<string, string>; key: string | undefined }

export interface FakePayments {
  url: string;
  requests: Recorded[];
  customers: Map<string, Json>;
  subscriptions: Map<string, Json>;
  invoices: Map<string, Json>;
  /** A signed webhook body for an event about the object, as the provider would send it. */
  signed(type: string, object: Json): { payload: string; signature: string };
  close(): Promise<void>;
}

export async function startFakePayments(): Promise<FakePayments> {
  const requests: Recorded[] = [];
  const customers = new Map<string, Json>();
  const subscriptions = new Map<string, Json>();
  const invoices = new Map<string, Json>();
  const sessions = new Map<string, Json>();
  const products = new Map<string, Json>();
  const replies = new Map<string, { status: number; body: Json }>();
  let n = 0;
  let events = 0;
  const now = (): number => Math.floor(Date.now() / 1000);

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const form = Object.fromEntries(new URLSearchParams(req.method === 'GET' ? url.search : Buffer.concat(chunks).toString('utf8')));
      const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
      requests.push({ method: req.method!, path: url.pathname, form, key });
      const send = (status: number, body: Json): void => {
        if (key !== undefined) replies.set(key, { status, body });
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      };
      const cached = key === undefined ? undefined : replies.get(key);
      if (cached) {
        res.writeHead(cached.status, { 'content-type': 'application/json' }).end(JSON.stringify(cached.body));
        return;
      }
      if (req.headers.authorization !== `Bearer ${FAKE_API_KEY}`) return send(401, { error: { type: 'invalid_request_error' } });
      const id = (prefix: string): string => `${prefix}_${++n}`;
      const metadata = (prefix: string) => Object.fromEntries(Object.entries(form)
        .filter(([k]) => k.startsWith(`${prefix}[`) && !k.slice(prefix.length + 1).includes('['))
        .map(([k, v]) => [k.slice(prefix.length + 1, -1), v]));
      const missing = () => send(404, { error: { type: 'invalid_request_error', code: 'resource_missing' } });
      const path = url.pathname;
      let m: RegExpExecArray | null;

      if (req.method === 'POST' && path === '/v1/customers') {
        const customer = { id: id('cus'), object: 'customer', name: form['name'], email: form['email'] ?? null, balance: 0, metadata: metadata('metadata') };
        customers.set(customer.id, customer);
        return send(200, customer);
      }
      if (req.method === 'GET' && (m = /^\/v1\/customers\/(\w+)$/.exec(path))) {
        const found = customers.get(m[1]!);
        return found ? send(200, found) : missing();
      }
      if (req.method === 'POST' && (m = /^\/v1\/customers\/(\w+)$/.exec(path))) {
        const found = customers.get(m[1]!);
        if (!found) return missing();
        if (form['email'] !== undefined) found['email'] = form['email'];
        return send(200, found);
      }
      if (req.method === 'POST' && (m = /^\/v1\/customers\/(\w+)\/balance_transactions$/.exec(path))) {
        const found = customers.get(m[1]!);
        if (!found) return missing();
        found['balance'] = (found['balance'] as number) + Number(form['amount']);
        return send(200, { id: id('cbtxn'), object: 'customer_balance_transaction', amount: Number(form['amount']), ending_balance: found['balance'] });
      }
      if (req.method === 'GET' && (m = /^\/v1\/products\/(\w+)$/.exec(path))) {
        const found = products.get(m[1]!);
        return found ? send(200, found) : missing();
      }
      if (req.method === 'POST' && path === '/v1/products') {
        if (products.has(form['id']!)) return send(400, { error: { type: 'invalid_request_error', code: 'resource_already_exists' } });
        const product = { id: form['id'], object: 'product', name: form['name'] };
        products.set(form['id']!, product);
        return send(200, product);
      }
      if (req.method === 'POST' && path === '/v1/checkout/sessions') {
        const sessionId = id('cs');
        const session = { id: sessionId, object: 'checkout.session', mode: form['mode'], url: `https://checkout.example/c/${sessionId}`, customer: form['customer'] };
        sessions.set(sessionId, session);
        return send(200, session);
      }
      if (req.method === 'GET' && (m = /^\/v1\/checkout\/sessions\/(\w+)$/.exec(path))) {
        const found = sessions.get(m[1]!);
        return found ? send(200, found) : missing();
      }
      if (req.method === 'GET' && (m = /^\/v1\/subscriptions\/(\w+)$/.exec(path))) {
        const found = subscriptions.get(m[1]!);
        return found ? send(200, found) : missing();
      }
      if (req.method === 'POST' && path === '/v1/invoices') {
        const invoice: Json = {
          id: id('in'), object: 'invoice', status: 'draft', customer: form['customer'], currency: form['currency'], amount_due: 0, created: now(),
          collection_method: form['collection_method'], days_until_due: Number(form['days_until_due'] ?? 0) || null, metadata: metadata('metadata'),
          default_tax_rates: form['default_tax_rates[0]'] === undefined ? [] : [form['default_tax_rates[0]']],
          custom_fields: form['custom_fields[0][value]'] === undefined ? [] : [{ name: form['custom_fields[0][name]'], value: form['custom_fields[0][value]'] }],
          lines: { data: [] as Json[] },
        };
        invoices.set(invoice['id'] as string, invoice);
        return send(200, invoice);
      }
      if (req.method === 'POST' && path === '/v1/invoiceitems') {
        const invoice = invoices.get(form['invoice'] ?? '');
        if (!invoice) return missing();
        invoice['amount_due'] = (invoice['amount_due'] as number) + Number(form['amount']);
        (invoice['lines'] as { data: Json[] }).data.push({
          amount: Number(form['amount']), description: form['description'],
          period: { start: Number(form['period[start]']), end: Number(form['period[end]']) },
        });
        return send(200, { id: id('ii'), object: 'invoiceitem', amount: Number(form['amount']) });
      }
      if (req.method === 'POST' && (m = /^\/v1\/invoices\/(\w+)\/(finalize|send)$/.exec(path))) {
        const invoice = invoices.get(m[1]!);
        if (!invoice) return missing();
        // A zero invoice is paid at once, as the provider does it.
        if ((invoice['amount_due'] as number) <= 0) {
          invoice['status'] = 'paid';
          invoice['status_transitions'] = { paid_at: now() };
        } else invoice['status'] = 'open';
        if (invoice['days_until_due'] !== null) invoice['due_date'] = (invoice['created'] as number) + (invoice['days_until_due'] as number) * 86_400;
        return send(200, invoice);
      }
      return send(404, { error: { type: 'invalid_request_error', code: 'unknown_path' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, customers, subscriptions, invoices,
    signed(type, object) {
      const payload = JSON.stringify({ id: `evt_${++events}`, object: 'event', type, data: { object } });
      return { payload, signature: signPayload(payload, FAKE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000)) };
    },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
