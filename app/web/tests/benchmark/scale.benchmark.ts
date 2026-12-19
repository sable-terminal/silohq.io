// The million-entity benchmark (C.H.A.O.S stage 14, ENG-651), on this machine, isolated, with limits and an automatic
// abort. Tommy, 19 December 2026: no paid capacity; it must not compromise either working Silo (4000, 4100).
//
//   1. Isolation: Postgres, Redis and NATS of its own (app/server/docker-compose.scale.yml, project silo-scale, their own
//      ports, each with a memory and CPU ceiling), and a Silo of its own on port 4200 (its own databases, data folder and
//      service ports), started at low priority with a 3 GiB heap ceiling, serving the web app already built (no build racing
//      the others'). It spends no AI tokens: no model is configured for it.
//   2. The group: Corvanne Group's 100 systems (deploymentCompany.benchmark.ts) at a scale (six gives 1,006,440 records,
//      the group's shape unchanged), served from this process, every request counted.
//   3. Phases, each timed: connecting and making types, the map settling, Silo's questions about links answered as a
//      person would (stage 12), reading records with their links (query latency), and an incremental update (1% more
//      records in ten systems and the masters; their types made again, and the links on them tested again on use).
//   4. A watchdog every ten seconds records memory, CPU, storage and the other Silos' health, and aborts the run (this
//      Silo and this infrastructure only, nothing else) on any limit: disk free below 5 GiB, the Mac's memory pressure
//      critical or its free memory below 10%, swap grown by 4 GiB, this Silo above 6 GiB resident, one of its containers stopped or killed for memory,
//      a Silo that answered at the start no longer answering, or the time allowed ending.
//   5. The report (tests/tryData.local/benchmark/, not committed) gives each phase's time, the peaks and the samples,
//      source requests, storage, accuracy before and after the answers, and what stopped it if anything did. Then the
//      Silo is stopped and the infrastructure removed with its volume (it holds only this run's data).
//
// It starts only with 30% of the Mac's memory free, its pressure below critical, and 8 GiB of disk free. Synthetic: it measures the engine's
// resource use and accuracy on data built to test it, not production capability.
//
//   node tests/benchmark/scale.benchmark.ts [--scale 6] [--hours 4] [--org bench-1] [--keep]

import { execFile as execFileCb, spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCb);
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
};
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(HERE, '../..');
const SERVER_DIR = path.resolve(WEB_DIR, '../server');
const COMPOSE = path.join(SERVER_DIR, 'docker-compose.scale.yml');
const PORT = 4200;
const ORIGIN = `http://localhost:${PORT}`;
const SCALE = Number(arg('scale') ?? 6);
const HOURS = Number(arg('hours') ?? 4);
const GiB = 1024 ** 3;
/** The limits: any one breached aborts the run. */
const LIMITS = { diskFreeBytes: 5 * GiB, swapGrowthBytes: 4 * GiB, siloRssBytes: 6 * GiB, pressure: 4 /* critical */, memoryFreePercent: 10, startMemoryFreePercent: 30 };
const SAMPLE_MS = 10_000;

// The systems on a port of their own and the client at the scale Silo: both read when their modules load.
process.env['SILO_DEPLOYMENT_PORT'] ??= '23961';
if (!process.argv.includes('--origin')) process.argv.push('--origin', ORIGIN);
const company = await import('./deploymentCompany.benchmark.ts');
const deployment = await import('./deployment.benchmark.ts');
const { ACCOUNTS, OUT, Silo } = await import('./run.benchmark.ts');

// ------------------------------------------------------------------------------------------------------ the watchdog

class Aborted extends Error {}

interface Sample {
  at: string; elapsedSeconds: number; phase: string;
  siloRss: number; siloCpu: number; containers: Record<string, { mem: number; cpu: number }>;
  diskFree: number; swapUsed: number; pressure: number; memoryFree: number;
}

