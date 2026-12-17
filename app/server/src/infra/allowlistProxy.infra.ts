// D432: the only way out of a throwaway setup environment. Each run is given its own address on this proxy, with a
// credential of its own, and the hosts it may reach: its tool's registry and the provider. A run reaches those hosts
// on port 443 (HTTP CONNECT, the tunnel a client opens for HTTPS) and nothing else: another host, another port, a
// private address (unless development allows it), a request that is not a tunnel, or a run that has ended is refused.
// On Kubernetes the setup namespace's network policy lets a pod reach this proxy alone, so the allowlist holds whatever
// the tool does; under Docker (npm run try) the tool is pointed at it, but nothing stops a tool going around it.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import net from 'node:net';
import { isPrivateAddress } from './egress.infra.ts';

export interface AllowlistProxy {
  /** The port it listens on. */
  readonly port: number;
  /** A run's own proxy address (http://run:token@host:port), allowing only these hosts, until it is revoked. */
  open(run: string, hosts: readonly string[], host: string): string;
  revoke(run: string): void;
  /** What a run tried to reach and was refused, for its record: hosts only. */
  refused(run: string): readonly string[];
  close(): Promise<void>;
}

interface Run { token: Buffer; hosts: Set<string>; refused: Set<string> }

const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PORTS_ALLOWED = new Set([443]);

/**
 * Development only (npm run try, tests): a run may reach a private address, as a local registry or fake provider is,
 * on the ports given, and plain HTTP to an allowed host is passed on (allowHttp).
 */
export async function startAllowlistProxy(options: {
  port?: number; allowPrivate?: boolean; allowPorts?: readonly number[]; allowHttp?: boolean;
  /** Development: a name a container uses for this machine (host.docker.internal), and the address it is here. */
  hostMap?: Readonly<Record<string, string>>;
  /**
   * ENG-628: hosts reached even where they resolve to a private address: the cell's own origin, for its browser runner,
   * which on a self-managed or air-gapped cell is a private address. Still only for a run that allows the host.
   */
  privateHosts?: readonly string[];
} = {}): Promise<AllowlistProxy> {
  const here = (host: string): string => options.hostMap?.[host] ?? host;
  const runs = new Map<string, Run>();
  const ports = new Set([...PORTS_ALLOWED, ...(options.allowPorts ?? [])]);
  const ownHosts = new Set((options.privateHosts ?? []).map((h) => h.toLowerCase()));

  const who = (request: IncomingMessage): Run | undefined => {
    const header = request.headers['proxy-authorization'];
    if (typeof header !== 'string' || !header.startsWith('Basic ')) return undefined;
    const [run, token] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
    const found = run === undefined ? undefined : runs.get(run);
    if (found === undefined || token === undefined) return undefined;
    const given = Buffer.from(token, 'utf8');
    return given.length === found.token.length && timingSafeEqual(given, found.token) ? found : undefined;
  };

  const server: Server = createServer((request, response) => {
    // Only tunnels: a plain request through the proxy would carry the tool's traffic in the clear. Development passes one
    // on to an allowed host (a local registry over http).
    const run = options.allowHttp === true ? who(request) : undefined;
    // A browser sends its credential only once asked for it (ENG-628): asked, as for a tunnel.
    if (options.allowHttp === true && run === undefined) {
      response.writeHead(407, { 'proxy-authenticate': 'Basic realm="silo-setup"', 'content-length': '0' }).end();
      return;
    }
    let target: URL | undefined;
    try {
      target = run === undefined ? undefined : new URL(request.url ?? '');
    } catch {
      target = undefined;
    }
    if (run === undefined || target === undefined || target.protocol !== 'http:' || !run.hosts.has(target.hostname.toLowerCase())
      || !ports.has(Number(target.port || 80))) {
      if (run !== undefined && target !== undefined) run.refused.add(target.hostname.toLowerCase());
      response.writeHead(405, { 'content-type': 'text/plain' }).end('only CONNECT to an allowed host on 443\n');
      return;
    }
    const headers = { ...request.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    const forward = new URL(target);
    forward.hostname = here(target.hostname.toLowerCase());
    const upstream = httpRequest(forward, { method: request.method, headers: { ...headers, host: target.host } }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(response);
    });
    upstream.on('error', () => {
      if (!response.headersSent) response.writeHead(502).end();
      else response.destroy();
    });
    request.pipe(upstream);
  });
  server.on('connect', (request: IncomingMessage, client: net.Socket, head: Buffer) => {
    const refuse = (status: number, why: string) => {
      client.end(`HTTP/1.1 ${status} ${why}\r\nproxy-authenticate: Basic realm="silo-setup"\r\ncontent-length: 0\r\n\r\n`);
    };
    const run = who(request);
    if (run === undefined) return refuse(407, 'Proxy Authentication Required');
    const target = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(request.url ?? '');
    const host = target?.[1]?.toLowerCase();
    const port = Number(target?.[2]);
    if (host === undefined || !ports.has(port) || !run.hosts.has(host)) {
      if (host !== undefined) run.refused.add(host);
      return refuse(403, 'Forbidden');
    }
    void (async () => {
      let address: string;
      try {
        address = (await lookup(here(host), { order: 'ipv4first' })).address;
      } catch {
        return refuse(502, 'Bad Gateway');
      }
      if (!options.allowPrivate && isPrivateAddress(address) && !ownHosts.has(host)) {
        run.refused.add(host);
        return refuse(403, 'Forbidden');
      }
      const upstream = net.connect({ host: address, port }, () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      const end = () => {
        upstream.destroy();
        client.destroy();
      };
      upstream.on('error', () => (client.writable ? refuse(502, 'Bad Gateway') : end()));
      client.on('error', end);
      client.on('close', end);
    })();
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '0.0.0.0', resolve));
  const port = (server.address() as net.AddressInfo).port;

  return {
    port,
    open(run, hosts, host) {
      const allowed = new Set(hosts.map((h) => h.toLowerCase()).filter((h) => HOST.test(h) || h === 'localhost' || net.isIP(h) !== 0));
      const token = randomBytes(24).toString('base64url');
      runs.set(run, { token: Buffer.from(token, 'utf8'), hosts: allowed, refused: new Set() });
      return `http://${run}:${token}@${host}:${port}`;
    },
    revoke(run) {
      runs.delete(run);
    },
    refused(run) {
      return [...(runs.get(run)?.refused ?? [])];
    },
    async close() {
      runs.clear();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
