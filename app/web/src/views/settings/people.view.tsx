'use client';

// People (spec 55.7, 56.4, 56.8): the organisation's members by name and address, their status
// and scopes; an invitation by email with a role and a scope; suspension silences every grant
// without revoking it, reinstatement restores what was silenced, removal takes the member out and
// hands what they owned to the administrator above them. A member's roles are granted and revoked
// within the administrator's own subtree. Seats: who holds one, the pools allocated to scopes, and
// more bought.

import Link from 'next/link';
import { useState } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Badge, type Tone } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button, IconButton } from '../../components/button.component.tsx';
import { ConfirmDialog, Dialog } from '../../components/dialog.component.tsx';
import { FormActions, SelectField, TextField } from '../../components/field.component.tsx';
import { Menu } from '../../components/menu.component.tsx';
import { Page, Panel, Properties, Section } from '../../components/page.component.tsx';
import { QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { type TabDef, TabPanel, Tabs, useTab } from '../../components/tabs.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import { formatNumber, humanise, plural } from '../../utils/format.util.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { idFrom } from '../studio/kit.view.tsx';
import { TheirModelTables } from '../account/model.view.tsx';
import styles from './settings.view.module.css';

type Member = Output<'listMembers'>['members'][number];
const crumbs = [{ label: 'Settings', href: '/settings/' }];
const STATUS: Record<Member['status'], { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'ok' }, invited: { label: 'Invited', tone: 'info' }, suspended: { label: 'Suspended', tone: 'warn' }, removed: { label: 'Removed', tone: 'neutral' },
};
const WHO: TabDef<'current' | 'removed'>[] = [{ id: 'current', label: 'Current' }, { id: 'removed', label: 'Removed' }];
/** What each built-in role lets a person do, said where a role is chosen. */
export const ROLE_HINT: Record<string, string> = {
  'Super admin': 'Everything, everywhere: sign-in, security, markings, billing and every setting. Keep it to two or three people.',
  Admin: 'Runs a team: invites and suspends its people, connects and models its systems, manages its agents, apps and Siloes, and reads its audit log. Given with no team, they run the whole organisation.',
  Member: 'Uses Silo: searches, asks, opens apps, builds their own and proposes changes, within the systems they are given.',
  'Security reviewer': 'Reads and exports the audit log and lineage, and sees the AI engineer\'s work. Changes nothing; give Member as well for everyday use.',
  Billing: 'Manages the plan, invoices, tokens and seats, and nothing else.',
  'Physical operations': 'Approves Actions that move physical equipment. Give Member as well for everyday use.',
  Developer: 'Uses Silo from code as themselves, with credentials that do only what they can (the Developer area). Give Member as well for everyday use.',
};
type Invitation = Output<'listInvitations'>['invitations'][number];

/** What joining with a role in a team gives (ENG-777): Member across the organisation, and the role in the team alone. */
function joining(role: string | undefined, team: string | undefined): string {
  if (team === undefined) return role === undefined ? '' : `They hold ${role} across the whole organisation.`;
  if (role === 'Member') return `They join ${team} and are a Member of the whole organisation.`;
  return `They join ${team}, hold ${role ?? 'that role'} there and in the teams beneath it, and are a Member everywhere else.`;
}

