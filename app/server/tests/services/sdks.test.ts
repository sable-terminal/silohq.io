// Developer Mode, DM7 (ENG-728; docs/siloDeveloperMode.doc.md 2.9): the SDKs, each downloaded from a cell's gateway,
// built with its own toolchain and run through one scenario against the cell, as a developer's code would: sign in
// with a developer credential; read; a keyed write sent twice under one key; a refusal by its code; paging; a request
// refused for load and sent again after Retry-After under the same Idempotency-Key (against a stand-in Silo); a
// person's refresh token used and replaced; device sign-in; and sign-in in a browser with PKCE, the test playing the
// person on the consent page. TypeScript (strict tsc, then Node; its JavaScript too), Python 3.9, Go 1.23 (vet, then
// run) and Rust (built from the download with its default features, reqwest's blocking client included, in the Rust SDK
// image, and run natively there against the cell: D-39, ENG-737).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createDeveloperCredential } from '../../src/contracts/auth/developerCredential.contract.ts';
import { createOAuthApplication, decideDeviceAuthorisation, decideOAuthAuthorisation, readOAuthAuthorisation, type AuthorisationRequest } from '../../src/contracts/auth/developerOAuth.contract.ts';
import { PUBLIC_ROUTES } from '../../src/contracts/gateway/routeTable.contract.ts';
import { SIDE_ENDPOINTS } from '../../src/contracts/gateway/sideEndpoints.contract.ts';
import { grantRole } from '../../src/contracts/policy/admin.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import { openApiDocument, published } from '../../src/services/gateway/openApi.service.ts';
import { sdkModel } from '../../src/services/gateway/sdkModel.service.ts';
import { readTar } from '../../src/utils/tar.util.ts';
import type { Signed } from './connect.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REDIRECT = 'http://127.0.0.1/callback';
const UNKNOWN_WEBHOOK = '00000000-0000-7000-8000-000000000000';
/** The Rust SDK's test image (images/sdk/rust.Dockerfile, npm run sdk:images): Rust with the SDK's crates, built once. */
const SDK_RUST = 'silo-sdk-rust:dev';

let r: RecognitionCell;
let base = '';
let developer: Signed;
let dir = '';
let credential: { id: string; secret: string };
let application: { id: string; secret: string };
let fake: Server;
let fakeUrl = '';
const fakeSeen: { key: string | undefined; at: number }[] = [];

const have = (command: string, args: string[]): boolean => spawnSync(command, args, { stdio: 'ignore' }).status === 0;

/**
 * A command run to its end, its output given back; never synchronously, since the cell answering the SDKs runs in this
 * process and would wait for it.
 */
function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill(), options.timeoutMs ?? 600_000);
    child.stdout.on('data', (c: Buffer) => { out += c.toString('utf8'); });
    child.stderr.on('data', (c: Buffer) => { err += c.toString('utf8'); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${command} ${args.slice(0, 3).join(' ')} failed (${code}):\n${(err || out).slice(-4000)}`));
    });
  });
}

/** The consent page as the person sees it for an authorisation URL, their allowing it, and the redirect back. */
async function consent(url: string): Promise<string> {
  const q = new URL(url).searchParams;
  const request: AuthorisationRequest = {
    clientId: q.get('client_id')!, redirectUri: q.get('redirect_uri')!, responseType: q.get('response_type')!, state: q.get('state')!,
    codeChallenge: q.get('code_challenge')!, codeChallengeMethod: q.get('code_challenge_method')!, ...(q.get('scope') !== null ? { scope: q.get('scope')! } : {}),
  };
  const asked = await r.gateway.call(readOAuthAuthorisation, { query: request }, r.cell.as(developer));
  assert.equal(asked.outcome, 'ask', JSON.stringify(asked));
  return (await r.gateway.call(decideOAuthAuthorisation, { body: { request, allow: true } }, r.cell.as(developer))).redirectUrl;
}

/** A person's refresh token for the application, from a sign-in the test makes itself. */
async function refreshToken(): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code', client_id: application.id, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', state: 'harness', scope: 'actions:read',
  });
  const code = new URL(await consent(`${base}/oauth/authorize/?${query.toString()}`)).searchParams.get('code')!;
  const res = await fetch(`${base}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${application.id}:${application.secret}`).toString('base64')}` },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier }).toString(),
  });
  const body = await res.json() as { refresh_token: string };
  assert.equal(res.status, 200, JSON.stringify(body));
  return body.refresh_token;
}

