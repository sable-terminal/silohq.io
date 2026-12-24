// Developer Mode, DM8 (ENG-729; docs/siloDeveloperMode.doc.md 2.10): Silo's CLI, built from cli/ on the Go SDK this
// Silo generates, and run against a test cell as a person would run it.
// - Signing in: on the device page (the test plays the person), and in a browser with PKCE (the test follows the
//   redirect to the CLI's loopback).
// - whoami and orgs; any operation by name; the commands for what people do most, as tables and as JSON.
// - Exit codes by outcome; CI mode with a developer credential.
// - A sign-in renewed and the new refresh token kept; signing out.
// cli/cli_test.go checks the rest against a stand-in Silo (fields, paging, the specification's ETag, Data Silo's
// statements).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDeveloperCredential } from '../../src/contracts/auth/developerCredential.contract.ts';
import { decideDeviceAuthorisation, decideOAuthAuthorisation, readOAuthAuthorisation, type AuthorisationRequest } from '../../src/contracts/auth/developerOAuth.contract.ts';
import { PUBLIC_ROUTES } from '../../src/contracts/gateway/routeTable.contract.ts';
import { SIDE_ENDPOINTS } from '../../src/contracts/gateway/sideEndpoints.contract.ts';
import { grantRole } from '../../src/contracts/policy/admin.contract.ts';
import { grantConnection } from '../../src/contracts/policy/governance.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createWorkspaceService } from '../../src/routes/workspace/index.route.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { openApiDocument } from '../../src/services/gateway/openApi.service.ts';
import { sdkFiles, sdkModel } from '../../src/services/gateway/sdks.service.ts';
import type { Signed } from './connect.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../cli');
const UNKNOWN_WEBHOOK = '00000000-0000-7000-8000-000000000000';

let r: RecognitionCell;
let base = '';
let developer: Signed;
let dir = '';
let binary = '';
let person = '';
let credential: { id: string; secret: string };

const haveGo = spawnSync('go', ['version'], { stdio: 'ignore' }).status === 0;

interface Ran { code: number | null; out: string; err: string }

/**
 * The CLI run to its end, never synchronously (the cell answering it runs in this process). onErr sees each line it
 * writes to stderr as it comes, to play the person on what it asks for.
 */
