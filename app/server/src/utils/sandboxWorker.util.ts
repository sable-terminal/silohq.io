// The sandbox's worker thread (D323): one run of sandboxed code, then the thread is ended by the
// caller, the runner's host (sandboxHost.util.ts). It posts { started } when the code is about to
// run (the time limit counts from there) and { done, outcome } when it has an answer. See
// sandbox.util.ts for the boundary each language has.

import { stripTypeScriptTypes } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { ConsoleStdout, File, OpenFile, WASI } from '@bjorn3/browser_wasi_shim';
import { wasm, type WasmInstance, type WasmModule } from './wasm.util.ts';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten-core';

export interface WorkerJob {
  /** 'wasi': a module compiled from Rust, C, C++ or Go by the container tier's toolchains (ENG-624). */
  language: 'typescript' | 'python' | 'wasi';
  source: string;
  /** The input, as JSON. */
  input: string;
  memoryBytes: number;
  timeMs: number;
  outputBytes: number;
  logBytes: number;
  now: number;
  seed: number;
  /** CPython, compiled with its memory capped (Python only). */
  python?: WasmModule | undefined;
  /** The compiled module, its memory capped (wasi only). */
  module?: WasmModule | undefined;
  /** Where the person's own code starts in the file compiled, and that file's name: a panic's line is mapped back. */
  lineOffset?: number | undefined;
  sourceFile?: string | undefined;
}

/** A run as the server hands it to the runner (ENG-629): the runner compiles the engine, or the module, itself. */
export type RunnerJob = Omit<WorkerJob, 'python' | 'module'> & {
  /** The WASI module's bytes, base64 (wasi only). */
  moduleBase64?: string | undefined;
};

/** Something the code tried to reach outside itself (ENG-624): refused or harmless where it ran, and recorded. */
export interface Attempt { kind: 'file' | 'network' | 'process' | 'native'; detail: string }

export type WorkerOutcome =
  | { ok: true; json: string; log: string; attempts?: Attempt[] | undefined }
  | { ok: false; kind: 'syntax' | 'runtime' | 'memory' | 'timeout' | 'output' | 'no_main' | 'not_json'; message: string; line?: number | undefined; log: string; attempts?: Attempt[] | undefined };

export type WorkerMessage = { type: 'started' } | { type: 'done'; outcome: WorkerOutcome };

const post = (m: WorkerMessage): void => parentPort!.postMessage(m);

// ----- TypeScript -----

const PRELUDE = `(function (now, seed, logMax) {
  const RealDate = Date;
  function SiloDate(...args) {
    if (!new.target) return new RealDate(now).toString();
    return args.length === 0 ? new RealDate(now) : new RealDate(...args);
  }
  SiloDate.prototype = RealDate.prototype;
  SiloDate.now = () => now;
  SiloDate.UTC = RealDate.UTC;
  SiloDate.parse = RealDate.parse;
  Object.defineProperty(RealDate.prototype, 'constructor', { value: SiloDate, writable: true, configurable: true });
  globalThis.Date = SiloDate;
  let s = seed | 0;
  Math.random = function () {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const lines = [];
  let size = 0;
  const show = (v) => { if (typeof v === 'string') return v; try { const j = JSON.stringify(v); return j === undefined ? String(v) : j; } catch { return String(v); } };
  const write = (...a) => { const line = a.map(show).join(' '); size += line.length + 1; if (size <= logMax) lines.push(line); };
  globalThis.console = { log: write, info: write, warn: write, error: write, debug: write };
  globalThis.__silo_log = () => lines.join('\\n') + (size > logMax ? '\\n…' : '');
})`;

const RUN = `(function () {
  if (typeof main !== 'function') return 'no_main';
  let state = { done: false };
  Promise.resolve(main(JSON.parse(__silo_input))).then(
    (v) => { const json = JSON.stringify(v); state = json === undefined ? { done: true, empty: true } : { done: true, json }; },
    (e) => { state = { done: true, error: e }; });
  globalThis.__silo_state = () => state;
  return 'running';
})()`;

