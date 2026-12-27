'use client';

// Billing (spec 71–74): the plan and what it entitles the organisation to, its invoices, choosing
// a plan (ENG-744: Starter, Professional or Business, per user and paid yearly; at the provider's
// checkout the first time, here after that) and managing payment in the provider's portal; buying tokens
// (in hundreds, never expiring) and simulations; every token spent, by whom and on what; each
// member's allowance this period and whether it tops itself up; and enterprise contracts with
// how much of their allocation is used.

import { useState, type ReactNode } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Badge, type Tone } from '../../components/badge.component.tsx';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Dialog } from '../../components/dialog.component.tsx';
import { FormActions, RadioGroup, SelectField, Switch, TextField } from '../../components/field.component.tsx';
import { Page, Panel, Properties, Section, Toolbar } from '../../components/page.component.tsx';
import { PagesView, QueryView } from '../../components/query.component.tsx';
import { EmptyNote, EmptyState, ErrorMessage } from '../../components/states.component.tsx';
import { DataTable } from '../../components/table.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useToast } from '../../components/toast.component.tsx';
import { useMutation, usePages, useQuery } from '../../data/query.data.ts';
import { useDirectory } from '../../hooks/directory.hook.ts';
import { useParams } from '../../hooks/params.hook.ts';
import { useWorkspace } from '../../shell/context.shell.tsx';
import { formatBytes, humanise, plural } from '../../utils/format.util.ts';
import { money as pence, PLAN_IDS, planRank, PLANS, priceOf, SELF_SERVE, type PlanId } from '../entry/plans.view.ts';
import { PriceBreakdown } from '../entry/price.view.tsx';
import styles from './settings.view.module.css';

type Billing = Output<'readBilling'>;
const crumbs = [{ label: 'Settings', href: '/settings/' }];
const STATUS: Record<Billing['billingStatus'], { label: string; tone: Tone }> = {
  awaiting_payment: { label: 'Not paid for yet', tone: 'warn' }, active: { label: 'Active', tone: 'ok' }, past_due: { label: 'Payment overdue', tone: 'warn' }, suspended: { label: 'Suspended', tone: 'danger' }, cancelled: { label: 'Cancelled', tone: 'neutral' },
};
const INVOICE: Record<Billing['invoices'][number]['status'], { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' }, open: { label: 'Open', tone: 'info' }, overdue: { label: 'Overdue', tone: 'danger' }, paid: { label: 'Paid', tone: 'ok' }, void: { label: 'Void', tone: 'neutral' },
};
const money = (amount: string, currency: string) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(Number(amount));
const count = (n: number | string) => Number(n).toLocaleString();

