'use client';

// Staff (D-50, ENG-750), at /people/ since the portal keeps /staff/ for its API: the members of staff this cell's admin portal knows, and their security keys where the portal
// checks them. Someone new signs in once, is refused with their identity at the staff identity provider, and a
// colleague who manages staff adds them by it here; then issues them a one-time code to enrol their first security key,
// shown once, to pass on. A lost key: remove their keys and issue a new code. Nobody does either for themselves.
// What a member of staff may do comes from the provider's groups, not from here.

import { useState } from 'react';
import { Badge } from '../../../../../src/components/badge.component.tsx';
import { Banner } from '../../../../../src/components/banner.component.tsx';
import { Button } from '../../../../../src/components/button.component.tsx';
import { CopyButton } from '../../../../../src/components/copy.component.tsx';
import { ConfirmDialog, Dialog } from '../../../../../src/components/dialog.component.tsx';
import { Checkbox, FormActions, SelectField, TextField } from '../../../../../src/components/field.component.tsx';
import { Page, Section } from '../../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../../src/components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../../../../src/components/states.component.tsx';
import { DataTable } from '../../../../../src/components/table.component.tsx';
import { Time } from '../../../../../src/components/time.component.tsx';
import { useToast } from '../../../../../src/components/toast.component.tsx';
import styles from '../../../../../src/views/settings/settings.view.module.css';
import { useBlocked, useStaffMutation, useStaffQuery, useStaffSelf, type StaffOut } from '../../../staff/data.ts';

type Operator = StaffOut<'listOperators'>['operators'][number];
const CLEARANCES = [{ value: 'bpss', label: 'BPSS' }, { value: 'sc', label: 'SC' }, { value: 'dv', label: 'DV' }] as const;

