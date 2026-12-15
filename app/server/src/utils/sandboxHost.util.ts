// The sandbox's host (ENG-629): runs sandboxed code (D323), each run in its own worker thread, inside the runner process
// (sandboxRunner.util.ts), never inside a service process. Only the runner imports this module, and
// tests/architecture/sandbox.test.ts holds that. What each language's boundary is: sandbox.util.ts.
//
// - Python's engine, CPython for WASI, is compiled once per memory cap and kept: the runner stays warm between runs.
// - A module compiled from Rust, C, C++ or Go (ENG-624) is compiled for V8 once per module and memory cap, and the
//   last few are kept by their hash.
// - Each run is its own worker thread, ended when it answers or at its time limit (counted from when the code starts,
//   after the engine has loaded), so a run that never yields, or crashes its engine, costs that thread and nothing else.
// - At most a few run at once; the rest wait.

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { RunnerJob, WorkerJob, WorkerMessage, WorkerOutcome } from './sandboxWorker.util.ts';
import { wasm, type WasmModule } from './wasm.util.ts';

/** How long a worker may take to load its engine before it is given up on. */
const START_MS = 15_000;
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

const MODULES_KEPT = 32;
const modules = new Map<string, Promise<WasmModule>>();

/** A compiled module from its bytes, its memory capped; the last few kept by hash and cap. */
function compiledModule(base64: string, memoryBytes: number): Promise<WasmModule> {
  const bytes = Buffer.from(base64, 'base64');
  const pages = Math.max(1, Math.floor(memoryBytes / PAGE));
  const key = `${createHash('sha256').update(bytes).digest('hex')}:${pages}`;
  let compiled = modules.get(key);
  if (compiled === undefined) {
    compiled = (async () => wasm.compile(capMemory(bytes, pages)))();
    compiled.catch(() => modules.delete(key));
    modules.set(key, compiled);
    if (modules.size > MODULES_KEPT) modules.delete(modules.keys().next().value!);
  } else {
    modules.delete(key);
    modules.set(key, compiled);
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

/** One run, in its own worker thread, within its limits. Never throws for the code's own faults. */
export async function runJob(job: RunnerJob): Promise<WorkerOutcome> {
  const { moduleBase64, ...rest } = job;
  let module: WasmModule | undefined;
  if (job.language === 'wasi') {
    if (moduleBase64 === undefined) return { ok: false, kind: 'runtime', message: 'the run carries no module', log: '' };
    try {
      module = await compiledModule(moduleBase64, job.memoryBytes);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return /needs \d+ bytes of memory/.test(message)
        ? { ok: false, kind: 'memory', message: `the code ${message.replace(/^the module /, '')}, more than its limit`, log: '' }
        : { ok: false, kind: 'runtime', message: `the module could not be loaded: ${message}`, log: '' };
    }
  }
  const workerJob: WorkerJob = { ...rest, python: job.language === 'python' ? await python(job.memoryBytes) : undefined, module };
  const release = await slot();
  try {
    return await inWorker(workerJob);
  } finally {
    release();
  }
}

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
