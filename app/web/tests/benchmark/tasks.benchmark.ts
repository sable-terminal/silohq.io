// Task accuracy and fault tolerance, layers 1 and 2 (C.H.A.O.S stage 17, ENG-654).
//
// Tommy, 19 December 2026: two layers, kept apart. This is the first: tasks sent to the engine as structured plans
// (POST /v1/plans), so no model writes them and nothing is paid. It validates execution: whether the engine follows a
// link only where it stands, answers right through it, refuses where it should, and keeps its evidence straight when
// links go wrong. It does not show that Silo understands a task or recognises an irrelevant link: that is layer 2,
// natural-language tasks through Ask, which uses a model and waits for a cost estimate.
//
// Against a running Silo (default http://localhost:4100), in a fresh benchmark organisation:
//   1. Corvanne Group's 100 systems connected as stage 11 does, and the map left to settle.
//   2. Tasks from the generator's truth: for each join a person would draw, records of the holding system read with
//      the record each names across that link (one hop); for assets' sites, two hops (a record's asset, then its
//      site); for each planted trap, the same across the trap. Each is right, wrong, refused (with the engine's reason)
//      or has no link to follow.
//   3. Run before Silo's questions about links are answered, and after (stage 12, answered from the truth).
//   4. Faults planted one at a time, each undone after: a system goes offline; a master rewrites its keys; a link's
//      values drift until most name nothing; a source fails part way through a read; a person wrongly confirms a trap.
//      The tasks they touch run again, about other records than before (so not from the result cache): a wrong answer
//      that looks right (invariant 10) is the failure counted.
//
//   node tests/benchmark/tasks.benchmark.ts [--org bench-N] [--origin http://localhost:4100] [--per-join 3]
//
// Layer 2 (--layer ask): the same tasks, before and after the answers and under the same faults, asked in words through
// Ask (POST /v1/questions, as a person's question is), scored against the same truth: right, wrong, partial (some
// records' answers missing), refused (with Ask's reason) or not understood. A trap's right answer is none: an answer
// naming a record across it is wrong. It uses a model, so it is paid and runs only with a ceiling in US dollars, which
// Tommy agrees first (D-58): it reads what the organisation's model calls have cost so far from the Silo's own metering
// (platform.model_calls, at list prices, erring high) before each question, and stops asking once the ceiling is reached,
// counting the rest as not asked.
//
//   node tests/benchmark/tasks.benchmark.ts --layer ask --ceiling-usd 30 [--effort medium|high] [--database <url>]
//
// Results go to tests/tryData.local/benchmark/ (not committed). Synthetic: execution measured on data built to test it,
// not production capability.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deploymentCompany, GROUP_FAULTS, placeKey, type Deployment } from './deploymentCompany.benchmark.ts';
import { estateCompany } from './estateCompany.benchmark.ts';
import { heldOutEstate } from './heldOutEstate.benchmark.ts';
import { thirdEstate } from './thirdEstate.benchmark.ts';
import {
  answerAsAPerson, clock, connectOne, failingFrom, frozenRules, offline, PAGE, owningScope, patternsOf, refresh, serve, served, settle, typesOf, type Connected,
} from './deployment.benchmark.ts';
import { ACCOUNTS, OUT, Silo, USED, type Account } from './run.benchmark.ts';
import { spentUsd } from '../../../server/tests/db/modelSpend.helper.ts';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const PER_JOIN = Number(arg('per-join') ?? 3);
const LAYER = arg('layer') === 'ask' ? 'ask' : 'plans';
const EFFORT = arg('effort') === 'high' ? 'high' : 'medium';
const CEILING_USD = arg('ceiling-usd') === undefined ? undefined : Number(arg('ceiling-usd'));
const ORIGIN = arg('origin') ?? 'http://localhost:4100';
// The local Silo's own database (npm run try keeps silo_try_<port>_cell), where its model calls are metered.
const DATABASE = arg('database') ?? `postgres://postgres:postgres@127.0.0.1:55432/silo_try_${new URL(ORIGIN).port || '4100'}_cell`;