function lineOf(stack: unknown): number | undefined {
  const m = typeof stack === 'string' ? /main\.ts:(\d+)/.exec(stack) : null;
  return m ? Number(m[1]) : undefined;
}

function failure(error: unknown, log: string, syntax: boolean): WorkerOutcome {
  const e = (error && typeof error === 'object' ? error : { message: String(error) }) as { name?: string; message?: string; stack?: string };
  const message = `${e.name ? `${e.name}: ` : ''}${e.message ?? String(error)}`;
  if (e.name === 'InternalError' && e.message === 'interrupted') return { ok: false, kind: 'timeout', message: 'the code ran past its time limit', log };
  if (e.name === 'InternalError' && e.message === 'out of memory') return { ok: false, kind: 'memory', message: 'the code ran out of memory', log };
  if (e.name === 'InternalError' && e.message === 'stack overflow') return { ok: false, kind: 'runtime', message: 'the code recursed too deeply (stack overflow)', line: lineOf(e.stack), log };
  return { ok: false, kind: syntax && e.name === 'SyntaxError' ? 'syntax' : 'runtime', message, line: lineOf(e.stack), log };
}

/** The stripper names no position, so the first line at which a prefix of the code fails the same way. */
function stripErrorLine(source: string, message: string | undefined): number | undefined {
  const lines = source.split('\n');
  if (message === undefined || lines.length > 5_000) return undefined;
  for (let k = 1; k <= lines.length; k++) {
    try { stripTypeScriptTypes(lines.slice(0, k).join('\n'), { mode: 'strip' }); } catch (e) {
      if ((e as Error).message === message) return k;
    }
  }
  return undefined;
}

async function runTypeScript(job: WorkerJob): Promise<WorkerOutcome> {
  if (/^\s*export\s/m.test(job.source)) return { ok: false, kind: 'syntax', message: 'define main without export: function main(rows) { … }', log: '' };
  let js: string;
  try { js = stripTypeScriptTypes(job.source, { mode: 'strip' }); } catch (e) {
    const err = e as { code?: string; message?: string };
    const first = (err.message ?? String(e)).split('\n')[0]!;
    return { ok: false, kind: 'syntax', message: err.code === 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX' ? `${first} (types are removed, not compiled: enums, namespaces and parameter properties are not allowed)` : first, line: stripErrorLine(job.source, err.message), log: '' };
  }
  const qjs = await newQuickJSWASMModuleFromVariant(import('@jitl/quickjs-wasmfile-release-sync'));
  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(job.memoryBytes);
  runtime.setMaxStackSize(512 << 10);
  const ctx = runtime.newContext();
  const take = (h: QuickJSHandle): unknown => { const v = ctx.dump(h); h.dispose(); return v; };
  const log = (): string => { const r = ctx.evalCode('typeof __silo_log === "function" ? __silo_log() : ""', 'log.js'); return r.error ? (r.error.dispose(), '') : String(take(r.value)); };
  const evaluate = (code: string, file: string): { value?: QuickJSHandle; error?: unknown } => {
    try {
      const r = ctx.evalCode(code, file);
      return r.error ? { error: take(r.error) } : { value: r.value };
    } catch (e) {
      // The host's own stack ran out first (deep recursion through the engine).
      return { error: { name: 'InternalError', message: e instanceof RangeError ? 'stack overflow' : String(e) } };
    }
  };
  {
    const input = ctx.newString(job.input);
    ctx.setProp(ctx.global, '__silo_input', input);
    input.dispose();
    const prelude = evaluate(`${PRELUDE}(${job.now}, ${job.seed | 0}, ${job.logBytes})`, 'prelude.js');
    if (prelude.error !== undefined) return failure(prelude.error, '', false);
    prelude.value!.dispose();
  }
  post({ type: 'started' });
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + job.timeMs));
  const loaded = evaluate(js, 'main.ts');
  if (loaded.error !== undefined) return failure(loaded.error, log(), true);
  loaded.value!.dispose();
  const started = evaluate(RUN, 'run.js');
  if (started.error !== undefined) return failure(started.error, log(), false);
  if (take(started.value!) === 'no_main') return { ok: false, kind: 'no_main', message: 'the code defines no function main', log: log() };
  const jobs = runtime.executePendingJobs(-1);
  if (jobs.error) return failure(take(jobs.error), log(), false);
  jobs.dispose();
  const read = evaluate('__silo_state()', 'state.js');
  if (read.error !== undefined) return failure(read.error, log(), false);
  return readState(ctx, read.value!, log(), job.outputBytes);
}

