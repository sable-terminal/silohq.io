'use client';

// Signing in (spec 55.3, 55.4), laid out as Microsoft's sign-in is (ENG-761): the person's address first, on its own card,
// with Sign-in options under it; then the next card follows from the address. Where its domain belongs to an organisation
// that signs in through its identity provider, that sign-in (home realm discovery, by the domain alone); otherwise the
// password, the address shown at the top with a way back. A person in several organisations chooses one once the password
// is right. Then their second factor, where one is asked: every way they have set up is listed (a code from their
// authenticator app, a security key or passkey, a recovery code), or setting up an authenticator where they have none.
// Sign-in options: a passkey (no password at all), single sign-on found by work address or the organisation's short name,
// and a forgotten password. Every way Silo signs people in is reachable from this page. The session is the gateway's
// cookie only: nothing of it is kept in the page. Afterwards the person goes back to the page they asked for, if it is one
// of this client's own.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { isApiError, type Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { useData } from '../../data/query.data.ts';
import { hrefWith, safeNext } from '../../utils/href.util.ts';
import { CardActions, Choice, EntryFrame, rememberedOrganisation, rememberOrganisation } from './frame.view.tsx';
import styles from './frame.view.module.css';

type Session = Output<'signIn'>;
type Options = Output<'signInOptions'>;
interface Organisation { slug: string; name: string }
interface Methods { totp: boolean; webauthn: boolean; recovery: boolean }
type Step =
  | { kind: 'checking' }
  | { kind: 'email' }
  | { kind: 'password' }
  | { kind: 'choose'; organisations: Organisation[]; via: 'password' | 'passkey' }
  | { kind: 'sso'; organisation: string; options: Options; why: 'domain' | 'required' | 'asked' }
  | { kind: 'options' }
  | { kind: 'ssoFind' }
  | { kind: 'leaving' }
  | { kind: 'mfa'; methods: Methods }
  | { kind: 'mfaCode'; methods: Methods }
  | { kind: 'mfaRecovery'; methods: Methods }
  | { kind: 'enrol'; factorId: string; otpauthUri: string };

export const SSO_FLOW_KEY = 'silo.sso';

/** What a refusal says to the person at the door: the gateway's words, and the reference when it is a fault. */
export function entryProblem(error: unknown): string {
  if (isApiError(error)) {
    if (error.category === 'rate_limited') return `Too many attempts. Try again in ${error.retryAfterSeconds ?? 60} seconds.`;
    if (error.kind === 'offline') return 'Silo could not be reached. Check your connection and try again.';
    const reference = error.status >= 500 && error.correlationId !== undefined ? ` Reference ${error.correlationId}.` : '';
    return `${error.sentence}${reference}`;
  }
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
    return 'The passkey or security key was not used. Try again, or choose another way.';
  }
  if (error instanceof Error && error.message === 'no_sso') {
    return 'No single sign-on is set up for that. Check it, or sign in with your password.';
  }
  if (error instanceof Error && error.message === 'security_keys_unsupported') {
    return 'This browser cannot use a passkey or security key here. Choose another way.';
  }
  return 'Something went wrong. Try again.';
}

/** The authenticator secret from an otpauth URI, grouped in fours for typing. */
export function secretOf(otpauthUri: string): string {
  const secret = new URL(otpauthUri).searchParams.get('secret') ?? '';
  return secret.replace(/(.{4})/g, '$1 ').trim();
}

/** Work that may fail: busy while it runs, its failure said in words. */
export function useAttempt(): { busy: boolean; problem: string | undefined; attempt: (work: () => Promise<void>) => void; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  return {
    busy,
    problem,
    clear: () => setProblem(undefined),
    attempt(work) {
      setBusy(true);
      setProblem(undefined);
      void work().catch((error: unknown) => setProblem(entryProblem(error))).finally(() => setBusy(false));
    },
  };
}

/** A passkey or security key's answer to the options the server built, as JSON the server reads. */
async function answerWithKey(options: unknown): Promise<unknown> {
  const json = PublicKeyCredential as unknown as { parseRequestOptionsFromJSON?: (options: unknown) => PublicKeyCredentialRequestOptions };
  if (json.parseRequestOptionsFromJSON === undefined) throw new Error('security_keys_unsupported');
  const credential = await navigator.credentials.get({ publicKey: json.parseRequestOptionsFromJSON(options) }) as
    (PublicKeyCredential & { toJSON(): unknown }) | null;
  if (credential === null) throw new DOMException('no credential', 'NotAllowedError');
  return credential.toJSON();
}

