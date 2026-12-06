'use client';

// Tabs as the WAI-ARIA pattern has them: a tab list (arrow keys, Home and End move between tabs), and one panel shown.
// "steps" draws them as numbered steps across the top, "pills" as a row of pills.

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import styles from './tabs.component.module.css';

export interface Tab {
  id: string;
  label: ReactNode;
  /** Under the label, in the "steps" style. */
  hint?: string | undefined;
  content: ReactNode;
}

export function Tabs({ label, tabs, variant = 'pills', tone = 'light' }: {
  label: string;
  tabs: readonly Tab[];
  variant?: 'pills' | 'steps';
  tone?: 'light' | 'dark';
}) {
  const base = useId();
  const [active, setActive] = useState(tabs[0]?.id ?? '');
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = tabs.length - 1;
    const next = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
        : event.key === 'Home' ? 0 : event.key === 'End' ? last : -1;
    if (next < 0) return;
    event.preventDefault();
    setActive(tabs[next]!.id);
    buttons.current[next]?.focus();
  };

  return (
    <div className={[styles.tabs, styles[variant] ?? '', styles[tone] ?? ''].join(' ')}>
      <div role="tablist" aria-label={label} className={styles.list}>
        {tabs.map((tab, index) => (
          <button key={tab.id} type="button" role="tab" ref={(el) => { buttons.current[index] = el; }}
            id={`${base}-tab-${tab.id}`} aria-controls={`${base}-panel-${tab.id}`} aria-selected={tab.id === active}
            tabIndex={tab.id === active ? 0 : -1} className={styles.tab} onClick={() => setActive(tab.id)} onKeyDown={(e) => onKey(e, index)}>
            {variant === 'steps' ? <span className={styles.number} aria-hidden="true">{String(index + 1).padStart(2, '0')}</span> : null}
            <span className={styles.label}>{tab.label}</span>
            {variant === 'steps' && tab.hint !== undefined ? <span className={styles.hint}>{tab.hint}</span> : null}
          </button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div key={tab.id} role="tabpanel" id={`${base}-panel-${tab.id}`} aria-labelledby={`${base}-tab-${tab.id}`}
          hidden={tab.id !== active} className={styles.panel} tabIndex={0}>
          {tab.content}
        </div>
      ))}
    </div>
  );
}
