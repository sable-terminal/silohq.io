'use client';

// An organisation's Enterprise contracts in the staff console (ENG-745), as the billing service runs them (spec 74.3 to
// 74.6): terms priced into a quote, with its cost, margin and floor; drafted, or held for margin approval below the
// floor, which someone other than its author gives; activated once signed, the customer's signatory named and the member
// of staff activating it the countersignature. Each step says whether it worked.

import { useMemo, useState } from 'react';
import { Badge } from '../../../src/components/badge.component.tsx';
import { Banner } from '../../../src/components/banner.component.tsx';
import { Button } from '../../../src/components/button.component.tsx';
import { Dialog } from '../../../src/components/dialog.component.tsx';
import { Checkbox, FormActions, TextField } from '../../../src/components/field.component.tsx';
import { Properties } from '../../../src/components/page.component.tsx';
import { ErrorMessage } from '../../../src/components/states.component.tsx';
import { DataTable } from '../../../src/components/table.component.tsx';
import { useToast } from '../../../src/components/toast.component.tsx';
import styles from '../../../src/views/settings/settings.view.module.css';
import { useBlocked, useStaffMutation, useStaffSelf, type StaffIn, type StaffOut } from './data.ts';
import { CONTRACT, percent, pounds } from './labels.ts';
import own from './contracts.module.css';
import { RaiseInvoice } from './invoices.tsx';
import { UploadPurchaseOrder } from './purchaseOrders.tsx';

type Contract = StaffOut<'listOrganisationContracts'>['contracts'][number];
type Terms = StaffIn<'quoteOrganisationContract'>['body']['terms'];
type Quote = StaffOut<'quoteOrganisationContract'>;

const CAPABILITIES = [
  { id: 'sso', label: 'Single sign-on' }, { id: 'scim', label: 'User provisioning (SCIM)' }, { id: 'custom_roles', label: 'Custom roles' },
  { id: 'dedicated', label: 'Dedicated cell' }, { id: 'sovereign', label: 'UK sovereign' },
] as const;
type Capability = (typeof CAPABILITIES)[number]['id'];

const GB = 1024 ** 3;
const today = (): string => new Date().toISOString().slice(0, 10);
/** A year's term from the day given: its last day, the day before the anniversary (both days count, as billing reckons a term). */
const yearFrom = (start: string): string => {
  const end = new Date(`${start}T00:00:00Z`);
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  end.setUTCDate(end.getUTCDate() - 1);
  return end.toISOString().slice(0, 10);
};

interface Draft {
  platformFee: string; seatCount: string; seatRate: string; tokenAllocation: string; dailyTokenLimit: string; simulationAllocation: string;
  storageGb: string; capabilities: Capability[]; termStart: string; termEnd: string; paymentTerms: string; purchaseOrderRef: string;
}

const START: Draft = {
  platformFee: '30000', seatCount: '25', seatRate: '50', tokenAllocation: '5000', dailyTokenLimit: '200', simulationAllocation: '30',
  storageGb: '500', capabilities: ['sso'], termStart: today(), termEnd: yearFrom(today()), paymentTerms: 'Net 30', purchaseOrderRef: '',
};

const whole = (text: string): number | undefined => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : undefined);
const money = (text: string): string | undefined => (/^\d{1,12}(?:\.\d{1,2})?$/.test(text.trim()) ? text.trim() : undefined);

