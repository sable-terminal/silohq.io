// The browser's half of a staff security key (D-50, ENG-750): the admin portal's WebAuthn options, given to the
// browser's own credential API, and its answer, as JSON for the portal to check.

type WithJson = PublicKeyCredential & { toJSON(): unknown };
const json = (): { parseRequestOptionsFromJSON?: (o: unknown) => PublicKeyCredentialRequestOptions; parseCreationOptionsFromJSON?: (o: unknown) => PublicKeyCredentialCreationOptions } =>
  (typeof PublicKeyCredential === 'undefined' ? {} : PublicKeyCredential) as never;

/** Whether this browser can use a security key with the console. */
export const keysSupported = (): boolean => typeof window !== 'undefined' && json().parseRequestOptionsFromJSON !== undefined;

/** One of the person's keys answers the portal's challenge. */
export async function answerWithKey(options: unknown): Promise<Record<string, unknown>> {
  const parse = json().parseRequestOptionsFromJSON;
  if (parse === undefined) throw new Error('unsupported');
  const credential = await navigator.credentials.get({ publicKey: parse(options) }) as WithJson | null;
  if (credential === null) throw new DOMException('no credential', 'NotAllowedError');
  return credential.toJSON() as unknown as Record<string, unknown>;
}

/** A new key is made for the person, for the portal to register. */
export async function makeKey(options: unknown): Promise<Record<string, unknown>> {
  const parse = json().parseCreationOptionsFromJSON;
  if (parse === undefined) throw new Error('unsupported');
  const credential = await navigator.credentials.create({ publicKey: parse(options) }) as WithJson | null;
  if (credential === null) throw new DOMException('no credential', 'NotAllowedError');
  return credential.toJSON() as unknown as Record<string, unknown>;
}

/** What to tell the person when their key did not answer. */
export function keyProblem(error: unknown): string | undefined {
  if (error instanceof Error && error.message === 'unsupported') return 'This browser cannot use a security key here. Use a current Chrome, Edge, Firefox or Safari.';
  if (error instanceof DOMException) {
    return error.name === 'InvalidStateError' ? 'That security key is already registered.' : 'The security key did not answer. Try again, and touch the key when it flashes.';
  }
  return undefined;
}
