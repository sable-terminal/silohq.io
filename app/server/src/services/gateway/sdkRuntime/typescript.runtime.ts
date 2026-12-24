// The part of Silo's TypeScript SDK that is not generated (Developer Mode, DM7, ENG-728): signing in, tokens refreshed
// with rotation, retries that honour Retry-After, idempotency keys, paging and errors by code. The generator
// (services/gateway/sdkTypescript.service.ts) puts this file first and the API's types and methods after it, in one
// file with no dependencies, on fetch, running in Node 20 or later, Deno, Bun and browsers (signing in with a browser
// needs Node, for its loopback redirect). Erasable TypeScript only, so Node runs it as it is.
//
// The lines marked @generated are replaced when an SDK is made, with its Silo's address and its version.

export const SILO_URL: string = 'http://localhost'; // @generated:url
export const SDK_VERSION: string = '0.0.0'; // @generated:version
/** The OAuth endpoints, on the Silo's address. */
export const OAUTH = {
  token: '/api/v1/oauth/token', revoke: '/api/v1/oauth/revoke', device: '/api/v1/oauth/device_authorization', authorise: '/oauth/authorize/',
}; // @generated:oauth

/** An access token and, for a person's sign-in, the refresh token that replaces itself each time it is used. */
export interface Tokens {
  accessToken: string;
  /** When the access token ends, in milliseconds since 1970. */
  expiresAt: number;
  refreshToken?: string;
  scope?: string;
}

/**
 * How the client signs in:
 * - a developer credential's or an API client's id and secret (client credentials), with the scopes to ask for;
 * - a person's sign-in from signInWithBrowser or signInWithDevice: their refresh token and the application's id;
 * - an access token you already hold (it is not renewed).
 */
export type Credentials =
  | { clientId: string; clientSecret: string; scopes?: readonly string[] }
  | { refreshToken: string; clientId: string; clientSecret?: string; accessToken?: string; expiresAt?: number }
  | { accessToken: string };

export interface ClientOptions {
  credentials: Credentials;
  /** The Silo's address; the one this SDK was downloaded from unless given. */
  url?: string;
  /** Told each new token: keep the refresh token, since each one works once. */
  onTokens?: (tokens: Tokens) => void | Promise<void>;
  /** How many times a request refused for load (429, 503) is sent again. Default 3. */
  maxRetries?: number;
  /** The longest wait before sending again; a longer Retry-After ends the retries. Default 60. */
  maxRetryWaitSeconds?: number;
  /** How long one attempt may take. Default 60,000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  userAgent?: string;
}

export interface CallOptions {
  /** For a route that takes one: your key, so a retry of yours returns the first result. Made for you if not given. */
  idempotencyKey?: string;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

/** What Silo refused or could not do: the code names it (every code is in errorCodes()). */
export class SiloError extends Error {
  readonly status: number;
  readonly code: string;
  readonly category: string;
  readonly retryable: boolean;
  readonly retryAfterSeconds: number | undefined;
  readonly details: unknown;
  readonly issues: unknown;
  /** Quote it when asking about a request. */
  readonly correlationId: string | undefined;

  constructor(status: number, body: { code?: string; category?: string; message?: string; retryable?: boolean; retryAfterSeconds?: number; details?: unknown; issues?: unknown }, correlationId?: string) {
    super(body.message ?? `Silo answered ${status}`);
    this.name = 'SiloError';
    this.status = status;
    this.code = body.code ?? body.category ?? `http.${status}`;
    this.category = body.category ?? categoryOf(status);
    this.retryable = body.retryable ?? (status === 429 || status === 503);
    this.retryAfterSeconds = body.retryAfterSeconds;
    this.details = body.details;
    this.issues = body.issues;
    this.correlationId = correlationId;
  }
}

/** Whether an error is Silo's, and with this code. */
export function isSiloError(error: unknown, code?: string): error is SiloError {
  return error instanceof SiloError && (code === undefined || error.code === code);
}

function categoryOf(status: number): string {
  if (status === 400) return 'validation';
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 422) return 'bounds';
  if (status === 429) return 'rate_limited';
  if (status === 503) return 'unavailable';
  if (status === 504) return 'timeout';
  return status >= 500 ? 'internal' : 'validation';
}