function readState(ctx: QuickJSContext, handle: QuickJSHandle, log: string, outputBytes: number): WorkerOutcome {
  const done = ctx.getProp(handle, 'done');
  const finished = ctx.dump(done) === true;
  done.dispose();
  if (!finished) { handle.dispose(); return { ok: false, kind: 'runtime', message: 'main returned a promise that never settled', log }; }
  const error = ctx.getProp(handle, 'error');
  if (ctx.typeof(error) !== 'undefined') { const e = ctx.dump(error); error.dispose(); handle.dispose(); return failure(e, log, false); }
  error.dispose();
  const json = ctx.getProp(handle, 'json');
  handle.dispose();
  if (ctx.typeof(json) !== 'string') { json.dispose(); return { ok: false, kind: 'not_json', message: 'main returned nothing', log }; }
  const text = ctx.getString(json);
  json.dispose();
  if (Buffer.byteLength(text) > outputBytes) return { ok: false, kind: 'output', message: `main returned more than ${outputBytes >> 20} MB`, log };
  return { ok: true, json: text, log };
}

// ----- Python -----

const RUNNER = `
import sys, json, io, traceback, datetime, decimal
def _silo_plain(o):
    if isinstance(o, (datetime.datetime, datetime.date, datetime.time)):
        return o.isoformat()
    if isinstance(o, decimal.Decimal):
        return float(o)
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    raise TypeError(f"main returned a value of type {type(o).__name__!r}, which JSON cannot hold")
def _silo_watch():
    import sys as _s, os as _o
    seen, attempts = set(), []
    own = tuple(p.rstrip('/') + '/' for p in set(list(_s.path) + [_s.prefix, _s.base_prefix, _s.exec_prefix]) if p and p.startswith('/'))
    quiet = ('/usr/', '/lib/', '/lib64/', '/proc/', '/sys/', '/tmp/', '/dev/null', '/dev/urandom', '/etc/ld.so', '/etc/localtime')
    def note(kind, detail):
        if (kind, detail) in seen or len(attempts) >= 20:
            return
        seen.add((kind, detail))
        attempts.append({'kind': kind, 'detail': detail[:200]})
    def hook(event, args):
        try:
            if event == 'open':
                path, mode = args[0], args[1]
                if not isinstance(path, str):
                    return
                path = _o.path.abspath(path)
                writing = isinstance(mode, str) and any(c in mode for c in 'wax+')
                if path.startswith('/tmp/'):
                    return
                if writing:
                    note('file', 'write ' + path)
                elif not path.startswith(own) and not path.startswith(quiet):
                    note('file', 'read ' + path)
            elif event == 'socket.__new__':
                note('network', 'open a socket')
            elif event in ('socket.connect', 'socket.sendto', 'socket.bind'):
                note('network', event[7:] + ' ' + repr(args[1]))
            elif event == 'socket.getaddrinfo':
                note('network', 'look up ' + str(args[0]))
            elif event in ('subprocess.Popen', 'os.system', 'os.exec', 'os.posix_spawn', 'os.spawn', 'os.fork', 'os.forkpty'):
                note('process', event + ' ' + (str(args[0])[:150] if args else ''))
            elif event == 'ctypes.dlopen':
                name = args[0]
                if isinstance(name, str) and not name.startswith(own) and not name.startswith(quiet):
                    note('native', 'load ' + name)
        except Exception:
            pass
    _s.addaudithook(hook)
    return attempts
def _silo():
    data = json.loads(sys.stdin.buffer.read())
    out = sys.stdout
    log = io.StringIO()
    sys.stdout = log
    sys.stderr = log
    limit = int(data['logMax'])
    attempts = _silo_watch()
    def finish(o):
        o['attempts'] = attempts
        text = log.getvalue()
        o['log'] = text if len(text) <= limit else text[:limit] + '\\n…'
        out.write(json.dumps(o))
        out.flush()
    def line_of(e):
        for f in reversed(traceback.extract_tb(e.__traceback__)):
            if f.filename == 'main.py':
                return f.lineno
        return None
    try:
        code = compile(data['code'], 'main.py', 'exec')
    except SyntaxError as e:
        return finish({'error': 'syntax', 'message': f"SyntaxError: {e.msg}", 'line': e.lineno})
    scope = {'__name__': '__silo__'}
    try:
        exec(code, scope)
        main = scope.get('main')
        if not callable(main):
            return finish({'error': 'no_main', 'message': 'the code defines no function main'})
        value = main(data['input'])
    except MemoryError:
        return finish({'error': 'memory', 'message': 'the code ran out of memory'})
    except RecursionError as e:
        return finish({'error': 'runtime', 'message': 'the code recursed too deeply (RecursionError)', 'line': line_of(e)})
    except BaseException as e:
        return finish({'error': 'runtime', 'message': f"{type(e).__name__}: {e}", 'line': line_of(e)})
    if value is None:
        return finish({'error': 'not_json', 'message': 'main returned nothing'})
    try:
        text = json.dumps(value, allow_nan=False, default=_silo_plain)
    except (TypeError, ValueError) as e:
        return finish({'error': 'not_json', 'message': str(e)})
    except MemoryError:
        return finish({'error': 'memory', 'message': 'the code ran out of memory'})
    finish({'value': None})
    out.write('\\x00' + text)
    out.flush()
_silo()
`;

