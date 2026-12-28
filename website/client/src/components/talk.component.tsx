'use client';

// "Let's talk" (ENG-704): the contact form at the foot of every page. First name, last name, organisation, work email and
// what they would like to achieve, sent to the website server as an enquiry (api/enquiries.api.ts), which keeps it and
// emails the team. It always says what happened: thanked with a reference, a field to fix, too many, or not sent.
// ENG-803 (Tommy, 28 December 2026): it offers a free workflow session, where someone decides whether to get in touch.

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { sendEnquiry } from '../api/enquiries.api.ts';
import { SITE } from '../utils/site.util.ts';
import styles from './talk.component.module.css';

type Field = 'first' | 'last' | 'organisation' | 'email' | 'aim';
const EMPTY: Record<Field, string> = { first: '', last: '', organisation: '', email: '', aim: '' };

export function Talk() {
  const [values, setValues] = useState(EMPTY);
  const [trap, setTrap] = useState('');
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [state, setState] = useState<{ kind: 'idle' | 'sending' } | { kind: 'sent'; reference: string } | { kind: 'failed'; message: string }>({ kind: 'idle' });

  const set = (field: Field) => (e: { target: { value: string } }) => setValues((v) => ({ ...v, [field]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const missing: Partial<Record<Field, string>> = {};
    if (values.first.trim() === '') missing.first = 'Your first name, please.';
    if (values.last.trim() === '') missing.last = 'Your last name, please.';
    if (values.organisation.trim() === '') missing.organisation = 'The organisation you work for.';
    if (!/^\S+@\S+\.\S+$/.test(values.email.trim())) missing.email = 'A work email address we can reply to.';
    setErrors(missing);
    if (Object.keys(missing).length > 0) return;
    setState({ kind: 'sending' });
    const outcome = await sendEnquiry({
      name: `${values.first.trim()} ${values.last.trim()}`, email: values.email.trim(), company: values.organisation.trim(), role: '',
      interest: 'other', message: values.aim.trim(), industry: '', website: trap,
    });
    if (outcome.kind === 'sent') {
      setState({ kind: 'sent', reference: outcome.reference });
      setValues(EMPTY);
    } else if (outcome.kind === 'invalid') {
      const named: Partial<Record<Field, string>> = {};
      const from: [Field, string | undefined][] = [['first', outcome.fields.name], ['organisation', outcome.fields.company], ['email', outcome.fields.email], ['aim', outcome.fields.message]];
      for (const [field, message] of from) if (message !== undefined) named[field] = message;
      setErrors(named);
      setState({ kind: 'idle' });
    } else if (outcome.kind === 'too_many') {
      setState({ kind: 'failed', message: outcome.message });
    } else {
      setState({ kind: 'failed', message: `It could not be sent just now. Please try again, or write to ${SITE.contactEmail ?? 'us'}.` });
    }
  };

  const input = (field: Field, label: string, type = 'text', autoComplete?: string) => (
    <div className={styles.field}>
      <label htmlFor={`talk-${field}`} className={styles.label}>{label}</label>
      <input id={`talk-${field}`} type={type} value={values[field]} onChange={set(field)} autoComplete={autoComplete} className={styles.input}
        aria-invalid={errors[field] !== undefined} aria-describedby={errors[field] !== undefined ? `talk-${field}-error` : undefined} />
      {errors[field] !== undefined ? <p id={`talk-${field}-error`} className={styles.error}>{errors[field]}</p> : null}
    </div>
  );

  return (
    <section id="talk" className={['bold', styles.talk].join(' ')} aria-labelledby="talk-title">
      <div className={styles.inner}>
        <div className={styles.intro}>
          <p className={styles.eyebrow}>Contact</p>
          <h2 id="talk-title" className={styles.title}>Bring us one costly workflow.</h2>
          <p className={styles.lead}>Tell us about a job that takes too long, a problem you find out about too late, or a process your team still stitches together by hand. In a free 30-minute session, we&apos;ll walk through how it works today, show you how Silo could handle it, and agree what you&apos;d need to measure to know whether a pilot is worth paying for.</p>
        </div>
        {state.kind === 'sent' ? (
          <div className={styles.sent} role="status">
            <p className={styles.sentTitle}>Thank you. We&apos;ll be in touch shortly.</p>
            <p className={styles.sentBody}>Your reference is <span className={styles.mono}>{state.reference}</span>.</p>
          </div>
        ) : (
          <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate>
            <div className={styles.row}>
              {input('first', 'First name', 'text', 'given-name')}
              {input('last', 'Last name', 'text', 'family-name')}
            </div>
            {input('organisation', 'Organisation name', 'text', 'organization')}
            {input('email', 'Work email address', 'email', 'email')}
            <div className={styles.field}>
              <label htmlFor="talk-aim" className={styles.label}>What would you like to achieve with Silo?</label>
              <textarea id="talk-aim" rows={4} value={values.aim} onChange={set('aim')} className={[styles.input, styles.textarea].join(' ')}
                aria-invalid={errors.aim !== undefined} />
              {errors.aim !== undefined ? <p className={styles.error}>{errors.aim}</p> : null}
            </div>
            {/* Left empty by people; filled by robots. */}
            <input type="text" name="website" value={trap} onChange={(e) => setTrap(e.target.value)} tabIndex={-1} autoComplete="off" className={styles.trap} aria-hidden="true" />
            {state.kind === 'failed' ? <p className={styles.failed} role="alert">{state.message}</p> : null}
            <div className={styles.actions}>
              <button type="submit" className={styles.submit} disabled={state.kind === 'sending'}>
                {state.kind === 'sending' ? 'Sending…' : 'Request a free workflow session'}<span aria-hidden="true"> →</span>
              </button>
              <p className={styles.note}>We use what you send only to reply to you. <Link href="/privacy">Privacy</Link>.</p>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
