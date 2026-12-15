// The container tier (ENG-624): the compute runners (images/compute/computeRunner.py) that run Python with the approved
// libraries and compile Rust, C, C++ and Go to WebAssembly. Like the sandbox runner (ENG-629), nothing of Silo's is
// given to them: no credential, no environment of this process's, no network.
//
// - docker (npm run try, development, tests): one long-lived container per image, started on first use and again if it
//   stops, reached over its stdin and stdout: --network none, a read-only root with a writable /tmp, not root, no
//   capabilities, no new privileges, bounded memory, CPU and processes, and gVisor's runsc as its runtime where this
//   machine has it (COMPUTE_DOCKER_RUNTIME).
// - remote (a cell): the cell's compute pods, over HTTP: COMPUTE_PYTHON_URL and COMPUTE_TOOLCHAIN_URL. The pods are
//   what isolate it there: their own node pool, gVisor's runtime class, no service account token or Secret, a
//   NetworkPolicy allowing only Silo's services in and nothing out.
// - none: Python with libraries and compiled languages are refused, saying why.

import { spawn, type ChildProcess } from 'node:child_process';
import type { RunnerJob, WorkerOutcome } from './sandboxWorker.util.ts';

export type ComputeKind = 'python' | 'toolchains';
export type CompiledLanguage = 'rust' | 'c' | 'cpp' | 'go';

export type ComputeTier =
  | { kind: 'docker'; docker: string; pythonImage: string; toolchainImage: string; runtime?: string | undefined; memoryMib: number; cpus: number }
  | { kind: 'remote'; pythonUrl: string; toolchainUrl: string };

/** What a run in the container tier reports about itself, beside its answer. */
export interface ComputeTrace { backend: 'container'; runtime?: string; ms?: number; peakMemoryBytes?: number | null; compileMs?: number; moduleBytes?: number }

export type ComputeRunOutcome = WorkerOutcome & { trace?: ComputeTrace };

export type CompileOutcome =
  | { ok: true; module: string; sha256: string; lineOffset: number; toolchain: string | null; trace?: ComputeTrace }
  | { ok: false; kind: 'syntax' | 'no_main' | 'timeout' | 'output' | 'runtime'; message: string; line?: number | undefined; log: string };

let tier: ComputeTier | undefined;
let users = 0;
const containers = new Map<ComputeKind, ComputeContainer>();

/**
 * The tier this OS process uses (config/compute.config.ts); undefined: none. Several service processes may share one
 * OS process (tests, npm run try): each that has a tier holds it, the same settings change nothing, and its
 * containers stop when the last of them lets go (releaseComputeTier).
 */
export function useComputeTier(next: ComputeTier | undefined): void {
  if (JSON.stringify(next) !== JSON.stringify(tier)) stopComputeTier();
  tier = next;
  if (next !== undefined) users++;
}

/** A service process that held the tier has stopped; the last to stop stops the containers. */
export function releaseComputeTier(): void {
  users = Math.max(0, users - 1);
  if (users === 0) stopComputeTier();
}

export function computeTierKind(): ComputeTier['kind'] | undefined {
  return tier?.kind;
}

/** Stops this process's own compute containers, if it started any (shutdown, tests). */
export function stopComputeTier(): void {
  for (const container of containers.values()) container.stop();
  containers.clear();
}

export class ComputeUnavailable extends Error {}

function unavailable(what: string): never {
  throw new ComputeUnavailable(`${what} needs Silo's container tier, which this Silo does not have (COMPUTE_TIER)`);
}

/** Python with the approved libraries, in a fresh interpreter in the container tier. */
export async function runInContainer(job: RunnerJob): Promise<ComputeRunOutcome> {
  if (tier === undefined) unavailable('Python with libraries');
  const reply = await ask('python', 'run', job);
  return reply as ComputeRunOutcome;
}

/** A Rust, C, C++ or Go function compiled to a WASI module by the container tier's toolchains. */
export async function compileInContainer(language: CompiledLanguage, source: string): Promise<CompileOutcome> {
  if (tier === undefined) unavailable(`Code in ${LANGUAGE_NAMES[language]}`);
  return await ask('toolchains', 'compile', { language, source }) as CompileOutcome;
}

/** What a compute runner says about itself: its user, environment names, whether it reaches a network, its toolchains. */
export async function computeFacts(kind: ComputeKind): Promise<Record<string, unknown>> {
  if (tier === undefined) unavailable('The container tier');
  if (tier.kind === 'remote') {
    const response = await fetch(`${urlOf(kind)}/facts`, { signal: AbortSignal.timeout(10_000) });
    return await response.json() as Record<string, unknown>;
  }
  return await container(kind).request('facts', undefined) as Record<string, unknown>;
}

export const LANGUAGE_NAMES: Record<CompiledLanguage, string> = { rust: 'Rust', c: 'C', cpp: 'C++', go: 'Go' };

function urlOf(kind: ComputeKind): string {
  if (tier?.kind !== 'remote') throw new Error('not a remote tier');
  return (kind === 'python' ? tier.pythonUrl : tier.toolchainUrl).replace(/\/+$/, '');
}

