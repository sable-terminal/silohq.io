// Signing Silo's CLI (ENG-740, D-43; src/scripts/cliBuild.script.ts): each build signed when the environment holds an
// identity for its platform, never otherwise, and saying so; macOS with codesign's hardened runtime and a secure
// timestamp, notarised through notarytool when an App Store Connect key is given; Windows with Authenticode through
// osslsigncode; dist/signatures.json recording which, and the gateway's list of builds showing it. The signing tools are
// stand-ins here, recording what they were asked: the company's certificates are needed for the real ones.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { cliBuilds } from '../../src/controllers/gateway/reference.controller.ts';
import { buildCli, signBuild } from '../../src/scripts/cliBuild.script.ts';

const dir = mkdtempSync(path.join(os.tmpdir(), 'silo-cli-build-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Stand-in signing tools: each call recorded; osslsigncode writes its -out, as the real one does. */
function tools() {
  const calls: string[][] = [];
  const run = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    if (command === 'osslsigncode') writeFileSync(args[args.indexOf('-out') + 1]!, readFileSync(args[args.indexOf('-in') + 1]!));
    if (command === 'ditto') writeFileSync(args.at(-1)!, 'zip');
  };
  return { calls, run };
}

const MAC = { SILO_SIGN_MACOS_IDENTITY: 'Developer ID Application: Silo Technologies Ltd (TEAM123456)' };
const NOTARY = { SILO_NOTARY_KEY_FILE: '/keys/AuthKey.p8', SILO_NOTARY_KEY_ID: 'KEY123', SILO_NOTARY_ISSUER: 'issuer-uuid' };

test('macOS: codesign with the hardened runtime and a timestamp, verified, then notarised and waited for', () => {
  const file = path.join(dir, 'silo-mac');
  writeFileSync(file, 'binary');
  const { calls, run } = tools();
  const signed = signBuild(file, 'darwin-arm64', { ...MAC, ...NOTARY }, run);
  assert.deepEqual(signed, { signed: true, by: MAC.SILO_SIGN_MACOS_IDENTITY, notarised: true });
  assert.deepEqual(calls[0], ['codesign', '--force', '--options', 'runtime', '--timestamp', '--sign', MAC.SILO_SIGN_MACOS_IDENTITY, file]);
  assert.deepEqual(calls[1], ['codesign', '--verify', '--strict', file]);
  assert.deepEqual(calls[3], ['xcrun', 'notarytool', 'submit', `${file}.zip`, '--key', '/keys/AuthKey.p8', '--key-id', 'KEY123', '--issuer', 'issuer-uuid', '--wait']);
  assert.ok(!existsSync(`${file}.zip`), 'the archive sent to Apple is removed');
  // Signed but not notarised without a key; nothing done without an identity.
  assert.deepEqual(signBuild(file, 'darwin-amd64', MAC, tools().run), { signed: true, by: MAC.SILO_SIGN_MACOS_IDENTITY, notarised: false });
  const none = tools();
  assert.deepEqual(signBuild(file, 'darwin-arm64', {}, none.run), { signed: false, why: 'no SILO_SIGN_MACOS_IDENTITY' });
  assert.deepEqual(none.calls, []);
});

test('Windows: Authenticode through osslsigncode, SHA-256 and timestamped, the signed file in the build\'s place', () => {
  const file = path.join(dir, 'silo.exe');
  writeFileSync(file, 'binary');
  const { calls, run } = tools();
  const signed = signBuild(file, 'windows-amd64', { SILO_SIGN_WINDOWS_PFX: '/keys/silo.pfx', SILO_SIGN_WINDOWS_PASSWORD_FILE: '/keys/pass' }, run);
  assert.deepEqual(signed, { signed: true, by: 'Authenticode' });
  const [command, ...args] = calls[0]!;
  assert.equal(command, 'osslsigncode');
  for (const [flag, value] of [['-pkcs12', '/keys/silo.pfx'], ['-readpass', '/keys/pass'], ['-h', 'sha256'], ['-ts', 'http://timestamp.digicert.com']] as const) {
    assert.equal(args[args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(existsSync(file) && !existsSync(`${file}.signed`));
  assert.deepEqual(signBuild(file, 'linux-amd64', { ...MAC, SILO_SIGN_WINDOWS_PFX: 'x' }, tools().run), { signed: false, why: 'checked by its SHA-256' });
});

test('cli:build signs what it can, records it, and the gateway\'s list of builds shows it', { timeout: 300_000 }, () => {
  const out = path.join(dir, 'dist');
  const { run } = tools();
  buildCli(['darwin-arm64', 'windows-amd64', 'linux-amd64'], '9.9.9', { out, env: { ...MAC }, run });
  const recorded = JSON.parse(readFileSync(path.join(out, 'signatures.json'), 'utf8'));
  assert.deepEqual(recorded, {
    'darwin-arm64': { signed: true, by: MAC.SILO_SIGN_MACOS_IDENTITY, notarised: false },
    'windows-amd64': { signed: false, why: 'no SILO_SIGN_WINDOWS_PFX' },
    'linux-amd64': { signed: false, why: 'checked by its SHA-256' },
  });
  const { version, builds } = cliBuilds(out);
  assert.equal(version, '9.9.9');
  assert.deepEqual(Object.fromEntries(builds.map((b) => [b.platform, [b.signed, b.notarised]])),
    { 'darwin-arm64': [true, false], 'linux-amd64': [false, false], 'windows-amd64': [false, false] });
});