/** /settings/billing/: the plan, its entitlement, invoices, checkout, the portal and purchases. */
export function Billing() {
  const say = useToast();
  const read = useQuery('readBilling', {});
  const portal = useMutation('openBillingPortal');
  const [changing, setChanging] = useState(false);
  const [buying, setBuying] = useState(false);
  return (
    <Page title="Plan and invoices" description="Your plan, what it gives your organisation, and what you have been charged." crumbs={crumbs} width="full"
      actions={read.data?.billingStatus === 'awaiting_payment' ? undefined : (
        <div className={styles.row}>
          <Button blocked={portal.blocked} pending={portal.pending} onClick={() => void portal.run({}).then((r) => {
            if (r.ok) window.location.assign(r.data.portalUrl);
          })}>Payment details</Button>
          <Button onClick={() => setBuying(true)}>Buy tokens or simulations</Button>
          <Button variant="primary" onClick={() => setChanging(true)}>Change plan</Button>
        </div>
      )}>
      <QueryView query={read} what="Billing">
        {(b) => (
          <div className={styles.stack} data-grow-host="">
            {portal.error !== undefined ? <ErrorMessage error={portal.error} /> : null}
            {b.billingStatus === 'awaiting_payment' ? (
              b.pilot?.status === 'awaiting_payment'
                ? <Banner tone="warn" urgent title="Pay for your pilot to start">Nothing can be added or changed in your organisation until the pilot is paid for. Silo opens as soon as the payment arrives.</Banner>
                : (
                  <Banner tone="warn" urgent title="Pay for your plan to start" action={<Button variant="primary" onClick={() => setChanging(true)}>Choose a plan and pay</Button>}>
                    Nothing can be added or changed in your organisation until its plan is paid for. Choose the plan and its users, then pay at the checkout:
                    Silo opens as soon as the payment arrives.
                  </Banner>
                )
            ) : null}
            {b.billingStatus === 'past_due' ? <Banner tone="warn" title="Payment is overdue">Update your payment details to keep everything running.</Banner> : null}
            {b.billingStatus === 'suspended' && b.pilot?.status !== 'ended' ? <Banner tone="danger" urgent title="Your organisation is suspended">Its data is safe and can be exported; Actions, Crons and connections are paused until payment is made.</Banner> : null}
            {b.pilot !== null ? <PilotSection pilot={b.pilot} onChoosePlan={() => setChanging(true)} /> : null}
            <Section title="Plan">
              <Panel>
                {b.subscription === null ? (
                  <EmptyNote>{b.billingStatus === 'awaiting_payment' ? 'Not paid for yet.' : 'No subscription: your organisation is billed under a contract or sovereign terms.'}</EmptyNote>
                ) : (
                  <div className={styles.stack} data-grow-host="">
                    {b.subscription.pendingPlan !== null ? (
                      <Banner tone="info" title={`${PLANS[b.subscription.pendingPlan].name} from your renewal`}>
                        You move to {PLANS[b.subscription.pendingPlan].name} on {renewalDate(b.subscription.currentPeriodEnd)}. Until then you keep {PLANS[b.subscription.plan].name} and its allowances.
                      </Banner>
                    ) : null}
                    <Properties columns={3} items={[
                      ['Plan', PLANS[b.subscription.plan].name],
                      ['State', <Badge key="s" tone={STATUS[b.billingStatus].tone}>{STATUS[b.billingStatus].label}</Badge>],
                      ['Users', count(b.subscription.seatCount)],
                      ['Price a user', <span key="u"><span className={styles.mono}>{pence(PLANS[b.subscription.plan].perUserMonthMinor)}</span> a month, paid yearly</span>],
                      ['Costs', <span key="c"><span className={styles.mono}>{pence(priceOf(b.subscription.plan, b.subscription.seatCount).totalMinor)}</span> + VAT a year</span>],
                      ['This year', <span key="p"><Time value={b.subscription.currentPeriodStart} /> to <Time value={b.subscription.currentPeriodEnd} /></span>],
                    ]} />
                  </div>
                )}
              </Panel>
            </Section>
            {b.entitlement !== null ? (
              <Section title="What it gives you" description={`From ${b.entitlement.source === 'subscription' ? 'your subscription' : b.entitlement.source === 'contract' ? 'your contract' : 'your sovereign terms'}.`}>
                <Panel>
                  <Properties columns={3} items={[
                    ['Seats', count(b.entitlement.seats)],
                    ['Tokens a seat each period', count(b.entitlement.tokensPerSeatPeriod)],
                    ['Simulations a seat each period', count(b.entitlement.simulationsPerSeatPeriod)],
                    ['Tokens a person a day', count(b.entitlement.dailyTokenLimit)],
                    ['Storage included', formatBytes(Number(b.entitlement.storageIncludedBytes))],
                    ['Connected systems', b.entitlement.connectionsLimit === null ? 'No limit' : count(b.entitlement.connectionsLimit)],
                    ...b.entitlement.computeSecondsPeriod !== null ? [['Data Silo compute a month', durationOf(Number(b.entitlement.computeSecondsPeriod))] as [string, ReactNode]] : [],
                    ...b.entitlement.concurrencyPerPerson !== null ? [['Jobs a person runs at once', count(b.entitlement.concurrencyPerPerson)] as [string, ReactNode]] : [],
                    ['Support', b.entitlement.support === 'priority' ? 'Priority' : 'Standard'],
                    ['Also', b.entitlement.capabilities.length === 0 ? '—' : b.entitlement.capabilities.map((c) => humanise(c)).join(', ')],
                    ['Since', <Time key="f" value={b.entitlement.effectiveFrom} />],
                  ]} />
                </Panel>
              </Section>
            ) : null}
            <StorageStanding />
            <DataSiloCompute />
            <Section title="Invoices">
              {b.invoices.length === 0 ? <EmptyNote>No invoices yet.</EmptyNote> : (
                <DataTable label="Invoices" rows={b.invoices} rowKey={(i) => i.id} columns={[
                  { id: 'period', header: 'For', primary: true, cell: (i) => i.periodCovered },
                  { id: 'amount', header: 'Amount', align: 'end', cell: (i) => money(i.amount, i.currency), sortValue: (i) => Number(i.amount) },
                  { id: 'due', header: 'Due', cell: (i) => <Time value={i.dueDate} />, sortValue: (i) => i.dueDate },
                  { id: 'state', header: 'State', width: 'sm', cell: (i) => <Badge tone={INVOICE[i.status].tone}>{INVOICE[i.status].label}</Badge> },
                  { id: 'paid', header: 'Paid', cell: (i) => (i.paidAt !== null ? <Time value={i.paidAt} /> : '—') },
                ]} />
              )}
              <p className={styles.muted}>Invoices to download, and receipts, are in Payment details.</p>
            </Section>
          </div>
        )}
      </QueryView>
      {changing ? <ChangePlan current={read.data?.subscription ?? null} onClose={() => setChanging(false)} /> : null}
      {buying ? <Buy onClose={() => setBuying(false)} onBought={(text) => say(text)} /> : null}
    </Page>
  );
}

type Standing = Output<'readStorageStanding'>;
const TIB = 1024 ** 4;
const REQUEST: Record<Standing['requests'][number]['status'], { label: string; tone: Tone }> = {
  open: { label: 'Waiting for Silo', tone: 'info' }, quoted: { label: 'Quoted', tone: 'warn' }, approved: { label: 'Approved', tone: 'ok' }, declined: { label: 'Declined', tone: 'neutral' },
};

/** Each store, as a person names it. */
const STORE_NAME: Record<string, string> = {
  data_silo: 'Data Silo', postgres: 'Capture (live records kept)', gcs: 'Import files', bigquery: 'BigQuery', index: 'Object Index',
};

/**
 * Storage (ENG-682; D-59, 25 Dec 2026): everything Silo holds for the organisation, every store of every Silo, against the
 * storage its contract commits or its plan includes, bought upfront. Writing never stops at it; more is asked for as a
 * quote, and nothing is charged until the customer approves the change and Silo records it. Storage is never billed
 * monthly in arrears.
 */