/** /settings/people/: members and invitations; a member's roles in a drawer (?member=). */
export function Members() {
  const say = useToast();
  const [params, set] = useParams();
  const [who, setWho] = useTab(WHO, 'who');
  const members = useQuery('listMembers', { query: {} });
  const scopes = useQuery('listScopes', { query: {} });
  const roles = useQuery('listRoles', {});
  const suspend = useMutation('suspendMember', { invalidates: ['listMembers', 'readDirectory'] });
  const reinstate = useMutation('reinstateMember', { invalidates: ['listMembers', 'readDirectory'] });
  const remove = useMutation('removeMember', { invalidates: ['listMembers', 'readDirectory'] });
  const invite = useMutation('createInvitation', { invalidates: ['listMembers', 'listInvitations'] });
  const workspace = useWorkspace();
  const me = workspace.session.membershipId;
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [scopeId, setScopeId] = useState('');
  const [removing, setRemoving] = useState<Member | undefined>();
  const scopeName = (id: string) => scopes.data?.scopes.find((s) => s.id === id)?.name ?? 'a team';
  const open = idFrom(params.get('member'));
  const error = suspend.error ?? reinstate.error;
  return (
    <Page title="Members and invitations" description="Who is in your organisation, what they may do and where." crumbs={crumbs} width="full">
      <div className={styles.stack} data-grow-host="">
        <Section title="Invite someone">
          <form className={styles.rowEnd} aria-label="Invite" onSubmit={async (e) => {
            e.preventDefault();
            const r = await invite.run({ body: { email: email.trim(), roleId, ...(scopeId === '' ? {} : { scopeId }) } });
            if (r.ok) {
              say(`Invitation sent to ${email.trim()}. It shows under Invitations waiting until they accept.`);
              setEmail('');
            }
          }}>
            <TextField label="Invite by email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            <SelectField label="As" required value={roleId} placeholder="Choose a role" onChange={(e) => setRoleId(e.target.value)}
              options={(roles.data?.roles ?? []).filter((r) => r.retiredAt === null).map((r) => ({ value: r.id, label: r.name }))} />
            <SelectField label="Team" value={scopeId} onChange={(e) => setScopeId(e.target.value)}
              options={[{ value: '', label: 'No team: the whole organisation' }, ...(scopes.data?.scopes ?? []).filter((s) => s.archivedAt === null).map((s) => ({ value: s.id, label: s.name }))]} />
            <Button type="submit" variant="primary" pending={invite.pending} blocked={invite.blocked} disabled={email.trim() === '' || roleId === ''}>Invite</Button>
          </form>
          {roleId !== '' ? <p className={styles.muted}>{roleHint(roles.data?.roles.find((r) => r.id === roleId))} {joining(roles.data?.roles.find((r) => r.id === roleId)?.name, scopeId === '' ? undefined : scopeName(scopeId))}</p> : null}
          <SeatNote />
          {invite.error !== undefined ? <ErrorMessage error={invite.error} /> : null}
        </Section>
        <Invitations roleName={(id) => roles.data?.roles.find((r) => r.id === id)?.name ?? 'a role'} scopeName={scopeName} />
        <Tabs label="Which members" tabs={WHO} current={who} onChange={setWho} />
        <TabPanel id={who}>
          {error !== undefined ? <ErrorMessage error={error} /> : null}
          <QueryView query={members} what="Members">
            {(d) => (
              <DataTable label="Members" rows={d.members.filter((m) => (who === 'removed') === (m.status === 'removed'))} rowKey={(m) => m.membershipId}
                rowHref={(m) => hrefWith('/settings/people/', { who: who === 'current' ? undefined : who, member: m.membershipId })} columns={[
                  { id: 'name', header: 'Name', primary: true, sortValue: (m) => m.displayName, cell: (m) => (m.membershipId === me ? <>{m.displayName} <Badge tone="neutral">You</Badge></> : m.displayName) },
                  { id: 'email', header: 'Email', cell: (m) => m.email },
                  { id: 'status', header: 'Status', width: 'sm', cell: (m) => <Badge tone={STATUS[m.status].tone}>{STATUS[m.status].label}</Badge> },
                  { id: 'roles', header: 'Roles', cell: (m) => m.roleIds.map((id) => roles.data?.roles.find((r) => r.id === id)?.name ?? 'a role').sort().join(', ') || '—' },
                  { id: 'scopes', header: 'Teams', cell: (m) => m.scopeIds.map(scopeName).join(', ') || '—' },
                  { id: 'joined', header: 'Joined', width: 'sm', cell: (m) => (m.joinedAt === null ? '—' : <Time value={m.joinedAt} />) },
                  { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (m) => (
                    m.membershipId === me ? null : <span className={styles.row}>
                      {m.status === 'active' ? <Button size="sm" blocked={suspend.blocked} onClick={() => void suspend.run({ params: { membershipId: m.membershipId } }).then((r) => r.ok && say(`${m.displayName} suspended: their grants are silenced, not revoked; ${plural(r.data.sessionsRevoked, 'session')} ended.`))}>Suspend</Button> : null}
                      {m.status === 'suspended' ? <Button size="sm" blocked={reinstate.blocked} onClick={() => void reinstate.run({ params: { membershipId: m.membershipId } }).then((r) => r.ok && say(`${m.displayName} reinstated.`))}>Reinstate</Button> : null}
                      {m.status !== 'removed' ? (
                        <Menu label={m.displayName} items={[
                          { label: 'Roles and teams', icon: 'key', onSelect: () => set({ member: m.membershipId }) },
                          { label: 'Remove from the organisation', icon: 'trash', tone: 'danger', blocked: remove.blocked, onSelect: () => setRemoving(m) },
                        ]} renderTrigger={(p) => <IconButton {...p} size="sm" label={`${m.displayName} actions`} icon="more" />} />
                      ) : null}
                    </span>
                  ) },
                ]} />
            )}
          </QueryView>
        </TabPanel>
      </div>
      {open !== undefined ? <MemberDrawer membershipId={open} member={members.data?.members.find((m) => m.membershipId === open)} onClose={() => set({ member: undefined })} /> : null}
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)} title={`Remove ${removing?.displayName ?? 'them'}?`} confirmLabel="Remove" tone="danger"
        onConfirm={() => remove.run({ params: { membershipId: removing!.membershipId } }).then((r) => {
          if (r.ok) say(`${removing!.displayName} removed. What they owned has gone to the administrator above them.`);
          return r;
        })}><p>Their access ends at once. What they owned goes to the administrator above them, who decides what happens to it.</p></ConfirmDialog>
    </Page>
  );
}

