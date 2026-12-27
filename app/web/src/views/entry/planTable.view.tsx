'use client';

// The plan step's choice, drawn as a table so the plans compare at a glance: one row a plan, its
// name, price and who it is for on the left, then its allowances in columns (connected systems,
// tokens and simulations a person a month; ENG-744), the figures in mono, centred in
// columns of one width so they read evenly down and across the table. Each row is a radio button
// with the plan's name for its name and the rest (its price first) for its description, so the
// whole row picks it and a screen reader hears one group. On a phone the columns fold under each name, each
// figure carrying its own heading.

import { useId } from 'react';
import { allowance, PLAN_ROWS, type Allowance, type PlanChoice } from './plans.view.ts';
import styles from './planTable.view.module.css';

const COLUMNS = [
  { key: 'connections', heading: 'Systems', spoken: 'Connected systems' },
  { key: 'tokensPerSeat', heading: 'Tokens', spoken: 'Tokens a person each month' },
  { key: 'simulationsPerSeat', heading: 'Simulations', spoken: 'Simulations a person each month' },
] as const;

/** exclude: rows not offered here (ENG-771: an approver chooses no Enterprise enquiry). */
export function PlanTable({ value, onChange, exclude = [] }: { value: PlanChoice; onChange: (value: PlanChoice) => void; exclude?: readonly PlanChoice[] }) {
  const id = useId();
  return (
    <fieldset className={styles.table}>
      <legend className="visually-hidden">Plan</legend>
      <div className={styles.head} aria-hidden="true">
        <span className={styles.planHeading}>Plan</span>
        {COLUMNS.map((c) => <span key={c.key} className={styles.columnHeading}>{c.heading}</span>)}
      </div>
      {PLAN_ROWS.filter((row) => !exclude.includes(row.value)).map((row) => {
        const rowId = `${id}-${row.value}`;
        return (
          <label key={row.value} htmlFor={rowId} className={[styles.row, value === row.value ? styles.chosen : ''].filter(Boolean).join(' ')}>
            <input type="radio" id={rowId} name="plan" value={row.value} checked={value === row.value} onChange={() => onChange(row.value)}
              className={styles.radio} aria-labelledby={`${rowId}-name`}
              aria-describedby={[`${rowId}-tag`, ...row.recommended ? [`${rowId}-recommended`] : [], `${rowId}-about`, ...COLUMNS.map((c) => `${rowId}-${c.key}`)].join(' ')} />
            <span className={styles.plan}>
              <span className={styles.nameLine}>
                <span id={`${rowId}-name`} className={styles.name}>{row.name}</span>
                {row.recommended ? <span id={`${rowId}-recommended`} className={styles.recommended}>Recommended</span> : null}
              </span>
              <span id={`${rowId}-tag`} className={styles.tag}>{row.tag}</span>
              <span id={`${rowId}-about`} className={styles.about}>{row.about}</span>
            </span>
            {COLUMNS.map((c, i) => {
              const value: Allowance = row[c.key];
              const shown = allowance(value);
              const figure = typeof value === 'number' && value !== 0;
              return (
                <span key={c.key} id={`${rowId}-${c.key}`} data-heading={c.heading}
                  className={[styles.figure, styles[`column${i + 1}`], figure ? '' : styles.word].filter(Boolean).join(' ')}>
                  <span className="visually-hidden">{c.spoken}: </span>
                  {shown === '—' ? <><span aria-hidden="true">—</span><span className="visually-hidden">none</span></> : shown}
                </span>
              );
            })}
          </label>
        );
      })}
    </fieldset>
  );
}
