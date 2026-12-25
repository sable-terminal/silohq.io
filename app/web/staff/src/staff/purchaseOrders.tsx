'use client';

// A customer's purchase order in the staff console (ENG-746): uploaded against a contract, read inside the cell, each
// field set beside the document's text for staff to confirm or correct, checked against the contract field by field,
// and invoiced (drafted in Silo's Xero where it is connected). A mismatch needs a reason, kept with the PO.

import { useEffect, useRef, useState } from 'react';
import { Badge } from '../../../src/components/badge.component.tsx';
import { Banner } from '../../../src/components/banner.component.tsx';
import { Button } from '../../../src/components/button.component.tsx';
import { Dialog } from '../../../src/components/dialog.component.tsx';
import { FormActions, TextArea, TextField } from '../../../src/components/field.component.tsx';
import { ErrorMessage, Loading } from '../../../src/components/states.component.tsx';
import { DataTable } from '../../../src/components/table.component.tsx';
import { useToast } from '../../../src/components/toast.component.tsx';
import styles from '../../../src/views/settings/settings.view.module.css';
import { staffCall } from './client.ts';
import { useBlocked, useStaffMutation, useStaffQuery, type StaffOut } from './data.ts';
import { pounds } from './labels.ts';
import own from './contracts.module.css';
import po from './purchaseOrders.module.css';

type PurchaseOrder = StaffOut<'listOrganisationPurchaseOrders'>['purchaseOrders'][number];
type Fields = PurchaseOrder['fields'];

const MAX_BYTES = 10 * 1024 * 1024;

/** A file's bytes as base64, in pieces so a large one does not overflow the call stack. */
async function base64Of(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Uploading a PO against a contract: a PDF, an image or text; read at once, then reviewed. */
export function UploadPurchaseOrder({ organisationId, contractId, onUploaded }: { organisationId: string; contractId: string; onUploaded: (id: string) => void }) {
  const input = useRef<HTMLInputElement | null>(null);
  const upload = useStaffMutation('uploadOrganisationPurchaseOrder');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  return (
    <>
      <input ref={input} type="file" accept=".pdf,.png,.jpg,.jpeg,.txt,application/pdf,image/png,image/jpeg,text/plain" className="visually-hidden"
        aria-label="Purchase order file" onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file === undefined) return;
          if (file.size > MAX_BYTES) {
            setProblem('A purchase order is at most 10 MB.');
            return;
          }
          setProblem(undefined);
          const r = await upload.run({ params: { organisationId, contractId }, body: { filename: file.name, contentBase64: await base64Of(file) } });
          if (r.ok) onUploaded(r.data.id);
        }} />
      <Button size="sm" pending={upload.pending} blocked={upload.blocked} onClick={() => input.current?.click()}>Upload PO</Button>
      {problem !== undefined ? <span className={styles.muted} role="alert">{problem}</span> : null}
      {upload.error !== undefined ? <ErrorMessage error={upload.error} /> : null}
    </>
  );
}

const LABELS: { key: keyof Fields; label: string; type?: string; hint?: string }[] = [
  { key: 'poNumber', label: 'PO number' },
  { key: 'amount', label: 'Amount', hint: 'The PO\'s total, as written' },
  { key: 'currency', label: 'Currency', hint: 'A three-letter code, such as GBP' },
  { key: 'buyer', label: 'Buyer' },
  { key: 'accountsEmail', label: 'Accounts email', type: 'email', hint: 'Where the invoice is emailed' },
  { key: 'billingAddress', label: 'Billing address' },
  { key: 'periodStart', label: 'Period from', type: 'date' },
  { key: 'periodEnd', label: 'Period to', type: 'date', hint: 'Its last day' },
];

const blank = (value: string | null): string => value ?? '';
const valueOf = (key: keyof Fields, text: string): string | null => {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return key === 'currency' ? trimmed.toUpperCase() : key === 'accountsEmail' ? trimmed.toLowerCase() : trimmed;
};

