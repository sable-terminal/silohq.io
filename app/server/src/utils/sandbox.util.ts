// Sandboxed code (D323; Tommy: "Yes go with the sandboxed code thing"): a function written in
// TypeScript or Python, by a person or the AI FDE, run over JSON in and JSON out, where nothing it
// does can reach the host. It is the building block for what no closed step expresses.
//
// - TypeScript: its type syntax removed by Node's own stripper (types are removed, never compiled,
//   so enums and namespaces are refused), then run by QuickJS, a JavaScript engine compiled to
//   WebAssembly (quickjs-emscripten 0.32.0). The engine is the boundary: it has no file, network,
//   process, module or timer access, only the input passed in. Its heap is capped, its stack is
//   capped, and an interrupt handler stops it at its time limit.
// - Python: CPython 3.12 compiled for WASI (@antonz/python-wasi 3.12.0, VMware Labs' build, its
//   standard library inside the module) run against an in-memory WASI implementation written in
//   JavaScript (@bjorn3/browser_wasi_shim 0.4.2). Every system call it makes is answered there: it
//   holds no file but its standard input and output, so the code reads no host file; sockets and
//   waiting answer "not supported". Its memory's maximum is written into the module before it is
//   compiled, so a run that asks for more gets MemoryError. Only the standard library: no packages.
// - Never in a service process (ENG-629): each run is handed to the sandbox runner
//   (sandboxRunner.util.ts), a process holding no credentials, which runs it in its own worker
//   thread (sandboxHost.util.ts). Without SANDBOX_RUNNER_URL, this process starts its own runner as
//   a child, kept warm and started again if it stops; with it, the runs go to the cell's runner pods.
// - Each run is ended when it answers or at its time limit (counted from when the code starts,
//   after the engine has loaded), so a run that never yields, or crashes its engine, costs its own
//   thread and nothing else. At most a few run at once in a runner; the rest wait.
// - The same input gives the same answer: the clock reads the run's moment (Date in TypeScript,
//   time in Python), random numbers come from a seeded generator, and Python's hash seed is fixed.
// - The contract: the code defines main(input), which returns a JSON value (TypeScript may return
//   a promise of one). What it prints (console.log, print) is kept as its log, bounded.

import { fork, type ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunnerFacts, RunnerReply, RunnerRequest } from './sandboxRunner.util.ts';
import type { RunnerJob, WorkerOutcome } from './sandboxWorker.util.ts';

export type CodeLanguage = 'typescript' | 'python';
export const CODE_LANGUAGES: readonly CodeLanguage[] = ['typescript', 'python'];

export interface SandboxLimits {
  /** Heap (TypeScript) or memory (Python), bytes. */
  memoryBytes: number;
  /** From when the code starts. */
  timeMs: number;
  /** The returned value's JSON, bytes. */
  outputBytes: number;
  /** What it prints, characters. */
  logBytes: number;
}

export const DEFAULT_LIMITS: SandboxLimits = { memoryBytes: 256 << 20, timeMs: 10_000, outputBytes: 64 << 20, logBytes: 64 << 10 };
/** The input's JSON, bytes: a larger input is refused before anything runs. */
export const MAX_INPUT_BYTES = 64 << 20;

export interface SandboxOptions {
  limits?: Partial<SandboxLimits> | undefined;
  /** The clock the code reads, epoch milliseconds (default: now). */
  now?: number | undefined;
  seed?: number | undefined;
}

export type SandboxFailure = Exclude<WorkerOutcome, { ok: true }>['kind'] | 'input';
export type SandboxResult =
  | { ok: true; value: unknown; log: string }
  | { ok: false; kind: SandboxFailure; message: string; line?: number | undefined; log: string };

export type RunCode = (language: CodeLanguage, source: string, input: unknown, options?: SandboxOptions) => Promise<SandboxResult>;

/** The code run over the input, by the sandbox runner, within its limits. Never throws for the code's own faults. */
export const runSandboxed: RunCode = async (language, source, input, options = {}) => {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const json = JSON.stringify(input ?? null);
  if (Buffer.byteLength(json) > MAX_INPUT_BYTES) return { ok: false, kind: 'input', message: `the input is more than ${MAX_INPUT_BYTES >> 20} MB`, log: '' };
  const job: RunnerJob = {
    language, source, input: json,
    memoryBytes: limits.memoryBytes, timeMs: limits.timeMs, outputBytes: limits.outputBytes, logBytes: limits.logBytes,
    now: options.now ?? Date.now(), seed: options.seed ?? 1,
  };
  const outcome = runnerUrl === undefined ? await local().run(job) : await remoteRun(runnerUrl, job);
  if (!outcome.ok) return { ok: false, kind: outcome.kind, message: outcome.message, line: outcome.line, log: outcome.log };
  return { ok: true, value: JSON.parse(outcome.json) as unknown, log: outcome.log };
};

// ----- Where the runs go -----

let runnerUrl: string | undefined;
let childAllowed = true;

/**
 * The cell's runner pods (SANDBOX_RUNNER_URL), set once when the process starts; undefined: this process's own child.
 * A production process says no child is allowed, so a run with no runner configured is refused, never run in its pod.
 */
