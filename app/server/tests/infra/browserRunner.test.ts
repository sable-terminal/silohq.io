// ENG-628: the browser the cell runs to operate generated apps. Its only way out is the proxy, which allows the cell's
// own origin and nothing else (a private address too, where the cell's own is one); a run on Kubernetes is a hardened pod
// whose Secret holds its settings and is deleted with it however the run ends (a fake API server); the namespace's
// network policy lets its pods be reached only by Silo's services and reach only the proxy. Where this machine has
// Chrome, and where Docker has the image, a real run: the cell's page loads, and anywhere else is refused.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import net from 'node:net';
import { after, before, describe, test } from 'node:test';
import { startAllowlistProxy } from '../../src/infra/allowlistProxy.infra.ts';
import {
  browserNamespaceObjects, createBrowserRunner, kubernetesRunner, type BrowserEgress, type BrowserRunner,
} from '../../src/infra/browserRunner.infra.ts';

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  return (server.address() as net.AddressInfo).port;
};

function tunnel(proxyPort: number, target: string, credential: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target,
      headers: { 'proxy-authorization': `Basic ${Buffer.from(credential).toString('base64')}` } });
    request.on('connect', (response: IncomingMessage, socket: net.Socket) => {
      socket.destroy();
      resolve(String(response.statusCode));
    });
    request.on('error', reject);
    request.end();
  });
}

describe('the browser\'s way out', () => {
  test('the cell\'s own host is reached even where it is a private address; any other private address is not', async () => {
    const target = net.createServer((socket) => socket.end()) as unknown as Server;
    const port = await listen(target);
    const proxy = await startAllowlistProxy({ allowPorts: [port], privateHosts: ['localhost'] });
    try {
      const url = new URL(proxy.open('run', ['localhost', '127.0.0.1'], 'proxy.local'));
      const credential = `${url.username}:${url.password}`;
      assert.equal(await tunnel(proxy.port, `localhost:${port}`, credential), '200', 'the cell\'s own host');
      assert.equal(await tunnel(proxy.port, `127.0.0.1:${port}`, credential), '403', 'a private address that is not the cell\'s own');
    } finally {
      await proxy.close();
      target.close();
    }
  });

  test('a plain request (development) is asked for its credential, as a browser sends it only when asked', async () => {
    const proxy = await startAllowlistProxy({ allowHttp: true, allowPrivate: true, allowPorts: [8080] });
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const request = httpRequest({ host: '127.0.0.1', port: proxy.port, method: 'GET', path: 'http://localhost:8080/' }, (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
          assert.match(String(response.headers['proxy-authenticate']), /^Basic /);
        });
        request.on('error', reject);
        request.end();
      });
      assert.equal(status, 407);
    } finally {
      await proxy.close();
    }
  });
});

