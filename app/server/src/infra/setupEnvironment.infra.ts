// D432 (Tommy: "literally just into the users enviroment, create what they need and then drop it"): a throwaway
// environment for one person's request, in which a provider's own command-line tool makes what a connection needs (an
// app, a key) at the provider. Started for the request, given only what the run needs, and deleted when it ends,
// however it ends: nothing is installed in Silo itself, nothing is kept in it, and nothing of one run reaches another.
//
// - What runs: the tool, installed from its registry (npm) at the version the connector pins, then the connector's steps
//   in order, each the tool's own arguments (never a shell) or a file written for it. A small driver inside does this
//   and prints what each step printed, bounded, after a marker; Silo reads that and nothing else.
// - What it is given: the person's credential for the tool, as environment variables for that run only (never in a
//   command line, a file or a log); the address of its own way out (allowlistProxy.infra.ts), which reaches the tool's
//   registry and the provider and nothing else.
// - Where: a pod on the cell's Kubernetes (hosted and self-managed cells), in a namespace whose network policy lets it
//   reach only the proxy, hardened (no service account token, not root, read-only root filesystem, no capabilities, a
//   deadline, a sandboxed runtime where the cell names one), its Secret and the pod deleted after; or a Docker container
//   on the machine running npm run try. Never on an air-gapped install (config/setup.config.ts refuses it).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { AppError } from '../utils/errors.util.ts';
import type { SetupConfig } from '../config/setup.config.ts';
import { startAllowlistProxy, type AllowlistProxy } from './allowlistProxy.infra.ts';
import { createKubernetesClient, type KubernetesClient } from './kubernetes.infra.ts';

/** One run: the tool, its steps, the credential it is given, and the hosts it may reach. */
export interface SetupPlan {
  tool: { registry: 'npm'; package: string; version: string; bin: string };
  steps: readonly ({ kind: 'run'; argv: readonly string[]; cwd?: string | undefined } | { kind: 'file'; path: string; text: string })[];
  /** Environment variables for the tool: the person's credential for it. Never logged, never written to disk by Silo. */
  env: Readonly<Record<string, string>>;
  /** The provider's hosts it may reach; the registry's are added. */
  hosts: readonly string[];
  timeoutMs: number;
  /**
   * D433: the tool describing itself, for the connector's writer: no credential and no files, each step (its help) run
   * however the one before ended and within 30 seconds, then its executables and the environment variables its own
   * packages read (the package, and those in its npm scope).
   */
  describe?: boolean;
}

export interface SetupStepResult { exitCode: number; stdout: string; stderr: string }

export interface SetupResult {
  ended: 'done' | 'step_failed' | 'install_failed' | 'timed_out' | 'cancelled';
  install: { exitCode: number; stderr: string } | null;
  steps: SetupStepResult[];
  /** Hosts the run tried to reach and was refused. */
  refused: string[];
  /** D433: what a tool said of itself, where it was asked to describe itself and was installed. */
  described?: { bins: string[]; variables: string[] };
}

export interface SetupEnvironment {
  readonly kind: 'docker' | 'kubernetes';
  /** Where its tools are installed from (npm's registry unless a development one is set): the writer checks a tool there (D433). */
  readonly registry?: string;
  run(plan: SetupPlan, signal?: AbortSignal): Promise<SetupResult>;
}

/** Opens a run's own way out on the proxy: its proxy address, and the hosts refused once it is over. */
export interface SetupEgress {
  open(run: string, hosts: readonly string[]): string | Promise<string>;
  close(run: string): string[] | Promise<string[]>;
}

