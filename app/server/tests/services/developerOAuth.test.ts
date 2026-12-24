// Developer Mode, DM2 (ENG-723, docs/siloDeveloperMode.doc.md 2.2): OAuth 2.0 over real HTTP. A person holding the
// Developer role signs in to a tool on the consent page; the tool redeems the code with its PKCE verifier and gets a
// session that is the person's own, narrowed to what they allowed, and a refresh token that rotates. A code redeemed
// twice or a refresh token presented twice ends the sign-in. The device flow, self-registered clients (as AI tools
// speaking MCP use), client credentials, revocation and the server's metadata, each end to end.

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { createDeveloperCredential } from '../../src/contracts/auth/developerCredential.contract.ts';
import {
  createOAuthApplication, decideDeviceAuthorisation, decideOAuthAuthorisation, listOAuthGrants, readDeviceAuthorisation,
  readOAuthAuthorisation, revokeOAuthApplication, revokeOAuthGrant, rotateOAuthApplicationSecret, type AuthorisationRequest,
} from '../../src/contracts/auth/developerOAuth.contract.ts';
import { readDeveloperPolicy, updateDeveloperPolicy, type DeveloperPolicyView } from '../../src/contracts/auth/developerPolicy.contract.ts';
import { grantRole } from '../../src/contracts/policy/admin.contract.ts';
import { service as compileService } from '../../src/routes/compile/index.route.ts';
import { createGatewayService } from '../../src/routes/gateway/index.route.ts';
import type { Signed } from './connect.helper.ts';
import { LOCAL } from '../infra/services.helper.ts';
import { startRecognitionCell, type RecognitionCell } from './recognition.helper.ts';
import { freePort } from './writeback.helper.ts';

let r: RecognitionCell;
let base = '';
let developer: Signed;
let plain: Signed;

const REDIRECT = 'https://tool.example.com/callback';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

interface Reply { status: number; body: any; headers: Headers }

async function form(path: string, fields: Record<string, string>, basic?: { id: string; secret: string }): Promise<Reply> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(basic === undefined ? {} : { authorization: `Basic ${Buffer.from(`${encodeURIComponent(basic.id)}:${encodeURIComponent(basic.secret)}`).toString('base64')}` }),
    },
    body: new URLSearchParams(fields).toString(),
  });
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text), headers: res.headers };
}

