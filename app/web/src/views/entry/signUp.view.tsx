'use client';

// Creating an organisation (self-serve sign-up, decision 2026-11-14), a step at a time in the
// frame of signUpFrame.view.tsx: the founder's work email with the organisation's name and the
// short name its people sign in with, then the plan, then everything once more to check before
// Silo sends a link to confirm the address. The card's corner says how far along it is; its action
// runs across it, Enter takes it, and Back keeps what was entered. The plans compare in one table:
// a subscription (its billing and seats chosen under the table), the fixed paid pilot (decision
// 2026-11-27: by card or by invoice, its terms stated in full), or Enterprise, which is sales-led:
// its last step is an enquiry to Silo instead of the review. The review changes any part in one
// click and says what happens next. Nothing is created until the link is opened, and no password
// is asked for until then. Completing it (the link's page, the last step) sets the founder's name
// and password and signs them in, then goes to the checkout when the plan is paid for.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { Checkbox, Segmented, TextArea, TextField } from '../../components/field.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData } from '../../data/query.data.ts';
import { slugOf } from '../../utils/slug.util.ts';
import { rememberOrganisation, takeToken } from './frame.view.tsx';
import { PlanTable } from './planTable.view.tsx';
import { allowanceNote, PILOT_OFFER, PLANS, pounds, type PlanChoice } from './plans.view.ts';
import { useAttempt } from './signIn.view.tsx';
import { SignUpFrame, submitClass } from './signUpFrame.view.tsx';
import styles from './frame.view.module.css';
import own from './signUp.view.module.css';

type Start = NonNullable<Input<'startSignup'>['body']>;

/** How many steps creating an organisation takes: details, plan, review and the emailed link's
 * account page; Enterprise's are details, plan and the enquiry. */
const STEPS = 4;
const ENQUIRY_STEPS = 3;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SHORT_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
type Term = NonNullable<Start['term']>;
const TERMS: Record<Term, string> = { monthly: 'Monthly', annual: 'Annually' };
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
function linkedChoice(): PlanChoice {
  if (typeof window === 'undefined') return 'standard';
  const asked = new URLSearchParams(window.location.search).get('plan');
  return asked === 'business' || asked === 'pilot' || asked === 'enterprise' ? asked : 'standard';
}