const roleHint = (role: { name: string; permissions: readonly string[] } | undefined) => (role === undefined ? ''
  : ROLE_HINT[role.name] ?? `A role your organisation made: ${plural(role.permissions.length, 'permission')}. See Roles for what it allows.`);

/**
 * Invitations sent and not yet accepted (the UI walkthrough, 2026-12-01). An open invitation is a
 * way in, so each one is listed with who sent it and until when, and can be sent again with a new
 * link or withdrawn, its link then working no more.
 */
function Invitations({ roleName, scopeName }: { roleName: (id: string) => string; scopeName: (id: string) => string }) {
  const say = useToast();
  const people = useDirectory();
  const list = useQuery('listInvitations', {});
  const resend = useMutation('resendInvitation', { invalidates: ['listInvitations'] });
  const revoke = useMutation('revokeInvitation', { invalidates: ['listInvitations'] });
  const [withdrawing, setWithdrawing] = useState<Invitation | undefined>();
  if (list.data !== undefined && list.data.invitations.length === 0) return null;
  return (
    <Section title="Invitations waiting" description="Sent and not yet accepted. Each link works once, until it expires; withdraw any sent to the wrong address.">
      {resend.error !== undefined ? <ErrorMessage error={resend.error} /> : null}
      <QueryView query={list} what="Invitations">
        {(d) => (
          <DataTable label="Invitations waiting" rows={d.invitations} rowKey={(i) => i.id} columns={[
            { id: 'email', header: 'Email', primary: true, cell: (i) => i.email },
            { id: 'as', header: 'As', cell: (i) => `${roleName(i.roleId)}${i.scopeId === null ? '' : ` in ${scopeName(i.scopeId)}`}` },
            { id: 'by', header: 'Sent by', cell: (i) => people.nameOf(i.invitedBy) },
            { id: 'until', header: 'Link works until', width: 'sm', cell: (i) => (i.expired ? <Badge tone="warn">Expired</Badge> : <Time value={i.expiresAt} />) },
            { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (i) => (
              <span className={styles.row}>
                <Button size="sm" blocked={resend.blocked} onClick={() => void resend.run({ params: { invitationId: i.id } })
                  .then((r) => r.ok && say(`Sent again to ${i.email} with a new link. The old link no longer works.`))}>Send again</Button>
                <Button size="sm" variant="ghost" blocked={revoke.blocked} onClick={() => setWithdrawing(i)}>Withdraw</Button>
              </span>
            ) },
          ]} />
        )}
      </QueryView>
      <ConfirmDialog open={withdrawing !== undefined} onClose={() => setWithdrawing(undefined)} title={`Withdraw the invitation to ${withdrawing?.email ?? ''}?`}
        confirmLabel="Withdraw" tone="danger" onConfirm={() => revoke.run({ params: { invitationId: withdrawing!.id } }).then((r) => {
          if (r.ok) say(r.data.revoked ? `Invitation to ${withdrawing!.email} withdrawn: its link no longer works.` : 'It was already accepted or withdrawn.');
          return r;
        })}><p>Its link stops working at once. You can invite them again later.</p></ConfirmDialog>
    </Section>
  );
}

