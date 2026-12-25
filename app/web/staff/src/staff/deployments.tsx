'use client';

// Contract deployments in the staff console (ENG-747): an organisation made for a contract customer with no members;
// its active contract deployed as shared cloud (at once) or dedicated, VPC-linked or on site (by checklist, each step
// ticked by whoever did it); and, once ready, the link for its first administrator, copied to send.

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Badge } from '../../../src/components/badge.component.tsx';
import { Banner } from '../../../src/components/banner.component.tsx';
import { Button } from '../../../src/components/button.component.tsx';
import { CopyButton } from '../../../src/components/copy.component.tsx';
import { Dialog } from '../../../src/components/dialog.component.tsx';
import { FormActions, RadioGroup, SelectField, TextField } from '../../../src/components/field.component.tsx';
import { Panel } from '../../../src/components/page.component.tsx';
import { ErrorMessage } from '../../../src/components/states.component.tsx';
import { Time } from '../../../src/components/time.component.tsx';
import { useToast } from '../../../src/components/toast.component.tsx';
import styles from '../../../src/views/settings/settings.view.module.css';
import { useBlocked, useStaffMutation, useStaffQuery, type StaffOut } from './data.ts';
import own from './deployments.module.css';

type Deployment = StaffOut<'listOrganisationDeployments'>['deployments'][number];
type Kind = Deployment['kind'];

export const KINDS: Record<Kind, { label: string; hint: string }> = {
  shared: { label: 'Shared cloud', hint: 'Placed on this shared cell at once; the link can be sent straight away.' },
  dedicated: { label: 'Dedicated cloud', hint: 'A cell of their own: set up, checked, given its hostname and certificate, then the link.' },
  vpc_linked: { label: 'VPC-linked', hint: 'Reached over a private link from their network: their ranges added and tested, then the link.' },
  on_site: { label: 'On site', hint: 'Installed by their operators on their own estate and checked, then the link.' },
};

const slugOf = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63);