/** An SDK from the gateway, unpacked into its own folder: the folder its files are in. */
async function download(language: string): Promise<string> {
  const res = await fetch(`${base}/api/v1/sdks/${language}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/gzip');
  const files = readTar(gunzipSync(Buffer.from(await res.arrayBuffer())));
  const into = path.join(dir, language);
  for (const f of files) {
    mkdirSync(path.dirname(path.join(into, f.path)), { recursive: true });
    writeFileSync(path.join(into, f.path), f.body);
  }
  return path.join(into, files[0]!.path.split('/')[0]!);
}

async function scenarioEnv(language: string): Promise<Record<string, string>> {
  fakeSeen.length = 0;
  return {
    ...process.env as Record<string, string>, SILO_URL: base, SILO_CLIENT_ID: credential.id, SILO_CLIENT_SECRET: credential.secret,
    SILO_APP_ID: application.id, SILO_APP_SECRET: application.secret, SILO_REFRESH: await refreshToken(), SILO_FAKE_URL: fakeUrl,
    SILO_NAME: `sdk ${language}`, SILO_UNKNOWN_WEBHOOK: UNKNOWN_WEBHOOK,
  };
}

/**
 * Runs a scenario, answering what it needs: NEED device <code> (the person allows it on Silo's device page), NEED
 * browser <url> (the person allows it; the browser follows the redirect to the scenario's loopback), NEED authorise
 * <url> (the person allows it; the redirect is handed to the scenario on stdin). Returns each STEP line by its name.
 */
async function runScenario(command: string, args: string[], cwd: string, env: Record<string, string>,
  options: { followRedirect?: (url: string) => Promise<unknown> } = {}): Promise<Map<string, string>> {
  // The person's browser following Silo's redirect to the scenario's loopback: here, or where the scenario runs (a container).
  const follow = options.followRedirect ?? (async (url: string) => (await fetch(url)).text());
  const child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const steps = new Map<string, string>();
  let lastStep = Date.now();
  let out = '';
  let err = '';
  const pending: Promise<void>[] = [];
  child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
  child.stdout.on('data', (chunk: Buffer) => {
    out += chunk.toString('utf8');
    for (let at = out.indexOf('\n'); at >= 0; at = out.indexOf('\n')) {
      const line = out.slice(0, at).trim();
      out = out.slice(at + 1);
      const [kind, name, ...rest] = line.split(' ');
      if (kind === 'STEP') {
        steps.set(name!, rest.join(' '));
        lastStep = Date.now();
      }
      if (kind === 'NEED' && name === 'device') {
        pending.push(r.gateway.call(decideDeviceAuthorisation, { body: { userCode: rest[0]!, allow: true } }, r.cell.as(developer)).then(() => undefined));
      }
      if (kind === 'NEED' && name === 'browser') pending.push(consent(rest[0]!).then(async (redirect) => { await follow(redirect); }));
      if (kind === 'NEED' && name === 'authorise') pending.push(consent(rest[0]!).then((redirect) => { child.stdin.write(`${redirect}\n`); }));
    }
  });
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  await Promise.all(pending);
  assert.equal(code, 0, `the scenario failed:\n${err.slice(-4000)}`);
  assert.ok(Date.now() - lastStep < 15_000, `the program ended ${Date.now() - lastStep} ms after its last step: something the SDK left running held it open`);
  return steps;
}

/** What every scenario must have done. */
function checkSteps(steps: Map<string, string>): void {
  assert.ok(Number(steps.get('read')) >= 7, `read: ${steps.get('read')}`);
  assert.match(steps.get('keyed') ?? '', /^[0-9a-f-]{36}$/);
  assert.equal(steps.get('error'), 'webhook.not_found 404');
  assert.ok(Number(steps.get('pages')) >= 2, `pages: ${steps.get('pages')}`);
  assert.equal(steps.get('retry'), 'fake-branch');
  assert.equal(fakeSeen.length, 2, 'refused once for load, then sent again');
  assert.ok(fakeSeen[0]!.key !== undefined && fakeSeen[0]!.key === fakeSeen[1]!.key, 'the same Idempotency-Key both times');
  assert.ok(fakeSeen[1]!.at - fakeSeen[0]!.at >= 900, `after Retry-After: ${fakeSeen[1]!.at - fakeSeen[0]!.at} ms`);
  assert.equal(steps.get('refresh'), 'rotated');
  assert.ok(Number(steps.get('device')) >= 7, `device: ${steps.get('device')}`);
  assert.ok(Number(steps.get('browser')) >= 7, `browser: ${steps.get('browser')}`);
}

before(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'silo-sdks-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    { definition: compileService, name: 'compile' },
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  // A Super admin, as the cell's own editor is: opening a branch of the model needs ontology.branch.
  developer = await r.cell.member('sdk.dev@acme.example', 'Super admin');
  await r.gateway.call(grantRole, { body: { membershipId: developer.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! } }, r.cell.as(developer));
  const made = await r.gateway.call(createDeveloperCredential, {
    body: { acceptTerms: true, name: 'SDK scenario', scopes: ['actions:read', 'model:read', 'model:write', 'admin:read'] as never, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString() },
  }, r.cell.as(developer));
  credential = { id: made.credential.id, secret: made.secret };
  const app = await r.gateway.call(createOAuthApplication, {
    body: { acceptTerms: true, name: 'SDK scenario', kind: 'confidential', redirectUris: [REDIRECT], scopes: ['actions:read'] as never },
  }, r.cell.as(developer));
  application = { id: app.application.id, secret: app.secret! };

  // History for the scenarios to page through: a few requests with the credential, kept (the history is written after
  // each answer) before any SDK reads it.
  const issued = await fetch(`${base}/api/v1/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${credential.id}:${credential.secret}`).toString('base64')}` },
    body: 'grant_type=client_credentials',
  });
  const bearer = { authorization: `Bearer ${((await issued.json()) as { access_token: string }).access_token}` };
  for (let i = 0; i < 3; i += 1) await (await fetch(`${base}/api/v1/webhook-events`, { headers: bearer })).text();
  for (const end = Date.now() + 20_000; ;) {
    const kept = await (await fetch(`${base}/api/v1/developer/request-history?limit=5`, { headers: bearer })).json() as { requests: unknown[] };
    if (kept.requests.length >= 3) break;
    assert.ok(Date.now() < end, 'the request history was kept');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  // A stand-in Silo: the first open of a branch is refused for load, the second answered.
  fake = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      fakeSeen.push({ key: req.headers['idempotency-key'] as string | undefined, at: Date.now() });
      if (fakeSeen.length === 1) {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
        res.end(JSON.stringify({ error: { category: 'rate_limited', code: 'gateway.rate_limited.edge_session', message: 'too many', retryable: true, retryAfterSeconds: 1 } }));
        return;
      }
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        id: 'fake-branch', name: 'retried', kind: 'working', status: 'open', baseVersionId: null, headVersionId: null, ownerMembershipId: null,
        behindMain: false, createdAt: new Date().toISOString(), closedAt: null,
      }));
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
});