function MemberDrawer({ membershipId, member, onClose }: { membershipId: string; member: Member | undefined; onClose: () => void }) {
  const say = useToast();
  const assignments = useQuery('listRoleAssignments', { query: { membershipId } });
  const roles = useQuery('listRoles', {});
  const scopes = useQuery('listScopes', { query: {} });
  const grant = useMutation('grantRole', { invalidates: ['listRoleAssignments'] });
  const revoke = useMutation('revokeRole', { invalidates: ['listRoleAssignments'] });
  const [roleId, setRoleId] = useState('');
  const [scopeId, setScopeId] = useState('');
  const [expires, setExpires] = useState('');
  const roleName = (id: string) => roles.data?.roles.find((r) => r.id === id)?.name ?? 'a role';
  const where = (a: Output<'listRoleAssignments'>['assignments'][number]) => (a.onScopeId !== null ? `in ${scopes.data?.scopes.find((s) => s.id === a.onScopeId)?.name ?? 'a scope'}`
    : a.onConnectionId !== null ? 'on a connection' : a.onSiloId !== null ? 'on a Silo' : a.onAppId !== null ? 'on an app' : a.onViewId !== null ? 'on a saved answer' : a.onObjectTypeId !== null ? 'on a type' : 'everywhere');
  return (
    <Dialog open onClose={onClose} drawer title={member?.displayName ?? 'Member'} description={member?.email}>
      <div className={styles.stack} data-grow-host="">
        <QueryView query={assignments} what="Their roles" isEmpty={(d) => d.assignments.filter((a) => a.revokedAt === null).length === 0} empty={<EmptyNote>No roles.</EmptyNote>}>
          {(d) => (
            <DataTable label="Their roles" rows={d.assignments.filter((a) => a.revokedAt === null)} rowKey={(a) => a.id} columns={[
              { id: 'role', header: 'Role', primary: true, cell: (a) => roleName(a.roleId) },
              { id: 'where', header: 'Where', cell: (a) => where(a) },
              { id: 'state', header: 'State', width: 'sm', cell: (a) => (a.silencedAt !== null ? <Badge tone="warn">Silenced</Badge> : a.expiresAt !== null ? <span>Until <Time value={a.expiresAt} /></span> : <Badge tone="ok">Held</Badge>) },
              { id: 'act', header: <span className="visually-hidden">Revoke</span>, align: 'end', cell: (a) => <Button size="sm" variant="ghost" blocked={revoke.blocked} onClick={() => void revoke.run({ params: { assignmentId: a.id } }).then((r) => r.ok && say(`${roleName(a.roleId)} taken away from ${member?.displayName ?? 'them'}`))}>Revoke</Button> },
            ]} />
          )}
        </QueryView>
        <form className={styles.form} aria-label="Grant a role" onSubmit={async (e) => {
          e.preventDefault();
          const r = await grant.run({ body: { membershipId, roleId, ...(scopeId === '' ? {} : { scopeId }), ...(expires === '' ? {} : { expiresAt: new Date(expires).toISOString() }) } });
          if (r.ok) {
            setRoleId('');
            say(`${roleName(roleId)} given to ${member?.displayName ?? 'them'} ${scopeId === '' ? 'across the whole organisation' : `in ${scopes.data?.scopes.find((x) => x.id === scopeId)?.name ?? 'that team'}`}`);
          }
        }}>
          <div className={styles.fields}>
            <SelectField label="Grant" value={roleId} placeholder="Choose a role" onChange={(e) => setRoleId(e.target.value)} options={(roles.data?.roles ?? []).filter((r) => r.retiredAt === null).map((r) => ({ value: r.id, label: r.name }))} />
            <SelectField label="Team" value={scopeId} onChange={(e) => setScopeId(e.target.value)} options={[{ value: '', label: 'No team: the whole organisation' }, ...(scopes.data?.scopes ?? []).filter((s) => s.archivedAt === null).map((s) => ({ value: s.id, label: s.name }))]} />
            <TextField label="Until (optional)" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} />
          </div>
          {grant.error !== undefined ? <ErrorMessage error={grant.error} /> : null}
          {revoke.error !== undefined ? <ErrorMessage error={revoke.error} /> : null}
          <FormActions><Button type="submit" pending={grant.pending} blocked={grant.blocked} disabled={roleId === ''}>Grant</Button></FormActions>
        </form>
        <TheirModel membershipId={membershipId} name={member?.displayName ?? 'They'} />
      </div>
    </Dialog>
  );
}

