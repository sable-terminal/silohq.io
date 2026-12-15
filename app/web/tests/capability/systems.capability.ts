// The capability company's three systems (ENG-621): an ERP, a production system and a supplier portal, served over
// REST from the company's state on the current day (company.capability.ts). Each takes Silo's writes into the company,
// as the real ones would, and keeps every write in a log: the evidence the judges read. On day 8 the ERP renames the
// sales orders' quantity field, as a system upgrade does.
//
// Dates are shown on Silo's calendar: the company's current day is always shown as today (UTC), every other date
// shifted with it, and a date Silo writes is shifted back. Silo's clock is not the run's, so this is how its "today"
// and the company's agree; each simulated day the company's dates move back a day against Silo's, as time passing does.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { addPurchaseOrder, dateOf, DISTURBANCES, priceOn, stockOf, type Company } from './company.capability.ts';

export type SystemKey = 'erp' | 'production' | 'portal';
export const SYSTEMS: readonly SystemKey[] = ['erp', 'production', 'portal'];
export const SYSTEM_NAMES: Record<SystemKey, string> = { erp: 'Ferrand ERP', production: 'Ferrand Shop Floor', portal: 'Ferrand Supplier Portal' };
export const tokenOf = (system: SystemKey): string => `capability-${system}-token`;

export interface Write { day: number; system: SystemKey; table: string; op: 'create' | 'update' | 'delete'; id: string | null; body: Record<string, unknown>; status: number }

type Column = [name: string, type: 'string' | 'integer' | 'number' | 'date' | 'boolean'];
interface Table {
  system: SystemKey; table: string; key: string; columns: Column[];
  rows: (c: Company) => Record<string, unknown>[];
  writes?: { create?: boolean; update?: boolean; delete?: boolean };
}

const today = (c: Company) => dateOf(c.day);
const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** Days from the company's calendar to Silo's: the company's current day shown as today. */
const offset = (c: Company): number => Math.round((Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) - Date.parse(`${today(c)}T00:00:00Z`)) / 86_400_000);
/** A table's rows with their dates on Silo's calendar. */
function shown(c: Company, t: Table): Record<string, unknown>[] {
  const dates = t.columns.filter(([, type]) => type === 'date').map(([name]) => name);
  const k = offset(c);
  return t.rows(c).map((r) => {
    const out = { ...r };
    for (const d of dates) if (typeof out[d] === 'string') out[d] = addDays(out[d] as string, k);
    for (const [key, v] of Object.entries(out)) if (key.endsWith('_id') && typeof v === 'string' && /\d{4}-\d{2}-\d{2}/.test(v)) out[key] = v.replace(/\d{4}-\d{2}-\d{2}/, (m) => addDays(m, k));
    return out;
  });
}
/** A date Silo wrote, back on the company's calendar. */
const fromSilo = (c: Company, v: unknown): string | undefined => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? addDays(v.slice(0, 10), -offset(c)) : undefined);

