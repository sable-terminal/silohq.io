// D431: a refused sign-in, read. What the system said is kept short and without anything that could be a secret or a
// record value (providerWords), for the person to read and for the connector's writer to correct the connector from; and
// whose it is to put right (signInFault): the connector's (it asked for a scope the system no longer has, or by a name
// it never had; it sent the person to the wrong address) or the person's (they declined, the keys or the app's ID and
// secret are wrong, the app at the provider lacks Silo's return address or a scope). A connector's fault is corrected by
// Silo where Silo wrote the connector; a person's is said to them, with what to change.

import { withoutValuePatterns } from './redaction.util.ts';

const WORDS = 400;
// A run long enough to be a token, a key or a signature (letters with digits, or both cases): never kept. A scope's or a
// field's name (crm.objects.contacts.read) is lower-case words and stays.
const OPAQUE = /[A-Za-z0-9._~+/=-]{24,}/g;
const opaque = (run: string): boolean => (/\d/.test(run) && /[A-Za-z]/.test(run)) || (/[a-z]/.test(run) && /[A-Z]/.test(run));

/** The words in an error reply: an OAuth error's description, a message, the first of a list of errors, else its code. */
function wordsIn(body: unknown): string | undefined {
  if (typeof body === 'string') return body;
  if (body === null || typeof body !== 'object') return undefined;
  const o = body as Record<string, unknown>;
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);
  const nested = o['error'] !== null && typeof o['error'] === 'object' ? o['error'] as Record<string, unknown> : undefined;
  const listed = Array.isArray(o['errors']) && o['errors'].length > 0 && typeof o['errors'][0] === 'object' ? o['errors'][0] as Record<string, unknown> : undefined;
  const first = text(o['error_description']) ?? text(o['message']) ?? text(nested?.['message']) ?? text(listed?.['message'])
    ?? text(o['detail']) ?? text(o['title']) ?? text(o['error']);
  if (first === undefined) return undefined;
  // A provider's list of what is missing (HubSpot's requiredGranularScopes, say) says which scope it means.
  const scopes = [o['requiredGranularScopes'], o['requiredScopes'], o['missingScopes'], nested?.['required_scopes']]
    .find((v) => Array.isArray(v) && v.every((s) => typeof s === 'string')) as string[] | undefined;
  return scopes === undefined || scopes.length === 0 ? first : `${first} (scopes: ${scopes.slice(0, 20).join(' ')})`;
}

/**
 * What the system said when it refused, from its reply (parsed JSON, or its text): at most WORDS characters, with any
 * long opaque run (a token, a key) and any value pattern removed. Undefined where it said nothing readable.
 */
export function providerWords(reply: unknown): string | undefined {
  const raw = wordsIn(reply);
  if (raw === undefined) return undefined;
  const plain = raw.replace(/<[^>]*>/g, ' ').replace(OPAQUE, (run) => (opaque(run) ? '…' : run)).replace(/\s+/g, ' ').trim().slice(0, WORDS);
  const { text } = withoutValuePatterns(plain);
  return text.trim() === '' ? undefined : text.trim();
}

/** Why a sign-in was refused, in a closed set. */
export const SIGN_IN_FAULTS = {
  // The connector's: corrected by Silo where Silo wrote it.
  scope: 'connector', authorise: 'connector',
  // The person's: said to them.
  declined: 'person', keys: 'person', app: 'person', redirect: 'person', grant: 'person', unknown: 'person',
  // A scope the system has, that it does not let this app or account have until asked (it says to ask it for access).
  restricted: 'person',
} as const;
export type SignInFaultWhy = keyof typeof SIGN_IN_FAULTS;
export interface SignInFault { whose: 'connector' | 'person'; why: SignInFaultWhy }

const fault = (why: SignInFaultWhy): SignInFault => ({ whose: SIGN_IN_FAULTS[why], why });

