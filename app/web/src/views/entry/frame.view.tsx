'use client';

// The pages before sign-in, in Silo's brand and in the manner of an enterprise sign-in: a white
// page under a bar holding Silo's wordmark, a bold heading centred beneath it, and the page's
// form on the page itself, no card. A page made of steps (creating an organisation) says which
// step this is, then shows every step as a point on a line, evenly spaced, those done filled and
// the one shown ringed. The ways between the pages (sign in, create an organisation, reset a
// password) sit under the form, less the page itself. Under the same strict policy as every page; nothing about
// the person is kept but the organisation's short name, remembered on this device for the next
// sign-in.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Wordmark } from '../../components/brand.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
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

/** Where a page of steps is: the steps by name, and the one shown (those before it are done). */
export interface Progress {
  steps: readonly string[];
  /** The step shown, from 0. */
  current: number;
}

/** The ways between the pages before sign-in. */
const WAYS_IN = [
  { href: '/sign-in/', label: 'Sign in' },
  { href: '/sign-up/', label: 'Create an organisation' },
  { href: '/reset-password/', label: 'Forgot your password?' },
] as const;

function Timeline({ steps, current }: Progress) {
  return (
    <div className={styles.progress}>
      <p className={styles.stepCount} aria-hidden="true">Step {Math.min(current + 1, steps.length)} of {steps.length}</p>
      <ol className={styles.timeline} aria-label="Steps">
        {steps.map((step, i) => {
          const state = i < current ? 'done' : i === current ? 'current' : 'todo';
          return (
            <li key={step} className={[styles.stop, styles[state]].join(' ')} aria-current={state === 'current' ? 'step' : undefined}>
              <span className={styles.point} aria-hidden="true">{state === 'done' ? <Icon name="check" size={11} /> : null}</span>
              <span className={styles.stopName}>{step}{state === 'done' ? <span className="visually-hidden">, done</span> : null}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export function EntryFrame({ title, intro, children, foot, progress }: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
  foot?: ReactNode;
  progress?: Progress | undefined;
}) {
  const here = usePathname();
  return (
    <div className={[styles.page, progress === undefined ? '' : styles.wizard].join(' ')}>
      <header className={styles.head}>
        <Wordmark className={styles.wordmark} label="Silo" />
      </header>
      <main id="main" className={styles.main}>
        {progress !== undefined ? <Timeline {...progress} /> : null}
        <section className={styles.content} aria-labelledby="entry-title">
          <div className={styles.lead}>
            <h1 id="entry-title" className={styles.title}>{title}</h1>
            {intro !== undefined ? <div className={styles.intro}>{intro}</div> : null}
          </div>
          {children}
        </section>
        <nav className={styles.foot} aria-label="Other ways in">
          {foot ?? WAYS_IN.filter((way) => !here.startsWith(way.href)).map((way) => <Link key={way.href} href={way.href}>{way.label}</Link>)}
        </nav>
      </main>
      <footer className={styles.legal}>Silo Technologies Ltd</footer>
    </div>
  );
}
