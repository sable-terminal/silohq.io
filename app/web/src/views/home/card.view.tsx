'use client';

// Home's card (D302; a status card since D330): an icon, the title (opening the place it is about),
// how many there are as a figure, then the latest of them, one to a line, as many as the card has
// room for; or, when there are none, a line saying all is clear; or why its source could not be
// read. Block is one of the briefing's five sections in it. Shared by briefing.view.tsx and
// attention.view.tsx.

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import styles from './briefing.view.module.css';

export type Section<T> = { status: 'ok'; items: T[]; more: boolean } | { status: 'unavailable'; reason: string };

/** How many a card counts: undefined while it is read, null when it could not be. */
export interface Count {
  value: number;
  /** There are more than were read. */
  more?: boolean | undefined;
  /** Something here waits on the person (a halted connection, a ticket waiting on them). */
  tone?: 'info' | 'warn' | undefined;
}

export function Card({ id, title, icon, count, all, briefing = false, children }: {
  id: string;
  title: string;
  icon: IconName;
  count?: Count | null | undefined;
  all?: { href: string; label: string } | undefined;
  /** One of the briefing's five sections. */
  briefing?: boolean;
  children: ReactNode;
}) {
  const some = count !== null && count !== undefined && count.value > 0;
  const tone = !some ? 'quiet' : count.tone === 'warn' ? 'warn' : 'some';
  return (
    <section className={styles.card} aria-labelledby={id} data-briefing={briefing ? '' : undefined} data-tone={tone}>
      <div className={styles.cardInner}>
      <div className={styles.head}>
        <span className={styles.icon} aria-hidden="true"><Icon name={icon} size={15} /></span>
        <h3 id={id} className={styles.title}>
          {all !== undefined ? <Link href={all.href as never} className={styles.titleLink} title={all.label}>{title}</Link> : title}
        </h3>
        {all !== undefined ? <Icon name="arrowRight" size={14} className={styles.go} /> : null}
      </div>
      <p className={styles.figure}>
        {count === undefined ? '—' : count === null ? '?' : count.value.toLocaleString('en-GB')}
        {count?.more === true ? '+' : ''}
      </p>
      <div className={styles.body}>{children}</div>
      </div>
    </section>
  );
}

/** One of the five sections: its latest items, a line when there are none, or why its source could not be read. */
export function Block<T>({ id, title, icon, section, empty, all, children }: {
  id: string;
  title: string;
  icon: IconName;
  section: Section<T>;
  empty: string;
  all?: { href: string; label: string };
  children: (item: T) => ReactNode;
}) {
  const count: Count | null = section.status === 'ok' ? { value: section.items.length, more: section.more } : null;
  return (
    <Card id={id} title={title} icon={icon} count={count} all={all} briefing>
      {section.status === 'unavailable' ? <p className={styles.problem} title={section.reason}>could not be read</p>
        : section.items.length === 0 ? <p className={styles.empty} title={empty}>{empty}</p>
        : <ul className={styles.items}>{section.items.map(children)}</ul>}
    </Card>
  );
}