function StorageStanding() {
  const say = useToast();
  const read = useQuery('readStorageStanding', {});
  const request = useMutation('requestStorageQuote', { invalidates: ['readStorageStanding'] });
  const [asking, setAsking] = useState(false);
  const s = read.data;
  if (s === undefined || (s.usage === null && s.allowance === null && s.requests.length === 0)) return null;
  const tone: Tone = s.percent === null ? 'neutral' : s.percent >= 100 ? 'danger' : s.percent >= 80 ? 'warn' : 'ok';
  return (
    <Section title="Storage" description="Everything Silo holds for you, in every Silo and store, against the storage your contract commits or your plan includes. You pay for it upfront, never monthly afterwards, and writing never stops when you reach it."
      actions={<Button blocked={request.blocked} onClick={() => setAsking(true)}>Add more storage</Button>}>
      {s.percent !== null && s.percent >= 100 ? <Banner tone="danger" title="You hold more than the storage you bought">Everything keeps working. Ask for more storage to bring your plan or contract in line.</Banner>
        : s.percent !== null && s.percent >= 80 ? <Banner tone="warn" title="You are nearing the storage you bought">Ask for more storage before you reach it.</Banner> : null}
      <Panel>
        <Properties columns={3} items={[
          ['Used', s.usage === null ? 'Not measured yet' : <span key="u">{formatBytes(s.usage.usedBytes)}{s.percent === null ? '' : ' '}{s.percent === null ? null : <Badge tone={tone}>{`${s.percent}%`}</Badge>}</span>],
          ['Allowance', s.allowance === null ? 'None recorded yet: Silo records it from your contract' : formatBytes(s.allowance.allowanceBytes)],
          ['Since', s.allowance === null ? '—' : <Time key="f" value={s.allowance.effectiveFrom} />],
          ['Contract', s.allowance?.contractReference ?? '—'],
          ['Measured', s.usage === null ? '—' : <Time key="m" value={s.usage.measuredAt} />],
        ]} />
        {s.usage !== null && s.usage.byStore.length > 0 ? (
          <DataTable label="Storage by store" rows={s.usage.byStore} rowKey={(r) => r.store} dense columns={[
            { id: 'store', header: 'Held in', primary: true, cell: (r) => STORE_NAME[r.store] ?? r.store },
            { id: 'used', header: 'Used', align: 'end', sortValue: (r) => r.usedBytes, cell: (r) => formatBytes(r.usedBytes) },
          ]} />
        ) : null}
      </Panel>
      {s.requests.length > 0 ? (
        <DataTable label="Requests for more storage" rows={s.requests} rowKey={(r) => r.id} columns={[
          { id: 'more', header: 'More asked for', primary: true, cell: (r) => formatBytes(r.increaseBytes) },
          { id: 'state', header: 'State', width: 'sm', cell: (r) => <Badge tone={REQUEST[r.status].tone}>{REQUEST[r.status].label}</Badge> },
          { id: 'asked', header: 'Asked', cell: (r) => <Time value={r.requestedAt} /> },
          { id: 'silo', header: 'From Silo', cell: (r) => r.staffNote ?? '—' },
        ]} />
      ) : null}
      {request.error !== undefined ? <ErrorMessage error={request.error} /> : null}
      {asking ? <AskForStorage standing={s} pending={request.pending} onClose={() => setAsking(false)} onAsk={async (increaseBytes, note) => {
        const r = await request.run({ body: { increaseBytes, ...(note.trim() === '' ? {} : { note: note.trim() }) } });
        if (r.ok) {
          setAsking(false);
          say('Sent to Silo for a quote. Your allowance changes only once you approve it and Silo records it.');
        }
      }} /> : null}
    </Section>
  );
}