export const NPM_REGISTRY_HOSTS = ['registry.npmjs.org'] as const;
export const NPM_REGISTRY = 'https://registry.npmjs.org';
const MARKER = '@@silo-setup-result@@';
const OUTPUT_BOUND = 64 * 1024;
const NAME = /^[a-z0-9@/._-]{1,214}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The plan is checked before anything starts: a pinned version, a tool's name, variables by name, steps bounded. */
export function checkPlan(plan: SetupPlan): void {
  const bad = (why: string) => new AppError('validation', `the setup plan is refused: ${why}`, { code: 'setup.plan_invalid', details: { why } });
  if (!NAME.test(plan.tool.package) || !/^[a-z0-9._-]{1,64}$/.test(plan.tool.bin)) throw bad('the tool is not a package name');
  if (!VERSION.test(plan.tool.version)) throw bad('the tool\'s version is not pinned');
  if (plan.steps.length === 0 || plan.steps.length > 20) throw bad('one to twenty steps');
  if (plan.describe === true && (Object.keys(plan.env).length > 0 || plan.steps.some((x) => x.kind !== 'run'))) throw bad('a tool describes itself with no credential and no files');
  for (const name of Object.keys(plan.env)) if (!ENV_NAME.test(name) || name.startsWith('SILO_') || /PROXY|^PATH$|^HOME$|^NODE_|^NPM_CONFIG/.test(name)) throw bad(`the variable ${name}`);
  for (const step of plan.steps) {
    const where = step.kind === 'file' ? step.path : step.cwd ?? '.';
    if (where.startsWith('/') || where.split('/').includes('..')) throw bad('a path outside the run\'s folder');
    if (step.kind === 'run' && (step.argv.length > 60 || step.argv.some((a) => a.length > 4_000))) throw bad('a step\'s arguments');
    if (step.kind === 'file' && step.text.length > 256 * 1024) throw bad('a file');
  }
}

// The driver, run by node inside the environment: installs the tool, runs the steps in /work/project, and prints what
// each printed after the marker. No shell anywhere: every step is the tool's own executable with its arguments.
const DRIVER = `
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const plan = JSON.parse(process.env.SILO_SETUP_PLAN);
delete process.env.SILO_SETUP_PLAN;
const work = '/work';
const project = path.join(work, 'project');
fs.mkdirSync(path.join(work, 'home'), { recursive: true });
fs.mkdirSync(project, { recursive: true });
const bound = (b) => (b === null || b === undefined ? '' : b.toString('utf8').slice(-${OUTPUT_BOUND}));
const out = { install: null, steps: [] };
const install = spawnSync('npm', ['install', '--prefix', path.join(work, 'tool'), '--no-audit', '--no-fund', '--ignore-scripts', '--omit=dev',
  plan.tool.package + '@' + plan.tool.version], { cwd: work, env: process.env, maxBuffer: 64 * 1024 * 1024 });
out.install = { exitCode: install.status === null ? -1 : install.status, stderr: bound(install.stderr) };
if (install.status === 0) {
  const bin = path.join(work, 'tool', 'node_modules', '.bin', plan.tool.bin);
  for (const step of plan.steps) {
    if (step.kind === 'file') {
      const at = path.resolve(project, step.path);
      if (!at.startsWith(project + path.sep)) { out.steps.push({ exitCode: -1, stdout: '', stderr: 'a path outside the project' }); break; }
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, step.text);
      out.steps.push({ exitCode: 0, stdout: '', stderr: '' });
      continue;
    }
    const cwd = path.resolve(project, step.cwd || '.');
    if (cwd !== project && !cwd.startsWith(project + path.sep)) { out.steps.push({ exitCode: -1, stdout: '', stderr: 'a folder outside the project' }); break; }
    const r = spawnSync(bin, step.argv, { cwd, env: process.env, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...(plan.describe ? { timeout: 30000 } : {}) });
    out.steps.push({ exitCode: r.status === null ? -1 : r.status, stdout: bound(r.stdout), stderr: bound(r.stderr) });
    if (r.status !== 0 && !plan.describe) break;
  }
  if (plan.describe) {
    // Its executables, and the variables its own packages read: the package, and those in its npm scope where it has one.
    const modules = path.join(work, 'tool', 'node_modules');
    const own = JSON.parse(fs.readFileSync(path.join(modules, plan.tool.package, 'package.json'), 'utf8'));
    const bins = typeof own.bin === 'string' ? [plan.tool.package.split('/').pop()] : Object.keys(own.bin || {});
    const scope = plan.tool.package.startsWith('@') ? plan.tool.package.split('/')[0] : null;
    const READS = [/process\\.env\\.([A-Z][A-Z0-9_]{1,63})\\b/g, /process\\.env\\[\\s*['"\\x60]([A-Z][A-Z0-9_]{1,63})['"\\x60]\\s*\\]/g,
      /process\\.env\\[\\s*[A-Za-z_$][\\w$]*\\.([A-Z][A-Z0-9_]{1,63})\\s*\\]/g];
    const variables = new Set();
    let files = 0;
    const walk = (dir) => {
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (files >= 20000) return;
        const at = path.join(dir, e.name);
        if (e.isSymbolicLink()) continue;
        if (e.isDirectory()) {
          if (e.name !== 'node_modules') { walk(at); continue; }
          if (scope !== null) walk(path.join(at, scope));
          continue;
        }
        if (!/\\.(c|m)?js$/.test(e.name)) continue;
        files++;
        let text = '';
        try { if (fs.statSync(at).size <= 4 * 1024 * 1024) text = fs.readFileSync(at, 'utf8'); } catch { continue; }
        for (const re of READS) for (const m of text.matchAll(re)) variables.add(m[1]);
      }
    };
    walk(scope === null ? path.join(modules, plan.tool.package) : path.join(modules, scope));
    out.described = { bins, variables: [...variables].sort().slice(0, 300) };
  }
}
process.stdout.write('\\n${MARKER}' + JSON.stringify(out) + '\\n');
`;

