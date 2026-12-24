// Developer Mode, DM10 (ENG-731; docs/siloDeveloperMode.doc.md 2.11): what the guides in docs/developer say is what
// Silo does. Every block a guide marks runnable is run against a test cell as a person would run it, in the guides'
// order and one folder, as the person a developer credential belongs to:
// - sh blocks with sh -e, with curl, Silo's CLI (built from cli/ on the Go SDK this Silo generates) and the
//   credential's id and secret in the environment;
// - TypeScript blocks as example.ts beside the TypeScript SDK the SDK guide downloads (or alone, if they import no
//   SDK), with Node; Python blocks as example.py beside the Python SDK, with python3.
// Each must succeed and show what the guide says it shows. tests/architecture/developerDocs.test.ts checks the guides
// Silo shows are the current ones.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDeveloperCredential } from '../../src/contracts/auth/developerCredential.contract.ts';
import { PUBLIC_ROUTES } from '../../src/contracts/gateway/routeTable.contract.ts';
import { SIDE_ENDPOINTS } from '../../src/contracts/gateway/sideEndpoints.contract.ts';
import { grantRole } from '../../src/contracts/policy/admin.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { guides, type Guide } from '../../src/scripts/developerDocs.script.ts';
import { openApiDocument } from '../../src/services/gateway/openApi.service.ts';
import { sdkFiles, sdkModel } from '../../src/services/gateway/sdks.service.ts';
import type { Signed } from './connect.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../cli');
const EMAIL = 'docs.dev@acme.example';

const have = (command: string, args: string[]) => spawnSync(command, args, { stdio: 'ignore' }).status === 0;
const missing = !have('go', ['version']) ? 'no Go here to build the CLI' : !have('python3', ['--version']) ? 'no python3 here' : false;

let r: RecognitionCell;
let base = '';
let dir = '';
let work = '';
let env: Record<string, string> = {};
let developer: Signed;

interface Ran { code: number | null; out: string; err: string }

/** A program run to its end, never synchronously (the cell answering it runs in this process). */
function run(command: string, args: string[], cwd: string, extraEnv: Record<string, string> = env): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env: extraEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
    child.stderr.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/** One runnable block, as a person following the guide would run it. */
async function runBlock(block: Guide['runnable'][number]): Promise<Ran> {
  switch (block.language) {
    case 'sh': return run('sh', ['-e', '-c', block.code], work);
    case 'ts': {
      const at = block.code.includes("from './silo.ts'") ? path.join(work, 'silo-sdk-typescript-1.0.0') : work;
      writeFileSync(path.join(at, 'example.ts'), block.code);
      return run(process.execPath, ['example.ts'], at);
    }
    case 'python': {
      const at = path.join(work, 'silo-sdk-python-1.0.0');
      writeFileSync(path.join(at, 'example.py'), block.code);
      return run('python3', ['-s', '-u', 'example.py'], at);
    }
  }
}

const lines = (out: string) => out.trim().split('\n');
const sawWebhookCatalogue = (out: string) => assert.match(out, /action\.executed/);
const sawNotFound = (out: string) => {
  assert.match(out, /requests so far: \d+/);
  assert.match(out, /not found; reference [0-9a-f-]{36}/);
};