/** Labelled values, the label in a column of its own. */
function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className={own.facts}>
      {rows.map((row) => (
        <div key={row.label} className={own.fact}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One part of a summary, its title on the left and, where it can be changed, Change on the right. */
function Group({ title, onChange, children }: { title: string; onChange?: (() => void) | undefined; children: ReactNode }) {
  const id = useId();
  return (
    <section className={own.group} aria-labelledby={id}>
      <header className={own.groupHead}>
        <h2 id={id} className={own.groupTitle}>{title}</h2>
        {onChange !== undefined ? <Button variant="link" size="sm" onClick={onChange} aria-label={`Change ${title.toLowerCase()}`}>Change</Button> : null}
      </header>
      {children}
    </section>
  );
}

/** What happens after this page, in order. */
function NextSteps({ title, steps }: { title: string; steps: readonly ReactNode[] }) {
  const id = useId();
  return (
    <section className={own.next} aria-labelledby={id}>
      <h2 id={id} className={own.groupTitle}>{title}</h2>
      <ol className={own.steps}>
        {steps.map((step, i) => <li key={i}><span>{step}</span></li>)}
      </ol>
    </section>
  );
}

/** The pilot's fee: in mono where it stands as a value, in the text's own face inside a sentence. */
const fee = (inSentence = false) => inSentence ? `${pounds(PILOT_OFFER.feeMinor)} + VAT` : <><span className={own.figure}>{pounds(PILOT_OFFER.feeMinor)}</span> + VAT</>;

export function SignUp() {
  const { api } = useData();
  const [step, setStep] = useState(0);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState<PlanChoice>('standard');
  const [term, setTerm] = useState<Term>('monthly');
  const [seats, setSeats] = useState('5');
  const [payment, setPayment] = useState<Payment>('card');
  const [purchaseOrder, setPurchaseOrder] = useState('');
  const [contact, setContact] = useState({ name: '', jobTitle: '', seats: '', message: '' });
  const [needs, setNeeds] = useState<Need[]>([]);
  const [sent, setSent] = useState<{ email: string; expiresAt: string } | undefined>(undefined);
  const [enquired, setEnquired] = useState<{ email: string; reference: string } | undefined>(undefined);
  const { busy, problem, attempt, clear } = useAttempt();
  useEffect(() => setPlan(linkedChoice()), []);

  const of = plan === 'enterprise' ? ENQUIRY_STEPS : STEPS;
  const subscription = plan === 'standard' || plan === 'business';
  const shortName = slugEdited ? slug : slugOf(name);
  const seatCount = Number.parseInt(seats, 10);
  const seatsValid = Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= 499;
  const enquirySeats = contact.seats.trim() === '' ? undefined : Number.parseInt(contact.seats, 10);
  const enquiryValid = contact.name.trim() !== '' && (enquirySeats === undefined || (Number.isInteger(enquirySeats) && enquirySeats >= 1));
  const valid = [EMAIL.test(email.trim()) && name.trim() !== '' && SHORT_NAME.test(shortName), subscription ? seatsValid : true, plan === 'enterprise' ? enquiryValid : true];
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
          name: contact.name.trim(), email: email.trim(), organisationName: name.trim(), needs,
          ...(contact.jobTitle.trim() === '' ? {} : { jobTitle: contact.jobTitle.trim() }),
          ...(enquirySeats === undefined ? {} : { seats: enquirySeats }),
          ...(contact.message.trim() === '' ? {} : { message: contact.message.trim() }),
        },
      });
      setEnquired({ email: email.trim(), reference: done.reference });
    });
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || plan === 'enterprise') return;
    attempt(async () => {
      const common = { email: email.trim(), organisationName: name.trim(), organisationSlug: shortName };
      const started = await api.call('startSignup', {
        body: plan === 'pilot'
          ? { ...common, plan, pilotPayment: payment, ...(payment === 'invoice' && purchaseOrder.trim() !== '' ? { purchaseOrder: purchaseOrder.trim() } : {}) }
          : { ...common, plan, term, seats: seatCount },
      });
      setSent({ email: email.trim(), expiresAt: started.expiresAt });
    });
  };

  /** What follows the confirmation email, for the plan chosen. */
  const afterwards: ReactNode[] = [
    'Open the link and choose your name and password.',
    plan === 'pilot'
      ? payment === 'invoice'
        ? `Your pilot starts at once and runs ${PILOT_OFFER.weeks} weeks. Its invoice is emailed to you with ${PILOT_OFFER.invoiceDays} days to pay.`
        : `Pay ${fee(true)} by card at checkout. The pilot starts when it is paid and runs ${PILOT_OFFER.weeks} weeks.`
      : 'Set up payment at checkout, where the price is shown.',
  ];

  if (enquired !== undefined) {
    return (
      <SignUpFrame title="Enquiry sent"
        intro={<>Silo will contact you at <strong>{enquired.email}</strong> to arrange a call.</>}>
        <div className={own.summary}>
          <Group title="Your enquiry">
            <Facts rows={[
              { label: 'Reference', value: <span className={own.reference}><span className={own.figure}>{enquired.reference}</span><CopyButton value={enquired.reference} label="Copy the reference" /></span> },
              { label: 'Organisation', value: name.trim() },
              { label: 'Contact', value: [contact.name.trim(), contact.jobTitle.trim()].filter(Boolean).join(', ') },
            ]} />
          </Group>
        </div>
        <section className={own.callout} aria-labelledby="pilot-offer">
          <div className={own.calloutText}>
            <h2 id="pilot-offer" className={own.calloutTitle}>Start sooner with a pilot</h2>
            <p>{PILOT_OFFER.seats} people, {PILOT_OFFER.weeks} weeks, Enterprise features, for {fee(true)}, credited against your first year if you go on to a plan.</p>
          </div>
          <Button onClick={() => {
            setEnquired(undefined);
            setPlan('pilot');
            go(1);
          }}>Choose the pilot</Button>
        </section>
      </SignUpFrame>
    );
  }

  if (sent !== undefined) {
    return (
      <SignUpFrame title="Check your email" intro="Silo sent a link to confirm your address. Nothing is created until you open it."
        submit={<Button className={submitClass} onClick={() => {
          setSent(undefined);
          go(0);
        }}>Start again</Button>}>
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
      </SignUpFrame>
    );
  }

  if (step === 0) {
    const slugProblem = shortName !== '' && !SHORT_NAME.test(shortName) ? 'Two to 63 lower-case letters, digits or hyphens, not starting with a hyphen' : undefined;
    return (
      <SignUpFrame title="Create your Silo organisation" step={{ at: 1, of }} onSubmit={next}
        intro="Start with your work email. Silo sends a link to confirm it, and you become the organisation's first administrator."
        submit={<Button type="submit" variant="primary" className={submitClass} disabled={!valid[0]}>Continue</Button>}>
        <div className={styles.form}>
          <TextField label="Your work email" type="email" autoComplete="email" aria-required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          <div className={styles.row}>
            <TextField label="Organisation name" autoComplete="organization" aria-required value={name} onChange={(e) => setName(e.target.value)} />
            <TextField label="Short name" aria-required autoCapitalize="none" spellCheck={false} value={shortName} error={slugProblem}
              hint={shortName !== '' && slugProblem === undefined
                ? <>Your people sign in with <span className={own.mono}>{shortName}</span></>
                : 'Lower-case letters, digits and hyphens'}
              onChange={(e) => {
                setSlugEdited(true);
                setSlug(e.target.value.toLowerCase());
              }} />
          </div>
        </div>
      </SignUpFrame>
    );
  }

  if (step === 1) {
    return (
      <SignUpFrame title="Choose a plan" step={{ at: 2, of }} onSubmit={next} onBack={() => go(0)}
        intro="Compare what each plan includes. Standard and Business are priced at checkout."
        submit={<Button type="submit" variant="primary" className={submitClass} disabled={!valid[1]}>Continue</Button>}>
        <div className={own.compare}>
          <PlanTable value={plan} onChange={(p) => {
            clear();
            setPlan(p);
          }} />
          <p className={own.note}>{allowanceNote()}</p>
        </div>
        {subscription ? (
          <div className={styles.row}>
            <Segmented<Term> name="term" label="Billing" value={term} onChange={setTerm} options={[
              { value: 'monthly', label: TERMS.monthly },
              { value: 'annual', label: TERMS.annual },
            ]} />
            <TextField label="Seats" hint="People who will use Silo, 1 to 499" type="number" min={1} max={499} aria-required value={seats}
              onChange={(e) => setSeats(e.target.value)} error={seats !== '' && !seatsValid ? 'A whole number from 1 to 499' : undefined} />
          </div>
        ) : null}
        {plan === 'pilot' ? (
          <>
            <div className={styles.row}>
              <Segmented<Payment> name="payment" label="Pay by" value={payment} onChange={setPayment} options={[
                { value: 'card', label: 'Card' },
                { value: 'invoice', label: 'Invoice' },
              ]} hint={payment === 'card' ? 'At checkout, once your account is set up' : `Emailed to you with ${PILOT_OFFER.invoiceDays} days to pay`} />
              {payment === 'invoice' ? (
                <TextField label="Purchase order (optional)" hint="Shown on the invoice" maxLength={100} value={purchaseOrder}
                  onChange={(e) => setPurchaseOrder(e.target.value)} />
              ) : null}
            </div>
            <div className={[own.summary, own.quiet].join(' ')}>
              <Group title="Pilot terms">
                <Facts rows={[
                  { label: 'Fee', value: <>{fee()}, fixed</> },
                  { label: 'Length', value: `${PILOT_OFFER.weeks} weeks from ${payment === 'card' ? 'payment' : 'when your account is set up'}` },
                  { label: 'Seats', value: <span className={own.figure}>{PILOT_OFFER.seats}</span> },
                  { label: 'Credit', value: <><span className={own.figure}>{pounds(PILOT_OFFER.creditMinor)}</span> off your first year if you choose a plan within {PILOT_OFFER.conversionWindowDays} days of the end</> },
                  { label: 'After it ends', value: `Read-only for ${PILOT_OFFER.conversionWindowDays} days unless you choose a plan, then closed` },
                ]} />
              </Group>
            </div>
          </>
        ) : null}
        {plan === 'enterprise' ? (
          <p className={own.note}>Enterprise is priced and agreed with Silo on an annual contract. Next, tell us what you need.</p>
        ) : null}
      </SignUpFrame>
    );
  }

  if (plan === 'enterprise') {
    return (
      <SignUpFrame title="Tell us what you need" step={{ at: 3, of }} onSubmit={enquire} onBack={() => go(1)}
        intro={<>Enterprise is agreed with Silo on an annual contract. Silo will reply to <strong>{email.trim()}</strong> to arrange a call.</>}
        submit={<Button type="submit" variant="primary" className={submitClass} pending={busy} disabled={!valid[2]}>Send enquiry</Button>}>
        {problem !== undefined ? <Banner tone="danger" title="Not sent" urgent>{problem}</Banner> : null}
        <div className={styles.form}>
          <div className={styles.row}>
            <TextField label="Your name" autoComplete="name" aria-required value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} autoFocus />
            <TextField label="Job title (optional)" autoComplete="organization-title" value={contact.jobTitle}
              onChange={(e) => setContact({ ...contact, jobTitle: e.target.value })} />
          </div>
          <div className={styles.row}>
            <TextField label="People who would use Silo (optional)" type="number" min={1} value={contact.seats}
              onChange={(e) => setContact({ ...contact, seats: e.target.value })}
              error={enquirySeats !== undefined && !(Number.isInteger(enquirySeats) && enquirySeats >= 1) ? 'A whole number, 1 or more' : undefined} />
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
      </SignUpFrame>
    );
  }

  const planFacts = plan === 'pilot' ? [
    { label: 'Plan', value: 'Pilot' },
    { label: 'Terms', value: `${PILOT_OFFER.weeks} weeks, ${PILOT_OFFER.seats} seats` },
    { label: 'Fee', value: fee() },
    { label: 'Payment', value: payment === 'card' ? 'Card, at checkout' : `Invoice${purchaseOrder.trim() === '' ? '' : `, purchase order ${purchaseOrder.trim()}`}` },
  ] : [
    { label: 'Plan', value: PLANS[plan].name },
    { label: 'Billing', value: TERMS[term] },
    { label: 'Seats', value: <span className={own.figure}>{seatCount}</span> },
  ];
  return (
    <SignUpFrame title="Review and confirm" step={{ at: 3, of }} onSubmit={send} onBack={() => go(1)}
      intro="Check the details, then Silo emails a link to confirm your address."
      submit={<Button type="submit" variant="primary" className={submitClass} pending={busy} disabled={!ready} autoFocus>Send confirmation link</Button>}>
      {problem !== undefined ? <Banner tone="danger" title="Not started" urgent>{problem}</Banner> : null}
      <div className={own.summary}>
        <Group title="Account" onChange={() => go(0)}>
          <Facts rows={[{ label: 'Work email', value: email.trim() }]} />
        </Group>
        <Group title="Organisation" onChange={() => go(0)}>
          <Facts rows={[
            { label: 'Name', value: name.trim() },
            { label: 'Short name', value: <span className={own.mono}>{shortName}</span> },
          ]} />
        </Group>
        <Group title="Plan" onChange={() => go(1)}>
          <Facts rows={planFacts} />
        </Group>
      </div>
      <NextSteps title="What happens next" steps={[<>Silo emails a link to <strong>{email.trim()}</strong>. Nothing is created until you open it.</>, ...afterwards]} />
    </SignUpFrame>
  );
}