/** The terms the draft gives, or the first field to put right. */
function termsOf(d: Draft): { terms: Terms } | { field: keyof Draft; problem: string } {
  const platformFee = money(d.platformFee);
  if (platformFee === undefined) return { field: 'platformFee', problem: 'Pounds a year, up to two decimal places' };
  const seatCount = whole(d.seatCount);
  if (seatCount === undefined || seatCount < 1) return { field: 'seatCount', problem: 'A whole number, 1 or more' };
  const seatRate = money(d.seatRate);
  if (seatRate === undefined) return { field: 'seatRate', problem: 'Pounds a seat a month, up to two decimal places' };
  const tokenAllocation = whole(d.tokenAllocation);
  if (tokenAllocation === undefined) return { field: 'tokenAllocation', problem: 'A whole number' };
  const dailyTokenLimit = whole(d.dailyTokenLimit);
  if (dailyTokenLimit === undefined) return { field: 'dailyTokenLimit', problem: 'A whole number' };
  const simulationAllocation = whole(d.simulationAllocation);
  if (simulationAllocation === undefined) return { field: 'simulationAllocation', problem: 'A whole number' };
  const storageGb = whole(d.storageGb);
  if (storageGb === undefined) return { field: 'storageGb', problem: 'Whole gigabytes' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.termStart)) return { field: 'termStart', problem: 'A date' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.termEnd) || d.termEnd <= d.termStart) return { field: 'termEnd', problem: 'A date after the start' };
  if (d.paymentTerms.trim() === '') return { field: 'paymentTerms', problem: 'Say the payment terms, such as Net 30' };
  return {
    terms: {
      platformFee, seatCount, seatRate, tokenAllocation, dailyTokenLimit, simulationAllocation, storageIncludedBytes: storageGb * GB,
      liveObjectsLimit: null, storageRate: '0.1', capabilities: d.capabilities, sovereign: d.capabilities.includes('sovereign'),
      fdeOnboardingBundled: false, termStart: d.termStart, termEnd: d.termEnd, paymentTerms: d.paymentTerms.trim(),
      ...(d.purchaseOrderRef.trim() === '' ? {} : { purchaseOrderRef: d.purchaseOrderRef.trim() }),
    },
  };
}

/** Silo's own references ("(spec 74.7)") left out of what a person reads, as the web client leaves them out. */
const plain = (text: string): string => text.replace(/\s*\((?:spec|open decision|decision|D)\s?\d[^)]*\)/gi, '').trim();

/** A quote as staff read it: the value, Silo's cost, the margin against the floor. */
function QuoteFigures({ quote }: { quote: Quote }) {
  return (
    <section className={own.quote} aria-label="Quote">
      {quote.belowFloor ? (
        <Banner tone="warn" title="Below the margin floor">
          A margin of {percent(quote.margin)} is under the floor of {percent(quote.floor)}. The contract waits for approval by another member of staff before it can be activated.
        </Banner>
      ) : null}
      {quote.warning !== null ? <p className={styles.muted}>{plain(quote.warning)}</p> : null}
      <Properties columns={3} items={[
        ['A year', <span key="a" className={styles.mono}>{pounds(quote.annualValue)}</span>],
        [`Over the term (${quote.termMonths} months)`, <span key="p" className={styles.mono}>{pounds(quote.price)}</span>],
        ['Silo\'s cost', <span key="c" className={styles.mono}>{pounds(quote.cost.total)}</span>],
        ['Margin', <span key="m" className={styles.mono}>{percent(quote.margin)}</span>],
        ['Floor', <span key="f" className={styles.mono}>{percent(quote.floor)}</span>],
        ['Costed from', quote.costBasis === 'estimate' ? 'An estimate' : quote.costBasis === 'route_prices' ? 'Each model route\'s prices' : 'Measured tokens'],
      ]} />
    </section>
  );
}