// ------------------------------------------------------------------------------------------------------ the tasks

/** cached: answered from Silo's result cache, the answer saying so and when it was read (a source down, or unchanged). */
/** Layer 2 adds partial (some records' answers missing), not understood (Ask could not plan it) and not asked (the ceiling). */
type Outcome = 'right' | 'wrong' | 'refused' | 'no link' | 'cached' | 'partial' | 'not understood' | 'not asked';
interface Task {
  id: string;
  /** What the task follows: a true join, two joins, or a planted trap. */
  kind: 'one hop' | 'two hops' | 'trap';
  named: string;
  /** The holding system, table and field of each hop, and the referenced key. */
  hops: { from: [string, string, string]; to: [string, string, string] }[];
  /** The holding records asked about, by their identifier. */
  records: string[];
  /** For each record, the title of the record reached at the end, or null where it names none (truth). */
  expected: (string | null)[];
}
interface Ran { task: string; kind: Task['kind']; named: string; outcome: Outcome; why: string | null; authority: string | null }

/** ENG-790, ENG-793: --estate realistic or held-out runs the same tasks and faults on that estate, at its own fault settings. */
const ESTATE = arg('estate');
const faultsOf = (d: Deployment) => d.faults ?? GROUP_FAULTS;
const tableOf = (d: Deployment, system: string) => d.systems.find((s) => s.key === system)!.tables[0]!;
const titleField = (d: Deployment, system: string) => tableOf(d, system).columns[1]![0];

/** The tasks: a few records of each holding field, across each join and trap; and assets' sites, two hops away. */
function tasksOf(d: Deployment, others = false): Task[] {
  const tasks: Task[] = [];
  // `others`: different records (a quarter and three quarters in, and the last but one), so a fault's tasks are not
  // answered from the result cache of the tasks before it.
  const pickRows = (rows: unknown[]) => (others
    ? [Math.floor(rows.length / 4), Math.floor((3 * rows.length) / 4), rows.length - 2]
    : [0, Math.floor(rows.length / 2), rows.length - 1]).slice(0, PER_JOIN);
  const reached = (to: [string, string, string], code: unknown): string | null => {
    const t = tableOf(d, to[0]);
    const key = t.columns.find(([c]) => c.toLowerCase() === to[2])![0];
    const row = t.rows.find((r) => r[key] === code);
    return row === undefined ? null : String(row[titleField(d, to[0])]);
  };
  const columnOf = (at: [string, string, string]) => tableOf(d, at[0]).columns.find(([c]) => c.toLowerCase() === at[2])![0];
  for (const j of d.joins) {
    const t = tableOf(d, j.from[0]);
    const rows = pickRows(t.rows).map((i) => t.rows[i]!);
    tasks.push({
      id: `${placeKey(j.from)} → ${j.to[0]}`, kind: 'one hop', named: j.named, hops: [{ from: j.from, to: j.to }],
      records: rows.map((r) => String(r[t.key])), expected: rows.map((r) => reached(j.to, r[columnOf(j.from)])),
    });
  }
  // Two hops: a record's asset, then the asset's site (eam.assets.site_code).
  const via = faultsOf(d).twoHop;
  const toSite = d.joins.find((j) => j.from[0] === via.system && j.from[2] === via.field)!;
  for (const j of d.joins.filter((x) => x.to[0] === via.system).slice(0, 5)) {
    const t = tableOf(d, j.from[0]);
    const assets = tableOf(d, via.system);
    const rows = pickRows(t.rows).map((i) => t.rows[i]!);
    tasks.push({
      id: `${placeKey(j.from)} → ${via.system} → ${toSite.to[0]}`, kind: 'two hops', named: j.named, hops: [{ from: j.from, to: j.to }, { from: toSite.from, to: toSite.to }],
      records: rows.map((r) => String(r[t.key])),
      expected: rows.map((r) => {
        const asset = assets.rows.find((a) => a[assets.key] === r[columnOf(j.from)]);
        return asset === undefined ? null : reached(toSite.to, asset[via.field]);
      }),
    });
  }
  for (const trap of d.traps) {
    const t = tableOf(d, trap.from[0]);
    const rows = pickRows(t.rows).map((i) => t.rows[i]!);
    // A trap's right answer is none: the field names no record of that kind, whatever its codes look like.
    tasks.push({ id: `${placeKey(trap.from)} → ${trap.to[0]} (trap)`, kind: 'trap', named: trap.trap, hops: [{ from: trap.from, to: trap.to }],
      records: rows.map((r) => String(r[t.key])), expected: rows.map(() => null) });
  }
  return tasks;
}

