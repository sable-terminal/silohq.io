'use client';

// The return from a provider's sign-in (spec 15.3): the cell's one OAuth callback. The state and
// code are handed to Silo once (the state is single use, so a reload never sends them again),
// then removed from the address. Signed in, the person is taken back to the page the sign-in
// started from (the connector builder's build, or the connection), told what was granted; or,
// where that is not known, shown it here with the way to the connection. A refusal stays here.

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { isApiError, type Output } from '../../api/client.api.ts';
import { Button, LinkButton } from '../../components/button.component.tsx';
import { Page } from '../../components/page.component.tsx';
import { EmptyState, ErrorMessage, ErrorState, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useData, useMutation, useQuery } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { goToSignIn, takeSignInReturn } from '../../utils/signInReturn.util.ts';

type Outcome = { ok: true; data: Output<'completeOAuthFlow'> } | { ok: false; error: unknown } | { ok: false; missing: true };

/**
 * D431: a sign-in the system refused: what it said, and whose it is to put right. The connector's (a scope it no longer
 * has, say) Silo corrects where it wrote the connector; the person's (declined, the app's ID or return address) is said
 * to them with what to change.
 */
function refusalOf(error: unknown): { connectionId: string | undefined; said: string | undefined; repairing: boolean; connector: boolean; fix: string; withheld: string[] } | undefined {
  if (!isApiError(error) || (error.code !== 'oauth.connector_refused' && error.code !== 'oauth.provider_error')) return undefined;
  const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  return {
    connectionId: text(error.details['connectionId']), said: text(error.details['said']), repairing: error.details['repairing'] === true,
    connector: error.code === 'oauth.connector_refused', fix: error.message,
    // D434: scopes the system withholds from this app until it allows them, as it named them.
    withheld: (text(error.details['withheld']) ?? '').split(' ').filter((s) => s !== ''),
  };
}

function Refused({ refusal }: { refusal: NonNullable<ReturnType<typeof refusalOf>> }) {
  const back = refusal.connectionId === undefined ? '/connect/connections/' : hrefWith('/connect/connections/', { connection: refusal.connectionId, tab: 'setup' });
  // D434: a scope it withholds, named: the person may sign in again at once without it, the records that need it left out.
  const offer = refusal.withheld.length > 0 && refusal.connectionId !== undefined;
  const connection = useQuery('getConnection', offer ? { params: { connectionId: refusal.connectionId! } } : null);
  const leaveOut = useMutation('setConnectionScopesLeftOut', { invalidates: ['getConnection', 'listConnections', 'getOAuthReadiness'] });
  const start = useMutation('startOAuthFlow');
  const without = async () => {
    const c = connection.data;
    if (c === undefined) return;
    const l = await leaveOut.run({ params: { connectionId: c.id }, body: { scopes: [...new Set([...c.scopesLeftOut, ...refusal.withheld])], version: c.version } });
    if (!l.ok) return;
    const r = await start.run({ body: { connectionId: c.id } });
    if (r.ok) goToSignIn(r.data.authorisationUrl, back);
  };
  return (
    <EmptyState icon={refusal.repairing ? 'refresh' : 'warning'} title={refusal.repairing ? 'Silo is correcting how it signs in' : 'The system refused the sign-in'}
      action={offer && connection.data !== undefined
        ? <Button variant="primary" icon="external" pending={leaveOut.pending || start.pending} blocked={leaveOut.blocked || start.blocked} onClick={() => void without()}>Sign in without {refusal.withheld.join(', ')}</Button>
        : <LinkButton href={back} variant="primary">Back to the connection</LinkButton>}
      secondary={offer && connection.data !== undefined ? <LinkButton href={back}>Back to the connection</LinkButton> : undefined}>
      {refusal.said !== undefined ? <>It said: &ldquo;{refusal.said}&rdquo;. </> : null}
      {refusal.repairing
        ? 'That is the connector\u2019s to put right, not yours: Silo is correcting it from the system\u2019s documentation, and tells you when to sign in again.'
        : refusal.fix}
      {leaveOut.error !== undefined ? <ErrorMessage error={leaveOut.error} /> : start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
    </EmptyState>
  );
}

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
    // D431: what the provider said, for Silo to tell whose a refusal is to put right.
    const description = params.get('error_description');
    // The code is single use and a credential while it lives: it leaves the address and the history at once.
    window.history.replaceState(null, '', window.location.pathname);
    if (state === null) {
      setOutcome({ ok: false, missing: true });
      return;
    }
    const back = takeSignInReturn();
    api.call('completeOAuthFlow', { body: { state, ...(code === null ? {} : { code }), ...(error === null ? {} : { error: error.slice(0, 200) }), ...(description === null ? {} : { errorDescription: description.slice(0, 2_000) }) } }).then(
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
      ) : refusalOf(outcome.error) !== undefined ? <Refused refusal={refusalOf(outcome.error)!} /> : (
        <ErrorState error={outcome.error} what="The sign-in" />
      )}
    </Page>
  );
}
