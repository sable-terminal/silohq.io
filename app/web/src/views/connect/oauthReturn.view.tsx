'use client';

// The return from a provider's sign-in (spec 15.3): the cell's one OAuth callback. The state and
// code are handed to Silo once (the state is single use, so a reload never sends them again),
// then removed from the address. Signed in, the person is taken back to the page the sign-in
// started from (the connector builder's build, or the connection), told what was granted; or,
// where that is not known, shown it here with the way to the connection. A refusal stays here.

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { LinkButton } from '../../components/button.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { EmptyState, ErrorState, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { takeSignInReturn } from '../../utils/signInReturn.util.ts';

type Outcome = { ok: true; data: Output<'completeOAuthFlow'> } | { ok: false; error: unknown } | { ok: false; missing: true };

export function OAuthReturn() {
  const { api } = useData();
  const router = useRouter();
  const say = useToast();
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const params = new URLSearchParams(window.location.search);
    const state = params.get('state');
    const code = params.get('code');
    const error = params.get('error');
    // The code is single use and a credential while it lives: it leaves the address and the history at once.
    window.history.replaceState(null, '', window.location.pathname);
    if (state === null) {
      setOutcome({ ok: false, missing: true });
      return;
    }
    const back = takeSignInReturn();
    api.call('completeOAuthFlow', { body: { state, ...(code === null ? {} : { code }), ...(error === null ? {} : { error: error.slice(0, 200) }) } }).then(
      (data) => {
        if (back === undefined) {
          setOutcome({ ok: true, data });
          return;
        }
        say(data.grantedScopes.length > 0 ? `Signed in. It allowed: ${data.grantedScopes.join(', ')}` : 'Signed in: the system allowed access');
        router.replace(back as never);
      },
      (e: unknown) => setOutcome({ ok: false, error: e }),
    );
  }, [api, router, say]);

  return (
    <Page title="Signing in to the system" crumbs={[{ label: 'Connections' }, { label: 'Connections', href: '/connect/connections/' }]}>
      {outcome === undefined ? <Loading label="Finishing the sign-in" /> : outcome.ok ? (
        <EmptyState icon="check" title="Signed in"
          action={<LinkButton href={hrefWith('/connect/connections/', { connection: outcome.data.connectionId, tab: 'setup' })} variant="primary">Back to the connection</LinkButton>}>
          {outcome.data.grantedScopes.length > 0 ? `It allowed: ${outcome.data.grantedScopes.join(', ')}.` : 'The system allowed access.'} Test the connection next.
        </EmptyState>
      ) : 'missing' in outcome ? (
        <EmptyState icon="warning" title="Nothing to finish" action={<LinkButton href="/connect/connections/" icon="plug">Connections</LinkButton>}>
          This address carries no sign-in. Start again from the connection's Settings and credentials.
        </EmptyState>
      ) : (
        <ErrorState error={outcome.error} what="The sign-in" />
      )}
    </Page>
  );
}
