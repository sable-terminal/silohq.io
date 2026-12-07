'use client';

// How hard Ask works on a question, as Claude's effort slider sets it (7 Dec 2026): Low, Medium or High, in the question
// box. Low keeps to Silo's fast model; Medium (the default) asks the strongest model when a question needs it; High asks
// the strongest first, thinking hardest, and may answer in steps. Remembered in this browser.

import { useEffect, useState, type CSSProperties } from 'react';
import type { Input } from '../../api/client.api.ts';
import styles from './ask.view.module.css';

export type Effort = NonNullable<Input<'startAskTurn'>['body']['effort']>;

const LEVELS: readonly Effort[] = ['low', 'medium', 'high'];
const WORDS: Readonly<Record<Effort, string>> = { low: 'Low', medium: 'Medium', high: 'High' };
const HINTS: Readonly<Record<Effort, string>> = {
  low: 'Quickest: Silo\'s fast model, thinking least.',
  medium: 'Balanced: the fast model, and the strongest when a question needs it.',
  high: 'Most thorough: the strongest model, thinking hardest. It may answer in steps you can follow and change (3 tokens).',
};

const KEY = 'silo.askEffort';

/** The effort the person last chose in this browser; Medium until they choose. */
export function useEffort(): [Effort, (effort: Effort) => void] {
  const [effort, setEffort] = useState<Effort>('medium');
  useEffect(() => {
    try {
      const kept = window.localStorage.getItem(KEY);
      if (kept !== null && (LEVELS as readonly string[]).includes(kept)) setEffort(kept as Effort);
    } catch {
      // No storage (a private window, storage blocked): Medium.
    }
  }, []);
  const choose = (next: Effort) => {
    setEffort(next);
    try {
      window.localStorage.setItem(KEY, next);
    } catch {
      // Not kept; this question still uses it.
    }
  };
  return [effort, choose];
}

export function EffortSlider({ value, onChange }: { value: Effort; onChange: (effort: Effort) => void }) {
  const index = LEVELS.indexOf(value);
  return (
    <label className={styles.effort} data-level={value} title={`Effort: ${WORDS[value]}. ${HINTS[value]}`}>
      <span className={styles.effortLabel}>Effort</span>
      <input type="range" min={0} max={LEVELS.length - 1} step={1} value={index} className={styles.effortRange}
        style={{ '--fill': `${(index / (LEVELS.length - 1)) * 100}%` } as CSSProperties}
        aria-valuetext={`${WORDS[value]}. ${HINTS[value]}`} onChange={(e) => onChange(LEVELS[Number(e.target.value)] ?? 'medium')} />
      <span className={styles.effortValue} aria-hidden="true">{WORDS[value]}</span>
    </label>
  );
}
