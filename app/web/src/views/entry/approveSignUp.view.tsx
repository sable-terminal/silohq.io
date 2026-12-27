'use client';

// A sign-up sent to the person who approves the purchase (ENG-771), on the emailed link's page.
//
// - The one who asked opens their own link first (SendForApproval): it shows what goes to whom, and "Send for approval"
//   confirms their address and sends it. The approver gets a link of their own for seven days.
// - The approver's link (ApproveSignUp) shows who asked, the organisation, the plan and its price, and the note. They may
//   change the plan or its users (or how a pilot is paid), then approve: their password (a new one, with their name as
//   the one who asked gave it, which they may correct; or their existing account's) creates the organisation with them as
//   its first administrator, the one who asked is invited as an Admin, and they go to the checkout. Or they decline, with
//   a reason the one who asked is emailed. Nothing is created or charged unless they approve.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import type { Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Segmented, TextArea, TextField } from '../../components/field.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { CardActions, EntryFrame } from './frame.view.tsx';
import { PlanTable } from './planTable.view.tsx';
import { money, PILOT_OFFER, pilotFeeMinor, PLAN_IDS, PLANS, pounds, priceOf, SELF_SERVE, type PlanChoice, type PlanId } from './plans.view.ts';
import { PriceBreakdown } from './price.view.tsx';
import { useAttempt } from './signIn.view.tsx';
import { Facts, Group, NextSteps } from './summary.view.tsx';
import styles from './frame.view.module.css';
import own from './signUp.view.module.css';

type Link = Output<'readSignup'>;
type Approvable = PlanId | 'pilot';
type Payment = 'card' | 'invoice';

const isPlan = (plan: string): plan is PlanId => (PLAN_IDS as readonly string[]).includes(plan);
const users = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'user' : 'users'}`;
const planName = (plan: Approvable): string => isPlan(plan) ? PLANS[plan].name : 'Pilot';

/** What a plan costs for its users, before VAT, and for what. */
function costOf(plan: Approvable, seats: number): { minor: number; per: string } {
  return isPlan(plan)
    ? { minor: priceOf(plan, seats).totalMinor, per: 'for the year' }
    : { minor: pilotFeeMinor(seats), per: `for ${PILOT_OFFER.months} months` };
}

/** The plan as the summary shows it. */
function planRows(plan: Approvable, seats: number, payment: Payment | null, purchaseOrder: string | null): { label: string; value: ReactNode }[] {
  const cost = costOf(plan, seats);
  return [
    { label: 'Plan', value: plan === 'pilot' ? `Pilot: ${PILOT_OFFER.months} months with Enterprise features` : `${planName(plan)}, paid yearly` },
    { label: 'Users', value: <span className={own.figure}>{seats}</span> },
    { label: 'Price', value: <><span className={own.figure}>{money(cost.minor)}</span> + VAT {cost.per}</> },
    ...plan === 'pilot' && payment !== null ? [{
      label: 'Paid by', value: payment === 'card' ? 'Card, at checkout' : `Invoice, with ${PILOT_OFFER.invoiceDays} days to pay${purchaseOrder ? `, purchase order ${purchaseOrder}` : ''}`,
    }] : [{ label: 'Paid by', value: 'Card, at checkout' }],
  ];
}

const approverName = (info: Link) => `${info.approver!.firstName} ${info.approver!.lastName}`;

/** The one who asked confirms their address, which sends the plan to the person who approves it. */
export function SendForApproval({ token, info }: { token: string; info: Link }) {
  const { api } = useData();
  const { busy, problem, attempt } = useAttempt();
  const [sent, setSent] = useState<Output<'confirmSignupRequest'> | undefined>(undefined);
  const name = approverName(info);

  if (sent !== undefined) {
    return (
      <EntryFrame title={`Sent to ${name}`} foot={null}
        intro={<>Silo emailed <strong>{sent.approverEmail}</strong> a link to approve or decline {info.organisationName}&apos;s plan. It works until{' '}
          <Time value={sent.expiresAt} exact />.</>}>
        <NextSteps title="Next" steps={[
          `When ${info.approver!.firstName} approves, they become the organisation's first administrator and pay, and Silo emails you an invitation to join as an Admin.`,
          `If they decline, Silo emails you their reason. Nothing is created or charged unless they approve.`,
        ]} />
      </EntryFrame>
    );
  }

  const send = (event: FormEvent) => {
    event.preventDefault();
    attempt(async () => setSent(await api.call('confirmSignupRequest', { body: { token } })));
  };
  return (
    <EntryFrame title={`Send to ${name} for approval`} foot={null}
      intro={<>Sending confirms your address. {info.approver!.firstName} gets a link to approve or decline the plan for {info.organisationName}, which works for 7 days.</>}>
      {problem !== undefined ? <Banner tone="danger" title="Not sent" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={send} noValidate>
        <div className={own.summary}>
          <Group title="Goes to">
            <Facts rows={[{ label: 'Name', value: name }, { label: 'Work email', value: info.approver!.email }]} />
          </Group>
          <Group title={info.organisationName}>
            <Facts rows={[
              ...planRows(info.plan, info.seats, info.pilotPayment, info.purchaseOrder),
              ...info.note !== null ? [{ label: 'Your note', value: info.note }] : [],
            ]} />
          </Group>
        </div>
        <CardActions>
          <Button type="submit" variant="primary" pending={busy}>Send for approval</Button>
        </CardActions>
      </form>
    </EntryFrame>
  );
}

