// A client ID or secret never lives in a manifest (Tommy, 2026-12-02: "client IDs should not be shared"; "not be in the
// manifest and stored somewhere else"). Where they belong: an OAuth app the organisation registers (connect.oauth_clients,
// its own rows), or a sign-in field each connection fills (role client_id or client_secret, sealed with the connection's
// credentials). A manifest only names them. So a connector's description can be shared (D406) carrying no organisation's
// client.
//
// Two strengths. On save, what is certainly a client credential written in: a client_id or client_secret in the base
// address or a sign-in endpoint's, a Client-Id or Client-Secret header with a value, any client secret with a value. On sharing,
// stricter, since a refusal there only keeps a connector private: also any client or consumer ID, key or secret with a
// value anywhere, one written into an expression or address, and any of the organisation's own registered client IDs
// written anywhere at all.

/** A value each connection gives ({params.name}) is not a value written in. */
const literal = (value: unknown): boolean =>
  typeof value === 'number' || (typeof value === 'string' && value.replace(/\{params\.[a-z][a-z0-9_]*\}/gi, '').trim().length > 0);

const CLIENT_HEADER = /^(x-)?client[-_]?(id|secret)$/i;
const CLIENT_SECRET_KEY = /^client[-_]?secret$/i;
const CLIENT_KEY_STRICT = /^(x-)?(client|consumer)[-_]?(id|secret|key)$/i;
/** In an address or an expression: client_id=abc, "client_id": "abc". */
const CLIENT_WRITTEN = /client[-_]?(?:id|secret)(?:=(?!\{params\.|&|$)|["']\s*:\s*["'](?!\{params\.|["']))/i;
const ENDPOINT_QUERY = /[?&]client[-_]?(id|secret)=/i;

/** The shortest registered client ID searched for: shorter ones would be found by chance. */
const SHORTEST_CLIENT_ID = 6;

/**
 * Where a manifest document has a client ID or secret written in, as paths ("auth.endpoints.authorise"); none: it has
 * none. clientIds: the organisation's own registered client IDs, searched for on sharing.
 */
export function inlineClientCredentials(document: unknown, mode: 'save' | 'share', clientIds: readonly string[] = []): string[] {
  const found: string[] = [];
  /** key: this value's own key; inHeaders: it is one entry of a headers map. */
  const walk = (value: unknown, path: string[], key: string | undefined, inHeaders: boolean) => {
    const here = path.join('.');
    if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, [...path, String(i)], undefined, false));
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, [...path, k], k, key === 'headers');
      return;
    }
    if (key === undefined) return;
    const written = literal(value);
    const address = (path[0] === 'auth' && path[1] === 'endpoints') || (path[0] === 'transport' && key === 'baseUrl');
    if (written && CLIENT_SECRET_KEY.test(key)) found.push(here);
    else if (written && inHeaders && CLIENT_HEADER.test(key)) found.push(here);
    else if (typeof value === 'string' && address && ENDPOINT_QUERY.test(value)) found.push(here);
    else if (mode === 'share' && written && CLIENT_KEY_STRICT.test(key)) found.push(here);
    else if (mode === 'share' && typeof value === 'string' && CLIENT_WRITTEN.test(value)) found.push(here);
  };
  walk(document, [], undefined, false);
  if (mode === 'share') {
    const text = JSON.stringify(document);
    if (clientIds.some((id) => id.trim().length >= SHORTEST_CLIENT_ID && text.includes(id.trim()))) found.push('(the organisation\'s own client ID)');
  }
  return [...new Set(found)];
}

/** The words a refused save says: where the value belongs instead. */
export const INLINE_CLIENT_MESSAGE =
  'a client ID or secret is written into the connector: it belongs under OAuth apps, or in a sign-in field each connection fills, so it is never part of the connector itself';
