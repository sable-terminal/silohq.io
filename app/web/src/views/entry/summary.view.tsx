'use client';

// The pieces creating an organisation's cards share (signUp.view.tsx, approveSignUp.view.tsx; ENG-771): labelled values,
// a summary's groups with Change, and what happens next, in order.

import { useId, type ReactNode } from 'react';
import { Button } from '../../components/button.component.tsx';
import own from './signUp.view.module.css';

/** Labelled values, the label in a column of its own. */
export function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className={own.facts}>
      {rows.map((row) => (
        <div key={row.label} className={own.fact}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** One part of a summary, its title on the left and, where it can be changed, Change on the right. */
export function Group({ title, onChange, children }: { title: string; onChange?: (() => void) | undefined; children: ReactNode }) {
  const id = useId();
  return (
    <section className={own.group} aria-labelledby={id}>
      <header className={own.groupHead}>
        <h2 id={id} className={own.groupTitle}>{title}</h2>
        {onChange !== undefined ? <Button variant="link" size="sm" onClick={onChange} aria-label={`Change ${title.toLowerCase()}`}>Change</Button> : null}
      </header>
      {children}
    </section>
  );
}

/** What happens after this page, in order. */
export function NextSteps({ title, steps }: { title: string; steps: readonly ReactNode[] }) {
  const id = useId();
  return (
    <section className={own.next} aria-labelledby={id}>
      <h2 id={id} className={own.groupTitle}>{title}</h2>
      <ol className={own.steps}>
        {steps.map((step, i) => <li key={i}><span>{step}</span></li>)}
      </ol>
    </section>
  );
}
