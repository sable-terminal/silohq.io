'use client';

// Who may use a connection (spec 14.7, 44.4): its grants, to a person, a scope (and, unless
// said otherwise, the scopes beneath it), a role or a service principal, to read or to write,
// optionally until a date; a grant to someone suspended or removed is silenced, not deleted,
// so reinstating them restores it. And who sets the approval policy for writes through it: the
// owner, one named admin, or super admins only.

import { useMemo, useState, type FormEvent } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge } from '../../components/badge.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { Checkbox, fieldError, FormActions, RadioGroup, SelectField, Switch, TextField } from '../../components/field.component.tsx';
import { Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useBlocked, useMutation, usePermit, useQuery } from '../../data/query.data.ts';
import { useAction } from '../../hooks/action.hook.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParam } from '../../hooks/params.hook.ts';
import type { Connection } from './words.view.ts';
import styles from './connect.view.module.css';

type Grant = Output<'listConnectionGrants'>['grants'][number];
type GranteeKind = Input<'grantConnection'>['body']['grantee']['kind'];
type Authority = Connection['policyAuthority'];

const KIND: Record<GranteeKind, string> = { membership: 'A person', scope: 'A team', role: 'A role', service_principal: 'An automation' };

const AUTHORITY: Record<Authority, { label: string; hint: string }> = {
  owner_set: { label: 'Its owner', hint: 'The connection\'s owner sets who approves writes through it.' },
  delegated: { label: 'A named admin', hint: 'One admin you name sets it. Approval policies already written stay if the delegation ends.' },
  locked: { label: 'Super admins only', hint: 'Nobody else may change who approves writes through it.' },
};

/** Names for grantees: people and scopes from the directory; roles and principals when the reader may list them. */
function useGranteeNames() {
  const people = useDirectory();
  const rolesPermit = usePermit('listRoles');
  const principalsPermit = usePermit('listServicePrincipals');
  const roles = useQuery('listRoles', rolesPermit.allowed === true ? {} : null, { staleMs: 5 * 60_000 });
  const principals = useQuery('listServicePrincipals', principalsPermit.allowed === true ? {} : null, { staleMs: 5 * 60_000 });
  return useMemo(() => ({
    people,
    roles: (roles.data?.roles ?? []).filter((r) => r.retiredAt === null),
    principals: (principals.data?.servicePrincipals ?? []).filter((p) => p.revokedAt === null),
    rolesBlocked: rolesPermit.blocked?.message,
    principalsBlocked: principalsPermit.blocked?.message,
    nameOf(g: Grant): { kind: string; name: string } {
      if (g.granteeMembershipId !== null) return { kind: 'Person', name: people.nameOf(g.granteeMembershipId) };
      if (g.granteeScopeId !== null) return { kind: 'Team', name: people.scopeName(g.granteeScopeId) };
      if (g.granteeRoleId !== null) return { kind: 'Role', name: roles.data?.roles.find((r) => r.id === g.granteeRoleId)?.name ?? 'a role' };
      return { kind: 'Automation', name: principals.data?.servicePrincipals.find((p) => p.id === g.granteeServicePrincipalId)?.name ?? 'an automation' };
    },
  }), [people, roles.data, principals.data, rolesPermit.blocked, principalsPermit.blocked]);
}