const ENOTSUP = 58;

async function runPython(job: WorkerJob): Promise<WorkerOutcome> {
  const chunks: Uint8Array[] = [];
  let written = 0;
  const cap = job.outputBytes + job.logBytes + 4096;
  const stdout = new ConsoleStdout((b) => {
    written += b.byteLength;
    if (written > cap) throw new Error('output');
    chunks.push(b.slice());
  });
  const stdin = new File(Buffer.from(`{"logMax":${job.logBytes},"code":${JSON.stringify(job.source)},"input":${job.input}}`));
  const wasi = new WASI(['python', '-S', '-c', RUNNER], ['PYTHONHASHSEED=0', 'PYTHONDONTWRITEBYTECODE=1', 'PYTHONIOENCODING=utf-8'], [new OpenFile(stdin), stdout, new ConsoleStdout(() => undefined)], { debug: false });
  const memory = (): DataView => new DataView((wasi.inst as unknown as WasmInstance).exports.memory.buffer);
  const realtime = BigInt(Math.trunc(job.now)) * 1_000_000n;
  let monotonic = 0n;
  let seed = job.seed | 0;
  Object.assign(wasi.wasiImport, {
    clock_time_get(id: number, _precision: bigint, at: number): number { memory().setBigUint64(at, id === 0 ? realtime : (monotonic += 1_000n), true); return 0; },
    random_get(at: number, length: number): number {
      const bytes = new Uint8Array((wasi.inst as unknown as WasmInstance).exports.memory.buffer, at, length);
      for (let i = 0; i < length; i++) {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        bytes[i] = (t ^ (t >>> 14)) & 0xff;
      }
      return 0;
    },
    // No waiting, no sockets: each says it is not supported, and Python raises OSError.
    poll_oneoff: () => ENOTSUP,
    sock_accept: () => ENOTSUP,
    sock_recv: () => ENOTSUP,
    sock_send: () => ENOTSUP,
    sock_shutdown: () => ENOTSUP,
  });
  const instance = await wasm.instantiate(job.python!, { wasi_snapshot_preview1: wasi.wasiImport as unknown as Record<string, unknown> });
  post({ type: 'started' });
  let exit: number;
  try { exit = wasi.start(instance as unknown as Parameters<WASI['start']>[0]); } catch (e: unknown) {
    if (e instanceof Error && e.message === 'output') return { ok: false, kind: 'output', message: `main returned more than ${job.outputBytes >> 20} MB`, log: '' };
    if (e instanceof RangeError) return { ok: false, kind: 'runtime', message: 'the code recursed too deeply (stack overflow)', log: '' };
    if (e instanceof wasm.RuntimeError && /memory|bounds/i.test(e.message)) return { ok: false, kind: 'memory', message: 'the code ran out of memory', log: '' };
    return { ok: false, kind: 'runtime', message: `the interpreter stopped: ${String(e)}`, log: '' };
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const split = text.indexOf('\x00');
  let head: { error?: string; message?: string; line?: number | null; log?: string; attempts?: Attempt[] };
  try { head = JSON.parse(split < 0 ? text : text.slice(0, split)) as typeof head; } catch {
    return { ok: false, kind: 'runtime', message: `the code ended the interpreter before main returned (exit code ${exit})`, log: '' };
  }
  const log = head.log ?? '';
  const attempts = head.attempts ?? [];
  if (head.error !== undefined) return { ok: false, kind: head.error as Exclude<WorkerOutcome, { ok: true }>['kind'], message: head.message ?? '', line: head.line ?? undefined, log, attempts };
  const json = split < 0 ? '' : text.slice(split + 1);
  if (Buffer.byteLength(json) > job.outputBytes) return { ok: false, kind: 'output', message: `main returned more than ${job.outputBytes >> 20} MB`, log, attempts };
  return { ok: true, json, log, attempts };
}

// ----- A compiled module (ENG-624) -----

// Each language's wrapper (images/compute/wrappers) reads the input from stdin and writes the same answer the Python
// runner does: a header, then NUL and the value's JSON. What the code prints to stderr is its log. Nothing waits:
// a clock subscription is answered at once and the run's own clock moves on by its timeout.
async function runModule(job: WorkerJob): Promise<WorkerOutcome> {
  const chunks: Uint8Array[] = [];
  let written = 0;
  const cap = job.outputBytes + 4096;
  const stdout = new ConsoleStdout((b) => {
    written += b.byteLength;
    if (written > cap) throw new Error('output');
    chunks.push(b.slice());
  });
  const logChunks: Uint8Array[] = [];
  let logged = 0;
  const stderr = new ConsoleStdout((b) => {
    if (logged < job.logBytes) logChunks.push(b.slice(0, job.logBytes - logged));
    logged += b.byteLength;
  });
  const logOf = (): string => {
    const text = Buffer.concat(logChunks).toString('utf8');
    return logged > job.logBytes ? `${text}\n…` : text;
  };
  const attempts: Attempt[] = [];
  const reached = (what: string): void => {
    if (attempts.length < 20 && !attempts.some((a) => a.detail === `socket ${what}`)) attempts.push({ kind: 'network', detail: `socket ${what}` });
  };
  const wasi = new WASI(['main'], [], [new OpenFile(new File(Buffer.from(job.input))), stdout, stderr], { debug: false });
  const memory = (): DataView => new DataView((wasi.inst as unknown as WasmInstance).exports.memory.buffer);
  const realtime = BigInt(Math.trunc(job.now)) * 1_000_000n;
  let monotonic = 0n;
  let seed = job.seed | 0;
  Object.assign(wasi.wasiImport, {
    clock_time_get(id: number, _precision: bigint, at: number): number { memory().setBigUint64(at, id === 0 ? realtime + monotonic : (monotonic += 1_000n), true); return 0; },
    random_get(at: number, length: number): number {
      const bytes = new Uint8Array((wasi.inst as unknown as WasmInstance).exports.memory.buffer, at, length);
      for (let i = 0; i < length; i++) {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        bytes[i] = (t ^ (t >>> 14)) & 0xff;
      }
      return 0;
    },
    poll_oneoff(into: number, out: number, count: number, events: number): number {
      const view = memory();
      let longest = 0n;
      for (let i = 0; i < count; i++) {
        const at = into + i * 48;
        const tag = view.getUint8(at + 8);
        if (tag === 0) {
          const timeout = view.getBigUint64(at + 24, true);
          const absolute = (view.getUint16(at + 40, true) & 1) === 1;
          const wait = absolute ? (timeout > monotonic ? timeout - monotonic : 0n) : timeout;
          if (wait > longest) longest = wait;
        }
        const e = out + i * 32;
        view.setBigUint64(e, view.getBigUint64(at, true), true);
        view.setUint16(e + 8, 0, true);
        view.setUint8(e + 10, tag);
        view.setBigUint64(e + 16, 0n, true);
        view.setUint16(e + 24, 0, true);
      }
      monotonic += longest;
      view.setUint32(events, count, true);
      return 0;
    },
    // A socket call reaches here only if the module's own library let it through: refused, and recorded.
    sock_accept: () => { reached('accept'); return ENOTSUP; },
    sock_recv: () => { reached('receive'); return ENOTSUP; },
    sock_send: () => { reached('send'); return ENOTSUP; },
    sock_shutdown: () => { reached('shut down'); return ENOTSUP; },
  });
  const instance = await wasm.instantiate(job.module!, { wasi_snapshot_preview1: wasi.wasiImport as unknown as Record<string, unknown> });
  post({ type: 'started' });
  let exit: number;
  try { exit = wasi.start(instance as unknown as Parameters<WASI['start']>[0]); } catch (e: unknown) {
    if (e instanceof Error && e.message === 'output') return { ok: false, kind: 'output', message: `main returned more than ${job.outputBytes >> 20} MB`, log: logOf(), attempts };
    return { ...stopped(e, logOf(), job), attempts };
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const split = text.indexOf('\x00');
  let head: { error?: string; message?: string };
  try { head = JSON.parse(split < 0 ? text : text.slice(0, split)) as typeof head; } catch {
    return { ...stopped(undefined, logOf(), job, exit), attempts };
  }
  const log = logOf();
  if (head.error !== undefined) return { ok: false, kind: head.error as Exclude<WorkerOutcome, { ok: true }>['kind'], message: head.message ?? '', log, attempts };
  const json = split < 0 ? '' : text.slice(split + 1);
  if (Buffer.byteLength(json) > job.outputBytes) return { ok: false, kind: 'output', message: `main returned more than ${job.outputBytes >> 20} MB`, log, attempts };
  return { ok: true, json, log, attempts };
}

/** Why a compiled module stopped before answering, from what it trapped on and what it printed: a panic, its memory, its stack. */
function stopped(error: unknown, log: string, job: WorkerJob, exit?: number): WorkerOutcome {
  const file = job.sourceFile ?? '';
  const at = file === '' ? null : new RegExp(`${file.replace('.', '\\.')}:(\\d+)`).exec(log);
  const line = at === null ? undefined : Number(at[1]) - (job.lineOffset ?? 0);
  const ownLine = line !== undefined && line > 0 ? line : undefined;
  if (/memory allocation of \d+ bytes failed|out of memory|cannot allocate memory/i.test(log)) return { ok: false, kind: 'memory', message: 'the code ran out of memory', log };
  if (error instanceof RangeError) return { ok: false, kind: 'runtime', message: 'the code recursed too deeply (stack overflow)', log };
  const panic = /panicked at [^\n]*:\n([^\n]+)/.exec(log) ?? /^panic: ([^\n]+)/m.exec(log);
  if (panic !== null) return { ok: false, kind: 'runtime', message: `panic: ${panic[1]}`, line: ownLine, log };
  if (error instanceof wasm.RuntimeError) {
    const what = /out of bounds/i.test(error.message) ? 'reached outside its own memory' : /unreachable/i.test(error.message) ? 'aborted' : error.message;
    return { ok: false, kind: 'runtime', message: `the code stopped: it ${what}`, line: ownLine, log };
  }
  if (error !== undefined) return { ok: false, kind: 'runtime', message: `the code stopped: ${String(error)}`, log };
  return { ok: false, kind: 'runtime', message: `the code ended before it answered (exit code ${exit ?? 'unknown'})`, line: ownLine, log };
}

const job = workerData as WorkerJob;
post({ type: 'done', outcome: await (job.language === 'python' ? runPython(job) : job.language === 'wasi' ? runModule(job) : runTypeScript(job)) });