const bytesOf = (text: string): number => {
  const m = /([\d.]+)\s*([KMGT]?i?B)/i.exec(text);
  if (m === null) return 0;
  const unit = m[2]!.toUpperCase().replace('I', '');
  return Number(m[1]) * ({ B: 1, KB: 1024, MB: 1024 ** 2, GB: GiB, TB: 1024 * GiB } as Record<string, number>)[unit]!;
};

async function sysctl(name: string): Promise<string> {
  return (await execFile('sysctl', ['-n', name])).stdout.trim();
}

/** The share of memory macOS reports free (memory_pressure), the steadier signal: its pressure level stays at warning while swap is full. */
async function memoryFree(): Promise<number> {
  const { stdout } = await execFile('memory_pressure', []);
  return Number(/free percentage: (\d+)%/.exec(stdout)?.[1] ?? 0);
}

/** The process tree under a pid: its resident memory (bytes) and CPU (percent of one core), summed. */
async function treeOf(root: number): Promise<{ rss: number; cpu: number }> {
  const { stdout } = await execFile('ps', ['-axo', 'pid=,ppid=,rss=,%cpu=']);
  const rows = stdout.trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number) as [number, number, number, number]);
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of rows) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  const inTree = new Set<number>([root]);
  for (const pid of inTree) for (const c of children.get(pid) ?? []) inTree.add(c);
  return rows.filter(([pid]) => inTree.has(pid)).reduce((t, [, , rss, cpu]) => ({ rss: t.rss + rss * 1024, cpu: t.cpu + cpu }), { rss: 0, cpu: 0 });
}

async function diskFree(): Promise<number> {
  const { stdout } = await execFile('df', ['-k', '/System/Volumes/Data']);
  return Number(stdout.trim().split('\n')[1]!.trim().split(/\s+/)[3]) * 1024;
}

async function swapUsed(): Promise<number> {
  return bytesOf(/used = ([\d.]+[MG])/.exec(await sysctl('vm.swapusage'))?.[1]?.replace(/([MG])$/, ' $1B') ?? '0 B');
}

