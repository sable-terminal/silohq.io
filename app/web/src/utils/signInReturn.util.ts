// Where a person started a sign-in at a system's provider (the connector builder's build, or a
// connection's own page), kept for the tab while the provider has them, so the return brings
// them back to it rather than to a page they did not start from. Only a path on Silo's own
// origin is kept or taken; without browser storage the return page offers the connection.

const KEY = 'silo.oauth.return';

/** Sends the person to the provider's sign-in, remembering this page (or the one given) to come back to. */
export function goToSignIn(authorisationUrl: string, back?: string): void {
  try {
    window.sessionStorage.setItem(KEY, back ?? `${window.location.pathname}${window.location.search}`);
  } catch {
    // Not kept: the return page offers the connection instead.
  }
  window.location.assign(authorisationUrl);
}

/** The page the sign-in started from, once: it is forgotten as it is taken. */
export function takeSignInReturn(): string | undefined {
  try {
    const at = window.sessionStorage.getItem(KEY);
    window.sessionStorage.removeItem(KEY);
    return at !== null && at.startsWith('/') && !at.startsWith('//') ? at : undefined;
  } catch {
    return undefined;
  }
}
