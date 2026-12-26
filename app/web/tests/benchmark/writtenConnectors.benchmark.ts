// Connectors Silo writes itself, step 1 (C.H.A.O.S stage 16, ENG-653; Tommy, 25 December 2026, D-57 (a): a $100 ceiling).
//
// Ten of the Corvanne group's systems (the stage 11 group, deploymentCompany.benchmark.ts), chosen to cover their kinds:
// two masters (People, Parts), four clean satellites (one whose records partly name nothing), three legacy systems and
// one holding a trap. Each is served as before, and beside it a short documentation page of the kind a vendor publishes
// (its address, how it signs in, each endpoint, its fields and an example). A person types the ten names into "Connect
// several" (D428) with connecting finished for them; where Silo finds no documentation of its own (the names are
// fictional), it is given the page's address, and Silo's AI reads it and writes the connector; when it asks for keys,
// it is given the system's token. Nothing else is done for it.
//
// It is paid (Silo's connector builder uses a model), so it refuses to start without --ceiling-usd, reads what the
// organisation's model calls have cost so far from the Silo's own metering before each step (at list prices, erring
// high), and takes the remaining systems off the list once the ceiling is reached. It reports, per system, how far it
// got and why, and the builder's tokens: input, output, and the cached reads and writes (D-51: ENG-663's saving).
//
//   node tests/benchmark/writtenConnectors.benchmark.ts --ceiling-usd 100 [--org bench-N] [--origin http://localhost:4100] [--hours 2]
//
// Results go to tests/tryData.local/benchmark/ (not committed). Synthetic systems: a measure of cost and of how far Silo
// gets on its own, not of real vendors' documentation.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { callerTokens, spentUsd } from '../../../server/tests/db/modelSpend.helper.ts';
import { deploymentCompany, type DeploymentSystem } from './deploymentCompany.benchmark.ts';
import { owningScope, serve } from './deployment.benchmark.ts';
import { ACCOUNTS, OUT, Silo, USED, type Account } from './run.benchmark.ts';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const ORIGIN = arg('origin') ?? 'http://localhost:4100';
const CEILING_USD = Number(arg('ceiling-usd'));
const HOURS = Number(arg('hours') ?? 2);
const DATABASE = arg('database') ?? `postgres://postgres:postgres@127.0.0.1:55432/silo_try_${new URL(ORIGIN).port || '4100'}_cell`;
/** The systems' own port and prefix, as deployment.benchmark.ts serves them. */
const PORT = Number(process.env['SILO_DEPLOYMENT_PORT'] ?? 21961);
const PREFIX = '/corvanne';
const DOCS_PORT = Number(process.env['SILO_DOCS_PORT'] ?? 21962);
const tokenOf = (system: string): string => `deployment-${system}-token`;
const POLL_MS = 10_000;

/** The ten, by key: masters, clean satellites (quality inspections' locations partly name nothing), legacy, a trap. */
const CHOSEN = ['hr', 'plm', 'fleet-telematics', 'calibration-register', 'incident-log', 'quality-inspections', 'canteen-orders', 'warranty-claims', 'energy-metering', 'visitor-management'];

/** A vendor's documentation page for one system: plain HTML, the way a small product documents its API. */
function docsOf(s: DeploymentSystem): string {
  const base = `http://127.0.0.1:${PORT}${PREFIX}/${s.key}`;
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const endpoints = s.tables.map((t) => {
    const example = Object.fromEntries(t.columns.map(([c]) => [c, (t.rows[0] as Record<string, unknown> | undefined)?.[c] ?? null]));
    return `<h2>List ${esc(t.table.replace(/_/g, ' '))}</h2>
<p><code>GET ${esc(base)}/${esc(t.table)}?offset=0&amp;limit=1000</code></p>
<p>Returns a page of records, at most <code>limit</code> (up to 1000) from <code>offset</code>. The response is a JSON object:
<code>records</code>, the page's records, and <code>next</code>, the offset of the next page, or <code>null</code> on the last page.
Each record has a unique <code>${esc(t.key)}</code>.</p>
<table><thead><tr><th>Field</th><th>Type</th></tr></thead><tbody>
${t.columns.map(([c, type]) => `<tr><td><code>${esc(c)}</code></td><td>${esc(String(type))}</td></tr>`).join('\n')}
</tbody></table>
<p>Example response:</p>
<pre>${esc(JSON.stringify({ records: [example], next: 1 }, null, 2))}</pre>`;
  }).join('\n');
  return `<!doctype html><html><head><title>${esc(s.name)} API reference</title></head><body>
<h1>${esc(s.name)} API reference</h1>
<p>${esc(s.name)} offers a read-only REST API over HTTP. All requests go to the base URL <code>${esc(base)}</code>.</p>
<h2>Authentication</h2>
<p>Every request carries an API token as a bearer token: <code>Authorization: Bearer &lt;token&gt;</code>. Tokens are issued by your
administrator in Settings. A missing or wrong token is answered with 401 Unauthorized.</p>
<h2>Errors</h2>
<p>Errors are JSON: <code>{"error": "message"}</code>, with 401 for a bad token, 404 for an unknown path and 503 when the service is unavailable.</p>
${endpoints}
</body></html>`;
}

