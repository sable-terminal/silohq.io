'use client';

// Creating an organisation (self-serve sign-up, decision 2026-11-14), in the sign-in's cards, as Microsoft's account
// creation is laid out (ENG-761): one thing asked a card. First the person's work email; then their name and job title,
// the address at the top with a way back; then the organisation's name and the short name its people sign in with; then
// the plan, on a wider card that compares the plans in one table and asks what the plan chosen needs: a plan (ENG-744) its
// users, with the price a year as they change; the fixed paid pilot (decision 2026-11-27) how it is paid, its terms in full;
// Enterprise, which is sales-led, what to discuss, sent to Silo as an enquiry. Under that, the earlier answers with Change,
// what happens next, and the send. ENG-771: the plan starts at one user; someone not paying themselves names the person who
// approves the purchase, and the plan goes to them once their own address is confirmed (approveSignUp.view.tsx); a pilot
// arranged with Silo (£7,500, a contract pilot) is asked for as an enquiry; and a video walkthrough is a click away from the
// first card and the plan step. The organisation's time zone is the browser's, sent without asking (Settings › Calendar
// changes it). Enter takes each card's action and Back keeps what was entered. Nothing is created until the emailed link is
// opened, and no password is asked for until then: the link's page asks only for one (a new password, or an existing
// account's own), signs the founder in, then goes to the checkout when the plan is paid for.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { Input, Output } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { Checkbox, Segmented, TextArea, TextField } from '../../components/field.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData } from '../../data/query.data.ts';
import { hrefWith } from '../../utils/href.util.ts';
import { slugOf } from '../../utils/slug.util.ts';
import { ApproveSignUp, SendForApproval } from './approveSignUp.view.tsx';
import { Facts, Group, NextSteps } from './summary.view.tsx';
import { CardActions, EntryFrame, rememberOrganisation, takeToken } from './frame.view.tsx';
import { PlanTable } from './planTable.view.tsx';
import {
  allowanceNote, CONTRACT_PILOT, money, PILOT_OFFER, pilotFeeMinor, PLAN_IDS, pounds, priceOf, SELF_SERVE, type PlanChoice, type PlanId,
} from './plans.view.ts';
import { PriceBreakdown } from './price.view.tsx';
import { useAttempt } from './signIn.view.tsx';
import { WalkthroughLink } from './walkthrough.view.tsx';
import styles from './frame.view.module.css';
import own from './signUp.view.module.css';

type Start = NonNullable<Input<'startSignup'>['body']>;

