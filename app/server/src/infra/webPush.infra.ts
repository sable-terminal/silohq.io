// Web Push (D309): a notification to a browser or an installed web app, through the push
// service its browser uses (Google's for Chrome and Edge on Android, Mozilla's, Apple's,
// Microsoft's), with node:crypto alone.
//
// - The message is encrypted for the browser (RFC 8291, aes128gcm of RFC 8188): an ephemeral
//   P-256 key agreed with the subscription's key, combined with its authentication secret, a
//   random salt, one record. The push service carries bytes it cannot read.
// - The cell names itself with VAPID (RFC 8292): a JWT signed ES256 by the cell's key for the
//   push service's origin, valid twelve hours, kept per origin until an hour before it ends.
// - A message carries a title, a count and a link within Silo, never a record value (D85), with
//   Topic silo, so a device offline is given the latest count, not a backlog; TTL a day.
// - Only a push service the cell knows is sent to: a subscription names its endpoint, and
//   Silo never posts to a host a browser was told to name. 201 is sent; 404 and 410 gone (the
//   subscription ended: revoke it); anything else failed. No push service text is logged or
//   returned.

import { createECDH, createCipheriv, createHmac, createPrivateKey, createPublicKey, randomBytes, sign, type KeyObject } from 'node:crypto';
import { WEB_PUSH_HOSTS, type WebPushConfig } from '../config/push.config.ts';
import type { PushMessage, PushOutcome } from './push.infra.ts';

export { WEB_PUSH_HOSTS, type WebPushConfig };

export interface WebPushSubscription { endpoint: string; p256dh: string; auth: string }

export interface WebPushSender {
  readonly publicKey: string;
  /** Whether an endpoint is on a push service this cell sends to. */
  allows(endpoint: string): boolean;
  send(subscription: WebPushSubscription, message: PushMessage): Promise<PushOutcome>;
}

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer => {
  const prk = createHmac('sha256', salt).update(ikm).digest();
  return createHmac('sha256', prk).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, length);
};

/**
 * RFC 8291: plaintext encrypted for a subscription's key (uaPublic, 65 octets uncompressed) and
 * authentication secret (16 octets). The salt and the sender's key are random unless given (tests).
 */
export function encryptWebPush(plaintext: Buffer, uaPublic: Buffer, authSecret: Buffer, fixed: { asPrivate?: Buffer; salt?: Buffer } = {}): Buffer {
  if (uaPublic.length !== 65 || uaPublic[0] !== 0x04) throw new Error('the subscription key is not an uncompressed P-256 point');
  if (authSecret.length !== 16) throw new Error('the authentication secret is not 16 octets');
  const ecdh = createECDH('prime256v1');
  if (fixed.asPrivate === undefined) ecdh.generateKeys();
  else ecdh.setPrivateKey(fixed.asPrivate);
  const asPublic = ecdh.getPublicKey();
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = fixed.salt ?? randomBytes(16);
  const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
  const recordSize = 4096;
  // One record: the plaintext and the last record's delimiter, within the record size.
  if (plaintext.length + 1 + 16 > recordSize) throw new Error('the message is larger than one record');
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1);
  salt.copy(header, 0);
  header.writeUInt32BE(recordSize, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** The cell's VAPID key's public half: the applicationServerKey a browser subscribes with (65 octets, base64url). */
export function vapidPublicKey(privateKey: KeyObject): string {
  const jwk = createPublicKey(privateKey).export({ format: 'jwk' }) as { x: string; y: string };
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url');
}

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

/** A VAPID JWT for a push service's origin (RFC 8292). */
export function vapidToken(privateKey: KeyObject, audience: string, subject: string, expiresAt: number): string {
  const input = `${b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64url(JSON.stringify({ aud: audience, exp: expiresAt, sub: subject }))}`;
  return `${input}.${b64url(sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' }))}`;
}

/** Whether a host is one of the patterns: a name, or *. and a suffix (one or more labels). */
export function hostAllowed(host: string, patterns: readonly string[]): boolean {
  const h = host.toLowerCase();
  return patterns.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) && h.length > p.length - 1 : h === p));
}

export function createWebPushSender(config: WebPushConfig, fetcher: typeof fetch = fetch): WebPushSender {
  const key = createPrivateKey(config.privateKey);
  const publicKey = vapidPublicKey(key);
  const tokens = new Map<string, { token: string; until: number }>();
  const tokenFor = (origin: string): string => {
    const now = Date.now();
    const cached = tokens.get(origin);
    if (cached !== undefined && cached.until > now) return cached.token;
    const expiresAt = Math.floor(now / 1000) + 12 * 3600;
    const token = vapidToken(key, origin, config.subject, expiresAt);
    tokens.set(origin, { token, until: now + 11 * 3600_000 });
    return token;
  };
  const allows = (endpoint: string): boolean => {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      return false;
    }
    if (url.username !== '' || url.password !== '') return false;
    if (url.protocol !== 'https:' && !(config.insecure === true && url.protocol === 'http:')) return false;
    return hostAllowed(url.hostname, config.hosts);
  };
  return {
    publicKey,
    allows,
    async send(subscription, message) {
      if (!allows(subscription.endpoint)) return 'gone';
      const url = new URL(subscription.endpoint);
      let body: Buffer;
      try {
        body = encryptWebPush(Buffer.from(JSON.stringify(message)), Buffer.from(subscription.p256dh, 'base64url'), Buffer.from(subscription.auth, 'base64url'));
      } catch {
        // Keys that do not encrypt never will: the subscription is unusable.
        return 'gone';
      }
      const response = await fetcher(url, {
        method: 'POST', redirect: 'manual',
        headers: {
          'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal', topic: 'silo',
          authorization: `vapid t=${tokenFor(url.origin)}, k=${publicKey}`,
        },
        body: new Uint8Array(body), signal: AbortSignal.timeout(config.timeoutMs),
      }).catch(() => undefined);
      if (response === undefined) return 'failed';
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 201 || response.status === 200 || response.status === 202) return 'sent';
      if (response.status === 404 || response.status === 410) return 'gone';
      return 'failed';
    },
  };
}
