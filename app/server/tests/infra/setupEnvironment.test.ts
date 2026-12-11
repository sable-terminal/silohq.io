// D432: the throwaway setup environment and its only way out. The proxy lets a run reach its allowed hosts and nothing
// else; a run on Kubernetes is a hardened pod whose Secret and pod are deleted however it ends (a fake API server); and,
// where Docker is here, a real run: a tool installed from a registry through the proxy, its steps run with the
// person's credential, what it printed read back, the container gone after.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { startAllowlistProxy, type AllowlistProxy } from '../../src/infra/allowlistProxy.infra.ts';
import { checkPlan, dockerSetupEnvironment, kubernetesSetupEnvironment, type SetupPlan } from '../../src/infra/setupEnvironment.infra.ts';

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  return (server.address() as net.AddressInfo).port;
};

/** Opens a CONNECT tunnel through the proxy; the status line it answers. */
function tunnel(proxyPort: number, target: string, credential?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target,
      headers: credential === undefined ? {} : { 'proxy-authorization': `Basic ${Buffer.from(credential).toString('base64')}` } });
    request.on('connect', (response: IncomingMessage, socket: net.Socket) => {
      socket.destroy();
      resolve(String(response.statusCode));
    });
    request.on('error', reject);
    request.end();
  });
}

const credentialOf = (url: string) => { const u = new URL(url); return `${u.username}:${u.password}`; };

describe('the way out (allowlistProxy)', () => {
  let proxy: AllowlistProxy;
  let target: Server;
  let targetPort: number;

  before(async () => {
    target = net.createServer((socket) => socket.end()) as unknown as Server;
    targetPort = await listen(target);
    proxy = await startAllowlistProxy({ allowPrivate: true, allowPorts: [targetPort] });
  });
  after(async () => {
    await proxy.close();
    target.close();
  });

  test('a run reaches its allowed hosts, on an allowed port, with its own credential; nothing else, and nothing once it ends', async () => {
    const url = proxy.open('run1', ['localhost'], 'proxy.local');
    assert.match(url, /^http:\/\/run1:[A-Za-z0-9_-]{20,}@proxy\.local:\d+$/);
    assert.equal(await tunnel(proxy.port, `localhost:${targetPort}`, credentialOf(url)), '200');
    assert.equal(await tunnel(proxy.port, `localhost:${targetPort}`), '407', 'no credential');
    assert.equal(await tunnel(proxy.port, `localhost:${targetPort}`, 'run1:wrong'), '407', 'another credential');
    assert.equal(await tunnel(proxy.port, 'example.com:443', credentialOf(url)), '403', 'a host it was not given');
    assert.equal(await tunnel(proxy.port, 'localhost:22', credentialOf(url)), '403', 'a port it was not given');
    assert.deepEqual(proxy.refused('run1'), ['example.com', 'localhost']);
    proxy.revoke('run1');
    assert.equal(await tunnel(proxy.port, `localhost:${targetPort}`, credentialOf(url)), '407', 'the run has ended');
  });

  test('a private address is refused unless development allows it', async () => {
    const strict = await startAllowlistProxy({ allowPorts: [targetPort] });
    try {
      const url = strict.open('run2', ['localhost'], 'proxy.local');
      assert.equal(await tunnel(strict.port, `localhost:${targetPort}`, credentialOf(url)), '403');
    } finally {
      await strict.close();
    }
  });
});

describe('the plan', () => {
  const plan: SetupPlan = { tool: { registry: 'npm', package: '@example/cli', version: '1.2.3', bin: 'ex' }, steps: [{ kind: 'run', argv: ['whoami'] }], env: { EX_KEY: 'k' }, hosts: ['api.example.com'], timeoutMs: 60_000 };
  test('a pinned tool, its own variables, and steps inside its folder; anything else refused before it starts', () => {
    checkPlan(plan);
    for (const bad of [
      { ...plan, tool: { ...plan.tool, version: 'latest' } },
      { ...plan, tool: { ...plan.tool, package: 'evil; rm -rf /' } },
      { ...plan, env: { HTTPS_PROXY: 'x' } },
      { ...plan, env: { PATH: '/tmp' } },
      { ...plan, env: { SILO_SETUP_PLAN: '{}' } },
      { ...plan, steps: [{ kind: 'file' as const, path: '../outside', text: '' }] },
      { ...plan, steps: [{ kind: 'run' as const, argv: ['x'], cwd: '/etc' }] },
      { ...plan, steps: [] },
    ]) assert.throws(() => checkPlan(bad), { code: 'setup.plan_invalid' });
  });
});