/** One route as the generated methods describe it. */
export interface Operation {
  name: string;
  method: string;
  path: string;
  keyed: boolean;
  signedIn: boolean;
  paging?: { next: string; into: string };
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const randomText = (bytes: number): string => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

/** A new idempotency key. */
export const idempotencyKey = (): string => randomText(24);

/** Seconds from Retry-After: a number of seconds or an HTTP date. */
function retryAfter(header: string | null): number | undefined {
  if (header === null || header.trim() === '') return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, (at - Date.now()) / 1000);
}

const trimmed = (url: string): string => url.replace(/\/+$/, '');

interface TokenAnswer { access_token: string; expires_in: number; refresh_token?: string; scope?: string }

/** One request to the OAuth token endpoint, its refusal as a SiloError (oauth.<error>). */
async function tokenRequest(fetcher: typeof fetch, url: string, fields: Record<string, string>, client: { id: string; secret?: string | undefined }, userAgent: string): Promise<Tokens> {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': userAgent };
  const form = new URLSearchParams(fields);
  if (client.secret !== undefined) headers['authorization'] = `Basic ${btoa(`${encodeURIComponent(client.id)}:${encodeURIComponent(client.secret)}`)}`;
  else form.set('client_id', client.id);
  const res = await fetcher(`${trimmed(url)}${OAUTH.token}`, { method: 'POST', headers, body: form.toString() });
  const text = await res.text();
  const body = (text === '' ? {} : JSON.parse(text)) as Partial<TokenAnswer> & { error?: string; error_description?: string };
  if (!res.ok || body.access_token === undefined) {
    throw new SiloError(res.status, {
      code: `oauth.${body.error ?? 'server_error'}`, message: body.error_description ?? `the token was refused (${res.status})`,
      retryAfterSeconds: retryAfter(res.headers.get('retry-after')) ?? 0,
    }, res.headers.get('x-correlation-id') ?? undefined);
  }
  return {
    accessToken: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 900) * 1000,
    ...(body.refresh_token !== undefined ? { refreshToken: body.refresh_token } : {}),
    ...(body.scope !== undefined ? { scope: body.scope } : {}),
  };
}

const userAgentOf = (given: string | undefined): string => given ?? `silo-sdk-typescript/${SDK_VERSION}`;

/** The client's transport: every generated method is a call to request(). */
export class SiloClient {
  readonly url: string;
  #credentials: Credentials;
  #tokens: Tokens | undefined;
  #pending: Promise<Tokens> | undefined;
  #fetch: typeof fetch;
  #onTokens: ((tokens: Tokens) => void | Promise<void>) | undefined;
  #maxRetries: number;
  #maxWait: number;
  #timeout: number;
  #userAgent: string;

  constructor(options: ClientOptions) {
    this.url = trimmed(options.url ?? SILO_URL);
    this.#credentials = options.credentials;
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.#onTokens = options.onTokens;
    this.#maxRetries = options.maxRetries ?? 3;
    this.#maxWait = options.maxRetryWaitSeconds ?? 60;
    this.#timeout = options.timeoutMs ?? 60_000;
    this.#userAgent = userAgentOf(options.userAgent);
    const c = options.credentials;
    if ('refreshToken' in c && c.accessToken !== undefined) {
      this.#tokens = { accessToken: c.accessToken, expiresAt: c.expiresAt ?? 0, refreshToken: c.refreshToken };
    }
  }

  /** The tokens the client holds now, to keep between runs. */
  get tokens(): Tokens | undefined {
    return this.#tokens === undefined ? undefined : { ...this.#tokens };
  }