function AskForStorage({ standing, pending, onClose, onAsk }: { standing: Standing; pending: boolean; onClose: () => void; onAsk: (increaseBytes: number, note: string) => Promise<void> }) {
  const [more, setMore] = useState('1');
  const [note, setNote] = useState('');
  const tib = Number(more);
  const valid = Number.isFinite(tib) && tib > 0 && tib <= 10_000;
  return (
    <Dialog open title="Add more storage" onClose={onClose}>
      <form className={styles.stack} onSubmit={(e) => { e.preventDefault(); if (valid) void onAsk(Math.round(tib * TIB), note); }}>
        <Properties columns={2} items={[
          ['Used now', standing.usage === null ? 'Not measured yet' : formatBytes(standing.usage.usedBytes)],
          ['Allowance now', standing.allowance === null ? 'None recorded' : formatBytes(standing.allowance.allowanceBytes)],
        ]} />
        <TextField label="More storage (TB)" type="number" min={0.1} step={0.1} required value={more} onChange={(e) => setMore(e.target.value)} />
        <TextField label="Anything Silo should know (optional)" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        <p className={styles.muted}>Silo sends you a quote. Nothing is charged, and your allowance stays as it is, until you approve the change.</p>
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} disabled={!valid}>Ask for a quote</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

type Compute = Output<'readComputeStanding'>;

/** A length of time in words: seconds under two minutes, minutes under two hours, then hours (to a tenth under ten). */
export function durationOf(seconds: number): string {
  const unit = (n: number, word: string): string => `${n.toLocaleString('en-GB')} ${word}${n === 1 ? '' : 's'}`;
  if (seconds < 120) return unit(Math.round(seconds), 'second');
  if (seconds < 7_200) return unit(Math.round(seconds / 60), 'minute');
  const h = seconds / 3_600;
  return unit(h >= 10 ? Math.round(h) : Math.round(h * 10) / 10, 'hour');
}

const PERIOD: Record<Compute['period']['kind'], string> = {
  month: 'per calendar month', year: 'per contract year', starting: 'to start with, until Silo records yours from your contract',
};

/**
 * Data Silo compute (ENG-692; Tommy, 22 December 2026, D-16): the time Silo spends running the organisation's
 * statements and loads, against the allowance on its contract. Unlike storage it is a cap: once used, new statements and
 * loads stop until Silo raises it. Shown where there is a Data Silo.
 */
function DataSiloCompute() {
  const say = useToast();
  const read = useQuery('readComputeStanding', {});
  const request = useMutation('requestComputeQuote', { invalidates: ['readComputeStanding'] });
  const [asking, setAsking] = useState(false);
  const c = read.data;
  if (c === undefined || !c.dataSilo) return null;
  const tone: Tone = c.usedUp ? 'danger' : c.percent >= 80 ? 'warn' : 'ok';
  return (
    <Section title="Data Silo compute" description="The time Silo spends running your Data Silo's statements and loads, against the allowance on your contract. When it is used, new statements and loads stop until it is raised; exporting your data never stops."
      actions={<Button blocked={request.blocked} onClick={() => setAsking(true)}>Add more compute</Button>}>
      {c.usedUp ? <Banner tone="danger" title="Your Data Silo compute is used">New statements and loads are stopped until Silo raises your allowance. You can still export your data. Ask for more compute to carry on.</Banner>
        : c.percent >= 80 ? <Banner tone="warn" title="Your Data Silo compute is nearing its allowance">When it is used, new statements and loads stop until Silo raises it. Ask for more compute before then.</Banner> : null}
      <Panel>
        <Properties columns={3} items={[
          ['Used', <span key="u">{durationOf(c.usedSeconds)} <Badge tone={tone}>{`${c.percent}%`}</Badge></span>],
          ['Allowance', `${durationOf(c.period.allowanceSeconds)} ${PERIOD[c.period.kind]}`],
          ['Contract', c.allowance?.contractReference ?? '—'],
          ['Counted from', c.period.kind === 'starting' ? 'Your first statement' : <Time key="s" value={c.period.start} />],
          ['Starts again', c.period.end === null ? 'Not until Silo records your allowance' : <Time key="e" value={c.period.end} />],
          ['Since', c.allowance === null ? '—' : <Time key="f" value={c.allowance.effectiveFrom} />],
        ]} />
      </Panel>
      {c.requests.length > 0 ? (
        <DataTable label="Requests for more compute" rows={c.requests} rowKey={(r) => r.id} columns={[
          { id: 'more', header: 'More asked for', primary: true, cell: (r) => durationOf(r.increaseSeconds) },
          { id: 'state', header: 'State', width: 'sm', cell: (r) => <Badge tone={REQUEST[r.status].tone}>{REQUEST[r.status].label}</Badge> },
          { id: 'asked', header: 'Asked', cell: (r) => <Time value={r.requestedAt} /> },
          { id: 'silo', header: 'From Silo', cell: (r) => r.staffNote ?? '—' },
        ]} />
      ) : null}
      {request.error !== undefined ? <ErrorMessage error={request.error} /> : null}
      {asking ? <AskForCompute standing={c} pending={request.pending} onClose={() => setAsking(false)} onAsk={async (increaseSeconds, note) => {
        const r = await request.run({ body: { increaseSeconds, ...(note.trim() === '' ? {} : { note: note.trim() }) } });
        if (r.ok) {
          setAsking(false);
          say('Sent to Silo for a quote. Your allowance changes only once you approve it and Silo records it.');
        }
      }} /> : null}
    </Section>
  );
}

function AskForCompute({ standing, pending, onClose, onAsk }: { standing: Compute; pending: boolean; onClose: () => void; onAsk: (increaseSeconds: number, note: string) => Promise<void> }) {
  const [more, setMore] = useState('10');
  const [note, setNote] = useState('');
  const h = Number(more);
  const valid = Number.isFinite(h) && h > 0 && h <= 100_000;
  return (
    <Dialog open title="Add more compute" onClose={onClose}>
      <form className={styles.stack} onSubmit={(e) => { e.preventDefault(); if (valid) void onAsk(Math.round(h * 3_600), note); }}>
        <Properties columns={2} items={[
          ['Used now', durationOf(standing.usedSeconds)],
          ['Allowance now', `${durationOf(standing.period.allowanceSeconds)} ${PERIOD[standing.period.kind]}`],
        ]} />
        <TextField label={standing.period.kind === 'year' ? 'More compute each year (hours)' : standing.period.kind === 'month' ? 'More compute each month (hours)' : 'More compute (hours)'}
          type="number" min={0.5} step={0.5} required value={more} onChange={(e) => setMore(e.target.value)} />
        <TextField label="Anything Silo should know (optional)" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        <p className={styles.muted}>Silo sends you a quote. Nothing is charged, and your allowance stays as it is, until you approve the change.</p>
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} disabled={!valid}>Ask for a quote</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

type Pilot = NonNullable<Billing['pilot']>;
const PILOT_STATE: Record<Pilot['status'], { label: string; tone: Tone }> = {
  awaiting_payment: { label: 'Waiting for payment', tone: 'warn' }, active: { label: 'Running', tone: 'ok' }, ended: { label: 'Ended: read-only', tone: 'warn' },
  converted: { label: 'Converted', tone: 'ok' }, lapsed: { label: 'Lapsed', tone: 'neutral' },
};

/** A pilot's length, as its terms give it: calendar months (self-serve) or weeks (a contract pilot). */
const lengthOf = (p: Pilot): string => p.months !== null ? `${p.months} ${p.months === 1 ? 'month' : 'months'}` : `${p.weeks} weeks`;

/**
 * The paid pilot (decision 2026-11-27; ENG-772): self-serve at a price per user a month, or a contract pilot arranged with
 * Silo at a fixed fee. Where it stands, until when it may convert, and its credit.
 */
function PilotSection({ pilot, onChoosePlan }: { pilot: Pilot; onChoosePlan: () => void }) {
  const pay = useMutation('startPilot');
  const fee = money(pilot.fee, pilot.currency);
  const people = `${pilot.seats} ${pilot.seats === 1 ? 'user' : 'users'}`;
  return (
    <Section title={pilot.kind === 'contract' ? 'Pilot arranged with Silo' : 'Pilot'} description={pilot.pricePerUserMonth !== null
      ? `${lengthOf(pilot)} for ${people} with Enterprise features, at ${money(pilot.pricePerUserMonth, pilot.currency)} per user a month: ${fee} plus VAT.`
      : `${lengthOf(pilot)} for ${people} with Enterprise features, ${fee} plus VAT.`}>
      {pilot.status === 'awaiting_payment' ? (
        <Banner tone="info" title="Your pilot starts when it is paid">
          {pilot.payment === 'card' ? 'Pay by card to start it.' : 'It starts once its invoice is issued.'}
        </Banner>
      ) : null}
      {pilot.status === 'ended' && pilot.conversionDeadline !== null ? (
        <Banner tone="warn" urgent title="Your pilot has ended">
          Silo is read-only until <Time value={pilot.conversionDeadline} exact />. Choose a plan before then to carry on, and the {fee} you paid comes off your
          first year.
        </Banner>
      ) : null}
      {pay.error !== undefined ? <ErrorMessage error={pay.error} /> : null}
      <Panel>
        <Properties columns={3} items={[
          ['State', <Badge key="s" tone={PILOT_STATE[pilot.status].tone}>{PILOT_STATE[pilot.status].label}</Badge>],
          ['Paid', pilot.payment === 'card' ? 'By card' : `By invoice${pilot.purchaseOrder === null ? '' : `, purchase order ${pilot.purchaseOrder}`}`],
          ['Runs', pilot.startsAt !== null && pilot.endsAt !== null ? <span key="r"><Time value={pilot.startsAt} /> to <Time value={pilot.endsAt} /></span> : 'Not started'],
          ...(pilot.status === 'active' || pilot.status === 'ended') && pilot.conversionDeadline !== null
            ? [['Convert by', <Time key="c" value={pilot.conversionDeadline} exact />] as [string, ReactNode]] : [],
          ...pilot.status === 'converted' ? [
            ['Became', pilot.convertedTo === 'contract' ? 'An Enterprise contract' : 'A subscription'] as [string, ReactNode],
            ['Credit', pilot.creditRemaining !== null ? `${money(pilot.creditRemaining, pilot.currency)} of ${money(pilot.credit, pilot.currency)} left`
              : `${money(pilot.credit, pilot.currency)} against your first year`] as [string, ReactNode],
            ...pilot.creditExpiresAt !== null ? [['Credit until', <Time key="e" value={pilot.creditExpiresAt} />] as [string, ReactNode]] : [],
          ] : [],
        ]} />
        {pilot.status === 'awaiting_payment' && pilot.payment === 'card' ? (
          <div className={styles.row}>
            <Button variant="primary" blocked={pay.blocked} pending={pay.pending} onClick={() => void pay.run({
              body: { payment: 'card', ...pilot.kind === 'self_serve' ? { seats: pilot.seats } : {} },
            }).then((r) => {
              if (r.ok && r.data.checkoutUrl !== null) window.location.assign(r.data.checkoutUrl);
            })}>Pay for the pilot</Button>
          </div>
        ) : null}
        {pilot.status === 'active' || pilot.status === 'ended' ? (
          <div className={styles.row}>
            <Button variant={pilot.status === 'ended' ? 'primary' : 'secondary'} onClick={onChoosePlan}>Choose a plan</Button>
          </div>
        ) : null}
      </Panel>
    </Section>
  );
}

/** The day a subscription renews, in words: a plan changes on the day, whatever the hour. */
const renewalDate = (at: string): string => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** A plan as a choice: its name, price a user and what sets it apart. */
const planOption = (plan: PlanId, current: PlanId | undefined) => ({
  value: plan,
  label: `${PLANS[plan].name}, ${pence(PLANS[plan].perUserMonthMinor)} a user a month${plan === current ? ' (your plan)' : PLANS[plan].recommended ? ' (recommended)' : ''}`,
  hint: `${PLANS[plan].forWhom} ${count(PLANS[plan].tokensPerSeat)} tokens and ${count(PLANS[plan].simulationsPerSeat)} simulations a person a month, ${count(PLANS[plan].systems)} connected systems, ${PLANS[plan].support} support.`,
});

/**
 * Choosing a plan (ENG-744, D-47). With a subscription running: a dearer plan starts at once, the rest of the year
 * invoiced now and everyone's allowances raised; a cheaper one waits for the renewal, and choosing the current plan again
 * keeps it. Without one (a pilot converting, or after cancelling), the plan and users are chosen and paid for at the
 * provider's checkout.
 */
function ChangePlan({ current, onClose }: { current: Billing['subscription']; onClose: () => void }) {
  const live = current !== null && current.status !== 'cancelled' ? current : null;
  const checkout = useMutation('startCheckout');
  const change = useMutation('changeSubscription', { invalidates: ['readBilling'] });
  const say = useToast();
  const [plan, setPlan] = useState<PlanId>(live?.pendingPlan ?? current?.plan ?? 'professional');
  const [seats, setSeats] = useState(String(current?.seatCount ?? 5));
  const seatCount = live !== null ? live.seatCount : Number.parseInt(seats, 10);
  const seatsValid = Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= SELF_SERVE.seatsMax;
  const unchanged = live !== null && (live.pendingPlan ?? live.plan) === plan;
  const upgrade = live !== null && planRank(plan) > planRank(live.plan);
  const pending = checkout.pending || change.pending;
  const effect = live === null ? null
    : unchanged ? null
      : upgrade ? `${PLANS[plan].name} starts now. The rest of this year is invoiced at once and everyone's allowances rise straight away.`
        : plan === live.plan ? `You stay on ${PLANS[plan].name}; the move at renewal is cancelled.`
          : `${PLANS[plan].name} starts at your renewal, on ${renewalDate(live.currentPeriodEnd)}. Until then you keep ${PLANS[live.plan].name}; nothing is refunded.`;
  return (
    <Dialog open onClose={onClose} title={live !== null ? 'Change plan' : 'Choose a plan'} size="md" busy={pending}
      description={live !== null
        ? 'A dearer plan starts now and the rest of the year is invoiced at once. A cheaper plan starts at your renewal.'
        : 'Plans are priced per user a month and paid yearly, plus VAT. You pay at the payment provider\'s checkout and come back here; nothing changes until you do.'}>
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        if (live !== null) {
          const r = await change.run({ body: { plan } });
          if (r.ok) {
            say(r.data.invoiced ? `Now on ${PLANS[r.data.plan].name}. The rest of the year is invoiced now.`
              : r.data.pendingPlan !== null ? `${PLANS[r.data.pendingPlan].name} starts at your renewal.` : `You stay on ${PLANS[r.data.plan].name}.`);
            onClose();
          }
          return;
        }
        if (!seatsValid) return;
        const r = await checkout.run({ body: { plan, seats: seatCount } });
        if (r.ok) window.location.assign(r.data.checkoutUrl);
      }}>
        <RadioGroup label="Plan" name="plan" value={plan} onChange={setPlan} options={PLAN_IDS.map((p) => planOption(p, live?.plan))} />
        {live === null ? (
          <TextField label="Users" type="number" min={1} max={SELF_SERVE.seatsMax} required value={seats} onChange={(e) => setSeats(e.target.value)}
            hint={`People who will use Silo, 1 to ${SELF_SERVE.seatsMax}. For more, talk to Silo about Enterprise.`}
            error={seats !== '' && !seatsValid ? `From 1 to ${SELF_SERVE.seatsMax}` : undefined} />
        ) : null}
        {seatsValid ? <PriceBreakdown plan={plan} seats={seatCount} title={live !== null ? 'Price on this plan' : 'Price'} /> : null}
        {effect !== null ? <p className={styles.muted} role="status">{effect}</p> : null}
        {checkout.error !== undefined ? <ErrorMessage error={checkout.error} /> : null}
        {change.error !== undefined ? <ErrorMessage error={change.error} /> : null}
        <FormActions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" pending={pending} blocked={live !== null ? change.blocked : checkout.blocked}
            disabled={live !== null ? unchanged : !seatsValid}>{live !== null ? (upgrade ? 'Upgrade now' : plan === live.plan ? 'Keep this plan' : 'Change at renewal') : 'Go to checkout'}</Button>
        </FormActions>
      </form>
    </Dialog>
  );
}

