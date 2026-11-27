'use client';

// The pages before sign-in, in Silo's brand: Silo's wordmark centred above one card in the
// middle of the page, as an enterprise sign-in draws it, the form at the app's own size inside:
// the page's heading and one line on why, then the form. The ways between the pages (sign in,
// create an organisation, reset a password) sit under the card, less the page itself. Creating an
// organisation has a frame of its own (signUpFrame.view.tsx). Under the same strict policy as
// every page; nothing about the person is kept but the organisation's short name, remembered on
// this device for the next sign-in.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Wordmark } from '../../components/brand.component.tsx';
import { readStored, writeStored } from '../../hooks/storage.hook.ts';
import styles from './frame.view.module.css';

const ORGANISATION_KEY = 'silo.organisation';

export const rememberedOrganisation = (): string => readStored<string>(ORGANISATION_KEY, '');
export const rememberOrganisation = (slug: string): void => writeStored(ORGANISATION_KEY, slug);

/** A token from a link's fragment, taken once and cleared from the address, so it is not left in history or a bookmark. */
export function takeToken(): string | undefined {
  const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const token = fragment.get('token') ?? undefined;
  if (token !== undefined) window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
  return token;
}

/** The ways between the pages before sign-in. */
const WAYS_IN = [
  { href: '/sign-in/', label: 'Sign in' },
  { href: '/sign-up/', label: 'Create an organisation' },
  { href: '/reset-password/', label: 'Forgot your password?' },
] as const;

export function EntryFrame({ title, intro, children, foot }: {
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
  foot?: ReactNode;
}) {
  const here = usePathname();
  return (
    <main id="main" className={styles.page}>
      <div className={styles.column}>
        <Wordmark className={styles.wordmark} label="Silo" />
        <section className={styles.card} aria-labelledby="entry-title">
          <div className={styles.heading}>
            <h1 id="entry-title" className={styles.title}>{title}</h1>
            {intro !== undefined ? <div className={styles.intro}>{intro}</div> : null}
          </div>
          {children}
        </section>
        <nav className={styles.foot} aria-label="Other ways in">
          {foot ?? WAYS_IN.filter((way) => !here.startsWith(way.href)).map((way) => <Link key={way.href} href={way.href}>{way.label}</Link>)}
        </nav>
      </div>
    </main>
  );
}
