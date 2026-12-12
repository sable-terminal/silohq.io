'use client';

// Before you connect (D367): what the person does outside Silo first, as the connector's guide
// says (written from the system's documentation), with the values only Silo knows filled in: the
// cell's sign-in return address and the connector's scopes, each to copy. For a sign-in at a
// provider it asks the OAuth engine which application would be used; where none would (Silo's
// own serve its catalogue only: the customer registers their own), it shows the steps and a form
// to register the application here, for every connector of theirs that signs in at that server.

import { useState, type FormEvent } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { fieldError, FormActions, TextField } from '../../components/field.component.tsx';
import { Section } from '../../components/page.component.tsx';
import { ErrorMessage, Loading } from '../../components/states.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import styles from './connect.view.module.css';

type Setup = Output<'getConnectorSetup'>;

const SIGN_IN = new Set(['oauth2_code', 'oauth2_code_pkce']);

const WHOSE: Record<Output<'getOAuthReadiness'>['client'], string> = {
  connector: 'your organisation\'s application for this connector',
  server: 'your organisation\'s application for this provider',
  silo: 'Silo\'s application (a catalogue connector)',
  dynamic: 'an application Silo registers with the provider in your organisation\'s name',
  none: '',
};

function Value({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.secret}>
      <span className={styles.secretLabel}>{label}</span>
      <code className={styles.mono}>{value}</code>
      <CopyButton value={value} label={`Copy the ${label.toLowerCase()}`} />
    </div>
  );
}

/** The application the person registered with the provider, given to Silo: for every connector of theirs that signs in there. */
function RegisterApplication({ tokenOrigin }: { tokenOrigin: string }) {
  const say = useToast();
  const register = useMutation('registerOAuthClient', { invalidates: ['getOAuthReadiness', 'listOAuthClients'] });
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await register.run({ body: { tokenEndpoint: tokenOrigin, clientId: clientId.trim(), ...(secret !== '' ? { clientSecret: secret } : {}) } });
    if (r.ok) {
      setClientId('');
      setSecret('');
      say('Application registered: sign in when you are ready');
    }
  };
  return (
    <form onSubmit={submit} className={styles.form} autoComplete="off">
      <TextField label="Client ID" required maxLength={500} value={clientId} onChange={(e) => setClientId(e.target.value)} spellCheck={false}
        error={fieldError(register.error, 'clientId')} />
      <TextField label="Client secret" type="password" autoComplete="new-password" value={secret} onChange={(e) => setSecret(e.target.value)}
        hint="Sealed when saved; never shown again. Leave it empty for a public client, which signs in with PKCE." error={fieldError(register.error, 'clientSecret')} />
      {register.error !== undefined && ['clientId', 'clientSecret'].every((f) => fieldError(register.error, f) === undefined) ? <ErrorMessage error={register.error} /> : null}
      <FormActions>
        <Button type="submit" variant="primary" pending={register.pending} blocked={register.blocked} disabled={clientId.trim() === ''}>Register the application</Button>
      </FormActions>
    </form>
  );
}

/**
 * The application to make at the provider, for a sign-in no registered application serves: the
 * guide written from the documentation, the values to paste there, and the form to give Silo the
 * application's client ID and secret. In a build's steps, and in Before you connect.
 */
export function ApplicationSetup({ setup, readiness }: { setup: Setup; readiness: Output<'getOAuthReadiness'> }) {
  const scopes = setup.scopes.join(' ');
  const fill = (text: string) => text.replaceAll('{silo.redirectUri}', readiness.redirectUri).replaceAll('{silo.scopes}', scopes || 'the scopes it needs');
  return (
    <div className={styles.stack} data-grow-host="">
      {setup.guide !== null ? (
        <ol className={styles.plainList} aria-label="Steps at the provider">
          {setup.guide.steps.map((step, i) => (
            <li key={i}>
              <strong>{i + 1}. {fill(step.title)}</strong>
              <p>{fill(step.detail)}</p>
              {step.url !== null ? <a href={step.url} target="_blank" rel="noreferrer noopener">Open {new URL(step.url).host}</a> : null}
            </li>
          ))}
        </ol>
      ) : <p>Register an application with the provider, entering the return address below, then give its client ID and secret here.</p>}
      <Value label="Return address" value={readiness.redirectUri} />
      {scopes !== '' ? <Value label="Scopes" value={scopes} /> : null}
      {readiness.tokenOrigin !== null ? <RegisterApplication tokenOrigin={readiness.tokenOrigin} /> : null}
    </div>
  );
}

export function BeforeYouConnect({ connectionId, setup }: { connectionId: string; setup: Setup }) {
  const signsIn = SIGN_IN.has(setup.auth.strategy);
  const readiness = useQuery('getOAuthReadiness', signsIn ? { params: { connectionId } } : null);
  const ready = readiness.data;
  if (signsIn && ready === undefined) {
    return readiness.status === 'error' ? <ErrorMessage error={readiness.error} onRetry={readiness.refetch} /> : <Loading label="Checking how it signs in" block={false} />;
  }
  const needsApplication = signsIn && ready?.client === 'none';
  if (signsIn && !needsApplication) {
    return <p className={styles.muted}>It signs in with {WHOSE[ready!.client]}: nothing to set up first.</p>;
  }
  if (setup.guide === null && !needsApplication) return null;
  const scopes = setup.scopes.join(' ');
  // D440: the scopes only writing needs, which this connection does not ask for yet: allowed now, a token made now needs no remaking to write.
  const writing = setup.writeScopes.filter((s) => !setup.scopes.includes(s)).join(' ');
  const fill = (text: string) => text.replaceAll('{silo.redirectUri}', ready?.redirectUri ?? 'the return address below').replaceAll('{silo.scopes}', scopes || 'the scopes it needs');
  return (
    <Section title="Before you connect" description={needsApplication
      ? 'Register an application with the provider for your organisation, then give its client ID and secret here. Silo uses its own applications only for connectors in its catalogue.'
      : 'Do this outside Silo first, as the system\'s documentation describes.'}>
      <div className={styles.stack} data-grow-host="">
        {setup.guide !== null ? (
          <ol className={styles.plainList} aria-label="Steps">
            {setup.guide.steps.map((step, i) => (
              <li key={i}>
                <strong>{i + 1}. {fill(step.title)}</strong>
                <p>{fill(step.detail)}</p>
                {step.url !== null ? <a href={step.url} target="_blank" rel="noreferrer noopener">Open {new URL(step.url).host}</a> : null}
              </li>
            ))}
          </ol>
        ) : <Banner tone="info" title="No guide was written for this system">Register an application with the provider, entering the return address below, then give its client ID and secret here.</Banner>}
        {setup.guide?.source != null ? <p className={styles.muted}>From <a href={setup.guide.source} target="_blank" rel="noreferrer noopener">the system's documentation</a>.</p> : null}
        {!needsApplication && scopes !== '' ? <Value label="Scopes to allow" value={scopes} /> : null}
        {writing !== '' ? <Value label="For Silo to write as well, also allow" value={writing} /> : null}
        {needsApplication ? (
          <>
            <Value label="Return address" value={ready!.redirectUri} />
            {scopes !== '' ? <Value label="Scopes" value={scopes} /> : null}
            {ready!.tokenOrigin !== null ? <RegisterApplication tokenOrigin={ready!.tokenOrigin} /> : null}
          </>
        ) : null}
      </div>
    </Section>
  );
}
