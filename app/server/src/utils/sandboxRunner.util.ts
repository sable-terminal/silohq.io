// The sandbox runner (ENG-629): the only process that runs sandboxed code (D323). A service process hands it each run
// (sandbox.util.ts) and never runs the code itself, so a fault that escaped an engine would find a process holding
// no credentials, no database connection and no secrets, not the service that holds them.
//
// Why: Node is built without V8's own sandbox (v8_enable_sandbox is 0), so the only boundary inside a process is V8's
// WebAssembly isolation; V8 bugs of that class were exploited in the wild in 2026 (docs/siloRuntimeInvestigation.doc.md,
// "Escape surface").
//
// Two ways to reach it, the same runs and answers either way:
// - over its IPC channel, as the child process a service process starts for itself (development, tests, npm run try):
//   started with an empty environment and under Node's permission model, which here refuses the network, child
//   processes, addons and the inspector, and limits the main thread's file reads to the runner's own code and packages.
//   Node does not hold that file limit inside worker threads (checked on Node 24 and 25), so it is a further layer,
//   not the boundary.
// - over HTTP, as the cell's runner pods (SANDBOX_RUNNER_URL): POST /run with a run, GET /healthz, GET /facts. The pod
//   is what isolates it there: its own node pool, under gVisor where the cell has it (runtimeClassName), no service
//   account token, no Secret or credential mounted, not root, a read-only root filesystem, no capabilities, the
//   runtime's seccomp profile, and a network policy letting only Silo's services reach it and it reach nothing.
//   Anything that can reach it can only spend its CPU: it holds nothing to take.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { runJob } from './sandboxHost.util.ts';
import type { RunnerJob, WorkerOutcome } from './sandboxWorker.util.ts';

/** What the runner says about itself, so a test or an operator can check it holds nothing (no values, names only). */
export interface RunnerFacts {
  pid: number;
  /** The names of the environment variables it was given. */
  environment: string[];
  /** Whether Node's permission model is on, and what it grants (undefined where this Node cannot say). */
  permissionModel: boolean;
  network: boolean | undefined;
  childProcesses: boolean | undefined;
}

export type RunnerRequest = { id: number; job: RunnerJob } | { id: number; facts: true };
export type RunnerReply = { id: number; outcome: WorkerOutcome } | { id: number; error: string } | { id: number; facts: RunnerFacts };

/** The request body's bound: the input's own bound (64 MB), the source and the rest. */
const MAX_REQUEST_BYTES = 96 << 20;

export function runnerFacts(): RunnerFacts {
  const permission = (process as { permission?: { has(scope: string, reference?: string): boolean } }).permission;
  const grants = (scope: string): boolean | undefined => {
    try { return permission?.has(scope); } catch { return undefined; }
  };
  return {
    pid: process.pid,
    environment: Object.keys(process.env).sort(),
    permissionModel: permission !== undefined && process.execArgv.includes('--permission'),
    network: grants('net'),
    childProcesses: grants('child'),
  };
}

async function answer(request: RunnerRequest): Promise<RunnerReply> {
  if ('facts' in request) return { id: request.id, facts: runnerFacts() };
  try {
    return { id: request.id, outcome: await runJob(request.job) };
  } catch (error) {
    return { id: request.id, error: error instanceof Error ? error.message : 'the sandbox failed' };
  }
}

/** As a child process: runs arrive on the IPC channel; the runner ends when its parent does. */
export function serveOverIpc(): void {
  const send = process.send?.bind(process);
  if (send === undefined) throw new Error('the runner was not started with an IPC channel');
  process.on('message', (request: RunnerRequest) => { void answer(request).then((reply) => send(reply)); });
  process.on('disconnect', () => process.exit(0));
}

function body(req: IncomingMessage): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) { resolve(undefined); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function isJob(value: unknown): value is RunnerJob {
  const j = value as Partial<RunnerJob> | null;
  return typeof j === 'object' && j !== null && (j.language === 'python' || j.language === 'typescript' || j.language === 'wasi')
    && typeof j.source === 'string' && typeof j.input === 'string'
    && (j.moduleBase64 === undefined || typeof j.moduleBase64 === 'string')
    && (j.lineOffset === undefined || typeof j.lineOffset === 'number') && (j.sourceFile === undefined || typeof j.sourceFile === 'string')
    && [j.memoryBytes, j.timeMs, j.outputBytes, j.logBytes, j.now, j.seed].every((n) => typeof n === 'number' && Number.isFinite(n));
}

/** As a pod: runs arrive over HTTP. */
export function serveOverHttp(port: number, host = '0.0.0.0'): Promise<Server> {
  const server = createServer((req, res) => {
    const reply = (status: number, value: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    };
    if (req.method === 'GET' && req.url === '/healthz') return reply(200, { ok: true });
    if (req.method === 'GET' && req.url === '/facts') return reply(200, runnerFacts());
    if (req.method !== 'POST' || req.url !== '/run') return reply(404, { error: 'not found' });
    void body(req).then(async (text) => {
      if (text === undefined) return reply(413, { error: 'the run is too large' });
      let job: unknown;
      try { job = JSON.parse(text); } catch { return reply(400, { error: 'the run is not JSON' }); }
      if (!isJob(job)) return reply(400, { error: 'the run is malformed' });
      const answered = await answer({ id: 0, job });
      return reply(200, 'outcome' in answered ? { outcome: answered.outcome } : answered);
    }, () => reply(400, { error: 'the run could not be read' }));
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve(server)));
}
