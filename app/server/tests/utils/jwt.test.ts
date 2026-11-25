// Signed tokens for the jwt_bearer strategy (RFC 7519, 7515): RS256 and ES256, verifiable with the
// public key; ES256's signature is JWS's raw r and s; a key that does not suit the algorithm, or
// does not read, is refused without naming it; the public key's fingerprint is SHA-256 of its SPKI.

import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { describe, test } from 'node:test';
import { privateKeyOf, signJwt, spkiSha256 } from '../../src/utils/jwt.util.ts';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const parts = (token: string) => token.split('.');

describe('signed tokens', () => {
  test('RS256 and ES256 verify with the public key; ES256 is raw r and s', () => {
    const claims = { iss: 'svc', sub: 'svc', iat: 1, exp: 2 };
    for (const [key, alg, encoding] of [[rsa.privateKey, 'RS256', undefined], [ec.privateKey, 'ES256', 'ieee-p1363']] as const) {
      const token = signJwt(claims, key, alg, 'k1');
      const [h, c, s] = parts(token);
      assert.deepEqual(JSON.parse(Buffer.from(h!, 'base64url').toString()), { alg, typ: 'JWT', kid: 'k1' });
      assert.deepEqual(JSON.parse(Buffer.from(c!, 'base64url').toString()), claims);
      const signature = Buffer.from(s!, 'base64url');
      if (alg === 'ES256') assert.equal(signature.length, 64);
      assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), encoding === undefined ? createPublicKey(key) : { key: createPublicKey(key), dsaEncoding: encoding }, signature));
    }
  });

  test('a key that does not suit the algorithm, or does not read, is refused', () => {
    assert.throws(() => signJwt({}, ec.privateKey, 'RS256'), { code: 'credential.private_key_algorithm' });
    assert.throws(() => signJwt({}, rsa.privateKey, 'ES256'), { code: 'credential.private_key_algorithm' });
    assert.throws(() => privateKeyOf(Buffer.from('-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----')), { code: 'credential.private_key_invalid' });
    const pem = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    assert.equal(privateKeyOf(Buffer.from(pem)).asymmetricKeyType, 'rsa');
  });

  test('the fingerprint is the SHA-256 of the public key\'s SubjectPublicKeyInfo', () => {
    const der = createPublicKey(rsa.privateKey).export({ type: 'spki', format: 'der' });
    assert.equal(spkiSha256(rsa.privateKey), createHash('sha256').update(der).digest('base64'));
  });
});
