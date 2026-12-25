// Silo behind a real HAProxy and a real NGINX on one port, 443 (docs/siloOperations.doc.md section 10;
// ENG-571): the configurations a customer starts from (app/server/ingress/), as they stand with only
// their upstream addresses pointed at a test cell, each run in Docker in front of the cell's
// gateway and agent endpoint. For each proxy: the TLS server name routes the connection (the
// agent's hostname shows the agent endpoint's own certificate, so it was not decrypted; the web
// hostname shows the ingress's public certificate; any other name is closed); the Go agent binary
// enrols and holds its tunnel through the passthrough; two clients, each a container with its own
// address, are counted apart by the gateway behind the re-encryption while a client's own
// X-Forwarded-For is ignored; a person signs in and the live WebSocket upgrades through. Skipped
// where Docker or a Go toolchain is missing; the images are pulled if they are not here.

import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { after, before, describe, test } from 'node:test';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { createAgentPool, issueAgentEnrolmentToken } from '../../src/contracts/connect-registry/agent.contract.ts';
import { SESSION_COOKIE } from '../../src/middleware/cookies.middleware.ts';
import { createConnectRuntimeService } from '../../src/routes/connect-runtime/index.route.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { inTx } from '../db/harness.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { testAgentCa, testEndpointTls } from './agent.helper.ts';
import { createConnectCell, PASSWORD, type ConnectCell, type Signed } from './connect.helper.ts';

const run = promisify(execFile);
const AGENT_DIR = path.resolve(import.meta.dirname, '../../../../agent');
const INGRESS_DIR = path.resolve(import.meta.dirname, '../../ingress');
// The configurations' own example names: the cell answers to them, so only the upstreams change.
const WEB_HOST = 'silo.example.com';
const AGENT_HOST = 'agent.example.com';
const ORIGIN = `https://${WEB_HOST}`;
const OPTIONS_PATH = '/api/v1/sso/options?organisationSlug=acme';
const CLIENT_IMAGE = 'curlimages/curl:8.17.0';

interface Proxy {
  name: string;
  image: string;
  config: string;
  /** Where the image reads its configuration and where the configuration reads its certificates. */
  configAt: string;
  certsAt: string;
  certificates: (publicTls: { cert: string; key: string }, gatewayCa: string) => Record<string, string>;
}

const PROXIES: Proxy[] = [
  {
    name: 'HAProxy', image: 'haproxy:3.2-alpine', config: 'haproxy.cfg', configAt: '/usr/local/etc/haproxy/haproxy.cfg', certsAt: '/etc/haproxy/certs',
    certificates: (publicTls, gatewayCa) => ({ [`${WEB_HOST}.pem`]: `${publicTls.cert.trimEnd()}\n${publicTls.key.trimEnd()}\n`, 'silo-gateway-ca.pem': gatewayCa }),
  },
  {
    name: 'NGINX', image: 'nginx:1.29-alpine', config: 'nginx.conf', configAt: '/etc/nginx/nginx.conf', certsAt: '/etc/nginx/certs',
    certificates: (publicTls, gatewayCa) => ({ [`${WEB_HOST}.crt`]: publicTls.cert, [`${WEB_HOST}.key`]: publicTls.key, 'silo-gateway-ca.pem': gatewayCa }),
  },
];

const works = (command: string, args: string[]) => {
  try {
    execFileSync(command, args, { stdio: 'ignore', timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
};
const hasGo = works('go', ['version']);
const hasDocker = works('docker', ['info', '--format', '{{.ServerVersion}}']);
const skip = !hasDocker ? 'no Docker here' : !hasGo ? 'no Go toolchain here' : false;

// Never execFileSync once the cell is up: the gateway answers on this event loop.
const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

let cell: ConnectCell;
let root: Signed;
let dir: string;
let binary: string;
let agentEndpointPort = 0;
let gatewayPort = 0;
let publicTls: { cert: string; key: string };
let gatewayTls: { cert: string; key: string };
let agentTls: { cert: string; key: string };
const tag = randomBytes(3).toString('hex');
const network = `silo-ingress-${tag}`;
const containers: string[] = [];

const waitFor = async <T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 20_000): Promise<T> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > until) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
};