  /** An access token: the one held while it has more than a minute left, otherwise a new one (one at a time). */
  async accessToken(fresh = false): Promise<string> {
    const c = this.#credentials;
    if (!('clientId' in c)) return c.accessToken;
    if (!fresh && this.#tokens !== undefined && Date.now() < this.#tokens.expiresAt - 60_000) return this.#tokens.accessToken;
    this.#pending ??= this.#issue().finally(() => { this.#pending = undefined; });
    return (await this.#pending).accessToken;
  }

  async #issue(): Promise<Tokens> {
    const c = this.#credentials;
    let tokens: Tokens;
    if ('refreshToken' in c) {
      const refreshToken = this.#tokens?.refreshToken ?? c.refreshToken;
      tokens = await tokenRequest(this.#fetch, this.url, { grant_type: 'refresh_token', refresh_token: refreshToken }, { id: c.clientId, secret: c.clientSecret }, this.#userAgent);
      tokens.refreshToken ??= refreshToken;
    } else if ('clientSecret' in c) {
      tokens = await tokenRequest(this.#fetch, this.url, {
        grant_type: 'client_credentials', ...(c.scopes !== undefined && c.scopes.length > 0 ? { scope: c.scopes.join(' ') } : {}),
      }, { id: c.clientId, secret: c.clientSecret }, this.#userAgent);
    } else {
      throw new TypeError('these credentials hold no way to sign in');
    }
    this.#tokens = tokens;
    await this.#onTokens?.({ ...tokens });
    return tokens;
  }

  /** Ends a person's sign-in: its refresh token and every session from it (RFC 7009). */
  async signOut(): Promise<void> {
    const c = this.#credentials;
    const token = this.#tokens?.refreshToken ?? ('refreshToken' in c ? c.refreshToken : undefined);
    if (token === undefined || !('clientId' in c)) return;
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': this.#userAgent };
    const form = new URLSearchParams({ token, token_type_hint: 'refresh_token' });
    if (c.clientSecret !== undefined) headers['authorization'] = `Basic ${btoa(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`)}`;
    else form.set('client_id', c.clientId);
    await this.#fetch(`${this.url}${OAUTH.revoke}`, { method: 'POST', headers, body: form.toString() });
    this.#tokens = undefined;
  }

  /** One route: params fill its path, the rest its query; a refusal throws a SiloError. */
  async request<T>(op: Operation, params: object | undefined, body: unknown, options: CallOptions = {}): Promise<T> {
    const values = { ...(params ?? {}) } as Record<string, unknown>;
    const path = op.path.replace(/\{([A-Za-z0-9_]+)\}/g, (_m, name: string) => {
      const value = values[name];
      delete values[name];
      if (value === undefined || value === null) throw new TypeError(`${op.name}: ${name} is needed`);
      return encodeURIComponent(String(value));
    });
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(values)) if (value !== undefined && value !== null) query.set(name, String(value));
    const search = query.toString();
    const url = `${this.url}${path}${search === '' ? '' : `?${search}`}`;
    const key = op.keyed ? options.idempotencyKey ?? idempotencyKey() : undefined;
    const safe = op.method === 'GET' || key !== undefined;
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      const headers: Record<string, string> = { accept: 'application/json', 'user-agent': this.#userAgent, ...options.headers };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (key !== undefined) headers['idempotency-key'] = key;
      if (op.signedIn) headers['authorization'] = `Bearer ${await this.accessToken()}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new SiloError(504, { code: 'sdk.timeout', message: `${op.name} took longer than ${this.#timeout} ms` })), this.#timeout);
      options.signal?.addEventListener('abort', () => controller.abort(options.signal!.reason), { once: true });
      let res: Response;
      try {
        res = await this.#fetch(url, { method: op.method, headers, signal: controller.signal, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      } catch (error) {
        clearTimeout(timer);
        if (options.signal?.aborted) throw error;
        if (safe && attempt < this.#maxRetries) { await sleep(backoff(attempt), options.signal); continue; }
        throw error instanceof SiloError ? error : new SiloError(0, { code: 'sdk.unreachable', category: 'source_unreachable', message: `${op.name}: Silo could not be reached (${(error as Error).message})` });
      }
      clearTimeout(timer);
      const correlationId = res.headers.get('x-correlation-id') ?? undefined;
      const text = await res.text();
      if (res.ok) {
        if (text === '') return undefined as T;
        return ((res.headers.get('content-type') ?? '').includes('json') ? JSON.parse(text) : text) as T;
      }
      let error: Record<string, unknown> = {};
      try {
        error = ((JSON.parse(text) as { error?: Record<string, unknown> }).error ?? {});
      } catch {
        error = { message: text.slice(0, 300) };
      }
      const refusal = new SiloError(res.status, error as never, correlationId);
      if (res.status === 401 && op.signedIn && !refreshed && 'clientId' in this.#credentials) {
        refreshed = true;
        await this.accessToken(true);
        continue;
      }
      if ((res.status === 429 || res.status === 503) && refusal.retryable && attempt < this.#maxRetries) {
        const wait = retryAfter(res.headers.get('retry-after')) ?? refusal.retryAfterSeconds ?? backoff(attempt) / 1000;
        if (wait <= this.#maxWait) { await sleep(wait * 1000, options.signal); continue; }
      }
      throw refusal;
    }
  }

