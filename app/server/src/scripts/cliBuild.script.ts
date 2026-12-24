// Builds Silo's CLI (Developer Mode, DM8, ENG-729): the Go SDK generated from this route table into cli/sdk, then the
// CLI for each platform into cli/dist as silo-<os>-<arch> (.exe on Windows), with version.txt. The gateway serves the
// folder named by GATEWAY_CLI_ROOT at /api/v1/cli, which npm run try sets to cli/dist when it exists. Needs Go 1.23 or
// later; it fetches nothing, so it builds air-gapped.
//
// Signing (ENG-740, D-43): each build is signed when the identities are in the environment, never in the repository, and
// left unsigned, saying so, when they are not. dist/signatures.json records which are, and the gateway shows it.
// - macOS: SILO_SIGN_MACOS_IDENTITY, a Developer ID Application identity in this Mac's keychain: codesign with the hardened
//   runtime and a secure timestamp. With SILO_NOTARY_KEY_FILE, SILO_NOTARY_KEY_ID and SILO_NOTARY_ISSUER (an App Store
//   Connect API key), notarised through notarytool and waited for. A bare executable cannot have its ticket stapled:
//   Gatekeeper looks it up online the first time it runs.
// - Windows: SILO_SIGN_WINDOWS_PFX, a code-signing certificate (with SILO_SIGN_WINDOWS_PASSWORD_FILE for its password):
//   Authenticode through osslsigncode, SHA-256, timestamped (SILO_SIGN_TIMESTAMP_URL, DigiCert's unless set).
// - Linux: checked by its SHA-256, which the download page shows for every build.
//
// Usage: node src/scripts/cliBuild.script.ts            every platform
//        node src/scripts/cliBuild.script.ts --here     this machine's only (quicker, for trying it)
//        npm run cli:build

import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLI_PLATFORMS, cliFile, type CliPlatform } from '../contracts/gateway/sideEndpoints.contract.ts';
import { SDK_VERSION } from '../services/gateway/sdkModel.service.ts';
import { writeSdk } from './sdk.script.ts';

const CLI_DIR = path.resolve(import.meta.dirname, '../../../../cli');
export const CLI_DIST = path.join(CLI_DIR, 'dist');

const hostPlatform = (): CliPlatform | undefined => {
  const os = { darwin: 'darwin', linux: 'linux', win32: 'windows' }[process.platform as string];
  const arch = { arm64: 'arm64', x64: 'amd64' }[process.arch as string];
  return CLI_PLATFORMS.find((p) => p.platform === `${os}-${arch}`)?.platform;
};

/** How a build was signed, as dist/signatures.json keeps it (ENG-740). */
export interface CliSignature { signed: boolean; by?: string; notarised?: boolean; why?: string }

type Run = (command: string, args: string[]) => void;
const runCommand: Run = (command, args) => { execFileSync(command, args, { stdio: 'inherit' }); };

/** Signs one build where the environment holds an identity for its platform; says why not where it does not. */
export function signBuild(file: string, platform: CliPlatform, env: NodeJS.ProcessEnv = process.env, run: Run = runCommand): CliSignature {
  if (platform.startsWith('darwin')) {
    const identity = env['SILO_SIGN_MACOS_IDENTITY'];
    if (identity === undefined || identity === '') return { signed: false, why: 'no SILO_SIGN_MACOS_IDENTITY' };
    run('codesign', ['--force', '--options', 'runtime', '--timestamp', '--sign', identity, file]);
    run('codesign', ['--verify', '--strict', file]);
    const [keyFile, keyId, issuer] = [env['SILO_NOTARY_KEY_FILE'], env['SILO_NOTARY_KEY_ID'], env['SILO_NOTARY_ISSUER']];
    if (!keyFile || !keyId || !issuer) return { signed: true, by: identity, notarised: false };
    const zip = `${file}.zip`;
    try {
      run('ditto', ['-c', '-k', '--keepParent', file, zip]);
      run('xcrun', ['notarytool', 'submit', zip, '--key', keyFile, '--key-id', keyId, '--issuer', issuer, '--wait']);
    } finally {
      rmSync(zip, { force: true });
    }
    return { signed: true, by: identity, notarised: true };
  }
  if (platform.startsWith('windows')) {
    const pfx = env['SILO_SIGN_WINDOWS_PFX'];
    if (pfx === undefined || pfx === '') return { signed: false, why: 'no SILO_SIGN_WINDOWS_PFX' };
    const signed = `${file}.signed`;
    run('osslsigncode', ['sign', '-pkcs12', pfx, ...(env['SILO_SIGN_WINDOWS_PASSWORD_FILE'] ? ['-readpass', env['SILO_SIGN_WINDOWS_PASSWORD_FILE']!] : []),
      '-n', 'Silo CLI', '-i', 'https://silohq.io', '-h', 'sha256', '-ts', env['SILO_SIGN_TIMESTAMP_URL'] ?? 'http://timestamp.digicert.com',
      '-in', file, '-out', signed]);
    renameSync(signed, file);
    return { signed: true, by: 'Authenticode' };
  }
  return { signed: false, why: 'checked by its SHA-256' };
}

/** Builds the CLI for the platforms given into a folder (cli/dist), signing each it can; the files built. */
export function buildCli(platforms: readonly CliPlatform[], version = SDK_VERSION, options: { out?: string; env?: NodeJS.ProcessEnv; run?: Run } = {}): string[] {
  const dist = options.out ?? CLI_DIST;
  writeSdk('go', path.join(CLI_DIR, 'sdk'));
  mkdirSync(dist, { recursive: true });
  const built: string[] = [];
  const signatures: Partial<Record<CliPlatform, CliSignature>> = {};
  for (const platform of platforms) {
    const [goos, goarch] = platform.split('-') as [string, string];
    const out = path.join(dist, cliFile(platform));
    execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], {
      cwd: CLI_DIR, stdio: 'inherit',
      env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0', GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' },
    });
    signatures[platform] = signBuild(out, platform, options.env ?? process.env, options.run ?? runCommand);
    const s = signatures[platform]!;
    process.stdout.write(`${cliFile(platform)}: ${s.signed ? `signed (${s.by}${s.notarised ? ', notarised' : ''})` : `not signed (${s.why})`}\n`);
    built.push(out);
  }
  writeFileSync(path.join(dist, 'signatures.json'), `${JSON.stringify(signatures, null, 2)}\n`);
  writeFileSync(path.join(dist, 'version.txt'), `${version}\n`);
  return built;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = hostPlatform();
  if (process.argv.includes('--here') && here === undefined) {
    process.stderr.write(`no CLI build for ${process.platform}-${process.arch}\n`);
    process.exit(2);
  }
  const platforms = process.argv.includes('--here') ? [here!] : CLI_PLATFORMS.map((p) => p.platform);
  const built = buildCli(platforms);
  process.stdout.write(`built ${built.map((b) => path.relative(process.cwd(), b)).join(', ')}\n`);
}
