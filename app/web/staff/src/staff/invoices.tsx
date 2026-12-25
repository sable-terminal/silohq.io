'use client';

// An organisation's invoices in the staff console (ENG-714): raised from a signed contract, drafted in Silo's Xero where
// it is connected (else through Stripe), and sent from here, when Xero approves it and emails it to the customer's
// accounts address. What is paid shows as Xero reports it, part-payments included.

import { useState } from 'react';
import { Badge, type Tone } from '../../../src/components/badge.component.tsx';
import { Button } from '../../../src/components/button.component.tsx';
import { Dialog } from '../../../src/components/dialog.component.tsx';
import { FormActions, TextField } from '../../../src/components/field.component.tsx';
import { ErrorMessage } from '../../../src/components/states.component.tsx';
import { DataTable } from '../../../src/components/table.component.tsx';
import { useToast } from '../../../src/components/toast.component.tsx';
import styles from '../../../src/views/settings/settings.view.module.css';
import { useBlocked, useStaffMutation, type StaffOut } from './data.ts';
import { pounds } from './labels.ts';
import own from './contracts.module.css';

type Invoice = StaffOut<'listOrganisationInvoices'>['invoices'][number];
type Contract = StaffOut<'listOrganisationContracts'>['contracts'][number];

const STATE: Record<Invoice['status'], { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' }, open: { label: 'Sent', tone: 'info' }, overdue: { label: 'Overdue', tone: 'danger' },
  paid: { label: 'Paid', tone: 'ok' }, void: { label: 'Void', tone: 'neutral' },
};

