'use client';

// Home's card (D302): white, outlined, a header row of icon, title, count and link, then what it
// holds. Block is one of the briefing's five sections in it: its items, one line when there are
// none, or why its source could not be read. Shared by briefing.view.tsx and attention.view.tsx.

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Badge } from '../../components/badge.component.tsx';
import { Icon, type IconName } from '../../components/icon.component.tsx';
import styles from './briefing.view.module.css';

export type Section<T> = { status: 'ok'; items: T[]; more: boolean } | { status: 'unavailable'; reason: string };

/** A card on Home: a header row of icon, title, count and link, then what it holds. */
export function Card({ id, title, icon, count, all, briefing = false, grow = false, children }: {
  id: string;
  title: string;
  icon: IconName;
  count?: ReactNode;
  all?: { href: string; label: string } | undefined;
  /** One of the briefing's five sections. */
  briefing?: boolean;
  /** Takes whatever height its panel has left (Tools). */
  grow?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={[styles.card, grow ? styles.grow : ''].filter(Boolean).join(' ')} aria-labelledby={id} data-briefing={briefing ? '' : undefined}>
      <div className={styles.head}>
        <h3 id={id} className={styles.title}><Icon name={icon} size={16} />{title}</h3>
        {count}
        {all !== undefined ? <Link href={all.href as never} className={styles.all}>{all.label}</Link> : null}
      </div>
      {children}
    </section>
  );
}

/** One of the five sections: its items, one line when there are none, or why its source could not be read. */
export function Block<T>({ id, title, icon, section, empty, all, tiles = false, children }: {
  id: string;
  title: string;
  icon: IconName;
  section: Section<T>;
  empty: string;
  all?: { href: string; label: string };
  /** Items as tiles rather than rows. */
  tiles?: boolean;
  children: (item: T) => ReactNode;
}) {
  const count = section.status === 'ok' && section.items.length > 0
    ? <Badge tone="info">{section.items.length}{section.more ? '+' : ''}</Badge> : undefined;
  return (
    <Card id={id} title={title} icon={icon} count={count} all={all} briefing>
      {section.status === 'unavailable' ? <p className={styles.problem}>could not be read: {section.reason}</p>
        : section.items.length === 0 ? <p className={styles.empty} title={empty}>{empty}</p>
        : <ul className={tiles ? styles.tiles : styles.items}>{section.items.map(children)}</ul>}
    </Card>
  );
}
