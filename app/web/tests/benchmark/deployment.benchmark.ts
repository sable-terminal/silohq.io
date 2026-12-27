// The deployment test (C.H.A.O.S stage 11, ENG-647; CH-107 and CH-108): connect and verify 100 different systems and
// produce a useful initial map within five hours, with credentials and source access prepared in advance. Against a
// running Silo (`npm run try`, default http://localhost:4100), in a benchmark organisation of its own:
//
//   1. Serves Corvanne Group's 100 synthetic systems (deploymentCompany.benchmark.ts) on this machine, each table a
//      thousand records a page (from 19 December; before, whole tables in one answer).
//   2. Connects each as a person with prepared credentials does: its address and token, one step; Silo does the rest
//      (probe, conformance tests, confirm, activate, types). Each system is timed, and a failing step is named.
//   3. Waits for the map's background tests to settle (nothing changes for five minutes), or for the five hours to end.
//   4. Reports against CH-108's definitions, which are fixed before the test (docs/siloChaos.doc.md, stage 11; Proposed
//      until Tommy confirms them): failed systems, human work, time reading and time mapping, links not yet validated,
//      and where every join a person would draw and every planted trap stands.
//
// It spends no AI tokens: Silo's setup questions (a model suggests names) are not asked, and the connectors are given,
// not written by Silo (D428 writes them with a model: a paid run, asked for first).
//
//   node tests/benchmark/deployment.benchmark.ts [--org bench-56] [--systems 100] [--scale 1] [--hours 5] [--origin http://localhost:4100] [--no-answers]
//     [--estate realistic] (ENG-790: Selworth Process Engineering, estateCompany.benchmark.ts, in place of the group)
//     [--estate held-out] (ENG-793: Penhallow Water, heldOutEstate.benchmark.ts, scored once against the frozen rules)
//     [--estate third] (ENG-794, ENG-795: Calderline Buses, thirdEstate.benchmark.ts, scored once)
//     [--estate chinook|northwind|sakila] (ENG-801: a public sample database, publicDatabase.benchmark.ts, its foreign keys the answer)
//     [--asks 5] (ENG-800: first only the few questions Silo asks first, Silo learning from them, scored before the rest)
//     [--asks-after 50] (ENG-800: those questions answered once 50 systems are connected; the rest connected after)
//
// Stage 12 (ENG-649): after the map settles, Silo's questions about links are answered as a person who knows the group
// would (from the generator's truth), and the map is scored again: questions, names answered and links decided are
// reported beside what Silo proved on its own. --no-answers leaves them.
//
// Results go to tests/tryData.local/benchmark/ as JSON and Markdown.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deploymentCompany, placeKey, type Deployment, type DeploymentSystem } from './deploymentCompany.benchmark.ts';
import { estateCompany } from './estateCompany.benchmark.ts';
import { heldOutEstate } from './heldOutEstate.benchmark.ts';
import { thirdEstate } from './thirdEstate.benchmark.ts';
import { PUBLIC_DATABASES, publicDatabase } from './publicDatabase.benchmark.ts';
import { ACCOUNTS, OUT, Silo, USED, type Account } from './run.benchmark.ts';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const PORT = Number(process.env['SILO_DEPLOYMENT_PORT'] ?? 21961);
const PREFIX = '/corvanne';
const tokenOf = (system: string): string => `deployment-${system}-token`;
const HOURS = Number(arg('hours') ?? 5);
/** The map has settled when nothing on it changes for this long. */
const QUIET_MS = 5 * 60_000;
const POLL_MS = 30_000;
const seconds = (ms: number) => Math.round(ms / 1000);

/**
 * ENG-793: the commit the run was made on, and whether the server's code is as frozen for the held-out test (git tag
 * chaos-rules-frozen-2026-12-27): no change in app/server/src since, committed or not. Null where git cannot say.
 */
export function frozenRules(): { commit: string; tag: string; asFrozen: boolean } | null {
  try {
    const at = path.dirname(fileURLToPath(import.meta.url));
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: at, encoding: 'utf8' }).trim();
    // The latest freeze (ENG-794: a second, for the third held-out estate).
    const tag = execFileSync('git', ['tag', '--list', 'chaos-rules-frozen-*', '--sort=-refname'], { cwd: at, encoding: 'utf8' }).trim().split('\n')[0]!;
    const changed = execFileSync('git', ['diff', '--name-only', tag, '--', '../../../server/src'], { cwd: at, encoding: 'utf8' }).trim();
    return { commit, tag, asFrozen: changed === '' };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------------ the systems

/** What the systems were asked for: requests, and rows sent (stage 14 reports source requests). */
export const served = { requests: 0, rows: 0, bytes: 0, refusedOffline: 0, failedPart: 0 };
/** Systems answering 503 for now: a fault stage 17's tasks plant (ENG-654). */
export const offline = new Set<string>();
/**
 * Systems whose pages fail from this offset on (ENG-654, a partial read): the first pages arrive, then the source errors
 * part way through, as one failing mid-read does.
 */
export const failingFrom = new Map<string, number>();

/** Each table's records, served a page at a time as a real API serves them (ENG-657): Silo asks for what it needs. */
const tables = new Map<string, readonly Record<string, unknown>[]>();
export const PAGE = 1_000;
/** What each table serves, made again after its records change (stage 14's incremental update). */
export function refresh(d: Deployment): void {
  for (const s of d.systems) for (const t of s.tables) tables.set(`${PREFIX}/${s.key}/${t.table}`, t.rows);
}

export function serve(d: Deployment): Promise<Server> {
  refresh(d);
  const systems = new Set(d.systems.map((s) => s.key));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const system = url.pathname.split('/').at(-2);
    const send = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body); };
    if (system === undefined || !systems.has(system)) return send(404, '{"error":"no such system"}');
    if (req.headers.authorization !== `Bearer ${tokenOf(system)}`) return send(401, '{"error":"unauthorised"}');
    if (offline.has(system)) { served.refusedOffline += 1; return send(503, '{"error":"unavailable"}'); }
    const rows = tables.get(url.pathname);
    if (rows === undefined) return send(404, '{"error":"no such table"}');
    // A page: offset and limit (at most PAGE), and the next page's offset while there is one.
    const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0);
    const limit = Math.min(PAGE, Math.max(1, Number(url.searchParams.get('limit') ?? PAGE) || PAGE));
    const failing = failingFrom.get(system);
    if (failing !== undefined && offset >= failing) { served.failedPart += 1; return send(500, '{"error":"internal error"}'); }
    const page = rows.slice(offset, offset + limit);
    const body = JSON.stringify({ records: page, next: offset + limit < rows.length ? offset + limit : null });
    served.requests += 1;
    served.rows += page.length;
    served.bytes += body.length;
    return send(200, body);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => resolve(server));
  });
}