function Buy({ onClose, onBought }: { onClose: () => void; onBought: (text: string) => void }) {
  const people = useDirectory();
  const { session } = useWorkspace();
  const buy = useMutation('purchase', { invalidates: ['readBilling', 'readMemberAllowance', 'listTokenLedger'] });
  const [kind, setKind] = useState<'tokens' | 'simulations'>('tokens');
  const [quantity, setQuantity] = useState('500');
  const [beneficiary, setBeneficiary] = useState(session.membershipId);
  const n = Number(quantity) || 0;
  const tokensValid = n >= 100 && n % 100 === 0 && n <= 100_000;
  const valid = kind === 'tokens' ? tokensValid : n >= 1 && n <= 1_000;
  return (
    <Dialog open onClose={onClose} title="Buy tokens or simulations" size="sm" busy={buy.pending} description="Charged now to your organisation's payment method. What you buy never expires.">
      <form className={styles.form} onSubmit={async (e) => {
        e.preventDefault();
        const r = await buy.run({ body: { kind, quantity: n, ...(beneficiary !== session.membershipId ? { beneficiaryMembershipId: beneficiary } : {}) } });
        if (r.ok) {
          onBought(`Bought ${count(r.data.quantity)} ${r.data.kind} for ${money(r.data.amount, r.data.currency)}`);
          onClose();
        }
      }}>
        <RadioGroup label="What" name="kind" value={kind} onChange={(k) => { setKind(k); setQuantity(k === 'tokens' ? '500' : '10'); }}
          options={[{ value: 'tokens', label: 'Tokens, £20 a hundred' }, { value: 'simulations', label: 'Simulations, at your agreed price' }]} />
        <TextField label="How many" type="number" required min={kind === 'tokens' ? 100 : 1} max={kind === 'tokens' ? 100_000 : 1_000} step={kind === 'tokens' ? 100 : 1}
          value={quantity} onChange={(e) => setQuantity(e.target.value)}
          error={quantity !== '' && !valid ? (kind === 'tokens' ? 'Tokens are bought in hundreds, up to 100,000' : 'From 1 to 1,000 at once') : undefined}
          hint={kind === 'tokens' && tokensValid ? `£${count((n / 100) * 20)}` : undefined} />
        <SelectField label="For" value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)}
          options={people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.membershipId === session.membershipId ? `${m.displayName} (you)` : m.displayName }))} />
        {buy.error !== undefined ? <ErrorMessage error={buy.error} /> : null}
        <FormActions><Button onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" pending={buy.pending} blocked={buy.blocked} disabled={!valid}>Buy</Button></FormActions>
      </form>
    </Dialog>
  );
}

