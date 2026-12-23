'use client';

// Developer Mode (ENG-722): a person's own credentials, to use Silo from code as themselves. Each does only what the
// person may do, and only in the parts of Silo its scopes name; its secret is shown once. Code exchanges the credential's
// id and secret for a short access session and sends that as a bearer token. Shown to holders of developer.use (the
// Developer role an Admin gives).

import { useMemo, useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, FormActions, TextField } from '../../components/field.component.tsx';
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
import styles from './account.view.module.css';

type Credential = Output<'listDeveloperCredentials'>['credentials'][number];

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
  { id: 'simulations', label: 'Simulations', what: 'scenarios and their runs' },
  { id: 'fde', label: 'AI FDE', what: 'engagements and their work' },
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

function MakeCredential({ onClose, onMade }: { onClose: () => void; onMade: (credential: Credential, secret: string) => void }) {
  const create = useMutation('createDeveloperCredential', { invalidates: ['listDeveloperCredentials'] });
  const [name, setName] = useState('');
  const [expiresOn, setExpiresOn] = useState(() => new Date(Date.now() + 90 * DAY_MS).toISOString().slice(0, 10));
  const [scopes, setScopes] = useState<ReadonlySet<string>>(() => new Set(DEVELOPER_AREAS.map((a) => `${a.id}:read`)));
  const toggle = (scope: string) => setScopes((was) => {
    const next = new Set(was);
    if (next.has(scope)) next.delete(scope); else next.add(scope);
    return next;
  });
  const every = (kinds: readonly ('read' | 'write')[]) => setScopes(new Set(DEVELOPER_AREAS.flatMap((a) => kinds.map((k) => `${a.id}:${k}`))));
  const latest = new Date(Date.now() + 365 * DAY_MS).toISOString().slice(0, 10);
  return (
    <Dialog open onClose={onClose} title="Make a credential" size="lg" busy={create.pending}>
      <form className={styles.enrol} onSubmit={async (e) => {
        e.preventDefault();
        const r = await create.run({ body: {
          name: name.trim(), scopes: DEVELOPER_AREAS.flatMap((a) => (['read', 'write'] as const).map((k) => `${a.id}:${k}`)).filter((s) => scopes.has(s)) as never,
          expiresAt: new Date(`${expiresOn}T23:59:59Z`).toISOString(),
        } });
        if (r.ok) onMade(r.data.credential, r.data.secret);
      }}>
        <TextField label="Name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)}
          hint="What will use it, such as Nightly export or My laptop." />
        <TextField label="Expires on" type="date" required value={expiresOn} min={new Date(Date.now() + DAY_MS).toISOString().slice(0, 10)} max={latest}
          onChange={(e) => setExpiresOn(e.target.value)} hint="It stops working at the end of that day: at most a year from now." />
        <Section title="What it may do" description="Never more than you can do yourself. Writing does not include reading: give both to do both.">
          <div className={styles.actions}>
            <Button size="sm" onClick={() => every(['read'])}>Read everything</Button>
            <Button size="sm" onClick={() => every(['read', 'write'])}>Read and change everything</Button>
            <Button size="sm" onClick={() => setScopes(new Set())}>Clear</Button>
          </div>
          <DataTable label="Scopes" rows={DEVELOPER_AREAS} rowKey={(a) => a.id} columns={[
            { id: 'area', header: 'Area', primary: true, cell: (a) => <span><strong>{a.label}</strong><br /><span className={styles.note}>{a.what}</span></span> },
            { id: 'read', header: 'Read', width: 'sm', cell: (a) => <Checkbox label="Read" checked={scopes.has(`${a.id}:read`)} onChange={() => toggle(`${a.id}:read`)} /> },
            { id: 'write', header: 'Change', width: 'sm', cell: (a) => <Checkbox label="Change" checked={scopes.has(`${a.id}:write`)} onChange={() => toggle(`${a.id}:write`)} /> },
          ]} />
        </Section>
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={create.pending} disabled={name.trim() === '' || scopes.size === 0}>Make it</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** /account/developer/: the person's own developer credentials. */
export function DeveloperCredentials() {
  const say = useToast();
  const credentials = useQuery('listDeveloperCredentials', { query: {} });
  const revoke = useMutation('revokeDeveloperCredential', { invalidates: ['listDeveloperCredentials'] });
  const rotate = useMutation('rotateDeveloperCredential', { invalidates: ['listDeveloperCredentials'] });
  const [making, setMaking] = useState(false);
  const [shown, setShown] = useState<{ credential: Credential; secret: string } | undefined>();
  const [revoking, setRevoking] = useState<Credential | undefined>();
  const [rotating, setRotating] = useState<Credential | undefined>();
  const permit = usePermit('createDeveloperCredential');
  const live = useMemo(() => (credentials.data?.credentials ?? []).filter((c) => c.status === 'active').length, [credentials.data]);
  const make = <Button variant="primary" icon="plus" blocked={permit.blocked} onClick={() => setMaking(true)}>Make a credential</Button>;
  return (
    <Page title="Developer" width="full" actions={make}
      description="Use Silo from code as yourself: scripts, notebooks, pipelines and your own tools. A credential does only what you can do, in the parts of Silo you choose, and every call is checked, approved where it must be and recorded, as in Silo itself.">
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
                { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (c) => (c.status !== 'active' ? null : (
                  <Menu label={c.name} items={[
                    { label: 'Rotate its secret', icon: 'refresh', onSelect: () => setRotating(c) },
                    { label: 'Revoke', icon: 'trash', tone: 'danger', onSelect: () => setRevoking(c) },
                  ]} renderTrigger={(x) => <IconButton {...x} size="sm" label={`${c.name} actions`} icon="more" />} />
                )) },
              ]} />
            </>
          )}
        </QueryView>
      </div>
      {making ? <MakeCredential onClose={() => setMaking(false)} onMade={(credential, secret) => {
        setMaking(false);
        setShown({ credential, secret });
        say('Credential made: copy its secret');
      }} /> : null}
      {shown !== undefined ? <SecretShown credential={shown.credential} secret={shown.secret} onClose={() => setShown(undefined)} /> : null}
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
