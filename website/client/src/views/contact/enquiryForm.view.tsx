'use client';

// The enquiry form. What the person typed is never lost: on any failure it stays in the form, with what went wrong
// said beside the field or above the button, and a way to reach us another way. On success, a reference to quote.

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { sendEnquiry, type Enquiry, type EnquiryOutcome, type Interest } from '../../api/enquiries.api.ts';
import { INDUSTRIES } from '../../content/industries.content.ts';
import { SITE } from '../../utils/site.util.ts';
import f from './enquiryForm.view.module.css';

const EMPTY: Enquiry = { name: '', email: '', company: '', role: '', interest: 'demonstration', message: '', industry: '', website: '' };

/** The industries a person may choose, and one for any other; kept with the enquiry so enquiries can be counted by it. */
const INDUSTRY_CHOICES: readonly { value: string; label: string }[] = [
  ...INDUSTRIES.map((i) => ({ value: i.slug, label: i.name })),
  { value: 'another', label: 'Another industry' },
];

const INTERESTS: readonly { value: Interest; label: string }[] = [
  { value: 'demonstration', label: 'A demonstration' },
  { value: 'pilot', label: 'A founding customer pilot' },
  { value: 'other', label: 'Something else' },
];

export function EnquiryForm() {
  const [values, setValues] = useState<Enquiry>(EMPTY);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<EnquiryOutcome | undefined>(undefined);
  const status = useRef<HTMLDivElement | null>(null);

  // Started from an industry's page (/contact?industry=…): that industry is chosen for them, and they may change it.
  useEffect(() => {
    const from = new URLSearchParams(window.location.search).get('industry');
    if (from !== null && INDUSTRY_CHOICES.some((c) => c.value === from)) setValues((v) => ({ ...v, industry: from }));
  }, []);

  const set = (field: keyof Enquiry) => (event: { target: { value: string } }) => setValues({ ...values, [field]: event.target.value });
  const fieldError = (field: keyof Enquiry) => (outcome?.kind === 'invalid' ? outcome.fields[field] : undefined);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    const result = await sendEnquiry(values);
    setSending(false);
    setOutcome(result);
    if (result.kind === 'sent') setValues({ ...EMPTY, industry: values.industry });
    requestAnimationFrame(() => status.current?.focus());
  };

  if (outcome?.kind === 'sent') {
    return (
      <div className={f.done} ref={status} tabIndex={-1} role="status">
        <p className={f.doneTitle}>Thank you. Your enquiry has reached us.</p>
        <p>We will reply by email to arrange a conversation. If you write to us about it, your reference is <strong className={f.reference}>{outcome.reference}</strong>.</p>
        <button type="button" className={f.again} onClick={() => setOutcome(undefined)}>Send another enquiry</button>
      </div>
    );
  }

  const field = (name: keyof Enquiry, label: string, props: { type?: string; autoComplete?: string; required?: boolean } = {}) => {
    const error = fieldError(name);
    const id = `enquiry-${name}`;
    return (
      <div className={f.field}>
        <label htmlFor={id} className={f.label}>{label}{props.required === false ? <span className={f.optional}> (optional)</span> : null}</label>
        <input id={id} name={name} type={props.type ?? 'text'} autoComplete={props.autoComplete} required={props.required ?? true}
          maxLength={name === 'email' ? 320 : 200} value={values[name]} onChange={set(name)} className={f.input}
          aria-invalid={error !== undefined} aria-describedby={error !== undefined ? `${id}-error` : undefined} />
        {error !== undefined ? <p id={`${id}-error`} className={f.error}>{error}</p> : null}
      </div>
    );
  };

  return (
    <form className={f.form} onSubmit={submit}>
      <div className={f.row}>
        {field('name', 'Your name', { autoComplete: 'name' })}
        {field('email', 'Work email', { type: 'email', autoComplete: 'email' })}
      </div>
      <div className={f.row}>
        {field('company', 'Organisation', { autoComplete: 'organization' })}
        {field('role', 'Role', { autoComplete: 'organization-title', required: false })}
      </div>

      <div className={f.field}>
        <label htmlFor="enquiry-industry" className={f.label}>Industry<span className={f.optional}> (optional)</span></label>
        <select id="enquiry-industry" name="industry" value={values.industry} onChange={set('industry')} className={[f.input, f.select].join(' ')}
          aria-invalid={fieldError('industry') !== undefined}>
          <option value="">Choose an industry</option>
          {INDUSTRY_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        {fieldError('industry') !== undefined ? <p className={f.error}>{fieldError('industry')}</p> : null}
      </div>

      <fieldset className={f.fieldset}>
        <legend className={f.label}>What would you like to talk about?</legend>
        <div className={f.choices}>
          {INTERESTS.map((i) => (
            <label key={i.value} className={f.choice}>
              <input type="radio" name="interest" value={i.value} checked={values.interest === i.value} onChange={set('interest')} />
              <span>{i.label}</span>
            </label>
          ))}
        </div>
        {fieldError('interest') !== undefined ? <p className={f.error}>{fieldError('interest')}</p> : null}
      </fieldset>

      <div className={f.field}>
        <label htmlFor="enquiry-message" className={f.label}>What operational challenge would you like to explore with Silo?<span className={f.optional}> (optional)</span></label>
        <textarea id="enquiry-message" name="message" rows={5} maxLength={4000} value={values.message} onChange={set('message')} className={f.input}
          aria-invalid={fieldError('message') !== undefined} />
        {fieldError('message') !== undefined ? <p className={f.error}>{fieldError('message')}</p> : null}
      </div>

      {/* Left empty by people; hidden from them and from screen readers. */}
      <div className={f.trap} aria-hidden="true">
        <label htmlFor="enquiry-website">Website</label>
        <input id="enquiry-website" name="website" tabIndex={-1} autoComplete="off" value={values.website} onChange={set('website')} />
      </div>

      <div ref={status} tabIndex={-1} aria-live="polite" className={f.status}>
        {outcome?.kind === 'invalid' ? <p className={f.problem}>Please check the fields marked above.</p> : null}
        {outcome?.kind === 'too_many' ? <p className={f.problem}>{outcome.message}</p> : null}
        {outcome?.kind === 'failed' ? <p className={f.problem}>Your enquiry was not sent: something went wrong on our side or with the connection. What you wrote is still here, so please try again in a moment{SITE.contactEmail !== undefined ? <>, or email us at <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a></> : null}.</p> : null}
      </div>

      <div className={f.submitRow}>
        <button type="submit" className={f.submit} disabled={sending}>{sending ? 'Sending…' : 'Send enquiry'}</button>
        <p className={f.privacy}>We use what you send only to reply to you. See our <Link href="/privacy">privacy notice</Link>.</p>
      </div>
    </form>
  );
}