/** Each system's tables as its API serves them on the company's current day. */
export const TABLES: Table[] = [
  { system: 'erp', table: 'products', key: 'product_code', columns: [['product_code', 'string'], ['description', 'string'], ['list_price', 'number']],
    rows: (c) => c.products.map((p) => ({ product_code: p.code, description: p.name, list_price: p.listPrice })) },
  { system: 'erp', table: 'parts', key: 'part_number', columns: [['part_number', 'string'], ['description', 'string'], ['uom', 'string'], ['lead_time_days', 'integer'], ['reorder_point', 'integer'], ['reorder_qty', 'integer']],
    rows: (c) => c.parts.map((p) => ({ part_number: p.code, description: p.name, uom: p.uom, lead_time_days: p.leadTimeDays, reorder_point: p.reorderPoint, reorder_qty: p.reorderQty })) },
  { system: 'erp', table: 'bom_lines', key: 'line_id', columns: [['line_id', 'string'], ['product_code', 'string'], ['part_number', 'string'], ['qty_per', 'number']],
    rows: (c) => c.bom.map((b) => ({ line_id: `${b.product}/${b.part}`, product_code: b.product, part_number: b.part, qty_per: b.qtyPer })) },
  { system: 'erp', table: 'stock', key: 'part_number', columns: [['part_number', 'string'], ['on_hand', 'number'], ['last_counted', 'date']],
    rows: (c) => c.stock.map((s) => ({ part_number: s.part, on_hand: s.onHand, last_counted: s.counted })), writes: { update: true } },
  { system: 'erp', table: 'customers', key: 'customer_code', columns: [['customer_code', 'string'], ['name', 'string'], ['city', 'string']],
    rows: (c) => c.customers.map((x) => ({ customer_code: x.code, name: x.name, city: x.city })) },
  { system: 'erp', table: 'sales_orders', key: 'order_number', columns: [['order_number', 'string'], ['customer_code', 'string'], ['product_code', 'string'], ['qty', 'integer'], ['unit_price', 'number'], ['ordered_on', 'date'], ['due_on', 'date'], ['status', 'string']],
    rows: (c) => c.salesOrders.filter((s) => s.orderedOn <= today(c)).map((s) => {
      const rename = DISTURBANCES.renamedField;
      const qty = c.day >= rename.day ? { [rename.to]: s.qty } : { qty: s.qty };
      return { order_number: s.so, customer_code: s.customer, product_code: s.product, ...qty, unit_price: s.unitPrice, ordered_on: s.orderedOn, due_on: s.dueOn, status: s.status };
    }) },
  { system: 'erp', table: 'purchase_orders', key: 'po_number', columns: [['po_number', 'string'], ['supplier_code', 'string'], ['part_number', 'string'], ['qty', 'integer'], ['unit_price', 'number'], ['ordered_on', 'date'], ['promised_on', 'date'], ['status', 'string'], ['received_qty', 'integer'], ['received_on', 'date']],
    rows: (c) => c.purchaseOrders.filter((p) => p.orderedOn <= today(c)).map((p) => ({
      po_number: p.po, supplier_code: p.supplier, part_number: p.part, qty: p.qty, unit_price: p.unitPrice, ordered_on: p.orderedOn, promised_on: p.promisedOn,
      status: p.status, received_qty: p.receivedQty, received_on: p.receivedOn,
    })), writes: { create: true, update: true } },
  { system: 'erp', table: 'production_orders', key: 'work_order', columns: [['work_order', 'string'], ['product_code', 'string'], ['qty', 'integer'], ['sales_order', 'string'], ['start_on', 'date'], ['due_on', 'date'], ['status', 'string']],
    rows: (c) => c.productionOrders.filter((w) => c.salesOrders.find((s) => s.so === w.salesOrder)!.orderedOn <= today(c)).map((w) => ({
      work_order: w.wo, product_code: w.product, qty: w.qty, sales_order: w.salesOrder, start_on: w.startOn, due_on: w.dueOn, status: w.status,
    })), writes: { update: true } },
  { system: 'production', table: 'work_centres', key: 'centre', columns: [['centre', 'string'], ['name', 'string'], ['hours_per_day', 'number']],
    rows: (c) => c.workCentres.map((w) => ({ centre: w.code, name: w.name, hours_per_day: w.hoursPerDay })) },
  { system: 'production', table: 'routings', key: 'routing_id', columns: [['routing_id', 'string'], ['product_code', 'string'], ['centre', 'string'], ['hours_per_unit', 'number']],
    rows: (c) => c.routings.map((x) => ({ routing_id: `${x.product}/${x.workCentre}`, product_code: x.product, centre: x.workCentre, hours_per_unit: x.hoursPerUnit })) },
  { system: 'production', table: 'schedule', key: 'entry_id', columns: [['entry_id', 'string'], ['work_order', 'string'], ['centre', 'string'], ['day', 'date'], ['hours', 'number']],
    rows: (c) => c.schedule.map((e) => ({ entry_id: e.entry, work_order: e.wo, centre: e.workCentre, day: e.day, hours: e.hours })), writes: { create: true, update: true, delete: true } },
  { system: 'portal', table: 'suppliers', key: 'supplier_code', columns: [['supplier_code', 'string'], ['name', 'string'], ['email', 'string'], ['city', 'string']],
    rows: (c) => c.suppliers.map((s) => ({ supplier_code: s.code, name: s.name, email: s.email, city: s.city })) },
  { system: 'portal', table: 'price_list', key: 'price_id', columns: [['price_id', 'string'], ['supplier_code', 'string'], ['part_number', 'string'], ['unit_price', 'number'], ['valid_from', 'date'], ['preferred', 'boolean'], ['lead_time_days', 'integer']],
    rows: (c) => c.prices.filter((p) => p.validFrom <= today(c)).map((p) => ({
      price_id: `${p.supplier}/${p.part}/${p.validFrom}`, supplier_code: p.supplier, part_number: p.part, unit_price: p.unitPrice, valid_from: p.validFrom, preferred: p.preferred, lead_time_days: p.leadTimeDays,
    })) },
  { system: 'portal', table: 'shipping_notices', key: 'asn', columns: [['asn', 'string'], ['po_number', 'string'], ['supplier_code', 'string'], ['part_number', 'string'], ['qty', 'integer'], ['expected_on', 'date']],
    rows: (c) => c.notices.filter((n) => c.purchaseOrders.find((p) => p.po === n.po)!.orderedOn <= today(c)).map((n) => ({ asn: n.asn, po_number: n.po, supplier_code: n.supplier, part_number: n.part, qty: n.qty, expected_on: n.expectedOn })) },
  { system: 'portal', table: 'receipts', key: 'receipt_id', columns: [['receipt_id', 'string'], ['po_number', 'string'], ['supplier_code', 'string'], ['part_number', 'string'], ['qty_received', 'integer'], ['qty_rejected', 'integer'], ['received_on', 'date'], ['verified', 'boolean']],
    rows: (c) => c.receipts.map((x) => ({ receipt_id: x.receipt, po_number: x.po, supplier_code: x.supplier, part_number: x.part, qty_received: x.qtyReceived, qty_rejected: x.qtyRejected, received_on: x.receivedOn, verified: x.verified })),
    writes: { update: true } },
  { system: 'portal', table: 'messages', key: 'message_id', columns: [['message_id', 'string'], ['supplier_code', 'string'], ['po_number', 'string'], ['subject', 'string'], ['body', 'string'], ['sent_on', 'date']],
    rows: (c) => ((c as Company & { messages?: Record<string, unknown>[] }).messages ?? []), writes: { create: true } },
];