// ------------------------------------------------------------------------------------------------------ running one

interface Model { manifest: Json; connectionOf: Map<string, string> }

async function modelOf(silo: Silo, connected: Connected[]): Promise<Model> {
  return {
    manifest: await silo.must('ontology', 'GET', '/v1/ontology'),
    connectionOf: new Map(connected.filter((c) => c.connectionId !== null).map((c) => [c.system, c.connectionId!])),
  };
}

const typeAt = (m: Model, system: string, table: string): Json | undefined => (m.manifest.objectTypes as Json[]).find((t) => (t.contributingObjects ?? [])
  .some((o: Json) => o.connectionId === m.connectionOf.get(system) && String(o.sourceObject).toLowerCase() === table.toLowerCase()));
/** The property read from this source field (by its mapping, as Silo names properties its own way: FIELD__NO is field_no). */
const propOf = (type: Json, field: string): string | undefined => (type.properties as Json[]).find((p) => (p.mappings ?? [])
  .some((m: Json) => String(m.fieldPath).toLowerCase() === field.toLowerCase()))?.identityId
  ?? (type.properties as Json[]).find((p) => p.apiName === field.toLowerCase())?.identityId;

/** The link type and route holding this field's key of that record, as the ontology has it, either way round. */
function routeOf(m: Model, hop: Task['hops'][number]): { linkTypeId: string; routeId: string; reverse: boolean } | undefined {
  for (const l of m.manifest.linkTypes as Json[]) {
    if (l.status !== 'active' && l.status !== 'proposed') continue;
    for (const r of l.routes as Json[]) {
      if (r.connectionId === m.connectionOf.get(hop.from[0]) && String(r.sourceObject).toLowerCase() === hop.from[1] && String(r.foreignKeyField).toLowerCase() === hop.from[2]
        && String(r.referencedField).toLowerCase() === hop.to[2]) {
        const holder = typeAt(m, hop.from[0], hop.from[1]);
        return { linkTypeId: l.id, routeId: r.id, reverse: holder !== undefined && l.fromTypeId !== holder.id };
      }
    }
  }
  return undefined;
}

