// `npm run try:demo`: the synthetic systems of the presentation demo organisation on a local Silo (Ravensmere Defence
// Support, made 7 Dec 2026): Supply, People and Training, Maintenance and Operations Planning, as REST APIs on
// http://127.0.0.1:4196 with an OpenAPI description each (/<system>/openapi.json) and a bearer token. Every unit, person,
// supplier, item and figure in them is invented; nothing describes a real force, unit or platform.
//
// Their records are kept in tests/tryData.local/demo/ravensmere.json (not committed) and every change written to them
// (an approved Action, a test write) is saved there, so the demo stays as it was left. The token Ravensmere's connections
// hold is tests/tryData.local/demo/ravensmere.token. Run it beside `npm run try` while showing or capturing the demo.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Value = string | number;
type Row = Record<string, Value>;

const folder = path.join(path.dirname(fileURLToPath(import.meta.url)), 'tryData.local', 'demo');
const stateFile = path.join(folder, 'ravensmere.json');
const tokenFile = path.join(folder, 'ravensmere.token');
const PORT = Number(process.env['DEMO_SYSTEMS_PORT'] ?? 4196);

if (!existsSync(stateFile) || !existsSync(tokenFile)) {
  console.error(`The demo's records are not here (${stateFile} and its token): they were made with the demo organisation, on 7 Dec 2026.`);
  process.exit(1);
}
const token = readFileSync(tokenFile, 'utf8').trim();
const rows = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, Row[]>;

interface Resource { key: string; summary: string; writable: readonly string[] }
const SYSTEMS: Readonly<Record<string, { title: string; resources: readonly string[] }>> = {
  supply: { title: 'Supply', resources: ['depots', 'suppliers', 'spare-parts', 'purchase-orders'] },
  people: { title: 'People and Training', resources: ['units', 'people'] },
  maintenance: { title: 'Maintenance', resources: ['equipment', 'work-orders'] },
  operations: { title: 'Operations Planning', resources: ['commitments', 'assignments'] },
};
const RESOURCES: Readonly<Record<string, Resource>> = {
  depots: { key: 'depot_id', summary: 'List depots', writable: [] },
  suppliers: { key: 'supplier_id', summary: 'List suppliers', writable: [] },
  'spare-parts': { key: 'part_id', summary: 'List spare parts', writable: ['supplier_id', 'min_stock'] },
  'purchase-orders': { key: 'po_id', summary: 'List purchase orders', writable: ['supplier_id', 'due_date', 'quantity', 'status'] },
  units: { key: 'unit_id', summary: 'List units', writable: [] },
  people: { key: 'person_id', summary: 'List people', writable: ['unit_id', 'available'] },
  equipment: { key: 'equipment_id', summary: 'List equipment', writable: ['status', 'unit_id', 'depot_id'] },
  'work-orders': { key: 'wo_id', summary: 'List work orders', writable: ['priority', 'status', 'due'] },
  commitments: { key: 'commitment_id', summary: 'List commitments', writable: ['status', 'start_date'] },
  assignments: { key: 'assignment_id', summary: 'List equipment assignments', writable: ['equipment_id', 'status'] },
};

const typeOf = (v: Value) => (typeof v === 'number' ? { type: Number.isInteger(v) ? 'integer' : 'number' }
  : /^\d{4}-\d{2}-\d{2}$/.test(v) ? { type: 'string', format: 'date' } : { type: 'string' });
const schemaOf = (row: Row) => ({ type: 'object', required: Object.keys(row), properties: Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeOf(v)])) });
const nameOf = (resource: string): string => (resource === 'people' ? 'Person'
  : resource.replace(/-/g, '_').replace(/ies$/, 'y').replace(/s$/, '').replace(/(^|_)(\w)/g, (_m, _s, c: string) => c.toUpperCase()));

function specOf(system: string) {
  const sys = SYSTEMS[system]!;
  const schemas: Record<string, unknown> = {};
  const paths: Record<string, unknown> = {};
  for (const resource of sys.resources) {
    const r = RESOURCES[resource]!;
    const name = nameOf(resource);
    const first = rows[resource]![0]!;
    schemas[name] = schemaOf(first);
    const json = (schema: unknown) => ({ 200: { description: 'ok', content: { 'application/json': { schema } } } });
    const keyParameter = [{ name: r.key, in: 'path', required: true, schema: { type: 'string' } }];
    paths[`/v1/${resource}`] = { get: { operationId: `list${resource === 'people' ? 'People' : `${name}s`}`, summary: r.summary,
      responses: json({ type: 'object', properties: { data: { type: 'array', items: { $ref: `#/components/schemas/${name}` } } } }) } };
    paths[`/v1/${resource}/{${r.key}}`] = {
      get: { operationId: `get${name}`, summary: 'Get one', parameters: keyParameter, responses: json({ $ref: `#/components/schemas/${name}` }) },
      ...(r.writable.length === 0 ? {} : {
        patch: { operationId: `update${name}`, summary: 'Update', parameters: keyParameter, responses: json({ $ref: `#/components/schemas/${name}` }),
          requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: Object.fromEntries(r.writable.map((k) => [k, typeOf(first[k]!)])) } } } } },
      }),
    };
  }
  return {
    openapi: '3.0.3',
    info: { title: `${sys.title} API`, version: '1.0.0', description: `Ravensmere Defence Support's ${sys.title} system.` },
    servers: [{ url: `http://127.0.0.1:${PORT}/${system}` }],
    components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } }, schemas },
    security: [{ bearerAuth: [] }],
    paths,
  };
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
};

createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const spec = /^\/(supply|people|maintenance|operations)\/openapi\.json$/.exec(url.pathname);
  if (spec) return send(res, 200, specOf(spec[1]!));
  if (req.headers.authorization !== `Bearer ${token}`) return send(res, 401, { error: 'unauthorised' });
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const m = /^\/(supply|people|maintenance|operations)\/v1\/([a-z-]+)(?:\/([^/]+))?$/.exec(url.pathname);
  const resource = m !== null && SYSTEMS[m[1]!]!.resources.includes(m[2]!) ? m[2]! : undefined;
  if (resource === undefined) return send(res, 404, { error: 'not found' });
  const r = RESOURCES[resource]!;
  const list = rows[resource]!;
  if (m![3] === undefined && req.method === 'GET') return send(res, 200, { data: list });
  const row = list.find((x) => x[r.key] === decodeURIComponent(m![3] ?? ''));
  if (row === undefined) return send(res, 404, { error: 'no such record' });
  if (req.method === 'GET') return send(res, 200, row);
  if (req.method === 'PATCH') {
    let body: Record<string, Value>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, Value>;
    } catch {
      return send(res, 400, { error: 'not JSON' });
    }
    for (const k of Object.keys(body)) if (!r.writable.includes(k)) return send(res, 422, { error: `${k} cannot be changed` });
    Object.assign(row, body);
    writeFileSync(stateFile, JSON.stringify(rows, null, 1));
    console.log(new Date().toISOString(), 'PATCH', url.pathname, JSON.stringify(body));
    return send(res, 200, row);
  }
  return send(res, 405, { error: 'method not allowed' });
}).listen(PORT, '127.0.0.1', () => console.log(`Ravensmere Defence Support's synthetic systems: http://127.0.0.1:${PORT} (Supply, People and Training, Maintenance, Operations Planning)`));