/** The connector a system is connected with: its tables, fields and keys, as its database describes itself. */
function manifestOf(s: DeploymentSystem): Record<string, unknown> {
  return {
    schemaVersion: '1',
    identity: { name: s.name, provider: s.name, version: '1.0.0' },
    transport: { viaAgent: false, baseUrl: `http://127.0.0.1:${PORT}${PREFIX}/${s.key}` },
    protocol: { kind: 'rest' },
    params: [],
    auth: { strategy: 'bearer', fields: [{ name: 'token', kind: 'secret', label: 'API token', role: 'token' }] },
    objects: s.tables.map((t) => ({
      name: t.table.toLowerCase(),
      identifier: [t.key.toLowerCase()],
      fields: t.columns.map(([column, type]) => ({ name: column.toLowerCase(), type, path: column, nullable: false })),
      // Paged as a real API is (ENG-657): a thousand records a page, the next page's offset in each answer.
      source: {
        kind: 'rest', request: { method: 'GET', path: `/${t.table}`, query: { offset: '0', limit: String(PAGE) } }, records: { jsonata: 'records' },
        paging: { next: { cel: `response.body.next != null ? {"query": {"offset": string(response.body.next), "limit": "${PAGE}"}} : stop()` }, maxPages: 2_000 },
      },
      relationships: [],
    })),
  };
}

// ------------------------------------------------------------------------------------------------------ connecting

export interface Connected {
  system: string; name: string; connectionId: string | null;
  /** CH-108 (Proposed definition): every one of Silo's steps succeeded with only the address and token given. */
  verified: boolean; failedAt: string | null; why: string | null;
  tests: string; leftForReview: number;
  /** It got through Silo's connection steps to active (so its types can be judged apart: definition 1). */
  activated: boolean;
  /** Silo's connection steps: connector, connection, probe, conformance tests, confirm, activate. */
  connectSeconds: number;
  /** Making its types: reading its values for profiles and fingerprints, and finding candidate links to what is already connected. */
  readSeconds: number;
  tables: number; typed: number;
}

export async function owningScope(silo: Silo): Promise<string> {
  const scopes = await silo.must('scopes', 'GET', '/v1/session/permitted-scopes?permission=connection.create');
  const list: Json[] = Array.isArray(scopes) ? scopes : scopes.scopes ?? scopes.items ?? [];
  let scope = list.find((s: Json) => s.parentId === null || s.parentScopeId === null) ?? list[0];
  if (scope === undefined) {
    const types = await silo.must('scope types', 'GET', '/v1/admin/scope-types');
    const typeId = types.scopeTypes?.[0]?.id ?? (await silo.must('scope type', 'POST', '/v1/admin/scope-types', { name: 'Team' })).id;
    scope = await silo.must('scope', 'POST', '/v1/admin/scopes', { name: 'Operations', scopeTypeId: typeId });
  }
  return scope.id ?? scope.scopeId;
}

