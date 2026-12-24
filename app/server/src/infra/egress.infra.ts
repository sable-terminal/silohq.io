// Outbound HTTP from the cell to customer systems: connector requests placed by the
// credential service, OAuth token exchanges, and unauthenticated reads.
//
// - Public addresses only. The address a name resolves to is checked at connect time, in
//   the socket's own lookup, so a name that resolves to a private, loopback, link-local or
//   metadata address is refused even if it changes between checks. Systems behind a
//   firewall are reached through the Silo Agent. Development and tests may allow private
//   addresses for local fakes (CONNECT_EGRESS_ALLOW_PRIVATE).
// - The exception: a request may carry its organisation's private links (the ranges its
//   VPC-to-VPC link brings into the cell), and then reaches a private address inside one
//   of them. The cell's own networks (CONNECT_CELL_NETWORKS) are never reached, whatever a
//   link says, and neither is anything outside private space (loopback, link-local,
//   metadata), which no link may hold.
// - On an install on the customer's own premises (D-24, ENG-709) the networks its operator
//   named (CONNECT_SITE_NETWORKS) count as a link every request carries, for every
//   organisation the install holds. Its own networks stay refused, as above.
// - HTTPS only, at TLS 1.2 or above, unless development allows http.
// - Redirects are not followed: a 3xx is returned as it came, so a redirect can never
//   carry a placed secret to another host.
// - Bounded: a timeout for the whole exchange, and a response over its byte limit is
//   refused, never truncated.
// Errors are AppErrors without the remote's text (it may quote values): unreachable,
// timeout, or the bound.
//
// TCP for SSH (SFTP, spec 14.4) under the same address rules (createTcpEgress): the name is
// resolved in the socket's own lookup and refused where it is private outside a link or
// one of the cell's networks.

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { lookup as dnsLookupAll } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, connect as netConnect, isIP, Socket, type LookupFunction } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { ConnectConfig } from '../config/connect.config.ts';
import type * as oidc from 'openid-client';
import { AppError } from '../utils/errors.util.ts';
import { cidrContains, isPrivateLinkRange, parseCidr, type Cidr } from '../utils/network.util.ts';

export interface EgressRequest {
  url: URL;
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers: Record<string, string>;
  body?: string | Buffer | undefined;
  timeoutMs?: number | undefined;
  minTlsVersion?: '1.2' | '1.3' | undefined;
  signal?: AbortSignal | undefined;
  /** The ranges of the requesting organisation's live private links, in CIDR notation. */
  privateLinks?: readonly string[] | undefined;
}

export interface EgressResult {
  status: number;
  /** Lower-cased names; repeated headers joined with ", " (set-cookie kept apart). */
  headers: Record<string, string>;
  setCookies: string[];
  body: Buffer;
}

export interface Egress {
  send(request: EgressRequest): Promise<EgressResult>;
}

