'use client';

// Developer Mode: a person's own ways to use Silo from code and tools as themselves, for holders of developer.use (the
// Developer role an Admin gives).
// - Credentials (ENG-722): a client id and secret for a script or pipeline. Code exchanges them for a short access session.
// - Applications (ENG-723): an internal tool registered for OAuth, so people sign in to it on Silo's consent page.
// - Signed-in tools (ENG-723): each tool the person signed in to, the Silo CLI and AI tools speaking MCP among them;
//   signing one out ends its access at once.
// Each does only what the person may do, and only in the parts of Silo its scopes name; secrets are shown once.
// The organisation's controls (ENG-725) shape what a credential may be given and how long it may last; its owner may limit
// the addresses it is used from, and a credential due for rotation says by when.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton, LinkButton } from '../../components/button.component.tsx';
import { Checklist, type ChecklistStep } from '../../components/checklist.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, RadioGroup, TextArea, TextField } from '../../components/field.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { Page, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import { plural } from '../../utils/format.util.ts';
import styles from '../account/account.view.module.css';

type Credential = Output<'listDeveloperCredentials'>['credentials'][number];
type Application = Output<'listOAuthApplications'>['applications'][number];
type Grant = Output<'listOAuthGrants'>['grants'][number];

/** Each area of Silo a credential may reach, as a person would name it. */
export const DEVELOPER_AREAS: readonly { id: string; label: string; what: string }[] = [
  { id: 'model', label: 'Organisational model', what: 'object types, links, matching and lineage' },
  { id: 'query', label: 'Query and Ask', what: 'questions, plans and their answers' },
  { id: 'actions', label: 'Actions', what: 'proposing, approving and undoing changes' },
  { id: 'connections', label: 'Connections', what: 'connected systems, connectors and discovery' },
  { id: 'data_silo', label: 'Data Silo', what: 'databases, SQL, loads and exports' },
  { id: 'siloes', label: 'Siloes', what: 'captured and imported data' },
  { id: 'files', label: 'Files', what: 'files and their exports' },
  { id: 'apps', label: 'Apps and workflows', what: 'apps, workflows, canvases and Crons' },
  { id: 'workspace', label: 'Workspace', what: 'skills, work, notebooks, pipelines, reports, background jobs and notifications' },
  { id: 'simulations', label: 'Simulations', what: 'simulations and their runs' },
  { id: 'fde', label: 'AI engineer', what: 'engagements and their work' },
  { id: 'admin', label: 'Organisation', what: 'people, roles, scopes, governance and audit' },
  { id: 'billing', label: 'Billing and usage', what: 'plan, tokens and usage' },
];

const DAY_MS = 86_400_000;
const STATUS: Record<Credential['status'], { label: string; tone: 'ok' | 'warn' | 'neutral' }> = {
  active: { label: 'Active', tone: 'ok' }, expired: { label: 'Expired', tone: 'warn' }, revoked: { label: 'Revoked', tone: 'neutral' },
};

/** What a credential may do, in words: "Read everything", or the areas it reads and writes. */
function scopeSummary(scopes: readonly string[]): string {
  const reads = DEVELOPER_AREAS.filter((a) => scopes.includes(`${a.id}:read`));
  const writes = DEVELOPER_AREAS.filter((a) => scopes.includes(`${a.id}:write`));
  if (reads.length === DEVELOPER_AREAS.length && writes.length === DEVELOPER_AREAS.length) return 'Everything you can do';
  if (reads.length === DEVELOPER_AREAS.length && writes.length === 0) return 'Read everything you can see';
  const parts = [];
  if (reads.length > 0) parts.push(`reads ${reads.map((a) => a.label.toLowerCase()).join(', ')}`);
  if (writes.length > 0) parts.push(`changes ${writes.map((a) => a.label.toLowerCase()).join(', ')}`);
  const said = parts.join('; ');
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** How code exchanges a credential for an access session, then uses it: this Silo's address, this organisation. */
function exchangeExample(origin: string, organisationId: string, clientId: string): string {
  return [
    `curl -s -X POST ${origin}/api/v1/developer/sessions \\`,
    `  -H 'content-type: application/json' \\`,
    `  -d '{"organisationId":"${organisationId}","clientId":"${clientId}","clientSecret":"'"$SILO_CLIENT_SECRET"'"}'`,
    '',
    '# Then send its accessToken, for up to 15 minutes, on each call:',
    `curl -s ${origin}/api/v1/ontology -H "authorization: Bearer $ACCESS_TOKEN"`,
  ].join('\n');
}

/** The secret, shown once, with how to use it. */
function SecretShown({ credential, secret, onClose }: { credential: Credential; secret: string; onClose: () => void }) {
  const workspace = useWorkspace();
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const example = exchangeExample(origin, workspace.session.organisationId, credential.id);
  return (
    <Dialog open onClose={onClose} title={`${credential.name}: its secret`} size="md">
      <div className={styles.enrol}>
        <Banner tone="warn" title="Copy the secret now: it is shown this once">
          Keep it where your code reads secrets, never in the code itself. If it is lost, rotate it to get a new one.
        </Banner>
        <div className={styles.secret} data-testid="developer-secret">{secret}</div>
        <FormActions><CopyButton value={secret} label="Copy the secret" /></FormActions>
        <p className={styles.note}>Credential id <span className={styles.mono}>{credential.id}</span> <CopyButton value={credential.id} label="Copy the credential id" /></p>
        <p className={styles.note}>Organisation id <span className={styles.mono}>{workspace.session.organisationId}</span> <CopyButton value={workspace.session.organisationId} label="Copy the organisation id" /></p>
        <p className={styles.note}>Your code exchanges the id and secret for an access session, then sends it on each call:</p>
        <pre className={styles.code}>{example}</pre>
        <FormActions><CopyButton value={example} label="Copy the example" /><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
      </div>
    </Dialog>
  );
}

export const ALL_SCOPES = DEVELOPER_AREAS.flatMap((a) => [`${a.id}:read`, `${a.id}:write`]);

/** The scopes, in their areas' order, from a set. */
export const orderedScopes = (chosen: ReadonlySet<string>): string[] => ALL_SCOPES.filter((s) => chosen.has(s));

/** What something may do, area by area: Read and Change for each, only those allowed tickable. Writing does not include reading. */
export function ScopePicker({ value, onChange, allowed = ALL_SCOPES }: {
  value: ReadonlySet<string>; onChange: (next: ReadonlySet<string>) => void; allowed?: readonly string[];
}) {
  const areas = DEVELOPER_AREAS.filter((a) => allowed.includes(`${a.id}:read`) || allowed.includes(`${a.id}:write`));
  const toggle = (scope: string) => {
    const next = new Set(value);
    if (next.has(scope)) next.delete(scope); else next.add(scope);
    onChange(next);
  };
  const every = (kinds: readonly ('read' | 'write')[]) =>
    onChange(new Set(areas.flatMap((a) => kinds.map((k) => `${a.id}:${k}`)).filter((s) => allowed.includes(s))));
  const box = (area: typeof DEVELOPER_AREAS[number], kind: 'read' | 'write', label: string) => {
    const scope = `${area.id}:${kind}`;
    return allowed.includes(scope) ? <Checkbox label={label} checked={value.has(scope)} onChange={() => toggle(scope)} /> : <span className={styles.note}>—</span>;
  };
  return (
    <>
      <div className={styles.actions}>
        <Button size="sm" onClick={() => every(['read'])}>Read everything</Button>
        <Button size="sm" onClick={() => every(['read', 'write'])}>Read and change everything</Button>
        <Button size="sm" onClick={() => onChange(new Set())}>Clear</Button>
      </div>
      <DataTable label="Scopes" rows={areas} rowKey={(a) => a.id} columns={[
        { id: 'area', header: 'Area', primary: true, cell: (a) => <span><strong>{a.label}</strong><br /><span className={styles.note}>{a.what}</span></span> },
        { id: 'read', header: 'Read', width: 'sm', cell: (a) => box(a, 'read', 'Read') },
        { id: 'write', header: 'Change', width: 'sm', cell: (a) => box(a, 'write', 'Change') },
      ]} />
    </>
  );
}

/** Addresses as typed, one per line or separated by commas. */
const addressList = (typed: string): string[] => typed.split(/[\n,]/).map((a) => a.trim()).filter((a) => a !== '');

/** The organisation's controls for a person's credentials (ENG-725): the scopes allowed, and the longest lifetime. */
function useCredentialRules(): { allowed: readonly string[]; maxDays: number } {
  const policy = useQuery('readDeveloperPolicy', {});
  const p = policy.data?.policy;
  return { allowed: p?.scopes.credential ?? ALL_SCOPES, maxDays: Math.min(365, p?.lifetime.maxCredentialDays ?? 365) };
}

/**
 * Developer Mode's terms (ENG-731): until the person has accepted this version, the first credential or application
 * shows them with a box to tick, and making it sends the acceptance, which Silo records.
 */
function useTerms(): { needed: boolean; accepted: boolean; body: { acceptTerms?: true }; view: ReactNode } {
  const terms = useQuery('readDeveloperTerms', {});
  const [accepted, setAccepted] = useState(false);
  const needed = terms.data !== undefined && terms.data.acceptedAt === null;
  const view = needed ? (
    <div className={styles.terms} role="group" aria-label="Developer Mode's terms">
      <p className={styles.termsTitle}>Developer Mode&apos;s terms</p>
      <ul>{terms.data!.terms.map((t) => <li key={t}>{t}</li>)}</ul>
      <Checkbox label="I accept Developer Mode's terms" checked={accepted} onChange={(e) => setAccepted(e.target.checked)}
        hint="Asked once: your acceptance is recorded with the date." />
    </div>
  ) : null;
  return { needed, accepted, body: needed && accepted ? { acceptTerms: true } : {}, view };
}

function MakeCredential({ onClose, onMade }: { onClose: () => void; onMade: (credential: Credential, secret: string) => void }) {
  const create = useMutation('createDeveloperCredential', { invalidates: ['listDeveloperCredentials', 'readDeveloperTerms'] });
  const rules = useCredentialRules();
  const terms = useTerms();
  const [name, setName] = useState('');
  const [expiresOn, setExpiresOn] = useState(() => new Date(Date.now() + Math.min(90, rules.maxDays) * DAY_MS).toISOString().slice(0, 10));
  const [scopes, setScopes] = useState<ReadonlySet<string>>(() => new Set(DEVELOPER_AREAS.map((a) => `${a.id}:read`)));
  const [addresses, setAddresses] = useState('');
  // It stops at the end of the day chosen, so the last day allowed is the one whose end is within the longest lifetime.
  const latest = new Date(Date.now() + (rules.maxDays - 1) * DAY_MS).toISOString().slice(0, 10);
  // The organisation's longest lifetime arrives after the dialog opens: an expiry past it is brought within it.
  useEffect(() => { if (expiresOn > latest) setExpiresOn(latest); }, [latest, expiresOn]);
  const allowedChosen = orderedScopes(scopes).filter((s) => rules.allowed.includes(s));
  return (
    <Dialog open onClose={onClose} title="Make a credential" size="lg" busy={create.pending}>
      <form className={styles.enrol} onSubmit={async (e) => {
        e.preventDefault();
        const ipAllow = addressList(addresses);
        const r = await create.run({ body: {
          name: name.trim(), scopes: allowedChosen as never,
          expiresAt: new Date(`${expiresOn}T23:59:59Z`).toISOString(), ...(ipAllow.length > 0 ? { ipAllow } : {}), ...terms.body,
        } });
        if (r.ok) onMade(r.data.credential, r.data.secret);
      }}>
        <TextField label="Name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)}
          hint="What will use it, such as Nightly export or My laptop." />
        <TextField label="Expires on" type="date" required value={expiresOn} min={new Date(Date.now() + DAY_MS).toISOString().slice(0, 10)} max={latest}
          onChange={(e) => setExpiresOn(e.target.value)}
          hint={rules.maxDays < 365 ? `It stops working at the end of that day: your organisation allows at most ${rules.maxDays} days.` : 'It stops working at the end of that day: at most a year from now.'} />
        <Section title="What it may do" description="Never more than you can do yourself. Writing does not include reading: give both to do both.">
          {rules.allowed.length === 0
            ? <Banner tone="warn" title="Your organisation has turned personal credentials off">An admin can turn them on in Settings, Developer Mode.</Banner>
            : <ScopePicker value={scopes} onChange={setScopes} allowed={rules.allowed} />}
        </Section>
        <TextArea label="Addresses it may be used from" rows={2} value={addresses} onChange={(e) => setAddresses(e.target.value)} placeholder="203.0.113.0/24"
          hint="Optional. One per line: an IP address or a range. Empty: anywhere your organisation allows." />
        {terms.view}
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          {/* ENG-770: what holds it back is said beside it, never a silent grey button. */}
          <Button type="submit" variant="primary" pending={create.pending}
            blocked={name.trim() === '' ? 'Give it a name first' : allowedChosen.length === 0 ? 'Choose at least one thing it may do'
              : terms.needed && !terms.accepted ? 'Tick Developer Mode\'s terms, above, first' : undefined}>Make it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** The addresses a credential may be used from (ENG-725): its owner narrows it further than the organisation does. */
function CredentialAddresses({ credential, onClose }: { credential: Credential; onClose: () => void }) {
  const say = useToast();
  const update = useMutation('updateDeveloperCredential', { invalidates: ['listDeveloperCredentials'] });
  const [addresses, setAddresses] = useState(credential.ipAllow.join('\n'));
  return (
    <Dialog open onClose={onClose} title={`Where ${credential.name} may be used from`} busy={update.pending}>
      <form className={styles.enrol} onSubmit={async (e) => {
        e.preventDefault();
        const r = await update.run({ params: { credentialId: credential.id }, body: { ipAllow: addressList(addresses) } });
        if (r.ok) {
          say('Saved: it applies from the next request');
          onClose();
        }
      }}>
        <TextArea label="Addresses" rows={4} value={addresses} onChange={(e) => setAddresses(e.target.value)} placeholder="203.0.113.0/24"
          hint="One per line: an IP address or a range such as 203.0.113.0/24. Empty: anywhere your organisation allows." />
        {update.error !== undefined ? <ErrorMessage error={update.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={update.pending}>Save</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

// ----------------------------------------------------------------------------- applications (ENG-723)

const KIND: Record<Application['kind'], string> = { confidential: 'Server with a secret', public: 'App without a secret' };

/** Where a tool's people sign in, and where it redeems what they allow: this Silo's own addresses. */
function oauthAddresses(origin: string): [string, string][] {
  return [
    ['Discovery (RFC 8414)', `${origin}/.well-known/oauth-authorization-server`],
    ['Sign-in page', `${origin}/oauth/authorize/`],
    ['Token endpoint', `${origin}/api/v1/oauth/token`],
  ];
}

/** An application's client id, its secret if it has one (shown once), and Silo's addresses. */
function ApplicationShown({ application, secret, onClose }: { application: Application; secret: string | null; onClose: () => void }) {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return (
    <Dialog open onClose={onClose} title={`${application.name}: how it signs people in`} size="md">
      <div className={styles.enrol}>
        {secret !== null ? (
          <>
            <Banner tone="warn" title="Copy the secret now: it is shown this once">
              Keep it on the tool's server, never in a page or an app people install. If it is lost, rotate it to get a new one.
            </Banner>
            <div className={styles.secret} data-testid="application-secret">{secret}</div>
            <FormActions><CopyButton value={secret} label="Copy the secret" /></FormActions>
          </>
        ) : (
          <p className={styles.note}>It has no secret: it proves each sign-in with PKCE (S256), which every tool must use.</p>
        )}
        <p className={styles.note}>Client id <span className={styles.mono} data-testid="application-client-id">{application.id}</span> <CopyButton value={application.id} label="Copy the client id" /></p>
        {oauthAddresses(origin).map(([label, address]) => (
          <p key={label} className={styles.note}>{label} <span className={styles.mono}>{address}</span> <CopyButton value={address} label={`Copy the ${label.toLowerCase()}`} /></p>
        ))}
        <p className={styles.note}>
          A person signing in sees its name and what it asks for, and allows it as themselves. Each sign-in can be ended from
          their Developer page; revoking the application ends them all.
        </p>
        <FormActions><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
      </div>
    </Dialog>
  );
}

function RegisterApplication({ onClose, onMade }: { onClose: () => void; onMade: (application: Application, secret: string | null) => void }) {
  const create = useMutation('createOAuthApplication', { invalidates: ['listOAuthApplications', 'readDeveloperTerms'] });
  const terms = useTerms();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Application['kind']>('confidential');
  const [redirects, setRedirects] = useState('');
  const [scopes, setScopes] = useState<ReadonlySet<string>>(() => new Set(DEVELOPER_AREAS.map((a) => `${a.id}:read`)));
  const lines = redirects.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  return (
    <Dialog open onClose={onClose} title="Register an application" size="lg" busy={create.pending}>
      <form className={styles.enrol} onSubmit={async (e) => {
        e.preventDefault();
        const r = await create.run({ body: { name: name.trim(), kind, redirectUris: lines, scopes: orderedScopes(scopes) as never, ...terms.body } });
        if (r.ok) onMade(r.data.application, r.data.secret);
      }}>
        <TextField label="Name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)}
          hint="People see this name when they sign in to it, so make it the one they know." />
        <RadioGroup label="What kind of tool it is" name="application-kind" value={kind} onChange={setKind} options={[
          { value: 'confidential', label: 'A server that can keep a secret', hint: 'A web service or back end: it gets a secret as well as PKCE.' },
          { value: 'public', label: 'An app on people\'s own computers', hint: 'A desktop or command-line program: no secret, PKCE only.' },
        ]} />
        <TextArea label="Where it sends people back" required rows={3} value={redirects} onChange={(e) => setRedirects(e.target.value)}
          hint="One address a line: https, a loopback address such as http://127.0.0.1/callback (any port), or the app's own scheme such as com.example.tool:/callback." />
        <Section title="The most it may ask for" description="A person may allow less, and never more than they can do themselves.">
          <ScopePicker value={scopes} onChange={setScopes} />
        </Section>
        {terms.view}
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={create.pending}
            blocked={name.trim() === '' ? 'Give it a name first' : lines.length === 0 ? 'Give at least one address it returns to'
              : scopes.size === 0 ? 'Choose at least one thing it may ask for' : terms.needed && !terms.accepted ? 'Tick Developer Mode\'s terms, above, first' : undefined}>Register it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function Applications() {
  const say = useToast();
  const applications = useQuery('listOAuthApplications', { query: {} });
  const revoke = useMutation('revokeOAuthApplication', { invalidates: ['listOAuthApplications', 'listOAuthGrants'] });
  const rotate = useMutation('rotateOAuthApplicationSecret', { invalidates: ['listOAuthApplications'] });
  const permit = usePermit('createOAuthApplication');
  const [registering, setRegistering] = useState(false);
  const [shown, setShown] = useState<{ application: Application; secret: string | null } | undefined>();
  const [revoking, setRevoking] = useState<Application | undefined>();
  const [rotating, setRotating] = useState<Application | undefined>();
  const register = <Button icon="plus" blocked={permit.blocked} onClick={() => setRegistering(true)}>Register an application</Button>;
  return (
    <Section title="Applications" actions={register}
      description="Internal tools people sign in to as themselves, on Silo's own page, with OAuth 2.0. Register one to get its client id.">
      {rotate.error !== undefined ? <ErrorMessage error={rotate.error} /> : null}
      <QueryView query={applications} what="Your applications" isEmpty={(d) => d.applications.length === 0}
        empty={<p className={styles.note}>None yet. The Silo CLI and AI tools that speak MCP need none: they sign in by themselves.</p>}>
        {(d) => (
          <DataTable label="Your applications" rows={d.applications} rowKey={(a) => a.id} columns={[
            { id: 'name', header: 'Name', primary: true, cell: (a) => a.name },
            { id: 'kind', header: 'Kind', width: 'sm', cell: (a) => KIND[a.kind] },
            { id: 'scopes', header: 'May ask for', cell: (a) => scopeSummary(a.scopes) },
            { id: 'status', header: 'Status', width: 'sm', cell: (a) => <Badge tone={a.status === 'active' ? 'ok' : 'neutral'}>{a.status === 'active' ? 'Active' : 'Revoked'}</Badge> },
            { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (a) => (a.status !== 'active' ? null : (
              <Menu label={a.name} items={[
                { label: 'How it signs people in', icon: 'info', onSelect: () => setShown({ application: a, secret: null }) },
                ...(a.kind === 'confidential' ? [{ label: 'Rotate its secret', icon: 'refresh' as const, onSelect: () => setRotating(a) }] : []),
                { label: 'Revoke', icon: 'trash', tone: 'danger', onSelect: () => setRevoking(a) },
              ]} renderTrigger={(x) => <IconButton {...x} size="sm" label={`${a.name} actions`} icon="more" />} />
            )) },
          ]} />
        )}
      </QueryView>
      {registering ? <RegisterApplication onClose={() => setRegistering(false)} onMade={(application, secret) => {
        setRegistering(false);
        setShown({ application, secret });
        say('Application registered');
      }} /> : null}
      {shown !== undefined ? <ApplicationShown application={shown.application} secret={shown.secret} onClose={() => setShown(undefined)} /> : null}
      <ConfirmDialog open={rotating !== undefined} onClose={() => setRotating(undefined)} title={`Rotate the secret of ${rotating?.name ?? 'the application'}?`}
        confirmLabel="Rotate" onConfirm={() => rotate.run({ params: { applicationId: rotating!.id } }).then((r) => {
          if (r.ok) {
            setShown({ application: r.data.application, secret: r.data.secret });
            say('Rotated: the old secret no longer works');
          }
          return r;
        })}>
        <p>You get a new secret, shown once, to put on the tool's server. The old one stops at once; people stay signed in.</p>
      </ConfirmDialog>
      <ConfirmDialog open={revoking !== undefined} onClose={() => setRevoking(undefined)} title={`Revoke ${revoking?.name ?? 'the application'}?`}
        confirmLabel="Revoke" tone="danger" onConfirm={() => revoke.run({ params: { applicationId: revoking!.id } }).then((r) => {
          if (r.ok) say('Revoked: everyone signed in to it is signed out');
          return r;
        })}>
        <p>No one can sign in to it any more, and everyone signed in to it is signed out at once. This cannot be undone.</p>
      </ConfirmDialog>
    </Section>
  );
}

// ----------------------------------------------------------------------------- signed-in tools (ENG-723)

const CLIENT_KIND: Record<Grant['clientKind'], string> = {
  application: 'Your organisation\'s application', first_party: 'Silo\'s own', registered: 'Registered itself',
};
const ENDED: Record<NonNullable<Grant['revokedReason']>, string> = {
  revoked: 'Signed out', refresh_reused: 'Ended: a token was used twice', code_reused: 'Ended: a sign-in code was used twice',
  application_revoked: 'Ended: the application was revoked',
};

function SignedInTools() {
  const say = useToast();
  const grants = useQuery('listOAuthGrants', { query: {} });
  const revoke = useMutation('revokeOAuthGrant', { invalidates: ['listOAuthGrants'] });
  const [ending, setEnding] = useState<Grant | undefined>();
  return (
    <Section title="Signed-in tools" description="Tools you signed in to as yourself: the Silo CLI, AI tools speaking MCP, and your organisation's applications.">
      <QueryView query={grants} what="Your signed-in tools" isEmpty={(d) => d.grants.length === 0}
        empty={<p className={styles.note}>None yet. When a tool sends you to Silo to sign in, it appears here once you allow it.</p>}>
        {(d) => (
          <DataTable label="Your signed-in tools" rows={d.grants} rowKey={(g) => g.id} columns={[
            { id: 'name', header: 'Tool', primary: true, cell: (g) => <span>{g.clientName}<br /><span className={styles.note}>{CLIENT_KIND[g.clientKind]}</span></span> },
            { id: 'scopes', header: 'May', cell: (g) => scopeSummary(g.scopes) },
            { id: 'status', header: 'Status', width: 'sm', cell: (g) => (g.status === 'active' ? <Badge tone="ok">Signed in</Badge>
              : <Badge tone="neutral">{g.revokedReason !== null ? ENDED[g.revokedReason] : 'Expired'}</Badge>) },
            { id: 'used', header: 'Last used', width: 'sm', cell: (g) => (g.lastUsedAt === null ? 'Never' : <Time value={g.lastUsedAt} />) },
            { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (g) => (g.status !== 'active' ? null : (
              <Button size="sm" onClick={() => setEnding(g)}>Sign it out</Button>
            )) },
          ]} />
        )}
      </QueryView>
      <ConfirmDialog open={ending !== undefined} onClose={() => setEnding(undefined)} title={`Sign ${ending?.clientName ?? 'the tool'} out?`}
        confirmLabel="Sign it out" tone="danger" onConfirm={() => revoke.run({ params: { grantId: ending!.id } }).then((r) => {
          if (r.ok) say('Signed out: it can no longer use Silo as you');
          return r;
        })}>
        <p>It stops being able to use Silo as you at once. To use it again, sign in to it again.</p>
      </ConfirmDialog>
    </Section>
  );
}

/** Developer › Credentials and tools: the person's own developer credentials, applications and signed-in tools. */
/** Where the API is described: the OpenAPI document generated from Silo's own routes, and every error code (ENG-724). */
function Reference() {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return (
    <Section title="Reference" description="What you can call, generated from the routes Silo itself serves, so it is always current.">
      <ul className={styles.references}>
        <li>
          <a href="/api/v1/openapi.json" className={styles.mono}>/api/v1/openapi.json</a>
          <span>The OpenAPI 3.1 specification: every route a credential can call, with its scope, inputs and outputs. Generate a client from it, or load it into an API tool.</span>
          <CopyButton value={`${origin}/api/v1/openapi.json`} label="Copy its address" />
        </li>
        <li>
          <a href="/api/v1/error-codes.json" className={styles.mono}>/api/v1/error-codes.json</a>
          <span>Every code Silo answers with, and the HTTP status each kind of error has. Each answer also says how many requests you have left (RateLimit headers).</span>
        </li>
      </ul>
    </Section>
  );
}

/** Silo's SDKs (ENG-728), generated from the same specification by this Silo, so each has every route the Reference lists. */
const SDKS = [
  { language: 'typescript', name: 'TypeScript and JavaScript', what: 'One file, silo.ts, and silo.js for JavaScript: fetch and no dependencies, for Node 20 or later, Deno, Bun or a browser.' },
  { language: 'python', name: 'Python', what: 'The standard library only, Python 3.9 or later: install the folder with pip, or put silo beside your code.' },
  { language: 'go', name: 'Go', what: 'The standard library only, Go 1.23 or later: the module silohq.io/sdk/silo, which Silo\'s CLI is built on.' },
  { language: 'rust', name: 'Rust', what: 'Blocking calls over reqwest and serde, or over a transport of your own.' },
] as const;

/** One build of Silo's CLI this Silo serves (ENG-729): GET /api/v1/cli lists them. */
interface CliBuild {
  platform: string; name: string; file: string; bytes: number; sha256: string;
  /** Signed when it was built (ENG-740, D-43): Developer ID on macOS, notarised by Apple; Authenticode on Windows. */
  signed?: boolean; notarised?: boolean;
}

/** The platform this browser most likely runs on, to list its build first (a browser cannot always tell, so nothing is claimed). */
function thisPlatform(): string | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const ua = navigator.userAgent;
  if (/Windows/.test(ua)) return 'windows-amd64';
  if (/Mac OS X|Macintosh/.test(ua)) return 'darwin-arm64';
  if (/Linux/.test(ua)) return /aarch64|arm64/.test(ua) ? 'linux-arm64' : 'linux-amd64';
  return undefined;
}

/** Silo's CLI (ENG-729): the builds this Silo serves, then how to sign in to this Silo from it. */
function Cli() {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const [builds, setBuilds] = useState<CliBuild[] | undefined>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    fetch('/api/v1/cli').then(async (res) => {
      const body = res.ok ? await res.json() as { builds: CliBuild[] } : { builds: [] };
      if (live) setBuilds(body.builds);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  const mine = thisPlatform();
  const ordered = [...(builds ?? [])].sort((a, b) => Number(b.platform === mine) - Number(a.platform === mine));
  return (
    <Section id="tools" title="Silo CLI" description="Silo from the command line, as you: sign in once in your browser, then call any route above, or use its commands for what people do most. It does only what you can do here.">
      {failed ? <ErrorMessage error={new Error('The list of downloads could not be read. Try again in a moment.')} /> : null}
      {builds !== undefined && builds.length === 0 ? (
        <Banner tone="info" title="The CLI has not been built on this Silo">Ask whoever runs this Silo to build it; until then, every route is in the SDKs above.</Banner>
      ) : null}
      {ordered.length > 0 ? (
        <ul className={styles.references}>
          {ordered.map((build) => (
            <li key={build.platform}>
              <span className={styles.buildName}>
                <a href={`/api/v1/cli/${build.platform}`} download={build.file}>{build.name}</a>
                {build.platform.startsWith('linux') ? null : build.signed === true
                  ? <Badge tone="ok">{build.notarised === true ? 'Signed and notarised' : 'Signed'}</Badge>
                  : <Badge tone="neutral" title="Check its SHA-256 before running it">Not signed yet</Badge>}
              </span>
              <span>SHA-256 <span className={styles.mono}>{build.sha256.slice(0, 16)}…</span></span>
              <CopyButton value={build.sha256} label="Copy its SHA-256" />
            </li>
          ))}
        </ul>
      ) : null}
      {ordered.length > 0 ? (
        <div className={styles.cliSteps}>
          <p>Then sign in to this Silo:</p>
          <div className={styles.command}>
            <code className={styles.mono}>silo login {origin}</code>
            <CopyButton value={`silo login ${origin}`} label="Copy the command" />
          </div>
          <p className={styles.note}>On a Mac or Linux, make the download runnable first: <code className={styles.mono}>chmod +x ./silo</code>.{ordered.some((b) => b.platform.startsWith('darwin') && b.notarised !== true) ? <> On a Mac, the first time you run a build that is not notarised, macOS may say it cannot check the download: run <code className={styles.mono}>xattr -d com.apple.quarantine ./silo</code>, or open it from Finder with Control-click, Open.</> : null} With no browser on the machine, add <code className={styles.mono}>--device</code> for a code to enter instead.</p>
        </div>
      ) : null}
    </Section>
  );
}

function Sdks() {
  return (
    <Section title="SDKs" description="A client for every route, typed, that signs in, renews its token, waits and tries again when Silo is busy, and pages for you. Made by this Silo from its own specification: download again after Silo is updated.">
      <ul className={styles.references}>
        {SDKS.map((sdk) => (
          <li key={sdk.language}>
            <a href={`/api/v1/sdks/${sdk.language}`} download>{sdk.name}</a>
            <span>{sdk.what}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/**
 * Getting started (ENG-730): what to do first, the next step marked. The two steps every developer takes are a credential
 * and a first call from code (its request history shows it); an SDK or the CLI, and a webhook, are optional.
 */
function GettingStarted({ live, onMake, blocked }: { live: number; onMake: () => void; blocked: ReturnType<typeof usePermit>['blocked'] }) {
  const requests = useQuery('listDeveloperRequests', { query: { limit: 1 } });
  const webhooks = useQuery('listWebhooks', { query: {} });
  const called = (requests.data?.requests.length ?? 0) > 0;
  const hooked = (webhooks.data?.webhooks.length ?? 0) > 0;
  const steps: ChecklistStep[] = [
    {
      id: 'credential', title: 'Make a credential', state: live > 0 ? 'done' : 'todo',
      detail: live > 0 ? `You have ${plural(live, 'credential')} that can be used.` : 'A client id and secret, choosing what it may read and change. Its secret is shown once.',
      ...(live > 0 ? {} : { action: <Button size="sm" variant="primary" icon="plus" blocked={blocked} onClick={onMake}>Make a credential</Button> }),
    },
    {
      id: 'call', title: 'Make your first call from code', state: called ? 'done' : live > 0 ? 'todo' : 'waiting',
      detail: called ? 'Your requests are in Usage.' : 'Find an operation in the API explorer, try it here, then copy its code and run it with your credential.',
      action: <LinkButton size="sm" variant={called || live === 0 ? 'secondary' : 'primary'} href="/developer/api-explorer/" icon="search">Open the API explorer</LinkButton>,
    },
    {
      id: 'tools', title: 'Get an SDK or the CLI', state: 'optional',
      detail: 'In Credentials and tools: the Silo CLI and an SDK for TypeScript, Python, Go or Rust, already pointed at this Silo. The code examples show the common tasks in each.',
      action: <><LinkButton size="sm" href="/developer/credentials/#tools" icon="download">Get the CLI or an SDK</LinkButton>{' '}<LinkButton size="sm" href="/developer/code-examples/" icon="code">See the code examples</LinkButton></>,
    },
    {
      id: 'webhook', title: 'Hear about changes with a webhook', state: hooked ? 'done' : 'optional',
      detail: hooked ? 'You have a webhook.' : 'Silo posts each event you choose to your address, signed, so your code can act on it.',
      action: <LinkButton size="sm" href="/developer/webhooks/" icon="send">Set up a webhook</LinkButton>,
    },
  ];
  return (
    <Section title="Getting started" description="What to do first, the next step marked."
      actions={<LinkButton size="sm" href="/developer/docs/" icon="help">Read the getting started guide</LinkButton>}>
      <Checklist label="Getting started with Developer Mode" steps={steps} />
    </Section>
  );
}

/** Developer › Getting started (D-45 a): what Developer Mode is, and the checklist, the next step marked. */
export function DeveloperStart() {
  const say = useToast();
  const credentials = useQuery('listDeveloperCredentials', { query: {} });
  const permit = usePermit('createDeveloperCredential');
  const [making, setMaking] = useState(false);
  const [shown, setShown] = useState<{ credential: Credential; secret: string } | undefined>();
  const live = useMemo(() => (credentials.data?.credentials ?? []).filter((c) => c.status === 'active').length, [credentials.data]);
  return (
    <Page title="Developer" width="full"
      description="Use Silo from code and tools as yourself: scripts, pipelines, your organisation's tools, the Silo CLI and AI tools. Each does only what you can do, in the parts of Silo you choose, and every call is checked, approved where it must be and recorded, as in Silo itself. Developer Mode is for your organisation's own use: not for building products or services for others on Silo.">
      <GettingStarted live={live} onMake={() => setMaking(true)} blocked={permit.blocked} />
      {making ? <MakeCredential onClose={() => setMaking(false)} onMade={(credential, secret) => {
        setMaking(false);
        setShown({ credential, secret });
        say('Credential made: copy its secret');
      }} /> : null}
      {shown !== undefined ? <SecretShown credential={shown.credential} secret={shown.secret} onClose={() => setShown(undefined)} /> : null}
    </Page>
  );
}

export function DeveloperCredentials() {
  const say = useToast();
  const credentials = useQuery('listDeveloperCredentials', { query: {} });
  const revoke = useMutation('revokeDeveloperCredential', { invalidates: ['listDeveloperCredentials'] });
  const rotate = useMutation('rotateDeveloperCredential', { invalidates: ['listDeveloperCredentials'] });
  const [making, setMaking] = useState(false);
  const [shown, setShown] = useState<{ credential: Credential; secret: string } | undefined>();
  const [revoking, setRevoking] = useState<Credential | undefined>();
  const [rotating, setRotating] = useState<Credential | undefined>();
  const [placing, setPlacing] = useState<Credential | undefined>();
  const permit = usePermit('createDeveloperCredential');
  const live = useMemo(() => (credentials.data?.credentials ?? []).filter((c) => c.status === 'active').length, [credentials.data]);
  const make = <Button icon="plus" blocked={permit.blocked} onClick={() => setMaking(true)}>Make a credential</Button>;
  return (
    <Page title="Credentials and tools" width="full"
      description="Credentials, applications and signed-in tools act as you: each does only what you can do, in the parts of Silo you choose, and every call is checked, approved where it must be and recorded, as in Silo itself.">
      <Section title="Credentials" actions={make} description="A client id and secret for a script, notebook or pipeline that runs without you.">
        <div className={styles.enrol}>
          {rotate.error !== undefined ? <ErrorMessage error={rotate.error} /> : null}
          <QueryView query={credentials} what="Your credentials" isEmpty={(d) => d.credentials.length === 0}
            empty={(
              <Banner tone="info" title="Next: make your first credential" action={<Button size="sm" variant="primary" icon="plus" onClick={() => setMaking(true)}>Make a credential</Button>}>
                Name it after what will use it and choose what it may do. You will see its secret once, with how to use it.
              </Banner>
            )}>
            {(d) => (
              <>
                <p className={styles.note}>{plural(live, 'credential')} working. Each stops when it expires or you revoke it, and if you leave the organisation or lose the Developer role.</p>
                <DataTable label="Your credentials" rows={d.credentials} rowKey={(c) => c.id} columns={[
                  { id: 'name', header: 'Name', primary: true, cell: (c) => c.name },
                  { id: 'scopes', header: 'May', cell: (c) => scopeSummary(c.scopes) },
                  { id: 'status', header: 'Status', width: 'sm', cell: (c) => <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge> },
                  { id: 'used', header: 'Last used', width: 'sm', cell: (c) => (c.lastUsedAt === null ? 'Never' : <Time value={c.lastUsedAt} />) },
                  { id: 'expires', header: 'Expires', width: 'sm', cell: (c) => <Time value={c.expiresAt} /> },
                  { id: 'rotate', header: 'Rotate by', width: 'sm', cell: (c) => (c.rotationDueAt === null ? '—' : Date.parse(c.rotationDueAt) <= Date.now()
                    ? <Badge tone="warn">Overdue: rotate it</Badge> : <Time value={c.rotationDueAt} />) },
                  { id: 'where', header: 'From', width: 'sm', cell: (c) => (c.ipAllow.length === 0 ? 'Anywhere allowed' : plural(c.ipAllow.length, 'address range')) },
                  { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (c) => (c.status !== 'active' ? null : (
                    <Menu label={c.name} items={[
                      { label: 'Rotate its secret', icon: 'refresh', onSelect: () => setRotating(c) },
                      { label: 'Where it may be used from', icon: 'globe', onSelect: () => setPlacing(c) },
                      { label: 'See its requests', icon: 'chart', href: `/developer/usage/?subject=c:${c.id}` },
                      { label: 'Revoke', icon: 'trash', tone: 'danger', onSelect: () => setRevoking(c) },
                    ]} renderTrigger={(x) => <IconButton {...x} size="sm" label={`${c.name} actions`} icon="more" />} />
                  )) },
                ]} />
              </>
            )}
          </QueryView>
        </div>
      </Section>
      <Applications />
      <SignedInTools />
      <Cli />
      <Sdks />
      <Reference />
      {making ? <MakeCredential onClose={() => setMaking(false)} onMade={(credential, secret) => {
        setMaking(false);
        setShown({ credential, secret });
        say('Credential made: copy its secret');
      }} /> : null}
      {shown !== undefined ? <SecretShown credential={shown.credential} secret={shown.secret} onClose={() => setShown(undefined)} /> : null}
      {placing !== undefined ? <CredentialAddresses credential={placing} onClose={() => setPlacing(undefined)} /> : null}
      <ConfirmDialog open={rotating !== undefined} onClose={() => setRotating(undefined)} title={`Rotate the secret of ${rotating?.name ?? 'the credential'}?`}
        confirmLabel="Rotate" onConfirm={() => rotate.run({ params: { credentialId: rotating!.id } }).then((r) => {
          if (r.ok) {
            setShown({ credential: r.data.credential, secret: r.data.secret });
            say('Rotated: the old secret no longer works');
          }
          return r;
        })}>
        <p>You get a new secret, shown once. The old one stops working at once, and so does anything still using it.</p>
      </ConfirmDialog>
      <ConfirmDialog open={revoking !== undefined} onClose={() => setRevoking(undefined)} title={`Revoke ${revoking?.name ?? 'the credential'}?`}
        confirmLabel="Revoke" tone="danger" onConfirm={() => revoke.run({ params: { credentialId: revoking!.id } }).then((r) => {
          if (r.ok) say('Revoked: it no longer works');
          return r;
        })}>
        <p>It stops working at once, and anything using it fails from now on. This cannot be undone: make a new credential instead.</p>
      </ConfirmDialog>
    </Page>
  );
}
