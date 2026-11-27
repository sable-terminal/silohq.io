'use client';

// Creating an organisation (self-serve sign-up, decision 2026-11-14) in two cards, in the frame
// of signUpFrame.view.tsx (D300). The first takes the founder's name, work email and job title,
// the organisation's name and the short name its people sign in with, and its calendar (time zone,
// the day weeks start, the financial year), as Settings › Calendar sets it later. The second compares the plans
// in one table and asks what the plan chosen needs: a subscription its billing and seats; the
// fixed paid pilot (decision 2026-11-27) how it is paid, its terms stated in full; Enterprise,
// which is sales-led, what to discuss, sent to Silo as an enquiry. Under that, the first card's
// answers with Change, what happens next, and the send. The card's corner says which of the two
// it is; Enter takes its action, and Back keeps what was entered. Nothing is created until the
// emailed link is opened, and no password is asked for until then: the link's page asks only for
// one (a new password, or an existing account's own), signs the founder in, then goes to the
// checkout when the plan is paid for.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { CopyButton } from '../../components/copy.component.tsx';
import { Checkbox, Segmented, SelectField, TextArea, TextField } from '../../components/field.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData } from '../../data/query.data.ts';
import { slugOf } from '../../utils/slug.util.ts';
import { rememberOrganisation, takeToken } from './frame.view.tsx';
import { PlanTable } from './planTable.view.tsx';
import { allowanceNote, PILOT_OFFER, pounds, type PlanChoice } from './plans.view.ts';
import { useAttempt } from './signIn.view.tsx';
import { SignUpFrame, submitClass } from './signUpFrame.view.tsx';
import styles from './frame.view.module.css';
import own from './signUp.view.module.css';

type Start = NonNullable<Input<'startSignup'>['body']>;

/** Creating an organisation is two cards: the details, then the plan (and send). */
const CARDS = 2;

/** ISO weekdays, Monday 1 to Sunday 7, and the months, as the organisation's calendar stores them. */
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
type YearLabel = 'end_year' | 'start_year';
const YEAR_LABELS: Record<YearLabel, string> = { end_year: 'The year it ends in', start_year: 'The year it starts in' };

