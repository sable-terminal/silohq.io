'use client';

// The pages before sign-in, in Silo's brand, laid out as Microsoft's sign-in is (ENG-761): one card in the middle of the
// page, the wordmark at its top left, then who is signing in (their address, with a way back) where a step follows
// another, the step's heading, one line on why, and the form, its buttons at the right. One thing is asked a card.
// Under the card, what else there is: on sign-in, its Sign-in options; elsewhere, the ways between the pages (sign in,
// create an organisation, reset a password) less the page itself. Creating an organisation uses the same cards, its plan
// on a wider one. Under the same strict policy as every page; nothing about the person is kept but the
// organisation's short name, remembered on this device for the next sign-in. Microsoft's look is not copied: Silo's
// wordmark, colours and type, so the page never reads as someone else's. ENG-851: behind the card, the website's ground
// (the brand's ink, a violet glow) and its orb, so the first page of Silo reads as silohq.io's does, in either theme.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Wordmark } from '../../components/brand.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import { Orb } from '../../components/orb.component.tsx';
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

export function EntryFrame({ title, intro, children, foot, identity, below, wide }: {
  title: string;
  intro?: ReactNode;
  children?: ReactNode;
  /** Under the card in place of the ways between the pages; null for none. */
  foot?: ReactNode;
  /** ENG-761: who is signing in, where a step follows another: their address, and going back to change it. */
  identity?: { label: string; onBack: () => void } | undefined;
  /** ENG-761: a card's worth under the card (sign-in's Sign-in options). */
  below?: ReactNode;
  /** A step that needs the room (choosing a plan). */
  wide?: boolean;
}) {
  const here = usePathname();
  return (
    <main id="main" className={styles.page}>
      <Orb className={styles.orb} size={1.15} opacity={0.5} />
      <div className={[styles.column, wide ? styles.wideColumn : ''].join(' ')}>
        <section className={styles.card} aria-labelledby="entry-title">
          <Wordmark className={styles.wordmark} label="Silo" />
          {identity !== undefined ? (
            <button type="button" className={styles.identity} onClick={identity.onBack} aria-label={`Back, to change ${identity.label}`}>
              <Icon name="arrowLeft" size={16} />
              <span>{identity.label}</span>
            </button>
          ) : null}
          <div className={styles.heading}>
            <h1 id="entry-title" className={styles.title}>{title}</h1>
            {intro !== undefined ? <div className={styles.intro}>{intro}</div> : null}
          </div>
          {children}
        </section>
        {below}
        {foot === null ? null : (
          <nav className={styles.foot} aria-label="Other ways in">
            {foot ?? WAYS_IN.filter((way) => !here.startsWith(way.href)).map((way) => <Link key={way.href} href={way.href}>{way.label}</Link>)}
          </nav>
        )}
      </div>
    </main>
  );
}

/** ENG-761: a choice on a card (a way to sign in, a way to verify, an organisation), as Microsoft's sign-in lists them. */
export function Choice({ icon, title, detail, onClick, disabled }: {
  icon: IconName; title: string; detail?: ReactNode; onClick: () => void; disabled?: boolean;
}) {
  return (
    <button type="button" className={styles.choice} onClick={onClick} disabled={disabled}>
      <span className={styles.choiceIcon}><Icon name={icon} size={20} /></span>
      <span className={styles.choiceText}>
        <span className={styles.choiceTitle}>{title}</span>
        {detail !== undefined ? <span className={styles.choiceDetail}>{detail}</span> : null}
      </span>
    </button>
  );
}

/** ENG-761: the buttons under a card's form, at its right, as Microsoft's sign-in places them. */
export function CardActions({ children }: { children: ReactNode }) {
  return <div className={styles.actions}>{children}</div>;
}