export async function connectOne(silo: Silo, s: DeploymentSystem, scopeId: string, options: { types?: boolean } = {}): Promise<Connected> {
  const out: Connected = { system: s.key, name: s.name, connectionId: null, verified: false, failedAt: null, why: null, tests: 'not run', leftForReview: 0, activated: false, connectSeconds: 0, readSeconds: 0, tables: s.tables.length, typed: 0 };
  let step = 'connector';
  const began = Date.now();
  try {
    const connector = await silo.must(step, 'POST', '/v1/connect/connectors', { slug: `corvanne-${s.key}`, name: s.name, provider: s.name, sourceRoute: 'visual' });
    step = 'connector version';
    await silo.must(step, 'POST', `/v1/connect/connectors/${connector.id}/versions`, { document: manifestOf(s) });
    step = 'connection';
    let c = await silo.must(step, 'POST', '/v1/connect/connections', { connectorId: connector.id, name: s.name, owningScopeId: scopeId });
    out.connectionId = c.id;
    step = 'credentials';
    await silo.must(step, 'POST', `/v1/connect/connections/${c.id}/secrets`, { values: { token: tokenOf(s.key) } });
    step = 'probe';
    c = await silo.must(step, 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'probe', version: c.version });
    step = 'conformance tests';
    const run = await silo.must(step, 'POST', '/v1/connect/conformance-runs', { connectionId: c.id, classes: ['read', 'pagination', 'filter_pushdown', 'error'], trigger: 'manual' });
    let done: Json;
    for (let i = 0; i < 300; i++) {
      done = (await silo.call('GET', `/v1/connect/conformance-runs/${run.id}`)).body;
      if (done?.completedAt) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const failed = (done?.tests ?? []).filter((t: Json) => t.outcome === 'failed').map((t: Json) => t.name ?? t.testId ?? t.class);
    out.tests = done?.completedAt === undefined || done?.completedAt === null ? 'did not finish' : failed.length === 0 ? 'passed' : `failed: ${failed.join(', ')}`;
    if (out.tests !== 'passed') { out.failedAt = step; out.why = out.tests; }
    step = 'confirm';
    c = await silo.must(step, 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'confirm', version: c.version });
    step = 'activate';
    c = await silo.must(step, 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'activate', version: c.version });
    out.activated = true;
    out.connectSeconds = seconds(Date.now() - began);
    // A walk that makes the types itself, as a person would from the connection's page (ENG-657), stops here.
    if (options.types === false) {
      out.verified = out.failedAt === null;
      return out;
    }
    step = 'types';
    const reading = Date.now();
    const derived = await silo.call('POST', '/v1/ontology/automatic-derivations', { connectionId: c.id }, 1_800_000);
    out.readSeconds = seconds(Date.now() - reading);
    if (derived.status >= 300) throw new Error(`${derived.status} ${JSON.stringify(derived.body).slice(0, 300)}`);
    out.leftForReview = derived.body?.followUpProposalId || derived.body?.outcome === 'awaiting_review' ? 1 : 0;
    out.verified = out.failedAt === null;
  } catch (e) {
    if (out.connectSeconds === 0) out.connectSeconds = seconds(Date.now() - began);
    out.failedAt ??= step;
    out.why ??= (e as Error).message.slice(0, 400);
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------ the map

export async function patternsOf(silo: Silo, connectionIds: string[]): Promise<Json[]> {
  const byId = new Map<string, Json>();
  for (const id of connectionIds) {
    const r = await silo.call('GET', `/v1/ontology/relationships?connectionId=${id}&limit=500`);
    if (r.status < 300) for (const p of r.body.patterns as Json[]) byId.set(p.id, p);
  }
  return [...byId.values()];
}

const pendingOf = (patterns: Json[]) => patterns.filter((p) => (p.state === 'discovered' || p.state === 'inferred') && !p.stale && p.origin !== 'declared_key');

export interface Settled { patterns: Json[]; settled: boolean; mappingSeconds: number }

/** Waits until nothing on the map changes for five minutes, or the deadline. */
export async function settle(silo: Silo, connectionIds: string[], deadline: number): Promise<Settled> {
  const began = Date.now();
  let patterns: Json[] = [];
  let last = '';
  let changedAt = Date.now();
  for (;;) {
    patterns = await patternsOf(silo, connectionIds);
    // ENG-788, ENG-790: Silo's own readings (how a link's records behave, then its AI) follow the tests: a link whose
    // meaning waits on them is not settled yet. Names waiting with no reading are counted from Silo's questions.
    const { questions = [] } = await silo.must('questions about links', 'GET', '/v1/ontology/relationship-questions');
    const unread = (questions as Json[]).reduce((n, q) => n + (q.names as Json[]).filter((x) => x.ai === undefined).length, 0);
    const signature = `${patterns.map((p) => `${p.id}:${p.state}:${p.stale}:${p.meaning?.authority ?? ''}`).sort().join(',')}|${unread}`;
    if (signature !== last) {
      last = signature;
      changedAt = Date.now();
      const by = (s: string) => patterns.filter((p) => p.state === s).length;
      console.log(`  ${new Date().toISOString().slice(11, 19)} the map: ${patterns.length} links; ${by('validated')} validated, ${by('confirmed')} confirmed, ${by('rejected')} rejected, ${pendingOf(patterns).length} not yet tested, ${unread} names not yet read`);
    }
    if (pendingOf(patterns).length === 0 && unread === 0) return { patterns, settled: true, mappingSeconds: seconds(Date.now() - began) };
    if (Date.now() - changedAt >= QUIET_MS) return { patterns, settled: true, mappingSeconds: seconds(changedAt - began) };
    if (Date.now() >= deadline) return { patterns, settled: false, mappingSeconds: seconds(Date.now() - began) };
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

export interface MapScore {
  links: number;
  /** Every join a person would draw, and where it stands. */
  /** byAi (ENG-788): of those proven, how many on Silo's AI's reading of a field named for a role; byBehaviour (ENG-790), on how its records behave. */
  joins: { total: number; proven: number; byAi?: number; byBehaviour?: number; byCopies?: number; waitingForAPerson: number; candidates: number; rejected: number; missed: number; byNaming: Record<string, { total: number; proven: number; missed: number }> };
  /** The joins not found, each with the share of its field's distinct values that name no record. */
  missedList: { join: string; named: string; unmatched: string }[];
  wrong: { usedAsFact: number; waitingForAPerson: number; candidates: number; rejected: number; usedAsFactList: string[] };
  /** Links between two fields that hold the same master's key (two systems' part numbers): they join the right records, not wrong. */
  sameKey: { usedAsFact: number; other: number };
  traps: { trap: string; state: string }[];
  /** CH-108: links not yet validated. */
  notYetValidated: { link: string; truth: 'true' | 'same key' | 'wrong'; state: string }[];
  /** Systems that hold a true link to another and have no link on the map for any of them (definition 3). */
  unplaced: string[];
}

export function score(d: Deployment, connected: Connected[], patterns: Json[]): MapScore {
  const systemOf = new Map(connected.filter((c) => c.connectionId !== null).map((c) => [c.connectionId!, c.system]));
  const place = (e: Json) => `${systemOf.get(e.connectionId) ?? '?'}.${String(e.object).toLowerCase()}.${String(e.field).toLowerCase()}`;
  const link = (p: Json) => `${place(p.holder)}|${place(p.target)}`;
  const truth = new Set(d.joins.flatMap((j) => [`${placeKey(j.from)}|${placeKey(j.to)}`, `${placeKey(j.to)}|${placeKey(j.from)}`]));
  const found = patterns.filter((p) => p.origin !== 'declared_key' && p.origin !== 'person_declared');
  const isTrue = (p: Json) => truth.has(link(p));
  const isSameKey = (p: Json) => {
    if (isTrue(p)) return false;
    const a = d.familyOf.get(place(p.holder));
    return a !== undefined && !a.startsWith('trap:') && a === d.familyOf.get(place(p.target));
  };
  const isWrong = (p: Json) => !isTrue(p) && !isSameKey(p);
  // Stage 6: a validated link is fact only once its meaning is established.
  const meant = (p: Json) => p.state === 'confirmed' || p.meaning === undefined || p.meaning.established !== false;
  const usedAsFact = (p: Json) => (p.state === 'validated' || p.state === 'confirmed') && !p.stale && meant(p);
  const waiting = (p: Json) => p.state === 'validated' && !p.stale && !meant(p);
  const candidate = (p: Json) => p.state === 'discovered' || p.state === 'inferred' || ((p.state === 'validated' || p.state === 'confirmed') && p.stale);
  const stateOf = (p: Json | undefined) => p === undefined ? 'not found'
    : usedAsFact(p) ? 'used as fact' : waiting(p) ? 'validated, waiting for a person\'s word on its meaning' : candidate(p) ? `a candidate (${p.state}${p.stale ? ', stale' : ''})` : p.state;
  const forJoin = (from: string, to: string) => found.find((p) => link(p) === `${from}|${to}` || link(p) === `${to}|${from}`);

  const joins: MapScore['joins'] = { total: d.joins.length, proven: 0, waitingForAPerson: 0, candidates: 0, rejected: 0, missed: 0, byNaming: {} };
  const placed = new Set<string>();
  const missedList: MapScore['missedList'] = [];
  const valuesOf = (at: Deployment['joins'][number]['from']) => {
    const t = d.systems.find((x) => x.key === at[0])!.tables.find((x) => x.table.toLowerCase() === at[1])!;
    const column = t.columns.find(([c]) => c.toLowerCase() === at[2])![0];
    return new Set(t.rows.map((r) => r[column]));
  };
  for (const j of d.joins) {
    const p = forJoin(placeKey(j.from), placeKey(j.to));
    const n = (joins.byNaming[j.named] ??= { total: 0, proven: 0, missed: 0 });
    n.total += 1;
    if (p === undefined) {
      joins.missed += 1;
      n.missed += 1;
      const held = valuesOf(j.from);
      const keys = valuesOf(j.to);
      const none = [...held].filter((v) => !keys.has(v)).length;
      missedList.push({ join: `${placeKey(j.from)} → ${placeKey(j.to)}`, named: j.named, unmatched: `${none} of ${held.size} distinct values` });
      continue;
    }
    if (p.state !== 'rejected') { placed.add(j.from[0]); placed.add(j.to[0]); }
    if (usedAsFact(p)) { joins.proven += 1; n.proven += 1; if (p.state !== 'confirmed' && p.meaning?.authority === 'ai') joins.byAi = (joins.byAi ?? 0) + 1; if (p.state !== 'confirmed' && p.meaning?.authority === 'behaviour') joins.byBehaviour = (joins.byBehaviour ?? 0) + 1; if (p.state !== 'confirmed' && p.meaning?.authority === 'behaviour' && / was the .+ of the .+ its .+ names$/.test(p.meaning?.reasons ?? '')) joins.byCopies = (joins.byCopies ?? 0) + 1; } else if (waiting(p)) joins.waitingForAPerson += 1; else if (candidate(p)) joins.candidates += 1; else joins.rejected += 1;
  }
  const wrong = found.filter(isWrong);
  const holdsTrue = new Set(d.joins.flatMap((j) => [j.from[0], j.to[0]]));
  return {
    links: patterns.length,
    joins,
    missedList,
    wrong: {
      usedAsFact: wrong.filter(usedAsFact).length, waitingForAPerson: wrong.filter(waiting).length, candidates: wrong.filter(candidate).length,
      rejected: wrong.filter((p) => p.state === 'rejected').length,
      usedAsFactList: wrong.filter(usedAsFact).map((p) => `${place(p.holder)} → ${place(p.target)}${p.meaning?.authority === 'ai' ? ' (read by Silo\'s AI)' : p.meaning?.authority === 'behaviour' ? ' (from how its records behave)' : ''}`),
    },
    sameKey: { usedAsFact: found.filter((p) => isSameKey(p) && usedAsFact(p)).length, other: found.filter((p) => isSameKey(p) && !usedAsFact(p)).length },
    traps: d.traps.map((t) => ({ trap: t.trap, state: stateOf(forJoin(placeKey(t.from), placeKey(t.to))) })),
    notYetValidated: found.filter(candidate).map((p) => ({ link: `${place(p.holder)} → ${place(p.target)}`, truth: isTrue(p) ? 'true' as const : isSameKey(p) ? 'same key' as const : 'wrong' as const, state: stateOf(p) })),
    unplaced: [...holdsTrue].filter((s) => systemOf.size > 0 && [...systemOf.values()].includes(s) && !placed.has(s)).sort(),
  };
}

/**
 * ENG-801: why each join a person would draw is not yet proven, and why each wrong link stands where it does, as Silo
 * left them before anyone answered: the link's state, the authority its meaning rests on, its AI's reading, what its
 * records showed and whether anything could check it. For finding the evidence Silo still lacks, never for scoring.
 */
export async function diagnose(silo: Silo, d: Deployment, connected: Connected[], patterns: Json[]): Promise<Json[]> {
  const systemOf = new Map(connected.filter((c) => c.connectionId !== null).map((c) => [c.connectionId!, c.system]));
  const place = (e: Json) => `${systemOf.get(e.connectionId) ?? '?'}.${String(e.object).toLowerCase()}.${String(e.field).toLowerCase()}`;
  const truth = new Set(d.joins.flatMap((j) => [`${placeKey(j.from)}|${placeKey(j.to)}`, `${placeKey(j.to)}|${placeKey(j.from)}`]));
  const trapOf = new Map(d.traps.map((t) => [`${placeKey(t.from)}|${placeKey(t.to)}`, t.trap]));
  const { questions = [], read = [] } = await silo.must('questions about links', 'GET', '/v1/ontology/relationship-questions');
  const named = new Map<string, Json>();
  for (const q of [...(questions as Json[]), ...(read as Json[])]) {
    for (const n of q.names as Json[]) for (const l of n.links as Json[]) named.set(l.patternId, { name: n.name, ai: n.ai, behaviour: n.behaviour, basis: n.basis, checked: n.checked, ask: n.ask });
  }
  const meant = (p: Json) => p.state === 'confirmed' || p.meaning === undefined || p.meaning.established !== false;
  const usedAsFact = (p: Json) => (p.state === 'validated' || p.state === 'confirmed') && !p.stale && meant(p);
  const out: Json[] = [];
  for (const p of patterns.filter((x) => x.origin !== 'declared_key' && x.origin !== 'person_declared')) {
    const key = `${place(p.holder)}|${place(p.target)}`;
    const isTrue = truth.has(key) || truth.has(`${place(p.target)}|${place(p.holder)}`);
    const sameKey = !isTrue && (() => { const a = d.familyOf.get(place(p.holder)); return a !== undefined && !a.startsWith('trap:') && a === d.familyOf.get(place(p.target)); })();
    // Proven true joins are listed only where Silo settled them itself on its records or its AI's reading, with why.
    if (sameKey || (isTrue && usedAsFact(p) && !['behaviour', 'ai', 'learned'].includes(p.meaning?.authority))) continue;
    const n = named.get(p.id);
    out.push({
      link: `${place(p.holder)} → ${place(p.target)}`, truth: isTrue ? 'true' : 'wrong', trap: trapOf.get(key) ?? null,
      state: p.state, stale: p.stale, used: usedAsFact(p), authority: p.meaning?.authority ?? null, says: p.meaning?.says ?? null,
      tested: p.tested, matched: p.matched, confidence: p.confidence, origin: p.origin, transform: p.keyTransform === null ? null : p.keyTransform?.kind ?? 'yes',
      asOf: p.asOf !== null, statement: p.statement,
      ai: n?.ai === undefined ? null : `${n.ai.names ? 'names' : 'does not name'}${n.ai.sure ? ', sure' : ', unsure'}`,
      behaviour: n?.behaviour ?? (p.meaning?.authority === 'behaviour' ? { verdict: 'supports', words: p.meaning.reasons ?? '' } : null), basis: n?.basis ?? null, checked: n?.checked ?? null,
    });
  }
  return out.sort((a, b) => (a.truth !== b.truth ? (a.truth === 'true' ? -1 : 1) : a.used !== b.used ? (a.used ? 1 : -1) : a.link.localeCompare(b.link)));
}

/** Per connection, how many of its tables became types. */
export async function typesOf(silo: Silo, connected: Connected[]): Promise<void> {
  const m = await silo.must('ontology', 'GET', '/v1/ontology');
  for (const c of connected) {
    if (c.connectionId === null) continue;
    const objects = new Set<string>();
    for (const t of m.objectTypes as Json[]) for (const o of t.contributingObjects ?? []) if (o.connectionId === c.connectionId) objects.add(o.sourceObject);
    c.typed = objects.size;
    if (c.verified && c.typed < c.tables) { c.verified = false; c.failedAt = 'types'; c.why = `${c.typed} of ${c.tables} tables made types`; }
  }
}

// -------------------------------------------------------------------------------------- a person's answers (stage 12)

export interface Answered {
  /** Silo's questions about links: one for each kind of record whose keys fields hold under names that do not say so. */
  questions: number;
  /** The names answered in them: one answer each, deciding every field under that name. */
  names: number;
  yes: number;
  no: number;
  /** Names whose fields were some true and some not: a person would decide them one by one; left unanswered here. */
  mixed: number;
  /** The links those answers decided. */
  links: number;
  /** ENG-788: names Silo's AI read and used, checked by the person: right (kept) or wrong (said so, and no longer used). */
  read?: { checked: number; right: number; wrong: number };
  seconds: number;
}

/**
 * Stage 12 (ENG-649): Silo's questions about links answered as a person who knows the group would: yes for a name whose
 * every field is a join a person would draw, no for one whose fields are none (a trap). The answers come from the
 * generator's truth, never from Silo; a name mixing both is left, and counted.
 */
export async function answerAsAPerson(silo: Silo, d: Deployment, connected: Connected[]): Promise<Answered> {
  const began = Date.now();
  const systemOf = new Map(connected.filter((c) => c.connectionId !== null).map((c) => [c.connectionId!, c.system]));
  const place = (e: Json) => `${systemOf.get(e.connectionId) ?? '?'}.${String(e.object).toLowerCase()}.${String(e.field).toLowerCase()}`;
  const truth = new Set(d.joins.flatMap((j) => [`${placeKey(j.from)}|${placeKey(j.to)}`, `${placeKey(j.to)}|${placeKey(j.from)}`]));
  const out: Answered = { questions: 0, names: 0, yes: 0, no: 0, mixed: 0, links: 0, seconds: 0 };
  const { questions, read = [] } = await silo.must('questions about links', 'GET', '/v1/ontology/relationship-questions');
  out.questions = questions.length;
  // ENG-788: what Silo's AI read and used is listed for a person to check; one who knows the group says Right or Wrong.
  if ((read as Json[]).length > 0) out.read = { checked: 0, right: 0, wrong: 0 };
  for (const q of read as Json[]) {
    for (const named of q.names as Json[]) {
      const real = (named.links as Json[]).map((l) => truth.has(`${place(l.holder)}|${place(q.target)}`));
      if (real.some((x) => x) && real.some((x) => !x)) { out.mixed += 1; continue; }
      const right = real.every((x) => x);
      const r = await silo.must('a check of an AI reading', 'POST', '/v1/ontology/relationship-questions/answers', {
        target: q.target, name: named.name, answer: right ? 'yes' : 'no', patternIds: (named.links as Json[]).map((l) => l.patternId),
        ...(right && named.ai !== undefined ? { meaning: named.ai.role } : {}),
      });
      out.read!.checked += 1;
      if (right) out.read!.right += 1; else out.read!.wrong += 1;
      out.links += r.decided;
    }
  }
  for (const q of questions as Json[]) {
    for (const named of q.names as Json[]) {
      const real = (named.links as Json[]).map((l) => truth.has(`${place(l.holder)}|${place(q.target)}`));
      if (real.some((x) => x) && real.some((x) => !x)) { out.mixed += 1; continue; }
      const yes = real.every((x) => x);
      const r = await silo.must('an answer', 'POST', '/v1/ontology/relationship-questions/answers', {
        target: q.target, name: named.name, answer: yes ? 'yes' : 'no', patternIds: (named.links as Json[]).map((l) => l.patternId),
      });
      out.names += 1;
      if (yes) out.yes += 1; else out.no += 1;
      out.links += r.decided;
    }
  }
  out.seconds = seconds(Date.now() - began);
  return out;
}

/**
 * ENG-800: only the few questions Silo asks first (ranked by it, at most k), answered as a person who knows the group
 * would: Yes where every field listed is a true join, No where none is, and field by field (teaching nothing about the
 * name) where they are mixed. Silo learns from each and applies it to the rest; the map is scored after.
 */
export async function answerAskedFirst(silo: Silo, d: Deployment, connected: Connected[], k: number): Promise<{ asked: number; yes: number; no: number; some: number }> {
  const systemOf = new Map(connected.filter((c) => c.connectionId !== null).map((c) => [c.connectionId!, c.system]));
  const place = (e: Json) => `${systemOf.get(e.connectionId) ?? '?'}.${String(e.object).toLowerCase()}.${String(e.field).toLowerCase()}`;
  const truth = new Set(d.joins.flatMap((j) => [`${placeKey(j.from)}|${placeKey(j.to)}`, `${placeKey(j.to)}|${placeKey(j.from)}`]));
  const out = { asked: 0, yes: 0, no: 0, some: 0 };
  const { questions = [], read = [] } = await silo.must('questions about links', 'GET', '/v1/ontology/relationship-questions');
  const first = [...(questions as Json[]), ...(read as Json[])].flatMap((q) => (q.names as Json[]).map((n) => ({ q, n })))
    .filter((x) => x.n.ask !== undefined && x.n.ask <= k).sort((a, b) => a.n.ask - b.n.ask);
  for (const { q, n } of first) {
    const real = (n.links as Json[]).map((l) => truth.has(`${place(l.holder)}|${place(q.target)}`));
    out.asked += 1;
    if (real.every((x) => x) || real.every((x) => !x)) {
      const yes = real[0]!;
      await silo.must('an answer asked first', 'POST', '/v1/ontology/relationship-questions/answers', {
        target: q.target, name: n.name, answer: yes ? 'yes' : 'no', patternIds: (n.links as Json[]).map((l) => l.patternId),
        ...(yes && n.ai?.names === true ? { meaning: n.ai.role } : {}),
      });
      if (yes) out.yes += 1; else out.no += 1;
    } else {
      // Some of them: each field on its own, which teaches nothing about the name.
      for (const [i, l] of (n.links as Json[]).entries()) {
        await silo.must('an answer about one field', 'POST', '/v1/ontology/relationship-questions/answers', {
          target: q.target, name: n.name, answer: real[i] ? 'yes' : 'no', patternIds: [l.patternId], learn: false,
        });
      }
      out.some += 1;
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------ the report

export const clock = (s: number) => `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m ${String(s % 60).padStart(2, '0')}s`;

export function markdown(run: Json): string {
  const m: MapScore = run.map;
  const failed = (run.connected as Connected[]).filter((c) => !c.verified);
  const lines = [
    `# The deployment test: ${run.company}, ${run.systems} systems`,
    '',
    `${run.at} on ${run.origin}, organisation ${run.organisation}. C.H.A.O.S stage 11 (ENG-647), CH-107 and CH-108.`,
    '',
    `${run.company === 'Calderline Buses' ? `**The third held-out estate (ENG-794, ENG-795): ${run.systems} systems, scored once; not the CH-107 run.**`
      : run.company === 'Penhallow Water' ? `**The held-out estate (ENG-793): ${run.systems} systems, scored once against the frozen rules; not the CH-107 run.**`
      : String(run.company).includes('public sample database') ? `**A public sample database (ENG-801): ${run.systems} tables, each served as a system of its own, its own foreign keys the answer, which Silo never sees; nothing planted.**`
      : run.company !== 'Corvanne Group' ? `**The realistic estate (ENG-790): ${run.systems} systems with three years of history; not the CH-107 run.**` : run.systems === 100 ? `**Met CH-107: ${run.met ? 'yes' : 'no'}.**` : `**A smaller run of ${run.systems} systems: not the CH-107 run.**`} ${run.verified} of ${run.systems} connections verified; the map ${run.useful.useful ? 'is' : 'is not'} useful by the definitions below; ${clock(run.timing.totalSeconds)} from the first connection to a settled map${run.settled ? '' : ' (not settled: the five hours ended first)'}.`,
    '',
    ...(run.rules === undefined || run.rules === null ? [] : [`Run on commit ${run.rules.commit}; the server's code ${run.rules.asFrozen ? 'is as frozen' : 'has changed since the rules were frozen'} (${run.rules.tag ?? 'chaos-rules-frozen-2026-12-27'}).`, '']),
    '## Definitions (CH-108, fixed before the test; Proposed until Tommy confirms them)',
    '',
    '- **Verified connection**: with only the address and the prepared token given, Silo\'s own steps all succeed: the probe, the conformance tests (read, pagination, filter pushdown, errors), confirm and activate, and its types made.',
    '- **Useful initial map**: (1) every system that got through its connection steps has its types; (2) no wrong link is used as fact; (3) every system that holds a true link to another is on the map with at least one link for it. No bar for how many true links are proven is set.',
    '',
    `| Definition | Met |`, `|---|---|`,
    `| 1. Every system through its connection steps has its types | ${run.useful.typed ? 'yes' : 'no'} |`,
    `| 2. No wrong link used as fact | ${run.useful.noWrong ? 'yes' : `no: ${m.wrong.usedAsFact}`} |`,
    `| 3. Every system with a true link is on the map | ${run.useful.placed ? 'yes' : `no: ${m.unplaced.join(', ')}`} |`,
    '',
    '## Time',
    '',
    `| | Time |`, `|---|---|`,
    `| Silo's connection steps, all systems | ${clock(run.timing.connectSeconds)} |`,
    `| Making types (reading values for profiles and fingerprints; finding candidate links) | ${clock(run.timing.readSeconds)} |`,
    `| Connecting and reading, first system to last | ${clock(run.timing.connectingSeconds)} |`,
    `| Mapping: background tests after the last system, until the map settled | ${clock(run.timing.mappingSeconds)} |`,
    `| **From the first connection to a settled map** | **${clock(run.timing.totalSeconds)}** |`,
    '',
    'Silo reads each system where it is and copies no data, so no time is spent loading data; the nearest is reading values to make types.',
    '',
    '## Human work',
    '',
    `- ${run.steps} steps: an address and a token for each system (${run.systems}), and ${run.leftForReview} things Silo left for a person to review.`,
    ...(run.answered === undefined
      ? [`- Still to come: ${m.joins.waitingForAPerson + m.wrong.waitingForAPerson} links whose values hold, waiting for a person's word on what they mean (a link named for a role, stage 6).`]
      : [`- Then Silo's questions about links (stage 12), answered as a person who knows the group would, from the generator's truth: ${run.answered.questions} questions (one for each kind of record), ${run.answered.names} names answered in them (${run.answered.yes} yes, ${run.answered.no} no), deciding ${run.answered.links} links${run.answered.mixed > 0 ? `; ${run.answered.mixed} names mixed true and false fields and were left` : ''}.`,
        ...(run.answered.read === undefined ? [] : [`- The names Silo's AI read and used (ENG-788), checked by the same person: ${run.answered.read.checked}, ${run.answered.read.right} right and ${run.answered.read.wrong} said to be wrong with one press, after which their links are no longer used.`])]),
    '- Silo\'s setup questions were not asked in this run: a model suggests their names, so asking them is paid. A person would answer them after connecting.',
    '',
    `## Failed systems (${failed.length})`,
    '',
    ...(failed.length === 0 ? ['None.'] : ['| System | Step | Why |', '|---|---|---|', ...failed.map((c) => `| ${c.name} | ${c.failedAt} | ${(c.why ?? '').replace(/\|/g, '/').slice(0, 200)} |`)]),
    '',
    '## The map',
    '',
    `${m.links} links on the map. Of the ${m.joins.total} joins a person would draw: ${m.joins.proven} proven (used as fact), ${m.joins.waitingForAPerson} validated and waiting for a person's word on their meaning, ${m.joins.candidates} candidates not yet validated, ${m.joins.rejected} rejected, ${m.joins.missed} not found.`,
    '',
    '| Named | Joins | Proven | Not found |', '|---|---|---|---|',
    ...Object.entries(m.joins.byNaming).map(([k, v]) => `| ${k} | ${v.total} | ${v.proven} | ${v.missed} |`),
    '',
    ...(m.missedList.length === 0 ? [] : ['Not found:', '', '| Join | Named | Values naming no record |', '|---|---|---|', ...m.missedList.map((x) => `| ${x.join} | ${x.named} | ${x.unmatched} |`), '']),
    `Wrong links: ${m.wrong.usedAsFact} used as fact${m.wrong.usedAsFactList.length ? ` (${m.wrong.usedAsFactList.join('; ')})` : ''}, ${m.wrong.waitingForAPerson} waiting for a person's word, ${m.wrong.candidates} candidates, ${m.wrong.rejected} rejected. Links between two fields holding the same master's key: ${m.sameKey.usedAsFact} used as fact, ${m.sameKey.other} not.`,
    '',
    ...(m.traps.length === 0 ? [] : ['| Planted trap | Where it stands |', '|---|---|', ...m.traps.map((t) => `| ${t.trap} | ${t.state} |`), '']),
    // ENG-801: why each join not yet proven waits, and where each wrong link stands, as Silo left them before any answer.
    ...(run.why === undefined || run.why.length === 0 ? [] : [
      '## Why the rest wait, what Silo settled on its own records, and the wrong links (ENG-801)',
      '',
      '| Link | Truth | Where it stands | Named | Silo\'s AI read | Its records showed |', '|---|---|---|---|---|---|',
      ...(run.why as Json[]).map((w) => `| ${w.link} | ${w.truth}${w.trap ? ` (${w.trap})` : ''} | ${w.used ? 'used as fact' : w.state === 'validated' ? 'waiting for a person' : w.state} | ${w.says === 'role' ? 'for a role' : w.says === 'target' ? 'for what it refers to' : w.says ?? ''} | ${w.ai ?? 'nothing'} | ${w.behaviour === null ? 'nothing to test' : `${w.behaviour.verdict}: ${String(w.behaviour.words).replace(/\|/g, '/').slice(0, 160)}`} |`),
      '',
    ]),
    `## Links not yet validated (${m.notYetValidated.length})`,
    '',
    ...(m.notYetValidated.length === 0 ? ['None.'] : ['| Link | Truth | State |', '|---|---|---|', ...m.notYetValidated.map((x) => `| ${x.link} | ${x.truth} | ${x.state} |`)]),
    '',
    ...(run.afterAnswers === undefined ? [] : (() => {
      const a: MapScore = run.afterAnswers;
      return [
        '## After a person\'s answers',
        '',
        `Of the ${a.joins.total} joins: ${a.joins.proven} used as fact, ${a.joins.waitingForAPerson} still waiting for a person's word, ${a.joins.candidates} candidates, ${a.joins.rejected} rejected, ${a.joins.missed} not found. Wrong links used as fact: ${a.wrong.usedAsFact}.`,
        '',
        ...(a.traps.length === 0 ? [] : ['| Planted trap | Where it stands |', '|---|---|', ...a.traps.map((t) => `| ${t.trap} | ${t.state} |`), '']),
      ];
    })()),
    '## Autonomy',
    '',
    `- Discovered: ${m.joins.total - m.joins.missed} of ${m.joins.total} joins (${((100 * (m.joins.total - m.joins.missed)) / m.joins.total).toFixed(1)}%).`,
    `- Proven by Silo on its own, with no person's word: ${m.joins.proven} of ${m.joins.total} (${((100 * m.joins.proven) / m.joins.total).toFixed(1)}%)${(m.joins.byBehaviour ?? 0) > 0 ? `, ${m.joins.byBehaviour} of them on how their records behave (ENG-790${(m.joins.byCopies ?? 0) > 0 ? `; ${m.joins.byCopies} on the details they copy, ENG-801` : ''})` : ''}${(m.joins.byAi ?? 0) > 0 ? `, ${m.joins.byAi} on Silo's AI's reading of the field's name (ENG-788)` : ''}.`,
    ...(run.stagedAsk === undefined ? [] : [`- The ${run.stagedAsk.asked} questions Silo asked first were answered after ${run.asksAfter} of ${run.systems} systems were connected (ENG-800: ${run.stagedAsk.yes} yes, ${run.stagedAsk.no} no, ${run.stagedAsk.some} some of them); the figures above include what Silo learned from them, applied to the systems connected after.`]),
    ...(run.afterAsks === undefined ? [] : [`- After only the ${run.askedFirst.asked} questions Silo asked first (ENG-800: ${run.askedFirst.yes} yes, ${run.askedFirst.no} no, ${run.askedFirst.some} some of them), Silo learning from each: ${run.afterAsks.joins.proven} of ${m.joins.total} used as fact (${((100 * run.afterAsks.joins.proven) / m.joins.total).toFixed(1)}%), ${run.afterAsks.wrong.usedAsFact} wrong links used as fact${run.afterAsks.wrong.usedAsFactList.length === 0 ? '' : ` (${run.afterAsks.wrong.usedAsFactList.join('; ')})`}.`]),
    ...(run.afterAnswers === undefined ? [] : [`- Used as fact after ${run.answered.names} answers in ${run.answered.questions} questions: ${run.afterAnswers.joins.proven} of ${m.joins.total} (${((100 * run.afterAnswers.joins.proven) / m.joins.total).toFixed(1)}%).`]),
    '',
    '## What this run is not',
    '',
    String(run.company).includes('public sample database')
      ? '- The tables are a public sample database\'s, served as REST services on the same machine as Silo, and Silo is the local test Silo, not a cell. The database is well known, so a model may have read its schema: Silo\'s AI\'s readings on it are not independent.'
      : `- The systems are synthetic REST services on the same machine as Silo, and Silo is the local test Silo, not a cell.`,
    '- The connectors were given; a real deployment has Silo write or choose them (D428), which uses a model.',
    '- A synthetic benchmark measures the engine on data built to test it, not production capability: real estates differ in size, naming and data quality.',
    '',
  ];
  return lines.join('\n');
}

// ------------------------------------------------------------------------------------------------------ the run

async function main(): Promise<void> {
  // ENG-790: --estate realistic connects Selworth Process Engineering's 21 systems, with their history, in place of the group.
  // ENG-793: --estate held-out connects Penhallow Water (heldOutEstate.benchmark.ts), scored once against the frozen rules.
  // ENG-801: --estate chinook | northwind | sakila: a public sample database (publicDatabase.benchmark.ts), its own keys the answer.
  const d = arg('estate') === 'realistic' ? estateCompany() : arg('estate') === 'held-out' ? heldOutEstate() : arg('estate') === 'third' ? thirdEstate()
    : PUBLIC_DATABASES[arg('estate') ?? ''] !== undefined ? publicDatabase(arg('estate')!)
    : deploymentCompany(Number(arg('systems') ?? 100), Number(arg('scale') ?? 1));
  const accounts: Account[] = JSON.parse(readFileSync(ACCOUNTS, 'utf8'));
  const used = new Set<string>(existsSync(USED) ? JSON.parse(readFileSync(USED, 'utf8')) : []);
  for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json') && x !== 'accounts.json' && x !== 'used.json')) {
    try { used.add(JSON.parse(readFileSync(path.join(OUT, f), 'utf8')).organisation); } catch { /* not a report */ }
  }
  const account = accounts.find((a) => a.organisation.slug === arg('org')) ?? accounts.find((a) => !used.has(a.organisation.slug));
  if (account === undefined) throw new Error('every benchmark organisation is used: add more (accounts.benchmark.ts) and restart the Silo');
  writeFileSync(USED, JSON.stringify([...used, account.organisation.slug]));

  const server = await serve(d);
  try {
    const silo = new Silo();
    await silo.signIn(account.organisation.slug, account.person.email, account.person.password);
    const origin = arg('origin') ?? 'http://localhost:4100';
    console.log(`The deployment test: ${d.company}, ${d.systems.length} systems, in ${account.organisation.slug} on ${origin}`);
    const scopeId = await owningScope(silo);
    const started = Date.now();
    const deadline = started + HOURS * 3_600_000;
    const connected: Connected[] = [];
    // ENG-800 (--asks-after n): the few questions Silo asks first answered once n systems are connected, so what it learns
    // is measured on the systems connected after them (where a lesson applies with no one asked).
    const asksAfter = arg('asks-after') === undefined ? undefined : Number(arg('asks-after'));
    let stagedAsk: Awaited<ReturnType<typeof answerAskedFirst>> | undefined;
    for (const [i, s] of d.systems.entries()) {
      const c = await connectOne(silo, s, scopeId);
      connected.push(c);
      console.log(`  ${String(i + 1).padStart(3)} ${s.name}: ${c.verified ? 'verified' : `failed at ${c.failedAt}: ${c.why}`} (${c.connectSeconds}s connecting, ${c.readSeconds}s making types)`);
      if (asksAfter !== undefined && i + 1 === asksAfter) {
        await settle(silo, connected.flatMap((x) => (x.connectionId === null ? [] : [x.connectionId])), Date.now() + 3_600_000);
        stagedAsk = await answerAskedFirst(silo, d, connected, Number(arg('asks') ?? 5));
        console.log(`  the ${stagedAsk.asked} questions Silo asked first after ${asksAfter} systems answered (${stagedAsk.yes} yes, ${stagedAsk.no} no, ${stagedAsk.some} some of them)`);
      }
    }
    const connectingSeconds = seconds(Date.now() - started);
    const ids = connected.flatMap((c) => (c.connectionId === null ? [] : [c.connectionId]));
    const settled = await settle(silo, ids, deadline);
    const totalSeconds = connectingSeconds + settled.mappingSeconds;
    await typesOf(silo, connected);
    const map = score(d, connected, settled.patterns);
    const why = await diagnose(silo, d, connected, settled.patterns);
    // ENG-800 (--asks k): first only the few questions Silo asks first, Silo learning from them; the map scored after.
    const asks = arg('asks') === undefined || asksAfter !== undefined ? undefined : Number(arg('asks'));
    const askedFirst = asks === undefined ? undefined : await answerAskedFirst(silo, d, connected, asks);
    const afterAsks = askedFirst === undefined ? undefined : score(d, connected, await patternsOf(silo, ids));
    if (afterAsks !== undefined) console.log(`  after the ${askedFirst!.asked} questions Silo asked first: ${afterAsks.joins.proven} of ${afterAsks.joins.total} proven, ${afterAsks.wrong.usedAsFact} wrong used as fact`);
    // Stage 12 (ENG-649): a person answers Silo's questions about links, once per name; the map is scored again after.
    const answered = process.argv.includes('--no-answers') ? undefined : await answerAsAPerson(silo, d, connected);
    const afterAnswers = answered === undefined ? undefined : score(d, connected, await patternsOf(silo, ids));
    const verified = connected.filter((c) => c.verified).length;
    const useful = {
      typed: connected.filter((c) => c.activated).every((c) => c.typed >= c.tables),
      noWrong: map.wrong.usedAsFact === 0,
      placed: map.unplaced.length === 0,
    };
    const usefulMap = { ...useful, useful: useful.typed && useful.noWrong && useful.placed };
    const at = new Date().toISOString();
    const run = {
      kind: 'deployment', company: d.company, systems: d.systems.length, at, origin, organisation: account.organisation.slug, rules: frozenRules(),
      met: verified === d.systems.length && usefulMap.useful && settled.settled && totalSeconds <= HOURS * 3600,
      verified, useful: usefulMap, settled: settled.settled,
      steps: d.systems.length + connected.reduce((n, c) => n + c.leftForReview, 0), leftForReview: connected.reduce((n, c) => n + c.leftForReview, 0),
      timing: {
        connectSeconds: connected.reduce((n, c) => n + c.connectSeconds, 0), readSeconds: connected.reduce((n, c) => n + c.readSeconds, 0),
        connectingSeconds, mappingSeconds: settled.mappingSeconds, totalSeconds,
      },
      connected, map, why, answered, afterAnswers, askedFirst, afterAsks, ...(stagedAsk === undefined ? {} : { stagedAsk, asksAfter }),
    };
    mkdirSync(OUT, { recursive: true });
    const stem = path.join(OUT, `${at.slice(0, 16).replace(/[:T]/g, '-')}-deployment-${d.systems.length}${arg('estate') === undefined ? '' : `-${arg('estate')}`}`);
    writeFileSync(`${stem}.json`, JSON.stringify(run, null, 1));
    writeFileSync(`${stem}.md`, markdown(run));
    console.log(`\nVerified ${verified} of ${d.systems.length}; map useful: ${usefulMap.useful}; ${clock(totalSeconds)}; ${map.joins.proven} of ${map.joins.total} proven on its own${afterAnswers === undefined ? '' : `, ${afterAnswers.joins.proven} after ${answered!.names} answers in ${answered!.questions} questions`}. Report: ${stem}.md`);
  } finally {
    server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(ACCOUNTS)) {
    console.error(`No ${ACCOUNTS}: make it (accounts.benchmark.ts) and start the Silo with SILO_TRY_ACCOUNTS_FILE naming it.`);
    process.exit(1);
  }
  await main();
}
