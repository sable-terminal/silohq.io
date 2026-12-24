// Where an OAuth client may send a person back (ENG-723; RFC 6749 3.1.2, RFC 8252 7, OAuth 2.0 Security BCP 4.1).
//
// - https, to any host, without a fragment;
// - http only to a loopback address (127.0.0.1, [::1] or localhost), for a program on the person's own computer. Its
//   port may differ from the one registered (RFC 8252 7.3), since such a program listens on whichever port is free;
// - a private-use scheme in reverse-domain form (com.example.tool:/callback, RFC 8252 7.1), for a native app.
//
// Everything else is refused: other schemes (javascript:, data:, file:), a user or password in the address, a fragment,
// control characters, more than 2,000 characters. Matching is exact, as the Security BCP asks, but for a loopback
// address's port.

export type RedirectKind = 'https' | 'loopback' | 'private_use';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);
/** A private-use scheme names a domain its maker controls, reversed: it has a dot. */
const PRIVATE_SCHEME = /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+$/;
const NEVER = new Set(['javascript', 'data', 'file', 'vbscript', 'blob', 'about', 'filesystem']);
export const REDIRECT_MAX_LENGTH = 2000;

/** What kind of address a redirect is, or undefined when no client may use it. */
export function redirectKind(uri: string): RedirectKind | undefined {
  if (uri.length === 0 || uri.length > REDIRECT_MAX_LENGTH || /[\u0000-\u0020\u007f]/.test(uri) || uri.includes('#')) return undefined;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'https') return url.hostname === '' ? undefined : 'https';
  if (scheme === 'http') return LOOPBACK_HOSTS.has(url.hostname) ? 'loopback' : undefined;
  if (!NEVER.has(scheme) && PRIVATE_SCHEME.test(scheme)) return 'private_use';
  return undefined;
}

const sameButPort = (a: URL, b: URL): boolean =>
  a.protocol === b.protocol && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;

/** Whether a redirect given in a request is one of a client's registered addresses. */
export function redirectMatches(registered: readonly string[], given: string): boolean {
  const kind = redirectKind(given);
  if (kind === undefined) return false;
  if (registered.includes(given)) return true;
  if (kind !== 'loopback') return false;
  const asked = new URL(given);
  return registered.some((r) => redirectKind(r) === 'loopback' && sameButPort(new URL(r), asked));
}

/** The redirect with OAuth's answer added to its query, keeping whatever query it already had. */
export function redirectWith(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
}

/** Where a redirect goes, in words a person can check: the host, this computer, or the app's scheme. */
export function redirectPlace(uri: string): string {
  const kind = redirectKind(uri);
  if (kind === undefined) return uri.slice(0, 80);
  const url = new URL(uri);
  if (kind === 'https') return url.host;
  if (kind === 'loopback') return 'a program on this computer';
  return `the app that opens ${url.protocol}`;
}
