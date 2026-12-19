// ENG-628: the browser the cell runs to operate the apps Silo generates as a person would, before anyone is shown them.
// General: it holds no check of any app's. Its user (the assurance FDE's app tests, regression tests later) connects to
// the run's browser with Playwright, signs in as test identities and operates the app; this module starts the browser
// where the cell runs it and ends it, however the run ends.
//
// - Where: a pod per run in the browser namespace (hosted and self-managed cells, air-gapped included), hardened as the
//   setup environment's (D432: no service account token, not root, read-only root, no capabilities, a deadline, the
//   sandboxed runtime class), its settings in a Secret of its own, both deleted when it ends; a container per run on the
//   machine running npm run try; or this machine's Chrome (development and tests).
// - What runs: images/browser/browserServer.mjs, Playwright's server over headless Chromium, the same script everywhere.
//   Silo connects to it at a path only the run knows.
// - Its only way out: the run's own address on Silo's allowlisting proxy (allowlistProxy.infra.ts), allowing the cell's
//   own origin (its web client and gateway) and nothing else. In a pod the namespace's network policy lets it reach the
//   proxy alone (browserNamespaceObjects); in Docker and locally it is pointed at the proxy, not held to it.

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import type { BrowserConfig } from '../config/browser.config.ts';
import { AppError } from '../utils/errors.util.ts';
import { startAllowlistProxy, type AllowlistProxy } from './allowlistProxy.infra.ts';
import { createKubernetesClient, type KubernetesClient } from './kubernetes.infra.ts';

/** One run: a browser of its own, connected; closed (and its pod or container gone) by close(). */
export interface BrowserRun {
  readonly id: string;
  readonly browser: Browser;
  /** Ends the run however it went: the browser, its pod or container, and its way out. Hosts it was refused, for its record. */
  close(): Promise<string[]>;
}

export interface BrowserRunner {
  readonly kind: BrowserConfig['kind'];
  /** The cell's own origin, the one place its browsers reach. */
  readonly origin: string;
  open(options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<BrowserRun>;
  /** The proxy, with the service. */
  close(): Promise<void>;
}

/** A run's way out on the proxy: its address, and the hosts it was refused once it is over. */
export interface BrowserEgress {
  open(run: string, hosts: readonly string[]): Promise<{ server: string; username: string; password: string }>;
  close(run: string): Promise<string[]>;
}

const READY = '@@silo-browser-ready@@';
const PORT = 3000;
const START_MS = 120_000;

const unavailable = (why: string, reason: string): AppError =>
  new AppError('unavailable', `the browser runner could not start a browser: ${why}`, { code: 'browser.unavailable', details: { reason } });

export const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const server = createServer();
  server.on('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

/** The server's settings, in the one variable it reads: where Silo connects, and its way out. */
function settingsOf(port: number, wsPath: string, proxy: { server: string; username: string; password: string }, extra: { host?: string; executablePath?: string } = {}): string {
  return JSON.stringify({ port, wsPath, proxy, ...extra });
}

/** Waits for the server's ready line on a child's output, or its end. */
function readyOf(child: ChildProcess, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let seen = '';
    let errors = '';
    const timer = setTimeout(() => reject(unavailable(`${what} did not start in time`, 'start_timed_out')), START_MS);
    child.stdout?.on('data', (chunk: Buffer) => {
      seen = (seen + chunk.toString('utf8')).slice(-4_096);
      if (seen.includes(READY)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString('utf8')).slice(-2_000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(unavailable(`${what} could not be started`, (error as NodeJS.ErrnoException).code ?? 'spawn_failed'));
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(unavailable(`${what} ended before it was ready (${code ?? 'killed'})${errors.trim() === '' ? '' : `: ${errors.trim().split('\n').slice(-2).join(' ')}`}`, 'exited'));
    });
  });
}

async function connect(endpoint: string): Promise<Browser> {
  try {
    return await chromium.connect(endpoint, { timeout: 30_000 });
  } catch (error) {
    throw unavailable(`it could not be reached (${error instanceof Error ? error.message.split('\n')[0] : 'unknown'})`, 'connect_failed');
  }
}

/** Development and tests: this machine's Chrome, started by the image's own server script. */
export function localRunner(config: Extract<BrowserConfig, { kind: 'local' }>, egress: BrowserEgress, origin: URL): Omit<BrowserRunner, 'close' | 'origin'> {
  const script = path.resolve(import.meta.dirname, '../../images/browser/browserServer.mjs');
  return {
    kind: 'local',
    async open(options = {}) {
      const id = randomBytes(8).toString('hex');
      const wsPath = `/${randomBytes(32).toString('base64url')}`;
      const proxy = await egress.open(id, [origin.hostname]);
      const port = await freePort();
      const child = spawn(process.execPath, [script], {
        env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', TMPDIR: process.env['TMPDIR'] ?? '/tmp',
          SILO_BROWSER: settingsOf(port, wsPath, proxy, { host: '127.0.0.1', executablePath: config.chromePath }) } as unknown as NodeJS.ProcessEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const end = async () => {
        if (child.exitCode === null && child.signalCode === null) {
          const gone = new Promise((resolve) => child.once('exit', resolve));
          child.kill('SIGTERM');
          await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, 5_000))]);
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
      };
      return started(id, egress, end, options, async () => {
        await readyOf(child, 'Chrome');
        return connect(`ws://127.0.0.1:${port}${wsPath}`);
      });
    },
  };
}