function GrantDialog({ connection, open, onClose }: { connection: Connection; open: boolean; onClose: () => void }) {
  const say = useToast();
  const names = useGranteeNames();
  const grant = useMutation('grantConnection', { invalidates: ['listConnectionGrants'] });
  const [kind, setKind] = useState<GranteeKind>('membership');
  const [id, setId] = useState('');
  const [access, setAccess] = useState<'read' | 'write'>('read');
  const [descendants, setDescendants] = useState(true);
  const [until, setUntil] = useState('');
  // ENG-775: only the teams this person may give it to; a super admin, any. Beyond them, Who may use it asks a super admin.
  const held = useQuery('readMyPermissions', {}, { staleMs: 5 * 60_000 });
  const superAdmin = held.data?.superAdmin === true;
  const permitted = useQuery('listMyPermittedScopes', superAdmin ? null : { query: { permission: 'connection.grant' } });
  const grantable = new Set([...(permitted.data?.scopes ?? []).map((x) => x.id), ...(connection.owningScopeId !== undefined && connection.owningScopeId !== null ? [connection.owningScopeId] : [])]);
  const options = kind === 'membership' ? names.people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.displayName }))
    : kind === 'scope' ? names.people.scopes.filter((x) => superAdmin || grantable.has(x.id)).map((x) => ({ value: x.id, label: x.name }))
    : kind === 'role' ? names.roles.map((r) => ({ value: r.id, label: r.name }))
    : names.principals.map((p) => ({ value: p.id, label: p.name }));
  const kindBlocked = kind === 'role' ? names.rolesBlocked : kind === 'service_principal' ? names.principalsBlocked : undefined;
  const expiresAt = until === '' ? undefined : new Date(`${until}T23:59:59`).toISOString();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await grant.run({
      body: { connectionId: connection.id, grantee: { kind, id }, access, ...(kind === 'scope' ? { includeDescendants: descendants } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}) },
    });
    if (r.ok) {
      say(`${options.find((o) => o.value === id)?.label ?? 'They'} may now ${access === 'write' ? 'read and write through' : 'read'} ${connection.name}`);
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title={`Who may use ${connection.name}`} size="md" busy={grant.pending}
      description="Reading through a connection is still decided per object and field by your organisation's policies; a grant lets someone use the connection at all.">
      <form onSubmit={submit} className={styles.form}>
        <RadioGroup name="grantee-kind" label="Grant to" value={kind} onChange={(k) => {
          setKind(k);
          setId('');
        }} options={(Object.keys(KIND) as GranteeKind[]).filter((k) => k !== 'role' || superAdmin).map((k) => ({ value: k, label: KIND[k] }))} />
        <SelectField label={KIND[kind].replace(/^An? /, '').replace(/^./, (c) => c.toUpperCase())} required value={id} onChange={(e) => setId(e.target.value)}
          options={options} placeholder={kindBlocked ?? (options.length === 0 ? 'None to choose' : 'Choose')} disabled={kindBlocked !== undefined}
          error={fieldError(grant.error, 'grantee.id')} />
        {kind === 'scope' ? <Checkbox label="Include the teams beneath it" checked={descendants} onChange={() => setDescendants(!descendants)}
          hint={superAdmin ? undefined : 'Only the teams you may give it to are listed. For another team, or everyone, use Who may use it on the Overview: Silo asks a super admin for you.'} /> : null}
        <RadioGroup name="grant-access" label="Access" value={access} onChange={setAccess} options={[
          { value: 'read', label: 'Read', hint: 'Query it, as themselves.' },
          { value: 'write', label: 'Write', hint: 'Also propose Actions that change records in it, once writes are enabled.' },
        ]} />
        <TextField label="Until (optional)" type="date" value={until} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setUntil(e.target.value)}
          hint="Ends at the close of that day. Leave empty to keep it until revoked." error={fieldError(grant.error, 'expiresAt')} />
        {grant.error !== undefined && fieldError(grant.error, 'grantee.id') === undefined ? <ErrorMessage error={grant.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={grant.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={grant.pending} blocked={grant.blocked} disabled={id === ''}>Grant</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function Grants({ connection }: { connection: Connection }) {
  const say = useToast();
  const names = useGranteeNames();
  const [ended, setEnded] = useParam('ended');
  const grants = useQuery('listConnectionGrants', { query: { connectionId: connection.id, ...(ended === '1' ? { includeEnded: 'true' as const } : {}) } });
  const revoke = useMutation('revokeConnectionGrant', { invalidates: ['listConnectionGrants'] });
  const grantBlocked = useBlocked('grantConnection');
  const [granting, setGranting] = useState(false);
  const [revoking, setRevoking] = useState<Grant | undefined>(undefined);
  const live = (g: Grant) => g.revokedAt === null && (g.expiresAt === null || Date.parse(g.expiresAt) > Date.now());
  return (
    <Section title="Who may use it"
      actions={connection.status === 'revoked' ? undefined : <Button icon="plus" blocked={grantBlocked} onClick={() => setGranting(true)}>Grant access</Button>}>
      <Toolbar>
        <Checkbox label="Show ended grants" checked={ended === '1'} onChange={() => setEnded(ended === '1' ? undefined : '1')} />
      </Toolbar>
      <QueryView query={grants} what="Its grants" isEmpty={(d) => d.grants.length === 0}
        empty={<EmptyState icon="people" title="Nobody else yet">Only its owner and the admins of the team that owns it may use it. Grant access to let other people, teams or roles read through it.</EmptyState>}>
        {(d) => (
          <DataTable label="Grants" rows={d.grants} rowKey={(g) => g.id} columns={[
            { id: 'who', header: 'Who', primary: true, sortValue: (g) => names.nameOf(g).name, cell: (g) => names.nameOf(g).name },
            { id: 'kind', header: 'Kind', width: 'md', cell: (g) => `${names.nameOf(g).kind}${g.granteeScopeId !== null && g.includeDescendants ? ' and beneath' : ''}` },
            { id: 'access', header: 'Access', width: 'sm', cell: (g) => (g.access === 'write' ? <Badge tone="accent">Write</Badge> : <Badge>Read</Badge>) },
            { id: 'state', header: 'State', width: 'md', cell: (g) => (g.revokedAt !== null ? <Badge>Revoked</Badge>
              : g.silencedAt !== null ? <Badge tone="warn" title="Its holder is suspended or removed; reinstating them restores it">Silenced</Badge>
              : !live(g) ? <Badge>Expired</Badge>
              : g.expiresAt !== null ? <span>Until <Time value={g.expiresAt} /></span> : <Badge tone="ok">Active</Badge>) },
            { id: 'by', header: 'Granted', width: 'md', sortValue: (g) => g.grantedAt, cell: (g) => <span>{names.people.nameOf(g.grantedBy)}, <Time value={g.grantedAt} /></span> },
            { id: 'revoke', header: <span className="visually-hidden">Revoke</span>, width: 'sm', align: 'end', cell: (g) => (g.revokedAt === null
              ? <Button size="sm" variant="ghost" blocked={revoke.blocked} onClick={() => setRevoking(g)}>Revoke</Button> : null) },
          ]} />
        )}
      </QueryView>
      {granting ? <GrantDialog connection={connection} open onClose={() => setGranting(false)} /> : null}
      <ConfirmDialog open={revoking !== undefined} onClose={() => setRevoking(undefined)} title={`Revoke access for ${revoking === undefined ? '' : names.nameOf(revoking).name}?`}
        confirmLabel="Revoke" tone="danger" onConfirm={async () => {
          const r = await revoke.run({ params: { grantId: revoking!.id } });
          if (r.ok) say('Access revoked');
          return r;
        }}>
        <p>They can no longer use the connection. Queries already answered stay as they were.</p>
      </ConfirmDialog>
    </Section>
  );
}

function PolicyAuthorityDialog({ connection, open, onClose }: { connection: Connection; open: boolean; onClose: () => void }) {
  const say = useToast();
  const people = useDirectory();
  const set = useMutation('setConnectionPolicyAuthority', { invalidates: ['listConnections'] });
  const [mode, setMode] = useState<Authority>(connection.policyAuthority);
  const [delegate, setDelegate] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const r = await set.run({ params: { connectionId: connection.id }, body: { mode, version: connection.version, ...(mode === 'delegated' ? { delegateMembershipId: delegate } : {}) } });
    if (r.ok) {
      say('Approval policy authority changed');
      onClose();
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Who sets its approval policy" size="md" busy={set.pending}>
      <form onSubmit={submit} className={styles.form}>
        <RadioGroup name="authority" label="Set by" value={mode} onChange={setMode}
          options={(Object.keys(AUTHORITY) as Authority[]).map((a) => ({ value: a, label: AUTHORITY[a].label, hint: AUTHORITY[a].hint }))} />
        {mode === 'delegated' ? (
          <SelectField label="The admin" required value={delegate} onChange={(e) => setDelegate(e.target.value)} placeholder="Choose a person"
            options={people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.displayName }))}
            error={fieldError(set.error, 'delegateMembershipId')} />
        ) : null}
        {set.error !== undefined && fieldError(set.error, 'delegateMembershipId') === undefined ? <ErrorMessage error={set.error} /> : null}
        <FormActions>
          <Button onClick={onClose} disabled={set.pending}>Cancel</Button>
          <Button type="submit" variant="primary" pending={set.pending} blocked={set.blocked}
            disabled={(mode === 'delegated' && delegate === '') || (mode === connection.policyAuthority && mode !== 'delegated')}>Save</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function PolicyAuthority({ connection }: { connection: Connection }) {
  const blocked = useBlocked('setConnectionPolicyAuthority');
  const [changing, setChanging] = useState(false);
  return (
    <Section title="Approval policy" description="Who decides which approvals a write through this connection needs.">
      <Panel>
        <div className={styles.next}>
          <Properties columns={1} items={[['Set by', AUTHORITY[connection.policyAuthority].label]]} />
          {connection.status !== 'revoked' ? <Button blocked={blocked} onClick={() => setChanging(true)}>Change</Button> : null}
        </div>
        <p className={styles.muted}>{AUTHORITY[connection.policyAuthority].hint}</p>
      </Panel>
      {changing ? <PolicyAuthorityDialog connection={connection} open onClose={() => setChanging(false)} /> : null}
    </Section>
  );
}

/**
 * D375: who reviews the object types drafted from this system: by default whoever drafts them may
 * confirm and approve them; a super admin may ask for a second person here.
 */
function DraftReview({ connection }: { connection: Connection }) {
  const people = useDirectory();
  const set = useAction('setConnectionDraftReview', {
    invalidates: ['getConnection', 'listConnections'], failures: 'toast',
    said: (d) => (d.draftsNeedSecondReviewer ? 'A second person now reviews the object types drafted from it' : 'Whoever drafts object types from it may now approve them'),
  });
  return (
    <Section title="Object types drafted from it" description="Who reviews the object types Silo drafts from this system before people can use them.">
      <Panel>
        <div className={styles.stack} data-grow-host="">
          <Switch label="A second person must review them" checked={connection.draftsNeedSecondReviewer} blocked={set.blocked}
            hint={connection.draftsNeedSecondReviewer ? 'Someone other than whoever drafted them confirms and approves them.' : 'Whoever drafts them may confirm and approve them, or anyone else who may confirm model changes.'}
            onChange={(on) => void set.run({ params: { connectionId: connection.id }, body: { secondReviewer: on, version: connection.version } })} />
          <p className={styles.muted}>
            {connection.draftsReviewSetAt !== null ? <>Set by {people.nameOf(connection.draftsReviewSetBy)}, <Time value={connection.draftsReviewSetAt} />. </> : null}
            Only a super admin changes it.
          </p>
        </div>
      </Panel>
    </Section>
  );
}

/**
 * D381: whether Silo's AI may read the text of this system's records, to answer from what they say (an amount in a receipt
 * email). On by default; a super admin switches it off here. Each use is recorded, never the text.
 */
function AiReadsText({ connection }: { connection: Connection }) {
  const people = useDirectory();
  const set = useAction('setConnectionAiText', {
    invalidates: ['getConnection', 'listConnections'], failures: 'toast',
    said: (d) => (d.aiReadsText ? 'Silo\'s AI may now read its text to answer questions' : 'Silo\'s AI no longer reads its text: questions that need it say so'),
  });
  return (
    <Section title="Silo's AI and its text" description="Whether Silo's AI may read what this system's records say, to answer questions about it: an amount in a receipt email, an order number in a note.">
      <Panel>
        <div className={styles.stack} data-grow-host="">
          <Switch label="Silo's AI may read the text of its records" checked={connection.aiReadsText} blocked={set.blocked}
            hint={connection.aiReadsText
              ? 'For a question that needs a value written in the text, Silo sends the text of the matching records (only what the asker may see in full) to its AI model, which keeps none of it. Each use is recorded.'
              : 'Questions that need a value written in its text are answered without it, and say so. Its other properties are read as usual.'}
            onChange={(on) => void set.run({ params: { connectionId: connection.id }, body: { aiReadsText: on, version: connection.version } })} />
          <p className={styles.muted}>
            {connection.aiReadsTextSetAt !== null ? <>Set by {people.nameOf(connection.aiReadsTextSetBy)}, <Time value={connection.aiReadsTextSetAt} />. </> : null}
            Only a super admin changes it.
          </p>
        </div>
      </Panel>
    </Section>
  );
}

type SignIn = Connection['signIn'];
const SIGN_IN: Record<SignIn, { label: string; hint: string }> = {
  shared: {
    label: 'One account for everyone',
    hint: 'Someone signs in once and everyone who may use the system reads through that account. For shared records: a parts database, a CRM, a warehouse.',
  },
  per_person: {
    label: 'Each person signs in with their own',
    hint: 'Each person signs in to their own account and reads only what it holds; nobody reads through anyone else\'s. For private records: email, calendars, personal drives.',
  },
};

/**
 * D376: whose account the system is read through. One sign-in for everyone it serves, or each
 * person's own, so nobody reads another's mailbox. A super admin sets it; changing it ends every
 * sign-in held, so nobody keeps reading through an account given under the other rule.
 */
function WhoSignsIn({ connection }: { connection: Connection }) {
  const people = useDirectory();
  const blocked = useBlocked('setConnectionSignIn');
  const readiness = useQuery('getOAuthReadiness', { params: { connectionId: connection.id } });
  const [choosing, setChoosing] = useState<SignIn | undefined>(undefined);
  const set = useAction('setConnectionSignIn', {
    invalidates: ['getConnection', 'listConnections', 'getOAuthReadiness'],
    said: (d) => (d.signIn === 'per_person'
      ? 'Each person now signs in with their own account. Every earlier sign-in has ended.'
      : 'Everyone now reads through one account. Every earlier sign-in has ended: someone signs in once on Settings and credentials.'),
  });
  const viaAgent = connection.agentPoolId !== null;
  const signedIn = readiness.data?.peopleSignedIn;
  return (
    <Section title="Who signs in" description="Whose account Silo reads this system through.">
      <Panel>
        <div className={styles.stack} data-grow-host="">
          <RadioGroup name="sign-in" label="Signs in" value={connection.signIn} onChange={(mode) => { if (mode !== connection.signIn) setChoosing(mode); }}
            options={(Object.keys(SIGN_IN) as SignIn[]).map((m) => ({
              value: m, label: SIGN_IN[m].label, hint: SIGN_IN[m].hint,
              disabled: blocked !== undefined || (m === 'per_person' && viaAgent),
            }))} />
          {viaAgent ? <p className={styles.muted}>It is reached through the Silo Agent, which holds one login, so each person cannot sign in with their own.</p> : null}
          {connection.signIn === 'per_person' && signedIn !== undefined && signedIn !== null
            ? <p>{signedIn === 0 ? 'Nobody has signed in yet.' : `${signedIn} ${signedIn === 1 ? 'person has' : 'people have'} signed in with their own account.`} Each person signs in on Settings and credentials.</p>
            : null}
          <p className={styles.muted}>
            {connection.signInSetAt !== null ? <>Set by {people.nameOf(connection.signInSetBy)}, <Time value={connection.signInSetAt} />. </> : null}
            {blocked !== undefined ? blocked.message : 'Only a super admin changes it.'}
          </p>
        </div>
      </Panel>
      <ConfirmDialog open={choosing !== undefined} onClose={() => setChoosing(undefined)} tone="danger"
        title={choosing === 'per_person' ? 'Have each person sign in with their own account?' : 'Read everyone through one account?'}
        confirmLabel="Change and end every sign-in"
        onConfirm={() => set.run({ params: { connectionId: connection.id }, body: { mode: choosing!, version: connection.version } })}>
        <p>Every sign-in held for {connection.name} ends now, so nobody keeps reading through an account given under the old rule.</p>
        <p>{choosing === 'per_person'
          ? 'Until each person signs in with their own account, it reads nothing for them.'
          : 'Until someone signs in once on Settings and credentials, it reads nothing for anyone.'}</p>
      </ConfirmDialog>
    </Section>
  );
}

export function Access({ connection }: { connection: Connection }) {
  return (
    <div className={styles.stack} data-grow-host="">
      <Grants connection={connection} />
      <PolicyAuthority connection={connection} />
      {connection.status !== 'revoked' ? <WhoSignsIn connection={connection} /> : null}
      {connection.status !== 'revoked' ? <DraftReview connection={connection} /> : null}
      {connection.status !== 'revoked' ? <AiReadsText connection={connection} /> : null}
    </div>
  );
}
