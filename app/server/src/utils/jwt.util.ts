// A JSON Web Token signed with a private key (RFC 7519, 7515), for the jwt_bearer strategy: a
// key-pair token sent as the bearer itself, or an assertion exchanged at a token endpoint (RFC
// 7523). RS256 (RSASSA-PKCS1-v1_5 with SHA-256) and ES256 (ECDSA P-256 with SHA-256, its
// signature as the raw r and s JWS requires), with node:crypto; no library.

import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import { AppError } from './errors.util.ts';

export const JWT_ALGORITHMS = ['RS256', 'ES256'] as const;
export type JwtAlgorithm = (typeof JWT_ALGORITHMS)[number];

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

/** The private key in PEM (PKCS #8 or PKCS #1/SEC 1); refused, naming nothing of it, when it does not read. */
export function privateKeyOf(pem: Buffer, passphrase?: Buffer): KeyObject {
  try {
    return createPrivateKey(passphrase === undefined ? { key: pem, format: 'pem' } : { key: pem, format: 'pem', passphrase });
  } catch {
    throw new AppError('validation', 'the connection\'s private key does not read as a PEM private key', { code: 'credential.private_key_invalid' });
  }
}

/** The key's public half's fingerprint: base64 of the SHA-256 of its SubjectPublicKeyInfo DER, as key-pair tokens name a key. */
export function spkiSha256(key: KeyObject): string {
  const der = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64');
}

/** Signs claims as a compact JWT. The key must suit the algorithm (RSA for RS256, P-256 for ES256). */
export function signJwt(claims: Record<string, unknown>, key: KeyObject, algorithm: JwtAlgorithm, keyId?: string): string {
  const expected = algorithm === 'RS256' ? 'rsa' : 'ec';
  if (key.asymmetricKeyType !== expected || (algorithm === 'ES256' && key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')) {
    throw new AppError('validation', `the connection's private key does not suit ${algorithm}`, { code: 'credential.private_key_algorithm' });
  }
  const header = { alg: algorithm, typ: 'JWT', ...(keyId === undefined ? {} : { kid: keyId }) };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = algorithm === 'RS256'
    ? sign('sha256', Buffer.from(input), key)
    : sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64url(signature)}`;
}