/** npm run try: a container per run on this machine, from the image npm run browser:image builds. */
export function dockerRunner(config: Extract<BrowserConfig, { kind: 'docker' }>, egress: BrowserEgress, origin: URL): Omit<BrowserRunner, 'close' | 'origin'> {
  return {
    kind: 'docker',
    async open(options = {}) {
      const id = randomBytes(8).toString('hex');
      const name = `silo-browser-${id}`;
      const wsPath = `/${randomBytes(32).toString('base64url')}`;
      const proxy = await egress.open(id, [origin.hostname]);
      const port = await freePort();
      // The settings go by name from this process's environment to the container's, never on its command line.
      const env = { PATH: process.env['PATH'] ?? '', ...(process.env['DOCKER_HOST'] ? { DOCKER_HOST: process.env['DOCKER_HOST'] } : {}),
        SILO_BROWSER: settingsOf(PORT, wsPath, proxy) } as unknown as NodeJS.ProcessEnv;
      const child = spawn(config.docker, ['run', '--rm', '--name', name, '--pull', 'never', '-p', `127.0.0.1:${port}:${PORT}`, '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp:rw,size=1g,uid=1000,gid=1000', '--memory', `${config.memoryMib}m`,
        '--cpus', String(config.cpus), '--pids-limit', '1024', '--user', '1000:1000', '--add-host', `${config.proxyHost}:host-gateway`,
        '-e', 'SILO_BROWSER', config.image], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const end = async () => {
        await run(config.docker, ['kill', name]);
        // ENG-655: started with --rm, the container is removed by Docker once it stops, in the background: closed only
        // once it is gone, so nothing is left behind however busy Docker is. One that will not go is removed by force.
        if (!(await removed(config.docker, name))) {
          await run(config.docker, ['rm', '-f', name]);
          await removed(config.docker, name);
        }
      };
      return started(id, egress, end, options, async () => {
        await readyOf(child, 'the browser container');
        return connect(`ws://127.0.0.1:${port}${wsPath}`);
      });
    },
  };
}

/** A docker command run to its end, its exit code (or -1 where it could not start). */
function run(docker: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(docker, args, { stdio: 'ignore' });
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code ?? -1));
  });
}

