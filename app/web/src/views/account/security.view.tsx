'use client';

// How the person signs in: their second factors (an authenticator app, passkeys and security keys; one always remains
// once their organisation asks for one), their recovery codes (ENG-761: ten, shown once when made, each working once, for
// when the others are not to hand), and the identities from identity providers linked to their account. A passkey also
// signs them in with no password, from the sign-in page's Sign-in options.

import { useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog } from '../../components/dialog.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { Page, Panel, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { usePageContext, useWorkspace } from '../../shell/context.shell.tsx';
import { secretOf, SSO_FLOW_KEY } from '../entry/signIn.view.tsx';
import { QrCode } from '../../components/qr.component.tsx';
import styles from './account.view.module.css';
import { useAction } from '../../hooks/action.hook.ts';

type Enrolment = { factorId: string; otpauthUri: string };

export function Security() {
  const workspace = useWorkspace();
  const say = useToast();
  const factors = useQuery('listMfaFactors', {});
  const identities = useQuery('listIdentities', {});
  const slug = workspace.memberships.find((m) => m.current)?.organisationSlug;
  const providers = useQuery('signInOptions', slug === undefined ? null : { query: { organisationSlug: slug } });
  const remove = useMutation('removeMfaFactor');
  const unlink = useMutation('unlinkIdentity');
  const startTotp = useMutation('startTotpEnrolment');
  const confirmTotp = useMutation('confirmTotpEnrolment');
  const startKey = useAction('startSecurityKeyRegistration', { failures: 'toast' });
  const confirmKey = useMutation('confirmSecurityKeyRegistration');
  const link = useMutation('startSsoLink');
  const makeCodes = useMutation('makeRecoveryCodes', { invalidates: ['listMfaFactors'] });
  const [codes, setCodes] = useState<string[] | undefined>(undefined);
  const [remaking, setRemaking] = useState(false);
  const [enrolment, setEnrolment] = useState<Enrolment | undefined>(undefined);
  const [code, setCode] = useState('');
  const [removing, setRemoving] = useState<{ id: string; label: string } | undefined>(undefined);
  const [unlinking, setUnlinking] = useState<{ id: string; label: string } | undefined>(undefined);
  const [keyProblem, setKeyProblem] = useState<string | undefined>(undefined);
  usePageContext({});

  const addAuthenticator = async () => {
    const started = await startTotp.run({});
    if (started.ok) setEnrolment({ factorId: started.data.factorId, otpauthUri: started.data.otpauthUri });
  };
  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    if (enrolment === undefined) return;
    const done = await confirmTotp.run({ body: { factorId: enrolment.factorId, code: code.replace(/\s/g, '') } });
    if (done.ok) {
      setEnrolment(undefined);
      setCode('');
      factors.refetch();
      say('Authenticator app added');
    }
  };
  const addKey = async () => {
    setKeyProblem(undefined);
    const started = await startKey.run({});
    if (!started.ok) return;
    try {
      const json = PublicKeyCredential as unknown as { parseCreationOptionsFromJSON?: (options: unknown) => PublicKeyCredentialCreationOptions };
      if (json.parseCreationOptionsFromJSON === undefined) throw new Error('unsupported');
      const credential = await navigator.credentials.create({ publicKey: json.parseCreationOptionsFromJSON(started.data.options) }) as
        (PublicKeyCredential & { toJSON(): unknown }) | null;
      if (credential === null) throw new DOMException('no credential', 'NotAllowedError');
      const done = await confirmKey.run({ body: { response: credential.toJSON() as never } });
      if (done.ok) {
        factors.refetch();
        say('Passkey added: it also signs you in with no password');
      }
    } catch (error) {
      setKeyProblem(error instanceof Error && error.message === 'unsupported'
        ? 'This browser cannot register a passkey or security key here.' : 'The passkey was not added. Try again.');
    }
  };
  const linkProvider = async (providerId: string) => {
    const started = await link.run({ body: { providerId } });
    if (!started.ok) return;
    window.sessionStorage.setItem(SSO_FLOW_KEY, JSON.stringify({ binding: started.data.binding, next: '/account/security/' }));
    window.location.assign(started.data.redirectUrl);
  };

  const keys = typeof window !== 'undefined' && 'PublicKeyCredential' in window;
  const hasFactor = factors.data?.factors.some((f) => f.confirmedAt !== null) ?? false;
  const codesLeft = factors.data?.recoveryCodesLeft ?? 0;
  const linked = new Set(identities.data?.identities.map((i) => i.identityProviderId) ?? []);

  return (
    <Page title="Security" description="How you sign in: your second factors and the identities linked to your account." width="narrow">
      <Section title="Second factors" description="A code from an authenticator app, or a passkey, after your password. A passkey (your fingerprint, face, screen lock or a security key) also signs you in with no password."
        actions={<>
          <Button icon="plus" onClick={() => void addAuthenticator()} pending={startTotp.pending} blocked={startTotp.blocked}>Authenticator app</Button>
          {keys ? <Button icon="key" onClick={() => void addKey()} pending={startKey.pending || confirmKey.pending} blocked={startKey.blocked}>Passkey or security key</Button> : null}
        </>}>
        {startTotp.error !== undefined ? <ErrorMessage error={startTotp.error} /> : null}
        {keyProblem !== undefined ? <Banner tone="danger">{keyProblem}</Banner> : null}
        {confirmKey.error !== undefined ? <ErrorMessage error={confirmKey.error} /> : null}
        {enrolment !== undefined ? (
          <Panel>
            <form className={styles.enrol} onSubmit={(e) => void confirm(e)}>
              <p>Scan this with your authenticator app (such as Microsoft Authenticator or Google Authenticator), then enter the code it shows.</p>
              <QrCode value={enrolment.otpauthUri} label="QR code to add Silo to your authenticator app" />
              <p className={styles.muted}>Cannot scan? Enter this key in the app instead:</p>
              <p className={styles.secret}>{secretOf(enrolment.otpauthUri)}</p>
              <a href={enrolment.otpauthUri}>Open in an authenticator app on this device</a>
              <TextField label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={8} required value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
              {confirmTotp.error !== undefined ? <ErrorMessage error={confirmTotp.error} /> : null}
              <div className={styles.actions}>
                <Button onClick={() => setEnrolment(undefined)}>Cancel</Button>
                <Button type="submit" variant="primary" pending={confirmTotp.pending} disabled={code.replace(/\s/g, '').length < 6}>Confirm</Button>
              </div>
            </form>
          </Panel>
        ) : null}
        <QueryView query={factors} what="Your second factors" isEmpty={(d) => d.factors.length === 0}
          empty={<EmptyState icon="lock" title="No second factor yet">Add an authenticator app or a passkey.</EmptyState>}>
          {(d) => (
            <DataTable label="Second factors" rows={d.factors} rowKey={(f) => f.id} columns={[
              { id: 'kind', header: 'Factor', primary: true, cell: (f) => (f.kind === 'webauthn' ? 'Passkey or security key' : 'Authenticator app') },
              { id: 'added', header: 'Added', cell: (f) => <Time value={f.createdAt} /> },
              { id: 'used', header: 'Last used', cell: (f) => (f.lastUsedAt === null ? 'Not yet' : <Time value={f.lastUsedAt} />) },
              { id: 'remove', header: <span className="visually-hidden">Remove</span>, align: 'end', cell: (f) => (
                <Button size="sm" variant="ghost" blocked={d.factors.length === 1 ? 'Your last second factor stays: add another before removing it' : remove.blocked}
                  onClick={() => setRemoving({ id: f.id, label: f.kind === 'webauthn' ? 'this passkey' : 'this authenticator app' })}>Remove</Button>
              ) },
            ]} />
          )}
        </QueryView>
      </Section>
      <Section title="Recovery codes" description="For signing in when your authenticator or passkey is not to hand. Each works once."
        actions={hasFactor ? (
          <Button icon="key" pending={makeCodes.pending} blocked={makeCodes.blocked}
            onClick={() => (codesLeft > 0 ? setRemaking(true) : void makeCodes.run({}).then((r) => { if (r.ok) setCodes(r.data.codes); }))}>
            {codesLeft > 0 ? 'Make new codes' : 'Make recovery codes'}
          </Button>
        ) : null}>
        {makeCodes.error !== undefined ? <ErrorMessage error={makeCodes.error} /> : null}
        {codes !== undefined ? (
          <Panel>
            <div className={styles.enrol}>
              <Banner tone="warn" title="Save these now">They are shown only this once. Keep them somewhere safe, such as a password manager.</Banner>
              <ol className={styles.codes} aria-label="Your recovery codes">{codes.map((c) => <li key={c} className={styles.secret}>{c}</li>)}</ol>
              <div className={styles.actions}>
                <CopyButton value={codes.join('\n')} label="Copy all ten" />
                <Button variant="primary" onClick={() => setCodes(undefined)}>I have saved them</Button>
              </div>
            </div>
          </Panel>
        ) : (
          <p className={styles.muted}>{hasFactor
            ? codesLeft > 0 ? `${codesLeft} of your codes are unused.` : 'You have no recovery codes yet.'
            : 'Add an authenticator app or a passkey first: recovery codes stand in for them.'}</p>
        )}
      </Section>
      <Section title="Linked identities" description="Accounts at your organisation's identity providers that sign you in to Silo.">
        {link.error !== undefined ? <ErrorMessage error={link.error} /> : null}
        <QueryView query={identities} what="Your linked identities" isEmpty={(d) => d.identities.length === 0}
          empty={<EmptyState icon="link" title="None linked">You sign in with your password.</EmptyState>}>
          {(d) => (
            <DataTable label="Linked identities" rows={d.identities} rowKey={(i) => i.id} columns={[
              { id: 'issuer', header: 'Identity provider', primary: true, cell: (i) => i.issuer },
              { id: 'kind', header: 'Kind', cell: (i) => i.providerKind.toUpperCase() },
              { id: 'linked', header: 'Linked', cell: (i) => <Time value={i.linkedAt} /> },
              { id: 'unlink', header: <span className="visually-hidden">Unlink</span>, align: 'end', cell: (i) => (
                <Button size="sm" variant="ghost" blocked={unlink.blocked} onClick={() => setUnlinking({ id: i.id, label: i.issuer })}>Unlink</Button>
              ) },
            ]} />
          )}
        </QueryView>
        {(providers.data?.providers ?? []).filter((p) => !linked.has(p.providerId)).map((p) => (
          <div key={p.providerId}>
            <Button icon="link" pending={link.pending} blocked={link.blocked} onClick={() => void linkProvider(p.providerId)}>
              Link your {p.kind.toUpperCase()} account
            </Button>
          </div>
        ))}
      </Section>
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)} title="Remove this second factor?" confirmLabel="Remove" tone="danger"
        onConfirm={async () => {
          const outcome = await remove.run({ params: { factorId: removing!.id } });
          if (outcome.ok) say('Second factor removed');
          return outcome;
        }}>
        <p>You will no longer be able to use {removing?.label} to confirm it is you.</p>
      </ConfirmDialog>
      <ConfirmDialog open={remaking} onClose={() => setRemaking(false)} title="Make new recovery codes?" confirmLabel="Make new codes"
        onConfirm={async () => {
          const outcome = await makeCodes.run({});
          if (outcome.ok) setCodes(outcome.data.codes);
          return outcome;
        }}>
        <p>Your {codesLeft} unused codes stop working, and ten new ones are shown once.</p>
      </ConfirmDialog>
      <ConfirmDialog open={unlinking !== undefined} onClose={() => setUnlinking(undefined)} title="Unlink this identity?" confirmLabel="Unlink" tone="danger"
        onConfirm={async () => {
          const outcome = await unlink.run({ params: { identityId: unlinking!.id } });
          if (outcome.ok) say('Identity unlinked');
          return outcome;
        }}>
        <p>{unlinking?.label} will no longer sign you in to Silo.</p>
      </ConfirmDialog>
    </Page>
  );
}
