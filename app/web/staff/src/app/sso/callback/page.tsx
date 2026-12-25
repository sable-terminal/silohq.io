'use client';

// The staff identity provider's answer (ENG-745): finished once, in the tab that started it, by the admin portal, which
// checks the provider's token and the strength it demands; then on to the page asked for. Refused, it says why and
// offers to start again; someone the portal does not know yet is given their identity at the provider to pass on.
//
// Where the portal checks the security key itself (D-50, ENG-750), the provider's answer is followed by the key: one of
// the person's keys answers, or, with the enrolment code a colleague gave them, a new one is registered.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { isApiError } from '../../../../../src/api/client.api.ts';
import { Banner } from '../../../../../src/components/banner.component.tsx';
import { Button } from '../../../../../src/components/button.component.tsx';
import { CopyButton } from '../../../../../src/components/copy.component.tsx';
import { TextField } from '../../../../../src/components/field.component.tsx';
import { ErrorMessage, Loading } from '../../../../../src/components/states.component.tsx';
import { EntryFrame } from '../../../../../src/views/entry/frame.view.tsx';
import styles from '../../../../../src/views/settings/settings.view.module.css';
import { staffCall } from '../../../staff/client.ts';
import { answerWithKey, keyProblem, makeKey } from '../../../staff/keys.ts';
import type { StaffOut } from '../../../staff/routes.ts';
import { returnPath } from '../../../staff/shell.tsx';
import { SIGN_IN_KEY } from '../../../staff/signIn.ts';

type Finished = { next: string; step?: { token: string; enrol: boolean } };

/** Finished once per page load, whatever React's development double render does. */
let finishing: Promise<Finished> | undefined;

function finish(): Promise<Finished> {
  finishing ??= (async () => {
    const kept = window.sessionStorage.getItem(SIGN_IN_KEY);
    window.sessionStorage.removeItem(SIGN_IN_KEY);
    const started = kept === null ? undefined : JSON.parse(kept) as { binding?: unknown; next?: unknown };
    if (typeof started?.binding !== 'string') throw new Error('missing');
    const answer: StaffOut<'completeStaffSignIn'> = await staffCall('completeStaffSignIn', { body: { callbackQuery: window.location.search.slice(1), binding: started.binding } });
    const next = returnPath(typeof started.next === 'string' ? started.next : null);
    return 'keyStep' in answer ? { next, step: { token: answer.keyStep.token, enrol: answer.keyStep.enrol } } : { next };
  })();
  return finishing;
}

/** The provider let them in; now their security key, or a first one enrolled with a colleague's code. */
function KeyStep({ token, enrol: needsCode, next }: { token: string; enrol: boolean; next: string }) {
  const router = useRouter();
  const [enrolling, setEnrolling] = useState(needsCode);
  const [code, setCode] = useState('');
  const [name, setName] = useState('Security key');
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [error, setError] = useState<unknown>(undefined);

  const run = async (work: () => Promise<void>) => {
    setPending(true);
    setProblem(undefined);
    setError(undefined);
    try {
      await work();
      router.replace(next);
    } catch (e) {
      const said = keyProblem(e);
      if (said !== undefined) setProblem(said);
      else setError(e);
      setPending(false);
    }
  };
  const withKey = () => run(async () => {
    const started = await staffCall('startStaffKeyCheck', { body: { token } });
    await staffCall('completeStaffKeyCheck', { body: { token, response: await answerWithKey(started.options) } });
  });
  const enrolKey = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const started = await staffCall('startStaffKeyCheck', { body: { token, enrolmentCode: code.trim() } });
      await staffCall('completeStaffKeyCheck', { body: { token, response: await makeKey(started.options), name: name.trim() || 'Security key' } });
    });
  };
  const expired = isApiError(error) && error.code === 'staff.sign_in_invalid';

  return (
    <EntryFrame title={enrolling ? 'Set up your security key' : 'Use your security key'}
      intro={enrolling ? 'Enter the enrolment code a colleague who manages staff gave you, then register your security key. You will use it each time you sign in.'
        : 'Your staff identity provider has signed you in. Now touch your security key to open the staff console.'}
      foot={<Link href="/sign-in/">Start again</Link>}>
      <div className={styles.form}>
        {problem !== undefined ? <Banner tone="warn" title="The key did not answer">{problem}</Banner> : null}
        {expired ? <Banner tone="warn" title="This sign-in has expired">It lasts five minutes and is used once. <Link href="/sign-in/">Start again</Link>.</Banner>
          : error !== undefined ? <ErrorMessage error={error} /> : null}
        {enrolling ? (
          <form className={styles.form} onSubmit={enrolKey}>
            <TextField label="Enrolment code" value={code} onChange={(e) => setCode(e.target.value)} required autoComplete="one-time-code"
              hint="Four groups of five letters and numbers. It works once, and only for you." />
            <TextField label="Name for this key" value={name} onChange={(e) => setName(e.target.value)} maxLength={80}
              hint="So you can tell your keys apart, such as Blue key or Spare key." />
            <Button type="submit" variant="primary" pending={pending} disabled={code.trim().length < 20}>Register my security key</Button>
          </form>
        ) : (
          <Button variant="primary" pending={pending} onClick={() => void withKey()}>Use my security key</Button>
        )}
        {needsCode ? null : (
          <Button variant="ghost" onClick={() => { setEnrolling(!enrolling); setProblem(undefined); setError(undefined); }}>
            {enrolling ? 'I have my security key' : 'Lost your key? Enter an enrolment code'}
          </Button>
        )}
      </div>
    </EntryFrame>
  );
}

export default function SignInCallback() {
  const router = useRouter();
  const [error, setError] = useState<unknown>(undefined);
  const [step, setStep] = useState<Finished | undefined>();
  useEffect(() => {
    finish().then((done) => (done.step === undefined ? router.replace(done.next) : setStep(done)), setError);
  }, [router]);
  if (step?.step !== undefined) return <KeyStep token={step.step.token} enrol={step.step.enrol} next={step.next} />;
  const missing = error instanceof Error && error.message === 'missing';
  const unknownSubject = isApiError(error) && error.code === 'staff.sign_in_refused' && error.details['reason'] === 'unknown_operator'
    && typeof error.details['subject'] === 'string' ? error.details['subject'] : undefined;
  return (
    <EntryFrame title={error === undefined ? 'Signing you in' : 'You are not signed in'}
      foot={<Link href="/sign-in/">Start again</Link>}>
      {error === undefined ? <Loading label="Checking your sign-in" delayMs={0} />
        : missing ? <Banner tone="warn" title="This sign-in was started elsewhere">Start again in this tab: a sign-in can only be finished where it began.</Banner>
          : unknownSubject !== undefined ? (
            <Banner tone="warn" title="You are not a member of staff on this Silo yet">
              Ask a colleague who manages staff to add you in the staff console, under Staff, with your identity at the staff identity provider:
              <span className={styles.row}><code className={styles.mono}>{unknownSubject}</code><CopyButton value={unknownSubject} label="Copy your identity" /></span>
            </Banner>
          ) : <ErrorMessage error={error} />}
    </EntryFrame>
  );
}