const timeZone = (): string | undefined => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

/** The sign-up link's page, the last step: the founder's name and password; then they are signed in. */
export function CompleteSignUp() {
  const { api, cache, status } = useData();
  const router = useRouter();
  const [token, setToken] = useState<string | undefined | null>(undefined);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [password, setPassword] = useState('');
  const { busy, problem, attempt } = useAttempt();
  useEffect(() => setToken(takeToken() ?? null), []);

  if (token === undefined) return <SignUpFrame title="Set up your account" step={{ at: STEPS, of: STEPS }} intro={<span role="status">Reading the link…</span>} />;
  if (token === null) {
    return (
      <SignUpFrame title="This link is incomplete"
        intro={<>Open the link from the email exactly as it was sent, or <Link href="/sign-up/">start again</Link>.</>} />
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    attempt(async () => {
      const zone = timeZone();
      const done = await api.call('completeSignup', {
        body: { token, password, firstName: first.trim(), lastName: last.trim(), ...(zone === undefined ? {} : { timeZone: zone }) },
      });
      setPassword('');
      cache.clear();
      status.live();
      if (done.checkoutUrl !== null) window.location.assign(done.checkoutUrl);
      else router.replace('/' as never);
    });
  };

  return (
    <SignUpFrame title="Set up your account" step={{ at: STEPS, of: STEPS }} onSubmit={submit}
      intro="Your email address is confirmed. Add your name and a password to create the organisation."
      submit={<Button type="submit" variant="primary" className={submitClass} pending={busy} disabled={first.trim() === '' || last.trim() === '' || password === ''}>Create organisation</Button>}>
      {problem !== undefined ? <Banner tone="danger" title="Not created" urgent>{problem}</Banner> : null}
      <div className={styles.form}>
        <div className={styles.row}>
          <TextField label="First name" autoComplete="given-name" aria-required value={first} onChange={(e) => setFirst(e.target.value)} autoFocus />
          <TextField label="Last name" autoComplete="family-name" aria-required value={last} onChange={(e) => setLast(e.target.value)} />
        </div>
        <TextField label="Password" type="password" autoComplete="new-password" aria-required value={password} onChange={(e) => setPassword(e.target.value)}
          hint="A long passphrase is best. Silo refuses passwords known from breaches." />
      </div>
    </SignUpFrame>
  );
}

export { rememberOrganisation };