/** The environment variables a run is given: the person's, and the way out for everything the tool and npm send. */
function runEnv(plan: SetupPlan, proxy: string, registry: string | undefined): Record<string, string> {
  return {
    ...plan.env,
    HOME: '/work/home', npm_config_cache: '/work/home/.npm', npm_config_update_notifier: 'false',
    HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, NO_PROXY: '', no_proxy: '',
    npm_config_proxy: proxy, npm_config_https_proxy: proxy, NODE_USE_ENV_PROXY: '1',
    ...(registry === undefined ? {} : { npm_config_registry: registry }),
    SILO_SETUP_PLAN: JSON.stringify({ tool: plan.tool, steps: plan.steps, describe: plan.describe === true }),
  };
}

/** What the driver printed after the marker, or a run that ended before it printed it. */
function resultOf(stdout: string, ended: SetupResult['ended'] | undefined, refused: string[]): SetupResult {
  const at = stdout.lastIndexOf(MARKER);
  if (at < 0 || ended === 'timed_out' || ended === 'cancelled') return { ended: ended ?? 'install_failed', install: null, steps: [], refused };
  const parsed = JSON.parse(stdout.slice(at + MARKER.length).trim()) as Pick<SetupResult, 'install' | 'steps' | 'described'>;
  const installed = parsed.install?.exitCode === 0;
  // A tool describing itself has ended well once it is installed and described, whatever its help commands returned.
  const failed = parsed.described === undefined && parsed.steps.some((s) => s.exitCode !== 0);
  return {
    ended: !installed ? 'install_failed' : failed ? 'step_failed' : 'done', install: parsed.install, steps: parsed.steps, refused,
    ...(parsed.described === undefined ? {} : { described: { bins: parsed.described.bins.slice(0, 20), variables: parsed.described.variables.slice(0, 300) } }),
  };
}

export interface DockerSetupSettings {
  docker: string;
  image: string;
  /** How a container reaches the proxy on this machine. */
  proxyHost: string;
  memoryMib: number;
  cpus: number;
  /** A registry other than npm's own (development: a local one). */
  registry?: string | undefined;
}

