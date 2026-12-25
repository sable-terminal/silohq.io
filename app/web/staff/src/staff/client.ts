// Calls to the admin portal's staff API (/staff/v1), same-origin, from the staff console (ENG-745). The staff session is
// the __Host-silo_staff cookie, which page script never sees; a write carries the x-silo-csrf header the portal asks
// for. A failure is the web client's ApiError, so the shared components say it the same way. A read that fails to reach
// the portal is tried again twice; a write never is, so nothing is applied twice.

import { ApiError } from '../../../src/api/client.api.ts';
import { STAFF_ROUTE_TABLE, type StaffIn, type StaffOut, type StaffRouteName } from './routes.ts';

const TIMEOUT_MS = 30_000;

type Given<N extends StaffRouteName> = {
  params?: StaffIn<N>['params'] | undefined;
  query?: Partial<StaffIn<N>['query']> | undefined;
  body?: StaffIn<N>['body'] | undefined;
};

function urlOf(path: string, params: Record<string, unknown> | undefined, query: Record<string, unknown> | undefined): string {
  const filled = path.replace(/:([A-Za-z]+)/g, (_m, key: string) => {
    const value = params?.[key];
    if (value === undefined) throw new Error(`the staff path ${path} needs ${key}`);
    return encodeURIComponent(String(value));
  });
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text === '' ? filled : `${filled}?${text}`;
}

/** Calls a staff route; resolves with its answer, or rejects with the portal's refusal as an ApiError. */
export async function staffCall<N extends StaffRouteName>(name: N, given: Given<N> = {}, signal?: AbortSignal): Promise<StaffOut<N>> {
  const { method, path } = STAFF_ROUTE_TABLE[name];
  const url = urlOf(path, given.params as Record<string, unknown> | undefined, given.query as Record<string, unknown> | undefined);
  const headers: Record<string, string> = { accept: 'application/json' };
  if (method !== 'GET') headers['x-silo-csrf'] = '1';
  if (given.body !== undefined) headers['content-type'] = 'application/json';
  const attempts = method === 'GET' ? 3 : 1;
  for (let attempt = 1; ; attempt++) {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url, {
        method, headers, credentials: 'same-origin', cache: 'no-store',
        signal: signal === undefined ? timeout : AbortSignal.any([signal, timeout]),
        ...(given.body === undefined ? {} : { body: JSON.stringify(given.body) }),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      if (attempt < attempts) continue;
      const timedOut = timeout.aborted;
      throw new ApiError(0, undefined, undefined, undefined, {
        category: timedOut ? 'timeout' : 'unavailable', code: timedOut ? 'client.timeout' : 'client.offline', retryable: true,
        message: timedOut ? 'the admin portal did not answer in time' : 'the admin portal could not be reached',
      });
    }
    const correlationId = res.headers.get('x-correlation-id') ?? undefined;
    if (res.status === 204) return undefined as StaffOut<N>;
    const text = await res.text();
    let body: unknown;
    try {
      body = text === '' ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (res.ok) return body as StaffOut<N>;
    if (attempt < attempts && (res.status === 502 || res.status === 503 || res.status === 504)) continue;
    throw new ApiError(res.status, body, correlationId);
  }
}