type Entry = Output<'listTokenLedger'>['transactions'][number];
const OPERATION: Record<Entry['operation'], string> = {
  compile: 'Ask', advanced_compile: 'Ask, advanced', connector_generation: 'Making a connector', document_extraction: 'Reading a document',
  transcription: 'Transcribing a recording',
  repair_proposal: 'Proposing a repair', simulation: 'A simulation', simulation_rerun: 'A simulation run again',
};

/** /settings/tokens/: every token and simulation spent, and each member's allowance this period. */
export function Tokens() {
  const people = useDirectory();
  const [params, set] = useParams();
  const member = params.get('member') ?? '';
  const pages = usePages('listTokenLedger', (cursor) => ({ query: {
    limit: 100, ...(member !== '' ? { membershipId: member } : {}), ...(cursor !== undefined ? JSON.parse(cursor) as { beforeOccurredAt: string; beforeId: string } : {}),
  } }), (p) => (p.next === null ? null : JSON.stringify(p.next)), [member]);
  return (
    <Page title="Tokens and allowances" description="What each person may use this period, what they have used, and every charge, by whom and on what." crumbs={crumbs} width="full">
      <div className={styles.stack} data-grow-host="">
        <AiEngineer />
        <Toolbar>
          <SelectField label="Person" value={member} placeholder="Everyone" onChange={(e) => set({ member: e.target.value === '' ? undefined : e.target.value })}
            options={people.members.map((m) => ({ value: m.membershipId, label: m.displayName }))} />
        </Toolbar>
        {member !== '' ? <Allowance key={member} membershipId={member} /> : null}
        <Section title="Charges">
          <PagesView pages={pages} what="The token ledger" isEmpty={(ps) => ps.every((p) => p.transactions.length === 0)} empty={<EmptyState icon="chart" title="Nothing charged yet">Tokens are charged when Ask, documents, connectors, repairs and simulations use a model.</EmptyState>}>
            {(ps) => (
              <DataTable label="Charges" rows={ps.flatMap((p) => p.transactions)} rowKey={(t) => t.id} columns={[
                { id: 'when', header: 'When', primary: true, cell: (t) => <Time value={t.occurredAt} exact /> },
                { id: 'who', header: 'Person', cell: (t) => (t.membershipId !== null ? <button type="button" className={styles.linkButton} onClick={() => set({ member: t.membershipId! })}>{people.nameOf(t.membershipId)}</button> : 'Silo, for your organisation') },
                { id: 'what', header: 'On', cell: (t) => OPERATION[t.operation] },
                { id: 'weight', header: 'Charged', align: 'end', cell: (t) => plural(Number(t.weight), t.pool === 'tokens' ? 'token' : 'simulation') },
                { id: 'from', header: 'From', cell: (t) => humanise(t.source) },
              ]} />
            )}
          </PagesView>
        </Section>
      </div>
    </Page>
  );
}

