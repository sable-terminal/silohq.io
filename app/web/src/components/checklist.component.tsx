// A set-up in steps, where a person sees at a glance what is done, what is happening, what is
// theirs to do next and what failed, each step with its one action. The first step that is not
// done is the one to do: it is marked as the next, and only its action is primary. A step that
// is running says so with a spinner; a failed one says what to do in its detail.

import type { ReactNode } from 'react';
import { Icon } from './icon.component.tsx';
import { Spinner } from './spinner.component.tsx';
import styles from './checklist.component.module.css';

export type StepState = 'done' | 'running' | 'todo' | 'failed' | 'waiting' | 'optional';

export interface ChecklistStep {
  id: string;
  title: string;
  state: StepState;
  /** What it is, what is set, or what to do: one or two sentences. */
  detail?: ReactNode;
  /** Its one action: a button or a link. */
  action?: ReactNode;
  /** What the step needs done here (a form, a guide), shown under it. */
  body?: ReactNode;
}

const SAID: Record<StepState, string> = {
  done: 'Done', running: 'In progress', todo: 'To do', failed: 'Needs attention', waiting: 'Waits on an earlier step', optional: 'Optional',
};

function Mark({ state, n }: { state: StepState; n: number }) {
  if (state === 'done') return <span className={[styles.mark, styles.markDone].join(' ')}><Icon name="check" size={14} /></span>;
  if (state === 'running') return <span className={[styles.mark, styles.markRunning].join(' ')}><Spinner size={14} /></span>;
  if (state === 'failed') return <span className={[styles.mark, styles.markFailed].join(' ')}><Icon name="warning" size={14} /></span>;
  return <span className={[styles.mark, state === 'todo' ? styles.markTodo : styles.markWaiting].join(' ')}>{n}</span>;
}

export function Checklist({ label, steps }: { label: string; steps: readonly ChecklistStep[] }) {
  const done = steps.filter((s) => s.state === 'done').length;
  const required = steps.filter((s) => s.state !== 'optional').length;
  const next = steps.find((s) => s.state === 'todo' || s.state === 'failed' || s.state === 'running');
  return (
    <div className={styles.checklist}>
      <p className={styles.summary}>{done === required ? 'Every step is done.' : `${done} of ${required} steps done.`}</p>
      <ol className={styles.steps} aria-label={label}>
        {steps.map((s, i) => (
          <li key={s.id} className={styles.step} data-state={s.state} data-next={s === next || undefined} aria-current={s === next ? 'step' : undefined}>
            <Mark state={s.state} n={i + 1} />
            <div className={styles.body}>
              <div className={styles.head}>
                <span className={styles.title}>{s.title}</span>
                <span className="visually-hidden">: {SAID[s.state]}</span>
                {s === next && s.state !== 'running' ? <span className={styles.nextTag}>Next</span> : null}
              </div>
              {s.detail !== undefined ? <div className={styles.detail}>{s.detail}</div> : null}
              {s.body !== undefined ? <div className={styles.stepBody}>{s.body}</div> : null}
            </div>
            {s.action !== undefined ? <div className={styles.action}>{s.action}</div> : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
