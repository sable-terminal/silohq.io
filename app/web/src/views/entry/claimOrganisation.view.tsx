'use client';

// A contract organisation's first administrator (ENG-747, D-49): Silo staff made the organisation and sent this link.
// Opening it, the administrator sees the organisation it sets up, names it as they want it, gives their name, work email
// and a password, and arrives in their Silo as its first super admin. The link works once, for 14 days.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { useData } from '../../data/query.data.ts';
import { formatDate } from '../../utils/format.util.ts';
import { EntryFrame, rememberOrganisation, takeToken } from './frame.view.tsx';
import { useAttempt } from './signIn.view.tsx';
import styles from './frame.view.module.css';

type Claim = { organisationName: string; organisationSlug: string; expiresAt: string };

export function ClaimOrganisation() {
  const { api, cache, status } = useData();
  const router = useRouter();
  const [token, setToken] = useState<string | undefined | null>(undefined);
  const [claim, setClaim] = useState<Claim | 'invalid' | undefined>(undefined);
  const [name, setName] = useState('');
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [title, setTitle] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const { busy, problem, attempt } = useAttempt();

  useEffect(() => { setToken(takeToken() ?? null); }, []);
  useEffect(() => {
    if (token === undefined || token === null) return;
    void api.call('readOrganisationClaim', { body: { token } }).then((c) => {
      setClaim(c);
      setName(c.organisationName);
    }, () => setClaim('invalid'));
  }, [api, token]);

  if (token === undefined || (token !== null && claim === undefined)) {
    return <EntryFrame title="Set up your organisation"><p role="status">Reading your link…</p></EntryFrame>;
  }
  if (token === null || claim === 'invalid' || claim === undefined) {
    return (
      <EntryFrame title="This link cannot be used" foot={<Link href="/sign-in/">Sign in instead</Link>}>
        <p>It may have expired, been used already, or been replaced by a newer one. Ask your contact at Silo to send a new link.</p>
      </EntryFrame>
    );
  }

  const ready = name.trim() !== '' && first.trim() !== '' && last.trim() !== '' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && password !== '';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    attempt(async () => {
      await api.call('completeOrganisationClaim', { body: {
        token, organisationName: name.trim(), firstName: first.trim(), lastName: last.trim(), email: email.trim(), password,
        ...(title.trim() === '' ? {} : { jobTitle: title.trim() }),
      } });
      setPassword('');
      rememberOrganisation(claim.organisationSlug);
      cache.clear();
      status.live();
      router.replace('/' as never);
    });
  };

  return (
    <EntryFrame title="Set up your organisation" intro={`You are setting up ${claim.organisationName} on Silo, as its first administrator. This link works once, until ${formatDate(claim.expiresAt)}.`}
      foot={<span>Your people sign in with {claim.organisationSlug}.</span>}>
      {problem !== undefined ? <Banner tone="danger" title="Not set up" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={submit} noValidate>
        <TextField label="Organisation name" required value={name} maxLength={200} onChange={(e) => setName(e.target.value)} hint="As your people will see it. You can change it later in Settings." />
        <div className={styles.row}>
          <TextField label="First name" autoComplete="given-name" required value={first} onChange={(e) => setFirst(e.target.value)} />
          <TextField label="Last name" autoComplete="family-name" required value={last} onChange={(e) => setLast(e.target.value)} />
        </div>
        <TextField label="Job title (optional)" autoComplete="organization-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <TextField label="Your work email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <TextField label="Password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)}
          hint="A long passphrase is best. Silo refuses passwords known from breaches. You can add single sign-on and two-step sign-in in Settings." />
        <Button type="submit" variant="primary" className={styles.wide} pending={busy} disabled={!ready}>Set up and sign in</Button>
      </form>
    </EntryFrame>
  );
}