/**
 * ENG-763: the AI engineer's monthly limit, in pounds at the top-up price, and regulatory review: every regulatory
 * requirement of what it builds goes to the compliance officer, who alone decides it. The limit is changed by those who
 * manage billing or a super admin; the review by a super admin. Shown to whoever may read it; nothing to anyone else.
 */
function AiEngineer() {
  const say = useToast();
  const people = useDirectory();
  const read = useQuery('readAiEngineerSettings', {});
  const set = useMutation('setAiEngineerSettings', { invalidates: ['readAiEngineerSettings', 'getEngagement', 'listEngagements'] });
  const [limit, setLimit] = useState<string | undefined>(undefined);
  const [officer, setOfficer] = useState<string | undefined>(undefined);
  if (read.data === undefined) return null;
  const s = read.data;
  const shown = limit ?? s.monthlyLimit;
  const chosen = officer ?? s.complianceOfficerMembershipId ?? '';
  const valid = /^\d{1,8}(\.\d{1,2})?$/.test(shown.trim());
  const members = people.members.filter((m) => m.status === 'active').map((m) => ({ value: m.membershipId, label: m.displayName }));
  const save = async (body: NonNullable<Input<'setAiEngineerSettings'>['body']>, said: string) => {
    const r = await set.run({ body });
    if (r.ok) { setLimit(undefined); setOfficer(undefined); say(said); }
  };
  return (
    <Section title="AI engineer" description="Its work is paid from your plan, as other AI work is. This holds what it may spend each calendar month; it pauses when the limit is used, and starts again on the 1st.">
      <Panel>
        <div className={styles.stack} data-grow-host="">
          <Properties columns={3} items={[
            ['This month', `£${s.month.spent} of £${s.month.limit}${s.month.reached ? ', used up' : ''}`],
            ['Kind of work', s.kind === 'sovereign' ? 'Sovereign: this Silo runs where your data must stay' : s.kind === 'regulated' ? 'Regulated' : s.kind === 'enterprise' ? 'Enterprise, on your contract' : 'Standard'],
            ['Regulatory requirements', s.regulatoryReview && s.complianceOfficerMembershipId !== null ? `Sent to ${people.nameOf(s.complianceOfficerMembershipId)}` : 'Decided by each use case\'s owner'],
          ]} />
          <form className={styles.row} onSubmit={(event) => { event.preventDefault(); void save({ monthlyLimit: shown.trim() }, `Monthly limit set to £${Number(shown).toFixed(2)}`); }}>
            <TextField label="Monthly limit (£)" inputMode="decimal" value={shown} onChange={(e) => setLimit(e.target.value)} disabled={!s.mayChangeLimit}
              hint={s.mayChangeLimit ? 'At the top-up price of £20 per 100 tokens.' : 'Changed by someone who manages billing, or a super admin.'} />
            {s.mayChangeLimit ? <Button type="submit" pending={set.pending} blocked={set.blocked} disabled={!valid || shown.trim() === s.monthlyLimit}>Save the limit</Button> : null}
          </form>
          <Switch label="Send every regulatory requirement to a compliance officer" checked={s.regulatoryReview} disabled={!s.mayChangeReview || set.pending}
            hint={s.mayChangeReview
              ? 'A requirement that comes from a law, regulation, licence or standard goes to them, and only they confirm, change or withdraw it. Nothing is built for it until they have.'
              : 'Changed by a super admin.'}
            onChange={(on) => {
              if (on && chosen === '') { say('Choose the compliance officer first'); return; }
              void save(on ? { regulatoryReview: true, complianceOfficerMembershipId: chosen } : { regulatoryReview: false },
                on ? `Regulatory requirements go to ${people.nameOf(chosen)}` : 'Regulatory requirements are decided by each use case\'s owner');
            }} />
          <span className={styles.row}>
            <SelectField label="Compliance officer" value={chosen} placeholder="Choose someone" options={members} disabled={!s.mayChangeReview}
              onChange={(e) => setOfficer(e.target.value)} hint="They need to see the AI engineer's work, for example as Security reviewer." />
            {s.mayChangeReview && chosen !== '' && chosen !== (s.complianceOfficerMembershipId ?? '') ? (
              <Button pending={set.pending} onClick={() => void save({ complianceOfficerMembershipId: chosen }, `${people.nameOf(chosen)} is the compliance officer`)}>Make them the officer</Button>
            ) : null}
          </span>
          {set.error !== undefined ? <ErrorMessage error={set.error} /> : null}
        </div>
      </Panel>
    </Section>
  );
}