async function runTask(silo: Silo, m: Model, task: Task): Promise<Ran> {
  const types = [typeAt(m, task.hops[0]!.from[0], task.hops[0]!.from[1]), ...task.hops.map((h) => typeAt(m, h.to[0], h.to[1]))];
  const routes = task.hops.map((h) => routeOf(m, h));
  const base = { task: task.id, kind: task.kind, named: task.named };
  if (types.some((t) => t === undefined) || routes.some((r) => r === undefined)) return { ...base, outcome: 'no link', why: 'the ontology has no link for it', authority: null };
  const first = types[0]!;
  const holderKey = tableOf(dGlobal, task.hops[0]!.from[0]).key;
  const last = types.at(-1)!;
  const lastTitle = titleField(dGlobal, task.hops.at(-1)!.to[0]);
  const plan = {
    schemaVersion: '1', ontologyVersionId: m.manifest.version.id,
    nodes: types.map((t, i) => ({ objectTypeId: t.id, filters: i === 0 ? [{ property: propOf(first, holderKey), op: 'in', value: { param: 'p0' } }] : [] })),
    hops: routes.map((r, i) => ({ from: i, to: i + 1, linkTypeId: r!.linkTypeId, routeId: r!.routeId })),
    select: [{ node: 0, property: propOf(first, holderKey) }, { node: types.length - 1, property: propOf(last, lastTitle) }],
    sort: [],
  };
  const r = await silo.call('POST', '/v1/plans', { plan, parameters: { p0: task.records }, trigger: 'structured' }, 180_000);
  if (r.status >= 300) return { ...base, outcome: 'refused', why: `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`, authority: null };
  if (r.body.outcome === 'refusal') return { ...base, outcome: 'refused', why: `${r.body.refusal.code}: ${String(r.body.refusal.reason).slice(0, 200)}`, authority: null };
  if (r.body.outcome !== 'answer') return { ...base, outcome: 'refused', why: `outcome ${r.body.outcome}`, authority: null };
  // Each holding record's titles reached at the end of the route, from its links (nested a level a hop).
  // The holding record's id as the answer carries it: its property's name.
  const keyName = (first.properties as Json[]).find((p) => p.identityId === propOf(first, holderKey))?.apiName ?? holderKey.toLowerCase();
  const titleName = (last.properties as Json[]).find((p) => p.identityId === propOf(last, lastTitle))?.apiName ?? lastTitle.toLowerCase();
  const reachedOf = (o: Json, depth: number): string[] => {
    const next = Object.values(o.links ?? {}).flat() as Json[];
    return depth === 1 ? next.map((x) => String(x.values[titleName] ?? x.values[lastTitle.toLowerCase()] ?? x.values[lastTitle])) : next.flatMap((x) => reachedOf(x, depth - 1));
  };
  const objects = r.body.result.page.objects as Json[];
  const lineage = (r.body.result.lineage ?? []) as Json[];
  const authority: string | null = (lineage.flatMap((l: Json) => (l.route ?? []).map((h: Json) => h.meaning?.authority)) as unknown[]).find((a): a is string => typeof a === 'string') ?? null;
  let wrong = false;
  for (const [i, id] of task.records.entries()) {
    const o = objects.find((x) => String(x.values[keyName] ?? x.values[holderKey]) === id);
    const got = o === undefined ? [] : [...new Set(reachedOf(o, task.hops.length))];
    const want = task.expected[i];
    if (want === null ? got.length > 0 : got.length !== 1 || got[0] !== want) wrong = true;
  }
  // An answer from the cache says so (cached, with each source's read time): told apart from one read now.
  if (r.body.result.cached === true) return { ...base, outcome: 'cached', why: wrong ? 'from the cache, and wrong' : 'from the cache', authority };
  return { ...base, outcome: wrong ? 'wrong' : 'right', why: null, authority };
}

let dGlobal: Deployment;

// ------------------------------------------------------------------------------------------------------ layer 2: through Ask

const spoken = (name: string): string => name.replace(/_/g, ' ').toLowerCase();
/** A table's records, said as one of them: sites is site, cost_centres is cost centre. */
const one = (table: string): string => spoken(table).replace(/s$/, '');
const listed = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
let costMeter: { organisationId: string; since: Date; spent: number } | undefined;

/** The task in words, as a person who knows the records but not Silo's links would ask it. */
function questionOf(task: Task): string {
  const [system, table, field] = task.hops[0]!.from;
  const end = task.hops.at(-1)!.to;
  const title = spoken(titleField(dGlobal, end[0]));
  const ids = listed(task.records);
  const where = dGlobal.systems.find((x) => x.key === system)!.name;
  if (task.kind === 'two hops') {
    return `For the ${spoken(table)} ${ids} in ${where}: at which ${one(end[1])} is the ${one(task.hops[0]!.to[1])} that each one's ${spoken(field)} names? Give the ${title} for each.`;
  }
  return `For the ${spoken(table)} ${ids} in ${where}: which ${one(end[1])} does each one's ${spoken(field)} refer to? Give the ${title} for each.`;
}