/** A new contract: its terms, priced, then drafted. */
export function NewContract({ organisationId, organisationName, onClose }: { organisationId: string; organisationName: string; onClose: () => void }) {
  const say = useToast();
  const quote = useStaffMutation('quoteOrganisationContract');
  const create = useStaffMutation('createOrganisationContract');
  const [draft, setDraft] = useState<Draft>(START);
  const [priced, setPriced] = useState<{ terms: string; quote: Quote } | undefined>(undefined);
  const checked = useMemo(() => termsOf(draft), [draft]);
  const termsKey = 'terms' in checked ? JSON.stringify(checked.terms) : undefined;
  const current = priced !== undefined && priced.terms === termsKey ? priced.quote : undefined;
  const set = (key: keyof Draft) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: e.target.value }));
  const problem = (key: keyof Draft) => ('field' in checked && checked.field === key ? checked.problem : undefined);
  const busy = quote.pending || create.pending;
  return (
    <Dialog open onClose={onClose} title="New contract" size="lg" busy={busy}
      description={`Enterprise terms for ${organisationName}. Price them to see Silo's cost and margin, then draft the contract.`}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        if (!('terms' in checked)) return;
        if (current === undefined) {
          const r = await quote.run({ params: { organisationId }, body: { terms: checked.terms, levers: {} } });
          if (r.ok) setPriced({ terms: termsKey!, quote: r.data });
          return;
        }
        const r = await create.run({ params: { organisationId }, body: { terms: checked.terms, levers: {} } });
        if (r.ok) {
          say(r.data.contract.status === 'awaiting_margin_approval'
            ? 'Contract drafted. It is below the margin floor, so another member of staff approves it next.'
            : 'Contract drafted. Activate it once it is signed.');
          onClose();
        }
      }}>
        <div className={own.grid}>
          <TextField label="Platform fee (£ a year)" inputMode="decimal" required value={draft.platformFee} onChange={set('platformFee')} error={problem('platformFee')} />
          <TextField label="Seats" inputMode="numeric" required value={draft.seatCount} onChange={set('seatCount')} error={problem('seatCount')} />
          <TextField label="Seat rate (£ a seat a month)" inputMode="decimal" required value={draft.seatRate} onChange={set('seatRate')} error={problem('seatRate')} />
          <TextField label="Tokens a seat a month" inputMode="numeric" required value={draft.tokenAllocation} onChange={set('tokenAllocation')} error={problem('tokenAllocation')} />
          <TextField label="Tokens a person a day" inputMode="numeric" required value={draft.dailyTokenLimit} onChange={set('dailyTokenLimit')} error={problem('dailyTokenLimit')} />
          <TextField label="Simulations a seat a month" inputMode="numeric" required value={draft.simulationAllocation} onChange={set('simulationAllocation')} error={problem('simulationAllocation')} />
          <TextField label="Storage included (GB)" inputMode="numeric" required value={draft.storageGb} onChange={set('storageGb')} error={problem('storageGb')} />
          <TextField label="Term starts" type="date" required value={draft.termStart} onChange={set('termStart')} error={problem('termStart')} />
          <TextField label="Term ends" type="date" required value={draft.termEnd} onChange={set('termEnd')} error={problem('termEnd')} hint="Its last day" />
          <TextField label="Payment terms" required value={draft.paymentTerms} onChange={set('paymentTerms')} error={problem('paymentTerms')} />
          <TextField label="Purchase order (optional)" value={draft.purchaseOrderRef} onChange={set('purchaseOrderRef')} />
        </div>
        <fieldset className={own.capabilities}>
          <legend className={own.legend}>Included</legend>
          {CAPABILITIES.map((c) => (
            <Checkbox key={c.id} label={c.label} checked={draft.capabilities.includes(c.id)}
              onChange={(e) => setDraft((d) => ({ ...d, capabilities: e.target.checked ? [...d.capabilities, c.id] : d.capabilities.filter((x) => x !== c.id) }))} />
          ))}
        </fieldset>
        {current !== undefined ? <QuoteFigures quote={current} /> : priced !== undefined ? <p className={styles.muted}>The terms have changed since they were priced: price them again.</p> : null}
        {quote.error !== undefined ? <ErrorMessage error={quote.error} /> : null}
        {create.error !== undefined ? <ErrorMessage error={create.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          {current === undefined
            ? <Button type="submit" variant="primary" pending={quote.pending} blocked={quote.blocked} disabled={'field' in checked}>Price it</Button>
            : <Button type="submit" variant="primary" pending={create.pending} blocked={create.blocked}>Draft the contract</Button>}
        </FormActions>
      </form>
    </Dialog>
  );
}

