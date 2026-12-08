'use client';

// Booking a complimentary consultation: the person's details, then a time, then the booking as the scheduling provider
// confirmed it. Times are the provider's own (through the website server, which keeps to the days the team offers),
// shown in the person's time zone. Going back keeps everything typed. Nothing is shown as booked until the server says
// the provider took it; where online booking is not open, the details can be sent as an enquiry instead.

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { bookConsultation, getSlots, type Confirmation, type ConsultationDetails, type Slot } from '../../api/consultations.api.ts';
import { sendEnquiry } from '../../api/enquiries.api.ts';
import { Icon } from '../../components/icon.component.tsx';
import { TOPICS } from '../../content/consultation.content.ts';
import { INDUSTRIES } from '../../content/industries.content.ts';
import { campaign, previousPage } from '../../utils/attribution.util.ts';
import { SITE } from '../../utils/site.util.ts';
import { track } from '../../utils/track.util.ts';
import f from '../contact/enquiryForm.view.module.css';
import b from './booking.view.module.css';

const EMPTY: ConsultationDetails = { name: '', email: '', company: '', jobTitle: '', topic: '', message: '' };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WEEKS = 4;

type Step = 'details' | 'time' | 'done' | 'closed';
type Errors = Partial<Record<keyof ConsultationDetails, string>>;

/** A date's key in the person's own time zone (the browser's). */
const keyOf = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const timeOf = (iso: string): string => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const longDate = (iso: string): string => new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

function check(d: ConsultationDetails): Errors {
  const errors: Errors = {};
  if (d.name.trim() === '') errors.name = 'Your name, please.';
  if (!EMAIL.test(d.email.trim())) errors.email = 'A work email address we can send the invitation to.';
  if (d.company.trim() === '') errors.company = 'The organisation you work for.';
  if (d.jobTitle.trim() === '') errors.jobTitle = 'Your job title.';
  if (d.topic === '') errors.topic = 'Choose what you would like to talk about.';
  if (d.message.trim() === '') errors.message = 'A few words about what you would like to discuss.';
  if (d.message.length > 2000) errors.message = 'Please keep this under 2,000 characters.';
  return errors;
}

function Progress({ step }: { step: Step }) {
  const at = step === 'details' ? 0 : 1;
  return (
    <ol className={b.progress} aria-label="Booking steps">
      {['Your organisation', 'Choose a time'].map((label, i) => (
        <li key={label} className={b.progressStep} data-state={i < at ? 'done' : i === at ? 'current' : 'next'} aria-current={i === at ? 'step' : undefined}>
          <span className={b.progressNumber}>{i < at ? <Icon name="tick" size={13} /> : i + 1}</span>{label}
        </li>
      ))}
    </ol>
  );
}