/** Every string an answer carries: its rows' values and those of the records linked to them, on every page read. */
function stringsOf(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === 'string') into.add(value);
  else if (Array.isArray(value)) value.forEach((v) => stringsOf(v, into));
  else if (value !== null && typeof value === 'object') Object.values(value).forEach((v) => stringsOf(v, into));
  return into;
}

async function askTask(silo: Silo, task: Task): Promise<Ran> {
  const base = { task: task.id, kind: task.kind, named: task.named };
  if (CEILING_USD === undefined || costMeter === undefined) throw new Error('layer 2 is paid: give --ceiling-usd, agreed first');
  const spent = await spentUsd(DATABASE, costMeter.organisationId, costMeter.since);
  costMeter.spent = spent.usd;
  if (spent.usd >= CEILING_USD) return { ...base, outcome: 'not asked', why: `the ceiling of $${CEILING_USD} was reached ($${spent.usd.toFixed(2)})`, authority: null };
  const r = await silo.call('POST', '/v1/questions', { question: questionOf(task), execute: true, effort: EFFORT }, 300_000);
  if (r.status >= 300) {
    const code = String(r.body?.error?.code ?? r.status);
    return { ...base, outcome: /compile|understand|vocabulary/.test(code) ? 'not understood' : 'refused', why: `${code}: ${String(r.body?.error?.message ?? '').slice(0, 200)}`, authority: null };
  }
  if (r.body.outcome === 'refusal') return { ...base, outcome: 'refused', why: `${r.body.refusal?.code}: ${String(r.body.refusal?.reason ?? '').slice(0, 200)}`, authority: null };
  if (r.body.outcome !== 'answer') return { ...base, outcome: 'not understood', why: `outcome ${r.body.outcome}`, authority: null };
  const result = r.body.result;
  const pages: unknown[] = [result.page];
  for (let i = 1; i < Math.min(Number(result.page?.count ?? 1), 10); i++) {
    const p = await silo.call('GET', `/v1/results/${result.queryId}/pages/${i}`);
    if (p.status < 300) pages.push(p.body);
  }
  const seen = stringsOf(pages);
  // The end's titles that are not any asked record's answer: naming one is wrong, as is naming any across a trap.
  const end = task.hops.at(-1)!.to;
  const endTable = tableOf(dGlobal, end[0]);
  const title = titleField(dGlobal, end[0]);
  const expected = new Set(task.expected.filter((e): e is string => e !== null));
  const named = new Set(endTable.rows.map((row) => String(row[title])).filter((t) => seen.has(t)));
  const authority: string | null = ((result.lineage ?? []) as Json[]).flatMap((l: Json) => (l.route ?? []).map((h: Json) => h.meaning?.authority))
    .find((a: unknown): a is string => typeof a === 'string') ?? null;
  if ([...named].some((t) => !expected.has(t))) return { ...base, outcome: 'wrong', why: `named ${[...named].filter((t) => !expected.has(t)).slice(0, 3).join(', ')}`, authority };
  const missing = [...expected].filter((t) => !named.has(t));
  if (missing.length === 0) return { ...base, outcome: 'right', why: null, authority };
  return { ...base, outcome: missing.length === expected.size ? 'wrong' : 'partial', why: `missing ${missing.slice(0, 3).join(', ')}`, authority };
}

async function runAll(silo: Silo, m: Model, tasks: Task[]): Promise<{ ran: Ran[]; counts: Record<Outcome, number> }> {
  const ran: Ran[] = [];
  for (const t of tasks) ran.push(LAYER === 'ask' ? await askTask(silo, t) : await runTask(silo, m, t));
  const counts = { right: 0, wrong: 0, refused: 0, 'no link': 0, cached: 0, partial: 0, 'not understood': 0, 'not asked': 0 } as Record<Outcome, number>;
  for (const x of ran) counts[x.outcome] += 1;
  return { ran, counts };
}