after(async () => {
  fake?.close();
  await r?.close();
  if (dir !== '') rmSync(dir, { recursive: true, force: true });
});

describe('Developer Mode: SDKs (ENG-728)', () => {
  test('one model of the API: every published route an operation, paging found, the same each time', () => {
    const document = openApiDocument(PUBLIC_ROUTES, 'https://silo.example', SIDE_ENDPOINTS);
    const model = sdkModel(document);
    const names = new Set(model.operations.map((o) => o.name));
    for (const route of PUBLIC_ROUTES.filter(published)) assert.ok(names.has(route.name), route.name);
    assert.ok(names.has('openApiDocument') && names.has('errorCodes') && !names.has('oauthToken') && !names.has('downloadSdk'));
    assert.deepEqual(model.operations.find((o) => o.name === 'listWebhookEventDeliveries')!.paging, { next: 'next', into: 'query' });
    assert.deepEqual(model.operations.find((o) => o.name === 'listAuditEvents')!.paging, { next: 'nextCursor', into: 'cursor' });
    assert.equal(model.operations.find((o) => o.name === 'openOntologyBranch')!.keyed, true);
    assert.equal(model.origin, 'https://silo.example');
    assert.deepEqual(sdkModel(document), model, 'generated the same way each time');
    const typeNames = model.types.map((t) => t.name);
    assert.equal(new Set(typeNames).size, typeNames.length, 'every type named once');
  });

  test('the cell serves each SDK, made from its own API document at its own address', async () => {
    for (const language of ['typescript', 'python', 'go', 'rust']) {
      const res = await fetch(`${base}/api/v1/sdks/${language}`);
      assert.equal(res.status, 200, language);
      assert.match(res.headers.get('content-disposition') ?? '', new RegExp(`filename="silo-sdk-${language}-1\\.0\\.0\\.tar\\.gz"`));
      const etag = res.headers.get('etag')!;
      const files = readTar(gunzipSync(Buffer.from(await res.arrayBuffer()))).map((f) => f.path);
      assert.ok(files.every((f) => f.startsWith(`silo-sdk-${language}-1.0.0/`)), language);
      assert.equal((await fetch(`${base}/api/v1/sdks/${language}`, { headers: { 'if-none-match': etag } })).status, 304);
      const expected = { typescript: 'silo.ts', python: 'silo/client.py', go: 'silo.go', rust: 'src/client.rs' }[language]!;
      assert.ok(files.includes(`silo-sdk-${language}-1.0.0/${expected}`), `${language}: ${files.join(', ')}`);
    }
    assert.equal((await fetch(`${base}/api/v1/sdks/cobol`)).status, 404);
    const listed = await (await fetch(`${base}/api/v1/openapi.json`)).json() as { paths: Record<string, { get?: { operationId: string } }> };
    assert.equal(listed.paths['/api/v1/sdks/{language}']?.get?.operationId, 'downloadSdk');
    const tsAt = await download('typescript');
    const ts = readFileSync(path.join(tsAt, 'silo.ts'), 'utf8');
    assert.match(ts, new RegExp(`export const SILO_URL: string = "${base.replace(/[.]/g, '\\.')}";`), 'its default address is the cell it came from');
    assert.equal((JSON.parse(readFileSync(path.join(tsAt, 'package.json'), 'utf8')) as { name: string }).name, '@silohq/sdk', 'D-41');
    // Each says what it is for (D-41), and the Rust one where its blocking calls cannot go (D-40).
    for (const [language, readme] of [['typescript', 'README.md'], ['python', 'README.md'], ['go', 'README.md'], ['rust', 'README.md']] as const) {
      assert.match(readFileSync(path.join(await download(language), readme), 'utf8'), /For your organisation's own use\. .* do not grant permission to build\s+products or services for others on Silo/s, language);
    }
    assert.match(readFileSync(path.join(await download('rust'), 'README.md'), 'utf8'), /reqwest's blocking client panics: there, run the call in `tokio::task::spawn_blocking`/);
  });

  test('TypeScript: strict tsc, then the scenario in Node; its JavaScript runs as it is', async () => {
    const at = await download('typescript');
    writeFileSync(path.join(at, 'scenario.ts'), TYPESCRIPT_SCENARIO);
    writeFileSync(path.join(at, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2022', lib: ['ES2022', 'DOM'], module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, allowImportingTsExtensions: true,
        erasableSyntaxOnly: true, verbatimModuleSyntax: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, skipLibCheck: true,
        typeRoots: [path.join(SERVER, 'node_modules/@types')], types: ['node'],
      },
      files: ['silo.ts', 'scenario.ts'],
    }));
    await run(process.execPath, [path.join(SERVER, 'node_modules/typescript/bin/tsc'), '-p', at], { cwd: at });
    checkSteps(await runScenario(process.execPath, ['scenario.ts'], at, await scenarioEnv('typescript')));
    const js = (await run(process.execPath, ['--input-type=module', '-e',
      `const { Silo } = await import(${JSON.stringify(path.join(at, 'silo.js'))}); const s = new Silo({ url: process.env.SILO_URL, credentials: { clientId: process.env.SILO_CLIENT_ID, clientSecret: process.env.SILO_CLIENT_SECRET } }); console.log((await s.listWebhookEvents()).events.length);`],
    { env: { ...process.env, SILO_URL: base, SILO_CLIENT_ID: credential.id, SILO_CLIENT_SECRET: credential.secret } })).trim();
    assert.ok(Number(js) >= 7, js);
  });

  test('Python: compiles under the oldest Python it supports here, then the scenario', { skip: !have('python3', ['--version']) && 'no python3 here' }, async () => {
    const at = await download('python');
    await run('python3', ['-I', '-m', 'compileall', '-q', path.join(at, 'silo')]);
    writeFileSync(path.join(at, 'scenario.py'), PYTHON_SCENARIO);
    checkSteps(await runScenario('python3', ['-I', '-u', 'scenario.py', at], at, await scenarioEnv('python')));
  });

  test('Go: vet, then the scenario', { skip: !have('go', ['version']) && 'no Go here' }, async () => {
    const at = await download('go');
    const scenario = path.join(dir, 'go-scenario');
    mkdirSync(scenario, { recursive: true });
    writeFileSync(path.join(scenario, 'go.mod'), `module scenario\n\ngo 1.23\n\nrequire silohq.io/sdk/silo v0.0.0\n\nreplace silohq.io/sdk/silo => ${at}\n`);
    writeFileSync(path.join(scenario, 'main.go'), GO_SCENARIO);
    const goEnv = { ...process.env, GOFLAGS: '-mod=mod', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' };
    await run('go', ['vet', './...'], { cwd: at, env: goEnv });
    await run('go', ['build', '-o', path.join(scenario, 'scenario'), '.'], { cwd: scenario, env: goEnv });
    checkSteps(await runScenario(path.join(scenario, 'scenario'), [], scenario, await scenarioEnv('go')));
  });

  test('Rust: built from the download with its default features in the Rust SDK image, then the scenario natively, the browser sign-in included (ENG-737)',
    { skip: !have('docker', ['image', 'inspect', SDK_RUST]) && 'no Rust SDK image here (npm run sdk:images)' }, async () => {
      const at = await download('rust');
      const scenario = path.join(dir, 'rust-scenario');
      mkdirSync(scenario, { recursive: true });
      writeFileSync(path.join(scenario, 'main.rs'), RUST_SCENARIO);
      const env = await scenarioEnv('rust');
      const name = `silo-sdk-rust-${randomBytes(4).toString('hex')}`;
      // The cell and its stand-in at the same addresses inside: the host's network on Linux; elsewhere (Docker Desktop),
      // each port lent through socat from host.docker.internal.
      const onLinux = process.platform === 'linux';
      await run('docker', ['run', '-d', '--rm', '--name', name, ...(onLinux ? ['--network', 'host'] : ['--add-host', 'host.docker.internal:host-gateway']),
        '-v', `${at}:/sdk:ro`, '-v', `${path.join(scenario, 'main.rs')}:/opt/silo/sdk-rust/scenario/src/main.rs:ro`, SDK_RUST, 'sleep', 'infinity']);
      try {
        if (!onLinux) {
          for (const url of [env['SILO_URL']!, env['SILO_FAKE_URL']!]) {
            const port = new URL(url).port;
            await run('docker', ['exec', '-d', name, 'socat', `TCP-LISTEN:${port},bind=127.0.0.1,fork,reuseaddr`, `TCP:host.docker.internal:${port}`]);
          }
        }
        // The SDK as downloaded, with its default features, offline: only it and the scenario are compiled here (its sources
        // are older than the image's build of a stand-in, so their old artifacts go first).
        await run('docker', ['exec', name, 'sh', '-c', 'cargo clean --offline -p silo-sdk -p scenario && cargo build --offline'], { timeoutMs: 900_000 });
        const passed = Object.entries(env).filter(([key]) => key.startsWith('SILO_')).flatMap(([key, value]) => ['-e', `${key}=${value}`]);
        checkSteps(await runScenario('docker', ['exec', '-i', ...passed, name, '/opt/silo/sdk-rust/scenario/target/debug/scenario'], scenario,
          process.env as Record<string, string>, { followRedirect: (url) => run('docker', ['exec', name, 'curl', '-fsS', url]) }));
      } finally {
        await run('docker', ['rm', '-f', name]).catch(() => undefined);
      }
    });
});

// ----------------------------------------------------------------------------------------------- the scenarios

const TYPESCRIPT_SCENARIO = `
import { Silo, isSiloError, signInWithBrowser, signInWithDevice, type Tokens } from './silo.ts';

const env = process.env as Record<string, string>;
const say = (line: string): void => { process.stdout.write(line + '\\n'); };
const fail = (why: string): never => { console.error(why); process.exit(1); };

const silo = new Silo({ url: env['SILO_URL']!, credentials: { clientId: env['SILO_CLIENT_ID']!, clientSecret: env['SILO_CLIENT_SECRET']! } });
const events = await silo.listWebhookEvents();
say('STEP read ' + events.events.length);

const key = 'sdk-typescript-' + Date.now() + '-same';
const first = await silo.openOntologyBranch({ name: env['SILO_NAME']! }, { idempotencyKey: key });
const again = await silo.openOntologyBranch({ name: env['SILO_NAME']! }, { idempotencyKey: key });
if (first.id !== again.id) fail('a keyed write sent twice made two');
say('STEP keyed ' + first.id);

try {
  await silo.getWebhook({ webhookId: env['SILO_UNKNOWN_WEBHOOK']! });
  fail('no refusal');
} catch (error) {
  if (!isSiloError(error, 'webhook.not_found')) throw error;
  say('STEP error ' + error.code + ' ' + error.status);
}

let pages = 0;
for await (const page of silo.listDeveloperRequestsPages({ limit: 1 })) {
  if (page.requests.length !== 1) fail('a page of ' + page.requests.length);
  pages += 1;
  if (pages === 3) break;
}
say('STEP pages ' + pages);

const standIn = new Silo({ url: env['SILO_FAKE_URL']!, credentials: { accessToken: 'stand-in' } });
say('STEP retry ' + (await standIn.openOntologyBranch({ name: 'retried' })).id);

let rotated: string | undefined;
const person = new Silo({
  url: env['SILO_URL']!, credentials: { refreshToken: env['SILO_REFRESH']!, clientId: env['SILO_APP_ID']!, clientSecret: env['SILO_APP_SECRET']! },
  onTokens: (tokens: Tokens) => { rotated = tokens.refreshToken; },
});
await person.listWebhookEvents();
if (rotated === undefined || rotated === env['SILO_REFRESH']) fail('the refresh token was not replaced');
say('STEP refresh rotated');

const device = await signInWithDevice({ url: env['SILO_URL']!, clientId: 'silo-cli', scopes: ['actions:read'], show: (p) => say('NEED device ' + p.userCode) });
say('STEP device ' + (await new Silo({ url: env['SILO_URL']!, credentials: device.credentials }).listWebhookEvents()).events.length);

const browser = await signInWithBrowser({
  url: env['SILO_URL']!, clientId: env['SILO_APP_ID']!, clientSecret: env['SILO_APP_SECRET']!, scopes: ['actions:read'], open: (url) => say('NEED browser ' + url),
});
say('STEP browser ' + (await new Silo({ url: env['SILO_URL']!, credentials: browser.credentials }).listWebhookEvents()).events.length);
`;

const PYTHON_SCENARIO = `
import os
import sys
import time

sys.path.insert(0, sys.argv[1])
from silo import ClientCredentials, AccessToken, RefreshCredentials, Silo, SiloError, sign_in_with_browser, sign_in_with_device  # noqa: E402

env = os.environ


def say(line):
    print(line, flush=True)


silo = Silo(ClientCredentials(env["SILO_CLIENT_ID"], env["SILO_CLIENT_SECRET"]), url=env["SILO_URL"])
events = silo.list_webhook_events()
say("STEP read %d" % len(events["events"]))

key = "sdk-python-%d-same" % int(time.time() * 1000)
first = silo.open_ontology_branch({"name": env["SILO_NAME"]}, idempotency_key=key)
again = silo.open_ontology_branch({"name": env["SILO_NAME"]}, idempotency_key=key)
assert first["id"] == again["id"], "a keyed write sent twice made two"
say("STEP keyed %s" % first["id"])

try:
    silo.get_webhook(env["SILO_UNKNOWN_WEBHOOK"])
    sys.exit("no refusal")
except SiloError as refused:
    assert refused.code == "webhook.not_found", refused
    say("STEP error %s %d" % (refused.code, refused.status))

pages = 0
for page in silo.list_developer_requests_pages(limit=1):
    assert len(page["requests"]) == 1
    pages += 1
    if pages == 3:
        break
say("STEP pages %d" % pages)

stand_in = Silo(AccessToken("stand-in"), url=env["SILO_FAKE_URL"])
say("STEP retry %s" % stand_in.open_ontology_branch({"name": "retried"})["id"])

rotated = []
person = Silo(RefreshCredentials(env["SILO_REFRESH"], env["SILO_APP_ID"], env["SILO_APP_SECRET"]), url=env["SILO_URL"],
              on_tokens=lambda tokens: rotated.append(tokens.refresh_token))
person.list_webhook_events()
assert rotated and rotated[-1] != env["SILO_REFRESH"], "the refresh token was not replaced"
say("STEP refresh rotated")

device = sign_in_with_device("silo-cli", scopes=["actions:read"], url=env["SILO_URL"], show=lambda p: say("NEED device %s" % p.user_code))
say("STEP device %d" % len(Silo(device.credentials, url=env["SILO_URL"]).list_webhook_events()["events"]))

browser = sign_in_with_browser(env["SILO_APP_ID"], client_secret=env["SILO_APP_SECRET"], scopes=["actions:read"], url=env["SILO_URL"],
                               open=lambda url: say("NEED browser %s" % url))
say("STEP browser %d" % len(Silo(browser.credentials, url=env["SILO_URL"]).list_webhook_events()["events"]))
`;

const GO_SCENARIO = `package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"time"

	silo "silohq.io/sdk/silo"
)

func say(format string, args ...any) { fmt.Printf(format+"\\n", args...) }

func must(err error, what string) {
	if err != nil {
		fmt.Fprintln(os.Stderr, what+":", err)
		os.Exit(1)
	}
}

func check(ok bool, what string) {
	if !ok {
		fmt.Fprintln(os.Stderr, what)
		os.Exit(1)
	}
}

func main() {
	ctx := context.Background()
	url := os.Getenv("SILO_URL")
	client := silo.New(silo.Options{URL: url, Credentials: silo.ClientCredentials{ClientID: os.Getenv("SILO_CLIENT_ID"), ClientSecret: os.Getenv("SILO_CLIENT_SECRET")}})
	events, err := client.ListWebhookEvents(ctx)
	must(err, "read")
	say("STEP read %d", len(events.Events))

	key := "sdk-go-" + strconv.FormatInt(time.Now().UnixMilli(), 10) + "-same"
	first, err := client.OpenOntologyBranch(ctx, silo.OpenOntologyBranchBody{Name: os.Getenv("SILO_NAME")}, silo.WithIdempotencyKey(key))
	must(err, "keyed")
	again, err := client.OpenOntologyBranch(ctx, silo.OpenOntologyBranchBody{Name: os.Getenv("SILO_NAME")}, silo.WithIdempotencyKey(key))
	must(err, "keyed again")
	check(first.Id == again.Id, "a keyed write sent twice made two")
	say("STEP keyed %s", first.Id)

	_, err = client.GetWebhook(ctx, silo.GetWebhookParams{WebhookId: os.Getenv("SILO_UNKNOWN_WEBHOOK")})
	var refused *silo.Error
	check(errors.As(err, &refused) && silo.IsCode(err, "webhook.not_found"), fmt.Sprint("refusal: ", err))
	say("STEP error %s %d", refused.Code, refused.Status)

	limit := int64(1)
	pages := 0
	for page, err := range client.ListDeveloperRequestsPages(ctx, silo.ListDeveloperRequestsParams{Limit: &limit}) {
		must(err, "page")
		check(len(page.Requests) == 1, "a page of one")
		pages++
		if pages == 3 {
			break
		}
	}
	say("STEP pages %d", pages)

	standIn := silo.New(silo.Options{URL: os.Getenv("SILO_FAKE_URL"), Credentials: silo.AccessToken{Token: "stand-in"}})
	retried, err := standIn.OpenOntologyBranch(ctx, silo.OpenOntologyBranchBody{Name: "retried"})
	must(err, "retry")
	say("STEP retry %s", retried.Id)

	rotated := ""
	person := silo.New(silo.Options{URL: url, Credentials: silo.RefreshCredentials{RefreshToken: os.Getenv("SILO_REFRESH"), ClientID: os.Getenv("SILO_APP_ID"), ClientSecret: os.Getenv("SILO_APP_SECRET")},
		OnTokens: func(t silo.Tokens) { rotated = t.RefreshToken }})
	_, err = person.ListWebhookEvents(ctx)
	must(err, "refresh")
	check(rotated != "" && rotated != os.Getenv("SILO_REFRESH"), "the refresh token was not replaced")
	say("STEP refresh rotated")

	device, err := silo.SignInWithDevice(ctx, silo.SignIn{ClientID: "silo-cli", Scopes: []string{"actions:read"}, URL: url}, func(p silo.DevicePrompt) error {
		say("NEED device %s", p.UserCode)
		return nil
	})
	must(err, "device")
	viaDevice, err := silo.New(silo.Options{URL: url, Credentials: device.Credentials}).ListWebhookEvents(ctx)
	must(err, "device read")
	say("STEP device %d", len(viaDevice.Events))

	browser, err := silo.SignInWithBrowser(ctx, silo.SignIn{ClientID: os.Getenv("SILO_APP_ID"), ClientSecret: os.Getenv("SILO_APP_SECRET"), Scopes: []string{"actions:read"}, URL: url},
		silo.BrowserSignIn{Open: func(u string) error { say("NEED browser %s", u); return nil }})
	must(err, "browser")
	viaBrowser, err := silo.New(silo.Options{URL: url, Credentials: browser.Credentials}).ListWebhookEvents(ctx)
	must(err, "browser read")
	say("STEP browser %d", len(viaBrowser.Events))
}
`;

const RUST_SCENARIO = `
use silo::*;
use std::io::Write;
use std::sync::{Arc, Mutex};

fn say(line: String) {
    println!("{}", line);
    std::io::stdout().flush().unwrap();
}

fn env(name: &str) -> String {
    std::env::var(name).unwrap()
}

fn client(credentials: Credentials, url: String) -> Client {
    let mut options = Options::new(credentials);
    options.url = Some(url);
    Client::new(options)
}

fn main() {
    let url = env("SILO_URL");
    let silo = client(Credentials::ClientCredentials { client_id: env("SILO_CLIENT_ID"), client_secret: env("SILO_CLIENT_SECRET"), scopes: vec![] }, url.clone());
    let events = silo.list_webhook_events().expect("read");
    say(format!("STEP read {}", events.events.len()));

    let key = format!("sdk-rust-{}-same", new_idempotency_key());
    let body = OpenOntologyBranchBody { name: env("SILO_NAME") };
    let first = silo.open_ontology_branch(&body, Some(&key)).expect("keyed");
    let again = silo.open_ontology_branch(&body, Some(&key)).expect("keyed again");
    assert_eq!(first.id, again.id, "a keyed write sent twice made two");
    say(format!("STEP keyed {}", first.id));

    match silo.get_webhook(&GetWebhookParams { webhook_id: env("SILO_UNKNOWN_WEBHOOK") }) {
        Err(e) if e.is_code("webhook.not_found") => say(format!("STEP error {} {}", e.code, e.status)),
        other => panic!("refusal: {:?}", other.map(|w| w.id)),
    }

    let mut pages = 0;
    for page in silo.list_developer_requests_pages(&ListDeveloperRequestsParams { limit: Some(1), ..Default::default() }) {
        assert_eq!(page.expect("page").requests.len(), 1);
        pages += 1;
        if pages == 3 {
            break;
        }
    }
    say(format!("STEP pages {}", pages));

    let stand_in = client(Credentials::AccessToken("stand-in".into()), env("SILO_FAKE_URL"));
    say(format!("STEP retry {}", stand_in.open_ontology_branch(&OpenOntologyBranchBody { name: "retried".into() }, None).expect("retry").id));

    let rotated: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let seen = rotated.clone();
    let mut options = Options::new(Credentials::Refresh { refresh_token: env("SILO_REFRESH"), client_id: env("SILO_APP_ID"), client_secret: Some(env("SILO_APP_SECRET")), access_token: None, expires_at: None });
    options.url = Some(url.clone());
    options.on_tokens = Some(Box::new(move |t: &Tokens| *seen.lock().unwrap() = t.refresh_token.clone()));
    Client::new(options).list_webhook_events().expect("refresh");
    let now = rotated.lock().unwrap().clone().expect("a new refresh token");
    assert_ne!(now, env("SILO_REFRESH"), "the refresh token was not replaced");
    say("STEP refresh rotated".into());

    let http = ReqwestTransport::new();
    let cli = SignIn { client_id: "silo-cli".into(), scopes: vec!["actions:read".into()], url: Some(url.clone()), ..Default::default() };
    let device = sign_in_with_device(&http, &cli, |p| say(format!("NEED device {}", p.user_code))).expect("device");
    say(format!("STEP device {}", client(device.credentials, url.clone()).list_webhook_events().expect("device read").events.len()));

    // In the person's browser, back to a loopback address of the program's own.
    let app = SignIn { client_id: env("SILO_APP_ID"), client_secret: Some(env("SILO_APP_SECRET")), scopes: vec!["actions:read".into()], url: Some(url.clone()), user_agent: None };
    let signed = sign_in_with_browser(&http, &app, 0, |u| say(format!("NEED browser {}", u))).expect("browser");
    say(format!("STEP browser {}", client(signed.credentials, url).list_webhook_events().expect("browser read").events.len()));
}
`;