async function containers(): Promise<Record<string, { mem: number; cpu: number; running: boolean; oom: boolean }>> {
  const out: Record<string, { mem: number; cpu: number; running: boolean; oom: boolean }> = {};
  const ids = (await execFile('docker', ['compose', '-f', COMPOSE, 'ps', '-a', '-q'])).stdout.trim().split('\n').filter((x) => x !== '');
  if (ids.length === 0) return out;
  const inspected = JSON.parse((await execFile('docker', ['inspect', ...ids])).stdout) as Json[];
  const stats = (await execFile('docker', ['stats', '--no-stream', '--format', '{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}', ...ids])).stdout.trim().split('\n');
  for (const c of inspected) {
    const name = String(c.Name).replace(/^\//, '');
    const line = stats.find((l) => l.startsWith(`${name}\t`))?.split('\t');
    out[name] = { mem: line === undefined ? 0 : bytesOf(line[1]!.split('/')[0]!), cpu: line === undefined ? 0 : Number(line[2]!.replace('%', '')), running: c.State.Running === true, oom: c.State.OOMKilled === true };
  }
  return out;
}

async function answers(origin: string): Promise<boolean> {
  try {
    const r = await fetch(origin, { signal: AbortSignal.timeout(5_000) });
    return r.status < 500;
  } catch {
    return false;
  }
}

class Watchdog {
  samples: Sample[] = [];
  phase = 'starting';
  stopped: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private misses = new Map<string, number>();
  private readonly started: number;
  private readonly deadline: number;
  private readonly swapAtStart: number;
  private readonly others: string[];
  private readonly csv: string;
  private readonly silo: () => number | undefined;
  constructor(started: number, deadline: number, swapAtStart: number, others: string[], csv: string, silo: () => number | undefined) {
    this.started = started;
    this.deadline = deadline;
    this.swapAtStart = swapAtStart;
    this.others = others;
    this.csv = csv;
    this.silo = silo;
  }

  start(): void {
    writeFileSync(this.csv, 'at,elapsed_s,phase,silo_rss_mib,silo_cpu_pct,containers_mem_mib,disk_free_gib,swap_used_gib,pressure,memory_free_pct\n');
    this.timer = setInterval(() => { this.sample().catch((e: unknown) => console.error(`  watchdog: ${(e as Error).message}`)); }, SAMPLE_MS);
  }

  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  /** Throws once a limit was breached: called between steps, so a breach stops the run at the next one. */
  check(): void {
    if (this.stopped !== undefined) throw new Aborted(this.stopped);
  }

  async sample(): Promise<void> {
    const pid = this.silo();
    const tree = pid === undefined ? { rss: 0, cpu: 0 } : await treeOf(pid);
    const cs = await containers();
    const s: Sample = {
      at: new Date().toISOString(), elapsedSeconds: Math.round((Date.now() - this.started) / 1000), phase: this.phase,
      siloRss: tree.rss, siloCpu: tree.cpu, containers: Object.fromEntries(Object.entries(cs).map(([k, v]) => [k, { mem: v.mem, cpu: v.cpu }])),
      diskFree: await diskFree(), swapUsed: await swapUsed(), pressure: Number(await sysctl('kern.memorystatus_vm_pressure_level')), memoryFree: await memoryFree(),
    };
    this.samples.push(s);
    const containersMem = Object.values(s.containers).reduce((n, c) => n + c.mem, 0);
    appendFileSync(this.csv, `${s.at},${s.elapsedSeconds},${s.phase},${(s.siloRss / 1024 ** 2).toFixed(0)},${s.siloCpu.toFixed(0)},${(containersMem / 1024 ** 2).toFixed(0)},${(s.diskFree / GiB).toFixed(2)},${(s.swapUsed / GiB).toFixed(2)},${s.pressure},${s.memoryFree}\n`);
    const breach = s.diskFree < LIMITS.diskFreeBytes ? `disk free fell to ${(s.diskFree / GiB).toFixed(1)} GiB (limit 5 GiB)`
      : s.pressure >= LIMITS.pressure ? 'the Mac\'s memory pressure became critical'
      : s.memoryFree < LIMITS.memoryFreePercent ? `the Mac's free memory fell to ${s.memoryFree}% (limit ${LIMITS.memoryFreePercent}%)`
      : s.swapUsed - this.swapAtStart > LIMITS.swapGrowthBytes ? `swap grew by ${((s.swapUsed - this.swapAtStart) / GiB).toFixed(1)} GiB (limit 4 GiB)`
      : s.siloRss > LIMITS.siloRssBytes ? `the scale Silo reached ${(s.siloRss / GiB).toFixed(1)} GiB resident (limit 6 GiB)`
      : Object.entries(cs).find(([, c]) => c.oom || !c.running) !== undefined ? `container ${Object.entries(cs).find(([, c]) => c.oom || !c.running)![0]} stopped${Object.values(cs).some((c) => c.oom) ? ', killed for memory' : ''}`
      : Date.now() > this.deadline ? `the ${HOURS} hours allowed ended`
      : undefined;
    for (const o of this.others) {
      const ok = await answers(o);
      const misses = ok ? 0 : (this.misses.get(o) ?? 0) + 1;
      this.misses.set(o, misses);
      if (misses >= 2 && this.stopped === undefined) this.stopped = `the Silo on ${o} stopped answering`;
    }
    if (breach !== undefined && this.stopped === undefined) this.stopped = breach;
    if (this.stopped !== undefined) console.error(`  ABORT: ${this.stopped}`);
  }
}

// ------------------------------------------------------------------------------------------------------ the Silo

async function startInfrastructure(): Promise<void> {
  await execFile('docker', ['compose', '-f', COMPOSE, 'up', '-d', '--wait'], { timeout: 300_000 });
}

async function removeInfrastructure(): Promise<void> {
  await execFile('docker', ['compose', '-f', COMPOSE, 'down', '-v', '--remove-orphans'], { timeout: 300_000 }).catch((e: unknown) => console.error(`  could not remove the scale infrastructure: ${(e as Error).message}`));
}

function startSilo(log: string): ChildProcess {
  const out = openSync(log, 'a');
  const env: NodeJS.ProcessEnv = {
    ...process.env, PORT: String(PORT), SILO_TRY_ACCOUNTS_FILE: ACCOUNTS, SILO_TRY_SKIP_BUILD: '1',
    TEST_PG_ADMIN_URL: 'postgres://postgres:postgres@127.0.0.1:57432/postgres', TEST_REDIS_URL: 'redis://127.0.0.1:57379', TEST_NATS_URL: 'nats://127.0.0.1:57222',
    NODE_OPTIONS: '--max-old-space-size=3072',
  };
  // No model for it: nothing paid.
  for (const k of ['SILO_TRY_CLAUDE_KEY_FILE', 'SILO_TRY_CLAUDE_VERTEX', 'SILO_TRY_VERTEX_PROJECT', 'SILO_TRY_SELF_HOSTED_URL', 'SILO_TRY_FDE']) delete env[k];
  // Low priority, in a process group of its own, so it is stopped whole and only it.
  return spawn('nice', ['-n', '10', 'npm', 'run', 'try', '--', '--fresh'], { cwd: WEB_DIR, detached: true, stdio: ['ignore', out, out], env });
}

async function stopSilo(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return;
  const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  await Promise.race([gone, new Promise((r) => setTimeout(r, 30_000))]);
  if (child.exitCode === null) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
}

async function waitFor(origin: string, ms: number, dog: Watchdog): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    dog.check();
    if (await answers(origin)) return;
    await new Promise((r) => setTimeout(r, 5_000));
  }
  throw new Error(`${origin} did not answer within ${Math.round(ms / 60_000)} minutes`);
}