/** Whether the named container is gone, looked for again until it is or ten seconds pass (ENG-655). */
async function removed(docker: string, name: string): Promise<boolean> {
  for (let i = 0; i < 40; i += 1) {
    if (await run(docker, ['container', 'inspect', name]) !== 0) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

interface Pod { status?: { phase?: string; podIP?: string; conditions?: { type: string; status: string }[]; containerStatuses?: { state?: { waiting?: { reason?: string } } }[] } }

/** A hosted or self-managed cell: a pod per run in the browser namespace, its settings in a Secret of its own. */
export function kubernetesRunner(config: Extract<BrowserConfig, { kind: 'kubernetes' }>, kube: KubernetesClient, egress: BrowserEgress, origin: URL)
  : Omit<BrowserRunner, 'close' | 'origin'> {
  const ns = kube.namespace;
  return {
    kind: 'kubernetes',
    async open(options = {}) {
      const id = randomBytes(8).toString('hex');
      const name = `silo-browser-${id}`;
      const wsPath = `/${randomBytes(32).toString('base64url')}`;
      const proxy = await egress.open(id, [origin.hostname]);
      const labels = { 'app.kubernetes.io/managed-by': 'silo', 'app.kubernetes.io/part-of': 'silo-browser', 'silo.io/browser-run': id };
      const timeoutMs = options.timeoutMs ?? config.timeoutSeconds * 1000;
      const end = async () => {
        await kube.delete(`/api/v1/namespaces/${ns}/pods/${name}?gracePeriodSeconds=0`).catch(() => undefined);
        await kube.delete(`/api/v1/namespaces/${ns}/secrets/${name}`).catch(() => undefined);
      };
      return started(id, egress, end, options, async () => {
        await kube.create(`/api/v1/namespaces/${ns}/secrets`, {
          apiVersion: 'v1', kind: 'Secret', type: 'Opaque', metadata: { name, labels }, stringData: { SILO_BROWSER: settingsOf(PORT, wsPath, proxy) },
        });
        await kube.create(`/api/v1/namespaces/${ns}/pods`, browserPod({ name, labels, image: config.image, memoryMib: config.memoryMib, cpus: config.cpus,
          runtimeClass: config.runtimeClass, deadlineSeconds: Math.ceil(timeoutMs / 1000) + 60 }));
        const deadline = Date.now() + START_MS;
        for (;;) {
          const pod = await kube.get<Pod>(`/api/v1/namespaces/${ns}/pods/${name}`);
          const status = pod?.status;
          if (status?.phase === 'Failed' || status?.phase === 'Succeeded') throw unavailable('its pod ended before it was ready', 'pod_ended');
          const waiting = status?.containerStatuses?.[0]?.state?.waiting?.reason;
          if (waiting === 'ErrImagePull' || waiting === 'ImagePullBackOff' || waiting === 'InvalidImageName') {
            throw unavailable(`its image could not be pulled (${waiting}); an air-gapped cell mirrors it`, 'image_pull');
          }
          const ready = status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True') === true;
          if (ready && status?.podIP !== undefined) return connect(`ws://${status.podIP}:${PORT}${wsPath}`);
          if (Date.now() > deadline) throw unavailable('its pod was not ready in time', 'start_timed_out');
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
      });
    },
  };
}

/** A run's pod: hardened as the setup environment's, listening for Silo on its port, a deadline of its own. */
export function browserPod(s: { name: string; labels: Record<string, string>; image: string; memoryMib: number; cpus: number; runtimeClass?: string | undefined;
  deadlineSeconds: number }): Record<string, unknown> {
  return {
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name: s.name, labels: s.labels },
    spec: {
      restartPolicy: 'Never',
      activeDeadlineSeconds: s.deadlineSeconds,
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      ...(s.runtimeClass === undefined ? {} : { runtimeClassName: s.runtimeClass }),
      securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{
        name: 'browser', image: s.image, imagePullPolicy: 'IfNotPresent',
        envFrom: [{ secretRef: { name: s.name } }],
        ports: [{ name: 'browser', containerPort: PORT }],
        readinessProbe: { tcpSocket: { port: PORT }, periodSeconds: 1, failureThreshold: 120 },
        resources: {
          limits: { memory: `${s.memoryMib}Mi`, cpu: String(s.cpus), 'ephemeral-storage': '2Gi' },
          requests: { memory: `${Math.min(s.memoryMib, 1_024)}Mi`, cpu: '500m', 'ephemeral-storage': '1Gi' },
        },
        securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] }, runAsNonRoot: true },
        volumeMounts: [{ name: 'tmp', mountPath: '/tmp' }],
      }],
      volumes: [{ name: 'tmp', emptyDir: { sizeLimit: '1Gi' } }],
    },
  };
}

/**
 * A run once its way out is open: started and connected, or everything it began undone; then a deadline that ends it
 * whatever its user does, and a close that does so once.
 */