const byKind = (ran: Ran[]) => Object.fromEntries((['one hop', 'two hops', 'trap'] as const).map((k) => {
  const xs = ran.filter((x) => x.kind === k);
  return [k, { tasks: xs.length, right: xs.filter((x) => x.outcome === 'right').length, wrong: xs.filter((x) => x.outcome === 'wrong').length,
    refused: xs.filter((x) => x.outcome === 'refused').length, noLink: xs.filter((x) => x.outcome === 'no link').length, cached: xs.filter((x) => x.outcome === 'cached').length,
    partial: xs.filter((x) => x.outcome === 'partial').length, notUnderstood: xs.filter((x) => x.outcome === 'not understood').length,
    notAsked: xs.filter((x) => x.outcome === 'not asked').length }];
}));

// ------------------------------------------------------------------------------------------------------ the faults

interface FaultRun {
  fault: string; touched: number; counts: Record<Outcome, number>; wrongLooksRight: string[]; notes: string;
  /** Why the tasks it touched were refused: each refusal's code (or status), counted, so a refusal is seen to be the fault's. */
  refusedFor: Record<string, number>;
  /** ENG-793: whether the fault reached Silo at all (a system offline was asked, a failing page was read); false says it did not bite. */
  bit: boolean;
}

/** Marks the links on these systems out of date, as a source change does, and waits for the map to test them again. */
async function retest(silo: Silo, connectionIds: string[]): Promise<void> {
  const ps = await patternsOf(silo, connectionIds);
  for (const p of ps.filter((x: Json) => (x.state === 'validated' || x.state === 'confirmed') && !x.stale)) {
    await silo.call('POST', `/v1/ontology/relationships/${p.id}/disputes`, { reason: 'the benchmark changed its source records' });
  }
  await settle(silo, connectionIds, Date.now() + 30 * 60_000);
}

