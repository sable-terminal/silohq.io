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
// - Each run is its own worker thread, ended when it answers or at its time limit (counted from
//   when the code starts, after the engine has loaded), so a run that never yields, or crashes its
//   engine, costs that thread and nothing else. At most a few run at once; the rest wait.
// - The same input gives the same answer: the clock reads the run's moment (Date in TypeScript,
//   time in Python), random numbers come from a seeded generator, and Python's hash seed is fixed.
// - The contract: the code defines main(input), which returns a JSON value (TypeScript may return
//   a promise of one). What it prints (console.log, print) is kept as its log, bounded.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { WorkerJob, WorkerMessage, WorkerOutcome } from './sandboxWorker.util.ts';
import { wasm, type WasmModule } from './wasm.util.ts';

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
/** How long a worker may take to load its engine before it is given up on. */
const START_MS = 15_000;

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

const PAGE = 65_536;
const moduleRequire = createRequire(import.meta.url);
const pythons = new Map<number, Promise<WasmModule>>();

/** CPython for WASI, its memory's maximum written into the module (one compile per cap). */
function python(memoryBytes: number): Promise<WasmModule> {
  const pages = Math.max(1, Math.floor(memoryBytes / PAGE));
  let compiled = pythons.get(pages);
  if (compiled === undefined) {
    const file = join(dirname(moduleRequire.resolve('@antonz/python-wasi/package.json')), 'dist', 'python.wasm');
    const loading = wasm.compile(capMemory(readFileSync(file), pages));
    // A failed load is not kept: the next run tries again.
    loading.catch(() => pythons.delete(pages));
    pythons.set(pages, loading);
    compiled = loading;
  }
  return compiled;
}

function leb(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  let shift = 0;
  let b: number;
  do { b = bytes[at++]!; value += (b & 0x7f) * 2 ** shift; shift += 7; } while (b & 0x80);
  return [value, at];
}

function uleb(n: number): number[] {
  const out: number[] = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0);
  return out;
}

/** A module's own memories given a maximum (in 64 KiB pages); one that needs more at start is refused. */
export function capMemory(bytes: Uint8Array, maxPages: number): Uint8Array {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error('not a WebAssembly module');
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  let found = false;
  while (at < bytes.length) {
    const head = at;
    const id = bytes[at++]!;
    let size: number;
    [size, at] = leb(bytes, at);
    const end = at + size;
    if (end > bytes.length) throw new Error('a section runs past the end of the module');
    if (id !== 5) { parts.push(bytes.subarray(head, end)); at = end; continue; }
    found = true;
    let count: number;
    [count, at] = leb(bytes, at);
    const body = [...uleb(count)];
    for (let i = 0; i < count; i++) {
      const flags = bytes[at++]!;
      if (flags > 1) throw new Error('the module has a shared or 64-bit memory');
      let min: number;
      [min, at] = leb(bytes, at);
      if (flags & 1) [, at] = leb(bytes, at);
      if (min > maxPages) throw new Error(`the module needs ${min * PAGE} bytes of memory to start`);
      body.push(1, ...uleb(min), ...uleb(maxPages));
    }
    if (at !== end) throw new Error('the memory section is malformed');
    parts.push(Uint8Array.from([5, ...uleb(body.length), ...body]));
  }
  if (!found) throw new Error('the module defines no memory of its own');
  return Buffer.concat(parts);
}

// At most a few runs at once; each waits its turn.
const SLOTS = Math.max(1, Math.min(4, availableParallelism() - 1));
let running = 0;
const waiting: (() => void)[] = [];
async function slot(): Promise<() => void> {
  if (running >= SLOTS) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  return () => { running--; waiting.shift()?.(); };
}

/** The code run over the input, in a worker thread, within its limits. Never throws for the code's own faults. */
export const runSandboxed: RunCode = async (language, source, input, options = {}) => {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const json = JSON.stringify(input ?? null);
  if (Buffer.byteLength(json) > MAX_INPUT_BYTES) return { ok: false, kind: 'input', message: `the input is more than ${MAX_INPUT_BYTES >> 20} MB`, log: '' };
  const job: WorkerJob = {
    language, source, input: json,
    memoryBytes: limits.memoryBytes, timeMs: limits.timeMs, outputBytes: limits.outputBytes, logBytes: limits.logBytes,
    now: options.now ?? Date.now(), seed: options.seed ?? 1,
    python: language === 'python' ? await python(limits.memoryBytes) : undefined,
  };
  const release = await slot();
  try {
    const outcome = await inWorker(job);
    if (!outcome.ok) return { ok: false, kind: outcome.kind, message: outcome.message, line: outcome.line, log: outcome.log };
    return { ok: true, value: JSON.parse(outcome.json) as unknown, log: outcome.log };
  } finally {
    release();
  }
};

function inWorker(job: WorkerJob): Promise<WorkerOutcome> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./sandboxWorker.util.ts', import.meta.url), {
      workerData: job,
      // The thread's own JavaScript heap (the input and output strings); the engine's memory is capped above.
      resourceLimits: { maxOldGenerationSizeMb: 1024, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 },
      // What the thread itself writes (Node's warnings) is dropped; the code's own output is its log.
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();
    let settled = false;
    const end = (outcome: WorkerOutcome | Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (outcome instanceof Error) reject(outcome); else resolve(outcome);
    };
    let timer = setTimeout(() => end(new Error('the sandbox did not start')), START_MS);
    worker.on('message', (m: WorkerMessage) => {
      if (m.type === 'started') {
        clearTimeout(timer);
        timer = setTimeout(() => end({ ok: false, kind: 'timeout', message: 'the code ran past its time limit', log: '' }), job.timeMs + 250);
      } else end(m.outcome);
    });
    worker.on('error', (e: Error) => {
      const memory = (e as { code?: string }).code === 'ERR_WORKER_OUT_OF_MEMORY';
      end(memory ? { ok: false, kind: 'memory', message: 'the code ran out of memory', log: '' } : { ok: false, kind: 'runtime', message: `the sandbox stopped: ${e.message}`, log: '' });
    });
    worker.on('exit', (code) => end({ ok: false, kind: 'runtime', message: `the sandbox stopped (exit code ${code})`, log: '' }));
  });
}