/** Activating a signed contract: the customer's signatory; Silo's countersignature is the member of staff. */
function Activate({ organisationId, contract, onClose }: { organisationId: string; contract: Contract; onClose: () => void }) {
  const say = useToast();
  const activate = useStaffMutation('activateOrganisationContract');
  const [signedBy, setSignedBy] = useState('');
  return (
    <Dialog open onClose={onClose} title="Activate the contract" busy={activate.pending}
      description="Once it is signed. Its seats, allowances and the Enterprise plan apply to the organisation at once, and you countersign it.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await activate.run({ params: { organisationId, contractId: contract.id }, body: { version: String(contract.version), signedBy: signedBy.trim() } });
        if (r.ok) {
          say('Contract activated. The organisation is on Enterprise with its terms.');
          onClose();
        }
      }}>
        <TextField label="Signed for the customer by" required value={signedBy} maxLength={200} onChange={(e) => setSignedBy(e.target.value)}
          hint="Their name and role, as on the signed contract." />
        {activate.error !== undefined ? <ErrorMessage error={activate.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={activate.pending} blocked={activate.blocked} disabled={signedBy.trim() === ''}>Activate</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

/** The organisation's contracts, each with the step it is waiting for. */
export function Contracts({ organisationId, contracts, onPurchaseOrder, deployed, onDeploy }: {
  organisationId: string; contracts: readonly Contract[]; onPurchaseOrder: (id: string) => void; deployed: ReadonlySet<string>; onDeploy: (contractId: string) => void;
}) {
  const say = useToast();
  const me = useStaffSelf();
  const approve = useStaffMutation('approveOrganisationContractMargin');
  const activateBlocked = useBlocked('activateOrganisationContract');
  const raiseBlocked = useBlocked('raiseOrganisationContractInvoice');
  const deployBlocked = useBlocked('startOrganisationDeployment');
  const [activating, setActivating] = useState<Contract | undefined>(undefined);
  const [raising, setRaising] = useState<Contract | undefined>(undefined);
  return (
    <>
      {approve.error !== undefined ? <ErrorMessage error={approve.error} /> : null}
      <DataTable<Contract> label="Contracts" rows={contracts} rowKey={(c) => c.id} columns={[
        { id: 'term', header: 'Term', primary: true, cell: (c) => `${c.termStart} to ${c.termEnd}` },
        { id: 'state', header: 'State', cell: (c) => <Badge tone={CONTRACT[c.status]?.tone ?? 'neutral'}>{CONTRACT[c.status]?.label ?? c.status}</Badge> },
        { id: 'seats', header: 'Seats', align: 'end', cell: (c) => c.seatCount.toLocaleString('en-GB') },
        { id: 'fee', header: 'Platform fee', align: 'end', cell: (c) => <span className={own.figure}>{pounds(c.platformFee)}</span> },
        { id: 'margin', header: 'Margin', align: 'end', cell: (c) => (c.quotedMargin === null ? '—' : <span className={own.figure}>{percent(c.quotedMargin)}</span>) },
        { id: 'by', header: 'Drafted by', cell: (c) => (c.createdBy === me?.operatorId ? 'You' : 'Another member of staff') },
        { id: 'next', header: <span className="visually-hidden">Next step</span>, align: 'end', cell: (c) => {
          if (c.status === 'awaiting_margin_approval') {
            const mine = c.createdBy === me?.operatorId;
            return (
              <Button size="sm" pending={approve.pending} blocked={approve.blocked ?? (mine ? 'Approved by someone other than its author.' : undefined)}
                onClick={() => void approve.run({ params: { organisationId, contractId: c.id }, body: { version: String(c.version) } })
                  .then((r) => r.ok && say('Margin approved. The contract can be activated once it is signed.'))}>Approve margin</Button>
            );
          }
          if (c.status === 'draft') return <Button size="sm" variant="primary" blocked={activateBlocked} onClick={() => setActivating(c)}>Activate</Button>;
          return c.status === 'active' ? (
            <span className={styles.row}>
              {c.countersignedAt !== null ? <span className={styles.muted}>Signed by {c.signedBy}</span> : null}
              {deployed.has(c.id) ? null : <Button size="sm" variant="primary" blocked={deployBlocked} onClick={() => onDeploy(c.id)}>Deploy</Button>}
              <UploadPurchaseOrder organisationId={organisationId} contractId={c.id} onUploaded={onPurchaseOrder} />
              <Button size="sm" blocked={raiseBlocked} onClick={() => setRaising(c)}>Raise invoice</Button>
            </span>
          ) : null;
        } },
      ]} />
      {activating !== undefined ? <Activate organisationId={organisationId} contract={activating} onClose={() => setActivating(undefined)} /> : null}
      {raising !== undefined ? <RaiseInvoice organisationId={organisationId} contract={raising} onClose={() => setRaising(undefined)} /> : null}
    </>
  );
}
