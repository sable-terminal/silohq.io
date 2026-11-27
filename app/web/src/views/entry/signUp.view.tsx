'use client';

// Creating an organisation (self-serve sign-up, decision 2026-11-14), a step at a time: the
// founder's work email, then the organisation's name and the short name its people sign in with,
// then the plan, then everything once more to check before Silo sends a link to confirm the
// address. Each step is a form of its own, so Enter moves on; Back keeps what was entered; the
// review changes any step in one click. Nothing is created until the link is opened, and no
// password is asked for until then. Completing it (the link's page, the last step) sets the
// founder's name and password and signs them in, then goes to the checkout when the plan is paid
// for.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import type { Input } from '../../api/client.api.ts';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import { RadioGroup, TextField } from '../../components/field.component.tsx';
import { Time } from '../../components/time.component.tsx';
import { useData } from '../../data/query.data.ts';
import { slugOf } from '../../utils/slug.util.ts';
import { EntryFrame, rememberOrganisation, takeToken, type Progress } from './frame.view.tsx';
import { PLANS, planFeatures, type SelfServePlan } from './plans.view.ts';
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
const TERMS: Record<Start['term'], string> = { monthly: 'Monthly', annual: 'Annually' };

/** Back and the step's own action, side by side. */
function Actions({ onBack, children }: { onBack?: (() => void) | undefined; children: ReactNode }) {
  return (
    <div className={own.actions}>
      {onBack !== undefined ? <Button size="lg" onClick={onBack}>Back</Button> : null}
      {children}
    </div>
  );
}

function PlanChoice({ value, onChange }: { value: SelfServePlan; onChange: (plan: SelfServePlan) => void }) {
  const id = useId();
  return (
    <fieldset className={own.plans}>
      <legend className={own.legend}>Plan</legend>
      {(Object.keys(PLANS) as SelfServePlan[]).map((plan) => {
        const offer = PLANS[plan];
        return (
          <label key={plan} className={own.plan}>
            <span className={own.planHead}>
              <span id={`${id}-${plan}`} className={own.planName}>{offer.name}</span>
              <input type="radio" name="plan" value={plan} checked={value === plan} onChange={() => onChange(plan)} className={own.radio}
                aria-labelledby={`${id}-${plan}`} aria-describedby={`${id}-${plan}-gives`} />
            </span>
            <span id={`${id}-${plan}-gives`} className={own.planBody}>
              <span className={own.planSummary}>{offer.summary}</span>
              {planFeatures(offer).map((line) => (
                <span key={line} className={own.feature}><Icon name="check" size={16} className={own.tick} />{line}</span>
              ))}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

export function SignUp() {
  const { api } = useData();
  const [step, setStep] = useState(0);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [plan, setPlan] = useState<SelfServePlan>('standard');
  const [term, setTerm] = useState<Start['term']>('monthly');
  const [seats, setSeats] = useState('5');
  const [sent, setSent] = useState<{ email: string; expiresAt: string } | undefined>(undefined);
  const { busy, problem, attempt, clear } = useAttempt();

  const shortName = slugEdited ? slug : slugOf(name);
  const seatCount = Number.parseInt(seats, 10);
  const valid = [
    EMAIL.test(email.trim()),
    name.trim() !== '' && SHORT_NAME.test(shortName),
    Number.isInteger(seatCount) && seatCount >= 1 && seatCount <= 499,
  ];

  const go = (to: number) => {
    clear();
    setStep(to);
  };
  const next = (event: FormEvent) => {
    event.preventDefault();
    if (valid[step] === true) go(step + 1);
  };
  const send = (event: FormEvent) => {
    event.preventDefault();
    if (!valid.every(Boolean)) return;
    attempt(async () => {
      const started = await api.call('startSignup', {
        body: { email: email.trim(), organisationName: name.trim(), organisationSlug: shortName, plan, term, seats: seatCount },
      });
      setSent({ email: email.trim(), expiresAt: started.expiresAt });
    });
  };

  if (sent !== undefined) {
    return (
      <EntryFrame title="Check your email" progress={at(4)}>
        <p className={styles.intro}>
          We sent a link to <strong>{sent.email}</strong>. Open it before <Time value={sent.expiresAt} exact /> to confirm the address,
          then choose your name and password to finish.
        </p>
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
          <Actions><Button type="submit" variant="primary" size="lg" className={own.next} disabled={!valid[0]}>Continue</Button></Actions>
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
            <Button type="submit" variant="primary" size="lg" className={own.next} disabled={!valid[1]}>Continue</Button>
          </Actions>
        </form>
      </EntryFrame>
    );
  }

  if (step === 2) {
    return (
      <EntryFrame title={TITLE} progress={at(2)}
        intro="Choose a plan. Asking a new question spends a token; running it again costs nothing. You see the price and pay at checkout, once your account is set up.">
        <form className={styles.form} onSubmit={next} noValidate>
          <PlanChoice value={plan} onChange={setPlan} />
          <div className={styles.row}>
            <RadioGroup<Start['term']> name="term" label="Billed" value={term} onChange={setTerm} options={[
              { value: 'monthly', label: TERMS.monthly },
              { value: 'annual', label: TERMS.annual },
            ]} />
            <TextField label="Seats" hint="People who will use Silo, 1 to 499" type="number" min={1} max={499} required value={seats}
              onChange={(e) => setSeats(e.target.value)} error={seats !== '' && !valid[2] ? 'A whole number from 1 to 499' : undefined} />
          </div>
          <Actions onBack={() => go(1)}>
            <Button type="submit" variant="primary" size="lg" className={own.next} disabled={!valid[2]}>Continue</Button>
          </Actions>
        </form>
      </EntryFrame>
    );
  }

  const review: { label: string; value: ReactNode; step: number }[] = [
    { label: 'Work email', value: email.trim(), step: 0 },
    { label: 'Organisation', value: name.trim(), step: 1 },
    { label: 'Short name', value: <span className={own.mono}>{shortName}</span>, step: 1 },
    { label: 'Plan', value: `${PLANS[plan].name}, billed ${TERMS[term].toLowerCase()}`, step: 2 },
    { label: 'Seats', value: String(seatCount), step: 2 },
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
          <Button type="submit" variant="primary" size="lg" className={own.next} pending={busy} disabled={!valid.every(Boolean)} autoFocus>Send the link</Button>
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
        <Button type="submit" variant="primary" size="lg" className={styles.wide} pending={busy} disabled={first.trim() === '' || last.trim() === '' || password === ''}>
          Create the organisation
        </Button>
      </form>
    </EntryFrame>
  );
}

export { rememberOrganisation };