/** npm run try: a container on this machine, removed when it ends. The tool is pointed at the proxy; it is not held to it. */
export function dockerSetupEnvironment(settings: DockerSetupSettings, egress: SetupEgress): SetupEnvironment {
  return {
    kind: 'docker',
    registry: settings.registry ?? NPM_REGISTRY,
    async run(plan, signal) {
      checkPlan(plan);
      const id = randomBytes(8).toString('hex');
      const name = `silo-setup-${id}`;
      const registryHosts = settings.registry === undefined ? [...NPM_REGISTRY_HOSTS] : [new URL(settings.registry).hostname];
      const proxy = await egress.open(id, [...registryHosts, ...plan.hosts]);
      const env = runEnv(plan, proxy, settings.registry);
      // Each variable passed by name: its value goes from this process's environment to the container's, never in the
      // command line (where another user of the machine could read it).
      const args = ['run', '--rm', '--name', name, '--pull', 'missing', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only',
        '--tmpfs', '/work:rw,exec,size=1g,uid=1000,gid=1000', '--tmpfs', '/tmp:rw,size=64m', '--memory', `${settings.memoryMib}m`,
        '--cpus', String(settings.cpus), '--pids-limit', '512', '--user', '1000:1000', '--add-host', `${settings.proxyHost}:host-gateway`,
        ...Object.keys(env).flatMap((k) => ['-e', k]), settings.image, 'node', '-e', DRIVER];
      let ended: SetupResult['ended'] | undefined;
      const stdout: Buffer[] = [];
      let size = 0;
      const childEnv = { PATH: process.env['PATH'] ?? '', ...(process.env['DOCKER_HOST'] ? { DOCKER_HOST: process.env['DOCKER_HOST'] } : {}), ...env } as unknown as NodeJS.ProcessEnv;
      const child = spawn(settings.docker, args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
      const kill = (why: 'timed_out' | 'cancelled') => {
        ended ??= why;
        spawn(settings.docker, ['kill', name], { stdio: 'ignore' }).on('error', () => undefined);
      };
      const timer = setTimeout(() => kill('timed_out'), plan.timeoutMs);
      const onAbort = () => kill('cancelled');
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= 8 * OUTPUT_BOUND * 4) stdout.push(chunk);
      });
      child.stderr.resume();
      try {
        await new Promise<void>((resolve, reject) => {
          child.on('error', (error) => reject(new AppError('unavailable', 'Docker could not be started for the setup environment', {
            code: 'setup.docker_unavailable', details: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' },
          })));
          child.on('close', () => resolve());
        });
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
      return resultOf(Buffer.concat(stdout).toString('utf8'), ended, await egress.close(id));
    },
  };
}

export interface KubernetesSetupSettings {
  image: string;
  /** How a pod reaches the proxy: this process's own address in the cluster (its pod IP). */
  proxyHost: string;
  memoryMib: number;
  cpus: number;
  /** The sandboxed runtime the cell gives such pods (gVisor's, say), where it has one. */
  runtimeClass?: string | undefined;
  pollMs?: number;
}

/**
 * A hosted or self-managed cell: a pod in the client's namespace (the setup namespace, whose network policy lets its
 * pods reach only Silo's proxy), its credential in a Secret of its own, both deleted when it ends, however it ends.
 */