export function useSandboxRunner(url: string | undefined, options: { childAllowed?: boolean } = {}): void {
  runnerUrl = url?.replace(/\/+$/, '');
  childAllowed = options.childAllowed ?? true;
}

/** Stops this process's own runner, if it has one (shutdown, tests); runs in flight answer that the sandbox stopped. */
export function stopSandboxRunner(): void {
  ownRunner?.stop();
}

/** What the runner says about itself: its process, the names of its environment, what Node's permission model grants it. */
export async function sandboxRunnerFacts(): Promise<RunnerFacts> {
  if (runnerUrl === undefined) return local().facts();
  const response = await fetch(`${runnerUrl}/facts`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`the sandbox runner answered ${response.status}`);
  return await response.json() as RunnerFacts;
}

const SERVER_DIR = fileURLToPath(new URL('../../', import.meta.url));
const RUNNER_ENTRY = join(SERVER_DIR, 'sandboxRunner.ts');

/**
 * The child runner's flags: Node's permission model, reading only the runner's own code and its packages; no network,
 * child processes, addons or inspector (none granted). Worker threads are granted: each run is one.
 */
export const RUNNER_FLAGS: readonly string[] = [
  '--permission',
  `--allow-fs-read=${RUNNER_ENTRY}`,
  `--allow-fs-read=${join(SERVER_DIR, 'package.json')}`,
  ...['sandboxRunner.util.ts', 'sandboxHost.util.ts', 'sandboxWorker.util.ts', 'wasm.util.ts'].map((f) => `--allow-fs-read=${join(SERVER_DIR, 'src', 'utils', f)}`),
  `--allow-fs-read=${join(SERVER_DIR, 'node_modules')}`,
  '--allow-worker',
  '--no-warnings',
];

class ChildRunner {
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, (reply: RunnerReply | undefined) => void>();
  private next = 1;
  private stopped = false;

  constructor(onExit: () => void) {
    this.child = fork(RUNNER_ENTRY, ['--ipc'], {
      execArgv: [...RUNNER_FLAGS],
      // Nothing of this process's environment: the runner is given no variable, so no secret.
      env: {},
      cwd: tmpdir(),
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    this.child.on('message', (reply: RunnerReply) => {
      const settle = this.pending.get(reply.id);
      this.pending.delete(reply.id);
      this.idle();
      settle?.(reply);
    });
    const ended = (): void => {
      if (this.stopped) return;
      this.stopped = true;
      onExit();
      for (const settle of this.pending.values()) settle(undefined);
      this.pending.clear();
    };
    this.child.on('exit', ended);
    this.child.on('error', ended);
    // An idle runner keeps nothing alive: this process may end, and the runner ends with it.
    this.child.unref();
    this.idle();
  }

  private idle(): void {
    if (this.pending.size === 0) this.child.channel?.unref();
  }

  private ask(request: Omit<RunnerRequest, 'id'>): Promise<RunnerReply | undefined> {
    if (this.stopped) return Promise.resolve(undefined);
    const id = this.next++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.channel?.ref();
      this.child.send({ ...request, id } as RunnerRequest, (error) => {
        if (error === null || !this.pending.has(id)) return;
        this.pending.delete(id);
        this.idle();
        resolve(undefined);
      });
    });
  }

  async run(job: RunnerJob): Promise<WorkerOutcome> {
    const reply = await this.ask({ job });
    if (reply === undefined) return { ok: false, kind: 'runtime', message: 'the sandbox stopped before the code answered', log: '' };
    if ('error' in reply) throw new Error(reply.error);
    if (!('outcome' in reply)) throw new Error('the sandbox runner answered something else');
    return reply.outcome;
  }

  async facts(): Promise<RunnerFacts> {
    const reply = await this.ask({ facts: true });
    if (reply === undefined || !('facts' in reply)) throw new Error('the sandbox runner did not answer');
    return reply.facts;
  }

  stop(): void {
    this.child.kill('SIGKILL');
  }
}

let ownRunner: ChildRunner | undefined;

/** This process's own runner, started on first use and again after it stops. */
function local(): ChildRunner {
  if (!childAllowed) throw new Error('no sandbox runner is configured for this cell (SANDBOX_RUNNER_URL)');
  if (ownRunner === undefined) {
    const runner: ChildRunner = new ChildRunner(() => { if (ownRunner === runner) ownRunner = undefined; });
    ownRunner = runner;
  }
  return ownRunner;
}

/** A run on the cell's runner pods. A runner that cannot be reached is the platform's fault, not the code's: it throws. */
async function remoteRun(url: string, job: RunnerJob): Promise<WorkerOutcome> {
  let response: Response;
  try {
    // The run may wait its turn behind others before its own time limit starts.
    response = await fetch(`${url}/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(job),
      signal: AbortSignal.timeout(job.timeMs + 600_000),
    });
  } catch (error) {
    throw new Error(`the sandbox runner could not be reached: ${error instanceof Error ? error.message : String(error)}`);
  }
  const reply = await response.json().catch(() => undefined) as { outcome?: WorkerOutcome; error?: string } | undefined;
  if (response.ok && reply?.outcome !== undefined) return reply.outcome;
  throw new Error(`the sandbox runner refused the run: ${reply?.error ?? response.status}`);
}
