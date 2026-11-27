'use client';

// The frame for creating an organisation, after the sign-up pages enterprise platforms draw
// (Tommy, 2026-11-27, of one: "this right here is perfect"): two columns on a plain page. On the
// left, Silo's wordmark, what Silo is for in one heading and one line, and three things it does,
// each said only as far as it is built. On the right, one card: the step's title with how far
// along it is ("1/4") in its corner, a line on why, the form, and the step's action across the
// card's width, Back under it. The ways in (sign in, reset a password) sit at the page's foot. On
// a narrow screen the left column keeps only the wordmark and heading, above the card.

import Link from 'next/link';
import type { FormEvent, ReactNode } from 'react';
import { Wordmark } from '../../components/brand.component.tsx';
import { Button } from '../../components/button.component.tsx';
import { Icon } from '../../components/icon.component.tsx';
import styles from './signUpFrame.view.module.css';

/** What Silo does, as the sign-up pages say it: only what is built. */
const POINTS = [
  { title: 'Connect the systems you run', text: 'Finance, CRM, operations and asset systems, read into one model of your organisation.' },
  { title: 'Ask, and get answers you can use', text: 'Tables, charts and simulations to save, share and build on.' },
  { title: 'Change systems safely', text: 'Every write back to a connected system is approved before it runs and recorded after.' },
] as const;

export function SignUpFrame({ title, step, intro, onSubmit, submit, onBack, children }: {
  title: string;
  /** How far along: the step shown and how many there are, from 1. */
  step?: { at: number; of: number } | undefined;
  intro?: ReactNode;
  /** Makes the card one form, its action the submit button. */
  onSubmit?: ((event: FormEvent) => void) | undefined;
  /** The step's action, drawn across the card. */
  submit?: ReactNode;
  onBack?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const body = (
    <>
      {children}
      {submit !== undefined || onBack !== undefined ? (
        <div className={styles.actions}>
          {submit}
          {onBack !== undefined ? <Button variant="link" className={styles.back} onClick={onBack}>Back</Button> : null}
        </div>
      ) : null}
    </>
  );
  return (
    <main id="main" className={styles.page}>
      <div className={styles.layout}>
        <section className={styles.pitch} aria-labelledby="pitch-title">
          <Wordmark className={styles.wordmark} label="Silo" />
          <h1 id="pitch-title" className={styles.pitchTitle}>Bring your systems together in Silo</h1>
          <p className={styles.pitchIntro}>
            Silo connects the systems your organisation already runs, so your people can see across them, ask questions and act,
            with every change approved and recorded.
          </p>
          <ul className={styles.points}>
            {POINTS.map((point) => (
              <li key={point.title} className={styles.point}>
                <span className={styles.tick} aria-hidden="true"><Icon name="check" size={12} /></span>
                <span className={styles.pointText}>
                  <span className={styles.pointTitle}>{point.title}</span>
                  <span>{point.text}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
        <section className={styles.card} aria-labelledby="entry-title">
          <header className={styles.head}>
            <h2 id="entry-title" className={styles.title}>{title}</h2>
            {step !== undefined ? (
              <p className={styles.count}>
                <span className="visually-hidden">Step </span>{step.at}<span aria-hidden="true">/</span><span className="visually-hidden"> of </span>{step.of}
              </p>
            ) : null}
          </header>
          {intro !== undefined ? <div className={styles.intro}>{intro}</div> : null}
          {onSubmit !== undefined ? <form className={styles.body} onSubmit={onSubmit} noValidate>{body}</form> : <div className={styles.body}>{body}</div>}
        </section>
      </div>
      <nav className={styles.foot} aria-label="Other ways in">
        <Link href="/sign-in/">Sign in</Link>
        <Link href="/reset-password/">Forgot your password?</Link>
      </nav>
    </main>
  );
}

/** The step's action across the card. */
export const submitClass = styles.submit;
