// The benchmark (D407): does Silo understand a company it is plugged into, and answer its questions right, with nobody
// setting it up? Against a running Silo (`npm run try`, default http://localhost:4100), in an organisation of its own:
//
//   1. Connects the company's three systems as a person does (address and token, then Silo's own steps: probe, tests,
//      confirm, activate) and lets Silo make its types automatically. Nothing else: no links, titles or meanings set
//      by hand. Each connection counts as one step a person took; anything Silo leaves for review is counted too.
//   2. Scores what Silo understood: tables made types, the joins a person would draw (inside and across systems),
//      titles a person reads, dates, money and yes/no fields.
//   3. Asks every question (questions.benchmark.ts) as a person asks in Ask, and marks each answer against the right
//      one computed from the company: right, wrong, refused or not understood.
//
//   node tests/benchmark/run.benchmark.ts [--company harrowgate|brackenridge|tarnwick] --rendering clean|legacy [--org bench-2] [--only Q01,Q12] [--asked-only] [--repeat 3] [--cold] [--links-only]
//
// ENG-640: the report scores the relationship map too (where each link found stands, against the true joins: what D408
// used as fact before C.H.A.O.S, what is used now). --links-only measures that without the scan or the questions.
//
// D417: --company chooses the business (benchmarks.benchmark.ts): Harrowgate, a factory (the default), or Brackenridge
// Water, a utility, so a result is not one Silo was tuned to.
//
// After connecting, Silo's setup questions (D409) are answered as a person who trusts its suggestions would, each a step;
// --cold answers none.
//
// Organisations come from tests/tryData.local/benchmark/accounts.json, the list the Silo seeds (SILO_TRY_ACCOUNTS_FILE);
// without --org the first with nothing connected is used. --asked-only asks again in an organisation already connected.
// Results go to tests/tryData.local/benchmark/ as JSON and Markdown.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { benchmarkOf, type Benchmark } from './benchmarks.benchmark.ts';
import type { Expectation, Question } from './questions.benchmark.ts';
import { fieldName, systemName, type Ref, type Rendering, type RenderingName, type SystemKey } from './renderings.benchmark.ts';
import { manifestOf, PORT, serveSystems, tokenOf } from './systems.benchmark.ts';
import { singleSourceObjectId } from '../../../server/src/utils/siloObjectId.util.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
export const OUT = path.join(here, '..', 'tryData.local', 'benchmark');
export const ACCOUNTS = path.join(OUT, 'accounts.json');
export const USED = path.join(OUT, 'used.json');

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const origin = arg('origin') ?? 'http://localhost:4100';
const BENCH: Benchmark = benchmarkOf(arg('company'));
const COMPANY = BENCH.company;
const SYSTEMS = BENCH.systems;
const PLANTED = BENCH.planted;

// ------------------------------------------------------------------------------------------------------------ the API

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Response { status: number; body: Json }

export class Silo {
  cookie = '';
  organisationId = '';
  async signIn(organisationSlug: string, email: string, password: string): Promise<void> {
    const r = await fetch(`${origin}/api/v1/sessions`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-silo-csrf': '1', origin }, body: JSON.stringify({ organisationSlug, email, password }),
    });
    if (r.status !== 201) throw new Error(`sign-in to ${organisationSlug} refused: ${r.status} ${await r.text()}`);
    this.cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    this.organisationId = (await r.json() as { organisationId: string }).organisationId;
  }
  async call(method: string, route: string, body?: unknown, timeoutMs = 120_000): Promise<Response> {
    const r = await fetch(`${origin}/api${route}`, {
      method,
      headers: {
        'content-type': 'application/json', 'x-silo-csrf': '1', origin, cookie: this.cookie,
        ...(method === 'GET' ? {} : { 'idempotency-key': crypto.randomUUID() }),
      },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }
  async must(label: string, method: string, route: string, body?: unknown): Promise<Json> {
    const r = await this.call(method, route, body);
    if (r.status >= 300) throw new Error(`${label}: ${r.status} ${JSON.stringify(r.body).slice(0, 1200)}`);
    return r.body;
  }
}

// ------------------------------------------------------------------------------------------------------ connecting

interface Connected { system: SystemKey; connectionId: string; tests: string; derivation: string; leftForReview: number }

async function connect(silo: Silo, rendering: Rendering): Promise<{ connected: Connected[]; steps: number }> {
  const scopes = await silo.must('scopes', 'GET', '/v1/session/permitted-scopes?permission=connection.create');
  const list: Json[] = Array.isArray(scopes) ? scopes : scopes.scopes ?? scopes.items ?? [];
  let scope = list.find((s: Json) => s.parentId === null || s.parentScopeId === null) ?? list[0];
  if (scope === undefined) {
    // A new organisation has no team yet: the connect form names its first as it is sent (owningScope.view.tsx).
    const types = await silo.must('scope types', 'GET', '/v1/admin/scope-types');
    const typeId = types.scopeTypes?.[0]?.id ?? (await silo.must('scope type', 'POST', '/v1/admin/scope-types', { name: 'Team' })).id;
    scope = await silo.must('scope', 'POST', '/v1/admin/scopes', { name: 'Operations', scopeTypeId: typeId });
  }
  const connected: Connected[] = [];
  let steps = 0;
  for (const system of SYSTEMS) {
    const name = systemName(COMPANY, system);
    const connector = await silo.must('connector', 'POST', '/v1/connect/connectors', { slug: `${BENCH.key}-${system}`.toLowerCase(), name, provider: name, sourceRoute: 'visual' });
    await silo.must('version', 'POST', `/v1/connect/connectors/${connector.id}/versions`, { document: manifestOf(BENCH, rendering, system) });
    let c = await silo.must('connection', 'POST', '/v1/connect/connections', { connectorId: connector.id, name, owningScopeId: scope.id ?? scope.scopeId });
    await silo.must('secrets', 'POST', `/v1/connect/connections/${c.id}/secrets`, { values: { token: tokenOf(system) } });
    steps += 1; // a person gives the address and token; Silo does the rest
    c = await silo.must('probe', 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'probe', version: c.version });
    const run = await silo.must('tests', 'POST', '/v1/connect/conformance-runs', { connectionId: c.id, classes: ['read', 'pagination', 'filter_pushdown', 'error'], trigger: 'manual' });
    let done: Json;
    for (let i = 0; i < 120; i++) {
      done = (await silo.call('GET', `/v1/connect/conformance-runs/${run.id}`)).body;
      if (done?.completedAt) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    const failed = (done?.tests ?? []).filter((t: Json) => t.outcome === 'failed').map((t: Json) => t.name ?? t.testId ?? t.class);
    c = await silo.must('confirm', 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'confirm', version: c.version });
    c = await silo.must('activate', 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'activate', version: c.version });
    const derived = await silo.call('POST', '/v1/ontology/automatic-derivations', { connectionId: c.id }, 600_000);
    const outcome = derived.status >= 300 ? `failed ${derived.status} ${JSON.stringify(derived.body).slice(0, 300)}` : derived.body.outcome;
    const leftForReview = derived.body?.followUpProposalId ? 1 : derived.body?.outcome === 'awaiting_review' ? 1 : 0;
    connected.push({ system, connectionId: c.id, tests: failed.length === 0 ? 'passed' : `failed: ${failed.join(', ')}`, derivation: outcome, leftForReview });
    console.log(`  ${name}: tests ${connected.at(-1)!.tests}; types ${outcome}${leftForReview ? ' (some left for review)' : ''}`);
  }
  return { connected, steps };
}