/** A new organisation for a contract customer, from an enquiry or not: made with no members, awaiting its administrator. */
export function NewOrganisation({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const say = useToast();
  const create = useStaffMutation('createContractOrganisationForStaff');
  const enquiries = useStaffQuery('listEnterpriseEnquiries', { query: { limit: 200 } });
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const open = (enquiries.data?.enquiries ?? []).filter((e) => e.status !== 'closed');
  return (
    <Dialog open onClose={onClose} title="New organisation" busy={create.pending}
      description="For a contract customer. It is made on this cell with no members; once its contract is active and deployed, you send its first administrator a link.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await create.run({ body: { name: name.trim(), slug: slug.trim() } });
        if (r.ok) {
          say(`${r.data.name} made. Quote its contract next.`);
          router.push(`/organisations/?id=${r.data.id}` as never);
          onClose();
        }
      }}>
        {open.length > 0 ? (
          <SelectField label="From an enquiry (optional)" value="" placeholder="Choose an enquiry"
            onChange={(e) => {
              const enquiry = open.find((q) => q.reference === e.target.value);
              if (enquiry !== undefined) {
                setName(enquiry.organisationName);
                if (!slugTouched) setSlug(slugOf(enquiry.organisationName));
              }
            }}
            options={open.map((q) => ({ value: q.reference, label: `${q.organisationName} (${q.reference})` }))} />
        ) : null}
        <TextField label="Organisation name" required value={name} maxLength={200}
          onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugOf(e.target.value)); }} />
        <TextField label="Short name" required value={slug} maxLength={63} hint="Its people sign in with it. Letters, digits and hyphens."
          onChange={(e) => { setSlug(e.target.value); setSlugTouched(true); }} />
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={create.pending} blocked={create.blocked} disabled={name.trim() === '' || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(slug)}>Make the organisation</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** Deploying an active contract: the kind chosen, its checklist started. */
export function StartDeployment({ organisationId, contractId, onClose }: { organisationId: string; contractId: string; onClose: () => void }) {
  const say = useToast();
  const start = useStaffMutation('startOrganisationDeployment');
  const [kind, setKind] = useState<Kind>('shared');
  return (
    <Dialog open onClose={onClose} title="Deploy the contract" busy={start.pending}
      description="Where the customer's Silo runs. Shared cloud is placed now; the others follow a checklist you tick as each step is done.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await start.run({ params: { organisationId }, body: { contractId, kind } });
        if (r.ok) {
          say(r.data.status === 'ready' ? `${KINDS[kind].label}: ready. Issue the link for their first administrator.` : `${KINDS[kind].label}: started. Tick each step as it is done.`);
          onClose();
        }
      }}>
        <RadioGroup label="Deployment" name="kind" value={kind} onChange={setKind}
          options={(Object.keys(KINDS) as Kind[]).map((k) => ({ value: k, label: KINDS[k].label, hint: KINDS[k].hint }))} />
        {start.error !== undefined ? <ErrorMessage error={start.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={start.pending} blocked={start.blocked}>Start the deployment</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** A deployment: its steps, who did each, and the link for the first administrator. */
export function DeploymentCard({ organisationId, deployment: d }: { organisationId: string; deployment: Deployment }) {
  const say = useToast();
  const step = useStaffMutation('completeOrganisationDeploymentStep');
  const issue = useStaffMutation('issueOrganisationDeploymentLink');
  const stepBlocked = useBlocked('completeOrganisationDeploymentStep');
  const [url, setUrl] = useState<string | undefined>(undefined);
  return (
    <Panel>
      <div className={styles.stack} data-grow-host="">
        <div className={styles.row}>
          <strong>{KINDS[d.kind].label}</strong>
          <Badge tone={d.claimed ? 'ok' : d.status === 'ready' ? 'info' : 'warn'}>{d.claimed ? 'Its administrator has signed in' : d.status === 'ready' ? 'Ready' : 'In progress'}</Badge>
          <span className={styles.muted}>Started by {d.startedByName} <Time value={d.startedAt} /></span>
        </div>
        <ol className={own.steps}>
          {d.steps.map((s) => (
            <li key={s.key} className={own.step}>
              <span className={s.done ? own.done : own.todo} aria-hidden="true">{s.done ? '✓' : ''}</span>
              <span className={own.label}>{s.label}</span>
              {s.done ? <span className={styles.muted}>{s.doneByName}{s.doneAt === null ? '' : ', '}{s.doneAt === null ? null : <Time value={s.doneAt} />}</span>
                : <Button size="sm" pending={step.pending} blocked={stepBlocked} onClick={() => void step.run({ params: { organisationId, deploymentId: d.id, key: s.key } })
                  .then((r) => r.ok && say(`Done: ${s.label}.`))}>Mark done</Button>}
            </li>
          ))}
        </ol>
        {step.error !== undefined ? <ErrorMessage error={step.error} /> : null}
        {d.claimed ? null : d.status !== 'ready' ? <p className={styles.muted}>The link for their first administrator is issued once every step is done.</p> : (
          <div className={styles.stack} data-grow-host="">
            {d.link !== null ? (
              <p className={styles.muted}>A link was issued by {d.link.issuedByName ?? 'a member of staff'} <Time value={d.link.issuedAt} />, valid until <Time value={d.link.expiresAt} exact />.
                {' '}Issuing a new one replaces it.</p>
            ) : null}
            {url !== undefined ? (
              <Banner tone="ok" title="Send this link to their first administrator">
                <span className={own.url}>{url}</span>
                <span className={styles.row}><CopyButton value={url} label="Copy the link" /></span>
                It works once, for 14 days. Silo does not email it: send it from your own mail, to the person who will run their Silo.
              </Banner>
            ) : null}
            <div className={styles.row}>
              <Button variant={d.link === null ? 'primary' : 'secondary'} pending={issue.pending} blocked={issue.blocked}
                onClick={() => void issue.run({ params: { organisationId, deploymentId: d.id } }).then((r) => {
                  if (r.ok) {
                    setUrl(r.data.url);
                    say('Link issued. Copy it and send it to their first administrator.');
                  }
                })}>{d.link === null ? 'Issue the link' : 'Issue a new link'}</Button>
            </div>
            {issue.error !== undefined ? <ErrorMessage error={issue.error} /> : null}
          </div>
        )}
      </div>
    </Panel>
  );
}
