// The capability tests (ENG-621; docs/siloCapabilityTests.doc.md): does Silo achieve eight business objectives, each
// asked for in one sentence, in a company it has never seen? Against a running test Silo (npm run try on 4100, started
// with SILO_TRY_ACCOUNTS_FILE=tests/tryData.local/capability/accounts.json), in a fresh organisation:
//
//   1. Connects the company's three systems as a person does (address and token; Silo's probe, tests, confirmation, types).
//   2. Starts an AI FDE engagement with a token budget and asks for each objective in its sentence, answering the AI FDE's
//      questions as a person who trusts its suggestions, asking for the build, confirming its figures and accepting what
//      it proposes, through the same calls Silo's pages make.
//   3. Waits for the Silo to be restarted without its model (tests/tryData.local/capability/waiting.json says so; the
//      operator writes restarted.json once it is back), then operates the company for fourteen simulated days: each day
//      the company moves on, everything Silo scheduled is run once, approvals Silo asks for are decided as the person
//      would, and the evidence is gathered. Day 10 waits for another restart.
//   4. Judges each objective (judges.capability.ts) and writes the results to tests/tryData.local/capability/.
//
//   node tests/capability/run.capability.ts [--origin http://localhost:4100] [--org cap-1] [--objectives 1,2,…]
//     [--budget 4000000] [--pounds 60] [--days 14] [--port 21970] [--build-only]
// Each organisation takes one run: its systems are connected once (node tests/capability/accounts.capability.ts adds more).

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ACCOUNTS, OUT, readCapabilityAccounts } from './accounts.capability.ts';
import { advance, createCompany, DAYS, DISTURBANCES, type Company } from './company.capability.ts';
import { OBJECTIVES, type Check, type Evidence } from './judges.capability.ts';
import { manifestOf, serveSystems, SYSTEM_NAMES, SYSTEMS, tokenOf, type SystemKey } from './systems.capability.ts';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const origin = arg('origin') ?? 'http://localhost:4100';
const objectives = (arg('objectives') ?? '1,2,3,4,5,6,7,8').split(',').map(Number).filter((n) => OBJECTIVES[n] !== undefined);
const budget = Number(arg('budget') ?? 4_000_000);
/** The most the run may spend at the model provider, in pounds: the engagement pauses when it is reached. */
const pounds = arg('pounds') ?? '60';
const days = Number(arg('days') ?? DAYS);
const port = Number(arg('port') ?? 21970);
const buildOnly = process.argv.includes('--build-only');
const WAITING = path.join(OUT, 'waiting.json');
const RESTARTED = path.join(OUT, 'restarted.json');

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (line: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

class Silo {
  cookie = '';
  private readonly who: { slug: string; email: string; password: string };
  constructor(who: { slug: string; email: string; password: string }) { this.who = who; }
  async signIn(): Promise<void> {
    for (let i = 0; ; i++) {
      const r = await fetch(`${origin}/api/v1/sessions`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-silo-csrf': '1', origin },
        body: JSON.stringify({ organisationSlug: this.who.slug, email: this.who.email, password: this.who.password }),
      }).catch(() => undefined);
      if (r?.status === 201) {
        this.cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
        return;
      }
      if (i > 60) throw new Error(`sign-in to ${this.who.slug} refused: ${r?.status} ${await r?.text()}`);
      await sleep(5_000);
    }
  }
  async call(method: string, route: string, body?: unknown, timeoutMs = 120_000): Promise<{ status: number; body: Json }> {
    const r = await fetch(`${origin}/api${route}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-silo-csrf': '1', origin, cookie: this.cookie, ...(method === 'GET' ? {} : { 'idempotency-key': crypto.randomUUID() }) },
      body: body === undefined ? null : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    }).catch((e: Error) => ({ status: 0, json: async () => ({ error: e.message }) }) as unknown as globalThis.Response);
    return { status: r.status, body: await r.json().catch(() => null) };
  }
  async must(label: string, method: string, route: string, body?: unknown, timeoutMs?: number): Promise<Json> {
    const r = await this.call(method, route, body, timeoutMs);
    if (r.status < 200 || r.status >= 300) throw new Error(`${label}: ${r.status} ${JSON.stringify(r.body).slice(0, 800)}`);
    return r.body;
  }
}

// --------------------------------------------------------------------------------------------------------- connecting

async function connect(silo: Silo, systemsOrigin: string): Promise<Record<SystemKey, string>> {
  const scopes = await silo.must('scopes', 'GET', '/v1/session/permitted-scopes?permission=connection.create');
  const list: Json[] = Array.isArray(scopes) ? scopes : scopes.scopes ?? scopes.items ?? [];
  let scope = list.find((s: Json) => s.parentId === null || s.parentScopeId === null) ?? list[0];
  if (scope === undefined) {
    const types = await silo.must('scope types', 'GET', '/v1/admin/scope-types');
    const typeId = types.scopeTypes?.[0]?.id ?? (await silo.must('scope type', 'POST', '/v1/admin/scope-types', { name: 'Team' })).id;
    scope = await silo.must('scope', 'POST', '/v1/admin/scopes', { name: 'Operations', scopeTypeId: typeId });
  }
  const ids = {} as Record<SystemKey, string>;
  for (const system of SYSTEMS) {
    const name = SYSTEM_NAMES[system];
    const connector = await silo.must('connector', 'POST', '/v1/connect/connectors', { slug: `ferrand-${system}`, name, provider: name, sourceRoute: 'visual' });
    await silo.must('version', 'POST', `/v1/connect/connectors/${connector.id}/versions`, { document: manifestOf(system, systemsOrigin) });
    let c = await silo.must('connection', 'POST', '/v1/connect/connections', { connectorId: connector.id, name, owningScopeId: scope.id ?? scope.scopeId });
    await silo.must('secrets', 'POST', `/v1/connect/connections/${c.id}/secrets`, { values: { token: tokenOf(system) } });
    c = await silo.must('probe', 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'probe', version: c.version });
    const run = await silo.must('tests', 'POST', '/v1/connect/conformance-runs', { connectionId: c.id, classes: ['read', 'pagination', 'error'], trigger: 'manual' });
    for (let i = 0; i < 120 && !(await silo.call('GET', `/v1/connect/conformance-runs/${run.id}`)).body?.completedAt; i++) await sleep(2_000);
    c = await silo.must('confirm', 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'confirm', version: c.version });
    c = await silo.must('activate', 'POST', `/v1/connect/connections/${c.id}/status`, { move: 'activate', version: c.version });
    const derived = await silo.call('POST', '/v1/ontology/automatic-derivations', { connectionId: c.id }, 600_000);
    log(`  ${name}: connected; types ${derived.status >= 300 ? `failed ${derived.status}` : derived.body?.outcome}`);
    ids[system] = c.id;
  }
  return ids;
}

// ------------------------------------------------------------------------------------------------------ the AI FDE

interface Built {
  objective: number; useCaseId: string | null; stage: 'not_described' | 'described' | 'compiled' | 'built' | 'accepted';
  status: string; failure: string | null; plan: Json; pieces: Json[]; questions: { question: string; answer: unknown }[];
  figures: { measure: string; value: unknown }[]; accepted: number; refused: string[]; seconds: number;
}

/** The answer a person who trusts Silo's suggestions gives: the first option, yes, the sentence's own figure, or "as you suggest". */
function answerFor(q: Json, sentence: string): unknown {
  if (q.answerKind === 'yes_no') return true;
  if (q.answerKind === 'choice' && Array.isArray(q.options) && q.options.length > 0) return q.options[0];
  if (q.answerKind === 'number') {
    if (q.figure?.value !== undefined && typeof q.figure.value === 'number') return q.figure.value;
    // A person gives the figure they said, where it is the one asked for; a sensible span of days; else one.
    const percent = /(\d+(?:\.\d+)?)\s*%/.exec(sentence);
    if (percent !== null && /%|percent|margin|threshold|floor/i.test(`${q.question} ${q.purpose ?? ''}`)) return Number(percent[1]);
    if (/\bdays?\b/i.test(q.question)) return 30;
    if (/\bweeks?\b/i.test(q.question)) return /three weeks/i.test(sentence) ? 3 : 4;
    return 1;
  }
  return 'As you suggest.';
}

async function untilSettled(silo: Silo, useCaseId: string, settled: readonly string[], minutes = 20): Promise<Json> {
  for (let i = 0; i < minutes * 12; i++) {
    const u = (await silo.call('GET', `/v1/fde/use-cases/${useCaseId}`)).body;
    if (u !== null && settled.includes(u.status)) return u;
    await sleep(5_000);
  }
  return (await silo.call('GET', `/v1/fde/use-cases/${useCaseId}`)).body;
}

async function build(silo: Silo, engagementId: string, objective: number): Promise<Built> {
  const sentence = OBJECTIVES[objective]!.sentence;
  const started = Date.now();
  const built: Built = { objective, useCaseId: null, stage: 'not_described', status: 'none', failure: null, plan: null, pieces: [], questions: [], figures: [], accepted: 0, refused: [], seconds: 0 };
  const described = await silo.call('POST', `/v1/fde/engagements/${engagementId}/use-cases`, { description: sentence });
  if (described.status >= 300) {
    built.failure = `describing it was refused: ${described.status} ${JSON.stringify(described.body).slice(0, 300)}`;
    return built;
  }
  built.useCaseId = described.body.id;
  built.stage = 'described';
  let u = await untilSettled(silo, built.useCaseId!, ['asking', 'ready', 'failed', 'abandoned', 'presented']);
  // Questions before the build, answered as a trusting person would, until it is ready.
  for (let round = 0; round < 5 && u?.status === 'asking'; round++) {
    for (const q of (u.questions ?? []).filter((x: Json) => x.status === 'open' && x.phase === 'before_build')) {
      const answer = answerFor(q, sentence);
      built.questions.push({ question: q.question, answer });
      await silo.call('POST', `/v1/fde/use-case-questions/${q.id}/answer`, { answer });
    }
    u = await untilSettled(silo, built.useCaseId!, ['asking', 'ready', 'failed', 'abandoned', 'presented'], 5);
  }
  built.plan = u?.plan ?? null;
  if (u?.status !== 'ready') {
    built.status = u?.status ?? 'unknown';
    built.failure = u?.failure ?? `it stopped at ${built.status} before it could be built`;
    built.seconds = Math.round((Date.now() - started) / 1000);
    return built;
  }
  built.stage = 'compiled';
  const asked = await silo.call('POST', `/v1/fde/use-cases/${built.useCaseId}/builds`, {});
  if (asked.status >= 300) built.failure = `the build was refused: ${asked.status} ${JSON.stringify(asked.body).slice(0, 300)}`;
  // The figures it computed, confirmed as right (the judges compare them with the company's).
  for (let round = 0; round < 5; round++) {
    u = await untilSettled(silo, built.useCaseId!, ['confirming', 'presented', 'failed', 'abandoned', 'ready'], 30);
    if (u?.status !== 'confirming') break;
    for (const q of (u.questions ?? []).filter((x: Json) => x.status === 'open' && x.phase === 'figure')) {
      built.figures.push({ measure: q.figure?.measure ?? q.question, value: q.figure?.value ?? null });
      await silo.call('POST', `/v1/fde/use-case-questions/${q.id}/answer`, { answer: q.answerKind === 'yes_no' ? true : answerFor(q, sentence) });
    }
  }
  built.status = u?.status ?? 'unknown';
  built.pieces = u?.pieces ?? [];
  if (built.status !== 'presented') {
    built.failure ??= u?.failure ?? `the build ended at ${built.status}`;
    built.seconds = Math.round((Date.now() - started) / 1000);
    return built;
  }
  built.stage = 'built';
  for (const piece of built.pieces.filter((p: Json) => p.proposalId != null)) {
    const decided = await silo.call('POST', `/v1/fde/proposals/${piece.proposalId}/decision`, { decision: 'accept' }, 300_000);
    if (decided.status < 300) built.accepted += 1;
    else built.refused.push(`${piece.kind} ${piece.name ?? ''}: ${decided.status} ${JSON.stringify(decided.body).slice(0, 200)}`);
  }
  if (built.accepted > 0) built.stage = 'accepted';
  built.seconds = Math.round((Date.now() - started) / 1000);
  return built;
}

// ------------------------------------------------------------------------------------------------------- operating

async function waitForRestart(reason: string): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const since = Date.now();
  writeFileSync(WAITING, JSON.stringify({ reason, since: new Date(since).toISOString() }, null, 1));
  log(`waiting: ${reason} (write ${RESTARTED} once the Silo is back)`);
  while (!(existsSync(RESTARTED) && statSync(RESTARTED).mtimeMs > since)) await sleep(5_000);
  rmSync(WAITING, { force: true });
  log('the Silo is back');
}

/** Each simulated day: run once everything Silo scheduled, decide what it asks a person to approve. */
async function runSchedules(silo: Silo): Promise<{ pipelines: number; crons: number; approvals: number; runs: Json[] }> {
  const runs: Json[] = [];
  const pipelines = ((await silo.call('GET', '/v1/pipelines')).body?.pipelines ?? []) as Json[];
  let p = 0;
  for (const pipe of pipelines.filter((x) => x.schedule != null && x.archivedAt == null)) {
    const r = await silo.call('POST', `/v1/pipelines/${pipe.id}/runs`, {}, 600_000);
    p += 1;
    runs.push({ pipeline: pipe.name, status: r.status, run: r.body });
  }
  const crons = ((await silo.call('GET', '/v1/crons')).body?.crons ?? []) as Json[];
  let k = 0;
  for (const cron of crons.filter((x) => x.status === 'active' || x.paused === false || x.pausedAt == null)) {
    const r = await silo.call('POST', `/v1/crons/${cron.id}/runs`, {});
    k += 1;
    runs.push({ cron: cron.name, status: r.status, run: r.body });
  }
  // The person approves what Silo asks them to (a governed change still needs them): counted, never skipped.
  await sleep(15_000);
  let a = 0;
  const inbox = ((await silo.call('GET', '/v1/actions/approvals?forMe=true')).body?.chains ?? []) as Json[];
  for (const chain of inbox) {
    const r = await silo.call('POST', `/v1/actions/approvals/${chain.id}/decisions`, { decision: 'approved', diffHash: chain.diffHash, ...(chain.irreversible ? { confirmIrreversible: true } : {}) });
    if (r.status < 300) a += 1;
  }
  return { pipelines: p, crons: k, approvals: a, runs };
}

async function gather(silo: Silo, day: number, seen: Set<string>, e: Evidence): Promise<void> {
  const notes = ((await silo.call('GET', '/v1/notifications?limit=200')).body?.notifications ?? []) as Json[];
  for (const n of notes.filter((x) => !seen.has(`n:${x.id}`))) {
    seen.add(`n:${n.id}`);
    e.notifications.push({ day, title: String(n.title ?? n.kind ?? ''), body: String(n.body ?? n.summary ?? JSON.stringify(n.detail ?? n.payload ?? '')) });
  }
  const findings = ((await silo.call('GET', '/v1/recognition/findings?limit=200')).body?.findings ?? []) as Json[];
  for (const f of findings.filter((x) => !seen.has(`f:${x.id}`))) {
    seen.add(`f:${f.id}`);
    e.findings.push({ day, title: String(f.title ?? f.type ?? ''), detail: JSON.stringify(f.properties ?? f.summary ?? f) });
  }
}

async function apps(silo: Silo): Promise<Evidence['apps']> {
  const list = ((await silo.call('GET', '/v1/studio/apps')).body?.apps ?? []) as Json[];
  const out: Evidence['apps'] = [];
  for (const app of list) {
    const pubs = ((await silo.call('GET', `/v1/studio/apps/${app.id}/publications`)).body?.publications ?? []) as Json[];
    const opened = await silo.call('GET', `/v1/studio/apps/${app.id}/open`);
    out.push({ name: String(app.name), published: pubs.some((x) => x.withdrawnAt == null), shown: JSON.stringify(opened.body ?? '').slice(0, 200_000) });
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------ main

async function main(): Promise<void> {
  const accounts = readCapabilityAccounts();
  const slug = arg('org') ?? accounts[0]?.organisation.slug;
  const account = accounts.find((a) => a.organisation.slug === slug);
  if (account === undefined) throw new Error(`no capability organisation ${slug} in ${ACCOUNTS} (node tests/capability/accounts.capability.ts)`);
  const company: Company = createCompany();
  const systems = await serveSystems(company, port);
  const silo = new Silo({ slug: account.organisation.slug, email: account.person.email, password: account.person.password });
  const startedAt = new Date().toISOString();
  log(`capability tests in ${slug} on ${origin}; the company's systems at ${systems.origin}`);
  await silo.signIn();
  await connect(silo, systems.origin);

  const engagement = await silo.must('engagement', 'POST', '/v1/fde/engagements', {
    name: 'Running the business from Silo', goals: 'Build what the operations team asks for, from the systems now connected.', engagementClass: 'standard', tokenBudget: budget, providerCostBudget: pounds,
  });
  log(`engagement ${engagement.id}, budget ${budget} tokens and £${pounds}`);
  const built: Built[] = [];
  for (const n of objectives) {
    log(`objective ${n}: ${OBJECTIVES[n]!.title}`);
    const b = await build(silo, engagement.id, n).catch((e: Error) => ({ objective: n, failure: e.message, stage: 'not_described' }) as Built);
    built.push(b);
    log(`  reached ${b.stage}${b.failure ? `: ${b.failure}` : ''}; ${b.pieces?.length ?? 0} pieces, ${b.accepted ?? 0} accepted`);
  }
  const metricsAfterBuild = (await silo.call('GET', `/v1/fde/engagements/${engagement.id}/metrics`)).body;

  // Only what Silo did while operating counts: writes while setting up and building (a connection earning its writes
  // tests them on the system) are reported, not judged.
  const evidence: Evidence = { writes: [], notifications: [], findings: [], figures: {}, apps: [], outputs: [], modelCalls: 0, audited: 0 };
  for (const b of built) evidence.figures[b.objective] = b.figures ?? [];
  const daysRun: Json[] = [];
  if (!buildOnly) {
    await waitForRestart('restart the Silo without its model (no SILO_TRY_CLAUDE_KEY_FILE or SILO_TRY_VERTEX_PROJECT): the AI is off while operating');
    await silo.signIn();
    const seen = new Set<string>();
    await gather(silo, 0, seen, evidence);
    for (let d = 1; d <= days; d++) {
      advance(company);
      if (d === DISTURBANCES.restart.day) {
        await waitForRestart(`day ${d}: restart the Silo (still without its model)`);
        await silo.signIn();
      }
      const ran = await runSchedules(silo);
      await sleep(10_000);
      await gather(silo, d, seen, evidence);
      for (const r of ran.runs) evidence.outputs.push({ day: d, pipeline: String(r.pipeline ?? r.cron ?? ''), text: JSON.stringify(r.run ?? '').slice(0, 20_000) });
      daysRun.push({ day: d, pipelines: ran.pipelines, crons: ran.crons, approvals: ran.approvals, writes: systems.writes.filter((w) => w.day === d).length });
      log(`day ${d}: ${ran.pipelines} pipelines and ${ran.crons} Crons run, ${ran.approvals} approvals, ${systems.writes.filter((w) => w.day === d).length} writes`);
    }
    evidence.apps = await apps(silo);
  }
  evidence.writes = systems.writes.filter((w) => w.day >= 1);
  const metricsAfterRun = (await silo.call('GET', `/v1/fde/engagements/${engagement.id}/metrics`)).body;

  const results = built.map((b) => {
    const checks: Check[] = buildOnly ? [] : OBJECTIVES[b.objective]!.judge(company, evidence, 0);
    const passed = checks.length > 0 && checks.every((c) => c.verdict === 'passed');
    return { ...b, title: OBJECTIVES[b.objective]!.title, sentence: OBJECTIVES[b.objective]!.sentence, checks, achieved: passed };
  });
  const run = {
    startedAt, finishedAt: new Date().toISOString(), origin, organisation: slug, engagementId: engagement.id, budget, days: buildOnly ? 0 : days,
    tokens: { afterBuild: metricsAfterBuild, afterRun: metricsAfterRun }, daysRun, writes: systems.writes, results,
  };
  mkdirSync(OUT, { recursive: true });
  const stamp = startedAt.replace(/[:T]/g, '-').slice(0, 16);
  writeFileSync(path.join(OUT, `${stamp}.json`), JSON.stringify(run, null, 1));
  writeFileSync(path.join(OUT, `${stamp}.md`), markdown(run));
  log(`results in ${path.join(OUT, `${stamp}.md`)}`);
  await systems.close();
  process.exit(0);
}

function markdown(run: Json): string {
  const lines = [`# Capability tests, ${run.startedAt.slice(0, 16).replace('T', ' ')}`, '', `${run.origin}, organisation ${run.organisation}, ${run.days} simulated days, budget ${run.budget} tokens.`, ''];
  lines.push('| # | Objective | Reached | Achieved | Checks passed |', '|---|---|---|---|---|');
  for (const r of run.results) {
    const passed = (r.checks ?? []).filter((c: Check) => c.verdict === 'passed').length;
    lines.push(`| ${r.objective} | ${r.title} | ${r.stage} | ${r.achieved ? 'yes' : 'no'} | ${passed} of ${(r.checks ?? []).length} |`);
  }
  for (const r of run.results) {
    lines.push('', `## ${r.objective}. ${r.title}`, '', `"${r.sentence}"`, '', `Reached: ${r.stage}${r.failure ? `. ${r.failure}` : ''}.`);
    if (r.plan?.summary) lines.push('', `Plan: ${r.plan.summary}`);
    if ((r.plan?.gaps ?? []).length > 0) lines.push('', 'Gaps it named:', ...r.plan.gaps.map((g: Json) => `- ${typeof g === 'string' ? g : g.gap ?? g.what ?? JSON.stringify(g)}`));
    if ((r.pieces ?? []).length > 0) lines.push('', 'Pieces:', ...r.pieces.map((p: Json) => `- ${p.kind}: ${p.name ?? p.summary ?? ''} (${p.proposalStatus ?? 'no proposal'})`));
    if ((r.checks ?? []).length > 0) lines.push('', 'Checks:', ...r.checks.map((c: Check) => `- ${c.verdict}: ${c.check}${c.detail ? `. ${c.detail}` : ''}`));
  }
  return `${lines.join('\n')}\n`;
}

await main();