/** What each guide's runnable blocks show, in order. */
const EXPECT: Record<string, ((out: string) => void)[]> = {
  gettingStarted: [(out) => {
    assert.ok(out.includes(`"email":"${EMAIL}"`), 'who the token is');
    assert.match(out, /"kind":"developer_credential"/);
    sawWebhookCatalogue(out);
  }],
  authentication: [
    (out) => {
      const answer = JSON.parse(out) as Record<string, unknown>;
      assert.equal(answer['token_type'], 'Bearer');
      assert.equal(answer['scope'], 'actions:read');
      assert.equal(answer['expires_in'], 900);
    },
    (out) => assert.equal(lines(out).at(-1), '401', 'a revoked token is refused'),
  ],
  api: [(out) => {
    const [first, second] = lines(out).map((l) => JSON.parse(l) as { id: string; name: string });
    assert.equal(first!.name, 'From the guide');
    assert.equal(second!.id, first!.id, 'one key, one branch');
  }],
  sdks: [
    (out) => { assert.match(out, /silo\.ts/); assert.match(out, /silo/); },
    (out) => { sawWebhookCatalogue(out); sawNotFound(out); },
    (out) => { sawWebhookCatalogue(out); sawNotFound(out); },
  ],
  cli: [
    (out) => { assert.ok(out.includes(EMAIL)); sawWebhookCatalogue(out); },
    (out) => { assert.match(out, /getWebhook/); assert.match(out, /listWebhookEvents/); sawWebhookCatalogue(out); },
    (out) => assert.equal(lines(out).at(-1), 'exit 5', 'not found exits 5'),
  ],
  errors: [
    (out) => {
      assert.match(out, /^HTTP\/1\.1 404/m);
      assert.match(out, /^x-correlation-id: [0-9a-f-]{36}/im);
      assert.match(out, /"code":"webhook\.not_found"/);
    },
    (out) => assert.match(out, /^\{"categories":\{"validation":400/),
  ],
  rateLimits: [(out) => {
    for (const field of ['ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset', 'ratelimit-policy']) assert.match(out, new RegExp(`^${field}: `, 'im'), field);
  }],
  examples: [(out) => assert.equal(out.trim(), 'true false', 'a delivery checked, the same altered refused')],
};

before(async () => {
  if (missing !== false) return;
  dir = mkdtempSync(path.join(os.tmpdir(), 'silo-docs-'));
  work = path.join(dir, 'work');
  mkdirSync(work);
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: compileService, name: 'compile' },
    { definition: createWorkspaceService(), name: 'workspace' },
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  // A Super admin with the Developer role, the person following the guides.
  developer = await r.cell.member(EMAIL, 'Super admin');
  await r.gateway.call(grantRole, { body: { membershipId: developer.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! } }, r.cell.as(developer));
  const made = await r.gateway.call(createDeveloperCredential, {
    body: { acceptTerms: true, name: 'Following the guides', scopes: ['actions:read', 'model:read', 'model:write', 'admin:read', 'workspace:read'] as never,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  }, r.cell.as(developer));

  // Silo's CLI as `npm run cli:build` makes it, on the PATH.
  const source = path.join(dir, 'cli');
  mkdirSync(source, { recursive: true });
  for (const name of readdirSync(CLI).filter((n) => n.endsWith('.go') || n === 'go.mod')) cpSync(path.join(CLI, name), path.join(source, name));
  for (const f of sdkFiles(sdkModel(openApiDocument(PUBLIC_ROUTES, base, SIDE_ENDPOINTS)), 'go')) {
    mkdirSync(path.dirname(path.join(source, 'sdk', f.path)), { recursive: true });
    writeFileSync(path.join(source, 'sdk', f.path), f.body);
  }
  mkdirSync(path.join(dir, 'bin'));
  const built = await run('go', ['build', '-o', path.join(dir, 'bin', 'silo'), '.'], source,
    { ...process.env as Record<string, string>, GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' });
  assert.equal(built.code, 0, built.err);

  env = {
    PATH: `${path.join(dir, 'bin')}:${process.env['PATH'] ?? ''}`, HOME: dir, SILO_CONFIG_DIR: path.join(dir, 'config'), SILO_KEYCHAIN: 'off',
    SILO_URL: base, SILO_CLIENT_ID: made.credential.id, SILO_CLIENT_SECRET: made.secret,
  };
});

after(async () => {
  await r?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true });
});

// One test per guide, in the guides' order: the SDK guide's downloads are what its examples run beside.
for (const guide of guides().filter((g) => g.runnable.length > 0)) {
  test(`${guide.title}: every runnable block runs as the guide says (ENG-731)`, { skip: missing }, async () => {
    const expect = EXPECT[guide.id];
    assert.equal(expect?.length, guide.runnable.length, `say what each of ${guide.id}'s ${guide.runnable.length} runnable blocks shows in EXPECT`);
    for (const [i, block] of guide.runnable.entries()) {
      const ran = await runBlock(block);
      const where = `${guide.id}, runnable block ${i + 1} (${block.language})`;
      assert.equal(ran.code, 0, `${where} failed:\n${ran.out}\n${ran.err}`);
      try {
        expect![i]!(ran.out);
      } catch (error) {
        throw new Error(`${where} did not show what the guide says:\n${ran.out}\n${ran.err}\n${(error as Error).message}`);
      }
    }
  });
}