describe('a run on Kubernetes (a fake API server)', () => {
  const config = {
    kind: 'kubernetes' as const, origin: 'https://cell.example', timeoutSeconds: 600, memoryMib: 2048, cpus: 2, proxyPort: 8899, proxyHost: '10.0.0.5',
    image: `silo-browser@sha256:${'a'.repeat(64)}`, kubernetes: 'in_cluster', namespace: 'silo-browser', runtimeClass: 'gvisor',
  };
  const egress: BrowserEgress = {
    open: async (run, hosts) => {
      assert.deepEqual(hosts, ['cell.example'], 'a run reaches the cell\'s own host and nothing else');
      return { server: 'http://10.0.0.5:8899', username: run, password: 'proxy-secret' };
    },
    close: async () => [],
  };

  test('a hardened pod whose settings are in its own Secret, never in the pod; both deleted whatever happens', async () => {
    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    const kube = {
      namespace: 'silo-browser',
      // Ready at once, at an address nothing listens on: the connection fails, and the run is undone.
      async get<T>(p: string) {
        calls.push({ method: 'GET', path: p });
        return { status: { phase: 'Running', podIP: '127.0.0.1', conditions: [{ type: 'Ready', status: 'True' }] } } as T;
      },
      async create<T>(p: string, body: unknown) { calls.push({ method: 'POST', path: p, body: body as Record<string, unknown> }); return body as T; },
      async patch<T>(): Promise<T> { throw new Error('not used'); },
      async replace<T>(): Promise<T> { throw new Error('not used'); },
      async delete(p: string) { calls.push({ method: 'DELETE', path: p }); },
      async text(): Promise<string | undefined> { throw new Error('not used'); },
    };
    const runner = kubernetesRunner(config, kube, egress, new URL(config.origin));
    await assert.rejects(runner.open({ timeoutMs: 60_000 }), { code: 'browser.unavailable' });
    const secret = calls.find((c) => c.path.endsWith('/secrets'))!.body as { stringData: Record<string, string>; metadata: { name: string } };
    const settings = JSON.parse(secret.stringData['SILO_BROWSER']!) as { port: number; wsPath: string; proxy: { server: string; password: string } };
    assert.deepEqual([settings.port, settings.proxy.server, settings.proxy.password], [3000, 'http://10.0.0.5:8899', 'proxy-secret']);
    assert.match(settings.wsPath, /^\/[A-Za-z0-9_-]{43}$/, 'Silo connects at a path only the run knows');
    const pod = calls.find((c) => c.path.endsWith('/pods'))!.body as { spec: Record<string, unknown> & { containers: Record<string, unknown>[]; securityContext: Record<string, unknown> } };
    assert.equal(JSON.stringify(pod).includes('proxy-secret'), false, 'never in the pod itself');
    assert.equal(JSON.stringify(pod).includes(settings.wsPath), false);
    assert.equal(pod.spec['automountServiceAccountToken'], false);
    assert.equal(pod.spec['enableServiceLinks'], false);
    assert.equal(pod.spec['runtimeClassName'], 'gvisor');
    assert.equal(pod.spec['restartPolicy'], 'Never');
    assert.equal(pod.spec['activeDeadlineSeconds'], 120);
    assert.deepEqual(pod.spec.securityContext, { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } });
    assert.deepEqual(pod.spec.containers[0]!['securityContext'], { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] }, runAsNonRoot: true });
    assert.equal(pod.spec.containers[0]!['image'], config.image);
    assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.path.replace(/silo-browser-[0-9a-f]+/, 'X')),
      ['/api/v1/namespaces/silo-browser/pods/X?gracePeriodSeconds=0', '/api/v1/namespaces/silo-browser/secrets/X']);
  });

  test('an image a cell cannot pull is said plainly (an air-gapped cell mirrors it), and nothing is left behind', async () => {
    const deleted: string[] = [];
    const kube = {
      namespace: 'silo-browser',
      async get<T>() { return { status: { phase: 'Pending', containerStatuses: [{ state: { waiting: { reason: 'ImagePullBackOff' } } }] } } as T; },
      async create<T>(_p: string, body: unknown) { return body as T; },
      async patch<T>(): Promise<T> { throw new Error('not used'); },
      async replace<T>(): Promise<T> { throw new Error('not used'); },
      async delete(p: string) { deleted.push(p); },
      async text(): Promise<string | undefined> { return undefined; },
    };
    await assert.rejects(kubernetesRunner(config, kube, egress, new URL(config.origin)).open(),
      (e: Error & { code?: string }) => e.code === 'browser.unavailable' && /could not be pulled \(ImagePullBackOff\); an air-gapped cell mirrors it/.test(e.message));
    assert.equal(deleted.length, 2);
  });

  test('the namespace: restricted; reached only by Silo\'s services on the browser\'s port; reaching only the proxy; the one Role it needs', () => {
    const objects = browserNamespaceObjects({ namespace: 'silo-browser', siloNamespace: 'silo', proxyPort: 8899, serviceAccount: 'fde-orchestrator' });
    const [namespace, policy, role, binding] = objects as Record<string, any>[];
    assert.equal(namespace!['metadata'].labels['pod-security.kubernetes.io/enforce'], 'restricted');
    assert.deepEqual(policy!['spec'].policyTypes, ['Ingress', 'Egress']);
    assert.deepEqual(policy!['spec'].ingress, [{ from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'silo' } } }], ports: [{ protocol: 'TCP', port: 3000 }] }]);
    assert.deepEqual(policy!['spec'].egress, [{ to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'silo' } } }], ports: [{ protocol: 'TCP', port: 8899 }] }],
      'no DNS, no internet: the proxy alone');
    assert.deepEqual(role!['rules'], [{ apiGroups: [''], resources: ['pods', 'secrets'], verbs: ['create', 'get', 'delete'] }]);
    assert.deepEqual(binding!['subjects'], [{ kind: 'ServiceAccount', name: 'fde-orchestrator', namespace: 'silo' }]);
    assert.throws(() => browserNamespaceObjects({ namespace: 'silo-browser', siloNamespace: 'silo', proxyPort: 0, serviceAccount: 'x' }), /fixed port/);
  });
});