/** A PO's review: its fields beside its text, the check against the contract, and the invoice raised from it. */
export function PurchaseOrderReview({ organisationId, purchaseOrderId, onClose }: { organisationId: string; purchaseOrderId: string; onClose: () => void }) {
  const say = useToast();
  const read = useStaffQuery('readOrganisationPurchaseOrder', { params: { organisationId, purchaseOrderId } });
  const save = useStaffMutation('updateOrganisationPurchaseOrder');
  const invoice = useStaffMutation('invoiceOrganisationPurchaseOrder');
  const [fields, setFields] = useState<Record<keyof Fields, string> | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [requestKey] = useState(() => crypto.randomUUID());
  const [image, setImage] = useState<string | undefined>(undefined);
  const data = read.data;
  useEffect(() => {
    if (data !== undefined && fields === undefined) {
      setFields(Object.fromEntries(LABELS.map((l) => [l.key, blank(data.fields[l.key])])) as Record<keyof Fields, string>);
    }
  }, [data, fields]);
  useEffect(() => {
    if (data === undefined || !data.contentType.startsWith('image/')) return undefined;
    let url: string | undefined;
    void staffCall('readOrganisationPurchaseOrderFile', { params: { organisationId, purchaseOrderId } }).then((f) => {
      const bytes = Uint8Array.from(atob(f.contentBase64), (c) => c.charCodeAt(0));
      url = URL.createObjectURL(new Blob([bytes], { type: f.contentType }));
      setImage(url);
    });
    return () => { if (url !== undefined) URL.revokeObjectURL(url); };
  }, [data, organisationId, purchaseOrderId]);
  const open = async () => {
    const f = await staffCall('readOrganisationPurchaseOrderFile', { params: { organisationId, purchaseOrderId } });
    const bytes = Uint8Array.from(atob(f.contentBase64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: f.contentType }));
    const a = document.createElement('a');
    a.href = url;
    a.download = f.filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const asFields = (): Fields => Object.fromEntries(LABELS.map((l) => [l.key, valueOf(l.key, fields?.[l.key] ?? '')])) as Fields;
  const changed = data !== undefined && fields !== undefined && LABELS.some((l) => (data.fields[l.key] ?? '') !== (valueOf(l.key, fields[l.key]) ?? ''));
  const invoiced = data?.status === 'invoiced';
  return (
    <Dialog open onClose={onClose} title={data === undefined ? 'Purchase order' : `Purchase order ${data.fields.poNumber ?? data.filename}`} size="lg" drawer
      busy={save.pending || invoice.pending}
      description="Read from the document. Check each field against it and correct any; the check against the contract follows what you save.">
      {data === undefined || fields === undefined ? <Loading label="Reading the purchase order" /> : (
        <div className={styles.stack} data-grow-host="">
          {invoiced ? <Banner tone="ok" title="Invoiced">An invoice was raised from this purchase order.{data.mismatchReason === null ? '' : ` Invoiced though it did not match: ${data.mismatchReason}`}</Banner> : null}
          <div className={po.split}>
            <section aria-label="The document" className={po.document}>
              <div className={styles.row}>
                <span className={styles.muted}>{data.filename}{data.readMethod === 'ocr' ? ', read by OCR' : data.readMethod === null ? ', no text could be read' : ''}</span>
                <Button size="sm" icon="download" onClick={() => void open()}>Open the document</Button>
              </div>
              {image !== undefined ? <img src={image} alt={`The purchase order ${data.filename}`} className={po.image} /> : null}
              <pre className={po.text}>{data.text === '' ? 'No text could be read from it: enter its fields from the document.' : data.text}</pre>
            </section>
            <form className={styles.form} onSubmit={async (e) => {
              e.preventDefault();
              const r = await save.run({ params: { organisationId, purchaseOrderId }, body: { fields: asFields() } });
              if (r.ok) say('Saved. The check against the contract is updated.');
            }}>
              {LABELS.map((l) => (
                <TextField key={l.key} label={l.label} type={l.type ?? 'text'} value={fields[l.key]} disabled={invoiced} hint={l.hint}
                  onChange={(e) => setFields((f) => ({ ...f!, [l.key]: e.target.value }))} />
              ))}
              {save.error !== undefined ? <ErrorMessage error={save.error} /> : null}
              {!invoiced ? <FormActions><Button type="submit" pending={save.pending} blocked={save.blocked} disabled={!changed}>Save corrections</Button></FormActions> : null}
            </form>
          </div>
          <section aria-label="Against the contract" className={own.quote}>
            <h3 className={po.heading}>Against the contract</h3>
            {data.check.due !== null ? (
              <p className={styles.muted}>The contract says £{data.check.due.net} before VAT (£{data.check.due.gross} with it) is due for {data.check.due.months} months.</p>
            ) : null}
            <ul className={po.results}>
              {data.check.results.map((r) => (
                <li key={r.field}><Badge tone={r.ok ? 'ok' : 'warn'}>{r.ok ? 'Matches' : 'Check'}</Badge> {r.said}</li>
              ))}
            </ul>
            {!invoiced ? (
              <>
                {!data.check.matches ? (
                  <TextArea label="Why invoice it anyway" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)}
                    hint="Kept with the purchase order, for whoever looks at it next." />
                ) : null}
                {invoice.error !== undefined ? <ErrorMessage error={invoice.error} /> : null}
                <FormActions>
                  <Button variant="primary" pending={invoice.pending} blocked={invoice.blocked} disabled={changed || (!data.check.matches && reason.trim() === '')}
                    onClick={() => void invoice.run({ params: { organisationId, purchaseOrderId }, body: { requestKey, ...(data.check.matches ? {} : { mismatchReason: reason.trim() }) } })
                      .then((r) => {
                        if (r.ok) {
                          say(r.data.invoice.ledgerInvoiceId !== null ? `Drafted in Xero as ${r.data.invoice.ledgerNumber ?? 'a new invoice'}. Send it from Invoices below when it is right.` : 'Invoice raised.');
                          onClose();
                        }
                      })}>Create the invoice</Button>
                </FormActions>
                {changed ? <p className={styles.muted}>Save your corrections first: the invoice follows what is saved.</p> : null}
              </>
            ) : null}
          </section>
        </div>
      )}
      {read.error !== undefined ? <ErrorMessage error={read.error} /> : null}
    </Dialog>
  );
}