async function started(id: string, egress: BrowserEgress, end: () => Promise<void>, options: { timeoutMs?: number; signal?: AbortSignal },
  start: () => Promise<Browser>): Promise<BrowserRun> {
  let browser: Browser;
  try {
    browser = await start();
  } catch (error) {
    await end();
    await egress.close(id);
    throw error;
  }
  let closed: Promise<string[]> | undefined;
  const close = () => (closed ??= (async () => {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    await browser.close().catch(() => undefined);
    await end();
    return egress.close(id);
  })());
  const timer = setTimeout(() => void close(), options.timeoutMs ?? 600_000);
  const onAbort = () => void close();
  options.signal?.addEventListener('abort', onAbort, { once: true });
  return { id, browser, close };
}

/**
 * The cell's browser runner, from its configuration. Its proxy is started the first time a run needs it and allows each
 * run the cell's own origin alone: over HTTPS on its port; a development origin over plain HTTP on the loopback.
 */
export function createBrowserRunner(config: BrowserConfig): BrowserRunner {
  const origin = new URL(config.origin);
  const originPort = Number(origin.port || (origin.protocol === 'https:' ? 443 : 80));
  let proxy: Promise<AllowlistProxy> | undefined;
  const ensure = () => (proxy ??= startAllowlistProxy({
    port: config.proxyPort, allowHttp: origin.protocol === 'http:', allowPorts: [originPort], privateHosts: [origin.hostname],
  }));
  const egress: BrowserEgress = {
    async open(run, hosts) {
      const address = new URL((await ensure()).open(run, hosts, config.proxyHost));
      return { server: `http://${address.host}`, username: decodeURIComponent(address.username), password: decodeURIComponent(address.password) };
    },
    async close(run) {
      const p = await ensure();
      const refused = [...p.refused(run)];
      p.revoke(run);
      return refused;
    },
  };
  const runner = config.kind === 'local' ? localRunner(config, egress, origin)
    : config.kind === 'docker' ? dockerRunner(config, egress, origin)
      : kubernetesRunner(config, createKubernetesClient({ where: config.kubernetes, tokenFile: config.tokenFile, caFile: config.caFile, namespace: config.namespace }), egress, origin);
  return {
    ...runner,
    origin: origin.origin,
    async close() {
      if (proxy !== undefined) await (await proxy).close();
    },
  };
}

/**
 * The browser namespace's own objects, applied once per cell (npm run cell:browser-manifests): the namespace under the
 * restricted Pod Security standard; a network policy letting its pods be reached only by Silo's services on the
 * browser's port, and reach only Silo's services on the proxy's port (no DNS: the proxy resolves); and the Role that
 * lets fde-orchestrator's service account make, read and delete a run's pod and Secret there, and nothing else.
 */
export function browserNamespaceObjects(s: { namespace: string; siloNamespace: string; proxyPort: number; serviceAccount: string }): Record<string, unknown>[] {
  if (!Number.isInteger(s.proxyPort) || s.proxyPort <= 0) throw new Error('the browser proxy needs a fixed port (BROWSER_PROXY_PORT) for the network policy');
  const managed = { 'app.kubernetes.io/managed-by': 'silo' };
  const silo = { namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': s.siloNamespace } } };
  return [
    { apiVersion: 'v1', kind: 'Namespace', metadata: { name: s.namespace, labels: { ...managed, 'pod-security.kubernetes.io/enforce': 'restricted', 'pod-security.kubernetes.io/enforce-version': 'latest' } } },
    {
      apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy',
      metadata: { name: 'silo-browser', namespace: s.namespace, labels: managed },
      spec: {
        podSelector: {},
        policyTypes: ['Ingress', 'Egress'],
        ingress: [{ from: [silo], ports: [{ protocol: 'TCP', port: PORT }] }],
        egress: [{ to: [silo], ports: [{ protocol: 'TCP', port: s.proxyPort }] }],
      },
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'Role',
      metadata: { name: 'silo-browser-runs', namespace: s.namespace, labels: managed },
      rules: [{ apiGroups: [''], resources: ['pods', 'secrets'], verbs: ['create', 'get', 'delete'] }],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding',
      metadata: { name: 'silo-browser-runs', namespace: s.namespace, labels: managed },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: 'silo-browser-runs' },
      subjects: [{ kind: 'ServiceAccount', name: s.serviceAccount, namespace: s.siloNamespace }],
    },
  ];
}