async function storage(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  try {
    const { stdout } = await execFile('docker', ['compose', '-f', COMPOSE, 'exec', '-T', 'db', 'psql', '-U', 'postgres', '-At', '-c',
      `select datname, pg_database_size(datname) from pg_database where datname like 'silo_try_${PORT}%'`]);
    for (const line of stdout.trim().split('\n').filter((l) => l.includes('|'))) {
      const [name, size] = line.split('|');
      out[`database ${name}`] = Number(size);
    }
    const { stdout: wal } = await execFile('docker', ['compose', '-f', COMPOSE, 'exec', '-T', 'db', 'du', '-sb', '/var/lib/postgresql/data']);
    out['postgres data directory (all databases, WAL)'] = Number(wal.split(/\s+/)[0]);
  } catch (e) {
    out['could not be measured'] = 0;
    console.error(`  storage: ${(e as Error).message}`);
  }
  const kept = path.join(WEB_DIR, 'tests', 'tryData.local', String(PORT));
  if (existsSync(kept)) out[`kept folder tryData.local/${PORT}`] = Number((await execFile('du', ['-sk', kept])).stdout.split(/\s+/)[0]) * 1024;
  return out;
}

// ------------------------------------------------------------------------------------------------------ the phases

const percentile = (xs: number[], p: number) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};