function Allowance({ membershipId }: { membershipId: string }) {
  const say = useToast();
  const people = useDirectory();
  const read = useQuery('readMemberAllowance', { params: { membershipId } });
  const topup = useMutation('setAutoTopup', { invalidates: ['readMemberAllowance'] });
  return (
    <Section title={`${people.nameOf(membershipId)} this period`}>
      <QueryView query={read} what="Their allowance">
        {(a) => (
          <Panel>
            <div className={styles.stack} data-grow-host="">
              <span className={styles.muted}><Time value={a.period.start} /> to <Time value={a.period.end} /></span>
              <Properties columns={3} items={[
                ['Tokens', a.tokens === null ? 'No seat this period' : `${count(a.tokens.remaining)} of ${count(a.tokens.granted)} left`],
                ['Today', a.tokens === null ? '—' : `${count(a.tokens.dailyRemaining)} of ${count(a.tokens.dailyLimit)} left`],
                ['Simulations', a.simulations === null ? '—' : `${count(a.simulations.remaining)} of ${count(a.simulations.granted)} left`],
                ['Welcome grant left', count(a.balance.onboardingGrantRemaining)],
                ['Bought tokens left', count(a.balance.purchasedRemaining)],
                ['Bought simulations left', count(a.balance.simulationsPurchasedRemaining)],
              ]} />
              <Switch label="Top up automatically" checked={a.balance.autoTopup} disabled={topup.pending} blocked={topup.blocked}
                hint="When they run out, the fewest hundreds of tokens that cover the charge are bought at £20 a hundred, so their work goes on."
                onChange={(on) => void topup.run({ params: { membershipId }, body: { enabled: on } }).then((r) => r.ok && say(on ? 'Automatic top-up on' : 'Automatic top-up off'))} />
              {topup.error !== undefined ? <ErrorMessage error={topup.error} /> : null}
            </div>
          </Panel>
        )}
      </QueryView>
    </Section>
  );
}

type Contract = Output<'readContracts'>['contracts'][number];
const CONTRACT: Record<Contract['status'], { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' }, awaiting_margin_approval: { label: 'Being approved', tone: 'info' }, active: { label: 'Active', tone: 'ok' },
  expired: { label: 'Expired', tone: 'neutral' }, terminated: { label: 'Ended', tone: 'neutral' },
};

/** /settings/contracts/: enterprise contracts, what they allocate, and how much is used. */
export function Contracts() {
  const read = useQuery('readContracts', {});
  const [open, setOpen] = useState<string | undefined>();
  return (
    <Page title="Contracts" description="Your enterprise contracts with Silo: their terms, what they allocate, and how much is used." crumbs={crumbs} width="full">
      <QueryView query={read} what="Contracts" isEmpty={(d) => d.contracts.length === 0} empty={<EmptyState icon="document" title="No contracts">Your organisation is billed by subscription; see Plan and invoices.</EmptyState>}>
        {(d) => (
          <DataTable label="Contracts" rows={d.contracts} rowKey={(c) => c.id} columns={[
            { id: 'term', header: 'Term', primary: true, cell: (c) => <button type="button" className={styles.linkButton} onClick={() => setOpen(c.id)}><Time value={c.termStart} /> to <Time value={c.termEnd} /></button> },
            { id: 'state', header: 'State', width: 'sm', cell: (c) => <Badge tone={CONTRACT[c.status].tone}>{CONTRACT[c.status].label}</Badge> },
            { id: 'seats', header: 'Seats', align: 'end', cell: (c) => count(c.seatCount) },
            { id: 'tokens', header: 'Tokens', align: 'end', cell: (c) => count(c.tokenAllocation) },
            { id: 'renewal', header: 'Renewal', cell: (c) => humanise(c.renewalState) },
            { id: 'po', header: 'Purchase order', cell: (c) => c.purchaseOrderRef ?? '—' },
          ]} />
        )}
      </QueryView>
      {open !== undefined ? <ContractDrawer contract={read.data?.contracts.find((c) => c.id === open)} onClose={() => setOpen(undefined)} /> : null}
    </Page>
  );
}

function ContractDrawer({ contract, onClose }: { contract: Contract | undefined; onClose: () => void }) {
  const usage = useQuery('readContractUsage', contract === undefined ? null : { params: { contractId: contract.id } });
  if (contract === undefined) return null;
  const c = contract;
  return (
    <Dialog open drawer onClose={onClose} title="Contract" size="lg">
      <div className={styles.stack} data-grow-host="">
        <Properties columns={2} items={[
          ['State', <Badge key="s" tone={CONTRACT[c.status].tone}>{CONTRACT[c.status].label}</Badge>],
          ['Term', <span key="t"><Time value={c.termStart} /> to <Time value={c.termEnd} /></span>],
          ['Platform fee', c.platformFee],
          ['Seats', `${count(c.seatCount)} at ${c.seatRate}`],
          ['Tokens for the term', count(c.tokenAllocation)],
          ['Tokens a person a day', count(c.dailyTokenLimit)],
          ['Simulations', count(c.simulationAllocation)],
          ['Storage', `${formatBytes(Number(c.storageIncludedBytes))} included, then ${c.storageRate}`],
          ['Also', c.capabilities.length === 0 ? '—' : c.capabilities.map((x) => humanise(x)).join(', ')],
          ['Sovereign', c.sovereign ? 'Yes' : 'No'],
          ['Payment terms', c.paymentTerms],
          ['Purchase order', c.purchaseOrderRef ?? '—'],
          ['Signed by', c.signedBy ?? '—'],
          ['Countersigned', c.countersignedAt !== null ? <Time key="c" value={c.countersignedAt} /> : '—'],
        ]} />
        <Section title="Use so far">
          <QueryView query={usage} what="Its use">
            {(u) => (
              <Panel>
                <div className={styles.stack} data-grow-host="">
                  <Properties columns={2} items={[
                    ['Months', `${u.monthsElapsed} of ${u.termMonths}`],
                    ['Tokens used', count(u.tokensUsed)],
                    ['Allocated to date', count(u.tokensAllocatedToDate)],
                    ['Allocated for the term', count(u.tokensAllocatedForTerm)],
                  ]} />
                  {u.overage > 0 ? <Banner tone="warn" title="Over the allocation">{count(u.overage)} tokens more than allocated to date; this is settled as the contract says.</Banner> : null}
                </div>
              </Panel>
            )}
          </QueryView>
        </Section>
      </div>
    </Dialog>
  );
}