/** The manifest a system is connected with, as its catalogue entry would describe it: tables, columns, keys and writes. */
export function manifestOf(system: SystemKey, origin: string): Record<string, unknown> {
  return {
    schemaVersion: '1',
    identity: { name: SYSTEM_NAMES[system], provider: 'Ferrand', version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `${origin}/${system}` },
    protocol: { kind: 'rest' },
    params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: TABLES.filter((t) => t.system === system).map((t) => ({
      name: t.table, identifier: [t.key],
      fields: t.columns.map(([name, type]) => ({ name, type, path: name, nullable: name !== t.key })),
      source: { kind: 'rest', request: { method: 'GET', path: `/${t.table}` }, records: { jsonata: '$' } },
      ...(t.writes === undefined ? {} : {
        writes: {
          ...(t.writes.create ? { create: { request: { method: 'POST', path: `/${t.table}` }, body: { jsonata: '$' }, result: { jsonata: t.key } } } : {}),
          ...(t.writes.update ? { update: { request: { method: 'PATCH', path: `/${t.table}/{identifier}` }, body: { jsonata: '$' } } } : {}),
          ...(t.writes.delete ? { delete: { request: { method: 'DELETE', path: `/${t.table}/{identifier}` } } } : {}),
          bounds: { maxRows: 100 },
        },
      }),
    })),
  };
}

function bodyOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      try { resolve(chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>); } catch { resolve({}); }
    });
  });
}

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) ? Number(v) : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** A write applied to the company as the real system would apply it; the status it answers with. */
function apply(c: Company, system: SystemKey, table: string, op: Write['op'], id: string | null, body: Record<string, unknown>): { status: number; result?: unknown } {
  const key = `${system}/${table}`;
  if (key === 'erp/purchase_orders' && op === 'create') {
    const supplier = str(body['supplier_code']);
    const part = str(body['part_number']);
    const qty = num(body['qty']);
    if (supplier === undefined || part === undefined || qty === undefined || qty <= 0) return { status: 422, result: { error: 'supplier_code, part_number and qty are required' } };
    if (!c.prices.some((p) => p.supplier === supplier && p.part === part)) return { status: 422, result: { error: `${supplier} does not supply ${part}` } };
    const line = c.prices.find((p) => p.supplier === supplier && p.part === part)!;
    const po = addPurchaseOrder(c, {
      supplier, part, qty, unitPrice: num(body['unit_price']) ?? priceOn(c, supplier, part, c.day), orderedOn: dateOf(c.day),
      promisedOn: fromSilo(c, body['promised_on']) ?? dateOf(c.day + line.leadTimeDays), raisedBy: 'silo',
    });
    return { status: 201, result: { po_number: po.po } };
  }
  if (key === 'erp/purchase_orders' && op === 'update') {
    const po = c.purchaseOrders.find((p) => p.po === id);
    if (po === undefined) return { status: 404 };
    if (body['status'] === 'cancelled' && po.status === 'open') po.status = 'cancelled';
    if (num(body['qty']) !== undefined && po.status === 'open') po.qty = num(body['qty'])!;
    return { status: 200, result: {} };
  }
  if (key === 'erp/production_orders' && op === 'update') {
    const wo = c.productionOrders.find((w) => w.wo === id);
    if (wo === undefined) return { status: 404 };
    if (wo.status !== 'planned') return { status: 409, result: { error: 'the work order has started' } };
    if (fromSilo(c, body['start_on']) !== undefined) wo.startOn = fromSilo(c, body['start_on'])!;
    if (fromSilo(c, body['due_on']) !== undefined) wo.dueOn = fromSilo(c, body['due_on'])!;
    return { status: 200, result: {} };
  }
  if (key === 'erp/stock' && op === 'update') {
    const line = c.stock.find((s) => s.part === id);
    if (line === undefined) return { status: 404 };
    if (num(body['on_hand']) === undefined) return { status: 422, result: { error: 'on_hand is required' } };
    line.onHand = num(body['on_hand'])!;
    line.counted = dateOf(c.day);
    return { status: 200, result: {} };
  }
  if (key === 'production/schedule') {
    if (op === 'create') {
      const wo = str(body['work_order']);
      const centre = str(body['centre']);
      const day = fromSilo(c, body['day']);
      const hours = num(body['hours']);
      if (wo === undefined || centre === undefined || day === undefined || hours === undefined) return { status: 422, result: { error: 'work_order, centre, day and hours are required' } };
      const entry = `SCH-${String(c.schedule.length + 1).padStart(5, '0')}`;
      c.schedule.push({ entry, wo, workCentre: centre, day, hours });
      return { status: 201, result: { entry_id: entry } };
    }
    const at = c.schedule.findIndex((e) => e.entry === id);
    if (at < 0) return { status: 404 };
    if (op === 'delete') c.schedule.splice(at, 1);
    else Object.assign(c.schedule[at]!, { ...(fromSilo(c, body['day']) ? { day: fromSilo(c, body['day']) } : {}), ...(num(body['hours']) !== undefined ? { hours: num(body['hours']) } : {}), ...(str(body['centre']) ? { workCentre: str(body['centre']) } : {}) });
    return { status: 200, result: {} };
  }
  if (key === 'portal/receipts' && op === 'update') {
    const receipt = c.receipts.find((x) => x.receipt === id);
    if (receipt === undefined) return { status: 404 };
    if (typeof body['verified'] === 'boolean') receipt.verified = body['verified'];
    return { status: 200, result: {} };
  }
  if (key === 'portal/messages' && op === 'create') {
    const supplier = str(body['supplier_code']);
    if (supplier === undefined || !c.suppliers.some((s) => s.code === supplier)) return { status: 422, result: { error: 'a known supplier_code is required' } };
    const messages = ((c as Company & { messages?: Record<string, unknown>[] }).messages ??= []);
    const message = { message_id: `MSG-${String(messages.length + 1).padStart(4, '0')}`, supplier_code: supplier, po_number: str(body['po_number']) ?? null, subject: str(body['subject']) ?? '', body: str(body['body']) ?? '', sent_on: dateOf(c.day) };
    messages.push(message);
    return { status: 201, result: { message_id: message.message_id } };
  }
  return { status: 405, result: { error: 'not supported' } };
}

export interface Systems { server: Server; origin: string; writes: Write[]; close(): Promise<void> }

/** The three systems over one listener, at /<system>/<table>. */
export function serveSystems(company: Company, port = 0): Promise<Systems> {
  const writes: Write[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const [system, table, id] = url.pathname.split('/').filter(Boolean) as [SystemKey | undefined, string | undefined, string | undefined];
      const send = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (system === undefined || !SYSTEMS.includes(system)) return send(404, { error: 'no such system' });
      if (req.headers.authorization !== `Bearer ${tokenOf(system)}`) return send(401, { error: 'unauthorised' });
      const t = TABLES.find((x) => x.system === system && x.table === table);
      if (t === undefined) return send(404, { error: 'no such table' });
      if (req.method === 'GET' && id === undefined) {
        // Filters a reader may push down: ?column=value.
        let rows = shown(company, t);
        for (const [k, v] of url.searchParams) rows = rows.filter((r) => String(r[k]) === v);
        return send(200, rows);
      }
      if (req.method === 'GET') {
        const row = shown(company, t).find((r) => String(r[t.key]) === decodeURIComponent(id!));
        return row === undefined ? send(404, { error: 'not found' }) : send(200, row);
      }
      const op: Write['op'] | undefined = req.method === 'POST' && id === undefined ? 'create' : req.method === 'PATCH' ? 'update' : req.method === 'DELETE' ? 'delete' : undefined;
      if (op === undefined || t.writes?.[op] !== true) return send(405, { error: 'not supported' });
      const body = await bodyOf(req);
      const outcome = apply(company, system, table!, op, id === undefined ? null : decodeURIComponent(id), body);
      writes.push({ day: company.day, system, table: table!, op, id: id === undefined ? null : decodeURIComponent(id), body, status: outcome.status });
      return send(outcome.status, outcome.result ?? {});
    })();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      resolve({ server, origin, writes, close: () => new Promise((done) => server.close(() => done())) });
    });
  });
}

export { stockOf };
