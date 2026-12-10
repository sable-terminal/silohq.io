// Reading a public document for the AI builder (spec 16.3): GET through the egress, with no
// credential, following at most three redirects (each hop checked by the egress as any
// request is), text only, bounded. A missing document is an answer, not a failure.

import { MAX_DOCUMENT_BYTES } from '../../contracts/credential/documentFetch.contract.ts';
import type { Egress } from '../../infra/egress.infra.ts';
import { AppError, isAppError } from '../../utils/errors.util.ts';

const REDIRECTS = 3;
// A documentation site that asks Silo to slow down (429, or 503 with a Retry-After) is waited for
// and asked again, a few times, briefly: many rate-limit bursts of page reads (the UI walkthrough
// found data.police.uk refusing 15 of 20 pages read at once).
const SLOW_DOWN_TRIES = 4;
const SLOW_DOWN_MAX_WAIT_MS = 5_000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** How long a refusal asks Silo to wait: its Retry-After (seconds, or a date), else a growing pause. */
function waitFor(retryAfter: string | undefined, attempt: number): number {
  const seconds = retryAfter === undefined ? Number.NaN : Number(retryAfter);
  const asked = Number.isFinite(seconds) ? seconds * 1000 : retryAfter !== undefined && !Number.isNaN(Date.parse(retryAfter)) ? Date.parse(retryAfter) - Date.now() : Number.NaN;
  const backoff = 500 * 2 ** attempt + Math.floor(Math.random() * 250);
  return Math.min(SLOW_DOWN_MAX_WAIT_MS, Math.max(250, Number.isFinite(asked) ? asked : backoff));
}
const TEXT = /^(text\/|application\/(json|xml|yaml|x-yaml|graphql|[a-z.+-]*\+(json|xml)))/i;

/** What is asked for first (D429): a description file, or a documentation page. */
const ACCEPT = {
  description: 'application/json, application/yaml, application/xml, text/html, text/plain;q=0.9, */*;q=0.1',
  page: 'text/html, text/markdown;q=0.95, application/json;q=0.9, application/yaml;q=0.9, application/xml;q=0.9, text/plain;q=0.8, */*;q=0.1',
} as const;

export async function fetchPublicDocument(egress: Egress, url: string, prefer: keyof typeof ACCEPT = 'description')
  : Promise<{ outcome: 'fetched'; url: string; contentType: string; text: string } | { outcome: 'absent'; status: number }> {
  let at = new URL(url);
  for (let hop = 0; hop <= REDIRECTS; hop += 1) {
    let response;
    for (let attempt = 0; ; attempt += 1) {
      try {
        response = await egress.send({ url: at, method: 'GET', headers: { accept: ACCEPT[prefer] }, timeoutMs: 15_000 });
      } catch (error) {
        if (isAppError(error) && error.code === 'egress.response_too_large') return { outcome: 'absent', status: 413 };
        throw error;
      }
      const slowDown = response.status === 429 || (response.status === 503 && response.headers['retry-after'] !== undefined);
      if (!slowDown || attempt + 1 >= SLOW_DOWN_TRIES) break;
      await wait(waitFor(response.headers['retry-after'], attempt));
    }
    if (response.status >= 300 && response.status < 400 && response.headers['location'] !== undefined) {
      at = new URL(response.headers['location'], at);
      if (at.protocol !== 'https:' && at.protocol !== 'http:') return { outcome: 'absent', status: response.status };
      continue;
    }
    if (response.status === 404 || response.status === 410) return { outcome: 'absent', status: response.status };
    if (response.status !== 200) {
      throw new AppError('unavailable', response.status === 429 ? 'the documentation site asked Silo to slow down and kept refusing' : 'the document could not be read',
        { code: 'document.unreadable', details: { status: response.status } });
    }
    const contentType = (response.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (response.body.length > MAX_DOCUMENT_BYTES || (contentType !== '' && !TEXT.test(contentType))) return { outcome: 'absent', status: 415 };
    return { outcome: 'fetched', url: at.toString(), contentType, text: response.body.toString('utf8') };
  }
  return { outcome: 'absent', status: 310 };
}
