'use client';

// Enterprise enquiries in the staff console (ENG-745): what people asked for on the sign-up page, newest first, moved on
// as staff contact them and closed when done.

import { Badge } from '../../../../../src/components/badge.component.tsx';
import { Button } from '../../../../../src/components/button.component.tsx';
import { SelectField } from '../../../../../src/components/field.component.tsx';
import { Page, Section, Toolbar } from '../../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../../src/components/query.component.tsx';
import { EmptyState, ErrorMessage } from '../../../../../src/components/states.component.tsx';
import { DataTable } from '../../../../../src/components/table.component.tsx';
import { Time } from '../../../../../src/components/time.component.tsx';
import { useToast } from '../../../../../src/components/toast.component.tsx';
import { useParam } from '../../../../../src/hooks/params.hook.ts';
import { humanise } from '../../../../../src/utils/format.util.ts';
import styles from '../../../../../src/views/settings/settings.view.module.css';
import { useStaffMutation, useStaffQuery, type StaffOut } from '../../../staff/data.ts';
import { ENQUIRY } from '../../../staff/labels.ts';

type Enquiry = StaffOut<'listEnterpriseEnquiries'>['enquiries'][number];
const STATUSES = ['new', 'contacted', 'closed'] as const;

export default function Enquiries() {
  const say = useToast();
  const [status, setStatus] = useParam('status');
  const chosen = STATUSES.find((s) => s === status);
  const list = useStaffQuery('listEnterpriseEnquiries', { query: { ...(chosen === undefined ? {} : { status: chosen }), limit: 200 } });
  const update = useStaffMutation('updateEnterpriseEnquiry');
  const move = (e: Enquiry, to: 'contacted' | 'closed') => void update.run({ params: { reference: e.reference }, body: { status: to, version: e.version } })
    .then((r) => r.ok && say(to === 'contacted' ? `${e.reference} marked contacted` : `${e.reference} closed`));
  return (
    <Page title="Enquiries" description="Enterprise enquiries from the sign-up page. Mark each contacted when you reach them, and close it when it is done.">
      <Section title="Enquiries">
        <Toolbar>
          <SelectField label="Showing" value={chosen ?? ''} onChange={(e) => setStatus(e.target.value === '' ? undefined : e.target.value)}
            options={[{ value: '', label: 'All' }, ...STATUSES.map((s) => ({ value: s, label: ENQUIRY[s]!.label }))]} />
        </Toolbar>
        {update.error !== undefined ? <ErrorMessage error={update.error} /> : null}
        <QueryView query={list} what="Enquiries" isEmpty={(d) => d.enquiries.length === 0}
          empty={<EmptyState icon="ticket" title="No enquiries">Enquiries sent from the sign-up page appear here.</EmptyState>}>
          {(d) => (
            <DataTable<Enquiry> label="Enquiries" rows={d.enquiries} rowKey={(e) => e.reference} columns={[
              { id: 'reference', header: 'Reference', primary: true, cell: (e) => <span className={styles.mono}>{e.reference}</span> },
              { id: 'organisation', header: 'Organisation', cell: (e) => e.organisationName },
              { id: 'who', header: 'From', cell: (e) => <span>{e.name}{e.jobTitle === null ? '' : `, ${e.jobTitle}`}<br /><span className={styles.muted}>{e.email}</span></span> },
              { id: 'seats', header: 'People', align: 'end', cell: (e) => (e.seats === null ? '—' : e.seats.toLocaleString('en-GB')) },
              { id: 'needs', header: 'Needs', cell: (e) => (e.needs.length === 0 ? '—' : e.needs.map(humanise).join(', ')) },
              { id: 'received', header: 'Received', cell: (e) => <Time value={e.createdAt} /> },
              { id: 'state', header: 'State', cell: (e) => <Badge tone={ENQUIRY[e.status]?.tone ?? 'neutral'}>{ENQUIRY[e.status]?.label ?? e.status}</Badge> },
              { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (e) => (
                <span className={styles.row}>
                  {e.status === 'new' ? <Button size="sm" blocked={update.blocked} onClick={() => move(e, 'contacted')}>Mark contacted</Button> : null}
                  {e.status !== 'closed' ? <Button size="sm" blocked={update.blocked} onClick={() => move(e, 'closed')}>Close</Button> : null}
                </span>
              ) },
            ]} />
          )}
        </QueryView>
      </Section>
    </Page>
  );
}