/** The person who approves the purchase: the request, the plan they may change, then approve or decline. */
export function ApproveSignUp({ token, info }: { token: string; info: Link }) {
  const { api, cache, status } = useData();
  const router = useRouter();
  const { busy, problem, attempt, clear } = useAttempt();
  const [plan, setPlan] = useState<Approvable>(info.plan);
  const [seats, setSeats] = useState(String(info.seats));
  const [payment, setPayment] = useState<Payment>(info.pilotPayment ?? 'card');
  const [purchaseOrder, setPurchaseOrder] = useState(info.purchaseOrder ?? '');
  const [changing, setChanging] = useState(false);
  const [firstName, setFirstName] = useState(info.approver!.firstName);
  const [lastName, setLastName] = useState(info.approver!.lastName);
  const [password, setPassword] = useState('');
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [declined, setDeclined] = useState(false);
  const requester = info.requester!;
  const asker = requester.name.split(' ')[0] || requester.name;

  if (declined) {
    return (
      <EntryFrame title="Request declined" foot={null}
        intro={`${requester.name} has been told${reason.trim() !== '' ? ', with your reason' : ''}. Nothing was created or charged.`} />
    );
  }

  const seatCount = Number.parseInt(seats, 10);
  const seatsValid = Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= SELF_SERVE.seatsMax;
  const isNew = info.account === 'new';
  const ssoOnly = info.account === 'sso_only';
  const ready = seatsValid && password !== '' && (!isNew || (firstName.trim() !== '' && lastName.trim() !== '')) && !ssoOnly;
  const po = payment === 'invoice' ? purchaseOrder.trim() : '';
  const changed = plan !== info.plan || seatCount !== info.seats
    || (plan === 'pilot' && (payment !== info.pilotPayment || po !== (info.purchaseOrder ?? '')));
  const cost = seatsValid ? costOf(plan, seatCount) : undefined;

  const approve = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    attempt(async () => {
      const done = await api.call('completeSignup', {
        body: {
          token, password,
          ...(isNew ? { firstName: firstName.trim(), lastName: lastName.trim() } : {}),
          ...(changed ? {
            changes: {
              plan, seats: seatCount,
              ...(plan === 'pilot' ? { pilotPayment: payment, ...(po !== '' ? { purchaseOrder: po } : {}) } : {}),
            },
          } : {}),
        },
      });
      setPassword('');
      cache.clear();
      status.live();
      if (done.checkoutUrl !== null) window.location.assign(done.checkoutUrl);
      else router.replace('/' as never);
    });
  };
  const decline = () => attempt(async () => {
    await api.call('declineSignup', { body: { token, ...(reason.trim() !== '' ? { reason: reason.trim() } : {}) } });
    setDeclined(true);
  });

  return (
    <EntryFrame title={`Approve Silo for ${info.organisationName}`} foot={null} wide
      intro={<>{requester.name} ({[requester.jobTitle, requester.email].filter(Boolean).join(', ')}) asks you to approve this purchase.
        Nothing is created or charged unless you approve.</>}>
      {problem !== undefined ? <Banner tone="danger" title={declining ? 'Not declined' : 'Not approved'} urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={approve} noValidate>
        <div className={own.summary}>
          <Group title="The request">
            <Facts rows={[
              { label: 'Organisation', value: info.organisationName },
              { label: 'Short name', value: <span className={own.mono}>{info.organisationSlug}</span> },
              { label: 'Asked by', value: [requester.name, requester.jobTitle].filter(Boolean).join(', ') },
              ...info.note !== null ? [{ label: 'Their note', value: info.note }] : [],
            ]} />
          </Group>
          {changing ? null : (
            <Group title="The plan" onChange={() => {
              clear();
              setChanging(true);
            }}>
              <Facts rows={planRows(plan, seatsValid ? seatCount : info.seats, plan === 'pilot' ? payment : null, po || null)} />
            </Group>
          )}
        </div>
        {changing ? (
          <>
            <div className={own.compare}>
              <PlanTable value={plan} exclude={['enterprise']} onChange={(p: PlanChoice) => {
                clear();
                setPlan(p as Approvable);
              }} />
            </div>
            <div className={styles.row}>
              <TextField label="Users" hint={`People who will use Silo, 1 to ${SELF_SERVE.seatsMax}`} type="number" min={1} max={SELF_SERVE.seatsMax} aria-required
                value={seats} onChange={(e) => setSeats(e.target.value)} error={seats !== '' && !seatsValid ? `A whole number from 1 to ${SELF_SERVE.seatsMax}` : undefined} />
            </div>
            {isPlan(plan) && seatsValid ? <PriceBreakdown plan={plan} seats={seatCount} /> : null}
            {plan === 'pilot' ? (
              <div className={styles.row}>
                <Segmented<Payment> name="payment" label="Pay by" value={payment} onChange={setPayment} options={[
                  { value: 'card', label: 'Card' },
                  { value: 'invoice', label: 'Invoice' },
                ]} hint={payment === 'card' ? 'At checkout, once you approve' : `Emailed to you with ${PILOT_OFFER.invoiceDays} days to pay`} />
                {payment === 'invoice' ? (
                  <TextField label="Purchase order (optional)" hint="Shown on the invoice" maxLength={100} value={purchaseOrder}
                    onChange={(e) => setPurchaseOrder(e.target.value)} />
                ) : null}
              </div>
            ) : null}
            {plan === 'pilot' && seatsValid ? (
              <p className={own.note}>{users(seatCount)} at {pounds(PILOT_OFFER.pricePerUserMonthMinor)} per user a month for {PILOT_OFFER.months} months:{' '}
                {pounds(pilotFeeMinor(seatCount))} + VAT, paid up front and credited against your first year if you choose a plan within{' '}
                {PILOT_OFFER.conversionWindowDays} days of the end.</p>
            ) : null}
          </>
        ) : null}
        {ssoOnly ? (
          <Banner tone="info" title="This address signs in through its organisation">
            {info.email} signs in through an identity provider, with no Silo password, so it cannot approve this here. Decline it, or ask Silo support
            to set it up.
          </Banner>
        ) : declining ? null : (
          <div className={styles.form}>
            {isNew ? (
              <div className={styles.row}>
                <TextField label="Your first name" autoComplete="given-name" aria-required maxLength={100} value={firstName} onChange={(e) => setFirstName(e.target.value)} />
                <TextField label="Your last name" autoComplete="family-name" aria-required maxLength={100} value={lastName} onChange={(e) => setLastName(e.target.value)} />
              </div>
            ) : null}
            <input type="email" name="email" autoComplete="username" value={info.email} readOnly hidden />
            <TextField label={isNew ? 'Choose a password' : 'Your Silo password'} type="password" autoComplete={isNew ? 'new-password' : 'current-password'}
              aria-required value={password} onChange={(e) => setPassword(e.target.value)}
              hint={isNew ? 'A long passphrase is best. Silo refuses passwords known from breaches.'
                : 'You already use Silo with this address: the organisation is added to your account.'} />
            {!isNew ? (
              <div className={styles.links}>
                <Link href={hrefWith('/reset-password/', { email: info.email }) as never}>Forgot your password?</Link>
                <span className={own.note}>Reset it, then open this link again: it works until it expires.</span>
              </div>
            ) : null}
          </div>
        )}
        {declining ? (
          <div className={styles.form}>
            <TextArea label="Why are you declining? (optional)" rows={3} maxLength={2000} value={reason} autoFocus
              hint={`Emailed to ${asker}.`} onChange={(e) => setReason(e.target.value)} />
            <CardActions>
              <Button onClick={() => {
                clear();
                setDeclining(false);
              }}>Cancel</Button>
              <Button variant="danger" pending={busy} onClick={decline}>Decline request</Button>
            </CardActions>
          </div>
        ) : (
          <>
            <NextSteps title="When you approve" steps={[
              `Silo creates ${info.organisationName} with you as its first administrator.`,
              cost === undefined ? 'You pay at checkout.'
                : plan === 'pilot' && payment === 'invoice'
                  ? `The pilot starts at once, and its invoice for ${money(cost.minor)} + VAT is emailed to you with ${PILOT_OFFER.invoiceDays} days to pay.`
                  : `You pay ${money(cost.minor)} + VAT ${cost.per} by card at checkout.`,
              `${requester.name} is invited to join as an Admin.`,
            ]} />
            <CardActions>
              <Button onClick={() => {
                clear();
                setDeclining(true);
              }}>Decline</Button>
              <Button type="submit" variant="primary" pending={busy} disabled={!ready}>Approve and create organisation</Button>
            </CardActions>
          </>
        )}
      </form>
    </EntryFrame>
  );
}
