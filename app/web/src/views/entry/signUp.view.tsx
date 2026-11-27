'use client';

// Creating an organisation (self-serve sign-up, decision 2026-11-14), a step at a time: the
// founder's work email, then the organisation's name and the short name its people sign in with,
// then the plan, then everything once more to check before Silo sends a link to confirm the
// address. The plan is a subscription, the fixed paid pilot (decision 2026-11-27: by card or by
// invoice), or Enterprise, which is sales-led: choosing it sends an enquiry to Silo instead. Each step is a form of its own, so Enter moves on; Back keeps what was entered; the
// review changes any step in one click. Nothing is created until the link is opened, and no
// password is asked for until then. Completing it (the link's page, the last step) sets the
// founder's name and password and signs them in, then goes to the checkout when the plan is paid
// for.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Checkbox, RadioGroup, TextArea, TextField } from '../../components/field.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData } from '../../data/query.data.ts';
import { slugOf } from '../../utils/slug.util.ts';
import { EntryFrame, rememberOrganisation, takeToken, type Progress } from './frame.view.tsx';
import { PILOT_OFFER, pilotLine, PLANS, planLine, pounds, type SelfServePlan } from './plans.view.ts';
import { useAttempt } from './signIn.view.tsx';
import styles from './frame.view.module.css';
import own from './signUp.view.module.css';

type Start = NonNullable<Input<'startSignup'>['body']>;

/** Every step's heading; the timeline above it says which step this is. */
const TITLE = 'Create your organisation';

/** The steps of creating an organisation; the last is the emailed link's page. */
export const SIGN_UP_STEPS = ['Email', 'Organisation', 'Plan', 'Review', 'Your account'] as const;
const at = (current: number): Progress => ({ steps: SIGN_UP_STEPS, current });

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SHORT_NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
type Term = NonNullable<Start['term']>;
const TERMS: Record<Term, string> = { monthly: 'Monthly', annual: 'Annually' };

/** Back and the step's own action, side by side. */
function Actions({ onBack, children }: { onBack?: (() => void) | undefined; children: ReactNode }) {
  return (
    <div className={own.actions}>
      {onBack !== undefined ? <Button onClick={onBack}>Back</Button> : null}
      {children}
    </div>
  );
}

/** What a person may choose on the plan step: a subscription, the pilot, or to talk to Silo about Enterprise. */
type Choice = SelfServePlan | 'pilot' | 'enterprise';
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
function linkedChoice(): Choice {
  if (typeof window === 'undefined') return 'standard';
  const asked = new URLSearchParams(window.location.search).get('plan');
  return asked === 'business' || asked === 'pilot' || asked === 'enterprise' ? asked : 'standard';
}

