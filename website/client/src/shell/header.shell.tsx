'use client';

// The site's header: the wordmark home, a menu for each part of the site, and the one call to action. A menu opens on
// hover, click or Enter, and closes on Escape (focus back on its button), a click elsewhere or moving to a page. Below
// tablet width there is one short panel: each part's page, and the call to action.

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { LinkButton } from '../components/button.component.tsx';
import { Wordmark } from '../components/wordmark.component.tsx';
import { DEMO_HREF, NAV } from '../utils/site.util.ts';
import styles from './header.shell.module.css';

export function Header() {
  const pathname = usePathname();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const buttons = useRef<Record<string, HTMLButtonElement | null>>({});
  const nav = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setOpenMenu(null);
    setPanelOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (openMenu === null && !panelOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (openMenu !== null) buttons.current[openMenu]?.focus();
      setOpenMenu(null);
      setPanelOpen(false);
    };
    const onPointer = (event: PointerEvent) => {
      if (openMenu !== null && nav.current !== null && !nav.current.contains(event.target as Node)) setOpenMenu(null);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [openMenu, panelOpen]);

  const hoverOpen = (label: string) => {
    clearTimeout(closeTimer.current);
    setOpenMenu(label);
  };
  const hoverClose = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpenMenu(null), 160);
  };

  return (
    <header className={[styles.header, scrolled || panelOpen ? styles.scrolled : ''].join(' ')}>
      <a href="#main" className={styles.skip}>Skip to the content</a>
      <div className={styles.inner}>
        <Link href="/" className={styles.brand} aria-label="Silo, home">
          <Wordmark className={styles.wordmark} />
        </Link>

        <nav aria-label="Main" className={styles.nav} ref={nav}>
          <ul className={styles.menus}>
            {NAV.map((group) => {
              const id = `menu-${group.label.toLowerCase()}`;
              const open = openMenu === group.label;
              const current = pathname === group.href;
              return (
                <li key={group.label} className={styles.menuItem} onPointerEnter={(e) => { if (e.pointerType === 'mouse') hoverOpen(group.label); }}
                  onPointerLeave={(e) => { if (e.pointerType === 'mouse') hoverClose(); }}>
                  <button type="button" ref={(el) => { buttons.current[group.label] = el; }} className={[styles.menuButton, current ? styles.current : ''].join(' ')}
                    aria-expanded={open} aria-controls={id} onClick={() => setOpenMenu(open ? null : group.label)}>
                    {group.label}
                    <svg className={styles.chevron} viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" /></svg>
                  </button>
                  <div id={id} className={[styles.dropdown, group.columns === 2 ? styles.dropdownWide : ''].join(' ')} hidden={!open}>
                    <ul>
                      {group.links.map((link) => (
                        <li key={link.href}>
                          <Link href={link.href} className={styles.dropdownLink} onClick={() => setOpenMenu(null)}>
                            <span className={styles.dropdownLabel}>{link.label}</span>
                            {link.hint !== undefined ? <span className={styles.dropdownHint}>{link.hint}</span> : null}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className={styles.actions}>
          <span className={styles.cta}><LinkButton href={DEMO_HREF} size="sm">Book a demo</LinkButton></span>
          <button type="button" className={styles.panelButton} aria-expanded={panelOpen} aria-controls="site-panel" onClick={() => setPanelOpen(!panelOpen)}>
            <span className="visually-hidden">{panelOpen ? 'Close the menu' : 'Open the menu'}</span>
            <span className={[styles.burger, panelOpen ? styles.burgerOpen : ''].join(' ')} aria-hidden="true"><span /><span /></span>
          </button>
        </div>
      </div>

      <div id="site-panel" className={styles.panel} hidden={!panelOpen}>
        <nav aria-label="Main">
          <ul>
            {NAV.map((group) => (
              <li key={group.label}><Link href={group.href} className={styles.panelLink} onClick={() => setPanelOpen(false)}>{group.label}</Link></li>
            ))}
            <li><Link href="/consultation" className={styles.panelLink} onClick={() => setPanelOpen(false)}>Free consultation</Link></li>
            <li><Link href={DEMO_HREF} className={styles.panelLink} onClick={() => setPanelOpen(false)}>Contact</Link></li>
          </ul>
        </nav>
        <LinkButton href={DEMO_HREF}>Book a demonstration</LinkButton>
      </div>
    </header>
  );
}
