// A local fake of the payment provider's API for the pilot tests (decision 2026-11-27): it keeps
// the provider's idempotency (a repeated key returns the first reply), customers with balances
// that balance transactions move, products made once, hosted checkouts of either mode, subscriptions to fetch, and
// invoices that total their items, finalise and send with terms. Webhooks are signed with the
// provider's scheme by deliver().

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
  /** ENG-784: the card a checkout kept on the customer, as paying a hosted one does. */
  keepCard(customerId: string): void;
  close(): Promise<void>;
}

/**
 * ENG-782: options for npm run try, where the fake stands in for the provider in a local Silo. hosted: its checkout pages
 * are served (a summary and a Pay button), and paying makes the subscription or paid invoice and delivers its signed
 * webhook, then returns to the success page; the billing portal says it is not here. port: a fixed one. state: a file
 * the customers, subscriptions and invoices are kept in between runs.
 */
export interface FakePaymentsOptions {
  port?: number;
  hosted?: { deliver: (payload: string, signature: string) => Promise<void> };
  state?: string;
}

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A page of the stand-in checkout. */
function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><meta name="viewport" content="width=device-width">
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:520px;margin:64px auto;padding:0 20px;color:#111}h1{font-size:22px}
.note{color:#555;font-size:13px}table{width:100%;border-collapse:collapse;margin:16px 0}td{padding:6px 0;border-bottom:1px solid #eee}
td:last-child{text-align:right;font-variant-numeric:tabular-nums}button,a.button{font:inherit;padding:10px 18px;border-radius:6px;border:0;background:#5b3df5;color:#fff;cursor:pointer;text-decoration:none}
a.cancel{margin-left:12px;color:#555}</style></head><body>${body}</body></html>`;
}

export async function startFakePayments(options: FakePaymentsOptions = {}): Promise<FakePayments> {
  const requests: Recorded[] = [];
  const customers = new Map<string, Json>();
  const subscriptions = new Map<string, Json>();
  const invoices = new Map<string, Json>();
  /** ENG-784: a card kept on a customer at a checkout (a subscription's, or a payment's kept for later), by customer. */
  const cards = new Map<string, string>();
  const sessions = new Map<string, Json>();
  const products = new Map<string, Json>();
  const replies = new Map<string, { status: number; body: Json }>();
  let n = 0;
  let events = 0;
  const now = (): number => Math.floor(Date.now() / 1000);
  // Kept between runs where asked (npm run try): what billing may read back later.
  const keep = (): void => {
    if (options.state === undefined) return;
    writeFileSync(options.state, JSON.stringify({ n, events, customers: [...customers], subscriptions: [...subscriptions], invoices: [...invoices], products: [...products], cards: [...cards] }));
  };
  if (options.state !== undefined && existsSync(options.state)) {
    const kept = JSON.parse(readFileSync(options.state, 'utf8')) as { n: number; events: number; customers: [string, Json][]; subscriptions: [string, Json][];
      invoices: [string, Json][]; products: [string, Json][]; cards?: [string, string][] };
    n = kept.n;
    events = kept.events;
    for (const [k, v] of kept.customers) customers.set(k, v);
    for (const [k, v] of kept.subscriptions) subscriptions.set(k, v);
    for (const [k, v] of kept.invoices) invoices.set(k, v);
    for (const [k, v] of kept.products) products.set(k, v);
    for (const [k, v] of kept.cards ?? []) cards.set(k, v);
  }
  let base = '';
  const signedEvent = (type: string, object: Json) => {
    const payload = JSON.stringify({ id: `evt_${++events}`, object: 'event', type, data: { object } });
    return { payload, signature: signPayload(payload, FAKE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000)) };
  };
  /** Paying a hosted checkout: the subscription it starts, or the paid invoice of a one-off payment, told by webhook. */
  const pay = async (session: Json, form: Record<string, string>): Promise<void> => {
    const nested = (prefix: string) => Object.fromEntries(Object.entries(form)
      .filter(([k]) => k.startsWith(`${prefix}[`) && !k.slice(prefix.length + 1).includes('['))
      .map(([k, v]) => [k.slice(prefix.length + 1, -1), v]));
    const lines: Json[] = [];
    for (let i = 0; form[`line_items[${i}][quantity]`] !== undefined; i++) {
      lines.push({
        product: form[`line_items[${i}][price_data][product]`] ?? null, name: form[`line_items[${i}][price_data][product_data][name]`] ?? null,
        unitAmount: Number(form[`line_items[${i}][price_data][unit_amount]`] ?? 0), quantity: Number(form[`line_items[${i}][quantity]`]),
        interval: form[`line_items[${i}][price_data][recurring][interval]`] ?? null,
      });
    }
    const start = now();
    // The card paid with stays on the customer where the checkout keeps it (a subscription always does).
    if (typeof session['customer'] === 'string' && (session['mode'] === 'subscription' || form['payment_intent_data[setup_future_usage]'] === 'off_session')) {
      cards.set(session['customer'], `pm_${++n}`);
    }
    if (session['mode'] === 'subscription') {
      const interval = (lines[0]?.['interval'] as string | null) ?? 'month';
      const end = start + (interval === 'year' ? 365 : 30) * 86_400;
      const subscription: Json = {
        id: `sub_${++n}`, object: 'subscription', status: 'active', customer: session['customer'], metadata: nested('subscription_data[metadata]'),
        current_period_start: start, current_period_end: end, canceled_at: null,
        items: { data: lines.map((l) => ({ id: `si_${++n}`, quantity: l['quantity'], price: { product: l['product'], unit_amount: l['unitAmount'], recurring: { interval } } })) },
      };
      subscriptions.set(subscription['id'] as string, subscription);
      keep();
      const event = signedEvent('customer.subscription.created', subscription);
      await options.hosted!.deliver(event.payload, event.signature);
      return;
    }
    const amount = lines.reduce((sum, l) => sum + (l['unitAmount'] as number) * (l['quantity'] as number), 0);
    const invoice: Json = {
      id: `in_${++n}`, object: 'invoice', status: 'paid', customer: session['customer'], currency: form['line_items[0][price_data][currency]'] ?? 'gbp',
      amount_due: amount, created: start, collection_method: 'charge_automatically', days_until_due: null,
      metadata: nested('invoice_creation[invoice_data][metadata]'), status_transitions: { paid_at: start },
      lines: { data: [{ amount, description: lines[0]?.['name'] ?? null, period: { start, end: start } }] },
    };
    invoices.set(invoice['id'] as string, invoice);
    keep();
    const event = signedEvent('invoice.paid', invoice);
    await options.hosted!.deliver(event.payload, event.signature);
  };
  const sessionForms = new Map<string, Record<string, string>>();

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      const form = Object.fromEntries(new URLSearchParams(req.method === 'GET' ? url.search : Buffer.concat(chunks).toString('utf8')));
      // ENG-782: the stand-in's hosted pages, for a person in a local Silo; no key, as a person's browser brings none.
      const hostedPage = options.hosted === undefined ? null : /^\/(pay|portal)\/?(\w*)$/.exec(url.pathname);
      if (hostedPage !== null) {
        const html = (status: number, body: string): void => {
          res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body);
        };
        if (hostedPage[1] === 'portal') {
          return html(200, page('Payment settings', '<h1>Payment settings</h1><p>This is a local Silo: there is no payment provider to change a card or cancel with.</p><p class="note">On a real Silo this opens the provider\'s own page.</p>'));
        }
        const session = sessions.get(hostedPage[2] ?? '');
        const sessionForm = sessionForms.get(hostedPage[2] ?? '');
        if (!session || !sessionForm) return html(404, page('Not found', '<h1>This checkout has ended</h1><p>Start again from Silo.</p>'));
        if (req.method === 'POST') {
          if (session['status'] === 'complete') {
            res.writeHead(303, { location: sessionForm['success_url'] ?? '/' }).end();
            return;
          }
          void pay(session, sessionForm).then(() => {
            session['status'] = 'complete';
            res.writeHead(303, { location: sessionForm['success_url'] ?? '/' }).end();
          }, (error: unknown) => html(502, page('Not paid', `<h1>Silo did not take the payment</h1><p>${escapeHtml(String((error as Error).message ?? error))}</p>`)));
          return;
        }
        const rows: string[] = [];
        for (let i = 0; sessionForm[`line_items[${i}][quantity]`] !== undefined; i++) {
          const name = sessionForm[`line_items[${i}][price_data][product_data][name]`] ?? products.get(sessionForm[`line_items[${i}][price_data][product]`] ?? '')?.['name'] ?? sessionForm[`line_items[${i}][price_data][product]`] ?? 'Item';
          const each = Number(sessionForm[`line_items[${i}][price_data][unit_amount]`] ?? 0);
          const quantity = Number(sessionForm[`line_items[${i}][quantity]`]);
          const per = sessionForm[`line_items[${i}][price_data][recurring][interval]`];
          rows.push(`<tr><td>${escapeHtml(String(name))} × ${quantity}</td><td>£${((each * quantity) / 100).toFixed(2)}${per !== undefined ? ` a ${escapeHtml(per)}` : ''}</td></tr>`);
        }
        return html(200, page('Pay', `<h1>Pay for Silo</h1><p class="note">A local Silo's stand-in checkout: no card is taken. Paying here does what the provider would, and tells Silo.</p>
<table>${rows.join('')}</table><p class="note">Plus VAT.</p>
<form method="post"><button type="submit">Pay</button><a class="cancel" href="${escapeHtml(sessionForm['cancel_url'] ?? '/')}">Cancel</a></form>`));
      }
      const key = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
      requests.push({ method: req.method!, path: url.pathname, form, key });
      const send = (status: number, body: Json): void => {
        if (key !== undefined) replies.set(key, { status, body });
        if (req.method === 'POST') keep();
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
        const session = { id: sessionId, object: 'checkout.session', mode: form['mode'], url: options.hosted === undefined ? `https://checkout.example/c/${sessionId}` : `${base}/pay/${sessionId}`, customer: form['customer'] };
        sessions.set(sessionId, session);
        sessionForms.set(sessionId, form);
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
      if (req.method === 'GET' && path === '/v1/payment_methods') {
        const card = cards.get(url.searchParams.get('customer') ?? '');
        return send(200, { object: 'list', data: card === undefined ? [] : [{ id: card, object: 'payment_method', type: 'card' }] });
      }
      if (req.method === 'POST' && (m = /^\/v1\/invoices\/(\w+)\/pay$/.exec(path))) {
        // ENG-784: paid off-session with the card named, or the customer's kept card; with none, declined as the provider does.
        const invoice = invoices.get(m[1]!);
        if (!invoice) return missing();
        const card = form['payment_method'] ?? cards.get(invoice['customer'] as string);
        if (card === undefined || ![...cards.values()].includes(card)) {
          return send(402, { error: { type: 'card_error', code: 'card_declined', message: 'Your card was declined.' } });
        }
        invoice['status'] = 'paid';
        invoice['status_transitions'] = { paid_at: now() };
        keep();
        if (options.hosted !== undefined) {
          const event = signedEvent('invoice.paid', invoice);
          void options.hosted.deliver(event.payload, event.signature).catch(() => undefined);
        }
        return send(200, invoice);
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
      if (req.method === 'POST' && path === '/v1/billing_portal/sessions' && options.hosted !== undefined) {
        return send(200, { id: id('bps'), object: 'billing_portal.session', url: `${base}/portal` });
      }
      return send(404, { error: { type: 'invalid_request_error', code: 'unknown_path' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: base, requests, customers, subscriptions, invoices,
    signed: signedEvent,
    keepCard: (customerId: string) => { cards.set(customerId, `pm_${++n}`); keep(); },
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
