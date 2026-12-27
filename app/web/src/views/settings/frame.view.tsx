'use client';

// Settings and the account pages sit outside the sidebar's areas (spec 33.4): their own list of
// pages runs down the left of the page, grouped as an administrator thinks of them. A page the
// person may not use is not listed (ENG-780); one line says the rest are for administrators and whom to ask.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { Icon } from '../../components/icon.component.tsx';
import { useHeldPermissions } from '../../data/query.data.ts';
import type { Place } from '../../navigation/types.navigation.ts';
import { useSectionGate } from '../../shell/sidebar.shell.tsx';
import styles from './frame.view.module.css';

export interface NavGroup { label: string; items: readonly Place[] }

/** Why a settings page is not for this person, in words: the section gate's rule (ENG-780). */
export function usePlaceGate(): (place: Place) => string | undefined {
  return useSectionGate();
}

export function SettingsFrame({ title, groups, children }: { title: string; groups: readonly NavGroup[]; children: ReactNode }) {
  const pathname = usePathname();
  const gate = usePlaceGate();
  const { superAdmins } = useHeldPermissions();
  const here = pathname.endsWith('/') ? pathname : `${pathname}/`;
  const shown = groups.map((group) => ({ ...group, items: group.items.filter((place) => gate(place) === undefined || here.startsWith(place.href)) }))
    .filter((group) => group.items.length > 0);
  const hidden = groups.reduce((n, group) => n + group.items.length, 0) - shown.reduce((n, group) => n + group.items.length, 0);
  return (
    <div className={styles.frame}>
      <nav className={styles.nav} aria-label={title}>
        <Link href={title === 'Settings' ? '/settings/' : '/account/'} className={styles.title}>{title}</Link>
        {shown.map((group) => (
          <div key={group.label} className={styles.group}>
            {shown.length > 1 ? <h2 className={styles.groupLabel}>{group.label}</h2> : null}
            <ul className={styles.items}>
              {group.items.map((place) => (
                <li key={place.href}>
                  <Link href={place.href as never} className={styles.item} aria-current={here.startsWith(place.href) ? 'page' : undefined}>
                    {place.icon !== undefined ? <Icon name={place.icon} size={16} /> : null}
                    {place.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {hidden > 0 ? (
          <p className={styles.hiddenNote} data-settings-hidden={hidden}>
            {hidden === 1 ? 'One more setting is' : `${hidden} more settings are`} for administrators.
            {superAdmins.length > 0 ? ` Ask ${superAdmins[0]} if you need one.` : ''}
          </p>
        ) : null}
      </nav>
      <div className={styles.content}>{children}</div>
    </div>
  );
}