const CHROME = process.env['CHROME_PATH'] ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dockerImage = spawnSync('docker', ['image', 'inspect', 'silo-browser:dev'], { stdio: 'ignore' }).status === 0;

/** A real run: the cell's page loads; a page that asks for anywhere else gets nothing, and the proxy says what it refused. */
async function realRun(make: (origin: string) => BrowserRunner): Promise<void> {
  const cell = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' }).end(
      '<h1>the cell</h1><script>fetch("https://example.com/").then(() => { document.title = "reached"; }, () => { document.title = "refused"; });</script>');
  });
  const port = await listen(cell);
  const runner = make(`http://localhost:${port}`);
  try {
    const run = await runner.open({ timeoutMs: 60_000 });
    const page = await (await run.browser.newContext()).newPage();
    await page.goto(`http://localhost:${port}/`);
    assert.equal(await page.textContent('h1'), 'the cell');
    await page.waitForFunction('document.title !== ""', undefined, { timeout: 10_000 });
    assert.equal(await page.title(), 'refused');
    await assert.rejects(page.goto('https://example.com/'), /ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY/);
    const refused = await run.close();
    assert.ok(refused.includes('example.com'), JSON.stringify(refused));
  } finally {
    await runner.close();
    cell.close();
  }
}

describe('a real run on this machine\'s Chrome (development and tests)', { skip: existsSync(CHROME) ? false : 'no Chrome here' }, () => {
  test('the cell\'s page loads; anywhere else is refused', () => realRun((origin) => createBrowserRunner({
    kind: 'local', origin, chromePath: CHROME, proxyHost: '127.0.0.1', proxyPort: 0, timeoutSeconds: 120, memoryMib: 1024, cpus: 1,
  })));
});

describe('a real run in Docker (npm run try)', { skip: dockerImage ? false : 'no silo-browser:dev image (npm run browser:image)' }, () => {
  let before0: string;
  before(() => {
    before0 = spawnSync('docker', ['ps', '-a', '--filter', 'name=silo-browser-', '--format', '{{.Names}}'], { encoding: 'utf8' }).stdout;
  });
  test('the cell\'s page loads from the container; anywhere else is refused; the container is gone after', async () => {
    await realRun((origin) => createBrowserRunner({
      kind: 'docker', origin, docker: 'docker', image: 'silo-browser:dev', proxyHost: 'host.docker.internal', proxyPort: 0, timeoutSeconds: 120, memoryMib: 1024, cpus: 1,
    }));
    const now = spawnSync('docker', ['ps', '-a', '--filter', 'name=silo-browser-', '--format', '{{.Names}}'], { encoding: 'utf8' }).stdout;
    assert.equal(now, before0, 'no container left behind');
  });
  after(() => undefined);
});