// Addresses the cell must never reach from a manifest (RFC 6890 special purpose, plus the
// cloud metadata range).
const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) PRIVATE.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['64:ff9b::', 96], ['2001:db8::', 32]] as const) {
  PRIVATE.addSubnet(network, prefix, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped !== undefined) return PRIVATE.check(mapped, 'ipv4');
  return PRIVATE.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Why an address was refused: a private one outside the organisation's links, or (ENG-702) any public one from an air-gapped install. */
export type Refusal = 'private' | 'no_internet';

class EgressRefused extends Error {
  readonly reason: Refusal;
  constructor(reason: Refusal) {
    super(reason === 'private' ? 'private address' : 'no internet');
    this.reason = reason;
  }
}

/**
 * Whether the egress may reach the address: a public one, or a private one inside one of
 * the organisation's links; never one of the cell's own networks.
 */
export function reachable(address: string, links: readonly Cidr[], cellNetworks: readonly Cidr[], allowPrivate = false): boolean {
  if (cellNetworks.some((network) => cidrContains(network, address))) return false;
  if (allowPrivate || !isPrivateAddress(address)) return true;
  return links.some((link) => cidrContains(link, address));
}

const PRIVATE_REFUSAL = 'the cell does not reach private addresses outside a private link; use the Silo Agent';
const ON_SITE_REFUSAL = 'this Silo reaches private addresses only inside the networks its operator named; ask them to add this one, or use the Silo Agent';
const NO_INTERNET_REFUSAL = 'this Silo is installed without internet access: it reaches systems on your own network, through the Silo Agent or a private link';

/** onSite: the install names its networks (D-24), so a private address outside them is the operator's to add. */
const refusalError = (reason: Refusal, onSite: boolean): AppError => (reason === 'no_internet'
  ? new AppError('forbidden', NO_INTERNET_REFUSAL, { code: 'egress.no_internet' })
  : new AppError('forbidden', onSite ? ON_SITE_REFUSAL : PRIVATE_REFUSAL, { code: 'egress.private_address' }));

/** The networks an on-site install's operator named (D-24), honoured only where they lie in private space. */
const siteNetworksOf = (texts: readonly string[] | undefined): Cidr[] => (texts ?? [])
  .map((text) => parseCidr(text)).filter((network): network is Cidr => network !== undefined && isPrivateLinkRange(network));

/** Never a webhook's destination, development included: link-local addresses, the cloud's metadata service among them. */
const NEVER = new BlockList();
NEVER.addSubnet('169.254.0.0', 16, 'ipv4');
NEVER.addSubnet('fe80::', 10, 'ipv6');

/** Why a destination a person names may not be used: the address refused, as the egress would refuse it. */
export type DestinationRefusal = { reason: Refusal; host: string };

/**
 * Whether a destination a person names, such as a webhook's address (ENG-736), is one the egress would send to, checked
 * when it is set, so that changing it can never point it anywhere a new one could not. The name is resolved now and
 * every address it gives must be reachable: public, or inside the install's own networks on site, never the cell's own,
 * never link-local; on an air-gapped install, never public. Each send checks again as it connects, so a name that later
 * resolves somewhere refused is still not reached. A name that does not resolve now is left to that check.
 */
export function createDestinationCheck(config: Pick<ConnectConfig, 'egressAllowPrivate' | 'cellNetworks'> & {
  siteNetworks?: readonly string[] | undefined; airGapped?: boolean | undefined;
}, resolve: (host: string) => Promise<string[]> = async (host) => (await dnsLookupAll(host, { all: true })).map((a) => a.address))
  : (url: URL) => Promise<DestinationRefusal | undefined> {
  const cellNetworks = (config.cellNetworks ?? []).map((text) => parseCidr(text)!);
  const siteNetworks = siteNetworksOf(config.siteNetworks);
  return async (url) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = isIP(host) !== 0 ? [host] : await resolve(host).catch(() => [] as string[]);
    for (const address of addresses) {
      const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
      const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
      if (mapped !== undefined ? NEVER.check(mapped, 'ipv4') : NEVER.check(address, family)) return { reason: 'private', host };
      if (config.airGapped === true && !isPrivateAddress(address)) return { reason: 'no_internet', host };
      if (!reachable(address, siteNetworks, cellNetworks, config.egressAllowPrivate)) return { reason: 'private', host };
    }
    return undefined;
  };
}

/** The refusal carried by an error, its own or its cause's. */
const refusedBy = (error: unknown): Refusal | undefined => {
  if (error instanceof EgressRefused) return error.reason;
  const cause = (error as { cause?: unknown } | null)?.cause;
  return cause instanceof EgressRefused ? cause.reason : undefined;
};

/**
 * airGapped (ENG-702): an install with no route to the internet refuses every public address at once, saying so, rather
 * than waiting for a connection that cannot come.
 */
