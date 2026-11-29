// The panel a page shows before there is anything in it, or while what it shows is switched off
// (first made for Object types, D336; shared by D338 so every such page looks the same): a head
// saying what the place is (with its main action, if any), then steps or kinds in cells divided by
// hairlines, each with what it is, where it stands and its action, growing with the window; what
// follows once there is something; and a foot. As a page's last part it stretches to the bottom.

import type { ReactNode } from 'react';
import { Icon, type IconName } from './icon.component.tsx';
import styles from './intro.component.module.css';

export interface IntroStep {
  icon: IconName;
  title: string;
  copy: string;
  /** Three short lines on what it involves, shown where the cell has room (keep the count equal across steps so they line up). */
  details?: readonly string[];
  /** Where the step stands: "No connection yet", "2 connections live". */
  state?: ReactNode;
  done?: boolean;
  action?: ReactNode;
}

export function Intro({ id, icon, title, lead, action, steps, numbered = true, then, foot }: {
  /** The heading's id: the panel is named by it. */
  id: string;
  icon: IconName;
  title: string;
  lead: ReactNode;
  action?: ReactNode;
  steps: readonly IntroStep[];
  /** Numbered steps (01, 02…) to follow in order; kinds side by side are not. */
  numbered?: boolean;
  then?: { title: string; items: readonly { icon: IconName; title: string; copy: string }[] } | undefined;
  foot?: { icon: IconName; text: ReactNode } | undefined;
}) {
  const columns = steps.length === 2 ? styles.cols2 : steps.length === 4 ? styles.cols4 : steps.length >= 5 ? styles.cols5 : '';
  const List = numbered ? 'ol' : 'ul';
  return (
    <section className={styles.start} aria-labelledby={id} data-grow="">
      <div className={styles.startHead}>
        <span className={styles.startIcon} aria-hidden="true"><Icon name={icon} size={22} /></span>
        <div className={styles.startText}>
          <h2 id={id} className={styles.startTitle}>{title}</h2>
          <p className={styles.muted}>{lead}</p>
        </div>
        {action !== undefined ? <div className={styles.startAction}>{action}</div> : null}
      </div>
      <List className={[styles.steps, columns].filter(Boolean).join(' ')}>
        {steps.map((step, i) => (
          <li key={step.title} className={styles.step} data-done={step.done === true ? '' : undefined}>
            {numbered || step.state !== undefined ? (
              <span className={styles.stepTop}>
                <span className={styles.stepNumber}>{numbered ? String(i + 1).padStart(2, '0') : ''}</span>
                {step.state !== undefined ? <span className={styles.stepState}>{step.done === true ? <Icon name="check" size={12} /> : null}{step.state}</span> : null}
              </span>
            ) : null}
            <span className={styles.stepBody}>
              <span className={styles.stepIcon} aria-hidden="true"><Icon name={step.icon} size={20} /></span>
              <h3 className={styles.stepTitle}>{step.title}</h3>
              <p className={styles.stepCopy}>{step.copy}</p>
              {step.details !== undefined && step.details.length > 0 ? (
                <ul className={styles.stepDetails} aria-label={`${step.title}: what it involves`}>
                  {step.details.map((d) => <li key={d} title={d}><Icon name="check" size={14} /><span>{d}</span></li>)}
                </ul>
              ) : null}
              {/* Kept, empty or not, so the steps in a row line up. */}
              <span className={styles.stepAction}>{step.action}</span>
            </span>
          </li>
        ))}
      </List>
      {then !== undefined ? (
        <div className={styles.then}>
          <h3 className={styles.thenTitle}>{then.title}</h3>
          <ul className={styles.thenList}>
            {then.items.map((t) => (
              <li key={t.title} className={styles.thenItem}>
                <span className={styles.thenIcon} aria-hidden="true"><Icon name={t.icon} size={16} /></span>
                <span className={styles.thenText}><span className={styles.thenName}>{t.title}</span><span className={styles.muted}>{t.copy}</span></span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {foot !== undefined ? <p className={styles.startFoot}><Icon name={foot.icon} size={14} />{foot.text}</p> : null}
    </section>
  );
}
