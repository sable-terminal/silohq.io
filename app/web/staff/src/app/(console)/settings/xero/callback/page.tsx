'use client';

// Where Xero returns the member of staff who connects it (ENG-714): its answer finished once, by billing and the
// credential service, then back to Settings › Xero. Refused in Xero, or a sign-in begun elsewhere, it says so.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Banner } from '../../../../../../../src/components/banner.component.tsx';
import { Page } from '../../../../../../../src/components/page.component.tsx';
import { ErrorMessage, Loading } from '../../../../../../../src/components/states.component.tsx';
import { useToast } from '../../../../../../../src/components/toast.component.tsx';
import { staffCall } from '../../../../../staff/client.ts';
import { readAgain } from '../../../../../staff/data.ts';

/** Finished once per page load, whatever React's development double render does. */
let finishing: Promise<string> | undefined;

function finish(): Promise<string> {
  finishing ??= (async () => {
    const query = new URLSearchParams(window.location.search);
    if (query.get('error') !== null) throw new Error(`declined:${query.get('error')}`);
    const code = query.get('code');
    const state = query.get('state');
    if (code === null || state === null) throw new Error('missing');
    const connected = await staffCall('completeXeroConnection', { body: { code, state } });
    return connected.tenantName;
  })();
  return finishing;
}

export default function XeroCallback() {
  const router = useRouter();
  const say = useToast();
  const [error, setError] = useState<unknown>(undefined);
  useEffect(() => {
    finish().then((tenant) => {
      say(`Xero connected: ${tenant}.`);
      readAgain();
      router.replace('/settings/xero/');
    }, setError);
  }, [router, say]);
  const declined = error instanceof Error && error.message.startsWith('declined:');
  const missing = error instanceof Error && error.message === 'missing';
  return (
    <Page title="Connecting Xero" crumbs={[{ label: 'Settings' }, { label: 'Xero', href: '/settings/xero/' }]}>
      {error === undefined ? <Loading label="Finishing the connection" delayMs={0} />
        : declined ? <Banner tone="warn" title="Xero was not connected" action={<Link href="/settings/xero/">Back to Xero</Link>}>The sign-in was cancelled or refused in Xero. Nothing changed.</Banner>
          : missing ? <Banner tone="warn" title="Nothing to finish" action={<Link href="/settings/xero/">Back to Xero</Link>}>Start the connection from Settings › Xero.</Banner>
            : <ErrorMessage error={error} />}
    </Page>
  );
}
