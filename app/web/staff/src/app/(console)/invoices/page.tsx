'use client';

// Every contract invoice (ENG-746): drafts to send, those sent and waiting, part-paid and paid, overdue ones first with a
// reminder to chase them from Xero, each with its PO, amount, due date and when it was sent and paid.

import Link from 'next/link';
import { Badge, type Tone } from '../../../../../src/components/badge.component.tsx';
import { Banner } from '../../../../../src/components/banner.component.tsx';
import { Page, Section } from '../../../../../src/components/page.component.tsx';
import { QueryView } from '../../../../../src/components/query.component.tsx';
import { EmptyState } from '../../../../../src/components/states.component.tsx';
import { DataTable } from '../../../../../src/components/table.component.tsx';
import { Time } from '../../../../../src/components/time.component.tsx';
import styles from '../../../../../src/views/settings/settings.view.module.css';
import { useStaffQuery, type StaffOut } from '../../../staff/data.ts';
import { pounds } from '../../../staff/labels.ts';
import own from '../../../staff/contracts.module.css';

type Row = StaffOut<'listContractInvoices'>['invoices'][number];

const STATE: Record<Row['status'], { label: string; tone: Tone }> = {
  draft: { label: 'Draft: to send', tone: 'neutral' }, open: { label: 'Sent', tone: 'info' }, overdue: { label: 'Overdue', tone: 'danger' },
  paid: { label: 'Paid', tone: 'ok' }, void: { label: 'Void', tone: 'neutral' },
};

export default function ContractInvoices() {
  const list = useStaffQuery('listContractInvoices', { query: { limit: 200 } });
  return (
    <Page title="Invoices" description="Every contract invoice: drafts to send, those sent and waiting, and what is paid. Overdue ones come first.">
      <QueryView query={list} what="Invoices" isEmpty={(d) => d.invoices.length === 0}
        empty={<EmptyState icon="document" title="No contract invoices yet">Raise one from a contract, or from a purchase order.</EmptyState>}>
        {(d) => {
          const overdue = d.invoices.filter((i) => i.status === 'overdue');
          const drafts = d.invoices.filter((i) => i.status === 'draft');
          return (
            <div className={styles.stack} data-grow-host="">
              {overdue.length > 0 ? (
                <Banner tone="danger" title={`${overdue.length} overdue`}>
                  Chase {overdue.length === 1 ? 'it' : 'them'} from Xero: open the invoice there and send a reminder. Payment reconciled in Xero shows here within 15 minutes.
                </Banner>
              ) : null}
              {drafts.length > 0 ? <Banner tone="info" title={`${drafts.length} to send`}>Open each draft's organisation and choose Send when it is right.</Banner> : null}
              <Section title="Contract invoices">
                <DataTable<Row> label="Contract invoices" rows={d.invoices} rowKey={(i) => i.id} rowHref={(i) => `/organisations/?id=${i.organisationId}`} columns={[
                  { id: 'organisation', header: 'Organisation', primary: true, cell: (i) => i.organisationName },
                  { id: 'number', header: 'Invoice', cell: (i) => <span className={own.figure}>{i.ledgerNumber ?? (i.manual ? 'By hand' : 'Stripe')}</span> },
                  { id: 'po', header: 'PO', cell: (i) => i.purchaseOrder ?? '—' },
                  { id: 'amount', header: 'Amount', align: 'end', cell: (i) => <span className={own.figure}>{pounds(i.amount)}</span> },
                  { id: 'paid', header: 'Paid', align: 'end', cell: (i) => (Number(i.amountPaid) === 0 ? '—' : <span className={own.figure}>{pounds(i.amountPaid)}</span>) },
                  { id: 'due', header: 'Due', cell: (i) => i.dueDate },
                  { id: 'sent', header: 'Sent', cell: (i) => (i.sentAt === null ? '—' : <Time value={i.sentAt} />) },
                  { id: 'paidAt', header: 'Paid on', cell: (i) => (i.paidAt === null ? '—' : <Time value={i.paidAt} />) },
                  { id: 'state', header: 'State', cell: (i) => {
                    const part = i.status !== 'paid' && Number(i.amountPaid) > 0;
                    return <Badge tone={part && i.status !== 'overdue' ? 'warn' : STATE[i.status].tone}>{part && i.status !== 'overdue' ? 'Part paid' : STATE[i.status].label}</Badge>;
                  } },
                ]} />
              </Section>
              <p className={styles.muted}>Open an organisation to send a draft, raise a credit note or upload a purchase order. <Link href="/settings/xero/">Settings › Xero</Link> checks for payments now.</p>
            </div>
          );
        }}
      </QueryView>
    </Page>
  );
}