function AddOperator({ onClose }: { onClose: () => void }) {
  const say = useToast();
  const add = useStaffMutation('addOperator');
  const [subject, setSubject] = useState('');
  const [name, setName] = useState('');
  const [clearance, setClearance] = useState<'bpss' | 'sc' | 'dv'>('bpss');
  const [uk, setUk] = useState(true);
  return (
    <Dialog open onClose={onClose} title="Add a member of staff" busy={add.pending}
      description="They sign in once first: the portal refuses them and shows their identity at the staff identity provider, which they send you.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await add.run({ body: { idpSubject: subject.trim(), displayName: name.trim(), clearance, ukResident: uk, sovereignAccessListed: false } });
        if (r.ok) {
          say(`${r.data.displayName} added. Issue their enrolment code next.`);
          onClose();
        }
      }}>
        <TextField label="Their identity at the staff identity provider" required value={subject} maxLength={255} onChange={(e) => setSubject(e.target.value)}
          hint="As the sign-in page showed them, such as 104598237610938475610." />
        <TextField label="Name" required value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
        <SelectField label="Clearance" value={clearance} onChange={(e) => setClearance(e.target.value as typeof clearance)} options={[...CLEARANCES]} />
        <Checkbox label="Lives in the UK" checked={uk} onChange={(e) => setUk(e.target.checked)} />
        {add.error !== undefined ? <ErrorMessage error={add.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={add.pending} blocked={add.blocked} disabled={subject.trim() === '' || name.trim() === ''}>Add them</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function CodeShown({ who, code, expiresAt, onClose }: { who: string; code: string; expiresAt: string; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title={`${who}'s enrolment code`} size="md">
      <Banner tone="warn" title="Copy the code now: it is shown this once">
        Send it to {who} yourself. It works once, for them alone, until <Time value={expiresAt} />. Any code they had before no longer works.
      </Banner>
      <p className={styles.row}><code className={styles.mono} data-testid="enrolment-code">{code}</code><CopyButton value={code} label="Copy the code" /></p>
      <p>They sign in to the staff console, enter it when asked, and register their security key.</p>
      <FormActions><Button variant="primary" onClick={onClose}>Done</Button></FormActions>
    </Dialog>
  );
}

export default function Staff() {
  const say = useToast();
  const me = useStaffSelf();
  const list = useStaffQuery('listOperators', { query: { limit: 200 } });
  const issue = useStaffMutation('issueOperatorKeyEnrolment');
  const removeKeys = useStaffMutation('removeOperatorKeys');
  const [adding, setAdding] = useState(false);
  const [shown, setShown] = useState<{ who: string; code: string; expiresAt: string } | undefined>();
  const [removing, setRemoving] = useState<Operator | undefined>();
  const addBlocked = useBlocked('addOperator');
  const keysChecked = me?.keysChecked === true;
  const issueFor = (o: Operator) => void issue.run({ params: { operatorId: o.id } }).then((r) => {
    if (r.ok) setShown({ who: o.displayName, code: r.data.code, expiresAt: r.data.expiresAt });
  });
  return (
    <Page title="Staff" actions={<Button variant="primary" icon="plus" blocked={addBlocked} onClick={() => setAdding(true)}>Add a member of staff</Button>}
      description="The Silo staff who may sign in to this cell's staff console. What each may do comes from their groups at the staff identity provider.">
      <Section title="Members of staff">
        {issue.error !== undefined ? <ErrorMessage error={issue.error} /> : null}
        {removeKeys.error !== undefined ? <ErrorMessage error={removeKeys.error} /> : null}
        <QueryView query={list} what="Members of staff" isEmpty={(d) => d.operators.length === 0}
          empty={<EmptyState icon="user" title="Nobody yet">Add a member of staff once they have signed in and been given their identity.</EmptyState>}>
          {(d) => (
            <DataTable<Operator> label="Members of staff" rows={d.operators} rowKey={(o) => o.id} columns={[
              { id: 'name', header: 'Name', primary: true, cell: (o) => <span>{o.displayName}{o.id === me?.operatorId ? <span className={styles.muted}> (you)</span> : null}</span> },
              { id: 'clearance', header: 'Clearance', cell: (o) => o.clearance.toUpperCase() },
              { id: 'status', header: 'Status', cell: (o) => <Badge tone={o.status === 'active' ? 'ok' : 'warn'}>{o.status === 'active' ? 'Active' : 'Suspended'}</Badge> },
              ...(keysChecked ? [{ id: 'keys', header: 'Security keys', cell: (o: Operator) => (o.securityKeys === 0
                ? <Badge tone="warn">None yet: issue a code</Badge> : String(o.securityKeys)) }] : []),
              { id: 'reviewed', header: 'Last reviewed', cell: (o) => (o.lastReviewedAt === null ? 'Never' : <Time value={o.lastReviewedAt} />) },
              { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (o) => (!keysChecked || o.id === me?.operatorId || o.status !== 'active' ? null : (
                <span className={styles.row}>
                  <Button size="sm" variant={o.securityKeys === 0 ? 'primary' : 'secondary'} blocked={issue.blocked} pending={issue.pending} onClick={() => issueFor(o)}>
                    Issue enrolment code
                  </Button>
                  {o.securityKeys > 0 ? <Button size="sm" blocked={removeKeys.blocked} onClick={() => setRemoving(o)}>Remove their keys</Button> : null}
                </span>
              )) },
            ]} />
          )}
        </QueryView>
      </Section>
      {adding ? <AddOperator onClose={() => setAdding(false)} /> : null}
      {shown !== undefined ? <CodeShown {...shown} onClose={() => setShown(undefined)} /> : null}
      <ConfirmDialog open={removing !== undefined} onClose={() => setRemoving(undefined)} title={`Remove ${removing?.displayName ?? 'their'}'s security keys?`}
        confirmLabel="Remove their keys" tone="danger" onConfirm={() => removeKeys.run({ params: { operatorId: removing!.id } }).then((r) => {
          if (r.ok) say(`${removing!.displayName}'s keys removed. Issue them a new enrolment code.`);
          return r;
        })}>
        <p>For a lost key. None of their keys works from now on, and any code they had is revoked. Issue them a new code so they can enrol a new key.</p>
      </ConfirmDialog>
    </Page>
  );
}