function silo(args: string[], options: { config?: string; env?: Record<string, string>; onErr?: (line: string) => void } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(binary, args, {
      // Sign-ins in the file, never a person's own keychain (ENG-739).
      env: { PATH: process.env['PATH'] ?? '', HOME: dir, SILO_CONFIG_DIR: options.config ?? person, SILO_KEYCHAIN: 'off', ...options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let partial = '';
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
    child.stderr.on('data', (c: Buffer) => {
      err += c.toString('utf8');
      partial += c.toString('utf8');
      for (let at = partial.indexOf('\n'); at >= 0; at = partial.indexOf('\n')) {
        options.onErr?.(partial.slice(0, at));
        partial = partial.slice(at + 1);
      }
    });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/** A command run as a child to its end, its failure thrown. */
function build(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${command} ${args.join(' ')}: ${err}`))));
  });
}

/** The consent page for an authorisation URL, the person allowing it, and the redirect back. */
async function consent(url: string): Promise<string> {
  const q = new URL(url).searchParams;
  const request: AuthorisationRequest = {
    clientId: q.get('client_id')!, redirectUri: q.get('redirect_uri')!, responseType: q.get('response_type')!, state: q.get('state')!,
    codeChallenge: q.get('code_challenge')!, codeChallengeMethod: q.get('code_challenge_method')!, ...(q.get('scope') !== null ? { scope: q.get('scope')! } : {}),
  };
  await r.gateway.call(readOAuthAuthorisation, { query: request }, r.cell.as(developer));
  return (await r.gateway.call(decideOAuthAuthorisation, { body: { request, allow: true } }, r.cell.as(developer))).redirectUrl;
}

const json = (ran: Ran): any => JSON.parse(ran.out);

before(async () => {
  if (!haveGo) return;
  dir = mkdtempSync(path.join(os.tmpdir(), 'silo-cli-'));
  person = path.join(dir, 'person');
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: compileService, name: 'compile' },
    // workspace answers jobs.
    { definition: createWorkspaceService(), name: 'workspace' },
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  // A Super admin with the Developer role, as the SDKs' test has.
  developer = await r.cell.member('cli.dev@acme.example', 'Super admin');
  await r.gateway.call(grantRole, { body: { membershipId: developer.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! } }, r.cell.as(developer));
  // Connections are default-deny (57.3): the person may read the cell's two, so the model and its answers show.
  for (const connectionId of [r.crm, r.erp]) {
    await r.gateway.call(grantConnection, { body: { connectionId, grantee: { kind: 'membership', id: developer.membershipId }, access: 'read' } as never }, r.cell.as(r.root));
  }
  const made = await r.gateway.call(createDeveloperCredential, {
    body: { acceptTerms: true, name: 'CI', scopes: ['actions:read', 'model:read', 'query:read', 'connections:read', 'admin:read', 'workspace:read'] as never, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  }, r.cell.as(developer));
  credential = { id: made.credential.id, secret: made.secret };

  // The CLI as `npm run cli:build` makes it: its source, and the Go SDK this Silo generates beside it.
  const source = path.join(dir, 'cli');
  mkdirSync(source, { recursive: true });
  for (const name of readdirSync(CLI).filter((n) => n.endsWith('.go') || n === 'go.mod')) cpSync(path.join(CLI, name), path.join(source, name));
  for (const f of sdkFiles(sdkModel(openApiDocument(PUBLIC_ROUTES, base, SIDE_ENDPOINTS)), 'go')) {
    mkdirSync(path.dirname(path.join(source, 'sdk', f.path)), { recursive: true });
    writeFileSync(path.join(source, 'sdk', f.path), f.body);
  }
  binary = path.join(dir, 'silo');
  await build('go', ['build', '-o', binary, '.'], source);
});

after(async () => {
  await r?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true });
});

describe('Developer Mode: the CLI (ENG-729)', { skip: !haveGo && 'no Go here' }, () => {
  test('nobody signed in: told how to sign in, exit 3', async () => {
    const ran = await silo(['whoami']);
    assert.equal(ran.code, 3, ran.err);
    assert.match(ran.err, /silo login/);
  });

  test('signing in on the device page: the code shown, the person allows it, the sign-in kept for the organisation', async () => {
    const ran = await silo(['login', base, '--device'], {
      onErr: (line) => {
        const code = /^\s+([BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4})\s*$/.exec(line)?.[1];
        if (code !== undefined) void r.gateway.call(decideDeviceAuthorisation, { body: { userCode: code, allow: true } }, r.cell.as(developer));
      },
    });
    assert.equal(ran.code, 0, ran.err);
    assert.match(ran.out, /^Signed in to Acme/m);
    const kept = JSON.parse(readFileSync(path.join(person, 'cli.json'), 'utf8')) as { current: string; profiles: Record<string, { refreshToken: string; organisationId: string }> };
    assert.equal(kept.profiles[kept.current]!.organisationId, r.cell.org);
    assert.match(kept.profiles[kept.current]!.refreshToken, /^silo_ort_/);
  });

  test('whoami and orgs say who and where', async () => {
    const who = json(await silo(['whoami', '-o', 'json']));
    assert.deepEqual([who.organisationId, who.membershipId, who.kind], [r.cell.org, developer.membershipId, 'oauth_grant']);
    // Where the sign-in is kept (ENG-739): the file here, as no keychain is used in the tests.
    assert.match(who.keptIn, /cli\.json \(readable by you alone\)$/);
    const orgs = await silo(['orgs']);
    assert.match(orgs.out, /\*\s+Acme/);
  });

  test('any operation by name, and the commands for what people do most', async () => {
    const events = json(await silo(['api', 'listWebhookEvents', '-o', 'json']));
    assert.ok(events.events.length >= 7);
    const table = await silo(['webhooks', 'events']);
    assert.equal(table.code, 0, table.err);
    assert.match(table.out, /^NAME\s+VERSION\s+LABEL/m);
    assert.match(table.out, /action\.executed\s+1\s+An Action ran/);
    const types = await silo(['model', 'types']);
    assert.match(types.out, /supplier/);
    const plan = path.join(dir, 'plan.json');
    writeFileSync(plan, JSON.stringify({ nodes: [{ objectType: 'supplier' }], aggregate: { measures: [{ fn: 'count', node: 0, as: 'n' }] } }));
    const counted = json(await silo(['query', plan, '-o', 'json']));
    assert.equal(counted.outcome, 'answer', JSON.stringify(counted).slice(0, 400));
    assert.equal(Number(counted.result.page.groups[0].measures.n), 12);
    const shown = await silo(['query', plan]);
    assert.match(shown.out, /^MEASURES N/m, shown.out);
    assert.match(shown.out, /^12\b/m);
    for (const command of [['connections'], ['jobs'], ['credentials'], ['webhooks']]) {
      const ran = await silo(command);
      assert.equal(ran.code, 0, `${command.join(' ')}: ${ran.err}`);
    }
  });

  test('exit codes say what happened', async () => {
    const missing = await silo(['webhooks', 'show', UNKNOWN_WEBHOOK]);
    assert.equal(missing.code, 5, missing.err);
    assert.match(missing.err, /webhook\.not_found/);
    assert.match(missing.err, /reference: [0-9a-f-]{36}/);
    assert.equal((await silo(['api', 'noSuchThing'])).code, 2);
    assert.equal((await silo(['webhooks', 'show'])).code, 2);
  });

  test('CI: a developer credential from the environment, nothing kept', async () => {
    const ci = path.join(dir, 'ci');
    const env = { SILO_URL: base, SILO_CLIENT_ID: credential.id, SILO_CLIENT_SECRET: credential.secret, CI: 'true' };
    const who = await silo(['whoami', '-o', 'json'], { config: ci, env });
    assert.equal(who.code, 0, who.err);
    assert.equal(json(who).kind, 'developer_credential');
    assert.equal(json(who).keptIn, undefined, 'CI\'s credentials are the environment\'s, kept nowhere');
    assert.equal((await silo(['credentials', 'list'], { config: ci, env })).code, 0);
    // A route its scopes leave out: exit 4, and how to get it.
    const refused = await silo(['api', 'openOntologyBranch', '-f', 'name=ci'], { config: ci, env });
    assert.equal(refused.code, 4, refused.err);
    assert.match(refused.err, /developer\.scope_missing/);
  });

  test('a sign-in renewed is kept at once: its new refresh token replaces the old', async () => {
    const file = path.join(person, 'cli.json');
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    const before = kept.profiles[kept.current].refreshToken;
    kept.profiles[kept.current].accessToken = '';
    kept.profiles[kept.current].expiresAt = '2000-01-01T00:00:00Z';
    writeFileSync(file, JSON.stringify(kept));
    assert.equal((await silo(['whoami'])).code, 0);
    const now = JSON.parse(readFileSync(file, 'utf8'));
    assert.notEqual(now.profiles[now.current].refreshToken, before);
    assert.equal((await silo(['whoami'])).code, 0, 'and it works the next time');
  });

  test('signing in in a browser with PKCE, then signing out', async () => {
    const browser = path.join(dir, 'browser');
    const followed: Promise<void>[] = [];
    const ran = await silo(['login', base, '--no-browser'], {
      config: browser,
      onErr: (line) => {
        const url = /^\s+(http\S+\/oauth\/authorize\/\S+)\s*$/.exec(line)?.[1];
        if (url !== undefined) followed.push(consent(url).then(async (redirect) => { await (await fetch(redirect)).text(); }));
      },
    });
    await Promise.all(followed);
    assert.equal(ran.code, 0, ran.err);
    assert.match(ran.out, /^Signed in to Acme/m);
    const out = await silo(['logout'], { config: browser });
    assert.match(out.out, /Signed out of Acme/);
    assert.equal((await silo(['whoami'], { config: browser })).code, 3);
  });
});
