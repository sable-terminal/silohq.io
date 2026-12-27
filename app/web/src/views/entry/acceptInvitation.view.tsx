'use client';

// Accepting an invitation (spec 55.6): the link's token names the invitation; the person gives
// their name and a password, joins, and is signed in. The link works once.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Banner } from '../../components/banner.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { TextField } from '../../components/field.component.tsx';
import type { Output } from '../../api/client.api.ts';
import { useData } from '../../data/query.data.ts';
import { EntryFrame, rememberOrganisation, takeToken } from './frame.view.tsx';
import { useAttempt } from './signIn.view.tsx';
import styles from './frame.view.module.css';

export function AcceptInvitation() {
  const { api, cache, status } = useData();
  const router = useRouter();
  const [organisation, setOrganisation] = useState('');
  const [token, setToken] = useState<string | undefined | null>(undefined);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [password, setPassword] = useState('');
  const { busy, problem, attempt } = useAttempt();
  // ENG-781: what the invitation is (the organisation by name, who invited them, the role and team), read with its token.
  const [about, setAbout] = useState<Output<'readInvitation'> | null | undefined>(undefined);

  useEffect(() => {
    setOrganisation(new URLSearchParams(window.location.search).get('organisation') ?? '');
    setToken(takeToken() ?? null);
  }, []);

  useEffect(() => {
    if (token === undefined || token === null || organisation === '') return;
    let live = true;
    api.call('readInvitation', { body: { organisationSlug: organisation, token } })
      .then((read) => live && setAbout(read), () => live && setAbout(null));
    return () => {
      live = false;
    };
  }, [api, token, organisation]);

  if (token === undefined || (token !== null && organisation !== '' && about === undefined)) {
    return <EntryFrame title="Join your organisation"><p role="status">Reading the invitation…</p></EntryFrame>;
  }
  if (about === null) {
    return (
      <EntryFrame title="This invitation is no longer valid">
        <p>It may have been used already, withdrawn, or replaced by a newer one, or it is more than seven days old. Ask whoever invited you to send another.</p>
        <Link href="/sign-in/">Sign in instead</Link>
      </EntryFrame>
    );
  }
  if (token === null || organisation === '') {
    return (
      <EntryFrame title="This invitation link is incomplete">
        <p>Open the link from your invitation email exactly as it was sent. If it has expired, ask whoever invited you to send another.</p>
        <Link href="/sign-in/">Sign in instead</Link>
      </EntryFrame>
    );
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    attempt(async () => {
      await api.call('acceptInvitation', { body: { organisationSlug: organisation, token, password,
        ...(about?.existingAccount === true ? {} : { firstName: first.trim(), lastName: last.trim() }) } });
      setPassword('');
      rememberOrganisation(organisation);
      cache.clear();
      status.live();
      router.replace('/' as never);
    });
  };

  const existing = about?.existingAccount === true;
  const name = about?.organisationName ?? organisation;
  const role = about === undefined ? '' : about.team === null ? `${about.role} of the whole organisation`
    : about.role === 'Member' ? `a Member, in ${about.team}` : `${about.role} in ${about.team}, and a Member everywhere else`;
  return (
    <EntryFrame title={`Join ${name} on Silo`}
      intro={<>{about?.invitedBy != null ? <>{about.invitedBy} invited you</> : <>You were invited</>} to join <strong>{name}</strong>{role !== '' ? <> as {role}</> : null}.
        {' '}{existing ? <>You already have a Silo account as {about?.email}: enter its password to join.</> : <>Give your name and choose a password to join{about !== undefined ? <> as {about.email}</> : null}.</>}</>}>
      {problem !== undefined ? <Banner tone="danger" title="Not joined" urgent>{problem}</Banner> : null}
      <form className={styles.form} onSubmit={submit} noValidate>
        {existing ? null : (
          <div className={styles.row}>
            <TextField label="First name" autoComplete="given-name" required value={first} onChange={(e) => setFirst(e.target.value)} autoFocus />
            <TextField label="Last name" autoComplete="family-name" required value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
        )}
        <TextField label={existing ? 'Your password' : 'Password'} type="password" autoComplete={existing ? 'current-password' : 'new-password'} required value={password}
          onChange={(e) => setPassword(e.target.value)} autoFocus={existing}
          hint={existing ? undefined : 'A long passphrase is best. Silo refuses passwords known from breaches.'} />
        <Button type="submit" variant="primary" className={styles.wide} pending={busy}
          disabled={(!existing && (first.trim() === '' || last.trim() === '')) || password === ''}>Join</Button>
      </form>
    </EntryFrame>
  );
}
