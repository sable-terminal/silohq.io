// A software security key for tests: one WebAuthn credential (a P-256 key pair), with the authenticator data and the
// 'none' attestation built as a security key builds them, and a counter it moves on with each assertion. The checking
// is @simplewebauthn/server's, in the services under test. Used by the customers' second factor (webauthn.test.ts) and
// the staff console's keys (staffKeys.test.ts).

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

const b64 = (data: Uint8Array | string): string => Buffer.from(data).toString('base64url');
const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();

export class SoftKey {
  readonly id = randomBytes(32);
  readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  counter = 0;
  private readonly origin: string;
  private readonly rpId: string;

  /** A key for the site at this origin; its relying party is the origin's host. */
  constructor(origin: string) {
    this.origin = origin;
    this.rpId = new URL(origin).hostname;
  }

  private coseKey(): Uint8Array {
    const jwk = this.keys.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    return isoCBOR.encode(new Map<number, number | Uint8Array>([
      [1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(jwk.x, 'base64url'))], [-3, new Uint8Array(Buffer.from(jwk.y, 'base64url'))],
    ]));
  }

  private authData(flags: number, attested?: Uint8Array): Buffer {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    return Buffer.concat([sha256(this.rpId), Buffer.from([flags]), count, ...(attested ? [attested] : [])]);
  }

  register(options: { challenge: string }, origin = this.origin) {
    const length = Buffer.alloc(2);
    length.writeUInt16BE(this.id.length);
    const attested = Buffer.concat([Buffer.alloc(16), length, this.id, Buffer.from(this.coseKey())]);
    const clientData = JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false });
    const attestation = isoCBOR.encode(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(this.authData(0x41, attested))]]) as never);
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key',
      response: { clientDataJSON: b64(clientData), attestationObject: b64(attestation), transports: ['usb'] }, clientExtensionResults: {},
    };
  }

  /**
   * An assertion. ENG-761: verified says the person was verified (a fingerprint, a PIN: the UV flag), as signing in with a
   * passkey requires; userHandle is the person's id a discoverable credential carries.
   */
  assert(options: { challenge: string }, overrides: { origin?: string; signer?: KeyObject; counter?: number; verified?: boolean; userHandle?: Buffer } = {}) {
    this.counter = overrides.counter ?? this.counter + 1;
    const authData = this.authData(overrides.verified === true ? 0x05 : 0x01);
    const clientData = JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: overrides.origin ?? this.origin, crossOrigin: false });
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), overrides.signer ?? this.keys.privateKey);
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key',
      response: {
        clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature),
        ...(overrides.userHandle === undefined ? {} : { userHandle: b64(overrides.userHandle) }),
      },
      clientExtensionResults: {},
    };
  }
}
