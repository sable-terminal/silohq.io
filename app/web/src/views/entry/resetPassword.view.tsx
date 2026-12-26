'use client';

// Resetting a password (spec 55.3), in the sign-in's cards (ENG-761). Without a token, the person gives their address (the
// one sign-in carried over, where they came from there) and Silo emails a link, answering the same whether or not the
// address has an account (so the page never says who does). A person's password is theirs across every organisation they
// belong to, so no organisation is asked. With the link's token, they choose a new password; the link works once.

import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import { useData } from '../../data/query.data.ts';
import { CardActions, EntryFrame, takeToken } from './frame.view.tsx';
import { useAttempt } from './signIn.view.tsx';
import styles from './frame.view.module.css';

export function ResetPassword() {
  const { api } = useData();
  const [token, setToken] = useState<string | undefined | null>(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [outcome, setOutcome] = useState<'sent' | 'reset' | undefined>(undefined);
  const { busy, problem, attempt } = useAttempt();

  useEffect(() => {
    setEmail(new URLSearchParams(window.location.search).get('email') ?? '');
    setToken(takeToken() ?? null);
  }, []);

  if (token === undefined) return <EntryFrame title="Reset your password"><p role="status">Reading the link…</p></EntryFrame>;

  if (outcome === 'sent') {
    return (
      <EntryFrame title="Check your email" foot={null}>
        <p>If <strong>{email.trim()}</strong> has a Silo account, a link to reset its password is on its way. It works once, for a limited time.</p>
        <CardActions><Link href="/sign-in/">Back to sign in</Link></CardActions>
      </EntryFrame>
    );
  }
  if (outcome === 'reset') {
    return (
      <EntryFrame title="Your password is changed" foot={null}>
        <p>Sign in with your new password. Sessions signed in with the old one have ended.</p>
        <CardActions><Link href="/sign-in/">Sign in</Link></CardActions>
      </EntryFrame>
    );
  }

  if (token === null) {
    const request = (event: FormEvent) => {
      event.preventDefault();
      attempt(async () => {
        await api.call('requestPasswordReset', { body: { email: email.trim() } });
        setOutcome('sent');
      });
    };
    return (
      <EntryFrame title="Reset your password" intro="Silo emails you a link to choose a new one." foot={null}>
        {problem !== undefined ? <Banner tone="danger" title="Not sent" urgent>{problem}</Banner> : null}
        <form className={styles.form} onSubmit={request} noValidate>
          <TextField label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          <div className={styles.links}><Link href="/sign-in/">Back to sign in</Link></div>
          <CardActions>
            <Button type="submit" variant="primary" pending={busy} disabled={email.trim() === ''}>Email me a link</Button>
          </CardActions>
        </form>
      </EntryFrame>
    );
  }

  const mismatch = again !== '' && again !== password;
  const reset = (event: FormEvent) => {
    event.preventDefault();
    if (mismatch || password === '') return;
    attempt(async () => {
      await api.call('resetPassword', { body: { token, newPassword: password } });
      setPassword('');
      setAgain('');
      setOutcome('reset');
    });
  };
  return (
    <EntryFrame title="Choose a new password" intro="It is your password for every organisation you belong to in Silo." foot={null}>
      {problem !== undefined ? <Banner tone="danger" title="Not changed" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={reset} noValidate>
        <TextField label="New password" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} autoFocus
          hint="A long passphrase is best. Silo refuses passwords known from breaches." />
        <TextField label="The same again" type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)}
          error={mismatch ? 'The two do not match' : undefined} />
        <CardActions>
          <Button type="submit" variant="primary" pending={busy} disabled={password === '' || again === '' || mismatch}>Change my password</Button>
        </CardActions>
      </form>
    </EntryFrame>
  );
}