export function kubernetesSetupEnvironment(settings: KubernetesSetupSettings, kube: KubernetesClient,
  egress: SetupEgress): SetupEnvironment {
  const ns = kube.namespace;
  return {
    kind: 'kubernetes',
    registry: NPM_REGISTRY,
    async run(plan, signal) {
      checkPlan(plan);
      const id = randomBytes(8).toString('hex');
      const name = `silo-setup-${id}`;
      const proxy = await egress.open(id, [...NPM_REGISTRY_HOSTS, ...plan.hosts]);
      const env = runEnv(plan, proxy, undefined);
      const labels = { 'app.kubernetes.io/managed-by': 'silo', 'silo.io/setup-run': id };
      let ended: SetupResult['ended'] | undefined;
      let logs = '';
      try {
        await kube.create(`/api/v1/namespaces/${ns}/secrets`, {
          apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { name, labels }, stringData: env,
        });
        await kube.create(`/api/v1/namespaces/${ns}/pods`, {
          apiVersion: 'v1', kind: 'Pod',
          metadata: { name, labels },
          spec: {
            restartPolicy: 'Never',
            activeDeadlineSeconds: Math.ceil(plan.timeoutMs / 1000),
            automountServiceAccountToken: false,
            enableServiceLinks: false,
            ...(settings.runtimeClass === undefined ? {} : { runtimeClassName: settings.runtimeClass }),
            securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'run', image: settings.image, imagePullPolicy: 'IfNotPresent',
              command: ['node', '-e', DRIVER],
              envFrom: [{ secretRef: { name } }],
              resources: { limits: { memory: `${settings.memoryMib}Mi`, cpu: String(settings.cpus), 'ephemeral-storage': '2Gi' }, requests: { memory: '256Mi', cpu: '250m' } },
              securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
              volumeMounts: [{ name: 'work', mountPath: '/work' }, { name: 'tmp', mountPath: '/tmp' }],
            }],
            volumes: [{ name: 'work', emptyDir: { sizeLimit: '1Gi' } }, { name: 'tmp', emptyDir: { sizeLimit: '64Mi' } }],
          },
        });
        const deadline = Date.now() + plan.timeoutMs + 30_000;
        for (;;) {
          if (signal?.aborted === true) {
            ended = 'cancelled';
            break;
          }
          const pod = await kube.get<{ status?: { phase?: string; reason?: string } }>(`/api/v1/namespaces/${ns}/pods/${name}`);
          const phase = pod?.status?.phase;
          if (phase === 'Succeeded' || phase === 'Failed') {
            if (pod?.status?.reason === 'DeadlineExceeded') ended = 'timed_out';
            break;
          }
          if (Date.now() > deadline) {
            ended = 'timed_out';
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, settings.pollMs ?? 1_000));
        }
        if (ended === undefined) logs = await kube.text(`/api/v1/namespaces/${ns}/pods/${name}/log?container=run&limitBytes=${8 * OUTPUT_BOUND * 4}`) ?? '';
      } finally {
        // However it ended: the pod and its Secret are gone.
        await kube.delete(`/api/v1/namespaces/${ns}/pods/${name}?gracePeriodSeconds=0`).catch(() => undefined);
        await kube.delete(`/api/v1/namespaces/${ns}/secrets/${name}`).catch(() => undefined);
      }
      return resultOf(logs, ended, await egress.close(id));
    },
  };
}

/**
 * The cell's setup environment, from its configuration: the proxy is started the first time a run needs it, and closed
 * with the service. Undefined config: none (an air-gapped install, or a cell that has not configured one).
 */
export function createSetupEnvironment(config: SetupConfig): { environment: SetupEnvironment; close(): Promise<void> } {
  let proxy: Promise<AllowlistProxy> | undefined;
  const registryPort = config.kind === 'docker' && config.registry !== undefined ? Number(new URL(config.registry).port || 80) : undefined;
  const ensure = () => (proxy ??= startAllowlistProxy({
    port: config.proxyPort, allowPrivate: config.allowPrivate, allowHttp: config.allowPrivate,
    ...(registryPort === undefined ? {} : { allowPorts: [registryPort] }),
    ...(config.kind === 'docker' ? { hostMap: { [config.proxyHost]: '127.0.0.1' } } : {}),
  }));
  const egress: SetupEgress = {
    open: async (run, hosts) => (await ensure()).open(run, hosts, config.proxyHost),
    close: async (run) => {
      const p = await ensure();
      const refused = [...p.refused(run)];
      p.revoke(run);
      return refused;
    },
  };
  const environment = config.kind === 'docker'
    ? dockerSetupEnvironment({ docker: config.docker, image: config.image, proxyHost: config.proxyHost, memoryMib: config.memoryMib, cpus: config.cpus, registry: config.registry }, egress)
    : kubernetesSetupEnvironment({ image: config.image, proxyHost: config.proxyHost, memoryMib: config.memoryMib, cpus: config.cpus, runtimeClass: config.runtimeClass },
      createKubernetesClient({ where: config.kubernetes, tokenFile: config.tokenFile, caFile: config.caFile, namespace: config.namespace }), egress);
  return {
    environment,
    async close() {
      if (proxy !== undefined) await (await proxy).close();
    },
  };
}