/**
 * Their own model (4 Dec 2026): read only when asked, since each look is recorded in the audit log and shown to the
 * person. Their names are shown against the organisation's, as far as this administrator may see what they name.
 */
function TheirModel({ membershipId, name }: { membershipId: string; name: string }) {
  const read = useMutation('readMemberModel');
  const me = useWorkspace().session.membershipId;
  if (membershipId === me) return null;
  return (
    <section className={styles.stack} aria-label="Their own model">
      <strong>Their own model</strong>
      <p className={styles.muted}>Their own names, calculations and metrics. {name} is told each time an administrator looks, and each look is recorded in the audit log.</p>
      {read.data === undefined ? (
        <FormActions><Button pending={read.pending} onClick={() => void read.run({ params: { membershipId } })}>See their own model</Button></FormActions>
      ) : <TheirModelTables model={read.data} />}
      {read.error !== undefined ? <ErrorMessage error={read.error} /> : null}
    </section>
  );
}

/** /settings/seats/: who holds a seat, the pools allocated to scopes, and more seats bought. */
export function Seats() {
  const say = useToast();
  const seats = useQuery('listSeats', {});
  const members = useQuery('listMembers', { query: {} });
  const scopes = useQuery('listScopes', { query: {} });
  const assign = useMutation('assignSeat', { invalidates: ['listSeats'] });
  const unassign = useMutation('unassignSeat', { invalidates: ['listSeats'] });
  const release = useMutation('releaseSeat', { invalidates: ['listSeats'] });
  const allocate = useMutation('allocateSeatPool', { invalidates: ['listSeats'] });
  const buy = useMutation('buySeats', { invalidates: ['listSeats', 'readBilling'] });
  const [dialog, setDialog] = useState<'assign' | 'pool' | 'buy' | undefined>();
  const [membershipId, setMembershipId] = useState('');
  const [scopeId, setScopeId] = useState('');
  const [tier, setTier] = useState<'self_serve' | 'enterprise'>('self_serve');
  const [count, setCount] = useState('1');
  // The free seats are many and alike: counted, and listed only when asked.
  const [showFree, setShowFree] = useState(false);
  const name = (id: string | null) => (id === null ? '—' : members.data?.members.find((m) => m.membershipId === id)?.displayName ?? 'A member');
  const scopeName = (id: string | null) => (id === null ? '—' : scopes.data?.scopes.find((s) => s.id === id)?.name ?? 'a team');
  const holders = new Set((seats.data?.seats ?? []).filter((s) => s.status === 'assigned').map((s) => s.membershipId));
  const error = assign.error ?? unassign.error ?? release.error ?? allocate.error ?? buy.error;
  return (
    <Page title="Seats" description="Who holds a seat, the pools you allocate to teams, and more seats when you need them." crumbs={crumbs} width="full"
      actions={
        <div className={styles.row}>
          <Button onClick={() => setDialog('buy')}>Buy seats</Button>
          <Button onClick={() => setDialog('pool')}>Allocate a pool</Button>
          <Button variant="primary" icon="plus" onClick={() => setDialog('assign')}>Assign a seat</Button>
        </div>
      }>
      <QueryView query={seats} what="Seats">
        {(d) => (
          <div className={styles.stack} data-grow-host="">
            <Panel>
              <Properties columns={3} items={[['Assigned', formatNumber(d.counts.assigned)], ['Free', formatNumber(d.counts.unassigned)], ['Reclaimed', formatNumber(d.counts.reclaimed)]]} />
            </Panel>
            {error !== undefined ? <ErrorMessage error={error} /> : null}
            {d.pools.length > 0 ? (
              <Section title="Pools">
                <DataTable label="Seat pools" rows={d.pools} rowKey={(p) => `${p.scopeId}:${p.planTier}`} columns={[
                  { id: 'scope', header: 'Team', primary: true, cell: (p) => scopeName(p.scopeId) },
                  { id: 'tier', header: 'Plan', width: 'sm', cell: (p) => humanise(p.planTier) },
                  { id: 'allocated', header: 'Allocated', align: 'end', cell: (p) => formatNumber(p.seatsAllocated) },
                  { id: 'available', header: 'Free', align: 'end', cell: (p) => formatNumber(p.available) },
                ]} />
              </Section>
            ) : null}
            <Section title="Seats" description={d.counts.unassigned > 0 ? `${plural(d.counts.unassigned, 'seat')} free to assign.` : undefined}
              actions={d.counts.unassigned > 0 ? <Button size="sm" variant="ghost" onClick={() => setShowFree(!showFree)}>{showFree ? 'Hide free seats' : 'Show free seats'}</Button> : undefined}>
              {d.seats.length === 0 ? <EmptyState icon="user" title="No seats yet">Buy seats to assign them.</EmptyState> : (
                <DataTable label="Seats" rows={d.seats.filter((s) => s.status !== 'released' && (showFree || s.status !== 'unassigned'))} rowKey={(s) => s.id} columns={[
                  { id: 'who', header: 'Held by', primary: true, cell: (s) => (s.status === 'assigned' ? name(s.membershipId) : <span className={styles.muted}>No one</span>) },
                  { id: 'tier', header: 'Plan', width: 'sm', cell: (s) => (s.planTier === 'enterprise' ? 'Enterprise' : 'Your plan') },
                  { id: 'pool', header: 'Pool', cell: (s) => scopeName(s.allocatedScopeId) },
                  { id: 'state', header: 'State', width: 'sm', cell: (s) => <Badge tone={s.status === 'assigned' ? 'ok' : s.status === 'reclaimed' ? 'warn' : 'neutral'}>{humanise(s.status)}</Badge> },
                  { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (s) => (
                    <Menu label="Seat" items={[
                      { label: 'Take it back', icon: 'undo', disabled: s.status !== 'assigned', blocked: unassign.blocked, onSelect: () => void unassign.run({ params: { seatId: s.id } }).then((r) => r.ok && say('Taken back: it is free')) },
                      { label: 'Release it from the plan', icon: 'trash', tone: 'danger', disabled: s.status === 'assigned', blocked: release.blocked, onSelect: () => void release.run({ params: { seatId: s.id } }).then((r) => r.ok && say('Released: it is no longer billed from the next period')) },
                    ]} renderTrigger={(p) => <IconButton {...p} size="sm" label="Seat actions" icon="more" />} />
                  ) },
                ]} />
              )}
            </Section>
          </div>
        )}
      </QueryView>
      <Dialog open={dialog === 'assign'} onClose={() => setDialog(undefined)} title="Assign a seat" size="sm" busy={assign.pending}>
        <form className={styles.form} onSubmit={async (e) => {
          e.preventDefault();
          const r = await assign.run({ body: { membershipId, planTier: tier, ...(scopeId === '' ? {} : { scopeId }) } });
          if (r.ok) {
            setDialog(undefined);
            say(`Assigned${r.data.allowanceGranted ? ', with their model allowance' : ''}`);
          }
        }}>
          <SelectField label="To" required value={membershipId} placeholder="Choose a member" onChange={(e) => setMembershipId(e.target.value)}
            options={(members.data?.members ?? []).filter((m) => m.status === 'active' && !holders.has(m.membershipId)).map((m) => ({ value: m.membershipId, label: m.displayName }))} />
          <SelectField label="Plan" value={tier} onChange={(e) => setTier(e.target.value as typeof tier)} options={[{ value: 'self_serve', label: 'Your plan' }, { value: 'enterprise', label: 'Enterprise' }]} />
          <SelectField label="From the pool of" value={scopeId} onChange={(e) => setScopeId(e.target.value)} options={[{ value: '', label: 'The organisation' }, ...(scopes.data?.scopes ?? []).map((s) => ({ value: s.id, label: s.name }))]} />
          {assign.error !== undefined ? <ErrorMessage error={assign.error} /> : null}
          <FormActions><Button onClick={() => setDialog(undefined)}>Cancel</Button><Button type="submit" variant="primary" pending={assign.pending} disabled={membershipId === ''}>Assign</Button></FormActions>
        </form>
      </Dialog>
      <Dialog open={dialog === 'pool'} onClose={() => setDialog(undefined)} title="Allocate a pool" size="sm" busy={allocate.pending} description="Seats a team's administrators assign themselves.">
        <form className={styles.form} onSubmit={async (e) => {
          e.preventDefault();
          const r = await allocate.run({ body: { scopeId, planTier: tier, seats: Math.max(0, Number(count) || 0) } });
          if (r.ok) {
            setDialog(undefined);
            say(`${plural(r.data.seatsAllocated, 'seat')} allocated`);
          }
        }}>
          <SelectField label="Team" required value={scopeId} placeholder="Choose a team" onChange={(e) => setScopeId(e.target.value)} options={(scopes.data?.scopes ?? []).map((s) => ({ value: s.id, label: s.name }))} />
          <SelectField label="Plan" value={tier} onChange={(e) => setTier(e.target.value as typeof tier)} options={[{ value: 'self_serve', label: 'Your plan' }, { value: 'enterprise', label: 'Enterprise' }]} />
          <TextField label="Seats" type="number" min={0} value={count} onChange={(e) => setCount(e.target.value)} />
          {allocate.error !== undefined ? <ErrorMessage error={allocate.error} /> : null}
          <FormActions><Button onClick={() => setDialog(undefined)}>Cancel</Button><Button type="submit" variant="primary" pending={allocate.pending} disabled={scopeId === ''}>Allocate</Button></FormActions>
        </form>
      </Dialog>
      <Dialog open={dialog === 'buy'} onClose={() => setDialog(undefined)} title="Buy seats" size="sm" busy={buy.pending} description="Added to your plan now and billed pro rata.">
        <form className={styles.form} onSubmit={async (e) => {
          e.preventDefault();
          const r = await buy.run({ body: { seats: Math.max(1, Number(count) || 1) } });
          if (r.ok) {
            setDialog(undefined);
            say(`${plural(r.data.added, 'seat')} added: ${formatNumber(r.data.seatCount)} in all`);
          }
        }}>
          <TextField label="Seats to add" type="number" min={1} value={count} onChange={(e) => setCount(e.target.value)} />
          {buy.error !== undefined ? <ErrorMessage error={buy.error} /> : null}
          <FormActions><Button onClick={() => setDialog(undefined)}>Cancel</Button><Button type="submit" variant="primary" pending={buy.pending} blocked={buy.blocked}>Buy</Button></FormActions>
        </form>
      </Dialog>
    </Page>
  );
}