export function createEgress(config: Pick<ConnectConfig, 'egressAllowPrivate' | 'egressAllowHttp' | 'egressTimeoutMs' | 'egressMaxResponseBytes'
  | 'cellNetworks'> & { siteNetworks?: readonly string[] | undefined; airGapped?: boolean | undefined }): Egress {
  const cellNetworks = (config.cellNetworks ?? []).map((text) => parseCidr(text)!);
  const siteNetworks = siteNetworksOf(config.siteNetworks);
  const onSite = siteNetworks.length > 0;
  /** Why the address may not be reached, or undefined where it may. */
  const refusedFor = (address: string, links: readonly Cidr[]): Refusal | undefined => {
    if (config.airGapped === true && !isPrivateAddress(address)) return 'no_internet';
    return reachable(address, links, cellNetworks, config.egressAllowPrivate) ? undefined : 'private';
  };
  // A link is honoured only if it lies in private space, whatever the caller passed; the site's networks go with every request.
  const linksOf = (request: EgressRequest): Cidr[] => [...siteNetworks, ...(request.privateLinks ?? [])
    .map((text) => parseCidr(text)).filter((link): link is Cidr => link !== undefined && isPrivateLinkRange(link))];
  const lookupFor = (links: readonly Cidr[]): LookupFunction => (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      const list = addresses as unknown as LookupAddress[];
      const usable = list.filter((a) => refusedFor(a.address, links) === undefined);
      if (usable.length === 0) return callback(new EgressRefused(list.length > 0 ? refusedFor(list[0]!.address, links)! : 'private'), '', 0);
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
      return callback(null, usable[0]!.address, usable[0]!.family);
    });
  };

  return {
    send(request) {
      const { url } = request;
      if (url.protocol !== 'https:' && !(url.protocol === 'http:' && config.egressAllowHttp)) {
        return Promise.reject(new AppError('validation', 'customer systems are reached over HTTPS', { code: 'egress.https_required' }));
      }
      if (url.username !== '' || url.password !== '') {
        return Promise.reject(new AppError('validation', 'a URL never carries credentials', { code: 'egress.url_credentials' }));
      }
      const links = linksOf(request);
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      if (isIP(literal) !== 0 && refusedFor(literal, links) !== undefined) {
        return Promise.reject(refusalError(refusedFor(literal, links)!, onSite));
      }
      const timeoutMs = Math.min(request.timeoutMs ?? config.egressTimeoutMs, config.egressTimeoutMs);
      const limit = config.egressMaxResponseBytes;
      const transport = url.protocol === 'https:' ? https : http;

      return new Promise<EgressResult>((resolve, reject) => {
        let settled = false;
        const fail = (error: AppError) => {
          if (settled) return;
          settled = true;
          req.destroy();
          reject(error);
        };
        const req = transport.request(url, {
          method: request.method,
          headers: { ...request.headers, ...(request.body === undefined ? {} : { 'content-length': String(Buffer.byteLength(request.body)) }) },
          lookup: lookupFor(links),
          ...(url.protocol === 'https:' ? { minVersion: request.minTlsVersion === '1.3' ? 'TLSv1.3' as const : 'TLSv1.2' as const } : {}),
          signal: request.signal,
        }, (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > limit) {
              fail(new AppError('bounds', 'the response is larger than the bound; refused rather than truncated', {
                code: 'egress.response_too_large', details: { bound: 'egress_response_bytes', limit },
              }));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const headers: Record<string, string> = {};
            for (const [name, value] of Object.entries(res.headers)) {
              if (name === 'set-cookie' || value === undefined) continue;
              headers[name] = Array.isArray(value) ? value.join(', ') : value;
            }
            resolve({ status: res.statusCode ?? 0, headers, setCookies: res.headers['set-cookie'] ?? [], body: Buffer.concat(chunks) });
          });
          res.on('error', () => fail(new AppError('source_unreachable', 'the connection to the source was lost', { code: 'egress.unreachable' })));
        });
        const timer = setTimeout(() => fail(new AppError('timeout', 'the source did not answer in time', {
          code: 'egress.timeout', details: { timeoutMs },
        })), timeoutMs);
        req.on('error', (error) => {
          clearTimeout(timer);
          if (refusedBy(error) !== undefined) {
            fail(refusalError(refusedBy(error)!, onSite));
          } else if (request.signal?.aborted) {
            fail(new AppError('timeout', 'the request was abandoned', { code: 'egress.aborted' }));
          } else {
            fail(new AppError('source_unreachable', 'the source could not be reached', { code: 'egress.unreachable', retryable: true }));
          }
        });
        if (request.body !== undefined) req.write(request.body);
        req.end();
      });
    },
  };
}

/** The fetch openid-client calls, through the cell's egress: customer SSO (credential) and the staff provider (admin-portal). */
export function oidcFetch(egress: Egress): oidc.CustomFetch {
  return async (url, options) => {
    const headers: Record<string, string> = { ...options.headers };
    const raw = options.body;
    const body = raw === undefined || raw === null ? undefined
      : typeof raw === 'string' ? raw
        : raw instanceof URLSearchParams ? raw.toString()
          : raw instanceof Uint8Array ? Buffer.from(raw)
            : raw instanceof ArrayBuffer ? Buffer.from(raw) : undefined;
    const method = (options.method ?? 'GET').toUpperCase() as EgressRequest['method'];
    const result = await egress.send({ url: new URL(url), method, headers, body, signal: options.signal ?? undefined });
    const nullBody = result.status === 204 || result.status === 304;
    return new Response(nullBody ? null : new Uint8Array(result.body), { status: result.status, headers: result.headers });
  };
}

export interface TcpEgress {
  /** A TCP socket to a customer system, connected under the egress's address rules. */
  connect(request: { host: string; port: number; timeoutMs?: number | undefined; privateLinks?: readonly string[] | undefined }): Promise<Socket>;
  /**
   * Kafka (ENG-688, D-1): sockets as kafkajs asks for them, one per broker it reaches (the brokers a broker names
   * included), each under the same address rules, checked in the socket's own lookup; TLS where the client asks for it.
   */
  kafkaSockets(privateLinks: readonly string[] | undefined): (request: { host: string; port: number; ssl?: unknown; onConnect: () => void }) => Socket;
}

