'use client';

// An area's sections as tabs along the top of its pages, so the sidebar holds the areas alone. Shown where the area has
// more than one section a person goes to (Home and Ask are one page each). The everyday ones are tabs; the ones used now
// and then (more: true) are under More at the end, and the one open among them shows as a tab while it is open. A
// section the person may not use is shown disabled with what it needs, as the sidebar shows an area.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '../components/button.component.tsx';
import { Menu, type MenuEntry } from '../components/menu.component.tsx';
import { Tooltip } from '../components/tooltip.component.tsx';
import { placeOf } from '../navigation/places.navigation.ts';
import { useSectionGate } from './sidebar.shell.tsx';
import styles from './areaTabs.shell.module.css';

/** Areas that are one page: their sections, where any, are reached from within the page. */
const SINGLE_PAGE: ReadonlySet<string> = new Set(['home', 'ask']);

export function AreaTabs() {
  const pathname = usePathname();
  const gate = useSectionGate();
  const where = placeOf(pathname);
  if (where === undefined || where.kind !== 'section' || SINGLE_PAGE.has(where.area.id)) return null;
  const sections = where.area.sections.filter((s) => s.sidebar !== false);
  if (sections.length < 2) return null;
  const tabs = sections.filter((s) => s.more !== true || s === where.place);
  const more = sections.filter((s) => s.more === true && s !== where.place);
  const items: MenuEntry[] = more.map((place) => ({ label: place.label, href: place.href, blocked: gate(place), description: place.purpose }));
  return (
    <nav className={styles.tabs} aria-label={`${where.area.label} sections`}>
      <ul className={styles.list}>
        {tabs.map((place) => {
          const blocked = gate(place);
          const here = where.place === place;
          return (
            <li key={place.id}>
              {blocked !== undefined ? (
                <Tooltip content={blocked}>
                  <span className={styles.tab} aria-disabled="true" tabIndex={0}>{place.label}<span className="visually-hidden">: {blocked}</span></span>
                </Tooltip>
              ) : (
                <Link href={place.href as never} className={styles.tab} aria-current={here ? 'page' : undefined}>{place.label}</Link>
              )}
            </li>
          );
        })}
        {more.length > 0 ? (
          <li>
            <Menu label={`More of ${where.area.label}`} items={items} align="start" renderTrigger={(props) => (
              <Button {...props} variant="ghost" size="sm" iconEnd="chevronDown" className={styles.more} aria-label="More sections">More</Button>
            )} />
          </li>
        ) : null}
      </ul>
    </nav>
  );
}
