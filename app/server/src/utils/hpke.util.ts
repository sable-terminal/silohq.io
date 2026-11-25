// Hybrid Public Key Encryption (RFC 9180), base mode, single shot: DHKEM(P-256, HKDF-SHA256)
// (FIPS 140-3 approved) or, for an agent enrolled before it made a P-256 key, DHKEM(X25519,
// HKDF-SHA256); then HKDF-SHA256 and AES-256-GCM. What the credential service seals a cell-custody
// login with, for the one Silo Agent that runs the call (spec 10.7); the agent opens it with Go's
// crypto/hpke. The KEM follows the recipient's key.
//
// The KEM is Node's (crypto.encapsulate and decapsulate, OpenSSL's RFC 9180 DHKEM for P-256 and
// X25519 keys). The key schedule is RFC 9180 section 5.1 for mode_base with no PSK: LabeledExtract
// and LabeledExpand over HKDF-SHA256, then the AEAD with the base nonce, as the first and only
// message (sequence 0). The wire form is Go's single-shot form: the encapsulated key, then the
// ciphertext and tag. tests/utils/hpke.test.ts checks both KEMs against Go's implementation both ways.

import { createCipheriv, createDecipheriv, createHmac, createPublicKey, decapsulate, encapsulate, type KeyObject } from 'node:crypto';

const KDF_ID = 0x0001; // HKDF-SHA256
const AEAD_ID = 0x0002; // AES-256-GCM
const N_K = 32;
const N_N = 12;
const N_T = 16;

/** The KEMs: DHKEM(P-256, HKDF-SHA256) and DHKEM(X25519, HKDF-SHA256), with their encapsulated keys' lengths. */
const KEMS = { p256: { id: 0x0010, nEnc: 65 }, x25519: { id: 0x0020, nEnc: 32 } } as const;
type Kem = (typeof KEMS)[keyof typeof KEMS];

const i2osp = (value: number, length: number): Buffer => {
  const out = Buffer.alloc(length);
  out.writeUIntBE(value, 0, length);
  return out;
};
const suiteId = (kem: Kem) => Buffer.concat([Buffer.from('HPKE', 'ascii'), i2osp(kem.id, 2), i2osp(KDF_ID, 2), i2osp(AEAD_ID, 2)]);
const VERSION = Buffer.from('HPKE-v1', 'ascii');

const extract = (salt: Buffer, ikm: Buffer): Buffer => createHmac('sha256', salt).update(ikm).digest();
function expand(prk: Buffer, info: Buffer, length: number): Buffer {
  const blocks: Buffer[] = [];
  let previous = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(blocks).length < length; i++) {
    previous = createHmac('sha256', prk).update(Buffer.concat([previous, info, Buffer.from([i])])).digest();
    blocks.push(previous);
  }
  return Buffer.concat(blocks).subarray(0, length);
}
const labeledExtract = (suite: Buffer, salt: Buffer, label: string, ikm: Buffer): Buffer =>
  extract(salt, Buffer.concat([VERSION, suite, Buffer.from(label, 'ascii'), ikm]));
const labeledExpand = (suite: Buffer, prk: Buffer, label: string, info: Buffer, length: number): Buffer =>
  expand(prk, Buffer.concat([i2osp(length, 2), VERSION, suite, Buffer.from(label, 'ascii'), info]), length);

/** RFC 9180 KeySchedule for mode_base: the AEAD key and base nonce. */
function keySchedule(kem: Kem, sharedSecret: Buffer, info: Buffer): { key: Buffer; nonce: Buffer } {
  const suite = suiteId(kem);
  const empty = Buffer.alloc(0);
  const pskIdHash = labeledExtract(suite, empty, 'psk_id_hash', empty);
  const infoHash = labeledExtract(suite, empty, 'info_hash', info);
  const context = Buffer.concat([Buffer.from([0x00]), pskIdHash, infoHash]);
  const secret = labeledExtract(suite, sharedSecret, 'secret', empty);
  return { key: labeledExpand(suite, secret, 'key', context, N_K), nonce: labeledExpand(suite, secret, 'base_nonce', context, N_N) };
}

/** The KEM a key belongs to: a P-256 or an X25519 key of the kind needed; anything else is refused. */
function kemOf(key: KeyObject, kind: 'public' | 'private'): Kem {
  if (key.type === kind && key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1') return KEMS.p256;
  if (key.type === kind && key.asymmetricKeyType === 'x25519') return KEMS.x25519;
  throw new TypeError(`a P-256 or X25519 ${kind} key is needed`);
}

/** A P-256 public key from its uncompressed point (65 bytes, 0x04 first), as an agent sends it. */
export function p256PublicKey(raw: Buffer): KeyObject {
  if (raw.length !== 65 || raw[0] !== 0x04) throw new TypeError('a P-256 public key is an uncompressed point, 65 bytes');
  return createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') }, format: 'jwk',
  });
}

/** An agent's sealing key from its public half: P-256 (65 bytes) or, from before, X25519 (32). */
export function sealingPublicKey(raw: Buffer): KeyObject {
  return raw.length === 32 ? x25519PublicKey(raw) : p256PublicKey(raw);
}

/** An X25519 public key from its 32 raw bytes (RFC 7748), as an agent sends it. */
export function x25519PublicKey(raw: Buffer): KeyObject {
  if (raw.length !== 32) throw new TypeError('an X25519 public key is 32 bytes');
  return createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: raw.toString('base64url') }, format: 'jwk' });
}

/** Seals plaintext to the recipient's public key, bound to info: enc || ciphertext || tag. */
export function hpkeSeal(recipient: KeyObject, info: Buffer, plaintext: Buffer): Buffer {
  const kem = kemOf(recipient, 'public');
  const { sharedKey, ciphertext: enc } = encapsulate(recipient);
  const { key, nonce } = keySchedule(kem, sharedKey, info);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    return Buffer.concat([enc, sealed]);
  } finally {
    sharedKey.fill(0);
    key.fill(0);
  }
}

/** Opens what hpkeSeal sealed to this private key under the same info; throws if anything differs. */
export function hpkeOpen(recipient: KeyObject, info: Buffer, sealed: Buffer): Buffer {
  const kem = kemOf(recipient, 'private');
  if (sealed.length < kem.nEnc + N_T) throw new Error('hpke: too short');
  const sharedKey = decapsulate(recipient, sealed.subarray(0, kem.nEnc));
  const { key, nonce } = keySchedule(kem, sharedKey, info);
  try {
    const body = sealed.subarray(kem.nEnc, sealed.length - N_T);
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(sealed.subarray(sealed.length - N_T));
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } finally {
    sharedKey.fill(0);
    key.fill(0);
  }
}