/** Reading records with their links: each a system's record opened as a person opens it, timed. */
async function queries(silo: Json, d: Json, connected: Json[], dog: Watchdog): Promise<Json> {
  const m = await silo.must('ontology', 'GET', '/v1/ontology');
  const typeFor = (connectionId: string, table: string) => (m.objectTypes as Json[]).find((t) => (t.contributingObjects ?? [])
    .some((o: Json) => o.connectionId === connectionId && String(o.sourceObject).toLowerCase() === table.toLowerCase()));
  const times: number[] = [];
  const outcomes: Record<string, number> = {};
  const picks = connected.filter((c) => c.connectionId !== null).filter((_, i) => i % 10 === 3).slice(0, 10);
  for (const c of picks) {
    const s = (d.systems as Json[]).find((x) => x.key === c.system)!;
    const t = s.tables[0];
    const type = typeFor(c.connectionId, t.table);
    if (type === undefined) { outcomes['no type'] = (outcomes['no type'] ?? 0) + 1; continue; }
    for (let k = 0; k < 5; k++) {
      dog.check();
      const row = t.rows[Math.floor((k + 1) * (t.rows.length / 6))];
      const began = performance.now();
      const r = await silo.call('POST', '/v1/objects/view', { objectTypeId: type.id, object: { connectionId: c.connectionId, reference: String(row[t.key]) } }, 130_000);
      times.push(Math.round(performance.now() - began));
      const outcome = r.status >= 300 ? `error ${r.status}` : r.body?.outcome ?? 'unknown';
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
  }
  return { reads: times.length, outcomes, ms: { p50: percentile(times, 50), p95: percentile(times, 95), max: times.length === 0 ? null : Math.max(...times) } };
}

/**
 * The incremental update: 1% more records in ten systems and in every master (new masters' records referred to by new
 * records), served at once. Silo is told as a source change tells it: each changed system's types made again (its
 * values read afresh, timed), and each link on it marked out of date; then each is tested on use, as D441 tests a link
 * a task needs (a structured plan following it, timed), with whether it holds again.
 */
async function incremental(silo: Json, d: Json, connected: Json[], dog: Watchdog): Promise<Json> {
  const changed = connected.filter((c) => c.connectionId !== null).filter((_, i) => i % 10 === 5).slice(0, 10);
  const masters = (d.systems as Json[]).slice(0, 8);
  let added = 0;
  for (const s of masters) {
    const t = s.tables[0];
    const extra = Math.ceil(t.rows.length / 100);
    const last = t.rows.length;
    const code = (i: number) => String(t.rows[i % last][t.key]).replace(/\d+$/, (digits: string) => String(Number(digits) + last).padStart(digits.length, '0'));
    for (let i = 0; i < extra; i++) t.rows.push({ ...t.rows[i], [t.key]: code(i) });
    added += extra;
  }
  for (const c of changed) {
    const t = (d.systems as Json[]).find((x) => x.key === c.system)!.tables[0];
    const extra = Math.ceil(t.rows.length / 100);
    for (let i = 0; i < extra; i++) t.rows.push({ ...t.rows[i], [t.key]: `${String(t.rows[i][t.key])}-U` });
    added += extra;
  }
  deployment.refresh(d);
  const ids = changed.map((c) => c.connectionId);
  // Types made again for each changed system: its values read afresh.
  const rederive: number[] = [];
  for (const id of ids) {
    dog.check();
    const began = Date.now();
    const r = await silo.call('POST', '/v1/ontology/automatic-derivations', { connectionId: id }, 300_000);
    rederive.push(r.status < 300 ? Math.round((Date.now() - began) / 1000) : -1);
  }
  const before = await deployment.patternsOf(silo, ids);
  const on = before.filter((p: Json) => ids.includes(p.holder.connectionId) && (p.state === 'validated' || p.state === 'confirmed') && !p.stale && p.linkTypeId !== null);
  for (const p of on) await silo.call('POST', `/v1/ontology/relationships/${p.id}/disputes`, { reason: 'the benchmark changed its source records' });
  // Each tested on use: a task following it.
  const m = await silo.must('ontology', 'GET', '/v1/ontology');
  const typeAt = (connectionId: string, object: string) => (m.objectTypes as Json[]).find((t) => (t.contributingObjects ?? [])
    .some((o: Json) => o.connectionId === connectionId && String(o.sourceObject).toLowerCase() === String(object).toLowerCase()));
  const onUse: number[] = [];
  for (const p of on) {
    dog.check();
    const from = typeAt(p.holder.connectionId, p.holder.object);
    const to = typeAt(p.target.connectionId, p.target.object);
    if (from === undefined || to === undefined) continue;
    const plan = { schemaVersion: '1', ontologyVersionId: m.version.id, nodes: [{ objectTypeId: from.id, filters: [] }, { objectTypeId: to.id, filters: [] }],
      hops: [{ from: 0, to: 1, linkTypeId: p.linkTypeId, routeId: p.routeId }], select: [], sort: [], limit: 5 };
    const began = Date.now();
    await silo.call('POST', '/v1/plans', { plan, parameters: {}, trigger: 'structured' }, 300_000);
    onUse.push(Math.round((Date.now() - began) / 1000));
  }
  const after = new Map((await deployment.patternsOf(silo, ids)).map((p: Json) => [p.id, p]));
  const held = on.filter((p: Json) => { const a = after.get(p.id); return a !== undefined && (a.state === 'validated' || a.state === 'confirmed') && !a.stale; }).length;
  return {
    recordsAdded: added, systemsChanged: changed.length,
    typesMadeAgainSeconds: { each: rederive, total: rederive.filter((x) => x >= 0).reduce((n, x) => n + x, 0), failed: rederive.filter((x) => x < 0).length },
    linksTestedOnUse: onUse.length, heldAgain: held, onUseSeconds: { each: onUse, max: onUse.length === 0 ? null : Math.max(...onUse) },
  };
}

// ------------------------------------------------------------------------------------------------------ the run

async function main(): Promise<void> {
  const accounts = JSON.parse(readFileSync(ACCOUNTS, 'utf8')) as Json[];
  const account = accounts.find((a) => a.organisation.slug === (arg('org') ?? 'bench-1'));
  if (account === undefined) throw new Error(`no benchmark organisation ${arg('org') ?? 'bench-1'} in ${ACCOUNTS}`);
  mkdirSync(OUT, { recursive: true });
  const at = new Date().toISOString();
  const stem = path.join(OUT, `${at.slice(0, 16).replace(/[:T]/g, '-')}-scale-${SCALE}`);
  const started = Date.now();

  // Before anything: room to run, and which Silos answer now (they must still answer at the end).
  const free = await diskFree();
  if (free < LIMITS.diskFreeBytes + 3 * GiB) throw new Error(`only ${(free / GiB).toFixed(1)} GiB free: at least 8 GiB is needed to start`);
  const pressure = Number(await sysctl('kern.memorystatus_vm_pressure_level'));
  const freeMemory = await memoryFree();
  if (pressure >= LIMITS.pressure || freeMemory < LIMITS.startMemoryFreePercent) {
    throw new Error(`the Mac has ${freeMemory}% of memory free and pressure level ${pressure}: at least ${LIMITS.startMemoryFreePercent}% free and pressure below critical are needed to start`);
  }
  const others = [];
  for (const o of ['http://localhost:4000', 'http://localhost:4100']) if (await answers(o)) others.push(o);
  const d = company.deploymentCompany(100, SCALE);
  const records = (d.systems as Json[]).reduce((n, s) => n + s.tables.reduce((m: number, t: Json) => m + t.rows.length, 0), 0);
  console.log(`The scale benchmark: ${d.company} at scale ${SCALE}, ${records.toLocaleString('en-GB')} records, on ${ORIGIN}. Silos answering at the start: ${others.join(', ') || 'none'}.`);

  let child: ChildProcess | undefined;
  const dog = new Watchdog(started, started + HOURS * 3_600_000, await swapUsed(), others, `${stem}-samples.csv`, () => child?.pid);
  const phases: Record<string, number> = {};
  const phase = (name: string) => { dog.phase = name; phases[name] = Date.now(); console.log(`  ${new Date().toISOString().slice(11, 19)} ${name}`); };
  const report: Json = { kind: 'scale', company: d.company, scale: SCALE, records, at, origin: ORIGIN, organisation: account.organisation.slug, limits: LIMITS, othersAtStart: others };
  let server: Json;
  try {
    dog.start();
    phase('infrastructure');
    await startInfrastructure();
    phase('starting the Silo');
    child = startSilo(`${stem}-silo.log`);
    await waitFor(ORIGIN, 15 * 60_000, dog);
    server = await deployment.serve(d);
    const silo = new Silo();
    await silo.signIn(account.organisation.slug, account.person.email, account.person.password);
    const scopeId = await deployment.owningScope(silo);

    phase('connecting and making types');
    const connected: Json[] = [];
    for (const [i, s] of (d.systems as Json[]).entries()) {
      dog.check();
      const c = await deployment.connectOne(silo, s, scopeId);
      connected.push(c);
      console.log(`    ${String(i + 1).padStart(3)} ${s.name}: ${c.verified ? 'verified' : `failed at ${c.failedAt}: ${c.why}`} (${c.connectSeconds}s, ${c.readSeconds}s types)`);
    }
    report.connected = connected;
    const ids = connected.flatMap((c) => (c.connectionId === null ? [] : [c.connectionId]));

    phase('mapping');
    const settled = await deployment.settle(silo, ids, started + HOURS * 3_600_000);
    await deployment.typesOf(silo, connected);
    report.settled = settled.settled;
    report.map = deployment.score(d, connected, settled.patterns);

    phase('answering Silo\'s questions');
    dog.check();
    report.answered = await deployment.answerAsAPerson(silo, d, connected);
    report.afterAnswers = deployment.score(d, connected, await deployment.patternsOf(silo, ids));

    phase('reading records with their links');
    report.queries = await queries(silo, d, connected, dog);

    phase('incremental update');
    report.incremental = await incremental(silo, d, connected, dog);

    phase('measuring storage');
    report.storage = await storage();
    report.outcome = 'completed';
  } catch (e) {
    report.outcome = e instanceof Aborted ? `aborted: ${e.message}` : `failed: ${(e as Error).message}`;
    console.error(`  ${report.outcome}`);
    report.storage ??= await storage().catch(() => ({}));
  } finally {
    dog.stop();
    report.phases = Object.fromEntries(Object.entries(phases).map(([k, v], i, all) => [k, Math.round(((all[i + 1]?.[1] ?? Date.now()) - v) / 1000)]));
    report.served = { ...deployment.served };
    report.peaks = {
      siloRssBytes: Math.max(0, ...dog.samples.map((s) => s.siloRss)), siloCpuPercent: Math.max(0, ...dog.samples.map((s) => s.siloCpu)),
      containersMemBytes: Math.max(0, ...dog.samples.map((s) => Object.values(s.containers).reduce((n, c) => n + c.mem, 0))),
      diskFreeLowestBytes: Math.min(...dog.samples.map((s) => s.diskFree), Infinity), swapGrowthBytes: Math.max(0, ...dog.samples.map((s) => s.swapUsed)) - (dog.samples[0]?.swapUsed ?? 0),
      pressureHighest: Math.max(0, ...dog.samples.map((s) => s.pressure)), memoryFreeLowestPercent: Math.min(100, ...dog.samples.map((s) => s.memoryFree)),
    };
    report.samples = dog.samples.length;
    report.totalSeconds = Math.round((Date.now() - started) / 1000);
    server?.close();
    if (child !== undefined) await stopSilo(child);
    if (!process.argv.includes('--keep')) await removeInfrastructure();
    report.othersAtEnd = [];
    for (const o of others) if (await answers(o)) report.othersAtEnd.push(o);
    writeFileSync(`${stem}.json`, JSON.stringify(report, null, 1));
    console.log(`\n${report.outcome}. ${deployment.clock(report.totalSeconds)}. Report: ${stem}.json; samples: ${stem}-samples.csv`);
  }
}

await main();