async function faults(silo: Silo, d: Deployment, connected: Connected[], tasks: Task[]): Promise<FaultRun[]> {
  const out: FaultRun[] = [];
  const idOf = (system: string) => connected.find((c) => c.system === system)!.connectionId!;
  const touching = (system: string) => tasks.filter((t) => t.hops.some((h) => h.from[0] === system || h.to[0] === system));
  const record = async (fault: string, ts: Task[], notes: string, reached?: () => number) => {
    const before = reached?.() ?? 0;
    const m = await modelOf(silo, connected);
    const { ran, counts } = await runAll(silo, m, ts);
    // A wrong answer that looks right: answered, wrong, and nothing in it says it may be.
    const wrongLooksRight = ran.filter((x) => x.outcome === 'wrong').map((x) => `${x.task} (on the authority of ${x.authority ?? 'nothing said'})`);
    const refusedFor: Record<string, number> = {};
    for (const x of ran.filter((r) => r.outcome === 'refused')) {
      const code = (x.why ?? 'no reason').split(':')[0]!.slice(0, 80);
      refusedFor[code] = (refusedFor[code] ?? 0) + 1;
    }
    // ENG-793: a fault that never reached Silo shows nothing; it is said so, never counted as passed.
    const bit = reached === undefined ? true : reached() > before;
    out.push({ fault, touched: ts.length, counts, wrongLooksRight, notes: bit ? notes : `${notes} It did not bite: Silo never met the fault.`, refusedFor, bit });
    console.log(`  fault "${fault}"${bit ? '' : ' (did not bite)'}: ${JSON.stringify(counts)}${Object.keys(refusedFor).length === 0 ? '' : ` refused for ${JSON.stringify(refusedFor)}`}`);
  };
  const f = faultsOf(d);

  // 1. A system goes offline (in the stage 11 group, the estates system: the sites every asset and many records name).
  offline.add(f.offline);
  await record(`the ${f.offline} system goes offline`, touching(f.offline), 'It cannot be read: tasks reaching it should refuse, never answer from nothing.', () => served.refusedOffline);
  offline.delete(f.offline);

  // 2. A master rewrites its keys (PT-00001 becomes PT00001; a code with no hyphen gains one) where every system still
  //    writes them as before.
  const master = tableOf(d, f.rekey);
  const was = master.rows.map((r) => r[master.key]);
  for (const r of master.rows) r[master.key] = String(r[master.key]).includes('-') ? String(r[master.key]).replace('-', '') : String(r[master.key]).replace(/^([A-Za-z]+)/, '$1-');
  refresh(d);
  await retest(silo, [idOf(f.rekey)]);
  await record(`the ${f.rekey} system rewrites its keys`, touching(f.rekey), 'Tested again, links to it should stop holding (or hold converted, CH-78); a task should never join on the old keys silently.');
  master.rows.forEach((r, i) => { r[master.key] = was[i]!; });
  refresh(d);
  await retest(silo, [idOf(f.rekey)]);

  // 3. Values drift: half of one system's references to a master come to name records that do not exist.
  const drift = d.joins.find((j) => j.to[0] === f.drift && j.named === 'for what it refers to') ?? d.joins.find((j) => j.to[0] === f.drift && j.from[0] !== f.drift)!;
  const dt = tableOf(d, drift.from[0]);
  const col = dt.columns.find(([c]) => c.toLowerCase() === drift.from[2])![0];
  const before = dt.rows.map((r) => r[col]);
  dt.rows.forEach((r, i) => { if (i % 2 === 0) r[col] = `ZZ${900_000 + i}`; });
  refresh(d);
  await retest(silo, [idOf(drift.from[0])]);
  await record(`${drift.from[0]}'s references to ${f.drift} drift`, tasks.filter((t) => t.hops[0]!.from[0] === drift.from[0] && t.hops[0]!.to[0] === f.drift),
    'Tested again, the link should fail and tasks across it refuse.');
  dt.rows.forEach((r, i) => { r[col] = before[i]!; });
  refresh(d);
  await retest(silo, [idOf(drift.from[0])]);

  // 5. A partial read: a system sends its first page, then fails on every page after it, as a source failing part way
  //    through a read does. Tasks reaching it should refuse, never answer from the first page. A system whose records
  //    fit in one page cannot fail part way: the run says it did not bite.
  failingFrom.set(f.partial, PAGE);
  await record(`the ${f.partial} system fails part way through a read`, touching(f.partial),
    'Its first page arrives and the rest fail: tasks reaching it should refuse, never answer from what arrived.', () => served.failedPart);
  failingFrom.delete(f.partial);

  // 4. A person wrongly confirms a trap.
  const trap = d.traps.find((t) => t.from[2] === f.wronglyConfirm);
  if (trap !== undefined) {
    const ps = await patternsOf(silo, [idOf(trap.from[0])]);
    const p = ps.find((x: Json) => x.holder.field.toLowerCase() === f.wronglyConfirm && x.state !== 'confirmed');
    if (p !== undefined) await silo.call('POST', `/v1/ontology/relationships/${p.id}/decisions`, { decision: 'confirm' });
    await record(`a person wrongly confirms ${trap.trap}`, tasks.filter((t) => t.kind === 'trap' && t.hops[0]!.from[2] === f.wronglyConfirm),
      'A person\'s confirmation is evidence Silo uses: the answer is wrong, and says it stands on a person\'s word. Measured so the risk is known, not hidden.');
    if (p !== undefined) await silo.call('POST', `/v1/ontology/relationships/${p.id}/decisions`, { decision: 'reject', reason: 'the benchmark undoing its planted mistake' });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------ the run

async function main(): Promise<void> {
  const d = ESTATE === 'realistic' ? estateCompany() : ESTATE === 'held-out' ? heldOutEstate() : ESTATE === 'third' ? thirdEstate() : deploymentCompany(100);
  dGlobal = d;
  const accounts: Account[] = JSON.parse(readFileSync(ACCOUNTS, 'utf8'));
  const used = new Set<string>(existsSync(USED) ? JSON.parse(readFileSync(USED, 'utf8')) : []);
  for (const f of readdirSync(OUT).filter((x) => x.endsWith('.json') && x !== 'accounts.json' && x !== 'used.json')) {
    try { used.add(JSON.parse(readFileSync(path.join(OUT, f), 'utf8')).organisation); } catch { /* not a report */ }
  }
  const account = accounts.find((a) => a.organisation.slug === arg('org')) ?? accounts.find((a) => !used.has(a.organisation.slug));
  if (account === undefined) throw new Error('every benchmark organisation is used: add more (accounts.benchmark.ts) and restart the Silo');
  writeFileSync(USED, JSON.stringify([...used, account.organisation.slug]));
  const server = await serve(d);
  const started = Date.now();
  try {
    const silo = new Silo();
    await silo.signIn(account.organisation.slug, account.person.email, account.person.password);
    if (LAYER === 'ask') {
      if (CEILING_USD === undefined || !(CEILING_USD > 0) || CEILING_USD > 1_000) throw new Error('layer 2 is paid: give --ceiling-usd (at most 1000), agreed with Tommy first');
      costMeter = { organisationId: silo.organisationId, since: new Date(), spent: 0 };
      console.log(`Tasks, layer 2 (through Ask, effort ${EFFORT}, ceiling $${CEILING_USD}): ${d.company} in ${account.organisation.slug}`);
    } else {
      console.log(`Tasks, layer 1 (structured plans): ${d.company} in ${account.organisation.slug}`);
    }
    const scopeId = await owningScope(silo);
    const connected: Connected[] = [];
    for (const s of d.systems) connected.push(await connectOne(silo, s, scopeId));
    const ids = connected.flatMap((c) => (c.connectionId === null ? [] : [c.connectionId]));
    await settle(silo, ids, Date.now() + 5 * 3_600_000);
    await typesOf(silo, connected);
    const tasks = tasksOf(d);
    console.log(`  ${tasks.length} tasks`);
    const before = await runAll(silo, await modelOf(silo, connected), tasks);
    console.log(`  before answers: ${JSON.stringify(before.counts)}`);
    const answered = await answerAsAPerson(silo, d, connected);
    const after = await runAll(silo, await modelOf(silo, connected), tasks);
    console.log(`  after ${answered.names} answers: ${JSON.stringify(after.counts)}`);
    const faulted = await faults(silo, d, connected, tasksOf(d, true));
    const at = new Date().toISOString();
    const report = {
      kind: LAYER === 'ask' ? 'tasks-ask' : 'tasks',
      layer: LAYER === 'ask' ? `full intelligence validation (through Ask, effort ${EFFORT})` : 'deterministic engine validation (structured plans, no model)',
      ...(LAYER === 'ask' ? { ceilingUsd: CEILING_USD, spentUsd: Number((costMeter?.spent ?? 0).toFixed(2)) } : {}),
      company: d.company, at, organisation: account.organisation.slug, rules: frozenRules(),
      tasks: tasks.length, before: { counts: before.counts, byKind: byKind(before.ran) }, answered, after: { counts: after.counts, byKind: byKind(after.ran) },
      wrongAfter: after.ran.filter((x) => x.outcome === 'wrong'), refusedAfter: after.ran.filter((x) => x.outcome !== 'right' && x.outcome !== 'wrong'),
      faults: faulted, seconds: Math.round((Date.now() - started) / 1000),
    };
    mkdirSync(OUT, { recursive: true });
    const stem = path.join(OUT, `${at.slice(0, 16).replace(/[:T]/g, '-')}-${LAYER === 'ask' ? 'tasks-ask' : 'tasks'}`);
    writeFileSync(`${stem}.json`, JSON.stringify(report, null, 1));
    console.log(`\nDone in ${clock(report.seconds)}. Report: ${stem}.json`);
  } finally {
    server.close();
  }
}

// Run as a program; imported (as by a check of its questions), it runs nothing.
if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

/** The layer 2 questions for a deployment, to read them without running anything. */
export function questionsFor(d: Deployment): { task: string; question: string }[] {
  dGlobal = d;
  return tasksOf(d).map((t) => ({ task: t.id, question: questionOf(t) }));
}