describe('a run on Kubernetes (a fake API server)', () => {
  test('a hardened pod with its own Secret, its logs read, and both deleted however it ends', async () => {
    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    let phase = 'Running';
    const kube = {
      namespace: 'silo-setup',
      async get<T>(p: string) { calls.push({ method: 'GET', path: p }); const next = phase; phase = 'Succeeded'; return { status: { phase: next } } as T; },
      async create<T>(p: string, body: unknown) { calls.push({ method: 'POST', path: p, body: body as Record<string, unknown> }); return body as T; },
      async patch<T>(): Promise<T> { throw new Error('not used'); },
      async replace<T>(): Promise<T> { throw new Error('not used'); },
      async delete(p: string) { calls.push({ method: 'DELETE', path: p }); },
      async text(p: string) { calls.push({ method: 'LOG', path: p }); return 'npm noise\n@@silo-setup-result@@{"install":{"exitCode":0,"stderr":""},"steps":[{"exitCode":0,"stdout":"{\\"ok\\":true}","stderr":""}]}\n'; },
    };
    const egress = { open: (run: string) => `http://${run}:t@10.0.0.5:8899`, close: () => [] as string[] };
    const env = kubernetesSetupEnvironment({ image: 'node@sha256:abc', proxyHost: '10.0.0.5', memoryMib: 1024, cpus: 1, runtimeClass: 'gvisor', pollMs: 1 }, kube, egress);
    const out = await env.run({ tool: { registry: 'npm', package: '@example/cli', version: '1.2.3', bin: 'ex' }, steps: [{ kind: 'run', argv: ['whoami', '--json'] }],
      env: { EX_KEY: 'secret-value' }, hosts: ['api.example.com'], timeoutMs: 60_000 });
    assert.deepEqual(out, { ended: 'done', install: { exitCode: 0, stderr: '' }, steps: [{ exitCode: 0, stdout: '{"ok":true}', stderr: '' }], refused: [] });
    const secret = calls.find((c) => c.path.endsWith('/secrets'))!.body as { stringData: Record<string, string> };
    assert.equal(secret.stringData['EX_KEY'], 'secret-value', 'the credential is in the run\'s own Secret');
    const pod = calls.find((c) => c.path.endsWith('/pods'))!.body as { spec: Record<string, unknown> & { containers: Record<string, unknown>[] } };
    assert.equal(JSON.stringify(pod).includes('secret-value'), false, 'never in the pod itself');
    assert.equal(pod.spec['automountServiceAccountToken'], false);
    assert.equal(pod.spec['runtimeClassName'], 'gvisor');
    assert.equal(pod.spec['restartPolicy'], 'Never');
    assert.equal(pod.spec['activeDeadlineSeconds'], 60);
    assert.deepEqual(pod.spec.containers[0]!['securityContext'], { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } });
    assert.deepEqual(calls.filter((c) => c.method === 'DELETE').map((c) => c.path.replace(/silo-setup-[0-9a-f]+/, 'X')),
      ['/api/v1/namespaces/silo-setup/pods/X?gracePeriodSeconds=0', '/api/v1/namespaces/silo-setup/secrets/X']);

    // A run that fails to start still deletes what it made.
    calls.length = 0;
    const failing = { ...kube, async create<T>(p: string, body: unknown): Promise<T> { calls.push({ method: 'POST', path: p, body: body as Record<string, unknown> }); if (p.endsWith('/pods')) throw new Error('refused'); return body as T; } };
    await assert.rejects(kubernetesSetupEnvironment({ image: 'node@sha256:abc', proxyHost: '10.0.0.5', memoryMib: 1024, cpus: 1, pollMs: 1 }, failing, egress)
      .run({ tool: { registry: 'npm', package: '@example/cli', version: '1.2.3', bin: 'ex' }, steps: [{ kind: 'run', argv: ['x'] }], env: {}, hosts: [], timeoutMs: 60_000 }));
    assert.equal(calls.filter((c) => c.method === 'DELETE').length, 2);
  });
});

const docker = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).status === 0;