/** Whole months a term covers, both days counting, as billing reckons it. */
function termMonths(start: string, end: string): number {
  const a = new Date(`${start}T00:00:00Z`);
  const b = new Date(`${end}T00:00:00Z`);
  b.setUTCDate(b.getUTCDate() + 1);
  return Math.max(1, (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + (b.getUTCDate() > a.getUTCDate() ? 1 : 0));
}

const money = (n: number): string => n.toFixed(2);

/** Raising an invoice for a signed contract: its lines from the contract to start with, each editable. */
export function RaiseInvoice({ organisationId, contract, onClose }: { organisationId: string; contract: Contract; onClose: () => void }) {
  const say = useToast();
  const raise = useStaffMutation('raiseOrganisationContractInvoice');
  const months = termMonths(contract.termStart, contract.termEnd);
  const [lines, setLines] = useState([
    { description: 'Platform fee', amount: money(Number(contract.platformFee) * months / 12) },
    { description: `Seats: ${contract.seatCount} at ${pounds(contract.seatRate)} a month for ${months} months`, amount: money(contract.seatCount * Number(contract.seatRate) * months) },
  ]);
  const [periodStart, setPeriodStart] = useState(contract.termStart);
  const [periodEnd, setPeriodEnd] = useState(contract.termEnd);
  const [billingEmail, setBillingEmail] = useState(contract.billingEmail ?? '');
  const [purchaseOrder, setPurchaseOrder] = useState(contract.purchaseOrderRef ?? '');
  const [requestKey] = useState(() => crypto.randomUUID());
  const valid = lines.every((l) => l.description.trim() !== '' && /^\d{1,12}(\.\d{1,2})?$/.test(l.amount.trim())) && periodEnd >= periodStart;
  return (
    <Dialog open onClose={onClose} title="Raise an invoice" size="lg" busy={raise.pending}
      description="Drafted in Silo's Xero with VAT at 20%, the purchase order as its reference and the contract's payment terms. You send it next.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await raise.run({
          params: { organisationId, contractId: contract.id },
          body: {
            lines: lines.map((l) => ({ description: l.description.trim(), amount: l.amount.trim() })), periodStart, periodEnd, requestKey,
            ...(billingEmail.trim() === '' ? {} : { billingEmail: billingEmail.trim() }), ...(purchaseOrder.trim() === '' ? {} : { purchaseOrder: purchaseOrder.trim() }),
          },
        });
        if (r.ok) {
          say(r.data.ledgerInvoiceId !== null ? `Drafted in Xero as ${r.data.ledgerNumber ?? 'a new invoice'}. Send it when it is right.` : 'Invoice raised and sent through Stripe.');
          onClose();
        }
      }}>
        {lines.map((l, i) => (
          <div key={i} className={own.lineRow}>
            <TextField label={`Line ${i + 1}`} required value={l.description} maxLength={200}
              onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
            <TextField label={`Line ${i + 1} amount (£, before VAT)`} inputMode="decimal" required value={l.amount}
              onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
          </div>
        ))}
        <div className={own.grid}>
          <TextField label="For the period from" type="date" required value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} />
          <TextField label="To" type="date" required value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} hint="Its last day" />
          <TextField label="Purchase order" value={purchaseOrder} maxLength={100} onChange={(e) => setPurchaseOrder(e.target.value)} />
        </div>
        <TextField label="Customer's accounts email" type="email" value={billingEmail} maxLength={320} onChange={(e) => setBillingEmail(e.target.value)}
          hint="Xero emails the invoice here, and it is kept for the next." />
        {raise.error !== undefined ? <ErrorMessage error={raise.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={raise.pending} blocked={raise.blocked} disabled={!valid}>Raise the invoice</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** A credit note against an invoice sent from Xero: an amount before VAT, and why. */
function CreditInvoice({ organisationId, invoice, onClose }: { organisationId: string; invoice: Invoice; onClose: () => void }) {
  const say = useToast();
  const credit = useStaffMutation('creditOrganisationInvoice');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [requestKey] = useState(() => crypto.randomUUID());
  const valid = /^\d{1,12}(\.\d{1,2})?$/.test(amount.trim()) && Number(amount) > 0 && reason.trim() !== '';
  return (
    <Dialog open onClose={onClose} title={`Credit ${invoice.ledgerNumber ?? 'the invoice'}`} busy={credit.pending}
      description="A credit note is raised in Xero and allocated to this invoice: what is due falls by the amount, with its VAT. Use it when an amendment reduces an invoice already sent.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await credit.run({ params: { organisationId, invoiceId: invoice.id }, body: { amount: amount.trim(), reason: reason.trim(), requestKey } });
        if (r.ok) {
          say(`Credited ${pounds(r.data.amountCredited)} against ${r.data.ledgerNumber ?? 'the invoice'}, VAT included.`);
          onClose();
        }
      }}>
        <TextField label="Amount (£, before VAT)" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        <TextField label="Why" required value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} hint="Shown on the credit note, such as the amendment that reduced it." />
        {credit.error !== undefined ? <ErrorMessage error={credit.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={credit.pending} blocked={credit.blocked} disabled={!valid}>Raise the credit note</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** The organisation's invoices, a draft in Xero sent from here. */
export function Invoices({ organisationId, invoices }: { organisationId: string; invoices: readonly Invoice[] }) {
  const say = useToast();
  const send = useStaffMutation('sendOrganisationInvoice');
  const creditBlocked = useBlocked('creditOrganisationInvoice');
  const [crediting, setCrediting] = useState<Invoice | undefined>(undefined);
  return (
    <>
      {send.error !== undefined ? <ErrorMessage error={send.error} /> : null}
      <DataTable<Invoice> label="Invoices" rows={invoices} rowKey={(i) => i.id} columns={[
        { id: 'number', header: 'Invoice', primary: true, cell: (i) => <span className={own.figure}>{i.ledgerNumber ?? (i.manual ? 'Recorded by hand' : 'Stripe')}</span> },
        { id: 'period', header: 'For', cell: (i) => i.periodCovered },
        { id: 'amount', header: 'Amount', align: 'end', cell: (i) => <span className={own.figure}>{pounds(i.amount)}</span> },
        { id: 'paid', header: 'Paid', align: 'end', cell: (i) => (Number(i.amountPaid) === 0 ? '—' : <span className={own.figure}>{pounds(i.amountPaid)}</span>) },
        { id: 'due', header: 'Due', cell: (i) => i.dueDate },
        { id: 'po', header: 'Purchase order', cell: (i) => i.purchaseOrder ?? '—' },
        { id: 'state', header: 'State', cell: (i) => {
          const part = i.status !== 'paid' && Number(i.amountPaid) > 0;
          return <Badge tone={part ? 'warn' : STATE[i.status].tone}>{part ? 'Part paid' : STATE[i.status].label}</Badge>;
        } },
        { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (i) => (i.status === 'draft' && i.ledgerInvoiceId !== null
          ? <Button size="sm" variant="primary" pending={send.pending} blocked={send.blocked}
            onClick={() => void send.run({ params: { organisationId, invoiceId: i.id } })
              .then((r) => r.ok && say(`${r.data.ledgerNumber ?? 'The invoice'} sent: Xero has emailed it to the customer.`))}>Send</Button>
          : i.ledgerInvoiceId !== null && (i.status === 'open' || i.status === 'overdue' || i.status === 'paid')
            ? <Button size="sm" blocked={creditBlocked} onClick={() => setCrediting(i)}>Credit</Button> : null) },
      ]} />
      {crediting !== undefined ? <CreditInvoice organisationId={organisationId} invoice={crediting} onClose={() => setCrediting(undefined)} /> : null}
    </>
  );
}
