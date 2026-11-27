'use client';

// The plan step's choice, drawn as a table so the plans compare at a glance: one row a plan, its
// name and what sets it apart on the left, then its allowances in columns (connected systems,
// tokens, simulations), each column's figures right-aligned in mono so they line up down the
// table. Each row is a radio button with the plan's name for its name and the rest for its
// description, so the whole row picks it and a screen reader hears one group of four. On a phone
// the columns fold under each name, each figure carrying its own heading.

import { useId } from 'react';
import { allowance, PLAN_ROWS, type PlanChoice } from './plans.view.ts';
import styles from './planTable.view.module.css';

const COLUMNS = [
  { key: 'connections', heading: 'Systems', spoken: 'Connected systems' },
  { key: 'tokensPerSeat', heading: 'Tokens', spoken: 'Tokens a person each month' },
  { key: 'simulationsPerSeat', heading: 'Simulations', spoken: 'Simulations a person each month' },
] as const;

export function PlanTable({ value, onChange }: { value: PlanChoice; onChange: (value: PlanChoice) => void }) {
  const id = useId();
  return (
    <fieldset className={styles.table}>
      <legend className="visually-hidden">Plan</legend>
      <div className={styles.head} aria-hidden="true">
        <span className={styles.planHeading}>Plan</span>
        {COLUMNS.map((c) => <span key={c.key} className={styles.columnHeading}>{c.heading}</span>)}
      </div>
      {PLAN_ROWS.map((row) => {
        const rowId = `${id}-${row.value}`;
        return (
          <label key={row.value} htmlFor={rowId} className={[styles.row, value === row.value ? styles.chosen : ''].filter(Boolean).join(' ')}>
            <input type="radio" id={rowId} name="plan" value={row.value} checked={value === row.value} onChange={() => onChange(row.value)}
              className={styles.radio} aria-labelledby={`${rowId}-name`}
              aria-describedby={[`${rowId}-about`, ...COLUMNS.map((c) => `${rowId}-${c.key}`)].join(' ')} />
            <span className={styles.plan}>
              <span className={styles.nameLine}>
                <span id={`${rowId}-name`} className={styles.name}>{row.name}</span>
                {row.tag !== undefined ? <span className={styles.tag}>{row.tag}</span> : null}
              </span>
              <span id={`${rowId}-about`} className={styles.about}>{row.about}</span>
            </span>
            {COLUMNS.map((c, i) => {
              const shown = allowance(row[c.key]);
              return (
                <span key={c.key} id={`${rowId}-${c.key}`} data-heading={c.heading}
                  className={[styles.figure, styles[`column${i + 1}`], typeof row[c.key] === 'number' && row[c.key] !== 0 ? '' : styles.word].filter(Boolean).join(' ')}>
                  <span className="visually-hidden">{c.spoken}: </span>{shown === '—' ? <><span aria-hidden="true">—</span><span className="visually-hidden">none</span></> : shown}
                </span>
              );
            })}
          </label>
        );
      })}
    </fieldset>
  );
}