describe('a run in Docker (npm run try)', { skip: docker ? false : 'Docker is not here' }, () => {
  let proxy: AllowlistProxy;
  let registry: Server;
  let registryPort: number;
  let dir: string;
  const seen: string[] = [];

  before(async () => {
    // A tool as a provider publishes one: a package whose executable prints what it was given and writes a file.
    dir = mkdtempSync(path.join(tmpdir(), 'silo-setup-'));
    const pkg = path.join(dir, 'pkg');
    mkdirSync(path.join(pkg, 'bin'), { recursive: true });
    writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'example-cli', version: '1.0.0', bin: { excli: 'bin/excli.js' } }));
    writeFileSync(path.join(pkg, 'bin', 'excli.js'), `#!/usr/bin/env node
const fs = require('node:fs');
const config = fs.existsSync('app.json') ? JSON.parse(fs.readFileSync('app.json', 'utf8')) : null;
if (process.argv[2] === 'fail') { console.error('the system said no'); process.exit(3); }
fs.writeFileSync('made.txt', 'made');
console.log(JSON.stringify({ args: process.argv.slice(2), key: process.env.EXAMPLE_KEY === 'k-123' ? 'given' : 'missing', config, cwd: process.cwd() }));
`, { mode: 0o755 });
    const tgz = execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], { cwd: pkg, encoding: 'utf8' }).trim().split('\n').at(-1)!;
    const tarball = readFileSync(path.join(dir, tgz));
    const shasum = createHash('sha1').update(tarball).digest('hex');
    const integrity = `sha512-${createHash('sha512').update(tarball).digest('base64')}`;
    registry = createServer((req, res) => {
      seen.push(req.url ?? '');
      if (req.url === '/example-cli') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ name: 'example-cli', 'dist-tags': { latest: '1.0.0' }, versions: { '1.0.0': {
          name: 'example-cli', version: '1.0.0', bin: { excli: 'bin/excli.js' },
          dist: { tarball: `http://host.docker.internal:${registryPort}/example-cli/-/example-cli-1.0.0.tgz`, shasum, integrity },
        } } }));
      }
      if (req.url === '/example-cli/-/example-cli-1.0.0.tgz') return res.end(tarball);
      res.statusCode = 404;
      res.end('{}');
    });
    registryPort = await listen(registry);
    proxy = await startAllowlistProxy({ allowPrivate: true, allowPorts: [registryPort], allowHttp: true, hostMap: { 'host.docker.internal': '127.0.0.1' } });
  });
  after(async () => {
    await proxy?.close();
    registry?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const environment = () => dockerSetupEnvironment({
    docker: 'docker', image: 'node:24-bookworm-slim', proxyHost: 'host.docker.internal', memoryMib: 1024, cpus: 1,
    registry: `http://host.docker.internal:${registryPort}/`,
  }, { open: (run, hosts) => proxy.open(run, hosts, 'host.docker.internal'), close: (run) => { const refused = [...proxy.refused(run)]; proxy.revoke(run); return refused; } });

  test('the tool installed through the way out, its steps run in order with the credential, what it printed read back, and nothing left', async () => {
    const out = await environment().run({
      tool: { registry: 'npm', package: 'example-cli', version: '1.0.0', bin: 'excli' },
      steps: [{ kind: 'file', path: 'app/app.json', text: JSON.stringify({ redirect: 'http://localhost:4000/connect/oauth/' }) }, { kind: 'run', argv: ['create', '--json'], cwd: 'app' }],
      env: { EXAMPLE_KEY: 'k-123' }, hosts: [], timeoutMs: 240_000,
    });
    assert.equal(out.ended, 'done', JSON.stringify(out));
    const printed = JSON.parse(out.steps[1]!.stdout) as { args: string[]; key: string; config: unknown; cwd: string };
    assert.deepEqual(printed, { args: ['create', '--json'], key: 'given', config: { redirect: 'http://localhost:4000/connect/oauth/' }, cwd: '/work/project/app' });
    assert.ok(seen.includes('/example-cli'), 'installed from the registry, through the proxy');
    assert.equal(spawnSync('docker', ['ps', '-a', '--filter', 'name=silo-setup-', '--format', '{{.Names}}'], { encoding: 'utf8' }).stdout.trim(), '', 'no container left');
  });

  test('D433: a tool describing itself: its help run however each ends, then its executables and the variables its code reads', async () => {
    const plan: SetupPlan = { tool: { registry: 'npm', package: 'example-cli', version: '1.0.0', bin: 'excli' },
      steps: [{ kind: 'run', argv: ['fail'] }, { kind: 'run', argv: ['--help'] }], env: {}, hosts: [], timeoutMs: 240_000, describe: true };
    assert.throws(() => checkPlan({ ...plan, env: { EXAMPLE_KEY: 'k' } }), { code: 'setup.plan_invalid' }, 'never with a credential');
    const out = await environment().run(plan);
    assert.equal(out.ended, 'done', JSON.stringify(out));
    assert.deepEqual(out.steps.map((s) => s.exitCode), [3, 0], 'a help that fails does not stop the next');
    assert.deepEqual(out.described, { bins: ['excli'], variables: ['EXAMPLE_KEY'] });
  });

  test('a step that fails stops the run, and what it said comes back', async () => {
    const out = await environment().run({
      tool: { registry: 'npm', package: 'example-cli', version: '1.0.0', bin: 'excli' },
      steps: [{ kind: 'run', argv: ['fail'] }, { kind: 'run', argv: ['never'] }], env: {}, hosts: [], timeoutMs: 240_000,
    });
    assert.equal(out.ended, 'step_failed');
    assert.deepEqual(out.steps.map((s) => [s.exitCode, s.stderr.trim()]), [[3, 'the system said no']]);
  });
});