/** The organisation's purchase orders, each opened to review. */
export function PurchaseOrders({ purchaseOrders, onOpen }: { purchaseOrders: readonly PurchaseOrder[]; onOpen: (id: string) => void }) {
  const blocked = useBlocked('readOrganisationPurchaseOrder');
  return (
    <DataTable<PurchaseOrder> label="Purchase orders" rows={purchaseOrders} rowKey={(p) => p.id} columns={[
      { id: 'number', header: 'PO', primary: true, cell: (p) => <span className={own.figure}>{p.fields.poNumber ?? p.filename}</span> },
      { id: 'amount', header: 'Amount', align: 'end', cell: (p) => (p.fields.amount === null ? '—' : <span className={own.figure}>{p.fields.currency === 'GBP' || p.fields.currency === null ? pounds(p.fields.amount) : `${p.fields.currency} ${p.fields.amount}`}</span>) },
      { id: 'period', header: 'Period', cell: (p) => (p.fields.periodStart === null ? '—' : `${p.fields.periodStart} to ${p.fields.periodEnd ?? '?'}`) },
      { id: 'check', header: 'Against the contract', cell: (p) => <Badge tone={p.check.matches ? 'ok' : 'warn'}>{p.check.matches ? 'Matches' : 'Check'}</Badge> },
      { id: 'state', header: 'State', cell: (p) => <Badge tone={p.status === 'invoiced' ? 'info' : 'neutral'}>{p.status === 'invoiced' ? 'Invoiced' : 'To invoice'}</Badge> },
      { id: 'act', header: <span className="visually-hidden">Act</span>, align: 'end', cell: (p) => <Button size="sm" blocked={blocked} onClick={() => onOpen(p.id)}>Review</Button> },
    ]} />
  );
}
