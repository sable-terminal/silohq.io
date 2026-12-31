'use client';

// Settings and the account pages sit outside the sidebar's areas (spec 33.4): their own list of
// pages runs down the left of the page, grouped as an administrator thinks of them. A page the
// person may not use is not listed (ENG-780); one line says the rest are for administrators and whom to ask.
// ENG-853: each group is a dropdown, one open at a time: the one holding the page you are on opens as you reach it, and
// is marked while it is closed. A list of one group (the account's) is shown as it is.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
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
  const holdingHere = shown.find((group) => group.items.some((place) => here.startsWith(place.href)))?.label;
  const [open, setOpen] = useState<string | undefined>(holdingHere);
  // Reaching a page (from Settings' own page, a link, back) opens its group and closes the one open before.
  useEffect(() => {
    if (holdingHere !== undefined) setOpen(holdingHere);
  }, [holdingHere]);
  const dropdowns = shown.length > 1;
  return (
    <div className={styles.frame}>
      <nav className={styles.nav} aria-label={title}>
        <Link href={title === 'Settings' ? '/settings/' : '/account/'} className={styles.title}>{title}</Link>
        {shown.map((group) => {
          const expanded = !dropdowns || open === group.label;
          const listId = `settings-group-${group.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
          return (
          <div key={group.label} className={dropdowns ? styles.dropdown : styles.group}>
            {dropdowns ? (
              <h2 className={styles.dropdownHeading}>
                <button type="button" className={styles.dropdownToggle} aria-expanded={expanded} aria-controls={listId}
                  data-here={group.label === holdingHere ? '' : undefined} onClick={() => setOpen(expanded ? undefined : group.label)}>
                  <span>{group.label}</span>
                  <Icon name="chevronDown" size={14} className={styles.chevron} />
                </button>
              </h2>
            ) : null}
            <ul id={listId} className={styles.items} hidden={!expanded}>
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
          );
        })}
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
