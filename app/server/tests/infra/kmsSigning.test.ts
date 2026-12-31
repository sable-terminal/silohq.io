// The release key in Cloud KMS (ENG-755, spec 11.1): fleet-control signs releases with an Ed25519 key that never
// leaves the HSM. Against a stand-in for Cloud KMS's client that holds a key of its own: a release it signs verifies
// with that key's public half; a signature that does not verify, bytes Cloud KMS says it did not sign, or a key that
// is not Ed25519 is refused; and configuration takes the key by its key version, never beside a key file.

import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, test } from 'node:test';
import { ConfigError, loadConfig, type Env } from '../../src/config/index.config.ts';
import { cloudKmsSigningKey, type CloudKmsSigningClient } from '../../src/infra/kms.infra.ts';
import { kmsSigner, signDocument, trustedKey, verifyDocument } from '../../src/services/fleet-control/signing.service.ts';

const VERSION = 'projects/silo-global/locations/europe-west2/keyRings/silo-global-release/cryptoKeys/release/cryptoKeyVersions/1';

function fakeKms(privateKey: KeyObject, publicKey: KeyObject, options: { tamper?: boolean; corrupted?: boolean } = {}) {
  const calls: { name: string; bytes: number }[] = [];
  const client: CloudKmsSigningClient = {
    async getPublicKey({ name }) {
      assert.equal(name, VERSION);
      return [{ pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), algorithm: 'EC_SIGN_ED25519' }];
    },
    async asymmetricSign({ name, data }) {
      calls.push({ name, bytes: data.length });
      const signature = sign(null, options.tamper ? Buffer.concat([data, Buffer.from('x')]) : data, privateKey);
      return [{ signature, verifiedDataCrc32c: options.corrupted ? false : true }];
    },
  };
  return { client, calls };
}

describe('the release key in Cloud KMS', () => {
  test('a release signed in Cloud KMS verifies with the key\'s public half, and the message itself is what is signed', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const kms = fakeKms(privateKey, publicKey);
    const signer = await kmsSigner(await cloudKmsSigningKey(VERSION, kms.client), 'release');
    const release = { releaseId: 'r-2027-01-02', images: [{ service: 'gateway', digest: `sha256:${'a'.repeat(64)}` }] };
    const record = await signDocument(signer, 'release', release);
    assert.equal(record.keyId, trustedKey(publicKey, 'release').keyId);
    verifyDocument('release', release, [record], [trustedKey(publicKey, 'release')], ['release']);
    assert.equal(kms.calls.length, 1);
    assert.equal(kms.calls[0]!.name, VERSION);
    assert.ok(kms.calls[0]!.bytes > 40, 'the message, not a digest of it');
    // The same release changed after signing does not verify.
    assert.throws(() => verifyDocument('release', { ...release, releaseId: 'r-other' }, [record], [trustedKey(publicKey, 'release')], ['release']));
  });

  test('a signature that does not verify, or bytes Cloud KMS did not sign, are refused before they reach a release', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const tampered = await kmsSigner(await cloudKmsSigningKey(VERSION, fakeKms(privateKey, publicKey, { tamper: true }).client), 'release');
    await assert.rejects(signDocument(tampered, 'release', { releaseId: 'r1' }), (e: { code?: string }) => e.code === 'fleet.signature_unverified');
    const corrupted = await kmsSigner(await cloudKmsSigningKey(VERSION, fakeKms(privateKey, publicKey, { corrupted: true }).client), 'release');
    await assert.rejects(signDocument(corrupted, 'release', { releaseId: 'r1' }), (e: { code?: string }) => e.code === 'kms.signing_corrupted');
    // A key from elsewhere: Cloud KMS signs with one key while the public half named is another's.
    const other = generateKeyPairSync('ed25519');
    const mixed = await kmsSigner(await cloudKmsSigningKey(VERSION, fakeKms(other.privateKey, publicKey).client), 'release');
    await assert.rejects(signDocument(mixed, 'release', { releaseId: 'r1' }), (e: { code?: string }) => e.code === 'fleet.signature_unverified');
  });

  test('only an Ed25519 key, named by its key version, is a release key', async () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await assert.rejects(async () => kmsSigner(await cloudKmsSigningKey(VERSION, fakeKms(rsa.privateKey, rsa.publicKey).client), 'release'),
      (e: { code?: string }) => e.code === 'fleet.key_type');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    await assert.rejects(cloudKmsSigningKey('projects/p/locations/l/keyRings/r/cryptoKeys/release', fakeKms(privateKey, publicKey).client),
      (e: { code?: string }) => e.code === 'kms.signing_key_name');
  });
});

describe('configuring the release key', () => {
  const base: Env = {
    SILO_ENV: 'development', SILO_SERVICE: 'fleet-control', SILO_CELL_ID: 'global-uk', SILO_CELL_KIND: 'commercial', SILO_RESIDENCY: 'uk',
    SILO_HOSTING: 'gke', SILO_BUILD_TARGET: 'commercial', PG_DIRECTORY_URL: 'postgres://svc_fleet_control:pw@127.0.0.1:55432/silo_directory',
    FLEET_ARTEFACT_DIR: '/var/lib/silo/artefacts',
  };
  const problemsOf = (env: Env): string[] => {
    try {
      loadConfig(env);
      return [];
    } catch (error) {
      assert.ok(error instanceof ConfigError, String(error));
      return [...error.problems];
    }
  };
  const keyFile = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  test('the key version is read, and a key file beside it is refused', () => {
    assert.equal(loadConfig({ ...base, FLEET_SIGNING_KMS_KEY: VERSION }).globalTier.fleet.signingKmsKey, VERSION);
    assert.ok(problemsOf({ ...base, FLEET_SIGNING_KMS_KEY: VERSION, FLEET_SIGNING_KEY: keyFile }).some((p) => p.startsWith('FLEET_SIGNING_KEY:')));
    assert.ok(problemsOf({ ...base, FLEET_SIGNING_KMS_KEY: 'release' }).some((p) => p.startsWith('FLEET_SIGNING_KMS_KEY:')));
  });

  test('production fleet-control signs only in Cloud KMS', () => {
    const production = { ...base, SILO_ENV: 'production' };
    assert.ok(problemsOf(production).some((p) => p.startsWith('FLEET_SIGNING_KMS_KEY:')), 'no key at all');
    assert.ok(problemsOf({ ...production, FLEET_SIGNING_KEY: keyFile }).some((p) => p.startsWith('FLEET_SIGNING_KEY:')), 'a key file');
    assert.ok(!problemsOf({ ...production, FLEET_SIGNING_KMS_KEY: VERSION }).some((p) => p.startsWith('FLEET_SIGNING')), 'the key in Cloud KMS');
  });
});