/**
 * ENG-770: before inviting, whether the person will have a seat. One is given on joining when one is free; without one
 * they can sign in, but have no tokens for Ask and Silo's other AI work. Shown to those who may read seats.
 */
function SeatNote() {
  const seats = useQuery('listSeats', {}, { staleMs: 30_000 });
  const waiting = useQuery('listInvitations', {}, { staleMs: 30_000 });
  if (seats.data === undefined) return null;
  // Seats are not held for an invitation: one waiting takes a free seat only if it is accepted while one is.
  const pending = (waiting.data?.invitations ?? []).filter((i) => !i.expired).length;
  const free = seats.data.counts.unassigned - pending;
  const total = seats.data.counts.unassigned + seats.data.counts.assigned;
  return free > 0
    ? <p className={styles.muted}>{free === 1 ? 'They take your last free seat' : `They take one of your ${free} free seats`} when they join ({total} in all).</p>
    : (
      <Banner tone="warn" title="Every seat you pay for is taken">
        {total === 1 ? 'Your one seat is' : `All ${total} seats are`} taken{pending > 0 ? ', counting invitations still waiting' : ''}. They can still join, but without a seat
        they have no tokens for Ask and Silo&apos;s other AI work until one is free. <Link href="/settings/seats/">Seats</Link> says how to add one.
      </Banner>
    );
}