function serveDocs(systems: readonly DeploymentSystem[]): Promise<Server> {
  const pages = new Map(systems.map((s) => [`/docs/${s.key}/`, docsOf(s)]));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const page = pages.get(url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`);
    if (page === undefined) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(DOCS_PORT, '127.0.0.1', () => resolve(server));
  });
}

interface Outcome { key: string; name: string; status: string; progress: string | null; failure: string | null; connectionId: string | null; documentationGiven: boolean; keysGiven: boolean }

async function main(): Promise<void> {
  if (!Number.isFinite(CEILING_USD) || CEILING_USD <= 0) {
    console.error('This run is paid: give its ceiling in US dollars, --ceiling-usd N (D-57: 100 for step 1).');
    process.exit(2);
  }
  const d = deploymentCompany(100, 1);
  const systems = CHOSEN.map((k) => d.systems.find((s) => s.key === k)!);
  const accounts: Account[] = JSON.parse(readFileSync(ACCOUNTS, 'utf8'));
  const used = new Set<string>(existsSync(USED) ? JSON.parse(readFileSync(USED, 'utf8')) : []);
  for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json') && x !== 'accounts.json' && x !== 'used.json')) {
    try { used.add(JSON.parse(readFileSync(path.join(OUT, f), 'utf8')).organisation); } catch { /* not a report */ }
  }
  const account = accounts.find((a) => a.organisation.slug === arg('org')) ?? accounts.find((a) => !used.has(a.organisation.slug));
  if (account === undefined) throw new Error('every benchmark organisation is used: add more (accounts.benchmark.ts) and restart the Silo');
  writeFileSync(USED, JSON.stringify([...used, account.organisation.slug]));

  const records = await serve(d);
  const docs = await serveDocs(systems);
  const started = new Date();
  const t0 = Date.now();
  const outcomes = new Map<string, Outcome>();
  let stoppedAtCeiling = false;
  let spent = 0;
  try {
    const silo = new Silo();
    await silo.signIn(account.organisation.slug, account.person.email, account.person.password);
    const scopeId = await owningScope(silo);
    console.log(`${account.organisation.slug}: ten systems through Connect several, ceiling $${CEILING_USD}`);
    let batch = await silo.must('start the list', 'POST', '/v1/connect/batches', { names: systems.map((s) => s.name), owningScopeId: scopeId, finish: true });
    const byName = new Map(systems.map((s) => [s.name, s]));
    for (const item of batch.items as Json[]) {
      const s = byName.get(item.asked)!;
      outcomes.set(item.id, { key: s.key, name: s.name, status: item.status, progress: item.progress, failure: null, connectionId: null, documentationGiven: false, keysGiven: false });
    }
    const deadline = t0 + HOURS * 3_600_000;
    while (Date.now() < deadline) {
      spent = (await spentUsd(DATABASE, silo.organisationId, started)).usd;
      batch = await silo.must('read the list', 'GET', `/v1/connect/batches/${batch.id}`);
      const items = batch.items as Json[];
      if (spent >= CEILING_USD && !stoppedAtCeiling) {
        stoppedAtCeiling = true;
        console.log(`  the ceiling of $${CEILING_USD} is reached ($${spent.toFixed(2)}): the systems not yet connected are taken off the list`);
        for (const item of items.filter((i) => !['connected', 'failed', 'removed'].includes(i.status))) {
          await silo.call('POST', `/v1/connect/batches/${batch.id}/items/${item.id}/changes`, { change: 'remove' });
        }
        continue;
      }
      const toTest: string[] = [];
      for (const item of items) {
        const o = outcomes.get(item.id)!;
        if (o.status !== item.status) console.log(`  ${new Date().toISOString().slice(11, 19)} ${o.name}: ${item.status}${item.progress ? ` (${item.progress})` : ''}${item.failure ? `: ${item.failure.message}` : ''}`);
        Object.assign(o, { status: item.status, progress: item.progress, failure: item.failure === null ? null : `${item.failure.code}: ${item.failure.message}`, connectionId: item.connectionId });
        const s = byName.get(item.asked)!;
        // Nothing of Silo's own to go on (a fictional name): the system's documentation page, as a person points to it.
        // (Silo names this as its own failure to identify the system, with the same way on: give the documentation's address.)
        const unidentified = item.status === 'failed' && item.connectionId === null;
        if ((item.status === 'documentation' || item.status === 'choosing' || unidentified) && !o.documentationGiven) {
          const r = await silo.call('POST', `/v1/connect/batches/${batch.id}/items/${item.id}/changes`, { change: 'documentation', url: `http://127.0.0.1:${DOCS_PORT}/docs/${s.key}/` });
          o.documentationGiven = true;
          if (r.status >= 300) console.log(`  ${o.name}: the documentation was refused: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
        }
        // Waiting on keys: the system's token, as a person pastes it; then tested.
        if (item.status === 'waiting' && item.connectionId !== null && !o.keysGiven) {
          const r = await silo.call('POST', `/v1/connect/connections/${item.connectionId}/secrets`, { values: { token: tokenOf(s.key) } });
          o.keysGiven = true;
          if (r.status >= 300) console.log(`  ${o.name}: the token was refused: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
          else toTest.push(item.id);
        }
      }
      if (toTest.length > 0) await silo.call('POST', `/v1/connect/batches/${batch.id}/tests`, { itemIds: toTest });
      const settled = items.every((i) => {
        const o = outcomes.get(i.id)!;
        return i.status === 'connected' || i.status === 'removed' || i.status === 'review' || (i.status === 'failed' && (o.documentationGiven || i.connectionId !== null));
      });
      if (settled && !batch.working && Date.now() - t0 > 2 * POLL_MS) break;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    spent = (await spentUsd(DATABASE, silo.organisationId, started)).usd;
    const tokens = await callerTokens(DATABASE, silo.organisationId, started, 'connector-builder');
    const list = [...outcomes.values()];
    const connected = list.filter((o) => o.status === 'connected').length;
    const report = {
      organisation: account.organisation.slug, at: new Date().toISOString(), minutes: Math.round((Date.now() - t0) / 60_000),
      ceilingUsd: CEILING_USD, spentUsd: Number(spent.toFixed(2)), stoppedAtCeiling, connected, of: list.length,
      perConnectedUsd: connected === 0 ? null : Number((spent / connected).toFixed(2)),
      builder: { ...tokens, cachedShareOfInput: tokens.input === 0 ? null : Number((tokens.cacheRead / tokens.input).toFixed(3)) },
      systems: list,
    };
    mkdirSync(OUT, { recursive: true });
    const stem = path.join(OUT, `${report.at.slice(0, 16).replace(/[T:]/g, '-')}-written-connectors`);
    writeFileSync(`${stem}.json`, JSON.stringify(report, null, 2));
    writeFileSync(`${stem}.md`, [
      `# Connectors Silo writes itself, step 1 (ENG-653, D-57)`, '',
      `${report.organisation}, ${report.at}. Ten systems of the Corvanne group (synthetic) through Connect several; ceiling $${CEILING_USD}.`, '',
      `- Connected: **${connected} of ${list.length}** in ${report.minutes} minutes${stoppedAtCeiling ? ' (stopped at the ceiling)' : ''}.`,
      `- Spent: **$${report.spentUsd}** at list prices, erring high${report.perConnectedUsd === null ? '' : `; $${report.perConnectedUsd} per system connected`}.`,
      `- The builder: ${tokens.calls} calls, ${tokens.input.toLocaleString('en-GB')} input tokens (${tokens.cacheRead.toLocaleString('en-GB')} read from the cache, ${tokens.cacheWrite.toLocaleString('en-GB')} written to it), ${tokens.output.toLocaleString('en-GB')} output.`,
      '', '| System | Where it got to | Why |', '| --- | --- | --- |',
      ...list.map((o) => `| ${o.name} | ${o.status} | ${(o.failure ?? o.progress ?? '').replace(/\|/g, '/')} |`), '',
    ].join('\n'));
    console.log(`\n${connected} of ${list.length} connected; $${report.spentUsd} spent; builder cache reads ${tokens.cacheRead} of ${tokens.input} input tokens. Report: ${stem}.md`);
  } finally {
    records.close();
    docs.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