export function Booking() {
  const [step, setStep] = useState<Step>('details');
  const [details, setDetails] = useState<ConsultationDetails>(EMPTY);
  const [consent, setConsent] = useState(false);
  const [trap, setTrap] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [industry, setIndustry] = useState('');
  const [slots, setSlots] = useState<Slot[] | 'loading' | 'failed'>('loading');
  const [day, setDay] = useState<string | undefined>(undefined);
  const [start, setStart] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [confirmation, setConfirmation] = useState<Confirmation | undefined>(undefined);
  const [enquiry, setEnquiry] = useState<string | 'sending' | undefined>(undefined);
  const started = useRef(false);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const zone = useMemo(() => (typeof Intl === 'undefined' ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone), []);

  useEffect(() => {
    const from = new URLSearchParams(window.location.search).get('industry');
    const known = from !== null && (INDUSTRIES.some((i) => i.slug === from) || from === 'another') ? from : '';
    setIndustry(known);
    // After the page's own effects, the shell has recorded the page the person came from.
    const timer = setTimeout(() => track('consultation_page_viewed', { industry: known || undefined, origin: previousPage() }), 0);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    heading.current?.focus();
  }, [step]);

  const set = (field: keyof ConsultationDetails) => (event: { target: { value: string } }) => {
    if (!started.current) {
      started.current = true;
      track('consultation_form_started', { industry: industry || undefined });
    }
    setDetails({ ...details, [field]: event.target.value });
    if (errors[field] !== undefined) setErrors({ ...errors, [field]: undefined });
  };

  async function loadSlots() {
    setSlots('loading');
    const today = new Date();
    const last = new Date(today.getTime() + WEEKS * 7 * 86_400_000);
    const outcome = await getSlots(today.toISOString().slice(0, 10), last.toISOString().slice(0, 10));
    if (outcome.kind === 'slots') setSlots(outcome.slots.slots);
    else if (outcome.kind === 'not_set_up') setStep('closed');
    else setSlots('failed');
  }

  const toTime = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const found = check(details);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
      return;
    }
    track('consultation_details_completed', { industry: industry || undefined });
    setProblem(undefined);
    setStep('time');
    track('consultation_scheduling_reached', { industry: industry || undefined });
    if (slots === 'loading' || slots === 'failed' || slots.length === 0) void loadSlots();
  };

  const byDay = useMemo(() => {
    const map = new Map<string, Slot[]>();
    if (Array.isArray(slots)) for (const s of slots) {
      const key = keyOf(new Date(s.start));
      map.set(key, [...(map.get(key) ?? []), s]);
    }
    return map;
  }, [slots]);

  // The calendar: whole weeks, Monday first, from this week through the weeks offered.
  const days = useMemo(() => {
    const first = new Date();
    first.setHours(12, 0, 0, 0);
    first.setDate(first.getDate() - ((first.getDay() + 6) % 7));
    return Array.from({ length: (WEEKS + 1) * 7 }, (_, i) => {
      const d = new Date(first);
      d.setDate(first.getDate() + i);
      return d;
    });
  }, []);

  async function confirm() {
    if (start === undefined || sending) return;
    setSending(true);
    setProblem(undefined);
    const outcome = await bookConsultation({
      ...details, start, timeZone: zone, industry, originPage: previousPage(), campaign: campaign(), marketingConsent: consent, website: trap,
    });
    setSending(false);
    if (outcome.kind === 'booked') {
      setConfirmation(outcome.confirmation);
      setStep('done');
      track('consultation_booked', { industry: industry || undefined, confirmed: String(outcome.confirmation.confirmed) });
    } else if (outcome.kind === 'already_booked') {
      setErrors({ email: outcome.message });
      setStep('details');
    } else if (outcome.kind === 'slot_unavailable') {
      setStart(undefined);
      setProblem('That time has just been taken. Please choose another.');
      void loadSlots();
    } else if (outcome.kind === 'invalid') {
      const mine = Object.fromEntries(Object.entries(outcome.fields).filter(([k]) => k in EMPTY)) as Errors;
      if (Object.keys(mine).length > 0) {
        setErrors(mine);
        setStep('details');
      } else setProblem('Some of the details need another look. Please check them and try again.');
    } else if (outcome.kind === 'not_set_up') setStep('closed');
    else if (outcome.kind === 'too_many') setProblem(outcome.message);
    else setProblem(`Your consultation could not be booked just now: nothing has been booked. Please try again in a moment${SITE.contactEmail !== undefined ? `, or email us at ${SITE.contactEmail}` : ''}.`);
  }

  async function sendInstead() {
    setEnquiry('sending');
    const topic = TOPICS.find((t) => t.value === details.topic)?.label ?? details.topic;
    const outcome = await sendEnquiry({
      name: details.name, email: details.email, company: details.company, role: details.jobTitle, interest: 'other',
      message: `Complimentary consultation request\nTopic: ${topic}\n\n${details.message}`, industry, website: trap,
    });
    setEnquiry(outcome.kind === 'sent' ? outcome.reference : undefined);
    if (outcome.kind !== 'sent') setProblem('Your details could not be sent just now. Please try again in a moment.');
  }

  // ------------------------------------------------------------------ done

  if (step === 'done' && confirmation !== undefined) {
    const c = confirmation;
    return (
      <div className={b.done}>
        <span className={b.doneIcon} aria-hidden="true"><Icon name="check" size={22} /></span>
        <h2 ref={heading} tabIndex={-1} className={b.title}>{c.confirmed ? 'Your consultation is booked.' : 'Your consultation request is with us.'}</h2>
        <p className={b.text}>
          {c.confirmed
            ? 'Thank you for telling us about your organisation. We’ll review the information you’ve provided ahead of your consultation so we can make the most of our time together.'
            : 'The time is held while our team confirms it. You’ll receive an email as soon as it is confirmed.'}
        </p>
        <dl className={b.summary}>
          <div><dt>Date</dt><dd>{longDate(c.start)}</dd></div>
          <div><dt>Time</dt><dd>{timeOf(c.start)} – {timeOf(c.end)}</dd></div>
          <div><dt>Time zone</dt><dd>{zone}</dd></div>
          <div><dt>Duration</dt><dd>{c.durationMinutes} minutes, online video meeting</dd></div>
          {c.host !== null ? <div><dt>With</dt><dd>{c.host}</dd></div> : null}
          <div><dt>Calendar invitation</dt><dd>Sent by email to {c.invitationTo}</dd></div>
          <div><dt>Reference</dt><dd>{c.reference}</dd></div>
        </dl>
        <p className={b.manage}>
          Need to change it? <a href={c.rescheduleUrl} target="_blank" rel="noopener noreferrer">Reschedule</a> or{' '}
          <a href={c.cancelUrl} target="_blank" rel="noopener noreferrer">cancel</a>; the same links are in your confirmation email.
        </p>
        <p className={b.reassure}>There’s nothing else you need to prepare. We look forward to speaking with you.</p>
      </div>
    );
  }

  // ------------------------------------------------------------------ not open yet

  if (step === 'closed') {
    return (
      <div className={b.done}>
        <h2 ref={heading} tabIndex={-1} className={b.title}>Online booking is not open yet.</h2>
        {typeof enquiry === 'string' && enquiry !== 'sending' ? (
          <p className={b.text}>Thank you. We have your details and will email you to arrange a time. Your reference is <strong>{enquiry}</strong>.</p>
        ) : (
          <>
            <p className={b.text}>We can still arrange your consultation by email: send us the details you’ve entered, and we’ll reply with times.</p>
            {problem !== undefined ? <p className={f.problem} role="status">{problem}</p> : null}
            <button type="button" className={f.submit} onClick={() => void sendInstead()} disabled={enquiry === 'sending'}>{enquiry === 'sending' ? 'Sending…' : 'Send my details instead'}</button>
            <button type="button" className={b.back} onClick={() => setStep('details')}>Back to your details</button>
          </>
        )}
      </div>
    );
  }

  // ------------------------------------------------------------------ choose a time

  if (step === 'time') {
    const chosen = start === undefined ? undefined : (Array.isArray(slots) ? slots.find((s) => s.start === start) : undefined);
    const today = keyOf(new Date());
    return (
      <div className={b.card}>
        <Progress step={step} />
        <h2 ref={heading} tabIndex={-1} className={b.title}>Schedule your consultation</h2>
        <ul className={b.facts}>
          <li><Icon name="clock" size={15} />30 minutes</li>
          <li><Icon name="video" size={15} />Online video meeting</li>
          <li><Icon name="pin" size={15} />Times in {zone.replaceAll('_', ' ')}</li>
        </ul>

        {slots === 'loading' ? <p className={b.loading} role="status">Finding available times…</p> : null}
        {slots === 'failed' ? (
          <div className={b.loading} role="status">
            <p>Available times could not be read just now.</p>
            <button type="button" className={b.back} onClick={() => void loadSlots()}>Try again</button>
          </div>
        ) : null}
        {Array.isArray(slots) ? (
          slots.length === 0 ? <p className={b.loading}>There are no times left in the next {WEEKS} weeks. Please check back soon.</p> : (
            <>
              <div className={b.calendar} role="group" aria-label="Choose a day">
                {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => <span key={w} className={b.weekday} aria-hidden="true">{w}</span>)}
                {days.map((d) => {
                  const key = keyOf(d);
                  const open = byDay.has(key) && key >= today;
                  const label = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
                  return (
                    <button key={key} type="button" className={b.day} disabled={!open} data-selected={day === key ? '' : undefined}
                      aria-pressed={day === key} aria-label={open ? `${label}, available` : `${label}, not available`}
                      onClick={() => { setDay(key); setStart(undefined); }}>
                      <span>{d.getDate()}</span>
                      {d.getDate() === 1 || key === keyOf(days[0]!) ? <small>{d.toLocaleDateString('en-GB', { month: 'short' })}</small> : null}
                    </button>
                  );
                })}
              </div>
              {day !== undefined ? (
                <div className={b.times} role="group" aria-label={`Times on ${new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}`}>
                  {(byDay.get(day) ?? []).map((s) => (
                    <button key={s.start} type="button" className={b.time} aria-pressed={start === s.start} data-selected={start === s.start ? '' : undefined}
                      onClick={() => setStart(s.start)}>{timeOf(s.start)}</button>
                  ))}
                </div>
              ) : <p className={b.hint}>Choose a day to see its times.</p>}
            </>
          )
        ) : null}

        <div className={b.selected} aria-live="polite">
          {chosen !== undefined ? <><strong>{longDate(chosen.start)}</strong><span>{timeOf(chosen.start)} – {timeOf(chosen.end)}</span></> : <span>No time chosen yet.</span>}
        </div>
        {problem !== undefined ? <p className={f.problem} role="status">{problem}</p> : null}
        <div className={b.actions}>
          <button type="button" className={b.back} onClick={() => setStep('details')}><Icon name="arrow" size={14} className={b.backArrow} />Back to your details</button>
          <button type="button" className={f.submit} disabled={chosen === undefined || sending} onClick={() => void confirm()}>{sending ? 'Booking…' : 'Confirm booking'}</button>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------------ your organisation

  const field = (name: keyof ConsultationDetails, label: string, props: { type?: string; autoComplete?: string } = {}) => {
    const error = errors[name];
    const id = `consultation-${name}`;
    return (
      <div className={f.field}>
        <label htmlFor={id} className={f.label}>{label}</label>
        <input id={id} name={name} type={props.type ?? 'text'} autoComplete={props.autoComplete} required maxLength={name === 'email' ? 320 : 200}
          value={details[name]} onChange={set(name)} className={f.input} aria-invalid={error !== undefined} aria-describedby={error !== undefined ? `${id}-error` : undefined} />
        {error !== undefined ? <p id={`${id}-error`} className={f.error}>{error}</p> : null}
      </div>
    );
  };

  return (
    <form className={b.card} onSubmit={toTime} noValidate>
      <Progress step={step} />
      <h2 ref={heading} tabIndex={-1} className={b.title}>Tell us about your organisation</h2>
      <div className={f.row}>
        {field('name', 'Full name', { autoComplete: 'name' })}
        {field('email', 'Work email', { type: 'email', autoComplete: 'email' })}
      </div>
      <div className={f.row}>
        {field('company', 'Organisation', { autoComplete: 'organization' })}
        {field('jobTitle', 'Job title', { autoComplete: 'organization-title' })}
      </div>
      <div className={f.field}>
        <label htmlFor="consultation-topic" className={f.label}>Consultation topic</label>
        <select id="consultation-topic" name="topic" required value={details.topic} onChange={set('topic')} className={[f.input, f.select].join(' ')}
          aria-invalid={errors.topic !== undefined} aria-describedby={errors.topic !== undefined ? 'consultation-topic-error' : undefined}>
          <option value="">Choose a topic</option>
          {TOPICS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        {errors.topic !== undefined ? <p id="consultation-topic-error" className={f.error}>{errors.topic}</p> : null}
      </div>
      <div className={f.field}>
        <label htmlFor="consultation-message" className={f.label}>What would you like to discuss?</label>
        <textarea id="consultation-message" name="message" rows={5} maxLength={2000} required value={details.message} onChange={set('message')} className={f.input}
          placeholder="Tell us a little about your current situation, the challenges you’re experiencing or what you’d like to achieve."
          aria-invalid={errors.message !== undefined} aria-describedby={`consultation-message-help${errors.message !== undefined ? ' consultation-message-error' : ''}`} />
        <p id="consultation-message-help" className={b.help}>This helps us prepare for your consultation and make the most of our time together. Please do not include confidential or sensitive business information.</p>
        {errors.message !== undefined ? <p id="consultation-message-error" className={f.error}>{errors.message}</p> : null}
      </div>
      <label className={b.consent}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>Send me occasional updates from Silo. Optional: you can book without it, and unsubscribe at any time.</span>
      </label>
      <div className={f.trap} aria-hidden="true">
        <label htmlFor="consultation-website">Website</label>
        <input id="consultation-website" name="website" tabIndex={-1} autoComplete="off" value={trap} onChange={(e) => setTrap(e.target.value)} />
      </div>
      <div className={b.actions}>
        <p className={f.privacy}>We use what you send only to arrange and prepare for your consultation. See our <Link href="/privacy">privacy notice</Link>.</p>
        <button type="submit" className={f.submit}>Choose a time <Icon name="arrow" size={15} /></button>
      </div>
    </form>
  );
}
