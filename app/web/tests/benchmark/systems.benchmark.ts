// The benchmark company's systems on this machine (D407): each rendering's three systems as small web services,
// GET /<rendering>/<system>/<table> with the system's bearer token, every row in one response. And each system's
// description as Silo is given it when it is connected: what its database says of itself, nothing more
// (renderings.benchmark.ts).
//
// `node tests/benchmark/systems.benchmark.ts` serves them until stopped (to look at a benchmark organisation's answers
// afterwards); run.benchmark.ts starts them itself when they are not already running.

import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { harrowgate } from './company.benchmark.ts';
import { fieldName, render, systemName, type Rendering, type RenderingName, type SystemKey } from './renderings.benchmark.ts';

export const PORT = Number(process.env['SILO_BENCHMARK_PORT'] ?? 21960);
export const COMPANY = 'Harrowgate';
export const SYSTEMS: SystemKey[] = ['erp', 'quality', 'production'];
export const tokenOf = (system: SystemKey): string => `benchmark-${system}-token`;

/** The manifest a system is connected with: its tables, columns, types and declared keys, as discovery reads them. */
export function manifestOf(rendering: Rendering, system: SystemKey, origin = `http://127.0.0.1:${PORT}`): Record<string, unknown> {
  return {
    schemaVersion: '1',
    identity: { name: systemName(COMPANY, system), provider: systemName(COMPANY, system), version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `${origin}/${rendering.name}/${system}` },
    protocol: { kind: 'rest' },
    params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: rendering.tables.filter((t) => t.system === system).map((t) => ({
      name: fieldName(t.table),
      identifier: [fieldName(t.key)],
      ...(t.unique === undefined ? {} : { uniqueKeys: [t.unique.map(fieldName)] }),
      fields: t.columns.map(([column, type]) => ({ name: fieldName(column), type, path: column, nullable: t.rows.some((r) => r[column] === null || r[column] === undefined) })),
      source: { kind: 'rest', request: { method: 'GET', path: `/${t.table}` }, records: { jsonata: '$' } },
      relationships: (t.declares ?? []).map(([field, target, targetField]) => ({ field: fieldName(field), targetObject: fieldName(target), targetField: fieldName(targetField), kind: 'foreign_key' })),
    })),
  };
}

export function renderings(): Record<RenderingName, Rendering> {
  const company = harrowgate();
  return { clean: render(company, 'clean'), legacy: render(company, 'legacy') };
}

export function serveSystems(port = PORT): Promise<Server> {
  const all = renderings();
  const bodies = new Map<string, string>();
  for (const rendering of Object.values(all)) {
    for (const t of rendering.tables) bodies.set(`/${rendering.name}/${t.system}/${t.table}`, JSON.stringify(t.rows));
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const system = url.pathname.split('/')[2] as SystemKey | undefined;
    const send = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body); };
    if (system === undefined || !SYSTEMS.includes(system)) return send(404, '{"error":"no such system"}');
    if (req.headers.authorization !== `Bearer ${tokenOf(system)}`) return send(401, '{"error":"unauthorised"}');
    const body = bodies.get(url.pathname);
    return body === undefined ? send(404, '{"error":"no such table"}') : send(200, body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await serveSystems();
  console.log(`The benchmark company's systems on http://127.0.0.1:${PORT}/<clean|legacy>/<erp|quality|production>/<table>`);
}
