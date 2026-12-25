'use client';

// The staff identity provider's answer (ENG-745): finished once, in the tab that started it, by the admin portal, which
// checks the provider's token and the strength it demands; then on to the page asked for. Refused, it says why and
// offers to start again.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Banner } from '../../../../../src/components/banner.component.tsx';
import { ErrorMessage, Loading } from '../../../../../src/components/states.component.tsx';
import { EntryFrame } from '../../../../../src/views/entry/frame.view.tsx';
import { staffCall } from '../../../staff/client.ts';
import { returnPath } from '../../../staff/shell.tsx';
import { SIGN_IN_KEY } from '../../../staff/signIn.ts';

/** Finished once per page load, whatever React's development double render does. */
let finishing: Promise<string> | undefined;

function finish(): Promise<string> {
  finishing ??= (async () => {
    const kept = window.sessionStorage.getItem(SIGN_IN_KEY);
    window.sessionStorage.removeItem(SIGN_IN_KEY);
    const started = kept === null ? undefined : JSON.parse(kept) as { binding?: unknown; next?: unknown };
    if (typeof started?.binding !== 'string') throw new Error('missing');
    await staffCall('completeStaffSignIn', { body: { callbackQuery: window.location.search.slice(1), binding: started.binding } });
    return returnPath(typeof started.next === 'string' ? started.next : null);
  })();
  return finishing;
}

export default function SignInCallback() {
  const router = useRouter();
  const [error, setError] = useState<unknown>(undefined);
  useEffect(() => {
    finish().then((next) => router.replace(next), setError);
  }, [router]);
  const missing = error instanceof Error && error.message === 'missing';
  return (
    <EntryFrame title={error === undefined ? 'Signing you in' : 'You are not signed in'}
      foot={<Link href="/sign-in/">Start again</Link>}>
      {error === undefined ? <Loading label="Checking your sign-in" delayMs={0} />
        : missing ? <Banner tone="warn" title="This sign-in was started elsewhere">Start again in this tab: a sign-in can only be finished where it began.</Banner>
          : <ErrorMessage error={error} />}
    </EntryFrame>
  );
}
