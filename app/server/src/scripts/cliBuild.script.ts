// Builds Silo's CLI (Developer Mode, DM8, ENG-729): the Go SDK generated from this route table into cli/sdk, then the
// CLI for each platform into cli/dist as silo-<os>-<arch> (.exe on Windows), with version.txt. The gateway serves the
// folder named by GATEWAY_CLI_ROOT at /api/v1/cli, which npm run try sets to cli/dist when it exists. Needs Go 1.23 or
// later; it fetches nothing, so it builds air-gapped.
//
// Usage: node src/scripts/cliBuild.script.ts            every platform
//        node src/scripts/cliBuild.script.ts --here     this machine's only (quicker, for trying it)
//        npm run cli:build

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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

/** Builds the CLI for the platforms given into cli/dist; the files built. */
export function buildCli(platforms: readonly CliPlatform[], version = SDK_VERSION): string[] {
  writeSdk('go', path.join(CLI_DIR, 'sdk'));
  mkdirSync(CLI_DIST, { recursive: true });
  const built: string[] = [];
  for (const platform of platforms) {
    const [goos, goarch] = platform.split('-') as [string, string];
    const out = path.join(CLI_DIST, cliFile(platform));
    execFileSync('go', ['build', '-trimpath', '-ldflags', `-s -w -X main.version=${version}`, '-o', out, '.'], {
      cwd: CLI_DIR, stdio: 'inherit',
      env: { ...process.env, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0', GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' },
    });
    built.push(out);
  }
  writeFileSync(path.join(CLI_DIST, 'version.txt'), `${version}\n`);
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