  /** Each page of a route that pages, from the one params ask for until the last. */
  async *pages<T>(op: Operation, params: object | undefined, options: CallOptions = {}): AsyncGenerator<T> {
    if (op.paging === undefined) throw new TypeError(`${op.name} does not page`);
    let query = { ...(params ?? {}) } as Record<string, unknown>;
    let previous = '';
    for (;;) {
      const page = await this.request<T>(op, query, undefined, options);
      yield page;
      const next = (page as Record<string, unknown> | undefined)?.[op.paging.next];
      if (next === null || next === undefined || JSON.stringify(next) === previous) return;
      previous = JSON.stringify(next);
      query = op.paging.into === 'query' ? { ...query, ...(next as object) } : { ...query, [op.paging.into]: next };
    }
  }

  /** One MCP message to Silo's MCP server, as it is (JSON-RPC): the reply, or undefined for a notification. */
  async mcp(message: unknown): Promise<unknown> {
    return this.request({ name: 'mcp', method: 'POST', path: '/api/mcp', keyed: false, signedIn: true }, undefined, message,
      { headers: { accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' } });
  }
}

const backoff = (attempt: number): number => Math.min(30_000, 500 * 2 ** attempt) * (0.75 + Math.random() / 2);

/** A person's sign-in, ready for new Silo({ credentials }), and the tokens it began with. */
export interface SignedIn {
  credentials: { refreshToken: string; clientId: string; clientSecret?: string; accessToken: string; expiresAt: number };
  tokens: Tokens;
}

function signedIn(tokens: Tokens, clientId: string, clientSecret: string | undefined): SignedIn {
  if (tokens.refreshToken === undefined) throw new SiloError(400, { code: 'oauth.invalid_grant', message: 'the sign-in gave no refresh token' });
  return {
    credentials: { refreshToken: tokens.refreshToken, clientId, ...(clientSecret !== undefined ? { clientSecret } : {}), accessToken: tokens.accessToken, expiresAt: tokens.expiresAt },
    tokens,
  };
}

export interface SignInOptions {
  /** Your registered application's id (or Silo's CLI or MCP bridge's), and its secret if it is confidential. */
  clientId: string;
  clientSecret?: string;
  scopes?: readonly string[];
  url?: string;
  fetch?: typeof fetch;
  userAgent?: string;
}

/** What to show the person for device sign-in: the code and where to enter it. */
export interface DevicePrompt { userCode: string; verificationUri: string; verificationUriComplete?: string; expiresInSeconds: number }

/**
 * Device sign-in (RFC 8628), for a tool with no browser of its own: show() is given a short code and the page where the
 * person enters it; this waits, asking no more often than Silo says, until they allow it, refuse it or the code expires.
 */
export async function signInWithDevice(options: SignInOptions & { show: (prompt: DevicePrompt) => void | Promise<void>; signal?: AbortSignal }): Promise<SignedIn> {
  const url = trimmed(options.url ?? SILO_URL);
  const fetcher = options.fetch ?? ((input, init) => fetch(input, init));
  const userAgent = userAgentOf(options.userAgent);
  const form = new URLSearchParams({ client_id: options.clientId, ...(options.scopes !== undefined ? { scope: options.scopes.join(' ') } : {}) });
  const res = await fetcher(`${url}${OAUTH.device}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': userAgent }, body: form.toString() });
  const started = await res.json() as { device_code?: string; user_code: string; verification_uri: string; verification_uri_complete?: string; expires_in: number; interval?: number; error?: string; error_description?: string };
  if (!res.ok || started.device_code === undefined) throw new SiloError(res.status, { code: `oauth.${started.error ?? 'server_error'}`, message: started.error_description ?? 'device sign-in was refused' });
  await options.show({
    userCode: started.user_code, verificationUri: started.verification_uri, expiresInSeconds: started.expires_in,
    ...(started.verification_uri_complete !== undefined ? { verificationUriComplete: started.verification_uri_complete } : {}),
  });
  let interval = (started.interval ?? 5) * 1000;
  const ends = Date.now() + started.expires_in * 1000;
  while (Date.now() < ends) {
    await sleep(interval, options.signal);
    try {
      const tokens = await tokenRequest(fetcher, url, { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: started.device_code }, { id: options.clientId, secret: options.clientSecret }, userAgent);
      return signedIn(tokens, options.clientId, options.clientSecret);
    } catch (error) {
      if (isSiloError(error, 'oauth.authorization_pending')) continue;
      if (isSiloError(error, 'oauth.slow_down')) { interval += 5000; continue; }
      throw error;
    }
  }
  throw new SiloError(400, { code: 'oauth.expired_token', message: 'the code expired before it was entered' });
}

/** An authorisation request with PKCE (S256), for a tool that handles its own redirect. */
export async function startAuthorisation(options: SignInOptions & { redirectUri: string }): Promise<{ url: string; verifier: string; state: string }> {
  const verifier = randomText(32);
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = randomText(16);
  const query = new URLSearchParams({
    response_type: 'code', client_id: options.clientId, redirect_uri: options.redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state,
    ...(options.scopes !== undefined ? { scope: options.scopes.join(' ') } : {}),
  });
  return { url: `${trimmed(options.url ?? SILO_URL)}${OAUTH.authorise}?${query.toString()}`, verifier, state };
}

/** Redeems the code from the redirect with the verifier startAuthorisation made. */
export async function finishAuthorisation(options: SignInOptions & { redirectUri: string; code: string; verifier: string }): Promise<SignedIn> {
  const tokens = await tokenRequest(options.fetch ?? ((input, init) => fetch(input, init)), options.url ?? SILO_URL,
    { grant_type: 'authorization_code', code: options.code, redirect_uri: options.redirectUri, code_verifier: options.verifier },
    { id: options.clientId, secret: options.clientSecret }, userAgentOf(options.userAgent));
  return signedIn(tokens, options.clientId, options.clientSecret);
}

interface LoopbackServer {
  listen(port: number, host: string, done: () => void): void;
  address(): { port: number } | string | null;
  close(): void;
  on(event: 'error', handler: (error: Error) => void): void;
}
interface LoopbackHttp {
  createServer(handler: (req: { url?: string }, res: { writeHead(status: number, headers: Record<string, string>): void; end(body: string): void }) => void): LoopbackServer;
}

/**
 * Sign-in in the person's browser with PKCE (Node only): a redirect to this machine (http://127.0.0.1:<port><path>,
 * which Silo allows on any port for an application registered with a loopback redirect), open() given the page to
 * show them, and the code redeemed when they allow it.
 */
export async function signInWithBrowser(options: SignInOptions & { open: (url: string) => void | Promise<void>; port?: number; redirectPath?: string; timeoutMs?: number }): Promise<SignedIn> {
  const http = await import('node:http' as string) as LoopbackHttp;
  const redirectPath = options.redirectPath ?? '/callback';
  let finish: (value: { code?: string; state?: string; error?: string }) => void = () => undefined;
  const answered = new Promise<{ code?: string; state?: string; error?: string }>((resolve) => { finish = resolve; });
  const server = http.createServer((req, res) => {
    const at = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (at.pathname !== redirectPath) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found'); return; }
    const error = at.searchParams.get('error');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(error === null ? '<p>Signed in to Silo. You can close this tab.</p>' : '<p>Sign-in to Silo was not completed. You can close this tab.</p>');
    finish({ ...(at.searchParams.get('code') !== null ? { code: at.searchParams.get('code')! } : {}), ...(at.searchParams.get('state') !== null ? { state: at.searchParams.get('state')! } : {}), ...(error !== null ? { error } : {}) });
  });
  await new Promise<void>((resolve, reject) => { server.on('error', reject); server.listen(options.port ?? 0, '127.0.0.1', resolve); });
  try {
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : options.port ?? 0;
    const redirectUri = `http://127.0.0.1:${port}${redirectPath}`;
    const request = await startAuthorisation({ ...options, redirectUri });
    await options.open(request.url);
    // The wait for the person is ended either way, so nothing keeps the program running once they answer.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<{ error: string }>((resolve) => { timer = setTimeout(() => resolve({ error: 'timeout' }), options.timeoutMs ?? 300_000); });
    const reply = await Promise.race([answered, timeout]).finally(() => clearTimeout(timer)) as { code?: string; state?: string; error?: string };
    if (reply.error !== undefined || reply.code === undefined) throw new SiloError(400, { code: `oauth.${reply.error ?? 'invalid_request'}`, message: 'the sign-in was not completed' });
    if (reply.state !== request.state) throw new SiloError(400, { code: 'oauth.invalid_request', message: 'the sign-in came back with another state' });
    return await finishAuthorisation({ ...options, redirectUri, code: reply.code, verifier: request.verifier });
  } finally {
    server.close();
  }
}