interface Answered { asked: number; answered: number; corrected: number; links: { yes: number; no: number }; suggestions: string[]; unanswered: string[] }

/**
 * What Silo asks while each system is set up (D409, D417), answered as the person setting it up would, knowing their
 * business: names as suggested; a code question with the codes' true meanings where the rendering says them (Silo's
 * suggestion kept where it is right, given where it is missing or wrong: a correction), else confirmed as suggested when
 * complete; a link question yes where it is a join a person would draw, no where it is not. Each answer is a step.
 */
async function answerQuestions(silo: Silo, connected: Connected[], rendering: Rendering): Promise<Answered> {
  const out: Answered = { asked: 0, answered: 0, corrected: 0, links: { yes: 0, no: 0 }, suggestions: [], unanswered: [] };
  const joins = new Set(rendering.understanding.joins.flatMap((j) => [`${j.from.join('.')}|${j.to.join('.')}`, `${j.to.join('.')}|${j.from.join('.')}`]));
  const systemOf = new Map(connected.map((c) => [c.connectionId, c.system]));
  for (const c of connected) {
    const list = await silo.call('GET', `/v1/ontology/connections/${c.connectionId}/questions`, undefined, 300_000);
    if (list.status >= 300) { out.unanswered.push(`${c.system}: could not list (${list.status})`); continue; }
    out.suggestions.push(`${c.system}: ${list.body.suggestions}`);
    for (const q of list.body.questions as Json[]) {
      out.asked += 1;
      let body: Json;
      if (q.kind === 'names') {
        body = { ...(q.items.length === 0 ? {} : { names: q.items.map((i: Json) => ({ property: i.property, name: i.suggested })) }), ...(q.record === undefined ? {} : { record: q.record.suggested }) };
      } else if (q.kind === 'link') {
        // The other end is in this system or, across, in whichever system holds the table it names.
        const targetSystem = rendering.tables.find((t) => fieldName(t.table) === q.target.table)?.system ?? c.system;
        const holderSystem = rendering.tables.find((t) => fieldName(t.table) === q.holder.table)?.system ?? systemOf.get(c.connectionId)!;
        const holds = joins.has(`${holderSystem}.${q.holder.table}.${fieldName(q.holder.column)}|${targetSystem}.${q.target.table}.${fieldName(q.target.column)}`);
        body = { link: holds };
        out.links[holds ? 'yes' : 'no'] += 1;
      } else {
        const truth = rendering.codes?.[`${q.table}.${fieldName(q.field)}`];
        if (truth !== undefined && q.codes.every((x: Json) => truth[x.code] !== undefined)) {
          const codes = q.codes.map((x: Json) => ({ code: x.code, meaning: x.suggested !== null && x.suggested.toLowerCase() === truth[x.code]!.toLowerCase() ? x.suggested : truth[x.code] }));
          if (q.codes.some((x: Json) => x.suggested === null || x.suggested.toLowerCase() !== truth[x.code]!.toLowerCase())) out.corrected += 1;
          body = { codes };
        } else body = q.codes.every((x: Json) => x.suggested !== null) ? { codes: q.codes.map((x: Json) => ({ code: x.code, meaning: x.suggested })) } : undefined;
      }
      if (body === undefined) { out.unanswered.push(`${q.typeName}.${q.field}: no suggestion for every code`); continue; }
      const r = await silo.call('POST', `/v1/ontology/connections/${c.connectionId}/questions/${encodeURIComponent(q.id)}/answers`, body);
      if (r.status >= 300) out.unanswered.push(`${q.id}: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      else out.answered += 1;
    }
  }
  return out;
}

interface Scanned { configured: number; found: { problem: string; by: string | undefined }[]; missed: string[]; others: string[] }

/**
 * The scan (D414), run as a person would from its page, then scored: which planted problems it found unprompted (a
 * finding of the right pattern about the right supplier or part), and what else it raised (single sources aside: a list,
 * not an alarm).
 */
async function scan(silo: Silo, rendering: Rendering, connections: Map<SystemKey, string>): Promise<Scanned> {
  const run = await silo.call('POST', '/v1/recognition/scan', {}, 300_000);
  if (run.status >= 300) return { configured: 0, found: [], missed: PLANTED.map((p) => p.problem), others: [`the scan failed: ${run.status} ${JSON.stringify(run.body).slice(0, 200)}`] };
  const m = await silo.must('ontology', 'GET', '/v1/ontology');
  // Each planted problem's records' Silo object ids, as the scan names them: the table that holds each, and its key.
  const idOf = new Map<string, string>();
  for (const a of PLANTED.flatMap((p) => p.about)) {
    const t = rendering.tables.find((x) => x.system === a.system && a.table.test(x.table));
    if (t === undefined) continue;
    const type = m.objectTypes.find((x: Json) => x.contributingObjects.some((c: Json) => c.connectionId === connections.get(a.system) && c.sourceObject === fieldName(t.table)));
    if (type === undefined) continue;
    for (const row of t.rows) {
      const code = String(row[t.key]);
      idOf.set(singleSourceObjectId(silo.organisationId, type.id, connections.get(a.system)!, fieldName(t.table), code), `${a.system}:${t.table}:${code}`);
    }
  }
  const findings: { detector: string; about: string | undefined }[] = [];
  for (const detector of ['late_against_plan', 'price_creep', 'failure_rate', 'overdue_open', 'problem_reach']) {
    const out = await silo.call('GET', `/v1/recognition/findings?detector=${detector}&limit=100`);
    for (const f of (out.body?.findings ?? []) as Json[]) findings.push({ detector, about: idOf.get(f.computation?.scan?.about?.objectId ?? '') });
  }
  const found: Scanned['found'] = [];
  const missed: string[] = [];
  const used = new Set<number>();
  for (const p of PLANTED) {
    const wanted = new Set(p.about.flatMap((a) => {
      const t = rendering.tables.find((x) => x.system === a.system && a.table.test(x.table));
      return t === undefined ? [] : [`${a.system}:${t.table}:${a.code(rendering)}`];
    }));
    const i = findings.findIndex((f) => p.detectors.includes(f.detector) && f.about !== undefined && wanted.has(f.about));
    if (i < 0) { missed.push(p.problem); continue; }
    found.push({ problem: p.problem, by: findings[i]!.detector });
    findings.forEach((f, j) => { if (p.detectors.includes(f.detector) && f.about !== undefined && wanted.has(f.about)) used.add(j); });
  }
  const others = findings.filter((_, j) => !used.has(j)).map((f) => `${f.detector} about ${f.about ?? 'something else'}`);
  return { configured: run.body.configured, found, missed, others };
}

// ------------------------------------------------------------------------------------------------- understanding

interface UnderstandingScore {
  types: { made: number; of: number; missing: string[] };
  joins: { inside: { found: number; of: number }; across: { found: number; of: number }; missing: string[] };
  titles: { readable: number; of: number; composedNeeded: number; wrong: string[] };
  dates: { found: number; of: number; missing: string[] };
  money: { found: number; of: number; missing: string[] };
  flags: { found: number; of: number; missing: string[] };
}

async function understanding(silo: Silo, rendering: Rendering, connections: Map<SystemKey, string>): Promise<UnderstandingScore> {
  const m = await silo.must('ontology', 'GET', '/v1/ontology');
  const types: Json[] = m.objectTypes.filter((t: Json) => t.status === 'active');
  const systemOf = new Map([...connections].map(([s, id]) => [id, s]));
  const typeOf = (system: SystemKey, table: string): Json | undefined =>
    types.find((t) => t.contributingObjects.some((o: Json) => o.connectionId === connections.get(system) && o.sourceObject === table));
  const propertyOf = (system: SystemKey, table: string, field: string): Json | undefined =>
    typeOf(system, table)?.properties.find((p: Json) => p.status === 'active' && p.mappings.some((x: Json) => x.connectionId === connections.get(system) && x.sourceObject === table && fieldName(x.fieldPath) === field));
  const tables = rendering.tables.map((t) => ({ system: t.system, table: fieldName(t.table) }));
  const missingTypes = tables.filter((t) => typeOf(t.system, t.table) === undefined).map((t) => `${t.system}.${t.table}`);

  // Each route as the pair of places it joins: the holder's field and the referenced object's field.
  const pairs = new Set<string>();
  for (const l of m.linkTypes.filter((x: Json) => x.status === 'active')) {
    const ends = [types.find((t) => t.id === l.fromTypeId), types.find((t) => t.id === l.toTypeId)];
    for (const r of l.routes) {
      const holderType = ends.find((t) => t?.contributingObjects.some((o: Json) => o.connectionId === r.connectionId && o.sourceObject === r.sourceObject));
      const other = ends.find((t) => t !== holderType) ?? holderType;
      const refConnection = r.referencedConnectionId ?? r.connectionId;
      const refObject = r.referencedObject ?? other?.contributingObjects.find((o: Json) => o.connectionId === refConnection)?.sourceObject;
      const a = `${systemOf.get(r.connectionId)}.${r.sourceObject}.${fieldName(r.foreignKeyField)}`;
      const b = `${systemOf.get(refConnection)}.${refObject}.${fieldName(r.referencedField)}`;
      pairs.add(`${a}|${b}`);
      pairs.add(`${b}|${a}`);
    }
  }
  const joins = rendering.understanding.joins.map((j) => ({ ...j, found: pairs.has(`${j.from.join('.')}|${j.to.join('.')}`) }));

  const titles = Object.entries(rendering.understanding.titles).map(([table, readable]) => {
    const system = rendering.tables.find((t) => fieldName(t.table) === table)!.system;
    const type = typeOf(system, table);
    const title = type?.properties.find((p: Json) => p.identityId === type.titlePropertyIdentityId);
    const field = title?.mappings.find((x: Json) => x.sourceObject === table)?.fieldPath;
    return { table, readable, field: field === undefined ? undefined : fieldName(field) };
  });
  const check = (list: [string, string][], ok: (p: Json) => boolean) => {
    const missing = list.filter(([table, field]) => {
      const system = rendering.tables.find((t) => fieldName(t.table) === table)!.system;
      const p = propertyOf(system, table, field);
      return p === undefined || !ok(p);
    }).map(([t, f]) => `${t}.${f}`);
    return { found: list.length - missing.length, of: list.length, missing };
  };
  return {
    types: { made: tables.length - missingTypes.length, of: tables.length, missing: missingTypes },
    joins: {
      inside: { found: joins.filter((j) => !j.across && j.found).length, of: joins.filter((j) => !j.across).length },
      across: { found: joins.filter((j) => j.across && j.found).length, of: joins.filter((j) => j.across).length },
      missing: joins.filter((j) => !j.found).map((j) => `${j.from.join('.')} → ${j.to.join('.')}`),
    },
    titles: {
      readable: titles.filter((t) => t.readable.length > 0 && t.field !== undefined && t.readable.includes(t.field)).length,
      of: titles.filter((t) => t.readable.length > 0).length,
      composedNeeded: titles.filter((t) => t.readable.length === 0).length,
      wrong: titles.filter((t) => t.readable.length > 0 && (t.field === undefined || !t.readable.includes(t.field))).map((t) => `${t.table}: ${t.field ?? 'none'}`),
    },
    dates: check(rendering.understanding.dates, (p) => p.dataType === 'date' || p.dataType === 'timestamp'),
    money: check(rendering.understanding.money, (p) => p.typeParams?.currency !== undefined || p.typeParams?.currencyProperty !== undefined),
    flags: check(rendering.understanding.flags, (p) => p.dataType === 'boolean'),
  };
}

// ------------------------------------------------------------------------------------------- C.H.A.O.S (ENG-640)

interface MapScore {
  /** Seconds waited for the background tests to settle. */
  waited: number;
  patterns: number;
  /** D408 (the baseline, commit 8e750898): every inferred link it applied was fact. */
  before: { trueAccepted: number; wrongAccepted: number; shortcuts: number; wrong: string[] };
  /** C.H.A.O.S: only links validated within scope, or confirmed, are fact. */
  now: {
    trueAccepted: number; wrongAccepted: number; shortcuts: number; wrongRejected: number; trueRejected: number; untested: number; wrong: string[]; shortcutList: string[]; trueRejectedList: string[]; exceptions: number;
    /** Stage 6 (ENG-642): values that hold, but whose meaning nothing establishes: not used until a person says what each is. */
    heldTrue?: number; heldWrong?: number; heldList?: string[];
  };
  /** The company's planted traps (Tarnwick's), each with where its link stands. */
  traps: { trap: string; real: boolean; expect: string; found: boolean; appliedBefore: boolean; state: string; statement: string | null }[];
}

/**
 * Where each link Silo found stands on the relationship map, against the true joins: what D408 would have used as fact
 * (every inferred route it applied) and what C.H.A.O.S uses (validated or confirmed, not stale). Waits for the background
 * tests to settle first.
 */
async function mapOf(silo: Silo, rendering: Rendering, connections: Map<SystemKey, string>): Promise<MapScore> {
  const systemOf = new Map([...connections].map(([s, id]) => [id, s]));
  const place = (e: Json) => `${systemOf.get(e.connectionId) ?? '?'}.${e.object}.${fieldName(e.field)}`;
  const truth = new Set(rendering.understanding.joins.flatMap((j) => [`${j.from.join('.')}|${j.to.join('.')}`, `${j.to.join('.')}|${j.from.join('.')}`]));
  const started = Date.now();
  let patterns: Json[] = [];
  let quiet = 0;
  let last = '';
  while (Date.now() - started < 240_000) {
    patterns = ((await silo.must('map', 'GET', '/v1/ontology/relationships?limit=500')) as Json).patterns.filter((p: Json) => systemOf.has(p.holder.connectionId));
    const pending = patterns.filter((p: Json) => (p.state === 'inferred' || p.state === 'discovered') && !p.stale && p.origin !== 'declared_key').length;
    const signature = patterns.map((p: Json) => `${p.id}:${p.state}:${p.stale}`).sort().join(',');
    quiet = signature === last ? quiet + 1 : 0;
    last = signature;
    if (pending === 0 || quiet >= 5) break;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  // A link between two fields that hold the same key (an NCR's batch and an inspection's batch, where each batch is
  // inspected once) joins the right records through it: not in the list a person draws, and not wrong. Counted apart.
  const keyOf = new Map<string, string>();
  for (const j of rendering.understanding.joins) {
    keyOf.set(j.from.join('.'), j.to.join('.'));
    keyOf.set(j.to.join('.'), j.to.join('.'));
  }
  const isTrue = (p: Json) => truth.has(`${place(p.holder)}|${place(p.target)}`);
  const isShortcut = (p: Json) => !isTrue(p) && keyOf.get(place(p.holder)) !== undefined && keyOf.get(place(p.holder)) === keyOf.get(place(p.target));
  const isWrong = (p: Json) => !isTrue(p) && !isShortcut(p);
  const found = patterns.filter((p: Json) => p.origin !== 'declared_key' && p.origin !== 'person_declared');
  // Before: D408 applied every confident inferred link to the ontology as fact (a pattern tied to an ontology route).
  const appliedBefore = found.filter((p: Json) => p.routeId !== null);
  // Stage 6 (ENG-642): a validated link is fact only once its meaning is established (a Silo before stage 6 says nothing of meaning).
  const meant = (p: Json) => p.state === 'confirmed' || p.meaning === undefined || p.meaning.established !== false;
  const accepted = found.filter((p: Json) => (p.state === 'validated' || p.state === 'confirmed') && !p.stale && meant(p));
  const held = found.filter((p: Json) => p.state === 'validated' && !p.stale && !meant(p));
  const label = (p: Json) => `${place(p.holder)} → ${place(p.target)}`;
  return {
    waited: Math.round((Date.now() - started) / 1000),
    patterns: patterns.length,
    before: {
      trueAccepted: appliedBefore.filter(isTrue).length, wrongAccepted: appliedBefore.filter(isWrong).length, shortcuts: appliedBefore.filter(isShortcut).length,
      wrong: appliedBefore.filter(isWrong).map(label),
    },
    now: {
      trueAccepted: accepted.filter(isTrue).length, wrongAccepted: accepted.filter(isWrong).length, shortcuts: accepted.filter(isShortcut).length,
      wrongRejected: found.filter((p: Json) => p.state === 'rejected' && isWrong(p)).length,
      trueRejected: found.filter((p: Json) => p.state === 'rejected' && !isWrong(p)).length,
      untested: found.filter((p: Json) => p.state === 'inferred' || p.state === 'discovered').length,
      wrong: accepted.filter(isWrong).map(label),
      shortcutList: accepted.filter(isShortcut).map(label),
      trueRejectedList: found.filter((p: Json) => p.state === 'rejected' && !isWrong(p)).map(label),
      exceptions: accepted.filter((p: Json) => /except for one group/.test(p.statement ?? '')).length,
      heldTrue: held.filter((p: Json) => !isWrong(p)).length, heldWrong: held.filter(isWrong).length, heldList: held.map((p: Json) => `${label(p)}${isWrong(p) ? ' (wrong)' : ' (true)'}`),
    },
    traps: (BENCH.traps ?? []).map((t) => {
      const p = found.find((x: Json) => place(x.holder) === t.from.join('.') && place(x.target) === t.to.join('.'));
      const state = p === undefined ? 'not found' : `${p.state}${p.stale ? ' (stale)' : ''}${/except for one group/.test(p.statement ?? '') ? ', with an exception' : ''}`
        + `${p.keyTransform !== null && p.keyTransform !== undefined ? ', converted' : ''}${(p.extraKeyFields ?? []).length > 0 ? ', both fields' : ''}`
        + `${p.asOf !== null && p.asOf !== undefined ? ', at a date' : ''}${p.state === 'validated' && !meant(p) ? ', needs a person\'s word' : ''}`;
      return { trap: t.trap, real: t.real, expect: t.expect, found: p !== undefined, appliedBefore: p?.routeId !== null && p !== undefined, state, statement: p?.statement ?? null };
    }),
  };
}

// ------------------------------------------------------------------------------------------------------- answering

interface Bag { strings: string[]; numbers: number[]; first: { strings: string[]; numbers: number[] } | undefined; total: number; shown: number }

/** Everything an answer shows: its rows' values, the titles its keys point at, linked records, group keys and figures. */
function bagOf(result: Json, pages: Json[]): Bag {
  const strings: string[] = [];
  const numbers: number[] = [];
  const add = (v: unknown, into: { strings: string[]; numbers: number[] }) => {
    if (v === null || v === undefined) return;
    if (typeof v === 'number') { into.numbers.push(v); return; }
    const s = String(v).trim();
    into.strings.push(s.toLowerCase());
    if (/^-?\d+(\.\d+)?$/.test(s)) into.numbers.push(Number(s));
  };
  const columns: Json[] = result.columns ?? [];
  const valuesOf = (values: Record<string, unknown>, into: { strings: string[]; numbers: number[] }) => {
    for (const [k, v] of Object.entries(values ?? {})) {
      add(v, into);
      const title = columns.find((c) => c.apiName === k)?.references?.titles?.[String(v)];
      if (title !== undefined) add(title, into);
    }
  };
  const rows: { strings: string[]; numbers: number[]; measure: number }[] = [];
  for (const page of pages) {
    for (const o of page.objects ?? []) {
      const row = { strings: [] as string[], numbers: [] as number[], measure: 0 };
      valuesOf(o.values, row);
      for (const linked of Object.values(o.links ?? {}) as Json[][]) for (const l of linked) valuesOf(l.values, row);
      rows.push(row);
    }
    for (const g of page.groups ?? []) {
      const row = { strings: [] as string[], numbers: [] as number[], measure: 0 };
      valuesOf(g.key, row);
      const measures = Object.values(g.measures ?? {}).filter((v): v is number => typeof v === 'number');
      for (const v of measures) add(v, row);
      row.measure = measures[0] ?? 0;
      rows.push(row);
    }
  }
  for (const r of rows) { strings.push(...r.strings); numbers.push(...r.numbers); }
  const grouped = (pages[0]?.groups ?? []).length > 0;
  const first = grouped && !(result.orderedBy ?? []).length ? [...rows].sort((a, b) => b.measure - a.measure)[0] : rows[0];
  // The rows the Table shows: a list asked across a link shows each linked record as a row of its own (flattenLinked).
  const shown = pages.flatMap((p) => (p.objects ?? []) as Json[]).reduce((n, o) => n + Math.max(1, ...Object.values(o.links ?? {}).map((l) => (l as Json[]).length)), 0);
  return { strings, numbers, first, total: result.total ?? rows.length, shown };
}

const matches = (alternatives: string[], strings: string[]): boolean => alternatives.some((a) => {
  const s = a.toLowerCase();
  // A name is found inside a longer title; a code only on its own (C-1001 is not inside AX-200-20001).
  return strings.some((x) => x === s || (s.includes(' ') && x.includes(s)));
});
const near = (n: number, numbers: number[]): boolean => numbers.some((x) => Math.abs(x - n) <= Math.max(0.011, Math.abs(n) * 0.005));

function judge(expectation: Expectation, bag: Bag, shows: (r: Ref) => string[]): string[] {
  const wrong: string[] = [];
  for (const item of expectation.items ?? []) if (!matches(shows(item), bag.strings)) wrong.push(`missing ${shows(item)[0]}`);
  for (const item of expectation.excludes ?? []) if (matches(shows(item), bag.strings)) wrong.push(`should not show ${shows(item)[0]}`);
  if (expectation.count !== undefined && bag.total !== expectation.count && bag.shown !== expectation.count && !(bag.total === 1 && near(expectation.count, bag.numbers))) {
    wrong.push(`${bag.total} rows, not ${expectation.count}`);
  }
  if (expectation.top !== undefined && (bag.first === undefined || !matches(shows(expectation.top), bag.first.strings))) wrong.push(`top is not ${shows(expectation.top)[0]}`);
  for (const n of expectation.numbers ?? []) if (!near(n, bag.numbers)) wrong.push(`no ${n}`);
  return wrong;
}

type Verdict = 'right' | 'wrong' | 'refused' | 'not understood' | 'error';
interface Asked {
  id: string; ask: string; kind: string; across: boolean; verdict: Verdict; why: string[]; seconds: number; outcome: string; rows?: number; queryId?: string;
  /** With --repeat: how many of the attempts were right. */
  rightTimes?: number; attempts?: number;
}

async function ask(silo: Silo, q: Question<unknown>, rendering: Rendering, company: unknown): Promise<Asked> {
  const started = Date.now();
  const base = { id: q.id, ask: q.ask, kind: q.kind, across: q.across };
  let r: Response;
  try {
    r = await silo.call('POST', '/v1/questions', { question: q.ask, execute: true }, 300_000);
  } catch (e) {
    return { ...base, verdict: 'error', why: [String(e)], seconds: (Date.now() - started) / 1000, outcome: 'error' };
  }
  const seconds = Math.round((Date.now() - started) / 100) / 10;
  if (r.status >= 300) {
    const code = r.body?.error?.code ?? String(r.status);
    return { ...base, verdict: /compile|understand|vocabulary/.test(code) ? 'not understood' : 'error', why: [`${code}: ${r.body?.error?.message ?? ''}`.slice(0, 300)], seconds, outcome: code };
  }
  const out = r.body;
  if (out.outcome === 'refusal') {
    const refusal = out.refusal ?? {};
    const code = refusal.code ?? 'refusal';
    return { ...base, verdict: /^query\./.test(code) ? 'refused' : 'not understood', why: [`${code}: ${refusal.reason ?? refusal.message ?? ''}`.slice(0, 300)], seconds, outcome: code };
  }
  if (out.outcome !== 'answer') return { ...base, verdict: 'not understood', why: [`outcome ${out.outcome}`], seconds, outcome: out.outcome };
  const result = out.result;
  const pages = [result.page];
  for (let i = 1; i < Math.min(result.page.count, 20); i++) {
    const p = await silo.call('GET', `/v1/results/${result.queryId}/pages/${i}`);
    if (p.status < 300) pages.push(p.body);
  }
  const bag = bagOf(result, pages);
  const expected = q.expect(company);
  const verdicts = (Array.isArray(expected) ? expected : [expected]).map((e) => judge(e, bag, rendering.shows));
  const best = verdicts.sort((a, b) => a.length - b.length)[0]!;
  return { ...base, verdict: best.length === 0 ? 'right' : 'wrong', why: best.slice(0, 6), seconds, outcome: 'answer', rows: bag.total, queryId: result.queryId };
}

// ----------------------------------------------------------------------------------------------------------- report

const pct = (a: number, b: number): string => (b === 0 ? '–' : `${Math.round((a / b) * 100)}%`);

function markdown(run: Json): string {
  const u: UnderstandingScore = run.understanding;
  const asked: Asked[] = run.asked;
  const right = asked.filter((a) => a.verdict === 'right').length;
  const lines = [
    `# Benchmark: ${run.company ?? 'Harrowgate'}, ${run.rendering}, ${run.at}`,
    '',
    `Silo at ${run.origin}, organisation ${run.organisation}. Steps a person took: ${run.steps} (connecting each system${run.questions ? `, and answering ${run.questions.answered} of the ${run.questions.asked} questions Silo asked, correcting its suggested meanings in ${run.questions.corrected ?? 0}` : ''})${run.leftForReview ? `, and ${run.leftForReview} left for a person to review` : ''}.`,
    '',
    `**Questions right: ${right} of ${asked.length} (${pct(right, asked.length)}).** Inside one system: ${asked.filter((a) => !a.across && a.verdict === 'right').length} of ${asked.filter((a) => !a.across).length}; across systems: ${asked.filter((a) => a.across && a.verdict === 'right').length} of ${asked.filter((a) => a.across).length}.`,
    '',
    '| Understood | Score | Not understood |',
    '|---|---|---|',
    `| Tables made types | ${u.types.made}/${u.types.of} | ${u.types.missing.join(', ')} |`,
    `| Joins inside a system | ${u.joins.inside.found}/${u.joins.inside.of} | |`,
    `| Joins across systems | ${u.joins.across.found}/${u.joins.across.of} | |`,
    `| Readable titles | ${u.titles.readable}/${u.titles.of} (+${u.titles.composedNeeded} needing a composed title) | ${u.titles.wrong.join(', ')} |`,
    `| Dates | ${u.dates.found}/${u.dates.of} | ${u.dates.missing.join(', ')} |`,
    `| Money | ${u.money.found}/${u.money.of} | ${u.money.missing.join(', ')} |`,
    `| Yes/no fields | ${u.flags.found}/${u.flags.of} | ${u.flags.missing.join(', ')} |`,
    '',
    `Joins not found: ${u.joins.missing.join('; ') || 'none'}.`,
    '',
    run.map === undefined ? '' : [
      `**Links on the map (C.H.A.O.S, ENG-640):** ${run.map.patterns} patterns, after ${run.map.waited} s for the background tests.`,
      '',
      '| | True links used as fact | Between holders of one key | Wrong links used as fact | Wrong links rejected | Right links rejected | Waiting for a person\'s word (true / wrong) | Not yet tested |',
      '|---|---|---|---|---|---|---|---|',
      `| Before (D408, baseline 8e750898) | ${run.map.before.trueAccepted} | ${run.map.before.shortcuts} | ${run.map.before.wrongAccepted} | — | — | — | — |`,
      `| Now (validated or confirmed, meaning established) | ${run.map.now.trueAccepted} | ${run.map.now.shortcuts} | ${run.map.now.wrongAccepted} | ${run.map.now.wrongRejected} | ${run.map.now.trueRejected} | ${run.map.now.heldTrue ?? 0} / ${run.map.now.heldWrong ?? 0} | ${run.map.now.untested} |`,
      '',
      `Wrong links D408 used: ${run.map.before.wrong.join('; ') || 'none'}. Wrong links still used now: ${run.map.now.wrong.join('; ') || 'none'}. Right links rejected: ${run.map.now.trueRejectedList.join('; ') || 'none'}. Links kept with an exception: ${run.map.now.exceptions}.`,
      `Between two holders of the same key (they join the right records through it; not in the list a person draws): ${run.map.now.shortcutList.join('; ') || 'none'}.`,
      `Values that hold but whose meaning nothing establishes, waiting for a person's word (stage 6): ${(run.map.now.heldList ?? []).join('; ') || 'none'}.`,
      '',
      ...(run.map.traps.length === 0 ? [] : [
        '| Trap | Real join | Used by D408 | Now | Expected | What the map says |',
        '|---|---|---|---|---|---|',
        ...run.map.traps.map((t: Json) => `| ${t.trap} | ${t.real ? 'yes' : 'no'} | ${t.appliedBefore ? 'yes' : 'no'} | ${t.state} | ${t.expect} | ${(t.statement ?? '').replace(/\|/g, '/')} |`),
        '',
      ]),
    ].join('\n'),
    run.scanned === undefined ? '' : `**The scan (unprompted): ${run.scanned.found.length} of ${PLANTED.length} planted problems found.** ${run.scanned.found.map((f: Json) => `${f.problem} (${f.by})`).join('; ')}. Missed: ${run.scanned.missed.join('; ') || 'none'}. Other findings: ${run.scanned.others.length}${run.scanned.others.length ? ` (${run.scanned.others.slice(0, 8).join('; ')})` : ''}.`,
    '',
    '| | Question | Kind | Verdict | Seconds | Why |',
    '|---|---|---|---|---|---|',
    ...asked.map((a) => `| ${a.id} | ${a.ask} | ${a.kind}${a.across ? ', across' : ''} | ${a.verdict}${a.attempts ? ` (${a.rightTimes}/${a.attempts})` : ''} | ${a.seconds} | ${a.why.join('; ').replace(/\|/g, '/')} |`),
  ];
  return `${lines.join('\n')}\n`;
}

// -------------------------------------------------------------------------------------------------------------- run

export interface Account { organisation: { slug: string }; person: { email: string; password: string } }

async function main(): Promise<void> {
  const renderingName = (arg('rendering') ?? 'clean') as RenderingName;
  const rendering = BENCH.renderings()[renderingName];
  if (rendering === undefined) throw new Error('--rendering is clean or legacy');
  const questionsOf = BENCH.questions();
  const only = arg('only')?.split(',');
  const accounts: Account[] = JSON.parse(readFileSync(ACCOUNTS, 'utf8'));

  let server: Server | undefined;
  try {
    server = await serveSystems();
  } catch {
    console.log(`The systems are already served on ${PORT}.`);
  }
  try {
    const silo = new Silo();
    // The organisations used are remembered (used.json, and every report's), so finding a fresh one signs in to nothing:
    // signing in to each in turn met Silo's limit on sign-ins from one address.
    const used = new Set<string>(existsSync(USED) ? JSON.parse(readFileSync(USED, 'utf8')) : []);
    for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json') && x !== 'accounts.json' && x !== 'used.json')) {
      try { used.add(JSON.parse(readFileSync(path.join(OUT, f), 'utf8')).organisation); } catch { /* not a report */ }
    }
    const account = accounts.find((a) => a.organisation.slug === arg('org')) ?? accounts.find((a) => !used.has(a.organisation.slug));
    if (account === undefined) throw new Error('every benchmark organisation is used: add more (accounts.benchmark.ts) and restart the Silo');
    if (!process.argv.includes('--asked-only')) writeFileSync(USED, JSON.stringify([...used, account.organisation.slug]));
    await silo.signIn(account.organisation.slug, account.person.email, account.person.password);
    console.log(`Benchmark ${COMPANY}, ${renderingName}, in ${account.organisation.slug} on ${origin}`);

    let connected: Connected[];
    let steps = 0;
    if (process.argv.includes('--asked-only')) {
      const cs = (await silo.must('connections', 'GET', '/v1/connect/connections')) as Json;
      const list: Json[] = Array.isArray(cs) ? cs : cs.items ?? cs.connections ?? [];
      connected = SYSTEMS.map((system) => ({ system, connectionId: list.find((x) => x.name === systemName(COMPANY, system))!.id, tests: 'earlier', derivation: 'earlier', leftForReview: 0 }));
      steps = SYSTEMS.length;
    } else {
      ({ connected, steps } = await connect(silo, rendering));
    }
    // D409: Silo's questions while setting up, answered as a person would; --cold answers none.
    const questions = process.argv.includes('--cold') || process.argv.includes('--asked-only') ? undefined : await answerQuestions(silo, connected, rendering);
    if (questions !== undefined) {
      steps += questions.answered;
      console.log(`  Silo asked ${questions.asked} questions; ${questions.answered} answered, ${questions.corrected} of them correcting Silo's suggested meanings; links ${questions.links.yes} yes, ${questions.links.no} no (${questions.suggestions.join(', ')})${questions.unanswered.length ? `; left: ${questions.unanswered.join('; ')}` : ''}`);
    }
    const u = await understanding(silo, rendering, new Map(connected.map((c) => [c.system, c.connectionId])));
    console.log(`  understood: types ${u.types.made}/${u.types.of}, joins inside ${u.joins.inside.found}/${u.joins.inside.of}, across ${u.joins.across.found}/${u.joins.across.of}, titles ${u.titles.readable}/${u.titles.of}, dates ${u.dates.found}/${u.dates.of}, money ${u.money.found}/${u.money.of}, flags ${u.flags.found}/${u.flags.of}`);

    // Stage 7 (ENG-643): the joins the company's own reports already write, given to Silo as a person would.
    if (BENCH.written !== undefined) {
      const written = await silo.must('written joins', 'POST', '/v1/ontology/relationships/written', { kind: 'report', name: BENCH.written.name, statements: BENCH.written.statements });
      console.log(`  a report's joins given: ${written.joins} read, ${written.entered} new, ${written.seen} already found, ${written.unresolved} naming no table, ${written.notKeys} between two non-keys`);
      // The new ones are queued for the background tests by Silo itself, and waited for with the rest below.
    }
    // C.H.A.O.S (ENG-640): where each link found stands on the map, against the true joins, before and now.
    const map = await mapOf(silo, rendering, new Map(connected.map((c) => [c.system, c.connectionId])));
    console.log(`  the map: ${map.patterns} patterns; used as fact before (D408) ${map.before.trueAccepted} true, ${map.before.shortcuts} between holders of one key, ${map.before.wrongAccepted} wrong; now ${map.now.trueAccepted} true, ${map.now.shortcuts} between holders of one key, ${map.now.wrongAccepted} wrong, ${map.now.wrongRejected} wrong rejected, ${map.now.trueRejected} right rejected, ${map.now.heldTrue ?? 0} true and ${map.now.heldWrong ?? 0} wrong waiting for a person's word, ${map.now.untested} untested`);
    // --links-only: the links measured, no scan and no questions asked (no Ask tokens spent).
    const linksOnly = process.argv.includes('--links-only');
    // --repeat N: each question asked N times; right only when right every time (D413: the same answer every time).
    const repeat = Math.max(1, Number(arg('repeat') ?? 1));
    // D414: the scan, unprompted, scored against the planted problems.
    const scanned = process.argv.includes('--no-scan') || linksOnly ? undefined : await scan(silo, rendering, new Map(connected.map((c) => [c.system, c.connectionId])));
    if (scanned !== undefined) {
      console.log(`  the scan: ${scanned.found.length} of ${PLANTED.length} planted problems found (${scanned.found.map((f) => `${f.problem}, by ${f.by}`).join('; ') || 'none'}); missed: ${scanned.missed.join('; ') || 'none'}; ${scanned.others.length} other findings`);
    }
    const asked: Asked[] = [];
    for (const { question: q, truth } of linksOnly ? [] : questionsOf.filter((x) => only === undefined || only.includes(x.question.id))) {
      const attempts: Asked[] = [];
      for (let i = 0; i < repeat; i++) attempts.push(await ask(silo, q, rendering, truth));
      const wrong = attempts.find((x) => x.verdict !== 'right');
      const rightTimes = attempts.filter((x) => x.verdict === 'right').length;
      const a: Asked = { ...(wrong ?? attempts[0]!), ...(repeat > 1 ? { rightTimes, attempts: repeat } : {}) };
      asked.push(a);
      console.log(`  ${a.id} ${a.verdict.padEnd(14)} ${repeat > 1 ? `${rightTimes}/${repeat} ` : ''}${String(a.seconds).padStart(5)}s  ${a.ask}${a.why.length ? `\n        ${a.why.join('; ')}` : ''}`);
    }
    const at = new Date().toISOString();
    const run = { company: COMPANY, rendering: renderingName, at, origin, organisation: account.organisation.slug, steps, leftForReview: connected.reduce((n, c) => n + c.leftForReview, 0), connected, questions, scanned, understanding: u, map, asked };
    mkdirSync(OUT, { recursive: true });
    const stem = path.join(OUT, `${at.slice(0, 16).replace(/[:T]/g, '-')}-${BENCH.key === 'harrowgate' ? '' : `${BENCH.key}-`}${renderingName}`);
    writeFileSync(`${stem}.json`, JSON.stringify(run, null, 1));
    writeFileSync(`${stem}.md`, markdown(run));
    const right = asked.filter((a) => a.verdict === 'right').length;
    console.log(`\n${right} of ${asked.length} right. Report: ${stem}.md`);
  } finally {
    server?.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!existsSync(ACCOUNTS)) {
    console.error(`No ${ACCOUNTS}: make it (accounts.benchmark.ts) and start the Silo with SILO_TRY_ACCOUNTS_FILE naming it.`);
    process.exit(1);
  }
  await main();
}