/** TCP for SSH (SFTP): the same address rules as HTTPS, the address checked in the socket's own lookup. */
export function createTcpEgress(config: Pick<ConnectConfig, 'egressAllowPrivate' | 'egressTimeoutMs' | 'cellNetworks'>
  & { siteNetworks?: readonly string[] | undefined; airGapped?: boolean | undefined }): TcpEgress {
  const cellNetworks = (config.cellNetworks ?? []).map((text) => parseCidr(text)!);
  const siteNetworks = siteNetworksOf(config.siteNetworks);
  const onSite = siteNetworks.length > 0;
  /** The request's links, honoured only in private space, with the site's networks (D-24). */
  const linksOf = (privateLinks: readonly string[] | undefined): Cidr[] => [...siteNetworks, ...(privateLinks ?? [])
    .map((text) => parseCidr(text)).filter((link): link is Cidr => link !== undefined && isPrivateLinkRange(link))];
  /** Why the address may not be reached (ENG-702: any public one from an air-gapped install), or undefined where it may. */
  const refusedFor = (address: string, links: readonly Cidr[]): Refusal | undefined => {
    if (config.airGapped === true && !isPrivateAddress(address)) return 'no_internet';
    return reachable(address, links, cellNetworks, config.egressAllowPrivate) ? undefined : 'private';
  };
  /** A lookup that offers only the addresses the rules allow. */
  const guarded = (links: readonly Cidr[]): LookupFunction => (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      const list = addresses as unknown as LookupAddress[];
      const usable = list.filter((a) => refusedFor(a.address, links) === undefined);
      if (usable.length === 0) return callback(new EgressRefused(list.length > 0 ? refusedFor(list[0]!.address, links)! : 'private'), '', 0);
      if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
      return callback(null, usable[0]!.address, usable[0]!.family);
    });
  };
  return {
    kafkaSockets(privateLinks) {
      const links = linksOf(privateLinks);
      const lookup = guarded(links);
      return ({ host, port, ssl, onConnect }) => {
        const literal = host.replace(/^\[|\]$/g, '');
        if (isIP(literal) !== 0 && refusedFor(literal, links) !== undefined) {
          // Refused before a packet is sent: the client sees the socket fail.
          const refused = new Socket();
          const why = refusedFor(literal, links)!;
          setImmediate(() => refused.destroy(new EgressRefused(why)));
          return refused;
        }
        return ssl !== undefined && ssl !== null && ssl !== false
          ? tlsConnect({ host: literal, port, servername: isIP(literal) === 0 ? literal : undefined, lookup, ...(typeof ssl === 'object' ? ssl : {}) }, onConnect)
          : netConnect({ host: literal, port, lookup }, onConnect);
      };
    },
    connect(request) {
      const links = linksOf(request.privateLinks);
      const literal = request.host.replace(/^\[|\]$/g, '');
      if (isIP(literal) !== 0 && refusedFor(literal, links) !== undefined) {
        return Promise.reject(refusalError(refusedFor(literal, links)!, onSite));
      }
      const lookup: LookupFunction = (hostname, options, callback) => {
        dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
          if (error) return callback(error, '', 0);
          const list = addresses as unknown as LookupAddress[];
          const usable = list.filter((a) => refusedFor(a.address, links) === undefined);
          if (usable.length === 0) return callback(new EgressRefused(list.length > 0 ? refusedFor(list[0]!.address, links)! : 'private'), '', 0);
          if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
          return callback(null, usable[0]!.address, usable[0]!.family);
        });
      };
      const timeoutMs = Math.min(request.timeoutMs ?? config.egressTimeoutMs, config.egressTimeoutMs);
      return new Promise<Socket>((resolve, reject) => {
        const socket = netConnect({ host: literal, port: request.port, lookup, timeout: timeoutMs });
        const fail = (error: AppError) => {
          socket.destroy();
          reject(error);
        };
        socket.once('connect', () => {
          socket.setTimeout(0);
          socket.removeAllListeners('error');
          resolve(socket);
        });
        socket.once('timeout', () => fail(new AppError('upstream', 'the system did not answer in time', { code: 'egress.timeout', retryable: true })));
        socket.once('error', (error) => fail(refusedBy(error) !== undefined
          ? refusalError(refusedBy(error)!, onSite)
          : new AppError('upstream', 'the system could not be reached', { code: 'egress.unreachable', retryable: true })));
      });
    },
  };
}