/** The time zones this browser knows, and the one it is in (Europe/London where it cannot say). */
function zones(): { all: readonly string[]; here: string } {
  let here = 'Europe/London';
  try {
    here = Intl.DateTimeFormat().resolvedOptions().timeZone || here;
  } catch {
    // the default stands
  }
  const all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [here];
  return { all: all.includes(here) ? all : [here, ...all], here };
}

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
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [email, setEmail] = useState('');
  const [timeZone, setTimeZone] = useState('Europe/London');
  const [zoneList, setZoneList] = useState<readonly string[]>(['Europe/London']);
  const [weekStart, setWeekStart] = useState(1);
  const [yearStart, setYearStart] = useState<number | null>(null);
  const [yearLabel, setYearLabel] = useState<YearLabel>('end_year');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState<PlanChoice>('standard');
  const [term, setTerm] = useState<Term>('monthly');
  const [seats, setSeats] = useState('5');
  const [payment, setPayment] = useState<Payment>('card');
  const [purchaseOrder, setPurchaseOrder] = useState('');
  const [contact, setContact] = useState({ seats: '', message: '' });
  const [needs, setNeeds] = useState<Need[]>([]);
  const [sent, setSent] = useState<{ email: string; expiresAt: string } | undefined>(undefined);
  const [enquired, setEnquired] = useState<{ email: string; reference: string } | undefined>(undefined);
  const { busy, problem, attempt, clear } = useAttempt();
  useEffect(() => {
    setPlan(linkedChoice());
    const { all, here } = zones();
    setZoneList(all);
    setTimeZone(here);
  }, []);

  const subscription = plan === 'standard' || plan === 'business';
  const shortName = slugEdited ? slug : slugOf(name);
  const seatCount = Number.parseInt(seats, 10);
  const seatsValid = Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= 499;
  const enquirySeats = contact.seats.trim() === '' ? undefined : Number.parseInt(contact.seats, 10);
  const enquirySeatsValid = enquirySeats === undefined || (Number.isInteger(enquirySeats) && enquirySeats >= 1);
  const fullName = `${first.trim()} ${last.trim()}`;
  const valid = [
    first.trim() !== '' && last.trim() !== '' && EMAIL.test(email.trim()) && name.trim() !== '' && SHORT_NAME.test(shortName),
    subscription ? seatsValid : plan === 'enterprise' ? enquirySeatsValid : true,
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
          name: fullName, email: email.trim(), organisationName: name.trim(), needs,
          ...(jobTitle.trim() === '' ? {} : { jobTitle: jobTitle.trim() }),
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
      const common = {
        firstName: first.trim(), lastName: last.trim(), ...(jobTitle.trim() === '' ? {} : { jobTitle: jobTitle.trim() }),
        email: email.trim(), organisationName: name.trim(), organisationSlug: shortName,
        timeZone, weekStartDay: weekStart, ...(yearStart === null ? {} : { financialYearStartMonth: yearStart, financialYearLabel: yearLabel }),
      };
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
    'Open the link and choose your password.',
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
              { label: 'Contact', value: [fullName, jobTitle.trim()].filter(Boolean).join(', ') },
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
      <SignUpFrame title="Create your Silo organisation" step={{ at: 1, of: CARDS }} onSubmit={next}
        intro="Silo emails a link to confirm your address, and you become the organisation's first administrator."
        submit={<Button type="submit" variant="primary" className={submitClass} disabled={!valid[0]}>Continue</Button>}>
        <div className={styles.form}>
          <div className={styles.row}>
            <TextField label="First name" autoComplete="given-name" aria-required maxLength={100} value={first} onChange={(e) => setFirst(e.target.value)} autoFocus />
            <TextField label="Last name" autoComplete="family-name" aria-required maxLength={100} value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
          <TextField label="Your work email" type="email" autoComplete="email" aria-required value={email} onChange={(e) => setEmail(e.target.value)} />
          <TextField label="Job title (optional)" autoComplete="organization-title" maxLength={200} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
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
          <div className={styles.row}>
            <SelectField label="Time zone" value={timeZone} onChange={(e) => setTimeZone(e.target.value)}
              options={zoneList.map((z) => ({ value: z, label: z.replaceAll('_', ' ') }))} />
            <SelectField label="Weeks start on" value={String(weekStart)} onChange={(e) => setWeekStart(Number(e.target.value))}
              options={DAYS.map((d, i) => ({ value: String(i + 1), label: d }))} />
          </div>
          <div className={styles.row}>
            <SelectField label="Financial year" value={yearStart === null ? '' : String(yearStart)}
              onChange={(e) => setYearStart(e.target.value === '' ? null : Number(e.target.value))}
              options={[{ value: '', label: 'The calendar year' }, ...MONTHS.map((m, i) => ({ value: String(i + 1), label: `Starts in ${m}` }))]} />
            {yearStart !== null ? (
              <SelectField label="A year is named by" value={yearLabel} onChange={(e) => setYearLabel(e.target.value as YearLabel)}
                options={(Object.keys(YEAR_LABELS) as YearLabel[]).map((l) => ({ value: l, label: YEAR_LABELS[l] }))} />
            ) : null}
          </div>
          <p className={own.note}>Schedules, reports and financial periods follow this calendar. An administrator can change it later in Settings.</p>
        </div>
      </SignUpFrame>
    );
  }

  const enterprise = plan === 'enterprise';
  return (
    <SignUpFrame title="Choose a plan" step={{ at: 2, of: CARDS }} onSubmit={enterprise ? enquire : send} onBack={() => go(0)}
      intro="Compare what each plan includes. Standard and Business are priced at checkout."
      submit={<Button type="submit" variant="primary" className={submitClass} pending={busy} disabled={!ready}>
        {enterprise ? 'Send enquiry' : 'Send confirmation link'}
      </Button>}>
      {problem !== undefined ? <Banner tone="danger" title="Not sent" urgent>{problem}</Banner> : null}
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
      {enterprise ? (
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
        <Group title="Your details" onChange={() => go(0)}>
          <Facts rows={[
            { label: 'Name', value: [fullName, jobTitle.trim()].filter(Boolean).join(', ') },
            { label: 'Work email', value: email.trim() },
            { label: 'Organisation', value: name.trim() },
            { label: 'Short name', value: <span className={own.mono}>{shortName}</span> },
            { label: 'Calendar', value: `${timeZone.replaceAll('_', ' ')}; weeks start on ${DAYS[weekStart - 1]}; `
              + (yearStart === null ? 'the financial year is the calendar year' : `the financial year starts in ${MONTHS[yearStart - 1]}, named by the year it ${yearLabel === 'end_year' ? 'ends' : 'starts'} in`) },
          ]} />
        </Group>
      </div>
      <NextSteps title="What happens next" steps={enterprise
        ? [<>Silo replies to <strong>{email.trim()}</strong> to arrange a call.</>, 'Once the contract is agreed, Silo sets up your organisation on it.']
        : [<>Silo emails a link to <strong>{email.trim()}</strong>. Nothing is created until you open it.</>, ...afterwards]} />
    </SignUpFrame>
  );
}

/** The sign-up link's page: the founder's password (their name came with the sign-up); then they are signed in. */
export function CompleteSignUp() {
  const { api, cache, status } = useData();
  const router = useRouter();
  const [token, setToken] = useState<string | undefined | null>(undefined);
  const [password, setPassword] = useState('');
  const { busy, problem, attempt } = useAttempt();
  useEffect(() => setToken(takeToken() ?? null), []);

  if (token === undefined) return <SignUpFrame title="Set your password" intro={<span role="status">Reading the link…</span>} />;
  if (token === null) {
    return (
      <SignUpFrame title="This link is incomplete"
        intro={<>Open the link from the email exactly as it was sent, or <Link href="/sign-up/">start again</Link>.</>} />
    );
  }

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
    <SignUpFrame title="Set your password" onSubmit={submit}
      intro="Your email address is confirmed. Choose a password to create your organisation, or enter your current one if you already use Silo."
      submit={<Button type="submit" variant="primary" className={submitClass} pending={busy} disabled={password === ''}>Create organisation</Button>}>
      {problem !== undefined ? <Banner tone="danger" title="Not created" urgent>{problem}</Banner> : null}
      <TextField label="Password" type="password" autoComplete="new-password" aria-required value={password} onChange={(e) => setPassword(e.target.value)} autoFocus
        hint="A long passphrase is best. Silo refuses passwords known from breaches." />
    </SignUpFrame>
  );
}

export { rememberOrganisation };