export function SignUp() {
  const { api } = useData();
  const [step, setStep] = useState(0);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState<Choice>('standard');
  const [term, setTerm] = useState<Term>('monthly');
  const [seats, setSeats] = useState('5');
  const [payment, setPayment] = useState<'card' | 'invoice'>('card');
  const [purchaseOrder, setPurchaseOrder] = useState('');
  const [contact, setContact] = useState({ name: '', jobTitle: '', seats: '', message: '' });
  const [needs, setNeeds] = useState<Need[]>([]);
  const [sent, setSent] = useState<{ email: string; expiresAt: string } | undefined>(undefined);
  const [enquired, setEnquired] = useState<{ email: string; reference: string } | undefined>(undefined);
  const { busy, problem, attempt, clear } = useAttempt();
  useEffect(() => setPlan(linkedChoice()), []);

  const shortName = slugEdited ? slug : slugOf(name);
  const seatCount = Number.parseInt(seats, 10);
  const enquirySeats = contact.seats.trim() === '' ? undefined : Number.parseInt(contact.seats, 10);
  const planValid = plan === 'pilot' ? true
    : plan === 'enterprise' ? contact.name.trim() !== '' && (enquirySeats === undefined || (Number.isInteger(enquirySeats) && enquirySeats >= 1))
    : Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= 499;
  const valid = [EMAIL.test(email.trim()), name.trim() !== '' && SHORT_NAME.test(shortName), planValid];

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
    if (!valid.every(Boolean)) return;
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
    if (!valid.every(Boolean) || plan === 'enterprise') return;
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

  if (enquired !== undefined) {
    return (
      <EntryFrame title="Thank you">
        <p className={styles.intro}>
          Silo will be in touch at <strong>{enquired.email}</strong> to talk about Enterprise. Your reference is <span className={own.mono}>{enquired.reference}</span>.
        </p>
        <p className={styles.intro}>Want to start sooner? A paid pilot gives five people {PILOT_OFFER.weeks} weeks with Enterprise features.</p>
        <Button variant="link" className={styles.quiet} onClick={() => {
          setEnquired(undefined);
          setPlan('pilot');
          go(2);
        }}>Choose a pilot instead</Button>
      </EntryFrame>
    );
  }

  if (sent !== undefined) {
    return (
      <EntryFrame title="Check your email" progress={at(4)}>
        <p className={styles.intro}>
          We sent a link to <strong>{sent.email}</strong>. Open it before <Time value={sent.expiresAt} exact /> to confirm the address,
          then choose your name and password to finish.
        </p>
        {plan === 'pilot' ? (
          <p className={styles.intro}>
            {payment === 'invoice'
              ? 'Your pilot starts then, and its invoice is emailed to you with 30 days to pay.'
              : 'You then pay for the pilot by card, and it starts once the payment arrives.'}
          </p>
        ) : null}
        <p className={styles.intro}>Nothing is created until the link is opened. If it does not arrive, check your spam folder, or start again.</p>
        <Button variant="link" className={styles.quiet} onClick={() => {
          setSent(undefined);
          go(0);
        }}>Start again</Button>
      </EntryFrame>
    );
  }

  if (step === 0) {
    return (
      <EntryFrame title={TITLE} progress={at(0)}
        intro="Start with your work email. Silo sends a link to confirm it, and you become the organisation's first administrator.">
        <form className={styles.form} onSubmit={next} noValidate>
          <TextField label="Your work email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          <Actions><Button type="submit" variant="primary" className={own.next} disabled={!valid[0]}>Continue</Button></Actions>
        </form>
      </EntryFrame>
    );
  }

  if (step === 1) {
    const slugProblem = shortName !== '' && !SHORT_NAME.test(shortName) ? 'Two to 63 lower-case letters, digits or hyphens, not starting with a hyphen' : undefined;
    return (
      <EntryFrame title={TITLE} progress={at(1)} intro="Name your organisation, and choose the short name your people type to sign in.">
        <form className={styles.form} onSubmit={next} noValidate>
          <TextField label="Organisation name" autoComplete="organization" required value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          <TextField label="Short name" hint="Lower-case letters, digits and hyphens. It follows the name until you change it." required
            autoCapitalize="none" spellCheck={false} value={shortName} error={slugProblem}
            onChange={(e) => {
              setSlugEdited(true);
              setSlug(e.target.value.toLowerCase());
            }} />
          {shortName !== '' && slugProblem === undefined ? (
            <p className={own.preview}>Your people sign in with <span className={own.mono}>{shortName}</span></p>
          ) : null}
          <Actions onBack={() => go(0)}>
            <Button type="submit" variant="primary" className={own.next} disabled={!valid[1]}>Continue</Button>
          </Actions>
        </form>
      </EntryFrame>
    );
  }

  if (step === 2) {
    const intro = plan === 'enterprise'
      ? 'Enterprise is agreed with Silo on an annual contract. Tell us what you need and we will be in touch.'
      : plan === 'pilot'
        ? 'Try Silo with Enterprise features before you commit. Pay by card now, or by invoice with a purchase order.'
        : 'Choose a plan and the seats you need. Prices are shown at checkout, once your account is set up.';
    return (
      <EntryFrame title={TITLE} progress={at(2)} intro={intro}>
        {problem !== undefined ? <Banner tone="danger" title="Not sent" urgent>{problem}</Banner> : null}
        <form className={styles.form} onSubmit={plan === 'enterprise' ? enquire : next} noValidate>
          <RadioGroup<Choice> name="plan" label="Plan" value={plan} onChange={(p) => {
            clear();
            setPlan(p);
          }} options={[
            ...(Object.keys(PLANS) as SelfServePlan[]).map((p) => ({ value: p, label: PLANS[p].name, hint: planLine(PLANS[p]) })),
            { value: 'pilot' as const, label: 'Pilot', hint: pilotLine() },
            { value: 'enterprise' as const, label: 'Enterprise', hint: 'Unlimited connections, SSO with SCIM, custom roles, dedicated or UK sovereign hosting · an annual contract' },
          ]} />
          {plan === 'standard' || plan === 'business' ? (
            <div className={styles.row}>
              <RadioGroup<Term> name="term" label="Billed" value={term} onChange={setTerm} options={[
                { value: 'monthly', label: TERMS.monthly },
                { value: 'annual', label: TERMS.annual },
              ]} />
              <TextField label="Seats" hint="People who will use Silo, 1 to 499" type="number" min={1} max={499} required value={seats}
                onChange={(e) => setSeats(e.target.value)} error={seats !== '' && !valid[2] ? 'A whole number from 1 to 499' : undefined} />
            </div>
          ) : null}
          {plan === 'pilot' ? (
            <>
              <RadioGroup<'card' | 'invoice'> name="payment" label="Pay" value={payment} onChange={setPayment} options={[
                { value: 'card', label: 'By card', hint: 'At checkout, once your account is set up; the pilot starts when it is paid' },
                { value: 'invoice', label: 'By invoice', hint: `Emailed to you with ${PILOT_OFFER.invoiceDays} days to pay; the pilot starts at once` },
              ]} />
              {payment === 'invoice' ? (
                <TextField label="Purchase order (optional)" hint="Shown on the invoice" maxLength={100} value={purchaseOrder}
                  onChange={(e) => setPurchaseOrder(e.target.value)} />
              ) : null}
            </>
          ) : null}
          {plan === 'enterprise' ? (
            <>
              <div className={styles.row}>
                <TextField label="Your name" autoComplete="name" required value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} />
                <TextField label="Job title (optional)" autoComplete="organization-title" value={contact.jobTitle}
                  onChange={(e) => setContact({ ...contact, jobTitle: e.target.value })} />
              </div>
              <TextField label="Roughly how many people (optional)" type="number" min={1} value={contact.seats}
                onChange={(e) => setContact({ ...contact, seats: e.target.value })} />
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
            </>
          ) : null}
          <Actions onBack={() => go(1)}>
            <Button type="submit" variant="primary" className={own.next} pending={plan === 'enterprise' && busy} disabled={!valid[2]}>
              {plan === 'enterprise' ? 'Send to Silo' : 'Continue'}
            </Button>
          </Actions>
        </form>
      </EntryFrame>
    );
  }

  const review: { label: string; value: ReactNode; step: number }[] = [
    { label: 'Work email', value: email.trim(), step: 0 },
    { label: 'Organisation', value: name.trim(), step: 1 },
    { label: 'Short name', value: <span className={own.mono}>{shortName}</span>, step: 1 },
    ...plan === 'pilot' ? [
      { label: 'Plan', value: `Pilot: ${PILOT_OFFER.weeks} weeks, ${PILOT_OFFER.seats} seats, ${pounds(PILOT_OFFER.feeMinor)} + VAT`, step: 2 },
      { label: 'Paying', value: payment === 'card' ? 'By card, at checkout' : `By invoice${purchaseOrder.trim() === '' ? '' : `, purchase order ${purchaseOrder.trim()}`}`, step: 2 },
    ] : plan === 'standard' || plan === 'business' ? [
      { label: 'Plan', value: `${PLANS[plan].name}, billed ${TERMS[term].toLowerCase()}`, step: 2 },
      { label: 'Seats', value: String(seatCount), step: 2 },
    ] : [],
  ];
  return (
    <EntryFrame title={TITLE} progress={at(3)} intro="Check the details. Silo then emails a link to confirm your address; nothing is created until you open it.">
      {problem !== undefined ? <Banner tone="danger" title="Not started" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={send} noValidate>
        <dl className={own.review}>
          {review.map((row) => (
            <div key={row.label} className={own.reviewRow}>
              <dt className={own.reviewLabel}>{row.label}</dt>
              <dd className={own.reviewValue}>{row.value}</dd>
              <dd className={own.reviewChange}>
                <Button variant="link" size="sm" onClick={() => go(row.step)} aria-label={`Change ${row.label.toLowerCase()}`}>Change</Button>
              </dd>
            </div>
          ))}
        </dl>
        <Actions onBack={() => go(2)}>
          <Button type="submit" variant="primary" className={own.next} pending={busy} disabled={!valid.every(Boolean)} autoFocus>Send the link</Button>
        </Actions>
      </form>
    </EntryFrame>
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

  if (token === undefined) return <EntryFrame title={TITLE} progress={at(4)}><p className={styles.intro} role="status">Reading the link…</p></EntryFrame>;
  if (token === null) {
    return (
      <EntryFrame title="This link is incomplete">
        <p className={styles.intro}>Open the link from the email exactly as it was sent, or <Link href="/sign-up/">start again</Link>.</p>
      </EntryFrame>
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
    <EntryFrame title={TITLE} progress={at(4)} intro="Your address is confirmed. Choose your name and a password to finish.">
      {problem !== undefined ? <Banner tone="danger" title="Not created" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={submit} noValidate>
        <div className={styles.row}>
          <TextField label="First name" autoComplete="given-name" required value={first} onChange={(e) => setFirst(e.target.value)} autoFocus />
          <TextField label="Last name" autoComplete="family-name" required value={last} onChange={(e) => setLast(e.target.value)} />
        </div>
        <TextField label="Password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)}
          hint="A long passphrase is best. Silo refuses passwords known from breaches." />
        <Button type="submit" variant="primary" className={styles.wide} pending={busy} disabled={first.trim() === '' || last.trim() === '' || password === ''}>
          Create the organisation
        </Button>
      </form>
    </EntryFrame>
  );
}

export { rememberOrganisation };