/** The time zone this browser is in, if it can say: the organisation's until an administrator changes it. */
function browserZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone !== undefined && zone !== '' && zone.length <= 64 ? zone : undefined;
  } catch {
    return undefined;
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SHORT_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
type Payment = 'card' | 'invoice';

type Need = NonNullable<NonNullable<Input<'submitEnterpriseEnquiry'>['body']>['needs']>[number];

const NEEDS: readonly { value: Need; label: string }[] = [
  { value: 'pilot', label: 'A paid pilot first' },
  { value: 'sovereign', label: 'UK sovereign hosting' },
  { value: 'dedicated', label: 'A dedicated cell' },
  { value: 'sso', label: 'Single sign-on' },
  { value: 'scim', label: 'Provisioning by SCIM' },
  { value: 'custom_roles', label: 'Custom roles' },
  { value: 'connector_builders', label: 'Building our own connectors' },
  { value: 'invoicing', label: 'Paying by invoice' },
];

/** The plan step's choice, where a link names one: ?plan=pilot from sales, or ?plan=enterprise. */
/** The plan a link names (the website's plan cards), or the recommended one. */
function linkedChoice(): PlanChoice {
  if (typeof window === 'undefined') return 'professional';
  const asked = new URLSearchParams(window.location.search).get('plan');
  return asked === 'pilot' || asked === 'enterprise' || (PLAN_IDS as readonly string[]).includes(asked ?? '') ? asked as PlanChoice : 'professional';
}

/** An amount plus VAT: in mono where it stands as a value, in the text's own face inside a sentence. */
const plusVat = (minor: number) => <><span className={own.figure}>{pounds(minor)}</span> + VAT</>;
const plusVatText = (minor: number) => `${pounds(minor)} + VAT`;
const users = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'user' : 'users'}`;

export function SignUp() {
  const { api } = useData();
  const [step, setStep] = useState(0);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState<PlanChoice>('professional');
  // ENG-771: one user to start; a trial is usually one person's.
  const [seats, setSeats] = useState('1');
  // ENG-771: someone not paying themselves sends the plan to whoever approves the purchase.
  const [payer, setPayer] = useState<'me' | 'approver'>('me');
  const [approver, setApprover] = useState({ firstName: '', lastName: '', email: '', note: '' });
  // ENG-771: a pilot arranged with Silo (a contract pilot), asked for as an enquiry.
  const [requestingPilot, setRequestingPilot] = useState(false);
  const [payment, setPayment] = useState<Payment>('card');
  const [purchaseOrder, setPurchaseOrder] = useState('');
  const [contact, setContact] = useState({ seats: '', message: '' });
  const [needs, setNeeds] = useState<Need[]>([]);
  const [sent, setSent] = useState<{ email: string; expiresAt: string; approverName?: string } | undefined>(undefined);
  const [enquired, setEnquired] = useState<{ email: string; reference: string; pilot: boolean } | undefined>(undefined);
  const { busy, problem, attempt, clear } = useAttempt();
  useEffect(() => setPlan(linkedChoice()), []);

  const subscription = (PLAN_IDS as readonly string[]).includes(plan);
  const chosenPlan = subscription ? plan as PlanId : undefined;
  const shortName = slugEdited ? slug : slugOf(name);
  const seatCount = Number.parseInt(seats, 10);
  const seatsValid = Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= SELF_SERVE.seatsMax;
  const enquirySeats = contact.seats.trim() === '' ? undefined : Number.parseInt(contact.seats, 10);
  const enquirySeatsValid = enquirySeats === undefined || (Number.isInteger(enquirySeats) && enquirySeats >= 1);
  const fullName = `${first.trim()} ${last.trim()}`;
  const sendingOn = payer === 'approver' && plan !== 'enterprise' && !requestingPilot;
  const approverName = `${approver.firstName.trim()} ${approver.lastName.trim()}`.trim();
  const approverSelf = approver.email.trim() !== '' && approver.email.trim().toLowerCase() === email.trim().toLowerCase();
  const approverValid = !sendingOn
    || (approver.firstName.trim() !== '' && approver.lastName.trim() !== '' && EMAIL.test(approver.email.trim()) && !approverSelf);
  // One card each: the address, the person, the organisation, the plan.
  const valid = [
    EMAIL.test(email.trim()),
    first.trim() !== '' && last.trim() !== '',
    name.trim() !== '' && SHORT_NAME.test(shortName),
    requestingPilot || plan === 'enterprise' ? enquirySeatsValid : (subscription || plan === 'pilot') && seatsValid && approverValid,
  ];
  const ready = valid.every(Boolean);

  const go = (to: number) => {
    clear();
    setStep(to);
  };
  const next = (event: FormEvent) => {
    event.preventDefault();
    if (valid[step] === true) go(step + 1);
  };
  const enquire = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    attempt(async () => {
      const done = await api.call('submitEnterpriseEnquiry', {
        body: {
          name: fullName, email: email.trim(), organisationName: name.trim(), needs: requestingPilot ? ['pilot'] : needs,
          ...(jobTitle.trim() === '' ? {} : { jobTitle: jobTitle.trim() }),
          ...(enquirySeats === undefined ? {} : { seats: enquirySeats }),
          ...(contact.message.trim() === '' ? {} : { message: contact.message.trim() }),
        },
      });
      setEnquired({ email: email.trim(), reference: done.reference, pilot: requestingPilot });
    });
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || plan === 'enterprise' || requestingPilot) return;
    attempt(async () => {
      const common = {
        firstName: first.trim(), lastName: last.trim(), ...(jobTitle.trim() === '' ? {} : { jobTitle: jobTitle.trim() }),
        email: email.trim(), organisationName: name.trim(), organisationSlug: shortName,
        ...(browserZone() === undefined ? {} : { timeZone: browserZone() }),
        ...(sendingOn ? {
          approver: {
            firstName: approver.firstName.trim(), lastName: approver.lastName.trim(), email: approver.email.trim(),
            ...(approver.note.trim() === '' ? {} : { note: approver.note.trim() }),
          },
        } : {}),
      };
      const started = await api.call('startSignup', {
        body: plan === 'pilot'
          ? {
            ...common, plan, seats: seatCount, pilotPayment: payment,
            ...(payment === 'invoice' && purchaseOrder.trim() !== '' ? { purchaseOrder: purchaseOrder.trim() } : {}),
          }
          : { ...common, plan: chosenPlan!, seats: seatCount },
      });
      setSent({ email: email.trim(), expiresAt: started.expiresAt, ...(sendingOn ? { approverName } : {}) });
    });
  };

  /** What the plan chosen costs, in a sentence, where it can be said. */
  const amount = !seatsValid ? undefined : plan === 'pilot' ? plusVatText(pilotFeeMinor(seatCount))
    : chosenPlan !== undefined ? `${money(priceOf(chosenPlan, seatCount).totalMinor)} + VAT` : undefined;
  /** ENG-771: what follows when the plan goes to the person who approves it. */
  const approvalSteps: ReactNode[] = [
    `Opening it sends the plan to ${approverName || 'them'}, who has 7 days to approve or decline it and may change the plan or users first.`,
    plan === 'pilot'
      ? payment === 'invoice'
        ? `When they approve, the pilot starts at once and its invoice${amount !== undefined ? `, ${amount},` : ''} goes to them with ${PILOT_OFFER.invoiceDays} days to pay.`
        : `When they approve, they pay ${amount ?? 'for the pilot'} by card and it runs ${PILOT_OFFER.months} months.`
      : `When they approve, they pay ${amount !== undefined ? `${amount} for the year` : 'for the year'} by card.`,
    'They become the organisation\'s first administrator and you are invited to join as an Admin. If they decline, Silo emails you their reason.',
  ];
  /** What follows the confirmation email, for the plan chosen. */
  const afterwards: ReactNode[] = sendingOn ? approvalSteps : [
    'Open the link and choose your password.',
    plan === 'pilot'
      ? payment === 'invoice'
        ? `Your pilot starts at once and runs ${PILOT_OFFER.months} months. Its invoice${seatsValid ? `, ${plusVatText(pilotFeeMinor(seatCount))},` : ''} is emailed to you with ${PILOT_OFFER.invoiceDays} days to pay.`
        : `Pay ${seatsValid ? plusVatText(pilotFeeMinor(seatCount)) : 'the pilot'} by card at checkout. It starts when it is paid and runs ${PILOT_OFFER.months} months.`
      : chosenPlan !== undefined && seatsValid
        ? `Pay ${money(priceOf(chosenPlan, seatCount).totalMinor)} + VAT for the year by card at checkout.`
        : 'Pay by card at checkout.',
  ];

  const who = EMAIL.test(email.trim()) ? { label: email.trim(), onBack: () => go(0) } : undefined;
  const failure = problem !== undefined ? <Banner tone="danger" title="Not sent" urgent>{problem}</Banner> : null;

  if (enquired !== undefined) {
    return (
      <EntryFrame title={enquired.pilot ? 'Pilot request sent' : 'Enquiry sent'} foot={null}
        intro={enquired.pilot
          ? <>Silo will contact you at <strong>{enquired.email}</strong> to arrange the pilot and send its invoice.</>
          : <>Silo will contact you at <strong>{enquired.email}</strong> to arrange a call.</>}>
        <div className={own.summary}>
          <Group title="Your enquiry">
            <Facts rows={[
              { label: 'Reference', value: <span className={own.reference}><span className={own.figure}>{enquired.reference}</span><CopyButton value={enquired.reference} label="Copy the reference" /></span> },
              { label: 'Organisation', value: name.trim() },
              { label: 'Contact', value: [fullName, jobTitle.trim()].filter(Boolean).join(', ') },
            ]} />
          </Group>
        </div>
        {enquired.pilot ? null : <section className={own.callout} aria-labelledby="pilot-offer">
          <div className={own.calloutText}>
            <h2 id="pilot-offer" className={own.calloutTitle}>Start sooner with a pilot</h2>
            <p>{PILOT_OFFER.months} months with Enterprise features at {pounds(PILOT_OFFER.pricePerUserMonthMinor)} per user a month + VAT, paid up front and
              credited against your first year if you go on to a plan.</p>
          </div>
          <Button onClick={() => {
            setEnquired(undefined);
            setPlan('pilot');
            go(3);
          }}>Choose the pilot</Button>
        </section>}
      </EntryFrame>
    );
  }

  if (sent !== undefined) {
    return (
      <EntryFrame title="Check your email" foot={null} intro={sent.approverName !== undefined
        ? `Silo sent a link to confirm your address. Nothing goes to ${sent.approverName} until you open it.`
        : 'Silo sent a link to confirm your address. Nothing is created until you open it.'}>
        <div className={own.summary}>
          <div className={own.group}>
            <Facts rows={[
              { label: 'Sent to', value: sent.email },
              { label: 'Link expires', value: <span className={own.figure}><Time value={sent.expiresAt} exact /></span> },
            ]} />
          </div>
        </div>
        <NextSteps title="Next" steps={afterwards} />
        <p className={own.note}>No email? Check your spam folder, or start again.</p>
        <CardActions>
          <Button onClick={() => {
            setSent(undefined);
            go(0);
          }}>Start again</Button>
        </CardActions>
      </EntryFrame>
    );
  }

  if (step === 0) {
    return (
      <EntryFrame title="Create your Silo organisation" foot={null}
        intro="Silo emails a link to confirm your address, and you become your organisation's first administrator.">
        <form className={styles.form} onSubmit={next} noValidate>
          <TextField label="Your work email" type="email" autoComplete="email" aria-required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus
            placeholder="you@yourcompany.com" />
          <div className={styles.links}>
            <span>Already use Silo? <Link href="/sign-in/">Sign in</Link></span>
            <WalkthroughLink label="See Silo first: watch a video walkthrough" />
          </div>
          <CardActions>
            <Button type="submit" variant="primary" disabled={!valid[0]}>Next</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  if (step === 1) {
    return (
      <EntryFrame title="What's your name?" identity={who} foot={null} intro="As your colleagues will see it in Silo.">
        <form className={styles.form} onSubmit={next} noValidate>
          <div className={styles.row}>
            <TextField label="First name" autoComplete="given-name" aria-required maxLength={100} value={first} onChange={(e) => setFirst(e.target.value)} autoFocus />
            <TextField label="Last name" autoComplete="family-name" aria-required maxLength={100} value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
          <TextField label="Job title (optional)" autoComplete="organization-title" maxLength={200} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
          <CardActions>
            <Button onClick={() => go(0)}>Back</Button>
            <Button type="submit" variant="primary" disabled={!valid[1]}>Next</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  if (step === 2) {
    const slugProblem = shortName !== '' && !SHORT_NAME.test(shortName) ? 'Two to 63 lower-case letters, digits or hyphens, not starting with a hyphen' : undefined;
    return (
      <EntryFrame title="Name your organisation" identity={who} foot={null} intro="Its name, and a short name for the links Silo sends.">
        <form className={styles.form} onSubmit={next} noValidate>
          <TextField label="Organisation name" autoComplete="organization" aria-required value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <TextField label="Short name" aria-required autoCapitalize="none" spellCheck={false} value={shortName} error={slugProblem}
            hint={shortName !== '' && slugProblem === undefined
              ? <>It goes in the links Silo emails your people, such as <span className={own.mono}>…?organisation={shortName}</span>, so each opens in this organisation. They sign in with their email alone.</>
              : 'Lower-case letters, digits and hyphens. It goes in the links Silo emails your people.'}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(e.target.value.toLowerCase());
            }} />
          <CardActions>
            <Button onClick={() => go(1)}>Back</Button>
            <Button type="submit" variant="primary" disabled={!valid[2]}>Next</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  const enterprise = plan === 'enterprise';
  const enquiring = enterprise || requestingPilot;
  return (
    <EntryFrame title={requestingPilot ? 'Request a pilot' : 'Choose a plan'} identity={who} foot={null} wide
      intro={requestingPilot
        ? 'A pilot arranged with Silo: Silo contacts you to set it up and sends its invoice.'
        : <>Compare what each plan includes. Each is priced per user a month and paid yearly. <WalkthroughLink /></>}>
      <form className={styles.form} onSubmit={enquiring ? enquire : send} noValidate>
        {failure}
        {requestingPilot ? (
          <>
            <div className={[own.summary, own.quiet].join(' ')}>
              <Group title="A pilot arranged with Silo">
                <Facts rows={[
                  { label: 'Fee', value: <>{plusVat(CONTRACT_PILOT.feeMinor)}, fixed</> },
                  { label: 'Length', value: `${CONTRACT_PILOT.weeks} weeks from when Silo sets it up` },
                  { label: 'Users', value: <span className={own.figure}>{CONTRACT_PILOT.seats}</span> },
                  { label: 'Paid by', value: `Invoice, with ${PILOT_OFFER.invoiceDays} days to pay` },
                  { label: 'Credit', value: <><span className={own.figure}>{pounds(CONTRACT_PILOT.feeMinor)}</span> off your first year if you choose a plan within {PILOT_OFFER.conversionWindowDays} days of the end</> },
                ]} />
              </Group>
            </div>
            <div className={styles.row}>
              <TextField label="People who would use Silo (optional)" type="number" min={1} value={contact.seats}
                onChange={(e) => setContact({ ...contact, seats: e.target.value })}
                error={enquirySeatsValid ? undefined : 'A whole number, 1 or more'} />
            </div>
            <TextArea label="What would you like the pilot to show? (optional)" rows={3} maxLength={4000} value={contact.message}
              hint="The systems and the problem you have in mind. Please leave out any of your data itself."
              onChange={(e) => setContact({ ...contact, message: e.target.value })} />
            <div className={own.ways}>
              <Button variant="link" size="sm" onClick={() => {
                clear();
                setRequestingPilot(false);
              }}>Back to the plans</Button>
            </div>
          </>
        ) : (
          <>
            <div className={own.compare}>
              <PlanTable value={plan} onChange={(p) => {
                clear();
                setPlan(p);
              }} />
              <p className={own.note}>{allowanceNote()}</p>
            </div>
            <section className={own.callout} aria-labelledby="pilot-request">
              <div className={own.calloutText}>
                <h2 id="pilot-request" className={own.calloutTitle}>Rather Silo ran a pilot with you?</h2>
                <p>A pilot arranged with Silo: {plusVatText(CONTRACT_PILOT.feeMinor)} for {CONTRACT_PILOT.weeks} weeks and {CONTRACT_PILOT.seats} users, invoiced.</p>
              </div>
              <Button onClick={() => {
                clear();
                setRequestingPilot(true);
              }}>Request a pilot</Button>
            </section>
          </>
        )}
        {!requestingPilot && (subscription || plan === 'pilot') ? (
          <div className={styles.row}>
            <TextField label="Users" hint={`People who will use Silo, 1 to ${SELF_SERVE.seatsMax}`} type="number" min={1} max={SELF_SERVE.seatsMax} aria-required value={seats}
              onChange={(e) => setSeats(e.target.value)} error={seats !== '' && !seatsValid ? `A whole number from 1 to ${SELF_SERVE.seatsMax}` : undefined} />
          </div>
        ) : null}
        {!requestingPilot && chosenPlan !== undefined && seatsValid ? <PriceBreakdown plan={chosenPlan} seats={seatCount} /> : null}
        {!requestingPilot && plan === 'pilot' ? (
          <>
            <div className={styles.row}>
              <Segmented<Payment> name="payment" label="Pay by" value={payment} onChange={setPayment} options={[
                { value: 'card', label: 'Card' },
                { value: 'invoice', label: 'Invoice' },
              ]} hint={payment === 'card'
                ? sendingOn ? 'At checkout, by whoever approves it' : 'At checkout, once your account is set up'
                : `Emailed to ${sendingOn ? 'whoever approves it' : 'you'} with ${PILOT_OFFER.invoiceDays} days to pay`} />
              {payment === 'invoice' ? (
                <TextField label="Purchase order (optional)" hint="Shown on the invoice" maxLength={100} value={purchaseOrder}
                  onChange={(e) => setPurchaseOrder(e.target.value)} />
              ) : null}
            </div>
            <div className={[own.summary, own.quiet].join(' ')}>
              <Group title="Pilot terms">
                <Facts rows={[
                  { label: 'Price', value: <><span className={own.figure}>{pounds(PILOT_OFFER.pricePerUserMonthMinor)}</span> per user a month + VAT</> },
                  { label: 'Length', value: `${PILOT_OFFER.months} months from ${payment === 'card' ? 'payment' : 'when the account is set up'}` },
                  ...seatsValid ? [
                    { label: 'Fee', value: <>{plusVat(pilotFeeMinor(seatCount))} for {users(seatCount)}, paid up front</> },
                    { label: 'Credit', value: <><span className={own.figure}>{pounds(pilotFeeMinor(seatCount))}</span> off your first year if you choose a plan within {PILOT_OFFER.conversionWindowDays} days of the end</> },
                  ] : [],
                  { label: 'After it ends', value: `Read-only for ${PILOT_OFFER.conversionWindowDays} days unless you choose a plan, then closed` },
                ]} />
              </Group>
            </div>
          </>
        ) : null}
        {!enquiring ? (
          <>
            <div className={styles.row}>
              <Segmented<'me' | 'approver'> name="payer" label="Who pays" value={payer} onChange={(v) => {
                clear();
                setPayer(v);
              }} options={[
                { value: 'me', label: 'I do' },
                { value: 'approver', label: 'Someone else' },
              ]} hint="Not paying yourself? Silo sends the plan to whoever approves the purchase." />
            </div>
            {sendingOn ? (
              <div className={styles.form}>
                <div className={styles.row}>
                  <TextField label="Their first name" autoComplete="off" aria-required maxLength={100} value={approver.firstName}
                    onChange={(e) => setApprover({ ...approver, firstName: e.target.value })} />
                  <TextField label="Their last name" autoComplete="off" aria-required maxLength={100} value={approver.lastName}
                    onChange={(e) => setApprover({ ...approver, lastName: e.target.value })} />
                </div>
                <TextField label="Their work email" type="email" autoComplete="off" aria-required value={approver.email}
                  onChange={(e) => setApprover({ ...approver, email: e.target.value })}
                  error={approverSelf ? 'Name someone other than yourself: you pay for it yourself with “I do”'
                    : approver.email.trim() !== '' && !EMAIL.test(approver.email.trim()) ? 'An email address, such as name@company.com' : undefined} />
                <TextArea label="A note to them (optional)" rows={3} maxLength={2000} value={approver.note}
                  hint="Shown beside the plan when they open the link."
                  onChange={(e) => setApprover({ ...approver, note: e.target.value })} />
              </div>
            ) : null}
          </>
        ) : null}
        {enterprise && !requestingPilot ? (
          <div className={styles.form}>
            <p className={own.note}>Enterprise is priced and agreed with Silo on an annual contract. Tell us what you need and Silo will arrange a call.</p>
            <div className={styles.row}>
              <TextField label="People who would use Silo (optional)" type="number" min={1} value={contact.seats}
                onChange={(e) => setContact({ ...contact, seats: e.target.value })}
                error={enquirySeatsValid ? undefined : 'A whole number, 1 or more'} />
            </div>
            <fieldset className={own.needs}>
              <legend className={own.legend}>What would you like to discuss?</legend>
              {NEEDS.map((n) => (
                <Checkbox key={n.value} label={n.label} checked={needs.includes(n.value)}
                  onChange={(e) => setNeeds(e.target.checked ? [...needs, n.value] : needs.filter((x) => x !== n.value))} />
              ))}
            </fieldset>
            <TextArea label="Anything else (optional)" rows={3} maxLength={4000} value={contact.message}
              hint="What you would like Silo to do for you. Please leave out any of your data itself."
              onChange={(e) => setContact({ ...contact, message: e.target.value })} />
          </div>
        ) : null}
        <div className={own.summary}>
          <Group title="Your details" onChange={() => go(1)}>
            <Facts rows={[
              { label: 'Name', value: [fullName, jobTitle.trim()].filter(Boolean).join(', ') },
              { label: 'Work email', value: email.trim() },
            ]} />
          </Group>
          <Group title="Your organisation" onChange={() => go(2)}>
            <Facts rows={[
              { label: 'Organisation', value: name.trim() },
              { label: 'Short name', value: <span className={own.mono}>{shortName}</span> },
            ]} />
          </Group>
        </div>
        <NextSteps title="What happens next" steps={requestingPilot
          ? [<>Silo replies to <strong>{email.trim()}</strong> to arrange the pilot.</>, `Silo sets up your organisation and sends the invoice, ${plusVatText(CONTRACT_PILOT.feeMinor)}, with ${PILOT_OFFER.invoiceDays} days to pay.`]
          : enterprise
            ? [<>Silo replies to <strong>{email.trim()}</strong> to arrange a call.</>, 'Once the contract is agreed, Silo sets up your organisation on it.']
            : sendingOn
              ? [<>Silo emails a link to <strong>{email.trim()}</strong> to confirm your address.</>, ...afterwards]
              : [<>Silo emails a link to <strong>{email.trim()}</strong>. Nothing is created until you open it.</>, ...afterwards]} />
        <CardActions>
          <Button onClick={() => go(2)}>Back</Button>
          <Button type="submit" variant="primary" pending={busy} disabled={!ready}>
            {requestingPilot ? 'Send pilot request' : enterprise ? 'Send enquiry' : sendingOn ? 'Send for approval' : 'Send confirmation link'}
          </Button>
        </CardActions>
      </form>
    </EntryFrame>
  );
}

/**
 * The sign-up link's page (ENG-761). It first reads what the link is for: a new account chooses its password ("Create a
 * password"); an address that already has a Silo account is told so and gives that account's password, the new
 * organisation joining it ("Enter your password", with a way to reset it); one that signs in only through an identity
 * provider is told it cannot be completed by password. Then the founder is signed in, and sent to the checkout where the
 * plan is paid for.
 */
export function CompleteSignUp() {
  const { api, cache, status } = useData();
  const router = useRouter();
  const [token, setToken] = useState<string | undefined | null>(undefined);
  const [link, setLink] = useState<Output<'readSignup'> | 'invalid' | undefined>(undefined);
  const [password, setPassword] = useState('');
  const { busy, problem, attempt } = useAttempt();
  useEffect(() => {
    const taken = takeToken() ?? null;
    setToken(taken);
    if (taken !== null) void api.call('readSignup', { body: { token: taken } }).then(setLink, () => setLink('invalid'));
  }, []);

  if (token === undefined || (token !== null && link === undefined)) {
    return <EntryFrame title="Create your organisation" foot={null}><p role="status">Reading the link…</p></EntryFrame>;
  }
  if (token === null || link === 'invalid') {
    return (
      <EntryFrame title={token === null ? 'This link is incomplete' : 'This link no longer works'} foot={null}
        intro={token === null
          ? <>Open the link from the email exactly as it was sent, or <Link href="/sign-up/">start again</Link>.</>
          : <>It has been used, or has expired. <Link href="/sign-up/">Start again</Link> to get a new one.</>} />
    );
  }
  const info = link!;
  // ENG-771: a sign-up sent to the person who approves the purchase: the one who asked confirming, or the approver deciding.
  if (info.purpose === 'send_for_approval') return <SendForApproval token={token} info={info} />;
  if (info.purpose === 'approve') return <ApproveSignUp token={token} info={info} />;

  if (info.account === 'sso_only') {
    return (
      <EntryFrame title="Sign in through your organisation" foot={null}
        intro={<><strong>{info.email}</strong> signs in through its organisation&apos;s identity provider, with no Silo password, so this link
          cannot create {info.organisationName} with one. Sign up with another address, or ask Silo support to set it up.</>}>
        <CardActions><Link href="/sign-up/">Start again</Link></CardActions>
      </EntryFrame>
    );
  }

  const existing = info.account === 'existing';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    attempt(async () => {
      const done = await api.call('completeSignup', {
        body: { token, password },
      });
      setPassword('');
      cache.clear();
      status.live();
      if (done.checkoutUrl !== null) window.location.assign(done.checkoutUrl);
      else router.replace('/' as never);
    });
  };

  return (
    <EntryFrame title={existing ? 'Enter your password' : 'Create a password'} foot={null}
      identity={{ label: info.email, onBack: () => router.push('/sign-up/' as never) }}
      intro={existing
        ? <>You already use Silo with this address. Enter its password to create <strong>{info.organisationName}</strong> and add it to your
          account: you switch between your organisations from the menu at the top left.</>
        : <>Your address is confirmed. Choose a password to create <strong>{info.organisationName}</strong>.</>}>
      {problem !== undefined ? <Banner tone="danger" title="Not created" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={submit} noValidate>
        <input type="email" name="email" autoComplete="username" value={info.email} readOnly hidden />
        <TextField label="Password" type="password" autoComplete={existing ? 'current-password' : 'new-password'} aria-required value={password}
          onChange={(e) => setPassword(e.target.value)} autoFocus
          hint={existing ? 'The password you sign in to Silo with.' : 'A long passphrase is best. Silo refuses passwords known from breaches.'} />
        {existing ? (
          <div className={styles.links}>
            <Link href={hrefWith('/reset-password/', { email: info.email }) as never}>Forgot your password?</Link>
            <span className={own.note}>Reset it, then open this link again: it works until it expires.</span>
          </div>
        ) : null}
        <CardActions>
          <Button type="submit" variant="primary" pending={busy} disabled={password === ''}>Create organisation</Button>
        </CardActions>
      </form>
    </EntryFrame>
  );
}

export { rememberOrganisation };