async function ask(kind: ComputeKind, op: 'run' | 'compile', job: unknown): Promise<unknown> {
  if (tier!.kind === 'docker') return await container(kind).request(op, job);
  let response: Response;
  try {
    response = await fetch(`${urlOf(kind)}/${op}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(job),
      signal: AbortSignal.timeout(15 * 60_000),
    });
  } catch (error) {
    throw new Error(`the container tier could not be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
  const reply = await response.json().catch(() => undefined) as { outcome?: unknown; error?: string } | undefined;
  if (response.ok && reply?.outcome !== undefined) return reply.outcome;
  throw new Error(`the container tier refused the request: ${reply?.error ?? response.status}`);
}

function container(kind: ComputeKind): ComputeContainer {
  let found = containers.get(kind);
  if (found === undefined || found.stopped) {
    if (tier?.kind !== 'docker') throw new Error('not a Docker tier');
    found = new ComputeContainer(tier, kind);
    containers.set(kind, found);
  }
  return found;
}

/** The hardening every compute container gets, whatever it runs. */
export function dockerArgs(settings: Extract<ComputeTier, { kind: 'docker' }>, kind: ComputeKind, name: string): string[] {
  return [
    'run', '--rm', '-i', '--name', name, '--pull', 'never',
    '--network', 'none', '--read-only', '--tmpfs', '/tmp:rw,exec,size=2g,uid=1000,gid=1000',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000',
    '--memory', `${settings.memoryMib}m`, '--cpus', String(settings.cpus), '--pids-limit', '512',
    ...(settings.runtime === undefined ? [] : ['--runtime', settings.runtime]),
    kind === 'python' ? settings.pythonImage : settings.toolchainImage, '--stdio',
  ];
}

class ComputeContainer {
  private readonly child: ChildProcess;
  private readonly name: string;
  private readonly docker: string;
  private readonly pending = new Map<number, (reply: { outcome?: unknown; facts?: unknown; error?: string } | undefined) => void>();
  private next = 1;
  private buffer = '';
  private stderr = '';
  stopped = false;

  constructor(settings: Extract<ComputeTier, { kind: 'docker' }>, kind: ComputeKind) {
    const name = `silo-compute-${kind}-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
    this.name = name;
    this.docker = settings.docker;
    // The docker client is given only what it needs to find Docker; nothing reaches the container but the run.
    const env = { PATH: process.env['PATH'] ?? '', ...(process.env['DOCKER_HOST'] ? { DOCKER_HOST: process.env['DOCKER_HOST'] } : {}),
      ...(process.env['HOME'] ? { HOME: process.env['HOME'] } : {}) };
    this.child = spawn(settings.docker, dockerArgs(settings, kind, name), { env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.child.stdout!.setEncoding('utf8');
    this.child.stdout!.on('data', (chunk: string) => {
      this.buffer += chunk;
      let at: number;
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        if (line.trim() === '') continue;
        let reply: { id?: number; outcome?: unknown; facts?: unknown; error?: string };
        try { reply = JSON.parse(line) as typeof reply; } catch { continue; }
        const settle = this.pending.get(reply.id ?? -1);
        this.pending.delete(reply.id ?? -1);
        this.idle();
        settle?.(reply);
      }
    });
    this.child.stderr!.setEncoding('utf8');
    this.child.stderr!.on('data', (chunk: string) => { this.stderr = (this.stderr + chunk).slice(-4096); });
    const ended = (): void => {
      if (this.stopped) return;
      this.stopped = true;
      for (const settle of this.pending.values()) settle(undefined);
      this.pending.clear();
    };
    this.child.on('exit', ended);
    this.child.on('error', ended);
    this.child.unref();
    this.idle();
  }

  private idle(): void {
    if (this.pending.size > 0) return;
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr]) (stream as unknown as { unref?: () => void } | null)?.unref?.();
  }

  private busy(): void {
    for (const stream of [this.child.stdin, this.child.stdout, this.child.stderr]) (stream as unknown as { ref?: () => void } | null)?.ref?.();
  }

  async request(op: 'run' | 'compile' | 'facts', job: unknown): Promise<unknown> {
    if (this.stopped) throw new Error(`the container tier stopped${this.reason()}`);
    const id = this.next++;
    const reply = await new Promise<{ outcome?: unknown; facts?: unknown; error?: string } | undefined>((resolve) => {
      this.pending.set(id, resolve);
      this.busy();
      this.child.stdin!.write(`${JSON.stringify({ id, op, job })}\n`, (error) => {
        if (error === null || error === undefined || !this.pending.has(id)) return;
        this.pending.delete(id);
        resolve(undefined);
      });
    });
    if (reply === undefined) {
      if (op === 'run') return { ok: false, kind: 'runtime', message: 'the container tier stopped before the code answered', log: '' };
      throw new Error(`the container tier stopped${this.reason()}`);
    }
    if (reply.error !== undefined) throw new Error(`the container tier failed: ${reply.error}`);
    return op === 'facts' ? reply.facts : reply.outcome;
  }

  private reason(): string {
    const said = this.stderr.trim().split('\n').pop();
    return said === undefined || said === '' ? '' : `: ${said}`;
  }

  stop(): void {
    this.stopped = true;
    this.child.stdin?.end();
    this.child.kill('SIGKILL');
    // However the client ended, the container goes too (it is removed when it stops).
    spawn(this.docker, ['kill', this.name], { stdio: 'ignore' }).on('error', () => undefined).unref();
  }
}
