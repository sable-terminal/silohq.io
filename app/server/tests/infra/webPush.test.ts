// Web Push (D309): RFC 8291's own example encrypted to the octet, the cell's VAPID token, the
// push services sent to, and a send to a push service decrypted as the browser would.

import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { describe, test } from 'node:test';
import { createWebPushSender, encryptWebPush, hostAllowed, vapidPublicKey, vapidToken, WEB_PUSH_HOSTS } from '../../src/infra/webPush.infra.ts';

const b = (s: string): Buffer => Buffer.from(s.replace(/\s/g, ''), 'base64url');

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer =>
  createHmac('sha256', createHmac('sha256', salt).update(ikm).digest()).update(Buffer.concat([info, Buffer.from([1])])).digest().subarray(0, length);

/** What the browser does with a push: RFC 8291 in reverse. */
function decrypt(body: Buffer, uaPrivate: Buffer, authSecret: Buffer): Buffer {
  const salt = body.subarray(0, 16);
  const idlen = body[20]!;
  const asPublic = body.subarray(21, 21 + idlen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const ikm = hkdf(authSecret, ecdh.computeSecret(asPublic), Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic]), 32);
  const decipher = createDecipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
  const record = body.subarray(21 + idlen);
  decipher.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
  let end = padded.length - 1;
  while (end > 0 && padded[end] === 0) end -= 1;
  assert.equal(padded[end], 2, 'the last record\'s delimiter');
  return padded.subarray(0, end);
}

describe('Web Push (D309)', () => {
  test('RFC 8291\'s example, encrypted to the octet', () => {
    const out = encryptWebPush(b('V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24'),
      b('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'), b('BTBZMqHH6r4Tts7J_aSIgg'),
      { asPrivate: b('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'), salt: b('DGv6ra1nlYgDCS1FRnbzlw') });
    assert.equal(out.toString('base64url'), [
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml',
      'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT',
      'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    ].join(''));
    assert.equal(decrypt(out, b('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'), b('BTBZMqHH6r4Tts7J_aSIgg')).toString(), 'When I grow up, I want to be a watermelon');
  });

  test('the cell\'s VAPID token: ES256 for the push service\'s origin, its subject, a day at most', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pub = b(vapidPublicKey(privateKey));
    assert.deepEqual([pub.length, pub[0]], [65, 4]);
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    const token = vapidToken(privateKey, 'https://fcm.googleapis.com', 'mailto:ops@silohq.io', exp);
    const [header, claims, signature] = token.split('.') as [string, string, string];
    assert.deepEqual(JSON.parse(b(header).toString()), { typ: 'JWT', alg: 'ES256' });
    assert.deepEqual(JSON.parse(b(claims).toString()), { aud: 'https://fcm.googleapis.com', exp, sub: 'mailto:ops@silohq.io' });
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
    assert.ok(verify('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, b(signature)));
  });

  test('only the push services a cell knows: a sovereign cell, Apple\'s', () => {
    assert.ok(hostAllowed('fcm.googleapis.com', WEB_PUSH_HOSTS.commercial));
    assert.ok(hostAllowed('updates.push.services.mozilla.com', WEB_PUSH_HOSTS.commercial));
    assert.ok(hostAllowed('wns2-par02p.notify.windows.com', WEB_PUSH_HOSTS.commercial));
    assert.ok(!hostAllowed('push.services.mozilla.com.evil.example', WEB_PUSH_HOSTS.commercial));
    assert.ok(!hostAllowed('evil.example', WEB_PUSH_HOSTS.commercial));
    assert.ok(!hostAllowed('fcm.googleapis.com', WEB_PUSH_HOSTS.sovereign));
    assert.ok(hostAllowed('web.push.apple.com', WEB_PUSH_HOSTS.sovereign));
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const sender = createWebPushSender({ privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), subject: 'mailto:ops@silohq.io', hosts: WEB_PUSH_HOSTS.commercial, timeoutMs: 1000 });
    assert.ok(sender.allows('https://fcm.googleapis.com/fcm/send/abc'));
    assert.ok(!sender.allows('http://fcm.googleapis.com/fcm/send/abc'), 'https only');
    assert.ok(!sender.allows('https://user:pw@fcm.googleapis.com/x'));
    assert.ok(!sender.allows('https://169.254.169.254/latest/meta-data'));
  });

  test('a send: encrypted for the subscription, named by VAPID, latest only; gone and failed told apart', async () => {
    const browser = createECDH('prime256v1');
    browser.generateKeys();
    const auth = Buffer.from('0123456789abcdef');
    const seen: { headers: IncomingMessage['headers']; body: Buffer }[] = [];
    let status = 201;
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        seen.push({ headers: req.headers, body: Buffer.concat(chunks) });
        res.statusCode = status;
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as { port: number }).port;
    try {
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const sender = createWebPushSender({
        privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), subject: 'mailto:ops@silohq.io', hosts: ['127.0.0.1'], timeoutMs: 2000, insecure: true,
      });
      const subscription = { endpoint: `http://127.0.0.1:${port}/push/abc`, p256dh: browser.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
      const message = { title: 'Silo', body: '3 new in Silo', link: '/notifications/', badge: 3 };
      assert.equal(await sender.send(subscription, message), 'sent');
      const [first] = seen;
      assert.deepEqual([first!.headers['content-encoding'], first!.headers['ttl'], first!.headers['topic']], ['aes128gcm', '86400', 'silo']);
      assert.match(String(first!.headers['authorization']), new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${sender.publicKey}$`));
      assert.deepEqual(JSON.parse(decrypt(first!.body, browser.getPrivateKey(), auth).toString()), message);
      status = 410;
      assert.equal(await sender.send(subscription, message), 'gone');
      status = 500;
      assert.equal(await sender.send(subscription, message), 'failed');
      const sent = seen.length;
      assert.equal(await sender.send({ ...subscription, endpoint: 'http://10.0.0.1/push' }, message), 'gone', 'a host it does not know is never sent to');
      assert.equal(seen.length, sent);
    } finally {
      server.close();
    }
  });
});