// A scope the system says it does not have (unknown, invalid, retired, replaced), or one a request needed that the
// connector did not ask for. A dot with no space after it is inside a name (tasks.read), not the end of a sentence.
const SCOPE_WRONG = /\bscopes?\b(?:[^.]|\.(?=\S)){0,80}\b(invalid|unknown|(?:not|isn['’]t|aren['’]t|wasn['’]t|doesn['’]t|don['’]t) (?:valid|recogni[sz]ed|available|supported|exist)|no longer|replaced|retired|deprecated|has been removed|does not exist|mismatch)|\b(invalid|unknown|mismatch(?:ed)?)\b(?:[^.]|\.(?=\S)){0,60}\bscopes?\b/i;
const SCOPE_MISSING = /\b(missing|insufficient|required|not granted|lacks?)[ _-]*(granular[ _-]*)?scopes?\b|\bscopes?\b(?:[^.]|\.(?=\S)){0,60}\b(required|missing|not (?:been )?granted|insufficient)/i;
const REDIRECT = /redirect[ _-]?ur[il]|return address|callback url/i;
// A scope there, but not for this app or account until the system's people allow it.
const SCOPE_RESTRICTED = /\bscopes?\b(?:[^.]|\.(?=\S)){0,120}\b(?:(?:isn['’]t|is not|not) available to (?:this|your) (?:app|application|account|portal)|request access|requires? (?:approval|special access))|\bscopes?\b(?:[^.]|\.(?=\S)){0,160}[.!]\s*[^.]{0,80}\bcontact\b[^.]{0,40}\bsupport\b[^.]{0,40}\baccess\b/i;
const KEYS_REFUSED = /\b(unauthori[sz]ed|unauthenticated|not authenticated|authentication failed|invalid (?:api[ _-]?)?(?:key|token|credentials?)|(?:key|token) (?:is )?(?:invalid|expired|revoked|malformed))\b/i;

/**
 * Whose a refused sign-in is to put right, from the OAuth error code where there is one, what the system said, and the
 * HTTP status of a refused request. asked: the scopes the connector asks for, so a scope the system says is missing
 * that the connector already asks for is the person's (their app, or what they allowed), not the connector's.
 */
export function signInFault(input: { error?: string | undefined; said?: string | undefined; status?: number | undefined; asked?: readonly string[] }): SignInFault {
  const error = (input.error ?? '').toLowerCase();
  const said = input.said ?? '';
  if (error === 'access_denied' || error === 'consent_required' || error === 'login_required' || error === 'interaction_required') return fault('declined');
  if (error === 'invalid_client') return fault('app');
  if (error === 'unauthorized_client') return fault('app');
  if (error === 'redirect_uri_mismatch' || REDIRECT.test(said)) return fault('redirect');
  if (SCOPE_RESTRICTED.test(said)) return fault('restricted');
  if (error === 'invalid_scope' || SCOPE_WRONG.test(said)) return fault('scope');
  if (error === 'unsupported_response_type') return fault('authorise');
  if (SCOPE_MISSING.test(said)) {
    // A scope it names that the connector does not ask for is the connector's to add; one it asks for already, the person's.
    const named = [...said.matchAll(/\b([a-z][a-z0-9_.:/-]{2,}(?:\.[a-z0-9_-]+)+)\b/gi)].map((m) => m[1]!);
    const asked = new Set(input.asked ?? []);
    return named.length > 0 && named.every((s) => asked.has(s)) ? fault('app') : fault('scope');
  }
  // As a person or a page says it: they declined, or cancelled, at the provider.
  if (/\b(denied|declined|cancell?ed) (the|this|your) (request|sign-?in|access|authori[sz]ation)\b|\bdid not (allow|authori[sz]e)\b|\bdeclined\b/i.test(said)) return fault('declined');
  if (error === 'invalid_grant') return fault('grant');
  // Keys the system did not take, as it says it (a tool signing in with them: "The request was unauthorized").
  if (input.status === 401 || KEYS_REFUSED.test(said)) return fault('keys');
  return fault('unknown');
}

/**
 * D434: which of the scopes asked for what a system said names, as whole words (crm.objects.emails.read, not a part of a
 * longer name): the ones a refusal is about, such as a scope it withholds.
 */
export function scopesNamed(said: string, asked: readonly string[]): string[] {
  const words = new Set(said.split(/[\s"'“”‘’`,;()[\]{}<>]+/).map((w) => w.replace(/[.:!?]+$/, '')).filter((w) => w !== ''));
  return [...new Set(asked)].filter((s) => words.has(s));
}

/** What the person is told a refusal of theirs needs, in a sentence. */
export const PERSON_FIX: Readonly<Record<Exclude<SignInFaultWhy, 'scope' | 'authorise'>, string>> = {
  declined: 'Access was not allowed at the provider. Sign in again and allow it.',
  keys: 'The keys were refused. Check them at the provider, and give them again.',
  app: 'The provider refused the app\'s client ID or secret, or the app is not allowed what Silo asks. Check the app at the provider: its ID and secret, and that it has the scopes shown.',
  redirect: 'The app at the provider does not have Silo\'s return address. Add the return address shown to the app, then sign in again.',
  grant: 'The sign-in expired or was used already. Sign in again.',
  unknown: 'The provider refused the sign-in. Sign in again; if it is refused again, check the app or keys at the provider.',
  restricted: 'The provider does not let this app have a scope Silo asks for until it allows it, as it says, and did not say which. Ask the provider for access to it; to connect without it, raise a ticket naming the scope.',
};

/**
 * D434: what the person is told of scopes a system withholds that it named: ask it for them, or connect without them,
 * leaving out the records that need them (the person chooses; setScopesLeftOut).
 */
export function withheldFix(provider: string, scopes: readonly string[], connecting: 'set it up' | 'sign in'): string {
  const them = scopes.length === 1 ? 'it' : 'them';
  return `${provider} does not let this app have ${scopes.join(', ')} until it allows ${them}. Ask ${provider} for access to ${them}, or ${connecting} without ${them}: Silo then leaves out the records that need ${them}, and its test names them.`;
}