/** The organisations a refusal names for the person to choose from (auth.choose_organisation), the one used last first. */
function organisationsIn(details: Readonly<Record<string, unknown>>): Organisation[] {
  try {
    const listed = JSON.parse(String(details['organisations'])) as Organisation[];
    const last = rememberedOrganisation();
    return [...listed].sort((a, b) => Number(b.slug === last) - Number(a.slug === last) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function SignIn() {
  const router = useRouter();
  const { api, cache, status } = useData();
  const [step, setStep] = useState<Step>({ kind: 'checking' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [find, setFind] = useState('');
  // The organisation the person is signing in to, where it is known before the password (from single sign-on's page).
  const [organisation, setOrganisation] = useState<string | undefined>(undefined);
  const [next, setNext] = useState('/');
  const { busy, problem, attempt, clear } = useAttempt();
  const keys = typeof window !== 'undefined' && 'PublicKeyCredential' in window;

  const go = (s: Step) => {
    clear();
    setStep(s);
  };

  const startEnrolment = async () => {
    const started = await api.call('startTotpEnrolment', {});
    setStep({ kind: 'enrol', factorId: started.factorId, otpauthUri: started.otpauthUri });
  };

  /** The ways this person can verify: what they have set up, as far as this browser can use it. */
  const methodsOf = async (): Promise<Methods> => {
    try {
      const listed = await api.call('listMfaFactors', {});
      const confirmed = listed.factors.filter((f) => f.confirmedAt !== null);
      return { totp: confirmed.some((f) => f.kind === 'totp'), webauthn: keys && confirmed.some((f) => f.kind === 'webauthn'), recovery: listed.recoveryCodesLeft > 0 };
    } catch {
      return { totp: true, webauthn: keys, recovery: true };
    }
  };

  const finish = (session: Session, target = next) => {
    if (session.mfa === 'required') {
      void methodsOf().then((methods) => {
        // One way only: straight to it, as Microsoft's sign-in does; several: the list to choose from.
        const ways = [methods.totp, methods.webauthn, methods.recovery].filter(Boolean).length;
        setStep(ways <= 1 && !methods.webauthn && !methods.recovery ? { kind: 'mfaCode', methods } : { kind: 'mfa', methods });
      });
    } else if (session.mfa === 'enrolment_required') {
      void startEnrolment().catch(() => setStep({ kind: 'mfa', methods: { totp: true, webauthn: keys, recovery: false } }));
    } else {
      // Whatever was read before belongs to no one now.
      cache.clear();
      status.live();
      router.replace(target as never);
    }
  };

  // Where to go afterwards, and whether a session (or one waiting for its second factor) is already open.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const target = safeNext(params.get('next'));
    setNext(target);
    const asked = params.get('organisation');
    if (asked !== null) setFind(asked);
    void (async () => {
      try {
        const session = await api.call('currentSession', {}, { attempts: 1 });
        finish(session, target);
      } catch {
        setStep(asked !== null ? { kind: 'ssoFind' } : { kind: 'email' });
      }
    })();
    // Once, when the page opens.
  }, []);

  /** A refusal that leads to another card: choosing an organisation, or its single sign-on. Anything else is said. */
  const followRefusal = async (error: unknown, via: 'password' | 'passkey'): Promise<void> => {
    if (isApiError(error) && error.code === 'auth.choose_organisation') {
      const organisations = organisationsIn(error.details);
      if (organisations.length > 0) {
        setStep({ kind: 'choose', organisations, via });
        return;
      }
    }
    if (isApiError(error) && error.code === 'auth.sso_required') {
      const slug = typeof error.details['organisationSlug'] === 'string' ? error.details['organisationSlug'] : organisation;
      if (slug !== undefined) {
        const options = await api.call('signInOptions', { query: { organisationSlug: slug } });
        setStep({ kind: 'sso', organisation: slug, options, why: 'required' });
        return;
      }
    }
    throw error;
  };

  const startSso = (slug: string, providerId: string) => {
    attempt(async () => {
      const started = await api.call('startSignInBySso', { body: { organisationSlug: slug, providerId } });
      rememberOrganisation(slug);
      // The flow is bound to this browser tab: the return page proves it is the one that started it.
      window.sessionStorage.setItem(SSO_FLOW_KEY, JSON.stringify({ binding: started.binding, next }));
      setStep({ kind: 'leaving' });
      window.location.assign(started.redirectUrl);
    });
  };

  /** The address given: its organisation's single sign-on, where its domain has one; otherwise the password. */
  const submitEmail = (event: FormEvent) => {
    event.preventDefault();
    const address = email.trim();
    if (address === '') return;
    attempt(async () => {
      const options = await api.call('signInOptions', { query: { email: address } });
      setOrganisation(options.organisationSlug ?? undefined);
      if (options.organisationSlug !== null && options.providers.length > 0) {
        if (options.ssoRequired && options.providers.length === 1) {
          startSso(options.organisationSlug, options.providers[0]!.providerId);
          return;
        }
        setStep({ kind: 'sso', organisation: options.organisationSlug, options, why: 'domain' });
        return;
      }
      setStep({ kind: 'password' });
    });
  };

  const signInWith = (slug?: string) => {
    attempt(async () => {
      try {
        const chosen = slug ?? organisation;
        const session = await api.call('signIn', { body: { email: email.trim(), password, ...(chosen === undefined ? {} : { organisationSlug: chosen }) } });
        if (chosen !== undefined) rememberOrganisation(chosen);
        setPassword('');
        finish(session);
      } catch (error) {
        await followRefusal(error, 'password');
      }
    });
  };

  const submitPassword = (event: FormEvent) => {
    event.preventDefault();
    if (password === '') return;
    signInWith();
  };

  const signInWithPasskey = (slug?: string) => {
    attempt(async () => {
      try {
        const started = await api.call('startPasskeySignIn', {});
        const response = await answerWithKey(started.options);
        const session = await api.call('verifyPasskeySignIn', {
          body: { flowId: started.flowId, response: response as never, ...(slug === undefined ? {} : { organisationSlug: slug }) },
        });
        if (slug !== undefined) rememberOrganisation(slug);
        finish(session);
      } catch (error) {
        await followRefusal(error, 'passkey');
      }
    });
  };

  const choose = (slug: string) => {
    if (step.kind !== 'choose') return;
    if (step.via === 'passkey') signInWithPasskey(slug);
    else signInWith(slug);
  };

  /** Single sign-on asked for from Sign-in options: by work address, or by the organisation's short name. */
  const submitFind = (event: FormEvent) => {
    event.preventDefault();
    const asked = find.trim().toLowerCase();
    if (asked === '') return;
    attempt(async () => {
      const options = asked.includes('@')
        ? await api.call('signInOptions', { query: { email: asked } })
        : await api.call('signInOptions', { query: { organisationSlug: asked } });
      if (options.organisationSlug === null || options.providers.length === 0) {
        throw new Error('no_sso');
      }
      if (asked.includes('@')) setEmail(asked);
      setOrganisation(options.organisationSlug);
      setStep({ kind: 'sso', organisation: options.organisationSlug, options, why: 'asked' });
    });
  };

  const verifyCode = (event: FormEvent) => {
    event.preventDefault();
    attempt(async () => {
      const digits = code.replace(/\s/g, '');
      const session = step.kind === 'enrol'
        ? await api.call('confirmTotpEnrolment', { body: { factorId: step.factorId, code: digits } })
        : step.kind === 'mfaRecovery'
          ? await api.call('verifyRecoveryCode', { body: { code: code.trim() } })
          : await api.call('verifyMfa', { body: { code: digits } });
      setCode('');
      finish(session);
    });
  };

  const verifyWithKey = () => {
    attempt(async () => {
      const started = await api.call('startSecurityKeyAssertion', {});
      const response = await answerWithKey(started.options);
      const session = await api.call('verifySecurityKeyAssertion', { body: { response: response as never } });
      finish(session);
    });
  };

  const signOut = () => {
    attempt(async () => {
      await api.call('signOut', {});
      setPassword('');
      setStep({ kind: 'email' });
    });
  };

  const failure = problem === undefined ? null : <Banner tone="danger" title="Not signed in" urgent>{problem}</Banner>;
  const who = email.trim() === '' ? undefined : { label: email.trim(), onBack: () => { setPassword(''); setOrganisation(undefined); go({ kind: 'email' }); } };
  const optionsCard = (
    <button type="button" className={styles.optionsCard} onClick={() => go({ kind: 'options' })}>
      <Icon name="key" size={20} />
      <span>Sign-in options</span>
    </button>
  );

  if (step.kind === 'checking') {
    return <EntryFrame title="Sign in" foot={null}><p className={styles.intro} role="status">Checking whether you are signed in…</p></EntryFrame>;
  }

  if (step.kind === 'leaving') {
    return <EntryFrame title="Taking you to your organisation's sign-in" foot={null}><p className={styles.intro} role="status">Opening its sign-in page…</p></EntryFrame>;
  }

  if (step.kind === 'email') {
    return (
      <EntryFrame title="Sign in" foot={null} below={optionsCard}>
        {failure}
        <form className={styles.form} onSubmit={submitEmail} noValidate>
          <TextField label="Email" type="email" name="email" autoComplete="username webauthn" required value={email}
            onChange={(e) => setEmail(e.target.value)} autoFocus placeholder="you@yourcompany.com" />
          <div className={styles.links}>
            <span>No account? <Link href="/sign-up/">Create one</Link></span>
            <Link href={hrefWith('/reset-password/', email.trim() === '' ? {} : { email: email.trim() }) as never}>Can&apos;t access your account?</Link>
          </div>
          <CardActions>
            <Button type="submit" variant="primary" pending={busy} disabled={email.trim() === ''}>Next</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  if (step.kind === 'password') {
    return (
      <EntryFrame title="Enter password" identity={who} foot={null}>
        {failure}
        <form className={styles.form} onSubmit={submitPassword} noValidate>
          {/* The address again, for the browser's password manager to pair with the password. */}
          <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
          <TextField label="Password" type="password" name="password" autoComplete="current-password" required value={password}
            onChange={(e) => setPassword(e.target.value)} autoFocus />
          <div className={styles.links}>
            <Link href={hrefWith('/reset-password/', { email: email.trim() }) as never}>Forgot your password?</Link>
            <button type="button" onClick={() => go({ kind: 'options' })}>Other ways to sign in</button>
          </div>
          <CardActions>
            <Button type="submit" variant="primary" pending={busy} disabled={password === ''}>Sign in</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  if (step.kind === 'choose') {
    return (
      <EntryFrame title="Choose an organisation" identity={who} foot={null}
        intro="You belong to more than one. Choose the one to sign in to: you can switch later from the menu at the top left.">
        {failure}
        <div className={styles.choices} role="list" aria-label="Your organisations">
          {step.organisations.map((o) => (
            <div role="listitem" key={o.slug}>
              <Choice icon="building" title={o.name} detail={o.slug} disabled={busy} onClick={() => choose(o.slug)} />
            </div>
          ))}
        </div>
      </EntryFrame>
    );
  }

  if (step.kind === 'sso') {
    const { options } = step;
    return (
      <EntryFrame title="Sign in with single sign-on" identity={who} foot={null}
        intro={step.why === 'required' ? <>Your organisation, <strong>{step.organisation}</strong>, signs in through its identity provider only.</>
          : step.why === 'domain' ? <>Your address signs in through your organisation&apos;s identity provider, <strong>{step.organisation}</strong>.</>
            : <><strong>{step.organisation}</strong> signs in through its identity provider.</>}>
        {failure}
        <div className={styles.form}>
          {options.providers.map((provider, i) => (
            <Button key={provider.providerId} variant={i === 0 ? 'primary' : 'secondary'} className={styles.wide} pending={busy && i === 0} disabled={busy}
              onClick={() => startSso(step.organisation, provider.providerId)}>
              Continue to your organisation&apos;s sign-in{options.providers.length > 1 ? ` (${provider.kind.toUpperCase()} ${i + 1})` : ''}
            </Button>
          ))}
          {!options.ssoRequired && email.trim() !== '' ? (
            <div className={styles.links}>
              <button type="button" onClick={() => go({ kind: 'password' })}>Use my password instead</button>
            </div>
          ) : null}
        </div>
      </EntryFrame>
    );
  }

  if (step.kind === 'options') {
    return (
      <EntryFrame title="Sign-in options" foot={null}>
        {failure}
        <div className={styles.choices}>
          {keys ? (
            <Choice icon="key" title="Sign in with a passkey" disabled={busy} onClick={() => signInWithPasskey()}
              detail="Your fingerprint, face, screen lock or a security key. No password needed." />
          ) : null}
          <Choice icon="building" title="Sign in with single sign-on" onClick={() => go({ kind: 'ssoFind' })}
            detail="Through your organisation's identity provider, such as Microsoft Entra ID, Google Workspace or Okta." />
          <Choice icon="lock" title="Forgot your password?" detail="Reset it with a link sent to your email."
            onClick={() => router.push(hrefWith('/reset-password/', email.trim() === '' ? {} : { email: email.trim() }) as never)} />
          <Choice icon="user" title="Sign in with your password" detail="Your email address and password."
            onClick={() => go(email.trim() === '' ? { kind: 'email' } : { kind: 'password' })} />
        </div>
        <CardActions>
          <Button onClick={() => go(email.trim() === '' ? { kind: 'email' } : { kind: 'password' })}>Back</Button>
        </CardActions>
      </EntryFrame>
    );
  }

  if (step.kind === 'ssoFind') {
    return (
      <EntryFrame title="Sign in with single sign-on" foot={null}
        intro="Your work email, or your organisation's short name in Silo, and Silo takes you to your organisation's sign-in.">
        {failure}
        <form className={styles.form} onSubmit={submitFind} noValidate>
          <TextField label="Work email or organisation" name="organisation" autoComplete="username" autoCapitalize="none" spellCheck={false} required
            value={find} onChange={(e) => setFind(e.target.value)} autoFocus placeholder="you@yourcompany.com or acme" />
          <CardActions>
            <Button onClick={() => go({ kind: 'options' })}>Back</Button>
            <Button type="submit" variant="primary" pending={busy} disabled={find.trim() === ''}>Next</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  if (step.kind === 'mfa') {
    const { methods } = step;
    return (
      <EntryFrame title="Verify your identity" identity={who} foot={null} intro="Choose a way to confirm it is you.">
        {failure}
        <div className={styles.choices}>
          {methods.totp ? (
            <Choice icon="lock" title="Use a code from your authenticator app" detail="The six digits it shows for Silo."
              onClick={() => go({ kind: 'mfaCode', methods })} />
          ) : null}
          {methods.webauthn ? (
            <Choice icon="key" title="Use a passkey or security key" detail="Your fingerprint, face, screen lock or a key you plug in." disabled={busy}
              onClick={verifyWithKey} />
          ) : null}
          {methods.recovery ? (
            <Choice icon="shield" title="Use a recovery code" detail="One of the codes you saved when you made them. Each works once."
              onClick={() => go({ kind: 'mfaRecovery', methods })} />
          ) : null}
        </div>
        <p className={styles.intro}>None of these to hand? Ask an administrator of your organisation to reset your second factor.</p>
        <CardActions>
          <Button onClick={signOut}>Sign out</Button>
        </CardActions>
      </EntryFrame>
    );
  }

  const enrolling = step.kind === 'enrol';
  const recovering = step.kind === 'mfaRecovery';
  const others = !enrolling && (step.methods.webauthn || step.methods.recovery || (recovering && step.methods.totp));
  return (
    <EntryFrame title={enrolling ? 'Set up your authenticator' : recovering ? 'Enter a recovery code' : 'Enter code'} identity={who} foot={null}
      intro={enrolling ? 'Your organisation asks for a second factor. Add Silo to an authenticator app with this key, then enter the code it shows.'
        : recovering ? 'One of the ten codes you saved. It works once.' : 'Enter the code shown for Silo in your authenticator app.'}>
      {failure}
      <form className={styles.form} onSubmit={verifyCode} noValidate>
        {enrolling ? (
          <>
            <p className={styles.secret}>{secretOf(step.otpauthUri)}</p>
            <a href={step.otpauthUri}>Open in an authenticator app on this device</a>
          </>
        ) : null}
        {recovering ? (
          <TextField label="Recovery code" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={11} required value={code}
            onChange={(e) => setCode(e.target.value)} autoFocus placeholder="abcde-23456" />
        ) : (
          <TextField label="Code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={8} required value={code}
            onChange={(e) => setCode(e.target.value)} autoFocus />
        )}
        {others && !enrolling ? (
          <div className={styles.links}>
            <button type="button" onClick={() => go({ kind: 'mfa', methods: step.methods })}>Other ways to verify</button>
          </div>
        ) : null}
        <CardActions>
          <Button onClick={signOut}>Sign out</Button>
          <Button type="submit" variant="primary" pending={busy}
            disabled={recovering ? code.replace(/[- ]/g, '').length !== 10 : code.replace(/\s/g, '').length < 6}>
            {enrolling ? 'Confirm and continue' : 'Verify'}
          </Button>
        </CardActions>
      </form>
    </EntryFrame>
  );
}