/** The certificate a TLS hello naming `servername` is answered with, or the error when it is not answered. */
function certificateFor(port: number, servername: string): Promise<{ fingerprint: string } | { error: string }> {
  return new Promise((resolve) => {
    const socket = tlsConnect({ host: '127.0.0.1', port, servername, rejectUnauthorized: false }, () => {
      const fingerprint = socket.getPeerCertificate().fingerprint256;
      socket.destroy();
      resolve({ fingerprint });
    });
    socket.setTimeout(10_000, () => {
      socket.destroy();
      resolve({ error: 'timed out' });
    });
    socket.on('error', (e) => resolve({ error: e.message }));
  });
}
const fingerprintOf = (pem: string) => new X509Certificate(pem).fingerprint256;

/** A request to the web hostname through the proxy's published port, from this machine. */
function web(port: number, pathname: string, options: { method?: string; body?: string; headers?: Record<string, string> } = {})
  : Promise<{ status: number; body: string; headers: IncomingMessage['headers'] }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest({
      host: '127.0.0.1', port, servername: WEB_HOST, ca: publicTls.cert, method: options.method ?? 'GET', path: pathname,
      headers: { host: WEB_HOST, ...options.headers }, agent: false,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

async function ensureImage(image: string): Promise<void> {
  try {
    await docker('image', 'inspect', image);
  } catch {
    await docker('pull', '-q', image);
  }
}

describe('Silo behind a real HAProxy and NGINX on 443', { skip }, () => {
  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'silo-ingress-proxies-'));
    binary = path.join(dir, 'silo-agent');
    await run('go', ['build', '-trimpath', '-o', binary, './cmd/silo-agent'], { cwd: AGENT_DIR, env: { ...process.env, CGO_ENABLED: '0' } });
    for (const image of [...PROXIES.map((p) => p.image), CLIENT_IMAGE]) await ensureImage(image);
    await docker('network', 'create', network);

    cell = await createConnectCell();
    root = await cell.signIn('root@acme.example');
    const ca = await testAgentCa();
    agentTls = await testEndpointTls(AGENT_HOST);
    // Two certificates for the one name: the ingress's public one, and the gateway's own behind it.
    publicTls = await testEndpointTls(WEB_HOST);
    gatewayTls = await testEndpointTls(WEB_HOST);
    await writeFile(path.join(dir, 'ca.pem'), ca.certificatePem);
    await writeFile(path.join(dir, 'agent-endpoint.pem'), agentTls.cert);
    await writeFile(path.join(dir, 'gateway.pem'), gatewayTls.cert);
    await writeFile(path.join(dir, 'gateway.key'), gatewayTls.key);
    await mkdir(path.join(dir, 'client'));
    await writeFile(path.join(dir, 'client', 'public.pem'), publicTls.cert);
    await cell.start(createConnectRuntimeService({ onAgentEndpoint: (p) => { agentEndpointPort = p; }, agentHeartbeatMs: 200 }), 'connect-runtime', 'test_app', {
      AGENT_ENDPOINT_PORT: '0', AGENT_ENDPOINT_TLS_CERT_FILE: path.join(dir, 'agent-endpoint.pem'), AGENT_ENDPOINT_TLS_KEY: agentTls.key,
      AGENT_CA_CERT_FILE: path.join(dir, 'ca.pem'), AGENT_CA_KEY: ca.keyPem,
    });
    await cell.start(createGatewayService({ onListening: (p) => { gatewayPort = p; } }), 'gateway', 'test_app', {
      REDIS_STATE_URL: `${LOCAL.redisUrl}/2`, NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: ORIGIN, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: '0', TRUST_PROXY_HOPS: '1',
      GATEWAY_TLS_CERT_FILE: path.join(dir, 'gateway.pem'), GATEWAY_TLS_KEY_FILE: path.join(dir, 'gateway.key'), GATEWAY_REQUESTS_PER_ADDRESS: '6',
      GATEWAY_HEARTBEAT_SECONDS: '1',
    });
  });

  after(async () => {
    if (containers.length > 0) await docker('rm', '-f', ...containers).catch(() => '');
    await docker('network', 'rm', network).catch(() => '');
    await cell?.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  for (const proxy of PROXIES) {
    describe(proxy.name, () => {
      const container = `${network}-${proxy.name.toLowerCase()}`;
      const clients = [`${container}-client-a`, `${container}-client-b`];
      let port = 0;
      let agentProcess: ChildProcess | undefined;

      before(async () => {
        // The configuration as a customer copies it, pointed at this cell: each upstream named once.
        let config = await readFile(path.join(INGRESS_DIR, proxy.config), 'utf8');
        for (const [example, actual] of [['silo-gateway.internal:443', `host.docker.internal:${gatewayPort}`], ['silo-agent.internal:443', `host.docker.internal:${agentEndpointPort}`]] as const) {
          const uses = config.split(example).length - 1;
          assert.ok(uses >= 1, `${proxy.config} names ${example}`);
          config = config.replaceAll(example, actual);
        }
        const own = path.join(dir, proxy.name.toLowerCase());
        await mkdir(path.join(own, 'certs'), { recursive: true });
        await writeFile(path.join(own, proxy.config), config);
        for (const [file, pem] of Object.entries(proxy.certificates(publicTls, gatewayTls.cert))) await writeFile(path.join(own, 'certs', file), pem);

        containers.push(container);
        await docker('run', '-d', '--name', container, '--network', network, '--add-host', 'host.docker.internal:host-gateway', '-p', '127.0.0.1::443',
          '-v', `${path.join(own, proxy.config)}:${proxy.configAt}:ro`, '-v', `${path.join(own, 'certs')}:${proxy.certsAt}:ro`, proxy.image);
        const published = await docker('port', container, '443/tcp').catch(async () => assert.fail(`${proxy.name} stopped: ${await docker('logs', container).catch((e: Error) => e.message)}`));
        port = Number(published.split('\n')[0]!.split(':').pop());
        const ready = await waitFor(() => certificateFor(port, WEB_HOST), (r) => 'fingerprint' in r, 30_000);
        if (!('fingerprint' in ready)) assert.fail(`${proxy.name} did not answer: ${await docker('logs', container).catch((e: Error) => e.message)}`);

        // Two people, each a container on the proxy's network with its own address.
        for (const client of clients) {
          containers.push(client);
          await docker('run', '-d', '--name', client, '--network', network, '--entrypoint', 'sleep', '-v', `${path.join(dir, 'client')}:/certs:ro`, CLIENT_IMAGE, '900');
        }
      });

      after(() => {
        agentProcess?.kill('SIGTERM');
      });

      test('one port, routed by the TLS server name: the agent\'s hostname is not decrypted, the web hostname is, any other name is closed', async () => {
        assert.deepEqual(await certificateFor(port, AGENT_HOST), { fingerprint: fingerprintOf(agentTls.cert) }, 'the agent endpoint\'s own certificate: passed through');
        assert.deepEqual(await certificateFor(port, WEB_HOST), { fingerprint: fingerprintOf(publicTls.cert) }, 'the ingress\'s public certificate, never the gateway\'s own');
        const other = await certificateFor(port, 'other.example.com');
        assert.ok('error' in other, `a name the ingress does not route is closed: ${JSON.stringify(other)}`);
      });

      test('the agent enrols and holds its tunnel through the passthrough: its mutual TLS ends at the cell', async () => {
        const poolId = (await cell.client('gateway').call(createAgentPool, { body: { name: `Behind ${proxy.name}`, environment: 'production' } }, cell.as(root))).id;
        const config = path.join(dir, `${proxy.name.toLowerCase()}-agent.json`);
        await writeFile(config, JSON.stringify({
          endpoint: `127.0.0.1:${port}`, serverName: AGENT_HOST, endpointCaFile: path.join(dir, 'agent-endpoint.pem'),
          stateDir: path.join(dir, `${proxy.name.toLowerCase()}-state`), name: proxy.name.toLowerCase(), connections: {},
        }));
        await chmod(config, 0o600);
        const { token } = await cell.client('gateway').call(issueAgentEnrolmentToken, { params: { poolId } }, cell.as(root));
        try {
          await run(binary, ['enrol', '-config', config, '-token', token]);
        } catch (error) {
          const { stdout = '', stderr = '' } = error as { stdout?: string; stderr?: string };
          assert.fail(`enrol through ${proxy.name} failed: ${stdout}${stderr}`);
        }
        agentProcess = spawn(binary, ['run', '-config', config, '-heartbeat', '200ms'], { stdio: 'ignore' });
        const status = await waitFor(async () => (await inTx(cell.app, { orgId: cell.org }, () => cell.app.query(
          'select status from connect.agents where pool_id = $1', [poolId]))).rows[0]?.status as string | undefined, (s) => s === 'healthy');
        assert.equal(status, 'healthy', 'the tunnel, which needs the agent\'s certificate, is up');
      });

      test('the web hostname, decrypted and re-encrypted to the gateway: each client counted by the address the proxy saw, never one it was told', async () => {
        const from = async (client: string, n: number, headers: Record<string, string> = {}) => {
          const out: number[] = [];
          for (let i = 0; i < n; i += 1) {
            out.push(Number(await docker('exec', client, 'curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '10',
              '--cacert', '/certs/public.pem', '--connect-to', `${WEB_HOST}:443:${container}:443`,
              ...Object.entries(headers).flatMap(([k, v]) => ['-H', `${k}: ${v}`]), `https://${WEB_HOST}${OPTIONS_PATH}`)));
          }
          return out;
        };
        // A fresh window for the count: the limit is per minute.
        await waitFor(async () => new Date().getSeconds(), (s) => s < 45, 20_000);
        assert.deepEqual(await from(clients[0]!, 6), [200, 200, 200, 200, 200, 200]);
        assert.equal((await from(clients[0]!, 1, { 'x-forwarded-for': '203.0.113.9' }))[0], 429, 'a client cannot choose its own address');
        assert.deepEqual(await from(clients[1]!, 2), [200, 200], 'another client is counted apart');
      });

      test('a person signs in through it and the live WebSocket upgrades', async () => {
        const signedIn = await web(port, '/api/v1/sessions', {
          method: 'POST', body: JSON.stringify({ organisationSlug: 'acme', email: 'root@acme.example', password: PASSWORD }),
          headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-silo-csrf': '1' },
        });
        assert.equal(signedIn.status, 201, signedIn.body);
        const cookie = (signedIn.headers['set-cookie'] ?? []).map((c) => new RegExp(`^${SESSION_COOKIE}=([^;]+);`).exec(c)?.[1]).find((c) => c !== undefined)!;
        const ws = new WebSocket(`wss://127.0.0.1:${port}/api/v1/live`, {
          servername: WEB_HOST, ca: publicTls.cert, headers: { host: WEB_HOST, origin: ORIGIN, cookie: `${SESSION_COOKIE}=${cookie}` },
        } as WebSocket.ClientOptions);
        const opened = await new Promise<string>((resolve) => {
          ws.once('open', () => resolve('open'));
          ws.once('error', (e) => resolve(`error: ${e.message}`));
          ws.once('unexpected-response', (_req, res) => resolve(`refused: ${res.statusCode}`));
        });
        assert.equal(opened, 'open');
        const frame = await new Promise<string>((resolve) => ws.once('message', (data) => resolve(data.toString())));
        assert.ok(frame.length > 0, 'a frame from the gateway came back through it');
        ws.close();
      });
    });
  }
});