async function call(token: string, method: string, path: string): Promise<Reply> {
  const res = await fetch(`${base}/api/v1${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : JSON.parse(text), headers: res.headers };
}

function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

const request = (clientId: string, challenge: string, extra: Partial<AuthorisationRequest> = {}): AuthorisationRequest => ({
  clientId, redirectUri: REDIRECT, responseType: 'code', codeChallenge: challenge, codeChallengeMethod: 'S256', state: 'st-1', ...extra,
});

/** The consent page as the person sees it, then their choice, then the code from the redirect. */
async function consent(who: Signed, req: AuthorisationRequest, scopes?: string[]): Promise<string> {
  const asked = await r.gateway.call(readOAuthAuthorisation, { query: req }, r.cell.as(who));
  assert.equal(asked.outcome, 'ask', JSON.stringify(asked));
  const { redirectUrl } = await r.gateway.call(decideOAuthAuthorisation, {
    body: { request: req, allow: true, ...(scopes === undefined ? {} : { scopes: scopes as never }) },
  }, r.cell.as(who));
  const url = new URL(redirectUrl);
  assert.equal(url.searchParams.get('state'), req.state ?? null);
  return url.searchParams.get('code')!;
}

async function confidentialApp(scopes: string[] = ['model:read', 'workspace:read']) {
  return r.gateway.call(createOAuthApplication, {
    body: { acceptTerms: true, name: 'Planning board', kind: 'confidential', redirectUris: [REDIRECT, 'http://127.0.0.1/cb'], scopes: scopes as never },
  }, r.cell.as(developer));
}

async function signedIn(scopes = ['model:read']) {
  const { application, secret } = await confidentialApp();
  const { verifier, challenge } = pkce();
  const code = await consent(developer, request(application.id, challenge), scopes);
  const issued = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier },
    { id: application.id, secret: secret! });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  return { application, secret: secret!, code, verifier, tokens: issued.body as { access_token: string; refresh_token: string; scope: string; expires_in: number } };
}

const grantOf = async (accessToken: string): Promise<{ id: string; revoked_reason: string | null }> => {
  const { rows } = await r.cell.migrate.query(
    `select g.id, g.revoked_reason from iam.sessions s join iam.oauth_grants g on g.id = s.oauth_grant_id where s.token_hash = sha256(convert_to($1, 'UTF8'))`,
    [accessToken]);
  return rows[0];
};

before(async () => {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  r = await startRecognitionCell([
    // compile answers the MCP server's describe_model.
    { definition: compileService, name: 'compile' },
    { definition: createGatewayService(), name: 'gateway', env: {
      NATS_LIVE_URL: LOCAL.natsUrl, IDENTIFIER_HASH_KEY: randomBytes(32).toString('base64'),
      GATEWAY_PUBLIC_ORIGIN: base, GATEWAY_PUBLIC_HOST: '127.0.0.1', GATEWAY_PUBLIC_PORT: String(port), TRUST_PROXY_HOPS: '0',
    } },
  ]);
  const admin = await r.cell.member('oauth.admin@acme.example', 'Admin', 'engineering');
  developer = await r.cell.member('oauth.dev@acme.example', 'Member', 'engineering');
  plain = await r.cell.member('oauth.plain@acme.example', 'Member', 'engineering');
  await r.gateway.call(grantRole, {
    body: { membershipId: developer.membershipId, roleId: r.cell.roles['Developer']!, scopeId: r.cell.scopes['engineering']! },
  }, r.cell.as(admin));
});

after(async () => {
  await r?.close();
});

describe('Developer Mode: OAuth 2.0 (ENG-723)', () => {
  test('the server\'s metadata names every endpoint, S256 only and the scopes; MCP points a client to it', async () => {
    const server = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json() as Record<string, unknown>;
    assert.equal(server['issuer'], base);
    assert.equal(server['token_endpoint'], `${base}/api/v1/oauth/token`);
    assert.equal(server['authorization_endpoint'], `${base}/oauth/authorize/`);
    assert.deepEqual(server['code_challenge_methods_supported'], ['S256']);
    assert.ok((server['scopes_supported'] as string[]).includes('model:read'));
    const resource = await fetch(`${base}/.well-known/oauth-protected-resource/api/mcp`);
    assert.equal(resource.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(((await resource.json()) as { authorization_servers: string[] }).authorization_servers, [base]);
    const mcp = await fetch(`${base}/api/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
    assert.equal(mcp.status, 401);
    assert.equal(mcp.headers.get('www-authenticate'), `Bearer realm="silo", resource_metadata="${base}/.well-known/oauth-protected-resource/api/mcp"`);
  });

  test('a registered application\'s redirects must be https, loopback or its own scheme', async () => {
    await assert.rejects(r.gateway.call(createOAuthApplication, {
      body: { acceptTerms: true, name: 'Leaky', kind: 'public', redirectUris: ['http://tool.example.com/cb'], scopes: ['model:read'] },
    }, r.cell.as(developer)), { code: 'oauth.redirect_not_allowed' });
    await assert.rejects(r.gateway.call(createOAuthApplication, {
      body: { acceptTerms: true, name: 'No role', kind: 'public', redirectUris: [REDIRECT], scopes: ['model:read'] },
    }, r.cell.as(plain)), { code: 'auth.not_permitted' });
  });

  test('authorisation code with PKCE: the consent page names the scopes; the session is the person\'s, narrowed to them', async () => {
    const { application } = await confidentialApp();
    const { challenge } = pkce();
    const asked = await r.gateway.call(readOAuthAuthorisation, { query: request(application.id, challenge, { scope: 'model:read workspace:read' }) },
      r.cell.as(developer));
    assert.equal(asked.outcome, 'ask');
    if (asked.outcome !== 'ask') return;
    assert.deepEqual([asked.client.name, asked.client.kind, asked.client.returnsTo], ['Planning board', 'application', 'tool.example.com']);
    assert.deepEqual(asked.requested, ['model:read', 'workspace:read']);

    const { tokens } = await signedIn(['model:read']);
    assert.equal(tokens.scope, 'model:read');
    assert.ok(tokens.expires_in <= 900 && tokens.refresh_token.startsWith('silo_ort_'));
    assert.equal((await call(tokens.access_token, 'GET', '/ontology')).status, 200);
    const outside = await call(tokens.access_token, 'GET', '/notifications');
    assert.deepEqual([outside.status, outside.body.error.code], [403, 'developer.scope_missing']);
    const minted = await call(tokens.access_token, 'GET', '/developer/oauth/authorisation');
    assert.deepEqual([minted.status, minted.body.error.code], [403, 'developer.browser_only'], 'a token never allows a tool');
    // The request history names the grant.
    const grant = await grantOf(tokens.access_token);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const kept = await r.cell.migrate.query('select route from iam.developer_requests where grant_id = $1', [grant.id]);
    assert.ok(kept.rows.some((row) => row.route === 'readOntology'));
  });

  test('a code redeemed twice ends the sign-in it made', async () => {
    const { application, secret, code, verifier, tokens } = await signedIn();
    const again = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier },
      { id: application.id, secret });
    assert.deepEqual([again.status, again.body.error], [400, 'invalid_grant']);
    assert.equal((await grantOf(tokens.access_token)).revoked_reason, 'code_reused');
    assert.equal((await call(tokens.access_token, 'GET', '/ontology')).status, 401);
  });

  test('a wrong verifier, another redirect, an unknown code and a wrong secret are refused', async () => {
    const { application, secret } = await confidentialApp();
    const { verifier, challenge } = pkce();
    const code = await consent(developer, request(application.id, challenge));
    const basic = { id: application.id, secret: secret! };
    const wrongVerifier = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: pkce().verifier }, basic);
    assert.deepEqual([wrongVerifier.status, wrongVerifier.body.error], [400, 'invalid_grant']);
    // The code went with that attempt: it is used once, right or wrong.
    const after = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier }, basic);
    assert.equal(after.body.error, 'invalid_grant');

    const code2 = await consent(developer, request(application.id, challenge));
    const elsewhere = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code: code2, redirect_uri: 'http://127.0.0.1:4444/cb', code_verifier: verifier }, basic);
    assert.equal(elsewhere.body.error, 'invalid_grant');
    const unknown = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code: `silo_oac_${'A'.repeat(43)}`, redirect_uri: REDIRECT, code_verifier: verifier }, basic);
    assert.equal(unknown.body.error, 'invalid_grant');
    const code3 = await consent(developer, request(application.id, challenge));
    const wrongSecret = await form('/api/v1/oauth/token', { grant_type: 'authorization_code', code: code3, redirect_uri: REDIRECT, code_verifier: verifier },
      { id: application.id, secret: `silo_oas_${'Z'.repeat(43)}` });
    assert.deepEqual([wrongSecret.status, wrongSecret.body.error], [401, 'invalid_client']);
    assert.match(wrongSecret.headers.get('www-authenticate') ?? '', /^Basic/);
  });

  test('an unregistered redirect is refused on the page; other mistakes go back to the tool', async () => {
    const { application } = await confidentialApp();
    const { challenge } = pkce();
    const elsewhere = await r.gateway.call(readOAuthAuthorisation, { query: request(application.id, challenge, { redirectUri: 'https://evil.example/cb' }) },
      r.cell.as(developer));
    assert.deepEqual([elsewhere.outcome, elsewhere.outcome === 'refused' && elsewhere.error], ['refused', 'invalid_redirect_uri']);
    const noPkce = await r.gateway.call(readOAuthAuthorisation, { query: request(application.id, challenge, { codeChallengeMethod: 'plain' }) },
      r.cell.as(developer));
    assert.equal(noPkce.outcome, 'redirect');
    if (noPkce.outcome === 'redirect') assert.equal(new URL(noPkce.redirectUrl).searchParams.get('error'), 'invalid_request');
    const tooMuch = await r.gateway.call(readOAuthAuthorisation, { query: request(application.id, challenge, { scope: 'admin:write' }) }, r.cell.as(developer));
    assert.equal(tooMuch.outcome, 'redirect');
    if (tooMuch.outcome === 'redirect') assert.equal(new URL(tooMuch.redirectUrl).searchParams.get('error'), 'invalid_scope');
    // Without the Developer role the page says so; denying sends the tool access_denied.
    const noRole = await r.gateway.call(readOAuthAuthorisation, { query: request(application.id, challenge) }, r.cell.as(plain));
    assert.deepEqual([noRole.outcome, noRole.outcome === 'refused' && noRole.error], ['refused', 'access_denied']);
    const denied = await r.gateway.call(decideOAuthAuthorisation, { body: { request: request(application.id, challenge), allow: false } }, r.cell.as(developer));
    assert.equal(new URL(denied.redirectUrl).searchParams.get('error'), 'access_denied');
  });

  test('refresh tokens rotate; one presented twice ends the sign-in and is audited', async () => {
    const { application, secret, tokens } = await signedIn();
    const basic = { id: application.id, secret };
    const next = await form('/api/v1/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, basic);
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.notEqual(next.body.refresh_token, tokens.refresh_token);
    assert.equal((await call(next.body.access_token, 'GET', '/ontology')).status, 200);

    const replayed = await form('/api/v1/oauth/token', { grant_type: 'refresh_token', refresh_token: tokens.refresh_token }, basic);
    assert.deepEqual([replayed.status, replayed.body.error], [400, 'invalid_grant']);
    const grant = await grantOf(next.body.access_token);
    assert.equal(grant.revoked_reason, 'refresh_reused');
    assert.equal((await call(next.body.access_token, 'GET', '/ontology')).status, 401, 'every session of the grant ended');
    const latest = await form('/api/v1/oauth/token', { grant_type: 'refresh_token', refresh_token: next.body.refresh_token }, basic);
    assert.equal(latest.body.error, 'invalid_grant', 'its newest refresh token too');
    const audited = await r.cell.migrate.query(
      `select payload from platform.outbox where organisation_id = $1 and payload->>'event' = 'developer_refresh_reuse_detected'
        and payload->'detail'->>'grant_id' = $2`, [r.cell.org, grant.id]);
    assert.equal(audited.rows.length, 1);
  });

  test('the device flow: pending, slow down, allowed by the person, then tokens; denied is access_denied', async () => {
    const started = await form('/api/v1/oauth/device_authorization', { client_id: 'silo-cli', scope: 'model:read' });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.match(started.body.user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
    assert.equal(started.body.verification_uri, `${base}/oauth/device/`);
    const poll = () => form('/api/v1/oauth/token', { grant_type: DEVICE_GRANT, device_code: started.body.device_code, client_id: 'silo-cli' });
    assert.equal((await poll()).body.error, 'authorization_pending');
    assert.equal((await poll()).body.error, 'slow_down');

    const shown = await r.gateway.call(readDeviceAuthorisation, { query: { userCode: started.body.user_code.toLowerCase().replace('-', ' ') } }, r.cell.as(developer));
    assert.deepEqual([shown.client.name, shown.requested], ['Silo CLI', ['model:read']]);
    await assert.rejects(r.gateway.call(readDeviceAuthorisation, { query: { userCode: 'BBBB-BBBB' } }, r.cell.as(developer)), { code: 'oauth.device_code_unknown' });
    assert.equal((await r.gateway.call(decideDeviceAuthorisation, { body: { userCode: started.body.user_code, allow: true } }, r.cell.as(developer))).decision, 'allowed');
    await new Promise((resolve) => setTimeout(resolve, 10_500));
    const issued = await poll();
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.equal(issued.body.scope, 'model:read');
    assert.equal((await call(issued.body.access_token, 'GET', '/ontology')).status, 200);
    assert.equal((await poll()).body.error, 'expired_token', 'a device code is used once');

    const refused = await form('/api/v1/oauth/device_authorization', { client_id: 'silo-cli' });
    await r.gateway.call(decideDeviceAuthorisation, { body: { userCode: refused.body.user_code, allow: false } }, r.cell.as(developer));
    const denied = await form('/api/v1/oauth/token', { grant_type: DEVICE_GRANT, device_code: refused.body.device_code, client_id: 'silo-cli' });
    assert.equal(denied.body.error, 'access_denied');
  });

  test('an AI tool registers itself, a person lets it in, and it uses MCP as that person', async () => {
    const registered = await fetch(`${base}/api/v1/oauth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'Desktop assistant', redirect_uris: ['http://127.0.0.1/callback'], token_endpoint_auth_method: 'none' }),
    });
    assert.equal(registered.status, 201);
    const client = await registered.json() as { client_id: string; token_endpoint_auth_method: string };
    assert.equal(client.token_endpoint_auth_method, 'none');
    const confidential = await fetch(`${base}/api/v1/oauth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_name: 'x', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'client_secret_basic' }),
    });
    assert.equal(((await confidential.json()) as { error: string }).error, 'invalid_client_metadata');

    const { verifier, challenge } = pkce();
    const redirectUri = 'http://127.0.0.1:53999/callback';
    const asked = await r.gateway.call(readOAuthAuthorisation, { query: request(client.client_id, challenge, { redirectUri, resource: `${base}/api/mcp` }) },
      r.cell.as(developer));
    assert.equal(asked.outcome, 'ask');
    if (asked.outcome === 'ask') assert.deepEqual([asked.client.kind, asked.client.name, asked.requested], ['registered', 'Desktop assistant', null]);
    const reads = ['model:read', 'query:read', 'actions:read', 'workspace:read'];
    const code = await consent(developer, request(client.client_id, challenge, { redirectUri, resource: `${base}/api/mcp` }), reads);
    const issued = await form('/api/v1/oauth/token', {
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, client_id: client.client_id, resource: `${base}/api/mcp`,
    });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    const rpc = async (body: unknown) => {
      const res = await fetch(`${base}/api/mcp`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${issued.body.access_token}` }, body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json() as any };
    };
    assert.equal((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 200);
    const described = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'describe_model', arguments: {} } });
    assert.equal(described.status, 200);
    assert.notEqual(described.body.result.isError, true, JSON.stringify(described.body));
    // Another origin's resource is refused.
    const { verifier: v2, challenge: c2 } = pkce();
    const code2 = await consent(developer, request(client.client_id, c2, { redirectUri }), ['model:read']);
    const elsewhere = await form('/api/v1/oauth/token', {
      grant_type: 'authorization_code', code: code2, redirect_uri: redirectUri, code_verifier: v2, client_id: client.client_id, resource: 'https://other.example/api',
    });
    assert.equal(elsewhere.body.error, 'invalid_target');
  });

  test('client credentials: a person\'s developer credential, narrowed by scope; a wrong secret is invalid_client', async () => {
    const { credential, secret } = await r.gateway.call(createDeveloperCredential, {
      body: { acceptTerms: true, name: 'CI', scopes: ['model:read', 'workspace:read'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
    }, r.cell.as(developer));
    const issued = await form('/api/v1/oauth/token', { grant_type: 'client_credentials', scope: 'model:read' }, { id: credential.id, secret });
    assert.equal(issued.status, 200, JSON.stringify(issued.body));
    assert.deepEqual([issued.body.scope, issued.body.refresh_token], ['model:read', undefined]);
    assert.equal((await call(issued.body.access_token, 'GET', '/notifications')).body.error.code, 'developer.scope_missing');
    const wrong = await form('/api/v1/oauth/token', { grant_type: 'client_credentials' }, { id: credential.id, secret: `silo_dev_${'Q'.repeat(43)}` });
    assert.deepEqual([wrong.status, wrong.body.error], [401, 'invalid_client']);
    const unsupported = await form('/api/v1/oauth/token', { grant_type: 'password', username: 'a', password: 'b' });
    assert.equal(unsupported.body.error, 'unsupported_grant_type');
    const json = await fetch(`${base}/api/v1/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(((await json.json()) as { error: string }).error, 'invalid_request');
  });

  test('revocation (RFC 7009), a person\'s own sign-ins, and revoking an application end every session', async () => {
    const first = await signedIn();
    const revoked = await form('/api/v1/oauth/revoke', { token: first.tokens.refresh_token, token_type_hint: 'refresh_token' },
      { id: first.application.id, secret: first.secret });
    assert.equal(revoked.status, 200);
    assert.equal((await call(first.tokens.access_token, 'GET', '/ontology')).status, 401);
    assert.equal((await form('/api/v1/oauth/revoke', { token: 'nonsense', client_id: 'silo-cli' })).status, 200, 'an unknown token is not an error');

    const second = await signedIn();
    const grants = (await r.gateway.call(listOAuthGrants, { query: {} }, r.cell.as(developer))).grants;
    const grant = grants.find((g) => g.status === 'active' && g.applicationId === second.application.id)!;
    assert.equal(grant.clientName, 'Planning board');
    assert.equal((await r.gateway.call(revokeOAuthGrant, { params: { grantId: grant.id } }, r.cell.as(developer))).grant.status, 'revoked');
    assert.equal((await call(second.tokens.access_token, 'GET', '/ontology')).status, 401);
    await assert.rejects(r.gateway.call(revokeOAuthGrant, { params: { grantId: grant.id } }, r.cell.as(plain)), { code: 'oauth.grant_not_found' });

    const third = await signedIn();
    const rotated = await r.gateway.call(rotateOAuthApplicationSecret, { params: { applicationId: third.application.id } }, r.cell.as(developer));
    assert.notEqual(rotated.secret, third.secret);
    assert.equal((await call(third.tokens.access_token, 'GET', '/ontology')).status, 200, 'a new secret leaves people\'s sign-ins alone');
    await r.gateway.call(revokeOAuthApplication, { params: { applicationId: third.application.id } }, r.cell.as(developer));
    assert.equal((await call(third.tokens.access_token, 'GET', '/ontology')).status, 401, 'revoking the application ends them');
  });

  test('a revoked sign-in, and those of a revoked application, never work again however the controls are loosened (D-32, ENG-735)', async () => {
    const one = await signedIn();
    const grant = (await r.gateway.call(listOAuthGrants, { query: {} }, r.cell.as(developer))).grants
      .find((g) => g.status === 'active' && g.applicationId === one.application.id)!;
    await r.gateway.call(revokeOAuthGrant, { params: { grantId: grant.id } }, r.cell.as(developer));
    const two = await signedIn();
    await r.gateway.call(revokeOAuthApplication, { params: { applicationId: two.application.id } }, r.cell.as(developer));

    // The controls that hold sign-ins back, tightened, then loosened back to what they were.
    const setPolicy = async (change: (p: DeveloperPolicyView) => Partial<DeveloperPolicyView>) => {
      const { policy } = await r.gateway.call(readDeveloperPolicy, {}, r.cell.as(r.root));
      const next = { ...policy, ...change(policy) };
      await r.gateway.call(updateDeveloperPolicy, {
        body: {
          version: policy.version, requestsPerMinute: next.requestsPerMinute, concurrent: next.concurrent, budget: next.budget,
          scopes: next.scopes, lifetime: next.lifetime, ipAllow: next.ipAllow,
        },
      }, r.cell.as(r.root));
      return policy;
    };
    const before = await setPolicy((p) => ({ scopes: { ...p.scopes, application: [] }, lifetime: { ...p.lifetime, maxGrantDays: 1 } }));
    await setPolicy(() => ({ scopes: before.scopes, lifetime: before.lifetime }));

    for (const [which, s] of [['the revoked sign-in', one], ['the revoked application\'s', two]] as const) {
      assert.equal((await call(s.tokens.access_token, 'GET', '/ontology')).status, 401, `${which}: its session stays ended`);
      const refreshed = await form('/api/v1/oauth/token', { grant_type: 'refresh_token', refresh_token: s.tokens.refresh_token }, { id: s.application.id, secret: s.secret });
      assert.notEqual(refreshed.status, 200, `${which}: its refresh token stays refused`);
      assert.ok(['invalid_grant', 'invalid_client'].includes(refreshed.body.error), JSON.stringify(refreshed.body));
    }
  });
});
